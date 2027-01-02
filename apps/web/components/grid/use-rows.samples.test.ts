import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RowItem } from "../../lib/types";

/**
 * Sequences of changes drawn at random, one's own and other people's, over
 * reads that answer in any order: once everything has answered, the store says
 * what a reload would. A sequence that fails is played alone by its number.
 */

const { read, get } = vi.hoisted(() => ({ read: vi.fn(), get: vi.fn() }));
vi.mock("../../lib/trpc", () => ({
  trpc: { rows: { read: { query: read }, get: { query: get } } },
}));
vi.mock("../../lib/realtime", () => ({ useChannel: () => undefined }));

const { RowPages } = await import("./use-rows");
const { Unreached } = await import("../../lib/reach");

/**
 * `lane` places the row, 3 being left out; `twice` is worked out of `note`, and
 * `column`, by which the view may place its rows, out of `lane`. `before` is the
 * note of another row, where the rows are worked out from one another.
 */
type Row = { id: string; lane: number; note: number };
type Values = Partial<Pick<Row, "lane" | "note">>;
/** What is read again once a row has moved; nothing in a grid without groups. */
type How = "goes" | "counted" | "stays";
type Kind = Partial<{
  others: boolean;
  /** One's own changes may be to a row still being saved. */
  again: boolean;
  /** Every row is kept in its place for a while. */
  holds: boolean;
  /** Links, drawn once they are saved, which may be refused. */
  links: boolean;
  /** One's own rows added and deleted. */
  rows: boolean;
  /** A request may be lost, not twice in a row. */
  loses: boolean;
  /** What places the rows is worked out of the field that is changed. */
  computed: boolean;
  /** Each row says the note of another, which no page may hold. */
  across: boolean;
  /** The rows in sight are some of them, and others as one scrolls. */
  scrolls: boolean;
  /** Answers come sooner than a change is heard of. */
  quick: boolean;
}>;

const PAGE = 5;
const SEQUENCES = 250;
/**
 * Further on, those that see what the first do not: a row others moved as it is
 * saved, a link saved in a row that has left the pages meanwhile, one read with
 * its page just after it changed, or brought by another page where it has moved,
 * one changed and put back before it is read, which another has read between, or
 * while it is being saved, and one that two pages hold.
 */
const SEEN = [
  303, 369, 834, 1102, 1167, 1914, 2082, 3491, 6941, 7195, 8135, 8183,
];

const later = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });

/** Draws that are the same each time for a sequence (Park and Miller). */
function draws(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  return { next, below: (limit: number) => Math.floor(next() * limit) };
}

const told = ({ id, lane, note }: Row, before?: number) =>
  ({
    id,
    lane,
    note,
    twice: note * 2,
    column: `lane ${String(lane)}`,
    ...(before === undefined ? {} : { before }),
  }) as unknown as RowItem;

/** A table, its server and the network, which the store reads through. */
function world(
  seed: number,
  how: How,
  together: boolean,
  { loses = false, computed = false, across = false, quick = false }: Kind,
) {
  const draw = draws(seed * 7_919 + 13);
  const spread = draws(seed * 104_729 + 7);
  vi.spyOn(Math, "random").mockImplementation(spread.next);
  let rows: Row[] = Array.from({ length: 23 }, (_, index) => ({
    id: `r${String(index).padStart(2, "0")}`,
    lane: index % 3,
    note: 0,
  }));
  let made = rows.length;
  const shown = () =>
    rows
      .filter(({ lane }) => lane !== 3)
      .sort((a, b) => a.lane - b.lane || a.id.localeCompare(b.id));
  /** A row as the server says it: with the note of the third one before it. */
  const says = (row: Row) => {
    if (!across) return told(row);
    const other = Number(row.id.slice(1)) - 3;
    const near = rows.find(({ id }) => Number(id.slice(1)) === other);
    return told(row, near?.note ?? -1);
  };
  const counts = () =>
    [0, 1, 2].map((lane) => shown().filter((row) => row.lane === lane).length);
  const lag = () => (quick ? 5 + draw.below(45) : 20 + draw.below(400));
  const lags = new Map<number, [number, number]>();
  /** Requests made at once go out as one, or each on its own. */
  const way = (): [number, number] => {
    const own: [number, number] = [lag(), lag()];
    if (!together) return own;
    const shared = lags.get(Date.now()) ?? own;
    lags.set(Date.now(), shared);
    return shared;
  };
  const lostAt = new Map<string, number>();
  /** Loses a request now and then: it is answered when it is asked again. */
  const travel = (what: string) => {
    if (!loses || Date.now() - (lostAt.get(what) ?? 0) < 3_000) return;
    if (draw.next() > 0.1) return;
    lostAt.set(what, Date.now());
    throw new Unreached();
  };
  read.mockImplementation(
    async (
      asked: { offset: number; limit: number; withGroups: string },
      { signal }: { signal: AbortSignal },
    ) => {
      const [there, back] = way();
      await later(there);
      travel(`${String(asked.offset)} ${asked.withGroups}`);
      const all = shown();
      const answer = {
        rows: all.slice(asked.offset, asked.offset + asked.limit).map(says),
        total: all.length,
        totalEstimated: false,
        groups:
          asked.withGroups === "none"
            ? []
            : counts().map((count, lane) => ({
                keys: [lane],
                depth: 1,
                count,
              })),
      };
      await later(back);
      if (signal.aborted) throw new DOMException("aborted", "AbortError");
      return answer;
    },
  );
  get.mockImplementation(async ({ rowIds }: { rowIds: string[] }) => {
    await later(lag());
    travel(rowIds.join());
    const found = rows.filter(({ id }) => rowIds.includes(id)).map(says);
    await later(lag());
    return { rows: found };
  });

  const store = new RowPages("key", "table", {}, PAGE, "starts");
  // As `standingOf` names them.
  const by = computed ? ["column", "lane"] : ["lane"];
  const notes = across ? ["note"] : [];
  store.stand(
    how === "goes"
      ? { by: [...by, ...notes], how }
      : { by: how === "stays" ? [] : by, how, across: notes },
  );
  const tell = async (ids: string[] | "pages") => {
    await later(5 + draw.below(60));
    if (ids === "pages") store.refreshSoon();
    else store.refetchIdsSoon(ids);
  };
  const held = () => store.loadedRows() as unknown as Row[];
  const movedAt = new Map<string, number>();
  const write = (id: string, values: Values) => {
    if (values.lane !== undefined) movedAt.set(id, Date.now());
    rows = rows.map((row) => (row.id === id ? { ...row, ...values } : row));
    void tell([id]);
  };

  /** The saves of a row go one after the other, as the app sends them. */
  const saves = new Map<string, Promise<void>>();
  const edit = (row: Row, values: Values) => {
    const seen: Values =
      values.lane === undefined ? { note: row.note } : { lane: row.lane };
    store.patchLocal(row.id, values);
    const release = store.holdRows([row.id]);
    const before = saves.get(row.id) ?? Promise.resolve();
    saves.set(
      row.id,
      before.then(async () => {
        await later(lag());
        const stored = rows.find(({ id }) => id === row.id);
        // Refused where someone else changed what the person saw.
        const taken =
          stored !== undefined &&
          Object.entries(seen).every(
            ([name, value]) => stored[name as keyof Values] === value,
          );
        if (taken) write(row.id, values);
        await later(lag());
        if (!taken) store.patchLocal(row.id, seen);
        release();
        void store.readEdited([row.id]);
      }),
    );
  };

  /** Links a row: what it works out of them is drawn once it is read. */
  const link = (row: Row, note: number) => {
    const release = store.holdRows([row.id]);
    const taken = draw.next() < 0.6;
    void (async () => {
      await later(lag());
      if (taken) write(row.id, { note });
      await later(lag());
      release();
      void store.readEdited([row.id]);
    })();
  };
  /** Adds a row, or deletes this one: the pages are read again after it. */
  const change = (row?: Row) => {
    void (async () => {
      await later(lag());
      if (row) rows = rows.filter(({ id }) => id !== row.id);
      else {
        const id = `r${String(made).padStart(2, "0")}`;
        made += 1;
        rows = [...rows, { id, lane: draw.below(3), note: 0 }];
      }
      void tell("pages");
      await later(lag());
      store.refresh();
    })();
  };

  /**
   * Whether someone else moves this row. Two cases are known and left aside for
   * the counts of a grid, which the next change puts right: a row it does not
   * hold, and one taken elsewhere and back before it is read, which only a count
   * has seen.
   */
  const moves = (id: string) => {
    if (how === "goes") return true;
    const long = Date.now() - (movedAt.get(id) ?? 0) > 3_000;
    return long && held().some((row) => row.id === id);
  };
  /** What someone else does: a row comes, goes, or changes. */
  const others = () => {
    const kind = draw.next();
    const row = rows[draw.below(rows.length)];
    if (!row || kind < 0.2) {
      const id = `r${String(made).padStart(2, "0")}`;
      made += 1;
      rows = [...rows, { id, lane: draw.below(3), note: 0 }];
      void tell("pages");
    } else if (kind < 0.35) {
      rows = rows.filter(({ id }) => id !== row.id);
      void tell("pages");
    } else if (kind < 0.75 && moves(row.id)) {
      write(row.id, { lane: draw.below(4) });
    } else write(row.id, { note: 1 + draw.below(50) });
  };

  return {
    store,
    draw,
    edit,
    link,
    change,
    others,
    held,
    shown,
    says,
    counts,
    rows: () => rows,
  };
}

/** Plays a sequence, and says what the store then has wrong. */
async function play(
  seed: number,
  how: How,
  kind: Kind,
  together: boolean,
): Promise<string[]> {
  const { others, again, holds, links } = kind;
  const at = world(seed, how, together, kind);
  const { store, draw } = at;
  store.start();
  await later(1_500);
  // Changes may begin while the pages further down are on their way.
  const scroll = () => {
    const first = draw.below(18);
    store.ensure(first, first + 5);
  };
  if (kind.scrolls) scroll();
  else store.ensure(0, 22);
  await later(draw.below(1_500));
  const edited = new Map<string, number>();
  let release: (() => void) | undefined;
  for (let step = 4 + draw.below(8); step > 0; step -= 1) {
    const what = draw.next();
    if (kind.scrolls && draw.next() < 0.3) scroll();
    if (holds && what < 0.2) {
      release?.();
      release = release ? undefined : store.holdPlaces();
    } else if (others && what > 0.6) at.others();
    else if (kind.rows && what > 0.4) {
      const held = at.held();
      at.change(draw.next() < 0.6 ? held[draw.below(held.length)] : undefined);
    } else {
      const held = at.held();
      const last = [...edited.keys()].at(-1);
      const row =
        (again && draw.next() < 0.6
          ? held.find(({ id }) => id === last)
          : undefined) ?? held[draw.below(held.length)];
      const over = Date.now() - (edited.get(row?.id ?? "") ?? 0) > 3_000;
      if (row && links && draw.next() < 0.5) at.link(row, draw.below(99));
      else if (row && (again || over)) {
        edited.delete(row.id);
        edited.set(row.id, Date.now());
        at.edit(
          row,
          draw.next() < 0.7
            ? { lane: (row.lane + 1 + draw.below(3)) % 4 }
            : { note: row.note + 1 + draw.below(50) },
        );
      }
    }
    await later(draw.below(900));
  }
  release?.();
  if (kind.scrolls) store.ensure(0, 22);
  await later(9_000);

  const wrong: string[] = [];
  const same = (what: string, has: unknown, is: unknown) => {
    const [now, truth] = [JSON.stringify(has), JSON.stringify(is)];
    if (now !== truth) wrong.push(`${what}: ${now}, and not ${truth}`);
  };
  const held = at.held();
  const snapshot = store.getSnapshot();
  const groups = snapshot.recounted ?? snapshot.groups;
  if (how === "goes") {
    same("rows", held, at.shown().slice(0, held.length).map(at.says));
    same("total", snapshot.total, at.shown().length);
  } else {
    // Its lines stay where they are, and say what is stored.
    const stored = new Map(at.rows().map((row) => [row.id, at.says(row)]));
    const kept = held.filter(({ id }) => stored.has(id));
    same(
      "lines",
      kept,
      kept.map(({ id }) => stored.get(id)),
    );
  }
  if (how !== "stays") {
    same(
      "counts",
      groups.map(({ count }) => count),
      at.counts(),
    );
  }
  store.close();
  return wrong;
}

const KINDS: [string, Kind][] = [
  ["one's own", {}],
  ["one's own, of a row changed again at once", { again: true }],
  ["one's own and other people's", { others: true }],
  [
    "the same, under an editor that keeps every row in place",
    { others: true, again: true, holds: true },
  ],
  ["the same, links among them", { others: true, again: true, links: true }],
  ["rows added and deleted among them", { others: true, rows: true }],
  ["requests lost on their way", { others: true, loses: true }],
  [
    "the same as an editor's, placed by a formula",
    { others: true, again: true, holds: true, computed: true },
  ],
  [
    "one's own and other people's, each row saying what another holds",
    { others: true, again: true, links: true, across: true },
  ],
  [
    "the same, rows added and deleted and requests lost among them",
    { others: true, rows: true, loses: true, holds: true, across: true },
  ],
  [
    "each row saying what another holds, as one scrolls among them",
    { others: true, again: true, across: true, scrolls: true },
  ],
  [
    "the same, answered sooner than a change is heard of",
    { others: true, again: true, across: true, scrolls: true, quick: true },
  ],
];

describe.each([
  ["rows that go where their values place them", "goes"],
  ["a grouped grid's lines, which stay", "counted"],
  ["a grid's lines, which stay", "stays"],
] as const)("%s", (_name, how) => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe.each([
    ["answered together", true],
    ["each answered on its own", false],
  ])("reads %s", (_way, together) => {
    it.each(KINDS)(
      "are as a reload has them after changes: %s",
      async (_kind, kind) => {
        const wrong: string[] = [];
        const first = Array.from({ length: SEQUENCES }, (_, at) => at + 1);
        for (const seed of [...first, ...SEEN]) {
          const played = play(seed, how, kind, together);
          await vi.advanceTimersByTimeAsync(30_000);
          for (const fault of await played) {
            wrong.push(`sequence ${String(seed)}, ${fault}`);
          }
        }
        expect(wrong).toEqual([]);
      },
    );
  });
});
