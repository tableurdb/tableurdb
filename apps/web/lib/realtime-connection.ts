/**
 * The page's one realtime connection (ADRs 0009, 0049).
 *
 * Its messages are hints ("these rows changed"); the truth is what a page
 * reads. So after any gap in the stream, every subscriber re-reads what it
 * shows (`resync`):
 * - when a channel is subscribed again on a new connection, at the
 *   server's `subscribed` and not before, or a change made in between
 *   would be missed;
 * - at a first `subscribed` that says the channel changed while the page
 *   was reading what it shows (`missed`, ADR 0193): each subscribe says
 *   how long the page has been reading it;
 * - when the server says it lost messages itself (`stale`).
 *
 * "Open" means something: the server beats every 25 s, and a link silent
 * for longer than `silentMs` is dead, closed, and opened again. The
 * network coming back, or the tab shown again, reconnects at once; the
 * server answering a call of the page brings the next try forward. After
 * `downAfterMs` without an open link, the page says so.
 */
import type { JobKind, JobStatus } from "@tableurdb/core";

export type ServerMessage =
  | {
      type: "rows";
      channel: string;
      op: "insert" | "update" | "delete" | "refresh";
      rowIds: string[];
    }
  | { type: "stale"; channel: string }
  | { type: "catalog"; channel: string }
  | { type: "views"; channel: string; tableId: string }
  | { type: "comments"; channel: string }
  | { type: "notification"; channel: string }
  | {
      type: "job";
      channel: string;
      jobId: string;
      kind: JobKind;
      status: JobStatus;
      done: number;
      total: number | null;
    }
  | {
      type: "presence";
      channel: string;
      /** The tab it is said of: one person may have the table open in two. */
      tab: string;
      userId: string;
      name: string;
      viewId?: string;
      rowId?: string;
      column?: string;
      gone?: boolean;
    }
  | { type: "subscribed"; channel: string; missed?: boolean }
  | {
      type: "hello" | "beat" | "error";
      channel?: string;
    };

export type Subscriber = {
  message: (message: ServerMessage) => void;
  /** Re-read everything shown from this channel: messages may be lost. */
  resync: () => void;
  /** The server follows the channel for this page, from now on: say to it. */
  followed?: () => void;
};

type ConnectionSettings = {
  url: () => string;
  open: (url: string) => WebSocket;
  /** Without an open link this long, the page says so. */
  downAfterMs?: number;
  /** A link that says nothing this long is dead. */
  silentMs?: number;
  /** 0 to 1, for the jitter of reconnections. */
  random?: () => number;
};

const OPEN = 1;

/** A subscribe, with how long the page has been reading the channel. */
function subscribeMessage(name: string, channel: Channel) {
  return {
    type: "subscribe",
    channel: name,
    since: Math.max(0, Date.now() - channel.openedAt),
  };
}
const UNAUTHORIZED = 4401;
const MAX_RETRY_MS = 30_000;
/** How soon a link is tried once the server is known to answer. */
const ANSWERED_RETRY_MS = 1_000;

type Channel = {
  subscribers: Set<Subscriber>;
  /** A link was lost while it was wanted: re-read once subscribed again. */
  resyncOnAck: boolean;
  /** When the page began reading what the channel shows. */
  openedAt: number;
};

export class Connection {
  private link: WebSocket | null = null;
  /** Links closed or failed so far: none on a page that loaded fine. */
  private losses = 0;
  private readonly channels = new Map<string, Channel>();
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAt = 0;
  /** A try was brought forward since the last one made in its turn. */
  private hastened = false;
  /** A link was lost, or never opened, since the last one that did. */
  private cutOff = false;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private downTimer: ReturnType<typeof setTimeout> | null = null;
  private heardAt = 0;
  private down = false;
  private stopped = true;
  private readonly downListeners = new Set<() => void>();
  private readonly backListeners = new Set<() => void>();
  private readonly unauthorizedListeners = new Set<() => void>();
  private readonly downAfterMs: number;
  private readonly silentMs: number;
  private readonly random: () => number;

  constructor(private readonly settings: ConnectionSettings) {
    this.downAfterMs = settings.downAfterMs ?? 10_000;
    this.silentMs = settings.silentMs ?? 65_000;
    this.random = settings.random ?? Math.random;
  }

  start(): void {
    this.stopped = false;
    this.armDown();
    // On the next tick: a start undone at once (Strict Mode mounts twice)
    // then opens no link at all.
    this.retryTimer = setTimeout(() => {
      this.connect();
    }, 0);
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    const link = this.link;
    this.link = null;
    link?.close();
    this.setDown(false);
  }

  /** The network is back or the tab is shown: check the link now. */
  wake(): void {
    if (this.stopped) return;
    if (this.link?.readyState === OPEN) {
      if (Date.now() - this.heardAt > this.silentMs) this.drop();
      return;
    }
    if (this.link) return;
    this.reconnect();
  }

  /** Opens a link now, without waiting for the next try. */
  reconnect(): void {
    if (this.stopped || this.link) return;
    this.retry = 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.connect();
  }

  /**
   * The server answered a call of the page: it is there, and the next try
   * comes within the second instead of waiting its turn. Once per turn:
   * a network that lets calls through and no link would otherwise be
   * tried again at every answer.
   */
  answered(): void {
    if (this.stopped || !this.retryTimer || this.hastened) return;
    if (this.retryAt - Date.now() <= ANSWERED_RETRY_MS) return;
    this.hastened = true;
    clearTimeout(this.retryTimer);
    this.tryIn(ANSWERED_RETRY_MS, { inTurn: false });
  }

  isDown(): boolean {
    return this.down;
  }

  onDownChange(listener: () => void): () => void {
    this.downListeners.add(listener);
    return () => {
      this.downListeners.delete(listener);
    };
  }

  /** A link opened after one was lost: the server is back. */
  onBack(listener: () => void): () => void {
    this.backListeners.add(listener);
    return () => {
      this.backListeners.delete(listener);
    };
  }

  /** The server closed the link because the session is over. */
  onUnauthorized(listener: () => void): () => void {
    this.unauthorizedListeners.add(listener);
    return () => {
      this.unauthorizedListeners.delete(listener);
    };
  }

  send(message: Record<string, unknown>): void {
    if (this.link?.readyState === OPEN) {
      this.link.send(JSON.stringify(message));
    }
  }

  subscribe(name: string, subscriber: Subscriber): () => void {
    let channel = this.channels.get(name);
    if (!channel) {
      // Added while cut off: what it reads now may change before the link
      // is back. On a page still loading, the first link is not a loss.
      channel = {
        subscribers: new Set(),
        resyncOnAck: this.losses > 0 && this.link?.readyState !== OPEN,
        openedAt: Date.now(),
      };
      this.channels.set(name, channel);
      this.send(subscribeMessage(name, channel));
    }
    channel.subscribers.add(subscriber);
    return () => {
      const current = this.channels.get(name);
      current?.subscribers.delete(subscriber);
      if (current && current.subscribers.size === 0) {
        this.channels.delete(name);
        this.send({ type: "unsubscribe", channel: name });
      }
    };
  }

  private connect(): void {
    this.retryTimer = null;
    if (this.stopped) return;
    const link = this.settings.open(this.settings.url());
    this.link = link;
    link.onopen = () => {
      if (this.link !== link) return;
      this.retry = 0;
      this.hastened = false;
      this.heard();
      if (this.downTimer) clearTimeout(this.downTimer);
      this.downTimer = null;
      this.setDown(false);
      for (const [name, channel] of this.channels) {
        this.send(subscribeMessage(name, channel));
      }
      if (!this.cutOff) return;
      this.cutOff = false;
      for (const listener of [...this.backListeners]) listener();
    };
    link.onmessage = (event) => {
      if (this.link !== link) return;
      this.heard();
      this.deliver(event.data);
    };
    link.onclose = (event) => {
      this.lost(link, event.code);
    };
  }

  /** The link closed, failed to open, or went silent: try again later. */
  private lost(link: WebSocket, code: number): void {
    if (this.link !== link) return;
    this.link = null;
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
    if (this.stopped) return;
    this.losses += 1;
    this.cutOff = true;
    for (const channel of this.channels.values()) channel.resyncOnAck = true;
    if (code === UNAUTHORIZED) {
      for (const listener of [...this.unauthorizedListeners]) listener();
    }
    this.armDown();
    const delay = Math.min(MAX_RETRY_MS, 500 * 2 ** this.retry);
    this.retry += 1;
    this.tryIn(delay, { inTurn: true });
  }

  /** Tries a link after `delay`, a fifth sooner or later. */
  private tryIn(delay: number, { inTurn }: { inTurn: boolean }): void {
    const wait = delay * (0.8 + 0.4 * this.random());
    this.retryAt = Date.now() + wait;
    this.retryTimer = setTimeout(() => {
      if (inTurn) this.hastened = false;
      this.connect();
    }, wait);
  }

  private deliver(data: unknown): void {
    let message: ServerMessage;
    try {
      message = JSON.parse(String(data)) as ServerMessage;
    } catch {
      return;
    }
    const name = "channel" in message ? message.channel : undefined;
    if (!name) return;
    const channel = this.channels.get(name);
    if (!channel) return;
    if (message.type === "subscribed") {
      // Live again from here: what happened while the link was lost, or
      // while the page was reading, is read now, not before, or a change
      // made in between would be missed.
      if (channel.resyncOnAck || message.missed === true) {
        channel.resyncOnAck = false;
        for (const subscriber of [...channel.subscribers]) subscriber.resync();
      }
      for (const subscriber of [...channel.subscribers]) {
        subscriber.followed?.();
      }
      return;
    }
    if (message.type === "stale") {
      for (const subscriber of [...channel.subscribers]) subscriber.resync();
      return;
    }
    for (const subscriber of [...channel.subscribers]) {
      subscriber.message(message);
    }
  }

  /** Something came in: the link is alive for another `silentMs`. */
  private heard(): void {
    this.heardAt = Date.now();
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => {
      this.drop();
    }, this.silentMs);
  }

  /**
   * A link that went silent is closed here. A dead link may never report
   * its close, so it is counted lost now, and the next one opens at once.
   */
  private drop(): void {
    const link = this.link;
    if (!link) return;
    this.retry = 0;
    link.close();
    this.lost(link, 1006);
  }

  /** Says the page is cut off if no link opens within `downAfterMs`. */
  private armDown(): void {
    if (this.downTimer || this.down) return;
    this.downTimer = setTimeout(() => {
      this.downTimer = null;
      this.setDown(true);
    }, this.downAfterMs);
  }

  private setDown(down: boolean): void {
    if (this.down === down) return;
    this.down = down;
    for (const listener of [...this.downListeners]) listener();
  }

  private clearTimers(): void {
    for (const timer of [this.retryTimer, this.silenceTimer, this.downTimer]) {
      if (timer) clearTimeout(timer);
    }
    this.retryTimer = null;
    this.silenceTimer = null;
    this.downTimer = null;
  }
}
