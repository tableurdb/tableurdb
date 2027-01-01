import { describe, expect, it } from "vitest";
import { chartSeries, funnelSeries, histogramSeries } from "./dashboards.js";

const columns = [
  {
    name: "stage",
    fieldType: "single_select",
    config: { options: [{ name: "Lead" }, { name: "Won" }, { name: "Lost" }] },
  },
  { name: "owner", fieldType: "text", config: {} },
] as unknown as Parameters<typeof chartSeries>[0];

type Group = { key: unknown; value: unknown; series?: string };

/**
 * The rows the engine gives for these groups, a list per category, in the
 * order it chose: series named "o1"… stand at that place.
 */
function chosen(
  categories: Group[][],
  counts: { categories?: number; series?: number; total?: number } = {},
) {
  return categories.flatMap((groups, place) =>
    groups.map((group) => ({
      k0: group.key,
      k1: group.series,
      a0: group.value,
      p0: String(place + 1),
      p1: group.series ? Number(group.series.slice(1)) : 1,
      n0: counts.categories ?? categories.length,
      n1: counts.series ?? 1,
      t0: counts.total ?? null,
    })),
  );
}

const own = { byValue: false, limit: 40 };

describe("chart series", () => {
  it("orders categories as the select's options, then naturally", () => {
    const result = chartSeries(
      columns,
      { groupBy: "stage", fn: "count_all", ...own },
      chosen([
        [{ key: "Lost", value: 1 }],
        [{ key: null, value: 2 }],
        [{ key: "Lead", value: "3" }],
      ]),
    );
    expect(result.categories).toEqual(["Lead", "Lost", null]);
    expect(result.series).toEqual([{ name: "", values: [3, 1, 2] }]);
  });

  it("tells the places no row stands at from those worth zero", () => {
    const dated = { dated: "day", byValue: false, limit: 40 } as const;
    const result = chartSeries(
      columns,
      { groupBy: "due", seriesBy: "stage", fn: "sum", ...dated },
      chosen([
        [{ key: "2026-03-01", value: "0", series: "o1" }],
        [
          { key: "2026-03-03", value: "2", series: "o1" },
          { key: "2026-03-03", value: "3", series: "o2" },
        ],
      ]),
    );
    expect(result.categories).toEqual([
      "2026-03-01",
      "2026-03-02",
      "2026-03-03",
    ]);
    expect(result.series).toEqual([
      { name: "o1", values: [0, 0, 2], bare: [1] },
      { name: "o2", values: [0, 0, 3], bare: [0, 1] },
    ]);
  });

  it("gives a second figure of the categories drawn, none where a group has none", () => {
    const rows = chosen([
      [{ key: "Won", value: "40" }],
      [{ key: "Lost", value: "12.5" }],
      [{ key: "Open", value: "3" }],
    ]).map((row, index) => ({ ...row, a1: ["0.25", null, "0.5"][index] }));
    const config = { groupBy: "stage", fn: "sum", byValue: true } as const;
    const two = chartSeries(
      columns,
      { ...config, secondFn: "avg", limit: 2 },
      rows,
    );
    expect(two.categories).toEqual(["Won", "Lost"]);
    expect(two.series).toEqual([{ name: "", values: [40, 12.5] }]);
    expect(two.second).toEqual({ fn: "avg", values: [0.25, null] });
    expect(
      chartSeries(columns, { ...config, limit: 2 }, rows),
    ).not.toHaveProperty("second");
  });

  it("says beside a value the text of one a float rounds, of one row alone", () => {
    const long = "12345678901234567.89";
    const config = { groupBy: "stage", fn: "sum", ...own } as const;
    const result = chartSeries(
      columns,
      { ...config, secondFn: "max" },
      chosen([
        [{ key: "Lead", value: "2.5" }],
        [{ key: "Won", value: long }],
      ]).map((row, index) => ({ ...row, a1: [long, "3"][index] })),
    );
    expect(result.series).toEqual([
      { name: "", values: [2.5, Number(long)], exact: { 1: long } },
    ]);
    expect(result.second).toEqual({
      fn: "max",
      values: [Number(long), 3],
      exact: { 0: long },
    });
    // Two groups that read alike are added up, as floats are.
    const alike = chartSeries(
      columns,
      config,
      chosen([[{ key: "Won", value: long }], [{ key: "Won", value: "1" }]]),
    );
    expect(alike.series).toEqual([{ name: "", values: [Number(long) + 1] }]);
  });

  it("keeps the engine's order by value, and says how many it left", () => {
    const result = chartSeries(
      columns,
      { groupBy: "stage", fn: "sum", byValue: true, limit: 3 },
      chosen(
        [
          [{ key: "Won", value: "40" }],
          [{ key: "Lost", value: "12.5" }],
          [{ key: "Open", value: null }],
        ],
        { categories: 3000, total: 90 },
      ),
    );
    expect(result.categories).toEqual(["Won", "Lost", "Open"]);
    expect(result.series).toEqual([{ name: "", values: [40, 12.5, null] }]);
    expect(result.omitted).toEqual({ categories: 2997, series: 0 });
    expect(result.total).toBe(90);
  });

  it("draws the first of the field's own order among those read", () => {
    const many = Array.from({ length: 60 }, (_, index) => [
      { key: `k${String(60 - index)}`, value: index },
    ]);
    const result = chartSeries(
      columns,
      { groupBy: "owner", fn: "sum", byValue: false, limit: 500 },
      chosen(many, { categories: 100 }),
    );
    expect(result.categories).toHaveLength(40);
    expect(result.categories[0]).toBe("k1");
    expect(result.omitted).toEqual({ categories: 60, series: 0 });
  });

  it("puts numbers in the order of their value, not of their digits", () => {
    const keys = ["1.5", "10", "-2.5", "1.25", null, "-19.75"];
    const result = chartSeries(
      columns,
      { groupBy: "price", fn: "count_all", ...own },
      chosen(keys.map((key) => [{ key, value: 1 }])),
    );
    expect(result.categories).toEqual([
      "-19.75",
      "-2.5",
      "1.25",
      "1.5",
      "10",
      null,
    ]);
  });

  it("puts the latest dates in the order of time, and says the rest is earlier", () => {
    const days = chosen(
      [
        [{ key: null, value: 1 }],
        [{ key: "2026-12-26", value: 3 }],
        [{ key: "2026-12-25", value: 2 }],
      ],
      { categories: 700 },
    );
    const config = {
      groupBy: "day",
      fn: "sum",
      dated: "day",
      limit: 3,
    } as const;
    const drawn = chartSeries(columns, { ...config, byValue: false }, days);
    expect(drawn.categories).toEqual(["2026-12-25", "2026-12-26", null]);
    expect(drawn.omitted).toEqual({
      categories: 697,
      series: 0,
      earlier: true,
    });
    // By value, those left out are any.
    expect(
      chartSeries(columns, { ...config, byValue: true }, days).omitted,
    ).toEqual({ categories: 697, series: 0 });
  });

  const stands = (key: string | null, value: unknown, series?: string) => [
    { key, value, ...(series ? { series } : {}) },
  ];
  const byMonth = { groupBy: "day", dated: "month", ...own } as const;
  const MONTHS = chosen([
    stands(null, "1"),
    stands("2026-04-01", "7"),
    stands("2026-01-01", "3"),
  ]);

  it("puts back the months nothing happened in: none sold, and no mean of them", () => {
    const sold = chartSeries(
      columns,
      { ...byMonth, fn: "sum", secondFn: "avg" },
      MONTHS.map((row) => ({ ...row, a1: "2" })),
    );
    expect(sold.categories).toEqual([
      "2026-01-01",
      "2026-02-01",
      "2026-03-01",
      "2026-04-01",
      null,
    ]);
    expect(sold.series[0]?.values).toEqual([3, 0, 0, 7, 1]);
    expect(sold.second?.values).toEqual([2, null, null, 2, 2]);
    expect(sold.omitted).toEqual({ categories: 0, series: 0 });
    const mean = chartSeries(
      columns,
      { ...byMonth, fn: "avg", secondFn: "count_all" },
      MONTHS.map((row) => ({ ...row, a1: 4 })),
    );
    expect(mean.series[0]?.values).toEqual([3, null, null, 7, 1]);
    expect(mean.second?.values).toEqual([4, 0, 0, 4, 4]);
  });

  it("puts none back by value, nor among what is no date", () => {
    const { categories } = chartSeries(
      columns,
      { ...byMonth, fn: "sum", byValue: true },
      MONTHS,
    );
    expect(categories).toHaveLength(3);
    expect(
      chartSeries(
        columns,
        { groupBy: "owner", fn: "sum", ...own },
        chosen([stands("2026-01-01", 1), stands("2026-04-01", 2)]),
      ).categories,
    ).toHaveLength(2);
  });

  it("says that dates are missing between those drawn, when they are too many", () => {
    const apart = chartSeries(
      columns,
      { ...byMonth, dated: "day", fn: "count_all" },
      chosen([stands("2026-06-01", 1), stands("2020-01-01", 2)]),
    );
    expect(apart.categories).toEqual(["2020-01-01", "2026-06-01"]);
    expect(apart.omitted).toEqual({ categories: 0, series: 0, between: true });
    // One date alone has none between.
    expect(
      chartSeries(
        columns,
        { ...byMonth, dated: "day", fn: "count_all" },
        chosen([stands("2020-01-01", 2)]),
      ).omitted,
    ).toEqual({ categories: 0, series: 0 });
  });

  it("draws a zero where a series has no row, and nothing where it has no mean", () => {
    const rows = chosen([
      [
        { key: "Won", value: 4, series: "o1" },
        { key: "Won", value: null, series: "o2" },
      ],
      stands("Lost", 2, "o1"),
    ]);
    const drawn = (fn: "sum" | "avg") =>
      chartSeries(columns, { ...bySeries, fn }, rows).series.map(
        ({ values }) => values,
      );
    // Rows that hold no value have no sum: that is not a sum of nothing.
    expect(drawn("sum")).toEqual([
      [4, 2],
      [null, 0],
    ]);
    expect(drawn("avg")).toEqual([
      [4, 2],
      [null, null],
    ]);
  });

  it("orders people by their names, and by nobody's id", () => {
    const people = new Map([
      ["id-1", "Zoe"],
      ["id-2", "Ana"],
      ["id-3", "Max"],
    ]);
    const held = [
      { name: "who", fieldType: "user", config: {}, people },
    ] as unknown as Parameters<typeof chartSeries>[0];
    const result = chartSeries(
      held,
      { groupBy: "who", fn: "count_all", ...own },
      chosen([
        [{ key: ["id-1"], value: 1 }],
        [{ key: null, value: 2 }],
        [{ key: ["id-3", "id-1"], value: 3 }],
        [{ key: ["id-2"], value: 4 }],
      ]),
    );
    expect(result.categories).toEqual(["id-2", "id-3, id-1", "id-1", null]);
    expect(result.series).toEqual([{ name: "", values: [4, 3, 1, 2] }]);
  });

  it("tells the others' sum of no row from one of empty values", () => {
    const rows = folded(1000, null);
    // "Won" has rows among the others, all empty; "Lead" has none.
    const others = chartSeries(
      columns,
      { ...bySeries, fn: "sum" },
      rows.filter(({ k0, p1 }) => p1 < 8 || (k0 === "Won" && p1 === 9)),
    ).series.at(-1);
    expect(others?.others).toBe(true);
    expect(others?.values).toEqual([0, null]);
  });

  /** Two stages of the eight series an engine gives, and the others' sum. */
  const folded = (count: number, others: unknown) =>
    chosen(
      ["Won", "Lead"].map((key) => [
        ...Array.from({ length: 8 }, (_, index) => ({
          key,
          series: `o${String(index + 1)}`,
          value: String(10 - index),
        })),
        ...(others === undefined ? [] : [{ key, series: "o9", value: others }]),
      ]),
      { series: count },
    );
  const bySeries = { groupBy: "stage", seriesBy: "owner", ...own };

  it("folds the smallest series into one when the measure adds up", () => {
    const result = chartSeries(
      columns,
      { ...bySeries, fn: "sum" },
      folded(1000, "3"),
    );
    expect(result.series.map((item) => item.name)).toEqual([
      ...["o1", "o2", "o3", "o4", "o5", "o6", "o7"],
      null,
    ]);
    // Told apart from the rows that hold nothing: their reader's page
    // names both, in its language.
    expect(result.series.at(-1)?.others).toBe(true);
    // The eighth, 3, with what the engine added up of all the next ones.
    expect(result.series.at(-1)?.values).toEqual([6, 6]);
    expect(result.omitted).toEqual({ categories: 0, series: 0 });
  });

  it("draws eight series as they are when there are no more", () => {
    const result = chartSeries(
      columns,
      { ...bySeries, fn: "sum" },
      folded(8, undefined),
    );
    expect(result.series).toHaveLength(8);
    expect(result.series.every((item) => item.others === undefined)).toBe(true);
  });

  it("leaves series out, and says so, when the measure does not add up", () => {
    const result = chartSeries(
      columns,
      { ...bySeries, fn: "avg" },
      folded(10, undefined),
    );
    expect(result.series).toHaveLength(7);
    expect(result.omitted.series).toBe(3);
    expect(result.total).toBeNull();
  });

  it("draws nothing for a group whose values are all empty", () => {
    const result = chartSeries(
      columns,
      { groupBy: "stage", fn: "sum", ...own },
      chosen([[{ key: "Won", value: null }]]),
    );
    expect(result.series).toEqual([{ name: "", values: [null] }]);
  });

  it("counts two keys that read alike as the one they are drawn as", () => {
    const result = chartSeries(
      columns,
      { groupBy: "owner", fn: "count_all", ...own },
      chosen([[{ key: ["a, b"], value: 1 }], [{ key: ["a", "b"], value: 2 }]]),
    );
    expect(result.series).toEqual([{ name: "", values: [3] }]);
    expect(result.omitted.categories).toBe(0);
  });
});

describe("a histogram's bins", () => {
  it("are in their order, a bin no row fell in drawn at zero", () => {
    expect(
      histogramSeries(
        [
          { bin: 3, rows: "2" },
          { bin: "0", rows: 5 },
        ],
        4,
      ),
    ).toEqual({
      categories: ["0", "1", "2", "3"],
      series: [{ name: "", values: [5, 0, 0, 2] }],
      omitted: { categories: 0, series: 0 },
      total: null,
    });
  });

  it("are none without a value to count, and what is no number is left out", () => {
    expect(histogramSeries([], 0)).toEqual({
      categories: [],
      series: [{ name: "", values: [] }],
      omitted: { categories: 0, series: 0 },
      total: null,
    });
    expect(
      histogramSeries(
        [
          { bin: null, rows: 4 },
          { bin: 0, rows: "many" },
          { bin: 0, rows: 1 },
        ],
        1,
      ).series[0]?.values,
    ).toEqual([1]);
  });
});

describe("a funnel's steps", () => {
  const STEPS = ["Lead", "Qualified", "Quoted", "Won"];
  const at = (rows: Record<string, unknown>) =>
    Object.entries(rows).map(([k0, a0]) => ({ k0, a0 }));

  it("counts at each step the rows that stand there and those past it", () => {
    const drawn = funnelSeries(STEPS, [
      // The engine gives its groups in any order, their figures as text.
      ...at({ Won: "2", Lead: "5", Qualified: 3 }),
    ]);
    expect(drawn).toEqual({
      categories: STEPS,
      // No row stands at "Quoted": the two won were quoted all the same.
      series: [{ name: "", values: [10, 5, 2, 2] }],
      omitted: { categories: 0, series: 0 },
      total: null,
    });
  });

  it("gives no figure to the last steps no row reached", () => {
    expect(funnelSeries(STEPS, at({ Qualified: 3 })).series[0]?.values).toEqual(
      [3, 3, null, null],
    );
    // A sum of rows that hold no value is none, not zero.
    expect(
      funnelSeries(STEPS, at({ Lead: "4.5", Won: null })).series[0]?.values,
    ).toEqual([4.5, null, null, null]);
    expect(funnelSeries([], at({ Lead: 3 })).categories).toEqual([]);
  });

  it("leaves out the rows at no step", () => {
    const rows = [
      ...at({ Lead: 1, "An option since removed": 7 }),
      { k0: null, a0: 9 },
    ];
    expect(funnelSeries(STEPS, rows).series[0]?.values).toEqual([
      1,
      null,
      null,
      null,
    ]);
  });

  it("draws no more steps than a chart does, those past them counted", () => {
    const many = Array.from(
      { length: 45 },
      (_, step) => `Step ${String(step)}`,
    );
    const drawn = funnelSeries(many, at({ "Step 44": 1 }));
    expect(drawn.categories).toHaveLength(40);
    expect(drawn.series[0]?.values.every((value) => value === 1)).toBe(true);
    expect(drawn.omitted).toEqual({ categories: 5, series: 0 });
  });
});
