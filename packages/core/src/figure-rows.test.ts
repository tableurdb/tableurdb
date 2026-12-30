import { describe, expect, it } from "vitest";
import {
  figurePlaceSchema,
  figureRows,
  groupOpens,
  keyOpens,
} from "./figure-rows";
import { rowsBehindSchema } from "./rows-behind";

const tableId = "00000000-0000-4000-8000-000000000001";
const viewId = "00000000-0000-4000-8000-000000000002";
const fields = [
  { name: "amount", kind: "number" },
  { name: "paid", kind: "boolean" },
  { name: "region", kind: "text" },
  { name: "sold", kind: "date" },
] as const;
const STEPS = ["new", "talking", "won"];
const north = {
  conjunction: "and" as const,
  conditions: [{ column: "region", op: "is" as const, value: "north" }],
};

const rowsOf = (
  kind: string,
  config: object,
  place: Parameters<typeof figureRows>[1] = {},
  filter?: typeof north,
  chosen?: Parameters<typeof figureRows>[2]["chosen"],
) =>
  figureRows(
    // As the page holds it, its title and its place beside its settings.
    { kind, config: { tableId, ...config }, ...{ title: "Sales", x: 0 } },
    place,
    {
      fields,
      stepsOf: (column) => (column === "region" ? STEPS : null),
      filter,
      chosen,
      at: {
        now: new Date("2027-03-18T09:30:00Z"),
        timeZone: "Europe/Paris",
        weekStart: "monday",
      },
    },
  );
const only = (column: string, op: string, value?: unknown) => ({
  conjunction: "and",
  conditions: [{ column, op, ...(value === undefined ? {} : { value }) }],
});

describe("figureRows", () => {
  it("keeps a compared figure to its period, and the other to its own", () => {
    const compared = {
      column: "amount",
      fn: "count_filled",
      datedBy: "sold",
      period: "month",
    };
    const days = (from: string, until: string) => ({
      conjunction: "and",
      conditions: [
        only("sold", "is_between", [from, until]),
        only("amount", "is_not_empty"),
      ],
    });
    expect(rowsOf("metric", compared)?.behind).toEqual({
      filter: days("2027-03-01", "2027-03-18"),
    });
    expect(rowsOf("metric", compared, { before: true })?.behind).toEqual({
      filter: days("2027-02-01", "2027-02-18"),
    });
    // What was chosen in the dashboard's filters takes the period's place.
    const chosen = { period: "last_month" } as const;
    expect(
      rowsOf("metric", compared, { before: true }, undefined, chosen)?.behind,
    ).toEqual({ filter: days("2027-01-01", "2027-01-31") });
    // One that is compared with nothing, or by a date that is no more.
    for (const [config, place] of [
      [{ column: "amount", fn: "sum" }, { before: true }],
      [{ ...compared, datedBy: "region" }, {}],
      [{ ...compared, datedBy: "gone" }, {}],
    ] as const) {
      expect(rowsOf("metric", config, place)).toBeNull();
    }
    expect(
      rowsOf("metric", compared, { before: true }, undefined, {
        until: "2027-03-01",
      }),
    ).toBeNull();
  });

  it("gives a figure every row of its view, and those alone that it counts", () => {
    expect(rowsOf("metric", { column: "amount", fn: "sum", viewId })).toEqual({
      tableId,
      viewId,
      // Whichever view they are shown in, they are those of this one.
      behind: { viewId },
    });
    const behind = (fn: string, column: string) =>
      rowsOf("metric", { column, fn })?.behind;
    expect(behind("count_empty", "region")).toEqual({
      filter: only("region", "is_empty"),
    });
    expect(behind("percent_filled", "amount")).toEqual({
      filter: only("amount", "is_not_empty"),
    });
    expect(behind("count_unique", "amount")).toEqual({
      filter: only("amount", "is_not_empty"),
    });
    expect(behind("checked", "paid")).toEqual({
      filter: only("paid", "is", true),
    });
    expect(behind("percent_unchecked", "paid")).toEqual({
      filter: only("paid", "is", false),
    });
    // A field gone meanwhile counts nothing to ask for.
    expect(behind("count_filled", "gone")).toEqual({});
  });

  it("looks for a last value among the rows that hold both fields", () => {
    expect(
      rowsOf("metric", { column: "amount", fn: "last", orderBy: "sold" })
        ?.behind.filter,
    ).toEqual({
      conjunction: "and",
      conditions: [
        only("amount", "is_not_empty"),
        only("sold", "is_not_empty"),
      ],
    });
  });

  it("keeps a chart to a category, a series, and its period", () => {
    const chart = {
      groupBy: "sold",
      period: "month",
      seriesBy: "region",
      column: "amount",
      fn: "sum",
    };
    expect(
      rowsOf("chart", chart, { key: "2026-06-01", series: null })?.behind,
    ).toEqual({
      groups: [
        { column: "sold", span: "month", keys: ["2026-06-01"] },
        { column: "region", keys: [null] },
      ],
    });
    // A whole category, whatever its series.
    expect(rowsOf("chart", chart, { key: null })?.behind.groups).toEqual([
      { column: "sold", span: "month", keys: [null] },
    ]);
    // A day is what a date is grouped by unless said.
    expect(
      rowsOf(
        "chart",
        { ...chart, period: "day", seriesBy: "sold" },
        { key: "2026-06-01", series: "2026-06-01" },
      )?.behind.groups,
    ).toEqual([{ column: "sold", keys: ["2026-06-01"] }]);
  });

  it("asks for what the second figure counts, on its own mark", () => {
    const chart = {
      groupBy: "region",
      secondFn: "checked",
      secondColumn: "paid",
    };
    expect(rowsOf("chart", chart, { key: "north" })?.behind.filter).toBe(
      undefined,
    );
    expect(
      rowsOf("chart", chart, { key: "north", second: true })?.behind.filter,
    ).toEqual(only("paid", "is", true));
  });

  it("counts in a funnel's step those already past it", () => {
    const funnel = { chartType: "funnel", groupBy: "region" };
    expect(rowsOf("chart", funnel, { key: "talking" })?.behind).toEqual({
      groups: [{ column: "region", keys: ["talking", "won"] }],
    });
    expect(rowsOf("chart", funnel, { key: "lost" })).toBeNull();
    expect(rowsOf("chart", funnel)).toBeNull();
  });

  it("keeps a histogram to one of its bins", () => {
    const histogram = { chartType: "histogram", column: "amount", bins: 4 };
    const bin = { at: 1, of: 4, lo: 0, hi: 100 };
    expect(rowsOf("chart", histogram, { bin })?.behind).toEqual({
      bin: { column: "amount", at: 1, bins: 4, lo: 0, hi: 100 },
    });
    expect(rowsOf("chart", histogram, { key: "1" })).toBeNull();
  });

  it("keeps a pivot table to a cell, a line, a column, or nothing", () => {
    const pivot = {
      rowsBy: "region",
      columnsBy: "sold",
      columnsPeriod: "year",
    };
    const line = { column: "region", keys: ["north"] };
    const column = { column: "sold", span: "year", keys: ["2026-01-01"] };
    const groups = (place: Parameters<typeof figureRows>[1]) =>
      rowsOf("pivot", pivot, place)?.behind.groups;
    expect(groups({ key: "north", series: "2026-01-01" })).toEqual([
      line,
      column,
    ]);
    expect(groups({ key: "north" })).toEqual([line]);
    expect(groups({ series: "2026-01-01" })).toEqual([column]);
    expect(groups({})).toEqual([]);
  });

  it("adds what its dashboard's filters keep", () => {
    expect(
      rowsOf("metric", { column: "amount", fn: "count_all" }, {}, north)?.behind
        .filter,
    ).toEqual(north);
    expect(
      rowsOf("metric", { column: "paid", fn: "checked" }, {}, north)?.behind
        .filter,
    ).toEqual({
      conjunction: "and",
      conditions: [north, only("paid", "is", true)],
    });
  });

  it("has no rows for what draws no figure, nor for settings it cannot read", () => {
    expect(rowsOf("view_embed", { viewId })).toBeNull();
    expect(rowsOf("chart", { groupBy: 4 })).toBeNull();
    expect(rowsOf("clock", {})).toBeNull();
  });

  it("gives what a read of rows takes", () => {
    for (const rows of [
      rowsOf("metric", { column: "paid", fn: "checked" }, {}, north),
      rowsOf(
        "chart",
        { groupBy: "sold", period: "week" },
        { key: "2026-06-01" },
      ),
      rowsOf(
        "chart",
        { chartType: "histogram", column: "amount" },
        { bin: { at: 0, of: 1, lo: 7, hi: 7 } },
      ),
    ]) {
      expect(rowsBehindSchema.safeParse(rows?.behind).success).toBe(true);
    }
  });
});

describe("a figure's place in an address", () => {
  it("is refused when it does not read", () => {
    const reads = (place: unknown) =>
      figurePlaceSchema.safeParse(place).success;
    expect(reads({})).toBe(true);
    expect(reads({ key: null, series: "north" })).toBe(true);
    expect(reads({ bin: { at: 3, of: 4, lo: -1, hi: 1 } })).toBe(true);
    expect(reads({ bin: { at: 4, of: 4, lo: -1, hi: 1 } })).toBe(false);
    expect(reads({ bin: { at: 0, of: 4, lo: 2, hi: 1 } })).toBe(false);
    expect(reads({ key: "x".repeat(1_001) })).toBe(false);
    expect(reads({ key: 4 })).toBe(false);
    expect(reads({ other: "north" })).toBe(false);
  });

  it("is offered where its rows can be found again", () => {
    expect(groupOpens({ kind: "text" }, true)).toBe(true);
    expect(groupOpens({ kind: "array" }, true)).toBe(false);
    expect(groupOpens({ kind: "links" }, true)).toBe(false);
    expect(groupOpens({ kind: "links" }, false)).toBe(true);
    expect(groupOpens(undefined, false)).toBe(false);
    expect(keyOpens(null)).toBe(true);
    expect(keyOpens(undefined)).toBe(true);
    expect(keyOpens("x".repeat(1_000))).toBe(true);
    expect(keyOpens("x".repeat(1_001))).toBe(false);
  });
});
