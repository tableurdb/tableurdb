import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "../../lib/realtime-connection";
import type { RowItem } from "../../lib/types";
import { ceilingOf } from "@tableurdb/core";
import type { Groups, Standing } from "./use-rows";

const { read, get, place } = vi.hoisted(() => ({
  read: vi.fn(),
  get: vi.fn(),
  place: vi.fn(),
}));
vi.mock("../../lib/trpc", () => ({
  trpc: {
    rows: {
      read: { query: read },
      get: { query: get },
      place: { query: place },
    },
  },
}));
vi.mock("../../lib/realtime", () => ({ useChannel: () => undefined }));

const { RowPages, countedAgain, readAfter } = await import("./use-rows");
const { Unreached } = await import("../../lib/reach");

const row = (score: number | null) =>
  ({ id: "r1", score }) as unknown as RowItem;

/** A store whose first page holds one row without a score. */
async function loaded() {
  read.mockResolvedValueOnce({
    rows: [row(null)],
    total: 1,
    totalEstimated: false,
    groups: [],
  });
  const store = new RowPages("key", "table", {}, 100);
  store.start();
  await vi.waitFor(() => {
    expect(store.rowAt(0)).toBeDefined();
  });
  return store;
}

/** Has a store's pages be there from before the changes that follow. */
async function settled() {
  vi.useFakeTimers();
  await vi.advanceTimersByTimeAsync(2_000);
}

/** A read the test answers when it chooses. */
function pendingGet() {
  let answer: (value: unknown) => void = () => undefined;
  get.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  return (rows: RowItem[]) => {
    answer({ rows });
  };
}

describe("rows store", () => {
  beforeEach(() => {
    read.mockReset();
    get.mockReset();
    place.mockReset();
  });

  it("says where a row stands, and when it holds no such row", async () => {
    const store = await loaded();
    expect(store.indexOfRow("r1")).toBe(0);
    expect(store.indexOfRow("gone")).toBeUndefined();
    expect(store.indexesOf(new Set(["gone", "r1"]))).toEqual(
      new Map([["r1", 0]]),
    );
  });

  it("asks where a row it does not hold stands, and tells one left out from one not known", async () => {
    const store = await loaded();
    await expect(store.placeOf("r1")).resolves.toBe(0);
    expect(place).not.toHaveBeenCalled();
    place.mockResolvedValueOnce({ before: 375, known: true });
    await expect(store.placeOf("far")).resolves.toBe(375);
    place.mockResolvedValueOnce({ before: null, known: true });
    await expect(store.placeOf("left out")).resolves.toBeNull();
    // Too long to find: the server says so.
    place.mockResolvedValueOnce({ before: null, known: false });
    await expect(store.placeOf("far")).resolves.toBeUndefined();
    place.mockRejectedValueOnce(new Error("offline"));
    await expect(store.placeOf("far")).resolves.toBeUndefined();
    // Another search began: the place is one among rows no longer shown.
    place.mockResolvedValueOnce({ before: 375, known: true });
    const asked = store.placeOf("far");
    store.close();
    await expect(asked).resolves.toBeUndefined();
  });

  it("tells which of some rows the view shows, a read at a time", async () => {
    const store = await loaded();
    const ids = Array.from({ length: 1_001 }, (_, at) => String(at));
    const page = (shown: string[], more = {}) => ({
      rows: shown.map((id) => ({ id })),
      total: null,
      totalEstimated: false,
      groups: [],
      ...more,
    });
    read.mockClear();
    read
      .mockResolvedValueOnce(page(ids.slice(3, 1_000)))
      .mockResolvedValueOnce(page(["1000"]));
    await expect(store.shownAmong(ids)).resolves.toEqual(new Set(ids.slice(3)));
    // Each read has room for all it names.
    expect(read.mock.calls.map(([asked]) => asked as object)).toMatchObject([
      { rowIds: ids.slice(0, 1_000), limit: 1_000 },
      { rowIds: ["1000"], limit: 1 },
    ]);
    // Nothing is said of rows that could not be read, whatever the reason.
    read.mockResolvedValueOnce(page([], { viewFilterBroken: "gone" }));
    await expect(store.shownAmong(["r1"])).resolves.toBeUndefined();
    read.mockRejectedValueOnce(new Error("offline"));
    await expect(store.shownAmong(["r1"])).resolves.toBeUndefined();
    // Another search began: these are not the rows it shows.
    read.mockResolvedValueOnce(page(["r1"]));
    const asked = store.shownAmong(["r1"]);
    store.close();
    await expect(asked).resolves.toBeUndefined();
  });

  it("says whether a row still exists, and nothing when it cannot tell", async () => {
    const store = await loaded();
    get.mockResolvedValueOnce({ rows: [row(null)] });
    await expect(store.rowExists("r1")).resolves.toBe(true);
    expect(get.mock.calls[0]?.[0]).toEqual({
      tableId: "table",
      rowIds: ["r1"],
      timeZone: expect.any(String),
    });
    get.mockResolvedValueOnce({ rows: [] });
    await expect(store.rowExists("r1")).resolves.toBe(false);
    get.mockRejectedValueOnce(new Error("offline"));
    await expect(store.rowExists("r1")).resolves.toBeUndefined();
  });

  it("keeps an edit made while an older read of its row was on the way", async () => {
    const store = await loaded();
    const answer = pendingGet();
    const reading = store.readEdited(["r1"]);
    store.patchLocal("r1", { score: 3 });
    answer([row(null)]);
    await reading;
    expect(store.rowAt(0)).toMatchObject({ score: 3 });
  });

  it("takes the stored row when nothing was edited during the read", async () => {
    const store = await loaded();
    store.patchLocal("r1", { score: 3 });
    const answer = pendingGet();
    const reading = store.readEdited(["r1"]);
    answer([row(4)]);
    await reading;
    expect(store.rowAt(0)).toMatchObject({ score: 4 });
  });

  describe("the row open beside the view", () => {
    const named = (id: string, name: string) =>
      ({ id, name }) as unknown as RowItem;
    const page = (rows: RowItem[]) => ({
      rows,
      total: rows.length,
      totalEstimated: false,
      groups: [],
    });
    /** A store that shows r1 and keeps `far`, which no page holds. */
    async function besideFar() {
      const store = await loaded();
      get.mockResolvedValueOnce({ rows: [named("far", "as read")] });
      store.keep("far");
      expect(store.getSnapshot().apart).toEqual({
        rowId: "far",
        row: undefined,
        lacks: "reading",
      });
      await vi.waitFor(() => {
        expect(store.getSnapshot().apart?.row).toBeDefined();
      });
      return store;
    }

    it("reads by itself a row no page holds, and nothing for one that is there", async () => {
      const store = await besideFar();
      expect(get.mock.calls.map(([asked]) => asked.rowIds)).toEqual([["far"]]);
      expect(store.getSnapshot().apart).toEqual({
        rowId: "far",
        row: named("far", "as read"),
      });
      // The summaries follow the view's rows: opening one reads none again.
      const { version } = store.getSnapshot();
      store.keep("r1");
      expect(store.getSnapshot()).toMatchObject({ apart: null, version });
      store.keep(null);
      expect(get).toHaveBeenCalledTimes(1);
    });

    it("shows a change made here at once, and what was stored after", async () => {
      const store = await besideFar();
      const release = store.holdRows(["far"]);
      store.patchLocal("far", { name: "typed" });
      expect(store.getSnapshot().apart?.row).toMatchObject({ name: "typed" });
      // A read that began before the save answers with the row as it was.
      get.mockResolvedValueOnce({ rows: [named("far", "as read")] });
      await store.readEdited(["far"]);
      expect(store.getSnapshot().apart?.row).toMatchObject({ name: "typed" });
      release();
      get.mockResolvedValueOnce({ rows: [named("far", "stored")] });
      await store.readEdited(["far"]);
      expect(store.getSnapshot().apart?.row).toMatchObject({ name: "stored" });
    });

    it("follows it when the pages are read again, until it is gone, and back", async () => {
      const store = await besideFar();
      const again = async (rows: RowItem[]) => {
        read.mockResolvedValueOnce(page([row(1)]));
        get.mockResolvedValueOnce({ rows });
        const calls = get.mock.calls.length;
        store.refresh();
        await vi.waitFor(() => {
          expect(get).toHaveBeenCalledTimes(calls + 1);
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        return store.getSnapshot().apart;
      };
      expect(await again([named("far", "theirs")])).toEqual({
        rowId: "far",
        row: named("far", "theirs"),
      });
      const gone = { rowId: "far", row: undefined, lacks: "gone" };
      expect(await again([])).toEqual(gone);
      expect(await again([])).toEqual(gone);
      expect(await again([named("far", "restored")])).toEqual({
        rowId: "far",
        row: named("far", "restored"),
      });
    });

    it("says when the reader has no such row, and when it could not be read", async () => {
      const store = await loaded();
      get.mockResolvedValueOnce({ rows: [] });
      store.keep("nowhere");
      await vi.waitFor(() => {
        expect(store.getSnapshot().apart?.lacks).toBe("missing");
      });
      const error = new Error("refused");
      get.mockRejectedValueOnce(error);
      store.keep("unread");
      await vi.waitFor(() => {
        expect(store.getSnapshot().apart).toEqual({
          rowId: "unread",
          row: undefined,
          lacks: "failed",
          error,
        });
      });
    });

    it("keeps showing it when a later read of it fails", async () => {
      const store = await besideFar();
      get.mockRejectedValueOnce(new Error("refused"));
      await store.readEdited(["far"]);
      expect(store.getSnapshot().apart).toEqual({
        rowId: "far",
        row: named("far", "as read"),
      });
    });

    it("keeps a row that leaves the view, as it was shown, then as it is", async () => {
      const store = await loaded();
      store.keep("r1");
      expect(store.getSnapshot().apart).toBeNull();
      const answer = pendingGet();
      read.mockResolvedValueOnce(page([named("r2", "another")]));
      store.refresh();
      await vi.waitFor(() => {
        expect(store.getSnapshot().apart).toEqual({
          rowId: "r1",
          row: row(null),
        });
      });
      answer([row(5)]);
      await vi.waitFor(() => {
        expect(store.getSnapshot().apart?.row).toEqual(row(5));
      });
      // Back in the view, it is the page's again.
      get.mockResolvedValueOnce({ rows: [row(6)] });
      read.mockResolvedValueOnce(page([row(6)]));
      store.refresh();
      await vi.waitFor(() => {
        expect(store.getSnapshot().apart).toBeNull();
      });
      expect(store.rowAt(0)).toEqual(row(6));
    });

    it("stays open while another search is read, and not in another table", async () => {
      const store = await loaded();
      store.keep("r1");
      store.close();
      const next = new RowPages("other", "table", {}, 100, "none", store);
      expect(next.getSnapshot().apart).toEqual({ rowId: "r1", row: row(null) });
      get.mockResolvedValueOnce({ rows: [row(7)] });
      read.mockResolvedValueOnce(page([]));
      next.start();
      await vi.waitFor(() => {
        expect(next.getSnapshot().apart?.row).toEqual(row(7));
      });
      expect(
        new RowPages("key", "elsewhere", {}, 100, "none", store).getSnapshot()
          .apart,
      ).toBeNull();
    });

    it("has it come into the view once it is changed here, as its rows go", async () => {
      const store = await besideFar();
      store.stand({ by: ["score"], how: "goes" });
      const stored = { ...row(4), ...named("far", "typed") };
      get.mockResolvedValue({ rows: [stored] });
      read.mockResolvedValueOnce(page([row(null), stored]));
      store.patchLocal("far", { name: "typed" });
      await store.readEdited(["far"]);
      expect(store.indexOfRow("far")).toBe(1);
      expect(store.getSnapshot().apart).toBeNull();
    });

    it("is changed here before this search has read it", async () => {
      const store = await besideFar();
      store.close();
      const next = new RowPages("other", "table", {}, 100, "none", store);
      next.patchLocal("far", { score: 4 });
      expect(next.getSnapshot().apart?.row).toEqual({
        ...named("far", "as read"),
        score: 4,
      });
    });

    it("asks nothing until the store starts", async () => {
      const store = new RowPages("key", "table", {}, 100);
      store.keep("far");
      expect(store.getSnapshot().apart?.lacks).toBe("reading");
      expect(get).not.toHaveBeenCalled();
      read.mockResolvedValueOnce(page([row(null)]));
      get.mockResolvedValueOnce({ rows: [named("far", "as read")] });
      store.start();
      await vi.waitFor(() => {
        expect(store.getSnapshot().apart?.row).toBeDefined();
      });
    });
  });

  /** A page read the test answers when it chooses. */
  function pendingRead() {
    let answer: (value: unknown) => void = () => undefined;
    read.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    return (rows: RowItem[]) => {
      answer({ rows, total: rows.length, totalEstimated: false, groups: [] });
    };
  }

  describe("changes made elsewhere", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("reloads once for a burst of changes", async () => {
      const store = await loaded();
      vi.useFakeTimers();
      const answer = pendingRead();
      for (let change = 0; change < 10; change += 1) store.refreshSoon();
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(600);
      expect(read).toHaveBeenCalledTimes(2);
      // Changes that land while the reload is on its way ask for one more,
      // once it has answered, and no more than one.
      const again = pendingRead();
      store.refreshSoon();
      store.refreshSoon();
      await vi.advanceTimersByTimeAsync(600);
      expect(read).toHaveBeenCalledTimes(2);
      answer([row(1)]);
      await vi.advanceTimersByTimeAsync(600);
      expect(read).toHaveBeenCalledTimes(3);
      again([row(2)]);
      await vi.advanceTimersByTimeAsync(600);
      expect(read).toHaveBeenCalledTimes(3);
      expect(store.rowAt(0)).toMatchObject({ score: 2 });
    });

    it("reads the rows changed in the same moment in one request", async () => {
      const store = await loaded();
      vi.useFakeTimers();
      get.mockResolvedValueOnce({ rows: [row(5)] });
      store.refetchIdsSoon(["r1"]);
      store.refetchIdsSoon(["r2", "r1"]);
      store.refetchIdsSoon(["r3"]);
      expect(get).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(get).toHaveBeenCalledTimes(1);
      expect(get.mock.calls[0]?.[0]).toMatchObject({
        rowIds: ["r1", "r2", "r3"],
      });
      expect(store.rowAt(0)).toMatchObject({ score: 5 });
    });

    it("lets a reload stand for the rows changed meanwhile, and stops with the store", async () => {
      const store = await loaded();
      vi.useFakeTimers();
      read.mockResolvedValue({
        rows: [row(6)],
        total: 1,
        totalEstimated: false,
        groups: [],
      });
      store.refreshSoon();
      store.refetchIdsSoon(["r1"]);
      await vi.advanceTimersByTimeAsync(600);
      expect(read).toHaveBeenCalledTimes(2);
      expect(get).not.toHaveBeenCalled();
      // A closed store asks for nothing more.
      store.refreshSoon();
      store.close();
      store.refetchIdsSoon(["r1"]);
      await vi.advanceTimersByTimeAsync(600);
      expect(read).toHaveBeenCalledTimes(2);
      expect(get).not.toHaveBeenCalled();
    });
  });

  describe("a view that places its rows by a field", () => {
    const answer = {
      rows: [row(null)],
      total: 1,
      totalEstimated: false,
      groups: [],
    };
    async function placed(...by: string[]) {
      read.mockResolvedValue(answer);
      const store = new RowPages("key", "table", {}, 100);
      if (by.length > 0) store.stand({ by, how: "placed" });
      store.start();
      await vi.waitFor(() => {
        expect(store.rowAt(0)).toBeDefined();
      });
      await settled();
      return store;
    }
    afterEach(() => {
      vi.useRealTimers();
    });

    it("reads its pages again for a row it does not hold, which may have come in", async () => {
      const store = await placed("score");
      store.refetchIdsSoon(["r1", "elsewhere"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
      expect(get).not.toHaveBeenCalled();
      store.close();
    });

    it("reads a row it holds by itself, and its pages when that row moved", async () => {
      const store = await placed("score");
      get.mockResolvedValueOnce({ rows: [{ ...row(null), name: "Pruning" }] });
      store.refetchIdsSoon(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.rowAt(0)).toMatchObject({ name: "Pruning" });
      expect(read).toHaveBeenCalledTimes(1);
      get.mockResolvedValueOnce({ rows: [row(4)] });
      store.refetchIdsSoon(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
      store.close();
    });

    it("reads its pages for a row changed here that what it computes has moved", async () => {
      const store = await placed("score");
      store.patchLocal("r1", { name: "Pruning" });
      get.mockResolvedValueOnce({ rows: [{ ...row(4), name: "Pruning" }] });
      await store.readEdited(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
      store.close();
    });

    it("leaves in sight a row moved here, and another view's rows where they are", async () => {
      const mine = await placed("score");
      mine.patchLocal("r1", { score: 4 });
      get.mockResolvedValueOnce({ rows: [row(4)] });
      mine.refetchIdsSoon(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(1);
      // Changed beside the view, one it does not hold may come in.
      await mine.readEdited(["elsewhere"]);
      expect(read).toHaveBeenCalledTimes(2);
      mine.close();
      vi.useRealTimers();
      const grid = await placed();
      grid.stand({ by: ["score"], how: "stays" });
      get.mockResolvedValueOnce({ rows: [row(5)] });
      grid.refetchIdsSoon(["r1", "elsewhere"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(3);
      expect(get).toHaveBeenCalledTimes(2);
      grid.close();
    });

    it("has a row it has lost come back once an undo puts it back, in any view", async () => {
      for (const how of ["stays", "counted", "goes", "placed"] as const) {
        const store = await placed();
        store.stand({ by: ["score"], how });
        // Changed here, it stays in sight until the pages are read anew.
        read.mockResolvedValue({ ...answer, rows: [], total: 0 });
        store.patchLocal("r1", { score: 4 });
        await store.readAgain();
        expect(store.rowAt(0)).toBeUndefined();
        read.mockClear();
        read.mockResolvedValue(answer);
        store.patchLocal("r1", { score: null });
        await store.readEdited(["r1"]);
        expect(store.rowAt(0), how).toMatchObject({ id: "r1" });
        expect(read, how).toHaveBeenCalledTimes(1);
        // Nothing chooses the rows, nor orders them: nothing is read for it.
        store.stand({ by: [], how });
        await store.readEdited(["elsewhere"]);
        expect(read, how).toHaveBeenCalledTimes(1);
        store.close();
      }
    });
  });

  describe("a grid whose rows are worked out from one another", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    /** A table whose every row says the score of one, `count` rows long. */
    async function opened({
      count = 2,
      pageSize = 100,
      ticks = false,
      of = 0,
    } = {}) {
      let stored = 1;
      const told = (at: number) =>
        ({
          id: `r${String(at)}`,
          score: at === of ? stored : null,
          total: stored,
          ...(ticks ? { age: Date.now() } : {}),
        }) as unknown as RowItem;
      const all = () => Array.from({ length: count }, (_, at) => told(at));
      read.mockImplementation(
        ({ offset, limit }: { offset: number; limit: number }) =>
          Promise.resolve({
            rows: all().slice(offset, offset + limit),
            total: count,
            totalEstimated: false,
            groups: [],
          }),
      );
      get.mockImplementation(({ rowIds }: { rowIds: string[] }) =>
        Promise.resolve({
          rows: all().filter(({ id }) => rowIds.includes(id)),
        }),
      );
      const store = new RowPages("key", "table", {}, pageSize);
      store.stand({ by: [], how: "stays", across: ["score"] });
      store.start();
      await settled();
      return {
        store,
        write: (score: number) => (stored = score),
        asked: () =>
          get.mock.calls.map(
            ([asked]) => (asked as { rowIds: string[] }).rowIds,
          ),
      };
    }
    /** Long enough for what is heard to be looked at, and read after. */
    const heard = () => vi.advanceTimersByTimeAsync(1_000);

    it("reads them again, each in its place, once one that others say has changed", async () => {
      const { store, write } = await opened();
      write(5);
      store.refetchIdsSoon(["r0"]);
      await heard();
      expect(store.rowAt(1)).toMatchObject({ total: 5 });
      // One's own change, at once.
      write(7);
      store.patchLocal("r0", { score: 7 });
      await store.readEdited(["r0"]);
      await vi.advanceTimersByTimeAsync(0);
      expect(store.rowAt(1)).toMatchObject({ total: 7 });
      // One the pages do not hold may be said by those they do.
      write(9);
      store.refetchIdsSoon(["elsewhere"]);
      await heard();
      expect(store.rowAt(1)).toMatchObject({ total: 9 });
      expect(read).toHaveBeenCalledTimes(1);
      store.close();
    });

    it("reads the row alone where nothing that others say has changed", async () => {
      const { store, asked } = await opened();
      store.patchLocal("r1", { name: "Pruning" });
      await store.readEdited(["r1"]);
      store.refetchIdsSoon(["r0"]);
      await heard();
      expect(asked()).toEqual([["r1"], ["r0"]]);
      store.close();
    });

    it("says that something has changed only where a row now says otherwise", async () => {
      const { store, write } = await opened();
      const before = store.getSnapshot().version;
      // Changed elsewhere, in what no row here says.
      store.refetchIdsSoon(["elsewhere"]);
      await heard();
      expect(get).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot().version).toBe(before);
      write(3);
      store.refetchIdsSoon(["elsewhere"]);
      await heard();
      expect(store.getSnapshot().version).toBe(before + 1);
      store.close();
    });

    it("ends where a value never reads twice the same", async () => {
      const { store, write } = await opened({ ticks: true });
      store.stand({ by: [], how: "stays", across: ["score", "age"] });
      write(3);
      store.refetchIdsSoon(["r0"]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.rowAt(1)).toMatchObject({ total: 3 });
      expect(get.mock.calls.length).toBeLessThan(5);
      store.close();
    });

    it("reads them once more for a change heard while they are read", async () => {
      const { store, write, asked } = await opened();
      const answer = pendingGet();
      store.refetchIdsSoon(["elsewhere"]);
      await heard();
      expect(asked()).toEqual([["r0", "r1"]]);
      // This one has read the rows before what is written now.
      const before = [store.rowAt(0), store.rowAt(1)] as RowItem[];
      write(4);
      store.refetchIdsSoon(["elsewhere"]);
      await heard();
      expect(get).toHaveBeenCalledTimes(1);
      answer(before);
      await heard();
      expect(store.rowAt(1)).toMatchObject({ total: 4 });
      store.close();
    });

    it("asks what the others say of one that came with its page as it changed", async () => {
      const { store, write, asked } = await opened({ count: 4, pageSize: 2 });
      // Made before its page is read, heard of after: the page says nothing of it.
      write(6);
      store.ensure(0, 3);
      await vi.advanceTimersByTimeAsync(0);
      expect(store.rowAt(0)).toMatchObject({ total: 1 });
      store.refetchIdsSoon(["r3"]);
      await heard();
      expect(store.rowAt(0)).toMatchObject({ total: 6 });
      // Its page there for a while, what it was is known: nothing they say.
      store.refetchIdsSoon(["r0"]);
      await vi.advanceTimersByTimeAsync(2_000);
      get.mockClear();
      store.refetchIdsSoon(["r3"]);
      await heard();
      expect(asked()).toEqual([["r3"]]);
      store.close();
    });

    it("reads the row open beside the view with them, where no page has it", async () => {
      const { store, write } = await opened({ count: 300 });
      store.keep("r250");
      await vi.advanceTimersByTimeAsync(0);
      expect(store.getSnapshot().apart?.row).toMatchObject({ total: 1 });
      write(5);
      store.refetchIdsSoon(["r0"]);
      await heard();
      expect(store.getSnapshot().apart?.row).toMatchObject({ total: 5 });
      // And where one does, out of sight.
      store.ensure(200, 299);
      await vi.advanceTimersByTimeAsync(2_000);
      store.ensure(0, 10);
      write(8);
      store.refetchIdsSoon(["r0"]);
      await heard();
      expect(store.rowAt(250)).toMatchObject({ total: 8 });
      store.close();
    });

    it("reads all of those in sight, as many at a time as one read takes", async () => {
      const { store, write, asked } = await opened({ count: 700 });
      store.ensure(0, 699);
      await vi.advanceTimersByTimeAsync(2_000);
      write(5);
      store.refetchIdsSoon(["r0"]);
      await heard();
      expect(asked().map((ids) => ids.length)).toEqual([1, 500, 200]);
      expect(store.rowAt(699)).toMatchObject({ total: 5 });
      store.close();
    });

    it.each(["heard of", "changed here"])(
      "reads the first again where the next ones had one that changed meanwhile, %s",
      async (how) => {
        const { store, write } = await opened({ count: 700, of: 650 });
        store.ensure(0, 699);
        await vi.advanceTimersByTimeAsync(2_000);
        const answer = get.getMockImplementation() as (asked: {
          rowIds: string[];
        }) => Promise<unknown>;
        get.mockImplementationOnce((asked: { rowIds: string[] }) => {
          const first = answer(asked);
          write(5);
          return first;
        });
        store.refetchIdsSoon(["elsewhere"]);
        await heard();
        expect(store.rowAt(0)).toMatchObject({ total: 1 });
        expect(store.rowAt(650)).toMatchObject({ score: 5 });
        // It says by then what is stored: nothing of it would tell the others.
        if (how === "heard of") store.refetchIdsSoon(["r650"]);
        else await store.readEdited(["r650"]);
        await heard();
        expect(store.rowAt(0)).toMatchObject({ total: 5 });
        store.close();
      },
    );

    it("reads the first again where one was heard of as the next ones were read", async () => {
      const { store, write } = await opened({ count: 700, of: 650 });
      store.ensure(0, 699);
      await vi.advanceTimersByTimeAsync(2_000);
      const answer = get.getMockImplementation() as (asked: {
        rowIds: string[];
      }) => Promise<unknown>;
      get.mockImplementationOnce((asked: { rowIds: string[] }) => {
        const first = answer(asked);
        write(5);
        store.refetchIdsSoon(["r650"]);
        return first;
      });
      store.refetchIdsSoon(["elsewhere"]);
      await heard();
      await heard();
      expect(store.rowAt(650)).toMatchObject({ score: 5 });
      expect(store.rowAt(0)).toMatchObject({ total: 5 });
      store.close();
    });

    it("reads again a page that comes after, asked for before", async () => {
      const { store, write } = await opened({ count: 4, pageSize: 2 });
      const slow = pendingRead();
      store.ensure(0, 3);
      const before = { id: "r3", score: null, total: 1 } as unknown as RowItem;
      write(5);
      store.refetchIdsSoon(["elsewhere"]);
      await heard();
      expect(store.rowAt(0)).toMatchObject({ total: 5 });
      slow([{ ...before, id: "r2" }, before]);
      await vi.advanceTimersByTimeAsync(0);
      expect(store.rowAt(3)).toMatchObject({ total: 1 });
      await heard();
      expect(store.rowAt(3)).toMatchObject({ total: 5 });
      store.close();
    });

    it("leaves those out of sight to when they are seen again, or asked for", async () => {
      const { store, write, asked } = await opened({ count: 400 });
      store.ensure(0, 399);
      await vi.advanceTimersByTimeAsync(2_000);
      store.ensure(0, 50);
      await vi.advanceTimersByTimeAsync(0);
      write(5);
      store.refetchIdsSoon(["r0"]);
      await heard();
      expect(asked().map((ids) => ids.length)).toEqual([1, 100]);
      expect(store.rowAt(150)).toMatchObject({ total: 1 });
      // The runs a view draws are asked for one by one, in one go.
      store.ensure(150, 160);
      store.ensure(220, 230);
      await heard();
      expect(store.rowAt(150)).toMatchObject({ total: 5 });
      expect(store.rowAt(220)).toMatchObject({ total: 5 });
      expect(store.rowAt(350)).toMatchObject({ total: 1 });
      // A copy waits for what it takes, wherever that is.
      await store.waitFor(350, 360);
      expect(store.rowAt(350)).toMatchObject({ total: 5 });
      expect(get).toHaveBeenCalledTimes(4);
      store.close();
    });

    it("says that they are out of date when they could not be read", async () => {
      const { store, write } = await opened();
      const refused = new Error("refused");
      get.mockRejectedValueOnce(refused);
      write(5);
      store.refetchIdsSoon(["elsewhere"]);
      await heard();
      expect(store.rowAt(1)).toMatchObject({ total: 1 });
      expect(store.getSnapshot()).toMatchObject({
        moreError: refused,
        outdated: true,
      });
      await store.readAgain();
      expect(store.rowAt(1)).toMatchObject({ total: 5 });
      expect(store.getSnapshot().moreError).toBeNull();
      store.close();
    });
  });

  it("keeps the answer of the last read of a page, whenever an older one arrives", async () => {
    const store = await loaded();
    const older = pendingRead();
    const newer = pendingRead();
    store.refresh();
    store.refresh();
    expect(read).toHaveBeenCalledTimes(3);
    newer([row(8)]);
    await vi.waitFor(() => {
      expect(store.rowAt(0)).toMatchObject({ score: 8 });
    });
    older([row(7)]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.rowAt(0)).toMatchObject({ score: 8 });
  });

  it("keeps a row whose save is under way from the reads made meanwhile", async () => {
    const store = await loaded();
    store.patchLocal("r1", { score: 3 });
    const release = store.holdRows(["r1"]);
    // A read made after the edit, while the save has not answered: the
    // stored row is still the one from before.
    const during = pendingGet();
    const first = store.readEdited(["r1"]);
    during([row(null)]);
    await first;
    expect(store.rowAt(0)).toMatchObject({ score: 3 });
    // One that began during the save and answers after it is older too.
    const late = pendingGet();
    const second = store.readEdited(["r1"]);
    release();
    late([row(null)]);
    await second;
    expect(store.rowAt(0)).toMatchObject({ score: 3 });
    // Once the save answered, a new read brings what is stored.
    get.mockResolvedValueOnce({ rows: [row(4)] });
    await store.readEdited(["r1"]);
    expect(store.rowAt(0)).toMatchObject({ score: 4 });
  });

  it("holds a row for as long as one of its saves is under way", async () => {
    const store = await loaded();
    store.patchLocal("r1", { score: 3 });
    const first = store.holdRows(["r1"]);
    const second = store.holdRows(["r1"]);
    first();
    first();
    get.mockResolvedValueOnce({ rows: [row(null)] });
    await store.readEdited(["r1"]);
    expect(store.rowAt(0)).toMatchObject({ score: 3 });
    second();
    get.mockResolvedValueOnce({ rows: [row(9)] });
    await store.readEdited(["r1"]);
    expect(store.rowAt(0)).toMatchObject({ score: 9 });
  });

  describe("a value saved while its row is on its way to another page", () => {
    const at = (id: string, score: number) =>
      ({ id, score }) as unknown as RowItem;
    /** Three rows on two pages, which are then read again without the first. */
    async function shrinking() {
      for (const rows of [[at("a", 1), at("b", 1)], [at("c", 7)]]) {
        read.mockResolvedValueOnce({
          rows,
          total: 3,
          totalEstimated: false,
          groups: [],
        });
      }
      const store = new RowPages("key", "table", {}, 2);
      store.start();
      await store.waitFor(0, 2);
      const first = pendingRead();
      const second = pendingRead();
      void store.readAgain();
      store.patchLocal("c", { score: 42 });
      const release = store.holdRows(["c"]);
      get.mockResolvedValue({ rows: [at("c", 42)] });
      return {
        store,
        saved: () => {
          release();
          return store.readEdited(["c"]);
        },
        landed: async () => {
          second([]);
          await vi.waitFor(() => {
            expect(store.indexOfRow("c")).toBeUndefined();
          });
        },
        brought: async () => {
          first([at("b", 1), at("c", 7)]);
          await vi.waitFor(() => {
            expect(store.indexOfRow("c")).toBe(1);
          });
          return store.rowAt(1);
        },
      };
    }

    it("stays, the older page having the one before", async () => {
      const { store, saved, landed, brought } = await shrinking();
      await saved();
      await landed();
      await expect(brought()).resolves.toMatchObject({ score: 42 });
      store.close();
    });

    it("stays when it is saved while no page has the row", async () => {
      const { store, saved, landed, brought } = await shrinking();
      await landed();
      // What is stored is long to come.
      get.mockReturnValue(new Promise(() => undefined));
      await saved();
      await expect(brought()).resolves.toMatchObject({ score: 42 });
      store.close();
    });
  });

  it("waitFor resolves once the asked indexes are loaded", async () => {
    const store = await loaded();
    await expect(store.waitFor(0, 0)).resolves.toBe(true);
  });

  it("waitFor fails when the store closed before the range arrived", async () => {
    const store = new RowPages("empty", "table", {}, 100);
    store.close();
    await expect(store.waitFor(0, 0)).resolves.toBe(false);
  });

  it("asks where groups start with the first page only, then pages as asked", async () => {
    const page = (offset: number) =>
      Array.from({ length: 100 }, (_, index) => ({
        id: `r${String(offset + index)}`,
      }));
    read.mockImplementation((input: { offset: number }) =>
      Promise.resolve({
        rows: page(input.offset),
        total: 250,
        totalEstimated: false,
        groups:
          input.offset === 0
            ? [{ keys: ["a"], depth: 1, count: 250, start: 0 }]
            : [],
      }),
    );
    const store = new RowPages("grouped", "table", {}, 100, "starts");
    store.start();
    await vi.waitFor(() => {
      expect(store.getSnapshot().groups).toHaveLength(1);
    });
    store.ensure(180, 220);
    await vi.waitFor(() => {
      expect(store.rowAt(220)).toBeDefined();
    });
    expect(
      read.mock.calls.map(([input]) => [input.offset, input.withGroups]),
    ).toEqual([
      [0, "starts"],
      [100, "none"],
      [200, "none"],
    ]);
    // A later page leaves the groups the first page said.
    expect(store.getSnapshot().groups).toHaveLength(1);
  });

  describe("a grouped view whose row has changed where it stands", () => {
    /** What a read says of two groups, `counts` rows in each. */
    const groups = (...counts: number[]) =>
      counts.map((count, at) => ({
        keys: [at === 0 ? "a" : "b"],
        depth: 1,
        count,
        start: at,
      }));
    const answer = (...counts: number[]) => ({
      rows: [row(null)],
      total: 2,
      totalEstimated: false,
      groups: groups(...counts),
    });
    async function grouped(by: Standing["by"] = ["score"]) {
      read.mockResolvedValueOnce(answer(1, 1));
      const store = new RowPages("grouped", "table", {}, 100, "starts");
      store.stand({ by, how: "counted" });
      store.start();
      await vi.waitFor(() => {
        expect(store.rowAt(0)).toBeDefined();
      });
      return store;
    }

    it("counts its groups again, and leaves its rows where they are", async () => {
      const store = await grouped();
      expect(store.getSnapshot().recounted).toBeNull();
      store.patchLocal("r1", { score: 4 });
      get.mockResolvedValueOnce({ rows: [row(4)] });
      read.mockResolvedValueOnce(answer(0, 2));
      await store.readEdited(["r1"]);
      await vi.waitFor(() => {
        expect(store.getSnapshot().recounted).toEqual(groups(0, 2));
      });
      expect(read).toHaveBeenCalledTimes(2);
      expect(read.mock.calls[1]?.[0]).toMatchObject({
        limit: 1,
        withTotal: false,
        withGroups: "counts",
      });
      expect(store.getSnapshot().groups).toEqual(groups(1, 1));
      expect(store.rowAt(0)).toMatchObject({ score: 4 });
      // Read anew, its pages count them themselves.
      read.mockResolvedValueOnce(answer(0, 2));
      await store.readAgain();
      expect(store.getSnapshot()).toMatchObject({
        recounted: null,
        groups: groups(0, 2),
      });
    });

    it("counts nothing for a change that moves no row, unless a search may have", async () => {
      const store = await grouped();
      store.patchLocal("r1", { name: "Pruning" });
      get.mockResolvedValue({ rows: [{ ...row(null), name: "Pruning" }] });
      await store.readEdited(["r1"]);
      expect(get).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(1);
      read.mockResolvedValue(answer(1, 1));
      store.stand({ by: "any", how: "counted" });
      await store.readEdited(["r1"]);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("counts for a value computed from the one changed", async () => {
      const store = await grouped();
      read.mockResolvedValue(answer(0, 2));
      store.patchLocal("r1", { name: "Pruning" });
      get.mockResolvedValueOnce({ rows: [{ ...row(4), name: "Pruning" }] });
      await store.readEdited(["r1"]);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("asks once more for a count the network cut", async () => {
      const store = await grouped();
      vi.useFakeTimers();
      store.patchLocal("r1", { score: 4 });
      get.mockResolvedValueOnce({ rows: [row(4)] });
      read.mockRejectedValueOnce(new Unreached());
      read.mockResolvedValueOnce(answer(0, 2));
      await store.readEdited(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.getSnapshot().recounted).toEqual(groups(0, 2));
      store.close();
      vi.useRealTimers();
    });

    it("counts again for a row that no page holds once they are read anew", async () => {
      // The count of the first page is older than the change, and the page that
      // held the row is read after it.
      read.mockResolvedValueOnce({ ...answer(1, 1), total: 2 });
      const store = new RowPages("grouped", "table", {}, 1, "starts");
      store.stand({ by: ["score"], how: "counted" });
      store.start();
      await settle();
      const other = { ...row(4), id: "r2" };
      read.mockResolvedValueOnce({ ...answer(), rows: [other] });
      store.ensure(1, 1);
      await settle();
      expect(store.indexOfRow("r2")).toBe(1);
      vi.useFakeTimers();
      read.mockResolvedValueOnce(answer(1, 1));
      const second = pendingRead();
      const reading = store.readAgain();
      store.refetchIdsSoon(["r2"]);
      second([{ ...row(5), id: "r3" }]);
      await reading;
      read.mockResolvedValue(answer(2, 0));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.getSnapshot().recounted).toEqual(groups(2, 0));
      store.close();
      vi.useRealTimers();
    });

    it("gives up a count for the one asked after it, and for its pages", async () => {
      const store = await grouped();
      const signal = (call: number) =>
        (read.mock.calls[call]?.[1] as { signal: AbortSignal }).signal;
      const older = pendingRead();
      const newer = pendingRead();
      for (const score of [4, 5]) {
        store.patchLocal("r1", { score });
        get.mockResolvedValueOnce({ rows: [row(score)] });
        await store.readEdited(["r1"]);
      }
      expect(signal(1).aborted).toBe(true);
      expect(signal(2).aborted).toBe(false);
      newer([row(4)]);
      await vi.waitFor(() => {
        expect(store.getSnapshot().recounted).toEqual([]);
      });
      const told = store.getSnapshot().recounted;
      older([row(4)]);
      await settle();
      expect(store.getSnapshot().recounted).toBe(told);

      const late = pendingRead();
      store.patchLocal("r1", { score: 6 });
      get.mockResolvedValueOnce({ rows: [row(6)] });
      await store.readEdited(["r1"]);
      read.mockResolvedValueOnce(answer(0, 2));
      await store.readAgain();
      expect(signal(3).aborted).toBe(true);
      late([row(4)]);
      await settle();
      expect(store.getSnapshot().recounted).toBeNull();
    });

    it("counts once for what others move, and once more for what they move meanwhile", async () => {
      const store = await grouped();
      vi.useFakeTimers();
      const theirs = async (score: number) => {
        get.mockResolvedValueOnce({ rows: [row(score)] });
        store.refetchIdsSoon(["r1"]);
        await vi.advanceTimersByTimeAsync(160);
      };
      const first = pendingRead();
      await theirs(4);
      await theirs(5);
      await vi.advanceTimersByTimeAsync(500);
      expect(read).toHaveBeenCalledTimes(2);
      await theirs(6);
      await theirs(7);
      await vi.advanceTimersByTimeAsync(500);
      expect(read).toHaveBeenCalledTimes(2);
      read.mockResolvedValue(answer(0, 2));
      first([row(4)]);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(read).toHaveBeenCalledTimes(3);
      expect(store.getSnapshot().recounted).toEqual(groups(0, 2));
      store.close();
      vi.useRealTimers();
    });

    it("keeps the counts made since its first page was asked", async () => {
      const store = await grouped();
      const older = pendingRead();
      const reading = store.readAgain();
      read.mockResolvedValueOnce(answer(0, 2));
      get.mockResolvedValue({ rows: [row(9)] });
      store.patchLocal("r1", { score: 9 });
      await store.readEdited(["r1"]);
      const counts = () =>
        store.getSnapshot().recounted?.map(({ count }) => count);
      await vi.waitFor(() => {
        expect(counts()).toEqual([0, 2]);
      });
      older([row(null)]);
      await reading;
      expect(counts()).toEqual([0, 2]);
      expect(store.rowAt(0)).toMatchObject({ score: 9 });
      store.close();
    });

    it("counts nothing where the view does not group", async () => {
      const store = await loaded();
      store.patchLocal("r1", { score: 4 });
      get.mockResolvedValueOnce({ rows: [row(4)] });
      await store.readEdited(["r1"]);
      expect(read).toHaveBeenCalledTimes(1);
    });
  });

  describe("a view whose rows go where their values place them", () => {
    async function following() {
      const store = await loaded();
      store.stand({ by: ["score"], how: "goes" });
      await settled();
      return store;
    }
    const page = (...rows: RowItem[]) => ({
      rows,
      total: rows.length,
      totalEstimated: false,
      groups: [],
    });
    /** Changes the row, and saves it as the page does. */
    async function change(
      store: InstanceType<typeof RowPages>,
      values: Record<string, unknown>,
    ) {
      store.patchLocal("r1", values);
      const release = store.holdRows(["r1"]);
      await vi.advanceTimersByTimeAsync(20);
      release();
      await store.readEdited(["r1"]);
    }
    afterEach(() => {
      vi.useRealTimers();
    });

    it("reads the row alone for a change that moves nothing, and its pages once for one that does", async () => {
      const store = await following();
      get.mockResolvedValue({ rows: [{ ...row(null), name: "Pruning" }] });
      await change(store, { name: "Pruning" });
      expect(get).toHaveBeenCalledTimes(1);
      // The message of the save comes after its answer.
      store.refetchIdsSoon(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(1);
      read.mockResolvedValue(page(row(4)));
      get.mockResolvedValue({ rows: [row(4)] });
      await change(store, { score: 4 });
      store.refetchIdsSoon(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
      store.close();
    });

    it("reads nothing for a row it does not hold where nothing places the rows", async () => {
      const store = await following();
      store.refetchIdsSoon(["elsewhere"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
      store.stand({ by: [], how: "goes" });
      store.refetchIdsSoon(["elsewhere"]);
      await vi.advanceTimersByTimeAsync(1_000);
      store.patchLocal("elsewhere", { score: 4 });
      await store.readEdited(["elsewhere"]);
      expect(read).toHaveBeenCalledTimes(2);
      expect(get).not.toHaveBeenCalled();
      store.close();
    });

    it("reads its pages for a change put back, as they were read with it", async () => {
      const store = await following();
      read.mockResolvedValue(page(row(4)));
      await change(store, { score: 4 });
      await change(store, { score: null });
      expect(read).toHaveBeenCalledTimes(3);
      store.close();
    });

    it("leaves what is heard of a row being saved to the read after its save", async () => {
      const store = await following();
      get.mockResolvedValue({ rows: [{ ...row(null), name: "Pruning" }] });
      store.patchLocal("r1", { name: "Pruning" });
      const release = store.holdRows(["r1"]);
      store.refetchIdsSoon(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(get).not.toHaveBeenCalled();
      // Heard just before the answer, it is read once with it.
      store.refetchIdsSoon(["r1"]);
      release();
      await store.readEdited(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(get).toHaveBeenCalledTimes(1);
      store.close();
    });

    it("reads what others changed during a save that was refused", async () => {
      const store = await following();
      get.mockResolvedValue({ rows: [row(null)] });
      const release = store.holdRows(["r1"]);
      store.refetchIdsSoon(["r1"]);
      release();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(get).toHaveBeenCalledTimes(1);
      store.close();
    });

    it("reads its pages for a row that has left its reader's reach", async () => {
      const store = await following();
      get.mockResolvedValueOnce({ rows: [] });
      read.mockResolvedValue(page());
      await change(store, { name: "Pruning" });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
      expect(store.rowAt(0)).toBeUndefined();
      store.close();
    });

    it("reads its pages for a row they have lost while it was read alone", async () => {
      const store = await following();
      const answer = pendingGet();
      store.refetchIdsSoon(["r1"]);
      await vi.advanceTimersByTimeAsync(1_000);
      // It has crossed from a page not read yet to one read before.
      read.mockResolvedValueOnce(page());
      store.refresh();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.rowAt(0)).toBeUndefined();
      read.mockResolvedValueOnce(page(row(4)));
      answer([row(4)]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.rowAt(0)).toMatchObject({ score: 4 });
      store.close();
    });

    it("leaves every row where it is while asked to, then reads its pages once", async () => {
      const store = await following();
      const release = store.holdPlaces();
      get.mockResolvedValue({ rows: [row(4)] });
      read.mockResolvedValue(page());
      await change(store, { score: 4 });
      store.refreshSoon();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.rowAt(0)).toMatchObject({ score: 4 });
      expect(read).toHaveBeenCalledTimes(1);
      let ended = false;
      void store.readsEnd().then(() => {
        ended = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(ended).toBe(false);
      release();
      release();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
      expect(store.rowAt(0)).toBeUndefined();
      expect(ended).toBe(true);
      // Nothing asked meanwhile, nothing read.
      store.holdPlaces()();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
      store.close();
    });

    it("does not wait for its pages while it is asked to leave them", async () => {
      const store = await following();
      const release = store.holdPlaces();
      get.mockResolvedValue({ rows: [{ ...row(4), name: "Pruning" }] });
      // Moved by what is computed from it, which the read alone tells.
      await change(store, { name: "Pruning" });
      expect(store.rowAt(0)).toMatchObject({ score: 4 });
      expect(read).toHaveBeenCalledTimes(1);
      read.mockResolvedValue(page());
      release();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
      store.close();
    });

    it("leaves them where they are too when the pages were asked just before", async () => {
      const store = await following();
      const answer = pendingRead();
      store.refresh();
      const release = store.holdPlaces();
      answer([]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.rowAt(0)).toBeDefined();
      read.mockResolvedValue(page());
      release();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(3);
      expect(store.rowAt(0)).toBeUndefined();
      store.close();
    });
  });

  it("says nothing of groups for a view that does not group", async () => {
    await loaded();
    expect(read.mock.calls[0]?.[0]).toMatchObject({ withGroups: "none" });
  });
});

/** A table of `count` rows, read by pages: its total as the server says it. */
function table(
  count: number,
  said: { total?: number; estimated?: boolean } = {},
) {
  read.mockImplementation(
    (input: { offset: number; limit: number; withTotal: boolean }) =>
      Promise.resolve({
        rows: Array.from(
          { length: Math.max(0, Math.min(input.limit, count - input.offset)) },
          (_, index) => ({ id: `r${String(input.offset + index)}` }),
        ),
        total: input.withTotal ? (said.total ?? count) : null,
        totalEstimated: input.withTotal ? (said.estimated ?? false) : false,
        groups: [],
      }),
  );
}

/** A store of ten rows a page whose first page has answered. */
async function opened() {
  const store = new RowPages("key", "table", {}, 10);
  store.start();
  await vi.waitFor(() => {
    expect(store.getSnapshot().loading).toBe(false);
  });
  return store;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("rows store, page by page", () => {
  beforeEach(() => {
    read.mockReset();
    get.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("knows nothing before its first page, which counts the rows", async () => {
    const store = new RowPages("key", "table", { search: "ada" }, 10);
    expect(store.getSnapshot()).toEqual({
      total: 0,
      totalEstimated: false,
      loading: true,
      error: null,
      moreError: null,
      outdated: false,
      version: 0,
      groups: [],
      recounted: null,
      viewFilterBroken: undefined,
      hiddenReading: undefined,
      apart: null,
    });
    table(25);
    store.start();
    await vi.waitFor(() => {
      expect(store.getSnapshot().loading).toBe(false);
    });
    expect(read.mock.calls[0]?.[0]).toEqual({
      search: "ada",
      tableId: "table",
      offset: 0,
      limit: 10,
      timeZone: expect.any(String),
      withTotal: true,
      withGroups: "none",
    });
    expect(store.getSnapshot()).toMatchObject({
      total: 25,
      totalEstimated: false,
      error: null,
      version: 1,
    });
  });

  it("learns the end from a short page", async () => {
    table(13, { total: 1000, estimated: true });
    const store = await opened();
    expect(store.getSnapshot()).toMatchObject({
      total: 1000,
      totalEstimated: true,
    });
    store.ensure(10, 12);
    await vi.waitFor(() => {
      expect(store.getSnapshot().total).toBe(13);
    });
    expect(store.getSnapshot().totalEstimated).toBe(false);
    expect(read.mock.calls[1]?.[0]).toMatchObject({
      offset: 10,
      withTotal: false,
    });
  });

  it("keeps an estimate a later page does not contradict", async () => {
    table(40, { total: 1000, estimated: true });
    const store = await opened();
    store.ensure(10, 19);
    await vi.waitFor(() => {
      expect(store.rowAt(19)).toBeDefined();
    });
    expect(store.getSnapshot()).toMatchObject({
      total: 1000,
      totalEstimated: true,
    });
  });

  it("reaches past an estimate that fell short, a page at a time", async () => {
    table(30, { total: 5, estimated: true });
    const store = await opened();
    expect(store.getSnapshot()).toMatchObject({
      total: 20,
      totalEstimated: true,
    });
    await store.waitFor(10, 19);
    expect(store.getSnapshot().total).toBe(30);
    await store.waitFor(20, 29);
    expect(store.getSnapshot().total).toBe(40);
    store.ensure(30, 39);
    await vi.waitFor(() => {
      expect(store.getSnapshot().totalEstimated).toBe(false);
    });
    expect(store.getSnapshot().total).toBe(30);
  });

  it("takes an exact count as it is, a full last page included", async () => {
    table(10);
    const store = await opened();
    expect(store.getSnapshot()).toMatchObject({
      total: 10,
      totalEstimated: false,
    });
  });

  it("keeps what the first page said of a broken filter, or of a hidden field", async () => {
    read.mockImplementation((input: { offset: number }) =>
      Promise.resolve({
        rows: Array.from({ length: 10 }, (_, index) => ({
          id: `r${String(input.offset + index)}`,
        })),
        total: input.offset === 0 ? 30 : null,
        totalEstimated: false,
        groups: [],
        viewFilterBroken: input.offset === 0 ? "gone" : undefined,
        hiddenReading: input.offset === 0 ? "filter" : undefined,
      }),
    );
    const said = { viewFilterBroken: "gone", hiddenReading: "filter" };
    const store = await opened();
    expect(store.getSnapshot()).toMatchObject(said);
    await store.waitFor(10, 19);
    expect(store.getSnapshot()).toMatchObject(said);
  });

  describe("a read that fails", () => {
    it("says the first page failed, and asks nothing more until tried again", async () => {
      read.mockRejectedValueOnce(new Error("refused"));
      const store = new RowPages("key", "table", {}, 10);
      store.start();
      await vi.waitFor(() => {
        expect(store.getSnapshot().error).toBeInstanceOf(Error);
      });
      expect(store.getSnapshot().loading).toBe(false);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.advanceTimersByTime(60_000);
      store.ensure(0, 30);
      await expect(store.waitFor(0, 0)).resolves.toBe(false);
      expect(read).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot().error).toBeInstanceOf(Error);
      vi.useRealTimers();
      table(25);
      store.refresh();
      expect(store.getSnapshot()).toMatchObject({ loading: true, error: null });
      await vi.waitFor(() => {
        expect(store.rowAt(0)).toBeDefined();
      });
      expect(store.getSnapshot()).toMatchObject({
        loading: false,
        error: null,
        total: 25,
      });
    });

    it("keeps the rows shown when a page further down fails, and asks it again later", async () => {
      table(25);
      const store = await opened();
      vi.useFakeTimers({ toFake: ["Date"] });
      read.mockRejectedValueOnce(new Error("timeout"));
      store.ensure(10, 15);
      expect(read).toHaveBeenCalledTimes(2);
      await settle();
      expect(store.getSnapshot().error).toBeNull();
      expect(store.getSnapshot().moreError).toBeInstanceOf(Error);
      expect(store.getSnapshot().outdated).toBe(false);
      expect(store.rowAt(0)).toBeDefined();
      // Drawing the rows again does not ask again at once.
      store.ensure(10, 15);
      vi.advanceTimersByTime(5_000);
      store.ensure(10, 15);
      expect(read).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(1);
      store.ensure(10, 15);
      expect(read).toHaveBeenCalledTimes(3);
      await vi.waitFor(() => {
        expect(store.rowAt(15)).toBeDefined();
      });
      expect(store.getSnapshot().moreError).toBeNull();
    });

    it("says the first page failed when read again, rows shown or not", async () => {
      table(25);
      const store = await opened();
      read.mockRejectedValueOnce(new Error("refused"));
      store.refresh();
      await vi.waitFor(() => {
        expect(store.getSnapshot().error).toBeInstanceOf(Error);
      });
      expect(store.rowAt(0)).toBeDefined();
    });

    it("keeps the rows shown while the server is away, says so, and reads them again", async () => {
      table(25);
      const store = await opened();
      store.ensure(10, 15);
      await vi.waitFor(() => {
        expect(store.rowAt(10)).toBeDefined();
      });
      vi.useFakeTimers();
      const away = new Unreached();
      read.mockRejectedValue(away);
      store.refresh();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.getSnapshot()).toMatchObject({
        loading: false,
        error: null,
        moreError: away,
        outdated: true,
        total: 25,
      });
      expect(store.rowAt(0)).toBeDefined();
      expect(store.rowAt(10)).toBeDefined();
      await expect(store.waitFor(0, 15)).resolves.toBe(true);
      // Back, it is said until every page has been read again.
      let first: () => void = () => undefined;
      table(25);
      const answered = read.getMockImplementation();
      read.mockImplementation(async (input) => {
        if (input.offset === 0)
          await new Promise<void>((resolve) => {
            first = resolve;
          });
        return answered?.(input) as never;
      });
      store.refresh();
      expect(store.getSnapshot().moreError).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      first();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.getSnapshot()).toMatchObject({
        error: null,
        moreError: null,
      });
    });

    it("asks a failed page again at once when the person tries again", async () => {
      table(25);
      const store = await opened();
      read.mockRejectedValueOnce(new Error("timeout"));
      store.ensure(10, 15);
      await settle();
      store.refresh();
      store.ensure(10, 15);
      expect(read.mock.calls.map(([input]) => input.offset)).toEqual([
        0, 10, 0, 10,
      ]);
    });

    it("asks once more for a page the network cut, before it says anything", async () => {
      vi.useFakeTimers();
      table(25);
      read.mockRejectedValueOnce(new Unreached());
      const store = new RowPages("key", "table", {}, 10);
      store.start();
      await vi.advanceTimersByTimeAsync(999);
      expect(read).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot()).toMatchObject({ loading: true, error: null });
      // Drawing the page meanwhile does not ask for it beside.
      store.ensure(0, 5);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(2);
      expect(read.mock.calls[1]).toEqual(read.mock.calls[0]);
      expect(store.getSnapshot()).toMatchObject({
        loading: false,
        error: null,
        total: 25,
      });
      expect(store.rowAt(0)).toBeDefined();
    });

    describe("asked again before it has come, for a change made elsewhere", () => {
      /** A table whose reads from now on wait, each to be answered by its place. */
      async function slow() {
        table(25);
        const store = await opened();
        const waiting: Array<{ offset: number; answer: () => void }> = [];
        let stored = read.getMockImplementation();
        read.mockImplementation(
          (input: { offset: number }) =>
            new Promise((resolve) => {
              waiting.push({
                offset: input.offset,
                answer: () => {
                  resolve(stored?.(input));
                },
              });
            }),
        );
        store.ensure(10, 19);
        store.refresh();
        expect(waiting.map(({ offset }) => offset)).toEqual([10, 0, 10]);
        return {
          store,
          answer: async (at: number) => {
            waiting[at]?.answer();
            await settle();
          },
          empty: () => {
            table(0);
            stored = read.getMockImplementation();
          },
        };
      }

      it("is shown beside pages as old as it, until all are read anew", async () => {
        const { store, answer, empty } = await slow();
        await answer(0);
        expect(store.rowAt(10)).toMatchObject({ id: "r10" });
        empty();
        await answer(1);
        await answer(2);
        expect(store.rowAt(10)).toBeUndefined();
      });

      it("is left aside once one of them has been read anew", async () => {
        const { store, answer } = await slow();
        await answer(1);
        await answer(0);
        expect(store.rowAt(10)).toBeUndefined();
        await answer(2);
        expect(store.rowAt(10)).toMatchObject({ id: "r10" });
      });
    });

    it("says the server is away when the second read finds it so too", async () => {
      vi.useFakeTimers();
      const away = new Unreached();
      read.mockRejectedValue(away);
      const store = new RowPages("key", "table", {}, 10);
      store.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(2);
      expect(store.getSnapshot()).toMatchObject({
        loading: false,
        error: away,
      });
    });

    it("does not ask again for a read a newer one replaced, nor once closed", async () => {
      vi.useFakeTimers();
      table(25);
      const store = new RowPages("key", "table", {}, 10);
      store.start();
      await vi.advanceTimersByTimeAsync(0);
      read.mockRejectedValueOnce(new Unreached());
      store.refresh();
      await vi.advanceTimersByTimeAsync(500);
      store.refresh();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(3);
      expect(store.getSnapshot().error).toBeNull();
      read.mockRejectedValueOnce(new Unreached());
      store.refresh();
      await vi.advanceTimersByTimeAsync(500);
      store.close();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(4);
    });

    it("drops the failure of a read a newer one replaced", async () => {
      table(1);
      const store = await opened();
      let fail: (error: unknown) => void = () => undefined;
      read.mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      );
      read.mockResolvedValueOnce({
        rows: [row(2)],
        total: 1,
        totalEstimated: false,
        groups: [],
      });
      store.refresh();
      store.refresh();
      await vi.waitFor(() => {
        expect(store.rowAt(0)).toMatchObject({ score: 2 });
      });
      fail(new Error("late"));
      await settle();
      expect(store.getSnapshot().error).toBeNull();
    });

    it("tells nothing once the store has closed", async () => {
      let fail: (error: unknown) => void = () => undefined;
      read.mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      );
      const store = new RowPages("key", "table", {}, 10);
      store.start();
      store.close();
      fail(new Error("refused"));
      await settle();
      expect(store.getSnapshot()).toMatchObject({
        loading: true,
        error: null,
        version: 0,
      });
    });

    it("keeps no rows that answer once the store has closed", async () => {
      let answer: (value: unknown) => void = () => undefined;
      read.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const store = new RowPages("key", "table", {}, 10);
      store.start();
      store.close();
      answer({ rows: [row(1)], total: 1, totalEstimated: false, groups: [] });
      await settle();
      expect(store.rowAt(0)).toBeUndefined();
      expect(store.getSnapshot().version).toBe(0);
    });
  });

  describe("the range asked", () => {
    it("asks each page of the range once, and none past the last row", async () => {
      table(35);
      const store = await opened();
      store.ensure(12, 48);
      store.ensure(12, 48);
      await vi.waitFor(() => {
        expect(store.rowAt(34)).toBeDefined();
      });
      expect(
        read.mock.calls.map(([input]) => [input.offset, input.withTotal]),
      ).toEqual([
        [0, true],
        [10, false],
        [20, false],
        [30, false],
      ]);
    });

    it("asks no page that would start at the last row's end", async () => {
      table(20);
      const store = await opened();
      store.ensure(15, 25);
      await vi.waitFor(() => {
        expect(store.rowAt(19)).toBeDefined();
      });
      expect(read.mock.calls.map(([input]) => input.offset)).toEqual([0, 10]);
    });

    it("asks nothing for rows already there, nor for rows before the first", async () => {
      table(35);
      const store = await opened();
      store.ensure(0, 9);
      store.ensure(-15, 5);
      store.ensure(-20, -1);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it("waits for the rows of a range, and asks only for their page", async () => {
      table(25);
      const store = await opened();
      let answer: (value: unknown) => void = () => undefined;
      read.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      let done = false;
      const waiting = store.waitFor(10, 10).then((ready) => {
        done = true;
        return ready;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(done).toBe(false);
      answer({
        rows: Array.from({ length: 10 }, (_, index) => ({
          id: `r${String(10 + index)}`,
        })),
        total: null,
        totalEstimated: false,
        groups: [],
      });
      await expect(waiting).resolves.toBe(true);
      expect(store.rowAt(10)).toEqual({ id: "r10" });
      expect(read).toHaveBeenCalledTimes(2);
      // A range that runs past the last row waits for the rows there are.
      await expect(store.waitFor(15, 30)).resolves.toBe(true);
      expect(store.rowAt(24)).toEqual({ id: "r24" });
      expect(read).toHaveBeenCalledTimes(3);
    });

    it("answers at once for an empty table and a range past the last row", async () => {
      table(0);
      const empty = await opened();
      await expect(empty.waitFor(0, 5)).resolves.toBe(true);
      read.mockReset();
      table(5);
      const short = await opened();
      await expect(short.waitFor(7, 9)).resolves.toBe(true);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it("waits for the first page before it knows how many rows there are", async () => {
      let answer: (value: unknown) => void = () => undefined;
      read.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const store = new RowPages("key", "table", {}, 10);
      store.start();
      let done = false;
      const waiting = store.waitFor(0, 2).then((ready) => {
        done = true;
        return ready;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(done).toBe(false);
      answer({
        rows: [{ id: "a" }, { id: "b" }, { id: "c" }],
        total: 3,
        totalEstimated: false,
        groups: [],
      });
      await expect(waiting).resolves.toBe(true);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it("finds a row by its place in the whole table, and nothing past the loaded pages", async () => {
      table(25);
      const store = await opened();
      await store.waitFor(10, 19);
      expect(store.indexOfRow("r12")).toBe(12);
      expect(store.rowAt(12)).toEqual({ id: "r12" });
      expect(store.rowAt(22)).toBeUndefined();
    });

    it("lists the rows loaded in their order, whatever order their pages came in", async () => {
      table(35);
      const store = await opened();
      await store.waitFor(20, 29);
      await store.waitFor(10, 19);
      expect(store.loadedRows().map((item) => item.id)).toEqual(
        Array.from({ length: 30 }, (_, index) => `r${String(index)}`),
      );
    });
  });

  describe("pages read again", () => {
    it("reads every page loaded again, and says nothing is loading", async () => {
      table(25);
      const store = await opened();
      await store.waitFor(10, 19);
      read.mockClear();
      store.refresh();
      expect(store.getSnapshot().loading).toBe(false);
      await settle();
      expect(read.mock.calls.map(([input]) => input.offset).sort()).toEqual([
        0, 10,
      ]);
    });

    it("ends where the rows left do, whichever page answers last", async () => {
      for (const left of [0, 4, 10, 14]) {
        table(45);
        const store = await opened();
        await store.waitFor(0, 44);
        const answers: Array<() => void> = [];
        table(left);
        const now = read.getMockImplementation();
        read.mockImplementation(
          (input: unknown) =>
            new Promise((resolve) => {
              answers.push(() => {
                resolve(now?.(input));
              });
            }),
        );
        store.refresh();
        for (const answer of answers) {
          answer();
          await settle();
        }
        expect(store.getSnapshot(), String(left)).toMatchObject({
          total: left,
          totalEstimated: false,
        });
        expect(store.loadedRows(), String(left)).toHaveLength(left);
      }
    });

    it("keeps an edit made while a page was being read again", async () => {
      table(1);
      const store = await opened();
      let answer: (value: unknown) => void = () => undefined;
      read.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      store.refresh();
      store.patchLocal("r0", { score: 3 });
      answer({
        rows: [{ id: "r0" }],
        total: 1,
        totalEstimated: false,
        groups: [],
      });
      await settle();
      expect(store.rowAt(0)).toEqual({ id: "r0", score: 3 });
    });

    it("reads once for one change, after a moment spread between tabs", async () => {
      table(1);
      const store = await opened();
      vi.useFakeTimers();
      store.refreshSoon();
      await vi.advanceTimersByTimeAsync(299);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(201);
      expect(read).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("reads once more for rows changed while the pages were being read", async () => {
      table(1);
      const store = await opened();
      vi.useFakeTimers();
      let answer: (value: unknown) => void = () => undefined;
      read.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      store.refreshSoon();
      await vi.advanceTimersByTimeAsync(600);
      expect(read).toHaveBeenCalledTimes(2);
      store.refetchIdsSoon(["r0"]);
      answer({
        rows: [{ id: "r0" }],
        total: 1,
        totalEstimated: false,
        groups: [],
      });
      await vi.advanceTimersByTimeAsync(600);
      expect(read).toHaveBeenCalledTimes(3);
      expect(get).not.toHaveBeenCalled();
    });

    it("asks nothing before it is started", async () => {
      table(1);
      vi.useFakeTimers();
      const store = new RowPages("key", "table", {}, 10);
      store.refreshSoon();
      store.refetchIdsSoon(["r0"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    });
  });

  describe("rows read again by their ids", () => {
    it("asks only for rows a page shows, and a read's worth of them", async () => {
      table(25);
      const store = await opened();
      await store.waitFor(10, 19);
      await store.readEdited([]);
      await store.readEdited(["elsewhere"]);
      expect(get).not.toHaveBeenCalled();
      get.mockResolvedValueOnce({ rows: [{ id: "r3", score: 1 }] });
      const others = Array.from({ length: 600 }, (_, i) => `x${String(i)}`);
      // More than a read takes have the pages read, unless every row stays.
      store.holdPlaces();
      await store.readEdited(["r3", ...others]);
      expect(get).toHaveBeenCalledTimes(1);
      const asked = get.mock.calls[0]?.[0] as {
        tableId: string;
        rowIds: string[];
      };
      expect(asked.tableId).toBe("table");
      expect(asked.rowIds).toHaveLength(500);
      expect(asked.rowIds[0]).toBe("r3");
      expect(store.rowAt(3)).toEqual({ id: "r3", score: 1 });
      expect(store.rowAt(4)).toEqual({ id: "r4" });
      expect(store.getSnapshot().version).toBe(3);
    });

    it("asks once more for rows the network cut: the change is not missed", async () => {
      table(25);
      const store = await opened();
      vi.useFakeTimers();
      get.mockRejectedValueOnce(new Unreached());
      get.mockResolvedValueOnce({ rows: [{ id: "r3", score: 7 }] });
      const reading = store.readEdited(["r3"]);
      await vi.advanceTimersByTimeAsync(1_000);
      await reading;
      expect(get).toHaveBeenCalledTimes(2);
      expect(store.rowAt(3)).toMatchObject({ id: "r3", score: 7 });
    });

    it("reads the pages, not the rows alone, past a read's worth changed here", async () => {
      const store = await loaded();
      const many = Array.from({ length: 501 }, (_, at) => `r${String(at)}`);
      get.mockResolvedValue({ rows: [row(4)] });
      read.mockResolvedValueOnce({
        rows: [row(5)],
        total: 1,
        totalEstimated: false,
        groups: [],
      });
      await store.readEdited(many);
      expect(read).toHaveBeenCalledTimes(2);
      await store.readEdited(many.slice(0, 500));
      expect(read).toHaveBeenCalledTimes(2);
    });

    it("leaves the rows as they were when the read fails or the store closed", async () => {
      table(25);
      const store = await opened();
      get.mockRejectedValueOnce(new Error("offline"));
      await expect(store.readEdited(["r3"])).resolves.toBeUndefined();
      expect(store.rowAt(3)).toEqual({ id: "r3" });
      let answer: (value: unknown) => void = () => undefined;
      get.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const reading = store.readEdited(["r3"]);
      store.close();
      answer({ rows: [{ id: "r3", score: 2 }] });
      await reading;
      expect(store.rowAt(3)).toEqual({ id: "r3" });
    });

    it("reads the pages again, not the rows, past a read's worth of changes", async () => {
      table(25);
      const store = await opened();
      vi.useFakeTimers();
      get.mockResolvedValue({ rows: [] });
      const others = (count: number) =>
        Array.from({ length: count }, (_, i) => `x${String(i)}`);
      store.refetchIdsSoon(["r0", ...others(499)]);
      await vi.advanceTimersByTimeAsync(600);
      expect(get).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(1);
      store.refetchIdsSoon(["r0", ...others(500)]);
      await vi.advanceTimersByTimeAsync(600);
      expect(get).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(2);
    });
  });

  describe("a row changed here", () => {
    it("changes the row it names, wherever it is, and tells who listens", async () => {
      table(25);
      const store = await opened();
      await store.waitFor(10, 19);
      const heard = vi.fn();
      const stop = store.subscribe(heard);
      const version = store.getSnapshot().version;
      store.patchLocal("r12", { score: 4 });
      expect(store.rowAt(12)).toEqual({ id: "r12", score: 4 });
      expect(store.rowAt(11)).toEqual({ id: "r11" });
      expect(store.rowAt(2)).toEqual({ id: "r2" });
      expect(heard).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot().version).toBe(version + 1);
      stop();
      store.patchLocal("r12", { score: 5 });
      expect(heard).toHaveBeenCalledTimes(1);
      expect(store.rowAt(12)).toEqual({ id: "r12", score: 5 });
    });

    it("lets a row named twice in one save go once that save answered", async () => {
      table(25);
      const store = await opened();
      store.patchLocal("r1", { score: 3 });
      const release = store.holdRows(["r1", "r1"]);
      release();
      get.mockResolvedValueOnce({ rows: [{ id: "r1", score: 7 }] });
      await store.readEdited(["r1"]);
      expect(store.rowAt(1)).toEqual({ id: "r1", score: 7 });
    });
  });

  describe("closed while it reads", () => {
    /** A read that ends only when it is given up, as `fetch` does. */
    const untilGivenUp = () =>
      read.mockImplementationOnce(
        (_input: unknown, { signal }: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              reject(new DOMException("Given up", "AbortError"));
            });
          }),
      );

    it("gives its reads up, says nothing of it, and reads again if it opens again", async () => {
      untilGivenUp();
      const store = new RowPages("key", "table", {}, 100);
      store.start();
      expect(read).toHaveBeenCalledTimes(1);
      store.close();
      // As Strict Mode does, before the read given up has ended.
      read.mockResolvedValueOnce({
        rows: [row(3)],
        total: 1,
        totalEstimated: false,
        groups: [],
      });
      store.start();
      expect(read).toHaveBeenCalledTimes(2);
      await vi.waitFor(() => {
        expect(store.rowAt(0)).toEqual({ id: "r1", score: 3 });
      });
      expect(store.getSnapshot().error).toBeNull();
    });

    it("gives up a count of every row, and tells nobody", async () => {
      const store = await loaded();
      untilGivenUp();
      const counting = store.countExactly();
      store.close();
      await expect(counting).resolves.toBeUndefined();
      expect(store.getSnapshot().total).toBe(1);
    });
  });

  describe("counting every row", () => {
    it("asks for the exact count alone, and takes it", async () => {
      table(25, { total: 1000, estimated: true });
      const store = await opened();
      read.mockResolvedValueOnce({
        rows: [],
        total: 25,
        totalEstimated: false,
        groups: [],
      });
      await store.countExactly();
      expect(read.mock.calls.at(-1)?.[0]).toEqual({
        tableId: "table",
        offset: 0,
        limit: 1,
        timeZone: expect.any(String),
        exactTotal: true,
        withGroups: "none",
      });
      expect(store.getSnapshot()).toMatchObject({
        total: 25,
        totalEstimated: false,
      });
    });

    it("keeps the count it has when none comes, or the store closed", async () => {
      table(25);
      const store = await opened();
      const version = store.getSnapshot().version;
      read.mockResolvedValueOnce({
        rows: [],
        total: null,
        totalEstimated: false,
        groups: [],
      });
      await store.countExactly();
      read.mockResolvedValueOnce({
        rows: [],
        total: 7,
        totalEstimated: false,
        groups: [],
      });
      store.close();
      await store.countExactly();
      expect(store.getSnapshot()).toMatchObject({ total: 25, version });
    });
  });
});

describe("what a message on the table's channel reads again", () => {
  const rows = (
    op: "insert" | "update" | "delete" | "refresh",
  ): ServerMessage => ({ type: "rows", channel: "table", op, rowIds: ["r1"] });

  it("reads the rows a change names, and the pages when rows come or go", () => {
    expect(readAfter(rows("update"))).toEqual(["r1"]);
    expect(readAfter(rows("insert"))).toBe("pages");
    expect(readAfter(rows("delete"))).toBe("pages");
    expect(readAfter(rows("refresh"))).toBe("pages");
  });

  it("reads nothing for what does not touch the rows", () => {
    expect(
      readAfter({
        type: "presence",
        channel: "table",
        tab: "t1",
        userId: "u1",
        name: "Ada",
      }),
    ).toBeNull();
    expect(readAfter({ type: "catalog", channel: "table" })).toBeNull();
    expect(readAfter({ type: "beat" })).toBeNull();
  });
});

describe("groups counted again", () => {
  const group = (key: string, count: number, depth = 1): Groups[number] => ({
    keys: depth === 1 ? [key, null] : ["a", key],
    depth,
    count,
    start: 0,
  });

  it("are all there are, a group no longer named being empty", () => {
    const now = [group("b", 2)];
    expect(countedAgain([group("a", 1), group("b", 1)], now)).toBe(now);
  });

  it("keep the count of those a count that stopped at its ceiling did not come to", () => {
    const now = Array.from({ length: ceilingOf("read.groups") }, (_, at) =>
      group(String(at), 2),
    );
    const had = [group("a", 1), group("7", 1), group("7", 3, 2)];
    const counted = countedAgain(had, now);
    expect(counted.slice(0, now.length)).toEqual(now);
    expect(counted.slice(now.length)).toEqual([had[0], had[2]]);
  });
});
