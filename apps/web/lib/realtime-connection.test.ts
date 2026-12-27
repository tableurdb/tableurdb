import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection, type ServerMessage } from "./realtime-connection";

/** A WebSocket the test opens, feeds, and cuts. */
class FakeLink {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  readonly sent: Array<Record<string, unknown>> = [];
  closed = false;

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  accept(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(message: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  cut(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function setup(onUnauthorized = vi.fn(), random = () => 0.5) {
  const links: FakeLink[] = [];
  const connection = new Connection({
    url: () => "wss://grid.test/ws",
    open: () => {
      const link = new FakeLink();
      links.push(link);
      return link as unknown as WebSocket;
    },
    random,
  });
  connection.onUnauthorized(onUnauthorized);
  const message = vi.fn<(message: ServerMessage) => void>();
  const resync = vi.fn<() => void>();
  connection.start();
  vi.advanceTimersByTime(0);
  return { connection, links, message, resync, onUnauthorized };
}

/** The last link, which the connection is using. */
function current(links: FakeLink[]): FakeLink {
  const link = links.at(-1);
  if (!link) throw new Error("no link opened");
  return link;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("realtime connection", () => {
  it("re-reads nothing on a page whose first link opened", () => {
    const { connection, links, message, resync } = setup();
    connection.subscribe("t1", { message, resync });
    current(links).accept();
    expect(current(links).sent).toEqual([
      { type: "subscribe", channel: "t1", since: 0 },
    ]);
    current(links).receive({ type: "subscribed", channel: "t1" });
    current(links).receive({
      type: "rows",
      channel: "t1",
      op: "update",
      rowIds: ["r1"],
    });
    expect(resync).not.toHaveBeenCalled();
    expect(message).toHaveBeenCalledOnce();
  });

  it("re-reads after a lost link, once subscribed again and not before", () => {
    const { connection, links, message, resync } = setup();
    connection.subscribe("t1", { message, resync });
    current(links).accept();
    current(links).receive({ type: "subscribed", channel: "t1" });
    current(links).cut();
    vi.advanceTimersByTime(500);
    expect(links).toHaveLength(2);
    current(links).accept();
    expect(current(links).sent).toEqual([
      { type: "subscribe", channel: "t1", since: 500 },
    ]);
    expect(resync).not.toHaveBeenCalled();
    current(links).receive({ type: "subscribed", channel: "t1" });
    current(links).receive({ type: "subscribed", channel: "t1" });
    expect(resync).toHaveBeenCalledOnce();
  });

  it("tells a page each time the server follows a channel for it", () => {
    const { connection, links, message, resync } = setup();
    const followed = vi.fn<() => void>();
    connection.subscribe("t1", { message, resync, followed });
    current(links).accept();
    expect(followed).not.toHaveBeenCalled();
    current(links).receive({ type: "subscribed", channel: "t1" });
    expect(followed).toHaveBeenCalledOnce();
    current(links).receive({ type: "stale", channel: "t1" });
    current(links).receive({ type: "subscribed", channel: "t2" });
    expect(followed).toHaveBeenCalledOnce();
    current(links).cut();
    vi.advanceTimersByTime(500);
    current(links).accept();
    current(links).receive({ type: "subscribed", channel: "t1" });
    expect(followed).toHaveBeenCalledTimes(2);
  });

  it("re-reads a channel opened while cut off, once the link is back", () => {
    const { connection, links, message, resync } = setup();
    current(links).accept();
    current(links).cut();
    connection.subscribe("t2", { message, resync });
    vi.advanceTimersByTime(500);
    current(links).accept();
    current(links).receive({ type: "subscribed", channel: "t2" });
    expect(resync).toHaveBeenCalledOnce();
  });

  it("re-reads at a first subscribe the server says came after a change", () => {
    const { connection, links, message, resync } = setup();
    connection.subscribe("t1", { message, resync });
    current(links).accept();
    current(links).receive({ type: "subscribed", channel: "t1", missed: true });
    expect(resync).toHaveBeenCalledOnce();
    expect(message).not.toHaveBeenCalled();
  });

  it("says how long the page has been reading a channel when it subscribes", () => {
    const { connection, links, message, resync } = setup();
    connection.subscribe("t1", { message, resync });
    vi.advanceTimersByTime(300);
    current(links).accept();
    connection.subscribe("t2", { message, resync });
    expect(current(links).sent).toEqual([
      { type: "subscribe", channel: "t1", since: 300 },
      { type: "subscribe", channel: "t2", since: 0 },
    ]);
    current(links).receive({
      type: "subscribed",
      channel: "t1",
      missed: false,
    });
    expect(resync).not.toHaveBeenCalled();
  });

  it("re-reads when the server says it lost messages", () => {
    const { connection, links, message, resync } = setup();
    connection.subscribe("t1", { message, resync });
    current(links).accept();
    current(links).receive({ type: "stale", channel: "t1" });
    expect(resync).toHaveBeenCalledOnce();
    expect(message).not.toHaveBeenCalled();
  });

  it("drops a link that went silent and opens another", () => {
    const { links } = setup();
    current(links).accept();
    vi.advanceTimersByTime(60_000);
    current(links).receive({ type: "beat" });
    vi.advanceTimersByTime(60_000);
    expect(links[0]?.closed).toBe(false);
    vi.advanceTimersByTime(5_000);
    expect(links[0]?.closed).toBe(true);
    vi.advanceTimersByTime(500);
    expect(links).toHaveLength(2);
  });

  it("says the page is cut off only after 10 s without a link", () => {
    const { connection, links } = setup();
    const changed = vi.fn();
    connection.onDownChange(changed);
    current(links).accept();
    current(links).cut();
    vi.advanceTimersByTime(500);
    current(links).accept();
    vi.advanceTimersByTime(20_000);
    expect(connection.isDown()).toBe(false);

    current(links).cut();
    vi.advanceTimersByTime(9_999);
    expect(connection.isDown()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(connection.isDown()).toBe(true);
    current(links).accept();
    expect(connection.isDown()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("opens a link at once when woken, instead of waiting", () => {
    const { connection, links } = setup();
    current(links).cut();
    vi.advanceTimersByTime(500);
    current(links).cut();
    expect(links).toHaveLength(2);
    connection.wake();
    expect(links).toHaveLength(3);
    connection.wake();
    expect(links).toHaveLength(3);
    // The try that was due is called off: no second link beside it.
    vi.advanceTimersByTime(60_000);
    expect(links).toHaveLength(3);
  });

  it("brings the next try forward once the server answers a call, once per turn", () => {
    const { connection, links } = setup();
    /** Cut until the next try is due in 16 s. */
    for (const wait of [500, 1_000, 2_000, 4_000, 8_000]) {
      current(links).cut();
      vi.advanceTimersByTime(wait);
    }
    current(links).cut();
    expect(links).toHaveLength(6);
    connection.answered();
    connection.answered();
    vi.advanceTimersByTime(999);
    expect(links).toHaveLength(6);
    vi.advanceTimersByTime(1);
    expect(links).toHaveLength(7);

    // It failed all the same: the network lets no link through. The next
    // one waits its turn, whatever the server answers meanwhile.
    current(links).cut();
    connection.answered();
    vi.advanceTimersByTime(29_999);
    expect(links).toHaveLength(7);
    vi.advanceTimersByTime(1);
    expect(links).toHaveLength(8);
    current(links).cut();
    connection.answered();
    vi.advanceTimersByTime(1_000);
    expect(links).toHaveLength(9);

    // With a link, or one about to be tried, an answer changes nothing.
    current(links).accept();
    connection.answered();
    current(links).cut();
    connection.answered();
    vi.advanceTimersByTime(500);
    expect(links).toHaveLength(10);
    connection.stop();
    connection.answered();
    vi.advanceTimersByTime(60_000);
    expect(links).toHaveLength(10);
  });

  it("tells that the server is back when a link opens after one was lost", () => {
    const { connection, links } = setup();
    const back = vi.fn();
    const leave = connection.onBack(back);
    current(links).accept();
    expect(back).not.toHaveBeenCalled();
    current(links).cut();
    vi.advanceTimersByTime(500);
    current(links).cut();
    vi.advanceTimersByTime(1_000);
    expect(back).not.toHaveBeenCalled();
    current(links).accept();
    expect(back).toHaveBeenCalledTimes(1);
    leave();
    current(links).cut();
    vi.advanceTimersByTime(500);
    current(links).accept();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("asks for the session again when the server says it is over", () => {
    const { links, onUnauthorized } = setup();
    current(links).accept();
    current(links).cut(1000);
    expect(onUnauthorized).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    current(links).cut(4401);
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });
  it("waits longer after each failure, up to half a minute, and starts over once a link opens", () => {
    const { links } = setup();
    const waits: number[] = [];
    for (let failure = 0; failure < 8; failure += 1) {
      current(links).cut();
      const before = links.length;
      let waited = 0;
      while (links.length === before) {
        vi.advanceTimersByTime(100);
        waited += 100;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([
      500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ]);
    current(links).accept();
    current(links).cut();
    vi.advanceTimersByTime(499);
    expect(links).toHaveLength(9);
    vi.advanceTimersByTime(1);
    expect(links).toHaveLength(10);
  });

  it("spreads its tries, a fifth either way", () => {
    const early = setup(vi.fn(), () => 0);
    current(early.links).cut();
    vi.advanceTimersByTime(399);
    expect(early.links).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(early.links).toHaveLength(2);
    early.connection.stop();
    const late = setup(vi.fn(), () => 1);
    current(late.links).cut();
    vi.advanceTimersByTime(599);
    expect(late.links).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(late.links).toHaveLength(2);
  });

  it("stops: closes its link, opens no other, and is not said to be cut off", () => {
    const { connection, links } = setup();
    const changed = vi.fn();
    connection.onDownChange(changed);
    current(links).cut();
    vi.advanceTimersByTime(10_000);
    expect(connection.isDown()).toBe(true);
    connection.stop();
    expect(current(links).closed).toBe(true);
    expect(connection.isDown()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
    const opened = links.length;
    vi.advanceTimersByTime(120_000);
    expect(links).toHaveLength(opened);
    connection.wake();
    connection.reconnect();
    expect(links).toHaveLength(opened);
    expect(connection.isDown()).toBe(false);
  });

  it("opens no link when stopped as soon as it started", () => {
    const links: FakeLink[] = [];
    const connection = new Connection({
      url: () => "wss://grid.test/ws",
      open: () => {
        const link = new FakeLink();
        links.push(link);
        return link as unknown as WebSocket;
      },
    });
    connection.start();
    connection.stop();
    vi.advanceTimersByTime(60_000);
    expect(links).toHaveLength(0);
    expect(connection.isDown()).toBe(false);
  });

  it("when woken, drops a link silent past its time and leaves one that speaks", () => {
    const { connection, links } = setup();
    current(links).accept();
    // A hidden tab's timers wait: the clock moves, the silence timer not.
    vi.setSystemTime(Date.now() + 30_000);
    connection.wake();
    expect(current(links).closed).toBe(false);
    vi.setSystemTime(Date.now() + 40_000);
    connection.wake();
    expect(links[0]?.closed).toBe(true);
    vi.advanceTimersByTime(500);
    expect(links).toHaveLength(2);
    // A link still opening is waited for.
    connection.wake();
    connection.reconnect();
    expect(links).toHaveLength(2);
  });

  it("lets a page stop listening", () => {
    const onUnauthorized = vi.fn();
    const { connection, links } = setup(onUnauthorized);
    const changed = vi.fn();
    const stopDown = connection.onDownChange(changed);
    const later = vi.fn();
    const stopUnauthorized = connection.onUnauthorized(later);
    stopDown();
    stopUnauthorized();
    current(links).cut(4401);
    vi.advanceTimersByTime(10_000);
    expect(connection.isDown()).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  it("leaves a channel once its last reader lets go", () => {
    const { connection, links, resync } = setup();
    const first = vi.fn<(message: ServerMessage) => void>();
    const second = vi.fn<(message: ServerMessage) => void>();
    current(links).accept();
    const leaveFirst = connection.subscribe("t1", { message: first, resync });
    const leaveSecond = connection.subscribe("t1", {
      message: second,
      resync,
    });
    expect(current(links).sent).toEqual([
      { type: "subscribe", channel: "t1", since: 0 },
    ]);
    leaveFirst();
    leaveFirst();
    expect(current(links).sent).toHaveLength(1);
    const update = {
      type: "rows",
      channel: "t1",
      op: "update",
      rowIds: ["r1"],
    };
    current(links).receive(update);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(update);
    leaveSecond();
    expect(current(links).sent.at(-1)).toEqual({
      type: "unsubscribe",
      channel: "t1",
    });
    current(links).receive(update);
    expect(second).toHaveBeenCalledOnce();
    // Left, the channel is not asked for again when a link opens.
    current(links).cut();
    vi.advanceTimersByTime(500);
    current(links).accept();
    expect(current(links).sent).toEqual([]);
  });

  it("hears nothing from a link it has left", () => {
    const { connection, links, message, resync } = setup();
    connection.subscribe("t1", { message, resync });
    const old = current(links);
    old.cut();
    vi.advanceTimersByTime(500);
    old.accept();
    old.receive({ type: "rows", channel: "t1", op: "insert", rowIds: [] });
    old.cut(4401);
    expect(old.sent).toEqual([]);
    expect(message).not.toHaveBeenCalled();
    expect(links).toHaveLength(2);
    // Nor does what an old link says keep the new one alive.
    current(links).accept();
    vi.advanceTimersByTime(60_000);
    old.accept();
    old.receive({ type: "beat" });
    vi.advanceTimersByTime(5_000);
    expect(current(links).closed).toBe(true);
  });

  it("passes over what is no message of a channel it reads", () => {
    const { connection, links, message, resync } = setup();
    connection.subscribe("t1", { message, resync });
    current(links).accept();
    current(links).onmessage?.({ data: "not json" });
    current(links).receive({ type: "beat" });
    current(links).receive({ type: "rows", channel: "t2", op: "insert" });
    current(links).receive({ type: "rows", channel: "", op: "insert" });
    expect(message).not.toHaveBeenCalled();
    expect(resync).not.toHaveBeenCalled();
  });

  it("sends nothing while no link is open", () => {
    const { connection, links } = setup();
    connection.send({ type: "presence" });
    expect(current(links).sent).toEqual([]);
    current(links).accept();
    connection.send({ type: "presence" });
    expect(current(links).sent).toEqual([{ type: "presence" }]);
  });
  it("says the page is cut off when its first link never answers", () => {
    const { connection } = setup();
    vi.advanceTimersByTime(9_999);
    expect(connection.isDown()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(connection.isDown()).toBe(true);
  });

  it("is not said cut off for links lost one after another, once one opens", () => {
    const { connection, links } = setup();
    current(links).accept();
    current(links).cut();
    vi.advanceTimersByTime(500);
    current(links).cut();
    vi.advanceTimersByTime(1_000);
    current(links).accept();
    vi.advanceTimersByTime(30_000);
    expect(connection.isDown()).toBe(false);
  });

  it("re-reads nothing for a channel opened once the link is back", () => {
    const { connection, links, message, resync } = setup();
    current(links).accept();
    current(links).cut();
    vi.advanceTimersByTime(500);
    current(links).accept();
    connection.subscribe("t2", { message, resync });
    current(links).receive({ type: "subscribed", channel: "t2" });
    expect(resync).not.toHaveBeenCalled();
  });

  it("opens nothing before it is started", () => {
    const links: FakeLink[] = [];
    const connection = new Connection({
      url: () => "wss://grid.test/ws",
      open: () => {
        const link = new FakeLink();
        links.push(link);
        return link as unknown as WebSocket;
      },
    });
    connection.wake();
    connection.reconnect();
    vi.advanceTimersByTime(60_000);
    expect(links).toHaveLength(0);
    expect(connection.isDown()).toBe(false);
  });
});
