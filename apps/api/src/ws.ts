import { randomBytes } from "node:crypto";
import { cutTo, JOB_KINDS, JOB_STATUSES, ceilingOf } from "@tableurdb/core";
import type { WebSocket } from "@fastify/websocket";
import { z } from "zod";
import { type Declaration, runDeclared } from "./access/declaration.js";
import type { ChannelRight } from "./auth/access.js";
import { websocketRefused } from "./observability.js";
import type { Bus } from "./realtime/bus.js";
import {
  CELL_TOKEN,
  gridChannel,
  publishRightsChanged,
  RIGHTS_CHANNEL,
} from "./realtime/channels.js";

const MAX_MESSAGE_CHARS = ceilingOf("sockets.message_chars");
/**
 * The socket server's own options. A page's message holds ASCII tokens only,
 * so one the parser accepts is never more bytes than characters: anything
 * longer is refused while it arrives (close 1009), not read whole and then
 * dropped. Without it a socket takes frames of 100 MiB, and holds some
 * before its session is known.
 */
export const SOCKET_OPTIONS = {
  options: { maxPayload: MAX_MESSAGE_CHARS },
} as const;
/** How often each socket is checked and told the link is alive (ADR 0049). */
const BEAT_MS = 25_000;
const BEAT = JSON.stringify({ type: "beat" });
/**
 * What may wait for one socket to read. A page that keeps up holds a few
 * messages at most; one that stopped is closed (1013) rather than kept in
 * this process's memory, and reads again what it shows when it comes back.
 */
export const MAX_BUFFERED_BYTES = ceilingOf("sockets.buffered_bytes");
/** A page follows a few channels; a dashboard, one per table it shows. */
export const MAX_CHANNELS_PER_SOCKET = ceilingOf("sockets.channels_per_socket");
/** Messages of one socket waiting: all its channels asked again, and more. */
export const MAX_QUEUED_MESSAGES = ceilingOf("sockets.queued_messages");
/** "I am on this cell", as fast as someone moves, then a few a second. */
export const PRESENCE_BURST = 20;
const PRESENCE_PER_SECOND = 5;
/**
 * How far back a page's first subscription asks whether its channel
 * changed (ADR 0193): the time since it began reading what the channel
 * shows, at most this.
 */
const ASKED_BACK_MS = 120_000;
/** The way from the page to here, and a read begun just before. */
const HEARD_MARGIN_MS = 2_000;
const token = z.string().regex(CELL_TOKEN);

const clientMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("subscribe"),
    channel: token,
    /** How long the page has been reading what the channel shows, in ms. */
    since: z.int().min(0).optional(),
  }),
  z.object({ type: z.literal("unsubscribe"), channel: token }),
  z.object({
    type: z.literal("presence"),
    channel: token,
    viewId: token.optional(),
    rowId: token.optional(),
    column: token.optional(),
  }),
]);

const relayMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("rows"),
    channel: token,
    op: z.enum(["insert", "update", "delete", "refresh"]),
    rowIds: z.array(token).max(300),
  }),
  z.object({ type: z.literal("stale"), channel: token }),
  z.object({
    type: z.literal("presence"),
    channel: token,
    /** The tab it is said of: one person may have the table open in two. */
    tab: token,
    userId: token,
    name: z.string().max(80),
    viewId: token.optional(),
    rowId: token.optional(),
    column: token.optional(),
    gone: z.boolean().optional(),
  }),
  z.object({ type: z.literal("catalog"), channel: token }),
  z.object({ type: z.literal("views"), channel: token, tableId: token }),
  z.object({ type: z.literal("comments"), channel: token }),
  z.object({ type: z.literal("notification"), channel: token }),
  z.object({
    type: z.literal("job"),
    channel: token,
    jobId: token,
    kind: z.enum(JOB_KINDS),
    status: z.enum(JOB_STATUSES),
    done: z.int().min(0),
    total: z.int().min(0).nullable(),
  }),
]);

/** What a page sent while its session was looked up, and when it came. */
export type HeldMessage = { raw: unknown; at: number };

type ClientMessage = z.infer<typeof clientMessage>;
type RelayMessage = z.infer<typeof relayMessage>;
/** A channel a socket follows, with its account's right to it. */
type Followed = {
  right: ChannelRight;
  /** The round of checks under way when it was last allowed. */
  since: number;
};
type SocketState = {
  /** Names this link to the others, who hear nothing else of it. */
  tab: string;
  channels: Map<string, Followed>;
  /** The channels it said on where it is: it says there that it left. */
  present: Set<string>;
  userId: string;
  name: string;
  /** SHA-256 of the session cookie that opened this socket. */
  sessionTokenHash: string;
  /** Messages of one socket are handled in order, one at a time. */
  queue: Promise<void>;
  /** Messages waiting in `queue`. */
  queued: number;
  /** Answered the last ping: the link still carries traffic. */
  alive: boolean;
  /** What the ping under way asks to be sent back. */
  pingToken: Buffer | null;
  /** How many presence messages it may send now, and when that was counted. */
  presenceTokens: number;
  presenceAt: number;
};
type GridDecision = "ok" | "denied" | "enroll";
/** Whether an account may follow a channel. */
type GridAuthorizer = (
  userId: string,
  channel: string,
) => Promise<GridDecision>;
/** Of these sessions, the live ones and whose rights each holds now. */
type SessionIdentities = (
  tokenHashes: readonly string[],
) => Promise<ReadonlyMap<string, string>>;
/** For each account, the channels it may read now and its right to each. */
type ChannelRights = (
  wanted: ReadonlyMap<string, ReadonlySet<string>>,
) => Promise<ReadonlyMap<string, ReadonlyMap<string, ChannelRight>>>;

/**
 * A session that is over is told so. One that now holds someone else's
 * rights is asked to reconnect, and opens again as who it is now.
 */
function closeForIdentity(
  socket: { close: (code: number, reason: string) => void },
  identity: string | undefined,
): void {
  if (identity === undefined) socket.close(4401, "Unauthorized");
  else socket.close(4000, "Reauthorize");
}

/**
 * What each message a page sends asks: following a table's rows, telling
 * where one is. Leaving asks nothing.
 */
export const MESSAGE_ASKS: Record<ClientMessage["type"], Declaration> = {
  subscribe: { asks: ["rows.read"] },
  unsubscribe: { exception: "socket" },
  presence: { asks: ["rows.read"] },
};

/** The kind a message says it is, before the whole of it is read. */
function messageKind(raw: string): ClientMessage["type"] | undefined {
  return parseClientMessage(raw)?.type;
}

export function parseClientMessage(raw: string): ClientMessage | undefined {
  if (raw.length > MAX_MESSAGE_CHARS) {
    return undefined;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = clientMessage.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}

function rawText(raw: unknown): string {
  if (typeof raw === "string") {
    return raw;
  }
  if (Buffer.isBuffer(raw)) {
    return raw.toString("utf8");
  }
  if (Array.isArray(raw) && raw.every((part) => Buffer.isBuffer(part))) {
    return Buffer.concat(raw).toString("utf8");
  }
  return Buffer.from(raw as ArrayBuffer).toString("utf8");
}

export function acceptRelay(payload: string): string | undefined {
  const message = relayed(payload);
  return message && JSON.stringify(message);
}

function relayed(payload: string): RelayMessage | undefined {
  if (payload.length > MAX_MESSAGE_CHARS) {
    return undefined;
  }
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return undefined;
  }
  const parsed = relayMessage.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}

/**
 * A message as a reader under a row or field rule hears it: that something
 * moved, never which row or which field. Their page reads again with its
 * own rights.
 */
function withoutRowOrField(message: RelayMessage): RelayMessage {
  switch (message.type) {
    case "rows":
      return {
        type: "rows",
        channel: message.channel,
        op: "refresh",
        rowIds: [],
      };
    case "presence":
      return {
        type: "presence",
        channel: message.channel,
        tab: message.tab,
        userId: message.userId,
        name: message.name,
        ...(message.viewId === undefined ? {} : { viewId: message.viewId }),
        ...(message.gone === undefined ? {} : { gone: message.gone }),
      };
    default:
      return message;
  }
}

/**
 * The WebSocket side of realtime. Each process keeps its own sockets and
 * the channels they subscribed to; messages from every process arrive on
 * the bus (ADR 0009).
 */
export class GridHub {
  private readonly sockets = new Map<WebSocket, SocketState>();
  /** The sockets of each channel: a message goes to these, and no further. */
  private readonly subscribers = new Map<string, Set<WebSocket>>();
  /** How many sockets each account has open on this process. */
  private readonly perAccount = new Map<string, number>();
  /** Counts the changes of rights heard, to catch one during a check. */
  private rightsHeard = 0;
  /**
   * When each channel last carried a change, on this process's clock, for
   * as long as a page may ask about it (ADR 0193).
   */
  private readonly changedAt = new Map<string, number>();
  private sweptAt = 0;
  /** When the bus last came back: what it carried meanwhile is lost. */
  private lostAt = Number.NEGATIVE_INFINITY;
  /** The last round of checks started. */
  private round = 0;
  private checking: Promise<void> | undefined;
  /** Counts the checks asked for: one asked during a check makes another. */
  private checksAsked = 0;

  /** Open browser sockets on this process. */
  connections(): number {
    return this.sockets.size;
  }

  constructor(
    private readonly bus: Bus,
    private readonly authorize: GridAuthorizer,
    private readonly log: (
      level: "warn" | "error",
      error: unknown,
      message: string,
    ) => void,
    private readonly sessionIdentities?: SessionIdentities,
    private readonly channelRights?: ChannelRights,
  ) {
    this.bus.onMessage((channel, payload) => {
      if (channel === RIGHTS_CHANNEL) {
        this.rightsHeard += 1;
        void this.recheck();
        return;
      }
      const message = relayed(payload);
      if (!message) {
        return;
      }
      // Who is where is nothing a page reads.
      if (message.type !== "presence") this.changed(channel);
      // Only the channel's own sockets: a busy table does not cost the
      // tabs open on every other one.
      const sockets = this.subscribers.get(channel);
      if (!sockets) return;
      const whole = JSON.stringify(message);
      const reduced = JSON.stringify(withoutRowOrField(message));
      for (const socket of sockets) {
        const hearing = this.sockets.get(socket)?.channels.get(channel)
          ?.right.hearing;
        const data =
          hearing === "rows"
            ? whole
            : hearing === "changes"
              ? reduced
              : undefined;
        if (data !== undefined) this.transmit(socket, data);
      }
    });
    // Messages sent while the listener was down are lost, a change of
    // rights among them: every open tab re-reads what it shows.
    this.bus.onReconnect(() => {
      this.lostAt = performance.now();
      for (const [socket, state] of this.sockets) {
        for (const channel of state.channels.keys()) {
          this.haveReadAgain(socket, channel);
        }
      }
      this.rightsHeard += 1;
      void this.recheck();
    });
  }

  /** A change heard on a channel; one quiet past what a page asks leaves. */
  private changed(channel: string): void {
    const now = performance.now();
    this.changedAt.set(channel, now);
    if (now - this.sweptAt < ASKED_BACK_MS + HEARD_MARGIN_MS) return;
    this.sweptAt = now;
    for (const [name, at] of this.changedAt) {
      if (now - at > ASKED_BACK_MS + HEARD_MARGIN_MS)
        this.changedAt.delete(name);
    }
  }

  /**
   * Whether a channel may have changed after a page began reading what it
   * shows and before the page followed it here: a page whose first link
   * opened reads nothing twice, unless something came in between.
   */
  private missed(
    channel: string,
    receivedAt: number,
    since: number | undefined,
  ): boolean {
    if (since === undefined) return false;
    const from = receivedAt - Math.min(since, ASKED_BACK_MS) - HEARD_MARGIN_MS;
    return (
      this.lostAt >= from || (this.changedAt.get(channel) ?? -Infinity) >= from
    );
  }

  /**
   * Every message to a socket goes through here: one that stopped reading
   * is closed instead of being kept in memory without bound.
   */
  private transmit(socket: WebSocket, data: string): void {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      websocketRefused("slow_reader");
      this.log("warn", undefined, "realtime reader too slow, closed");
      socket.close(1013, "Too slow");
      return;
    }
    socket.send(data);
  }

  /**
   * Takes a signed-in socket. `early` is what the page sent while its
   * session was looked up, handled first and in order, each dated from
   * when it came: a page subscribes as soon as its link opens. One tab is
   * one socket: `allowed` is many tabs, as Administration sets it, and
   * refuses an account's flood.
   */
  add(
    socket: WebSocket,
    userId: string,
    name = "",
    early: readonly HeldMessage[] = [],
    sessionTokenHash = "",
    allowed: number = ceilingOf("sockets.per_account"),
  ): void {
    const open = this.perAccount.get(userId) ?? 0;
    if (open >= allowed) {
      websocketRefused("too_many_sockets");
      this.log("warn", undefined, "too many sockets for one account");
      socket.close(1013, "Too many connections");
      return;
    }
    this.perAccount.set(userId, open + 1);
    const state: SocketState = {
      tab: randomBytes(9).toString("base64url"),
      channels: new Map(),
      present: new Set(),
      userId,
      name: cutTo(name, 80),
      sessionTokenHash,
      queue: Promise.resolve(),
      queued: 0,
      alive: true,
      pingToken: null,
      presenceTokens: PRESENCE_BURST,
      presenceAt: Date.now(),
    };
    this.sockets.set(socket, state);
    // Only the answer to the ping under way: a client that reads nothing
    // cannot know it, however many pongs it sends unasked.
    socket.on("pong", (data: unknown) => {
      if (
        state.pingToken &&
        Buffer.isBuffer(data) &&
        data.equals(state.pingToken)
      ) {
        state.alive = true;
        state.pingToken = null;
      }
    });
    this.transmit(socket, JSON.stringify({ type: "hello" }));
    // Authorization is asynchronous: without a queue, an unsubscribe sent
    // just before a subscribe could finish last and silence the channel.
    const enqueue = (task: () => Promise<void>) => {
      state.queued += 1;
      state.queue = state.queue
        .then(task)
        .catch((error: unknown) => this.log("error", error, "realtime failed"))
        .then(() => {
          state.queued -= 1;
        });
    };
    const take = (raw: unknown, receivedAt: number) => {
      if (state.queued >= MAX_QUEUED_MESSAGES) {
        if (socket.readyState === socket.OPEN) {
          websocketRefused("too_many_messages");
          this.log("warn", undefined, "realtime client sends too fast");
          socket.close(1008, "Too many messages");
        }
        return;
      }
      const text = rawText(raw);
      enqueue(() => this.onDeclared(socket, state, text, receivedAt));
    };
    // A first subscription asks what changed since the page began reading
    // (ADR 0193): one held while the session was looked up is dated from
    // when it came, or a slow lookup would hide a change from it.
    for (const held of early) take(held.raw, held.at);
    socket.on("message", (raw: unknown) => {
      take(raw, performance.now());
    });
    socket.on("close", () => {
      enqueue(() => this.remove(socket, state));
    });
  }

  /**
   * One heartbeat round (ADR 0049). A socket that did not answer the last
   * ping is dead (a laptop asleep, a dropped NAT entry) and is cut, which
   * tells the others its presence is gone. The rest are pinged, with
   * something to send back, and sent a message the page can see too: a
   * browser hides pings from it.
   */
  beat(): void {
    for (const [socket, state] of this.sockets) {
      if (!state.alive) {
        socket.terminate();
        continue;
      }
      if (socket.readyState !== socket.OPEN) continue;
      state.alive = false;
      state.pingToken = randomBytes(8);
      socket.ping(state.pingToken);
      this.transmit(socket, BEAT);
    }
  }

  /**
   * Closes the sockets whose session is over (expired, ended elsewhere, of
   * an account since disabled) or holds another person's rights than when
   * they opened, as acting starts or ends. A socket that sends nothing is checked
   * here, since nothing else looks at it; one question covers them all.
   */
  async endExpiredSessions(): Promise<number> {
    const hashes = new Set<string>();
    for (const state of this.sockets.values()) {
      if (state.sessionTokenHash) hashes.add(state.sessionTokenHash);
    }
    if (hashes.size === 0 || !this.sessionIdentities) return 0;
    const live = await this.sessionIdentities([...hashes]);
    let closed = 0;
    for (const [socket, state] of this.sockets) {
      if (!state.sessionTokenHash) continue;
      const identity = live.get(state.sessionTokenHash);
      if (identity === state.userId) continue;
      if (socket.readyState !== socket.OPEN) continue;
      closeForIdentity(socket, identity);
      closed += 1;
    }
    return closed;
  }

  /**
   * Asks again whether each socket's session and channels still hold: at
   * each heartbeat, for what ends with nobody saying so (an opening's hour,
   * a change made elsewhere), and at once when a process says rights
   * changed. Calls during a check make one more after it, not one each.
   */
  recheck(): Promise<void> {
    this.checksAsked += 1;
    if (this.checking) return this.checking;
    this.checking = this.runChecks().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }

  private async runChecks(): Promise<void> {
    let answered = -1;
    while (answered !== this.checksAsked) {
      answered = this.checksAsked;
      try {
        await this.endExpiredSessions();
        await this.checkChannels();
      } catch (error) {
        // The next heartbeat asks again.
        this.log("error", error, "realtime failed");
        return;
      }
    }
  }

  /**
   * One question for every socket. A page whose right to a channel moved
   * (their attribute, a rule of rows or fields) is told to read again, and
   * no other is. A channel no longer allowed is left, and its page told the
   * same, which is refused; a channel subscribed while this was reading has
   * an answer of its own and is left alone.
   */
  private async checkChannels(): Promise<void> {
    if (!this.channelRights) return;
    const wanted = new Map<string, Set<string>>();
    for (const state of this.sockets.values()) {
      if (state.channels.size === 0) continue;
      const channels = wanted.get(state.userId) ?? new Set<string>();
      for (const channel of state.channels.keys()) {
        channels.add(channel.slice("grid:".length));
      }
      wanted.set(state.userId, channels);
    }
    if (wanted.size === 0) return;
    this.round += 1;
    const round = this.round;
    const rights = await this.channelRights(wanted);
    for (const [socket, state] of this.sockets) {
      for (const [channel, followed] of state.channels) {
        if (followed.since >= round) continue;
        const right = rights
          .get(state.userId)
          ?.get(channel.slice("grid:".length));
        if (!right) {
          this.leave(socket, state, channel);
          continue;
        }
        const moved = right.print !== followed.right.print;
        followed.right = right;
        if (moved) this.haveReadAgain(socket, channel);
      }
    }
  }

  /** Has the page read again what it shows of a channel. */
  private haveReadAgain(socket: WebSocket, channel: string): void {
    const name = channel.slice("grid:".length);
    this.transmit(socket, JSON.stringify({ type: "stale", channel: name }));
  }

  /** The socket no longer follows this channel: the others see it go. */
  private leave(socket: WebSocket, state: SocketState, channel: string): void {
    state.channels.delete(channel);
    this.unfollow(channel, socket);
    this.haveReadAgain(socket, channel);
    void this.sayGone(state, channel);
  }

  /**
   * Tells a channel's others that this tab left it, when it had told them
   * where it was. The same person's other tabs stay where they are.
   */
  private async sayGone(state: SocketState, channel: string): Promise<void> {
    if (!state.present.delete(channel)) return;
    try {
      await this.bus.publish(
        channel,
        JSON.stringify({
          type: "presence",
          channel: channel.slice("grid:".length),
          tab: state.tab,
          userId: state.userId,
          name: state.name,
          gone: true,
        }),
      );
    } catch (error) {
      // The others stop showing it by themselves, a while after its last word.
      this.log("error", error, "realtime failed");
    }
  }

  /** This account's right to a channel now; undefined if it has none. */
  private async rightTo(
    userId: string,
    channel: string,
  ): Promise<ChannelRight | undefined> {
    if (!this.channelRights) return { hearing: "rows", print: "" };
    const rights = await this.channelRights(
      new Map([[userId, new Set([channel])]]),
    );
    return rights.get(userId)?.get(channel);
  }

  /** Another process's sockets are told of a closing here. */
  private announceClosing(): void {
    void publishRightsChanged(this.bus, (error) => {
      this.log("error", error, "realtime failed");
    });
  }

  /** Beats every `everyMs` until the returned function stops it. */
  startHeartbeat(everyMs = BEAT_MS): () => void {
    const timer = setInterval(() => {
      this.beat();
      void this.recheck();
    }, everyMs);
    timer.unref();
    return () => {
      clearInterval(timer);
    };
  }

  /**
   * Closes an account's sockets in this process once its sessions are
   * ended, and has the others look at theirs.
   */
  closeUser(userId: string): number {
    let closed = 0;
    for (const [socket, state] of this.sockets) {
      if (state.userId !== userId) continue;
      if (socket.readyState !== socket.OPEN) continue;
      socket.close(4401, "Unauthorized");
      closed += 1;
    }
    this.announceClosing();
    return closed;
  }

  /**
   * Closes sockets opened with one session cookie. Logout ends that
   * session only: other devices of the same account keep their links.
   */
  closeSession(tokenHash: string, code: 4000 | 4401 = 4401): number {
    if (!tokenHash) return 0;
    let closed = 0;
    for (const [socket, state] of this.sockets) {
      if (state.sessionTokenHash !== tokenHash) continue;
      if (socket.readyState !== socket.OPEN) continue;
      socket.close(code, code === 4401 ? "Unauthorized" : "Reauthorize");
      closed += 1;
    }
    this.announceClosing();
    return closed;
  }

  /** Closes every socket in this process but one account's. */
  closeAllBut(userId: string): number {
    let closed = 0;
    for (const [socket, state] of this.sockets) {
      if (state.userId === userId) continue;
      if (socket.readyState !== socket.OPEN) continue;
      socket.close(4401, "Unauthorized");
      closed += 1;
    }
    this.announceClosing();
    return closed;
  }

  private follow(channel: string, socket: WebSocket): void {
    const sockets = this.subscribers.get(channel) ?? new Set<WebSocket>();
    sockets.add(socket);
    this.subscribers.set(channel, sockets);
  }

  private unfollow(channel: string, socket: WebSocket): void {
    const sockets = this.subscribers.get(channel);
    if (!sockets) return;
    sockets.delete(socket);
    // A channel nobody follows leaves no entry behind.
    if (sockets.size === 0) this.subscribers.delete(channel);
  }

  private async remove(socket: WebSocket, state: SocketState): Promise<void> {
    this.sockets.delete(socket);
    const open = (this.perAccount.get(state.userId) ?? 1) - 1;
    if (open > 0) this.perAccount.set(state.userId, open);
    else this.perAccount.delete(state.userId);
    for (const channel of state.channels.keys()) {
      this.unfollow(channel, socket);
    }
    for (const channel of [...state.present]) {
      await this.sayGone(state, channel);
    }
  }

  /** A message from a page, run under what its kind asks. */
  private onDeclared(
    socket: WebSocket,
    state: SocketState,
    raw: string,
    receivedAt: number,
  ): Promise<void> {
    const kind = messageKind(raw);
    return runDeclared(
      `ws.${kind ?? "invalid"}`,
      kind ? MESSAGE_ASKS[kind] : { exception: "socket" },
      () => this.onClient(socket, state, raw, receivedAt),
      (message) =>
        this.log("warn", new Error(message), "undeclared permission"),
    );
  }

  private async onClient(
    socket: WebSocket,
    state: SocketState,
    raw: string,
    receivedAt: number,
  ): Promise<void> {
    if (!this.sockets.has(socket) || socket.readyState !== socket.OPEN) {
      return;
    }
    const parsed = parseClientMessage(raw);
    if (!parsed) {
      this.transmit(
        socket,
        JSON.stringify({ type: "error", message: "Invalid message" }),
      );
      return;
    }
    // Leaving a channel asks for no right, and works with the database down.
    if (parsed.type === "unsubscribe") {
      const left = gridChannel(parsed.channel);
      state.channels.delete(left);
      this.unfollow(left, socket);
      await this.sayGone(state, left);
      return;
    }
    // Before anything is asked of the database: this one is a hint, and
    // the page says it again within seconds.
    if (parsed.type === "presence" && !this.mayTellPresence(state)) {
      return;
    }
    // Read before the checks: a change of rights heard after this may
    // not be in what they answer.
    const heardBefore = this.rightsHeard;
    if (state.sessionTokenHash && this.sessionIdentities) {
      try {
        const identity = (
          await this.sessionIdentities([state.sessionTokenHash])
        ).get(state.sessionTokenHash);
        if (identity !== state.userId) {
          closeForIdentity(socket, identity);
          return;
        }
      } catch (error) {
        this.log("error", error, "realtime failed");
        socket.close(1011, "Internal error");
        return;
      }
    }
    let decision: GridDecision;
    try {
      decision = await this.authorize(state.userId, parsed.channel);
    } catch (error) {
      this.log("error", error, "realtime failed");
      this.reject(socket);
      return;
    }
    if (decision !== "ok") {
      this.log(
        "warn",
        undefined,
        decision === "enroll" ? "mfa enrollment required" : "access denied",
      );
      // Refused a read: it no longer follows the channel either.
      const followed = gridChannel(parsed.channel);
      if (state.channels.has(followed)) {
        this.leave(socket, state, followed);
      }
      this.reject(socket);
      return;
    }
    try {
      const channel = gridChannel(parsed.channel);
      if (parsed.type === "subscribe") {
        if (
          !state.channels.has(channel) &&
          state.channels.size >= MAX_CHANNELS_PER_SOCKET
        ) {
          this.reject(socket);
          return;
        }
        const right = await this.rightTo(state.userId, parsed.channel);
        if (!right) {
          this.reject(socket);
          return;
        }
        state.channels.set(channel, { right, since: this.round });
        this.follow(channel, socket);
        // Followed from here: what came in while the page was reading, it
        // reads again (ADR 0193).
        this.transmit(
          socket,
          JSON.stringify(
            this.missed(channel, receivedAt, parsed.since)
              ? { type: "subscribed", channel: parsed.channel, missed: true }
              : { type: "subscribed", channel: parsed.channel },
          ),
        );
        // Rights changed while this was being answered: ask again now.
        if (heardBefore !== this.rightsHeard) void this.recheck();
        return;
      }
      // Every other message returned above: this one says where it is.
      if (!state.channels.has(channel)) return;
      state.present.add(channel);
      await this.bus.publish(
        channel,
        JSON.stringify({
          ...parsed,
          tab: state.tab,
          userId: state.userId,
          name: state.name,
        }),
      );
    } catch (error) {
      this.log("error", error, "realtime failed");
      this.reject(socket);
    }
  }

  private reject(socket: WebSocket): void {
    this.transmit(
      socket,
      JSON.stringify({ type: "error", message: "Request rejected" }),
    );
  }

  /** A burst as someone moves across cells, then a few a second. */
  private mayTellPresence(state: SocketState): boolean {
    const now = Date.now();
    state.presenceTokens = Math.min(
      PRESENCE_BURST,
      state.presenceTokens +
        ((now - state.presenceAt) / 1000) * PRESENCE_PER_SECOND,
    );
    state.presenceAt = now;
    if (state.presenceTokens < 1) return false;
    state.presenceTokens -= 1;
    return true;
  }
}
