import * as echarts from "echarts/core";
import { describe, expect, it } from "vitest";
import type { FigureWords } from "./chart-figures";
import {
  chartOption,
  markPlace,
  namesOnAxis,
  type NamedChart,
  noShares,
  pointsAlone,
  rowsAt,
  shares,
} from "./chart-view";

// A chart is drawn by the library from what `chartOption` asks of it. A
// request it cannot place is not refused: it writes "NaN" where a number
// goes, and the browser draws that part at the corner, or not at all.
// These draw each kind of chart as the page does, without a browser, and
// read the drawing.
const context = {
  colors: {
    surface: "#ffffff",
    text: "#111827",
    muted: "#6b7280",
    grid: "#e5e7eb",
    series: [
      "#1f3fae",
      "#b3261e",
      "#0f766e",
      "#a16207",
      "#6d28d9",
      "#be185d",
      "#0369a1",
      "#4d7c0f",
    ],
    font: "IBM Plex Sans",
  },
  figure: {
    format: (value: number | string | null) =>
      value === null ? "" : String(value),
    compact: (value: number) => String(value),
    durations: false,
    unit: null,
  },
  stacked: true,
  title: "Rows by week",
  dark: false,
  width: 350,
  height: 160,
  hidden: new Set<number>(),
};

const weeks = ["2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"];
const one = [{ name: "", values: [4, 6, null, 5] }];
const several = [
  { name: "Idea", values: [2, null, 1, 1] },
  { name: "Draft", values: [null, 1, 2, 2] },
  { name: "Review", values: [2, 1, 1, null] },
];

function data(patch: Partial<NamedChart>): NamedChart {
  return {
    chartType: "bar",
    fn: "count_all",
    keyTypes: { category: "date", series: null },
    categories: weeks,
    series: one,
    omitted: { categories: 0, series: 0 },
    total: null,
    ...patch,
  };
}

/** The drawing, as the SVG the page would hold. */
function drawn(chart: NamedChart, stacked = true): string {
  const instance = echarts.init(null, null, {
    renderer: "svg",
    ssr: true,
    width: 350,
    height: 160,
  });
  instance.setOption({
    ...chartOption(chart, { ...context, stacked }),
    animation: false,
  });
  const svg = instance.renderToSVGString();
  instance.dispose();
  return svg;
}

describe("shares of the total", () => {
  const towns = data({
    chartType: "pie",
    fn: "sum",
    categories: ["Lyon", "Nantes"],
    series: [{ name: "", values: [30, 50] }],
  });
  const read = (chart: NamedChart) =>
    chart.categories.map((name, index) => [
      name,
      chart.series[0]?.values[index],
    ]);

  it("are of what is drawn when nothing is left out", () => {
    expect(read(shares({ ...towns, total: 80 }, "Others"))).toEqual([
      ["Nantes", 62.5],
      ["Lyon", 37.5],
    ]);
  });

  it("count what is not drawn as one share, the last", () => {
    const omitted = { categories: 3, series: 0 };
    expect(
      read(shares({ ...towns, omitted, total: 200 }, "Others (3)")),
    ).toEqual([
      ["Nantes", 25],
      ["Lyon", 15],
      ["Others (3)", 60],
    ]);
  });

  it("name no rest for a figure that does not add up", () => {
    const omitted = { categories: 3, series: 0 };
    expect(read(shares({ ...towns, omitted }, "Others (3)"))).toHaveLength(2);
  });
});

describe("the place a mark stands for", () => {
  const plain = data({ categories: ["a", "b"] });
  const keys = ["a", null];
  const parted = data({
    keyTypes: { category: "text", series: "text" },
    series: [
      { name: "x", values: [1, 2] },
      { name: null, values: [1, 2] },
      { name: "Others", values: [1, 2], others: true },
    ] as never,
  });

  it("is its category, the rows without one included", () => {
    expect(markPlace(plain, keys, 0, 0, false)).toEqual({ key: "a" });
    expect(markPlace(plain, keys, 1, 0, false)).toEqual({ key: null });
    expect(markPlace(plain, keys, 2, 0, false)).toBeUndefined();
  });

  it("is its series too, but not of those put together", () => {
    expect(markPlace(parted, keys, 0, 0, false)).toEqual({
      key: "a",
      series: "x",
    });
    expect(markPlace(parted, keys, 0, 1, false)).toEqual({
      key: "a",
      series: null,
    });
    expect(markPlace(parted, keys, 0, 2, false)).toBeUndefined();
    // A share, or a plot pressed beside its lines, is all of a category.
    expect(markPlace(parted, keys, 0, 1, true)).toEqual({ key: "a" });
    expect(markPlace(parted, keys, 0, -1, false)).toEqual({ key: "a" });
  });

  it("tells the second figure from the first", () => {
    const two = { ...plain, second: { fn: "sum" } };
    expect(markPlace(two, keys, 0, 0, false)).toEqual({ key: "a" });
    expect(markPlace(two, keys, 0, 1, false)).toEqual({
      key: "a",
      second: true,
    });
  });

  it("is a bin, whose bounds must be known", () => {
    const bins = data({ chartType: "histogram", categories: ["0", "1", "2"] });
    expect(
      markPlace({ ...bins, bounds: { lo: 0, hi: 30 } }, keys, 2, 0, false),
    ).toEqual({ bin: { at: 2, of: 3, lo: 0, hi: 30 } });
    expect(
      markPlace({ ...bins, bounds: null }, keys, 2, 0, false),
    ).toBeUndefined();
  });

  it("follows its share, and is none for the rest", () => {
    const sorted = shares(
      data({
        chartType: "pie",
        fn: "sum",
        categories: ["Lyon", "Nantes"],
        keys: ["lyon", "nantes"],
        series: [{ name: "", values: [30, 50] }],
        omitted: { categories: 3, series: 0 },
        total: 200,
      }),
      "Others (3)",
    );
    expect(sorted.keys).toEqual(["nantes", "lyon", undefined]);
    expect(markPlace(sorted, sorted.keys, 2, 0, true)).toBeUndefined();
  });
});

describe("whether rows stand where a figure is drawn", () => {
  const data = {
    fn: "sum",
    series: [
      { name: "Won", values: [0, 0, null], bare: [1] },
      { name: "Lost", values: [0, 0, 3], bare: [0, 1] },
    ],
  };

  it("is so of a sum of zero, and not of a date put between two others", () => {
    expect([0, 1, 2].map((at) => rowsAt(data, at, 0))).toEqual([
      true,
      false,
      false,
    ]);
    expect([0, 1, 2].map((at) => rowsAt(data, at, 1))).toEqual([
      false,
      false,
      true,
    ]);
    expect(rowsAt(data, 0, 7)).toBe(false);
  });

  it("is asked of the whole category where no series is pointed at", () => {
    expect([0, 1, 2].map((at) => rowsAt(data, at, -1))).toEqual([
      true,
      false,
      true,
    ]);
    const counted = { fn: "checked", series: [{ name: "", values: [0, 2] }] };
    expect([0, 1].map((at) => rowsAt(counted, at, -1))).toEqual([false, true]);
  });

  it("is asked of the second figure by what it measures", () => {
    const two = {
      fn: "count_all",
      series: [{ name: "", values: [2, 0, 4], bare: [1] }],
      second: { fn: "sum", values: [0, 0, null] },
    };
    expect([0, 1, 2].map((at) => rowsAt(two, at, 1))).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe("what has no shares", () => {
  const of = (
    values: Array<number | null>,
    fn = "sum",
    total: number | null = null,
  ) => noShares({ fn, total, series: [{ values }] });

  it("is a measure that does not add up, or a part below zero", () => {
    expect(of([80, 90, 100], "avg")).toBe("measure");
    expect(of([80, 90], "max")).toBe("measure");
    expect(of([300, -200])).toBe("negative");
    expect(of([300, null, 0])).toBeNull();
    expect(of([3, 1], "count_filled")).toBeNull();
  });

  it("is told by the total too, where some are not drawn", () => {
    const series = [{ values: [0.1, 0.2] }];
    const told = (total: number) => noShares({ fn: "sum", total, series });
    expect(told(-5)).toBe("negative");
    // What adding them up rounds is no part below zero.
    expect(told(0.3)).toBeNull();
    expect(told(12)).toBeNull();
  });
});

describe("a point no line goes through", () => {
  const VALUES = Array.from({ length: 30 }, (_, at) =>
    at < 10 || at === 15 || at === 29 ? at + 1 : null,
  );

  it("has no value beside it", () => {
    expect([...pointsAlone(VALUES)]).toEqual([15, 29]);
    expect([...pointsAlone([1, null, 2, 3])]).toEqual([0]);
    expect([...pointsAlone([null, null])]).toEqual([]);
  });

  it("is drawn on a line of many, whose others go without a dot", () => {
    const line = (values: Array<number | null>) =>
      drawn(
        data({
          chartType: "line",
          categories: values.map((_, at) => `d${String(at)}`),
          series: [{ name: "", values }],
        }),
      );
    // A dot is an arc in the drawing: the library writes no circle.
    const dots = (svg: string) =>
      (svg.match(/<path[^>]*d="M1 0A1 1/g) ?? []).length;
    expect(dots(line(VALUES))).toBe(2);
    expect(dots(line(VALUES.map((_, at) => at)))).toBe(0);
    expect(dots(line(VALUES.slice(0, 20)))).toBe(11);
  });
});

describe("chartOption", () => {
  it("places everything it draws, whatever the kind of chart", () => {
    const kinds: NamedChart["chartType"][] = [
      "bar",
      "bar_horizontal",
      "line",
      "area",
    ];
    for (const chartType of kinds) {
      for (const series of [one, several]) {
        const svg = drawn(data({ chartType, series }));
        expect(
          svg,
          `${chartType}, ${String(series.length)} series`,
        ).not.toContain("NaN");
      }
      // Series set side by side, or of a measure that does not add up.
      const apart = drawn(data({ chartType, series: several }), false);
      expect(apart, `${chartType}, not stacked`).not.toContain("NaN");
    }
    expect(
      drawn(
        data({
          chartType: "pie",
          series: [{ name: "%", values: [50, 30, 20, null] }],
        }),
      ),
    ).not.toContain("NaN");
    expect(
      drawn(
        data({
          chartType: "histogram",
          categories: ["0", "1", "2", "3"],
          bounds: { lo: 0, hi: 40 },
        }),
      ),
    ).not.toContain("NaN");
  });

  it("draws what is left when a series is taken off, each in its own colour", () => {
    const colours = (hidden: number[]) => {
      const option = chartOption(data({ series: several }), {
        ...context,
        hidden: new Set(hidden),
      });
      return (
        option.series as Array<{ name: string; itemStyle: { color: string } }>
      ).map((item) => [item.name, item.itemStyle.color]);
    };
    const [idea, draft, review] = colours([]);
    expect(idea?.[1]).toBe("#1f3fae");
    expect(colours([0])).toEqual([draft, review]);
    expect(colours([1])).toEqual([idea, review]);
    expect(colours([0, 1, 2])).toEqual([]);
  });

  it("goes by hours on an axis of durations, whether stacked or side by side", () => {
    const series = [
      { name: "Ada", values: [3_600, 7_200] },
      { name: "Grace", values: [7_200, 9_000] },
    ];
    const step = (stacked: boolean, durations = true) =>
      chartOption(data({ series }), {
        ...context,
        figure: { ...context.figure, durations },
        stacked,
      }).yAxis as { interval?: number; max?: number };
    expect(step(true)).toMatchObject({ interval: 3_600, max: 5 * 3_600 });
    expect(step(false)).toMatchObject({ interval: 1_800, max: 9_000 });
    expect(step(true, false)).not.toHaveProperty("interval");
  });

  it("writes a value beside its bar as its field is, short past ten thousand", () => {
    const option = chartOption(data({}), {
      ...context,
      figure: {
        ...context.figure,
        format: (value) => `exact ${String(value)}`,
        compact: (value) => `short ${String(value)}`,
      },
    });
    const [bar] = option.series as Array<{
      label: { formatter: (params: { value: number | null }) => string };
    }>;
    const written = (value: number | null) => bar?.label.formatter({ value });
    expect(written(24.98)).toBe("exact 24.98");
    expect(written(12_500)).toBe("short 12500");
    expect(written(null)).toBe("");
  });

  describe("with a goal", () => {
    const goal = { value: 40, said: "Budget: {c} 40" };
    type Axis = { dataMin?: number; dataMax?: number };
    type Marked = { markLine?: { data: unknown[] } };
    const optionOf = (
      patch: Partial<NamedChart>,
      more: Partial<Parameters<typeof chartOption>[1]> = {},
    ) => chartOption(data(patch), { ...context, goal, ...more });
    const marks = (option: ReturnType<typeof chartOption>) =>
      (option.series as Marked[]).map((item) => item.markLine?.data);

    it("draws it across the values, one time, and goes as far as it", () => {
      for (const chartType of ["bar", "line", "area"] as const) {
        const option = optionOf({ chartType, series: several });
        expect(marks(option)).toEqual([[{ yAxis: 40 }], undefined, undefined]);
        expect(option.yAxis as Axis).toMatchObject({ dataMin: 0, dataMax: 40 });
      }
      const lying = optionOf({ chartType: "bar_horizontal" });
      expect(marks(lying)).toEqual([[{ xAxis: 40 }]]);
      expect(lying.xAxis as Axis).toMatchObject({ dataMax: 40 });
      // Under the values, or below zero, it takes nothing from them.
      const under = optionOf({}, { goal: { ...goal, value: -3 } });
      expect(under.yAxis as Axis).toMatchObject({ dataMin: -3, dataMax: 6 });
      expect(optionOf({}, { goal: null }).yAxis).not.toHaveProperty("dataMax");
    });

    it("is of the first of two figures, and goes with it", () => {
      const two = {
        series: [
          { name: "Sum", values: [4, 6] },
          { name: "Mean", values: [1, 2] },
        ],
      };
      const second = context.figure;
      expect(marks(optionOf(two, { second }))).toEqual([
        [{ yAxis: 40 }],
        undefined,
      ]);
      expect(marks(optionOf(two, { second, hidden: new Set([0]) }))).toEqual([
        undefined,
      ]);
      const apart = optionOf(two, { second, apart: true });
      expect(marks(apart)).toEqual([[{ yAxis: 40 }], undefined]);
      const [first, next] = apart.yAxis as Axis[];
      expect(first).toMatchObject({ dataMax: 40 });
      expect(next).not.toHaveProperty("dataMax");
    });

    it("stays on what is left when a series is taken off, and goes with the last", () => {
      const hiding = (hidden: number[]) =>
        marks(optionOf({ series: several }, { hidden: new Set(hidden) }));
      expect(hiding([0])).toEqual([[{ yAxis: 40 }], undefined]);
      expect(hiding([0, 1, 2])).toEqual([]);
    });

    it("goes by hours to a goal of hours", () => {
      const option = optionOf(
        { series: [{ name: "", values: [3_600, 7_200] }] },
        {
          goal: { value: 9 * 3_600, said: "Goal: 9:00" },
          figure: { ...context.figure, durations: true },
        },
      );
      expect(option.yAxis).toMatchObject({ interval: 7_200, max: 36_000 });
    });

    it("draws a broken line, and says it to who cannot see it", () => {
      for (const chartType of ["bar", "bar_horizontal", "line"] as const) {
        const instance = echarts.init(null, null, {
          renderer: "svg",
          ssr: true,
          width: 350,
          height: 160,
        });
        instance.setOption({ ...optionOf({ chartType }), animation: false });
        const svg = instance.renderToSVGString();
        instance.dispose();
        expect(svg, chartType).not.toContain("NaN");
        expect(svg, chartType).toContain("stroke-dasharray");
      }
      expect(optionOf({}).aria).toEqual({
        enabled: true,
        label: { description: "Rows by week. Budget: {c} 40" },
      });
    });
  });

  it("draws at once a labelled line that starts with no value", () => {
    const animated = (values: Array<number | null>, others = 0) => {
      const series = [
        { name: "Line", values },
        ...Array.from({ length: others }, (_, index) => ({
          name: `Other ${String(index)}`,
          values: [1, 2, 3, 4],
        })),
      ];
      const option = chartOption(data({ chartType: "line", series }), context);
      return (option.series as Array<{ animation?: boolean }>)[0]?.animation;
    };
    expect(animated([null, 2, 3, 4])).toBe(false);
    // A line with a first value appears as any other, a gap further on
    // or an empty end included.
    expect(animated([1, null, 3, null])).toBeUndefined();
    // Past four lines none has an end label, so nothing needs a place.
    expect(animated([null, 2, 3, 4], 4)).toBeUndefined();
  });

  it("draws no legend for a single series: its title names it", () => {
    const svg = drawn(
      data({
        chartType: "line",
        series: [{ name: "Rows", values: [1, 2, 3, 4] }],
      }),
    );
    expect(svg).not.toContain(">Rows<");
  });

  it("places everything it draws when some values are negative", () => {
    const signed = [{ name: "", values: [4, -6, null, -2] }];
    const mixed = [
      { name: "In", values: [3, -1, 2, 1] },
      { name: "Out", values: [-2, 4, -3, null] },
    ];
    for (const chartType of [
      "bar",
      "bar_horizontal",
      "line",
      "area",
    ] as const) {
      for (const series of [signed, mixed]) {
        const svg = drawn(data({ chartType, series, fn: "sum" }));
        expect(
          svg,
          `${chartType}, ${String(series.length)} series`,
        ).not.toContain("NaN");
      }
    }
  });

  it("writes a bar's value at its outer end, below a negative column", () => {
    const option = chartOption(
      data({
        categories: ["In", "Out", "Net"],
        series: [{ name: "", values: [8, -6, 4] }],
        fn: "sum",
      }),
      context,
    );
    expect(
      (option.series as Array<{ label: { position: string } }>)[0]?.label
        .position,
    ).toBe("outside");
    const svg = drawn(
      data({
        categories: ["In", "Out", "Net"],
        series: [{ name: "", values: [8, -6, 4] }],
        fn: "sum",
      }),
    );
    const zero = tickAt(svg, "0");
    const below = inkAt(svg, "-6");
    const above = inkAt(svg, "8");
    expect(zero).toBeDefined();
    expect(below).toBeDefined();
    expect(above).toBeDefined();
    // SVG y grows downward: a positive value sits above zero, a negative
    // one below it.
    expect(above?.y).toBeLessThan(zero?.y ?? 0);
    expect(below?.y).toBeGreaterThan(zero?.y ?? 0);
  });

  it("rounds the data end of a negative column, not the end on zero", () => {
    const option = chartOption(
      data({
        categories: ["In", "Out"],
        series: [{ name: "", values: [8, -6] }],
        fn: "sum",
      }),
      context,
    );
    const points = (
      option.series as Array<{
        data: Array<
          number | { value: number; itemStyle: { borderRadius: number[] } }
        >;
      }>
    )[0]?.data;
    expect(points?.[0]).toMatchObject({
      value: 8,
      itemStyle: { borderRadius: [4, 4, 0, 0] },
    });
    expect(points?.[1]).toMatchObject({
      value: -6,
      itemStyle: { borderRadius: [0, 0, 4, 4] },
    });
  });

  it("draws the axis of a curve on zero, even when every value is negative", () => {
    const option = chartOption(
      data({
        chartType: "line",
        series: [{ name: "", values: [-4, -6, -2, -5] }],
        fn: "sum",
      }),
      context,
    );
    expect(option.xAxis).toMatchObject({
      axisLine: { onZero: true },
    });
    const svg = drawn(
      data({
        chartType: "line",
        series: [{ name: "", values: [-4, -6, -2, -5] }],
        fn: "sum",
      }),
    );
    expect(svg).not.toContain("NaN");
    const zero = tickAt(svg, "0");
    expect(zero).toBeDefined();
    // The category axis is drawn on zero, which for a curve wholly below
    // zero is the top of the plot, in the muted ink rather than the grid.
    expect(svg).toMatch(
      new RegExp(
        `M[\\d.]+ ${String(zero?.y)}L[\\d.]+ ${String(zero?.y)}"[^>]*stroke="#6b7280"`,
      ),
    );
  });

  it("leaves room for the value written at a curve's end", () => {
    const wide = 1234567.25;
    const curve = (count: number) =>
      drawn(
        data({
          chartType: "line",
          series: Array.from({ length: count }, (_, index) => ({
            name: `Series ${String(index)}`,
            values: [1, 2, 3, wide + index],
          })),
        }),
        false,
      );
    // Half of it past its point for one curve, the whole for several: in a
    // drawing 350 pixels wide, at some 6 a figure.
    const room = String(wide).length * 6;
    expect(inkAt(curve(1), String(wide))?.x).toBeLessThan(350 - room / 2);
    expect(inkAt(curve(3), String(wide))?.x).toBeLessThan(350 - room);
  });

  it("writes the last value of a single curve above a rise and below a fall", () => {
    const place = (values: number[]) =>
      (
        chartOption(
          data({ chartType: "line", series: [{ name: "", values }] }),
          context,
        ).series as Array<{
          endLabel: { align?: string; verticalAlign?: string };
        }>
      )[0]?.endLabel;
    expect(place([1, 2, 3, 4])).toMatchObject({
      align: "center",
      verticalAlign: "bottom",
    });
    expect(place([-1, -2, -3, -4])).toMatchObject({
      align: "center",
      verticalAlign: "top",
    });
    const rising = drawn(
      data({
        chartType: "line",
        series: [{ name: "", values: [1, 2, 3, 4] }],
      }),
    );
    const falling = drawn(
      data({
        chartType: "line",
        series: [{ name: "", values: [-1, -2, -3, -4] }],
      }),
    );
    expect(inkAt(rising, "4")?.y).toBeLessThan(tickAt(rising, "4")?.y ?? 0);
    expect(inkAt(falling, "-4")?.y).toBeGreaterThan(
      tickAt(falling, "-4")?.y ?? 0,
    );
  });

  it("goes below zero on an axis of durations that holds a negative", () => {
    const option = chartOption(
      data({
        series: [{ name: "", values: [-3_600, 1_800, -7_200, 0] }],
        fn: "sum",
      }),
      { ...context, figure: { ...context.figure, durations: true } },
    );
    expect(option.yAxis).toMatchObject({
      interval: 1_800,
      min: -7_200,
      max: 1_800,
    });
  });

  it("measures a stack of durations on each side of zero apart", () => {
    const series = [
      { name: "In", values: [3_600, 1_800] },
      { name: "Out", values: [-7_200, null] },
      { name: "Back", values: [3_600, -1_800] },
    ];
    // Their sum is zero: an axis drawn to it would cut every bar.
    expect(
      chartOption(data({ categories: ["a", "b"], series, fn: "sum" }), {
        ...context,
        figure: { ...context.figure, durations: true },
        stacked: true,
      }).yAxis,
    ).toMatchObject({ min: -7_200, max: 7_200 });
    // Side by side, each reaches as far as its own value.
    expect(
      chartOption(data({ categories: ["a", "b"], series, fn: "sum" }), {
        ...context,
        figure: { ...context.figure, durations: true },
        stacked: false,
      }).yAxis,
    ).toMatchObject({ min: -7_200, max: 3_600 });
  });
});

describe("the value at each bar's end", () => {
  const shown = (values: number[], width: number, chartType = "bar") => {
    const option = chartOption(
      data({
        chartType: chartType as NamedChart["chartType"],
        categories: values.map(String),
        series: [{ name: "", values }],
      }),
      { ...context, width },
    );
    const [bar] = option.series as Array<{ label: { show: boolean } }>;
    return bar?.label.show;
  };
  const long = Array.from({ length: 12 }, (_, index) => 1_000_001 + index);

  it("is written while no two of them touch", () => {
    expect(shown([4, 6, 5], 350)).toBe(true);
    expect(shown(long, 1200)).toBe(true);
    // Twelve of seven digits on a phone stood one on another.
    expect(shown(long, 350)).toBe(false);
    // Each has its own line beside a horizontal bar.
    expect(shown(long, 350, "bar_horizontal")).toBe(true);
  });
});

describe("two figures of the same categories", () => {
  const words = (sign: string): FigureWords => ({
    ...context.figure,
    format: (value) => (value === null ? "—" : `${String(value)} ${sign}`),
    compact: (value) => `${String(value)} ${sign}`,
  });
  const categories = ["Lyon", "Nantes", "Brest"];
  const two = data({
    categories,
    keyTypes: { category: "text", series: null },
    series: [
      { name: "Sum · Sales", values: [40, 25, 10] },
      { name: "Average · Margin", values: [3, null, 1] },
    ],
    fn: "sum",
  });
  const drawing = (chart: NamedChart, apart: boolean) => {
    const instance = echarts.init(null, null, {
      renderer: "svg",
      ssr: true,
      width: 350,
      height: 260,
    });
    const option = chartOption(chart, {
      ...context,
      figure: words("€"),
      second: words("%"),
      apart,
      stacked: false,
      height: 260,
    });
    instance.setOption({ ...option, animation: false });
    const svg = instance.renderToSVGString();
    instance.dispose();
    return { option, texts: textsOf(svg), svg };
  };

  it("draws a band for each, its name above it, the categories once below", () => {
    for (const chartType of ["bar", "line", "area"] as const) {
      const { texts, svg } = drawing({ ...two, chartType }, true);
      expect(svg, chartType).not.toContain("NaN");
      const at = (text: string) => texts.filter((item) => item.text === text);
      const [sales, margin] = [at("Sum · Sales")[0], at("Average · Margin")[0]];
      expect(sales?.y, chartType).toBeLessThan(margin?.y ?? 0);
      for (const name of categories) {
        expect(at(name), `${chartType} ${name}`).toHaveLength(1);
        expect(at(name)[0]?.y).toBeGreaterThan(margin?.y ?? Infinity);
      }
      // Each axis in its own unit, its figures inside the drawing.
      expect(texts.some(({ text }) => text.endsWith("€"))).toBe(true);
      expect(texts.some(({ text }) => text.endsWith("%"))).toBe(true);
    }
  });

  it("sets both bands to the same edges, whatever their figures' lengths", () => {
    const { option } = drawing(
      {
        ...two,
        series: [
          { name: "Sum · Sales", values: [4_000_000, 25, 10] },
          { name: "Average · Margin", values: [3, 2, 1] },
        ],
      },
      true,
    );
    const [upper, lower] = option.grid as Array<Record<string, number>>;
    expect(upper?.left).toBe(lower?.left);
    expect(upper?.right).toBe(lower?.right);
    expect(upper?.height).toBe(lower?.height);
    expect((upper?.top ?? 0) + (upper?.height ?? 0)).toBeLessThan(
      lower?.top ?? 0,
    );
    // Seven figures, a space and a sign, in the axis's type.
    expect(upper?.left).toBeGreaterThan(9 * 6);
  });

  it("shares one scale when both are of one unit, side by side", () => {
    const { option } = drawing(two, false);
    expect(option.grid).not.toBeInstanceOf(Array);
    expect(option.yAxis).not.toBeInstanceOf(Array);
    const drawn = option.series as Array<Record<string, unknown>>;
    expect(drawn).toHaveLength(2);
    for (const bar of drawn) expect(bar).not.toHaveProperty("stack");
  });

  it("writes each value of a category in its own unit", () => {
    const { option } = drawing(two, true);
    const { formatter, trigger } = option.tooltip as {
      formatter: (items: unknown) => string;
      trigger: string;
    };
    expect(trigger).toBe("axis");
    const said = formatter([
      {
        name: "Lyon",
        seriesId: "0",
        seriesName: "Sales",
        value: 40,
        color: "",
      },
      { name: "Lyon", seriesId: "1", seriesName: "<b>", value: 3, color: "" },
    ]);
    expect(said).toContain("<strong>40 €</strong>");
    expect(said).toContain("<strong>3 %</strong>");
    expect(said).toContain("&lt;b&gt;");
  });
});

type DrawnText = { text: string; x: number; y: number; fill: string };

/** The texts of the drawing, with the place ECharts writes in a transform. */
function textsOf(svg: string): DrawnText[] {
  return [...svg.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)].flatMap((match) => {
    const attrs = match[1] ?? "";
    const text = match[2] ?? "";
    const place = /transform="translate\(([-\d.]+) ([-\d.]+)\)"/.exec(attrs);
    const fill = /fill="([^"]+)"/.exec(attrs);
    const dy = /(?:^|\s)y="([^"]+)"/.exec(attrs);
    if (!place?.[1] || !place[2] || !fill?.[1]) return [];
    return [
      {
        text,
        x: Number(place[1]),
        y: Number(place[2]) + (dy?.[1] === undefined ? 0 : Number(dy[1])),
        fill: fill[1],
      },
    ];
  });
}

/** A value written beside its mark, in the chart's ink. */
function inkAt(svg: string, text: string): DrawnText | undefined {
  return textsOf(svg).find(
    (item) => item.text === text && item.fill === "#111827",
  );
}

/** A figure of the value axis. */
function tickAt(svg: string, text: string): DrawnText | undefined {
  return textsOf(svg).find(
    (item) => item.text === text && item.fill === "#6b7280",
  );
}

describe("the names on a chart's axis", () => {
  it("gives each bar its own, cut to the room between two", () => {
    expect(namesOnAxis(460, 3, false)).toEqual({
      width: 124,
      overflow: "truncate",
      interval: 0,
    });
  });

  it("names the others' share even where some names are left out", () => {
    const towns = shares(
      data({
        chartType: "pie",
        fn: "sum",
        categories: Array.from({ length: 40 }, (_, at) => `Town ${String(at)}`),
        series: [{ name: "", values: Array.from({ length: 40 }, () => 1) }],
        omitted: { categories: 20, series: 0 },
        total: 60,
      }),
      "Others (20)",
    );
    const names = textsOf(drawn(towns)).map((item) => item.text);
    expect(names).toContain("Town 0");
    expect(names).toContain("Others (20)");
    // Not all of them: there is no room.
    expect(names).not.toContain("Town 1");
  });

  it("leaves some out when there is no room to read them all", () => {
    expect(namesOnAxis(460, 12, false)).toEqual({
      width: 96,
      overflow: "truncate",
    });
    expect(namesOnAxis(0, 0, false).interval).toBeUndefined();
  });

  it("leaves horizontal bars more than half of the width", () => {
    expect(namesOnAxis(340, 5, true).width).toBe(136);
    expect(namesOnAxis(60, 5, true).width).toBe(48);
  });

  it("asks for a font by its name, which is what its texts are measured in", () => {
    const option = chartOption(data({}), context);
    expect(option.textStyle).toMatchObject({ fontFamily: "IBM Plex Sans" });
  });

  it("keeps a long name inside the drawing", () => {
    const name = "Pont de la Bergeronnette-des-Ruisseaux";
    for (const chartType of ["bar", "bar_horizontal"] as const) {
      const svg = drawn(
        data({
          chartType,
          categories: [name, "Source", "Lock"],
          series: [{ name: "", values: [1, 2, 3] }],
        }),
      );
      expect(svg, chartType).not.toContain(`>${name}<`);
      expect(svg, chartType).toContain(">Pont de");
      // The names beside it are still there.
      expect(svg, chartType).toContain(">Source<");
      expect(svg, chartType).toContain(">Lock<");
    }
  });
});
