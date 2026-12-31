import { describe, expect, it } from "vitest";
import type { RowItem } from "../../lib/types";
import {
  filtersAfter,
  FOLLOWERS_AT_MOST,
  followersOf,
} from "./timeline-followers";
import type { DayField } from "./view-days";

const start: DayField = { name: "from", withTime: false };
const end: DayField = { name: "to", withTime: false };

/** A row by its days of November, and the rows it comes after. */
const row = (
  id: string,
  from: number | null,
  to: number | null,
  ...after: string[]
) => {
  const day = (at: number | null) =>
    at === null ? null : `2026-11-${String(at).padStart(2, "0")}`;
  return {
    id,
    from: day(from),
    to: day(to),
    after: after.map((one) => ({ id: one, label: one })),
  } as unknown as RowItem;
};

/** The rows moved, by their days: "b 5-7". */
async function follow(
  moved: RowItem,
  table: readonly RowItem[],
  more: {
    stay?: string;
    start?: DayField;
    end?: DayField;
    /** The end is worked out: no move writes it. */
    computed?: boolean;
  } = {},
) {
  const asked: string[][] = [];
  const given = await followersOf({
    moved,
    dependency: "after",
    start: more.start ?? start,
    end: more.end ?? end,
    movable: (one) =>
      one.id === more.stay
        ? undefined
        : {
            start: more.start ?? start,
            end: more.computed ? undefined : (more.end ?? end),
          },
    read: (ids) => {
      asked.push([...ids]);
      return Promise.resolve(
        table.filter((one) =>
          (one as unknown as { after: Array<{ id: string }> }).after.some(
            ({ id }) => ids.includes(id),
          ),
        ),
      );
    },
  });
  return {
    asked,
    given,
    moves:
      given?.map(
        ({ row: { id }, values }) =>
          `${id} ${Object.values(values)
            .map((value) => String(Number(value.slice(8, 10))))
            .join("-")}`,
      ) ?? null,
  };
}

describe("the rows that follow one that moved", () => {
  it("start the day after it ends, for as long as before", async () => {
    // It ends on the 6th now; they started on the 4th and on the 9th.
    const { moves, given } = await follow(row("a", 4, 6), [
      row("b", 4, 5, "a"),
      row("c", 9, 9, "a"),
    ]);
    expect(moves).toEqual(["b 7-8"]);
    expect(given?.[0]?.seen).toEqual({ from: "2026-11-04", to: "2026-11-05" });
  });

  it("push the ones behind them, once where two ways lead there", async () => {
    const { moves, asked } = await follow(row("a", 4, 6), [
      row("b", 5, 6, "a"),
      row("c", 5, 5, "a"),
      row("d", 7, 7, "b", "c"),
      // Far enough already.
      row("e", 20, 21, "d"),
    ]);
    expect(moves).toEqual(["b 7-8", "c 7-7", "d 9-9"]);
    expect(asked).toEqual([["a"], ["b", "c"], ["d"]]);
  });

  it("move again behind a longer way read after a shorter one", async () => {
    const { moves } = await follow(row("a", 1, 3), [
      row("d", 3, 3, "a", "c"),
      row("b", 3, 5, "a"),
      row("c", 4, 6, "b"),
    ]);
    expect(moves).toEqual(["d 10-10", "b 4-6", "c 7-9"]);
  });

  it("stay where they may not change, and those behind them", async () => {
    const table = [row("b", 4, 5, "a"), row("c", 6, 6, "b")];
    expect((await follow(row("a", 4, 9), table, { stay: "b" })).moves).toEqual(
      [],
    );
    // Without a date, there is nothing to move.
    expect(
      (await follow(row("a", 4, 9), [row("b", null, null, "a")])).moves,
    ).toEqual([]);
  });

  it("move by their end where they only have one", async () => {
    const { moves } = await follow(row("a", 4, 6), [row("b", null, 5, "a")]);
    expect(moves).toEqual(["b 6"]);
  });

  it("push those behind them by an end that is worked out from the start", async () => {
    const { moves, given } = await follow(
      row("a", 7, 9),
      [row("b", 7, 11, "a"), row("c", 12, 12, "b")],
      { computed: true },
    );
    // The first runs from the 10th to the 14th once it is written.
    expect(moves).toEqual(["b 10", "c 15"]);
    expect(given?.[0]?.seen).toEqual({ from: "2026-11-07" });
  });

  it("are not moved in a circle, nor by thousands", async () => {
    expect(
      (
        await follow(row("a", 4, 6, "b"), [
          row("a", 4, 6, "b"),
          row("b", 5, 5, "a"),
        ])
      ).moves,
    ).toBeNull();
    expect(
      (
        await follow(row("a", 4, 6), [
          row("b", 5, 5, "a", "c"),
          row("c", 5, 5, "b"),
        ])
      ).moves,
    ).toBeNull();
    // A row that names itself is no circle.
    expect(
      (await follow(row("a", 4, 6), [row("b", 5, 5, "a", "b")])).moves,
    ).toEqual(["b 7-7"]);
    const many = Array.from({ length: FOLLOWERS_AT_MOST + 1 }, (_, at) =>
      row(`r${String(at)}`, 5, 5, "a"),
    );
    expect((await follow(row("a", 4, 6), many)).moves).toBeNull();
    expect((await follow(row("a", 4, 6), many.slice(1))).moves).toHaveLength(
      FOLLOWERS_AT_MOST,
    );
  });

  it("are not moved where not all of them could be read", async () => {
    expect(
      await followersOf({
        moved: row("a", 4, 6),
        dependency: "after",
        start,
        end,
        movable: () => ({ start, end }),
        read: () => Promise.resolve(null),
      }),
    ).toBeNull();
  });

  it("keep their hour, and wait for the hour it ends at", async () => {
    const at = (name: string): DayField => ({
      name,
      withTime: true,
      zone: "Europe/Paris",
    });
    const timed = (id: string, from: string, to: string, ...after: string[]) =>
      ({
        id,
        from,
        to,
        after: after.map((one) => ({ id: one, label: one })),
      }) as unknown as RowItem;
    const moved = timed("a", "2026-10-23T08:00:00Z", "2026-10-24T10:00:00Z");
    const { given } = await follow(
      moved,
      [
        // Right after it, the same day: it stays.
        timed("b", "2026-10-24T10:00:00Z", "2026-10-24T12:00:00Z", "a"),
        // An hour too soon, the day the clocks go back: ten o'clock still.
        timed("c", "2026-10-24T08:00:00Z", "2026-10-24T09:00:00Z", "a"),
      ],
      { start: at("from"), end: at("to") },
    );
    expect(given?.map(({ values }) => values)).toEqual([
      { from: "2026-10-25T09:00:00.000Z", to: "2026-10-25T10:00:00.000Z" },
    ]);
    // A week later, an hour more has gone by than seven days hold.
    const later = await follow(
      timed("a", "2026-10-29T08:00:00Z", "2026-10-30T08:00:00Z"),
      [timed("b", "2026-10-23T07:00:00Z", "2026-10-23T09:00:00Z", "a")],
      { start: at("from"), end: at("to") },
    );
    expect(later.given?.map(({ values }) => values)).toEqual([
      { from: "2026-10-30T08:00:00.000Z", to: "2026-10-30T10:00:00.000Z" },
    ]);
  });
});

describe("filtersAfter", () => {
  const listed = (ids: string[]) =>
    filtersAfter("after", ids)?.map(({ conditions }) =>
      conditions.map((one) => ("value" in one ? one.value : undefined)),
    );

  it("lists as many rows in a filter as one may, and the rest in another", () => {
    const ids = Array.from({ length: 101 }, (_, at) => `r${String(at)}`);
    expect(listed(ids)).toEqual([[ids.slice(0, 100)], [["r100"]]]);
    expect(listed(["a"])).toEqual([[["a"]]]);
  });

  it("is none where a key is too long to be listed", () => {
    expect(listed(["a", "k".repeat(201)])).toBeUndefined();
  });
});
