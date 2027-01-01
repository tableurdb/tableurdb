import { describe, expect, it } from "vitest";
import {
  createDashboardInputSchema,
  deleteDashboardInputSchema,
  deleteWidgetInputSchema,
  getDashboardInputSchema,
  layoutWidgetsInputSchema,
  MAX_DASHBOARD_WIDGETS,
  listDashboardsInputSchema,
  updateDashboardInputSchema,
  widgetDataInputSchema,
  WIDGET_ROW_MAX,
  WIDGET_TEXT_CHARS,
  firstFreeSpot,
  movedAside,
  WIDGET_SIDE,
  WIDGET_SIZES,
  reorderDashboardsInputSchema,
  dashboardWidgetConfigSchema,
  figureDatedBy,
  upsertWidgetInputSchema,
  forgetFieldInWidget,
  widgetConfigForReader,
  widgetConfigOn,
  widgetFields,
  widgetSettings,
  widgetSize,
} from "./dashboards";
import { REMOVED_FIELD } from "./view-config";

const id = "0b5c4f3e-8a5e-4c43-9f61-2d4b8d1c7a10";

describe("dashboard schemas", () => {
  it("takes a complete order of the base's dashboards", () => {
    const other = "7d2f4b1a-3c5e-4f6a-8b9c-0d1e2f3a4b5c";
    expect(
      reorderDashboardsInputSchema.parse({ baseId: id, order: [id, other] })
        .order,
    ).toEqual([id, other]);
    expect(
      reorderDashboardsInputSchema.safeParse({ baseId: id, order: [] }).success,
    ).toBe(false);
  });

  it("places a new figure beside one already there, not always under it", () => {
    const size = WIDGET_SIZES.metric;
    expect(firstFreeSpot([], size)).toEqual({ x: 0, y: 0 });
    expect(firstFreeSpot([{ x: 0, y: 0, w: 3, h: 2 }], size)).toEqual({
      x: 3,
      y: 0,
    });
    expect(
      firstFreeSpot(
        [
          { x: 0, y: 0, w: 3, h: 2 },
          { x: 3, y: 0, w: 3, h: 2 },
        ],
        WIDGET_SIZES.chart,
      ),
    ).toEqual({ x: 6, y: 0 });
  });

  it("accepts a named dashboard", () => {
    expect(
      createDashboardInputSchema.parse({ baseId: id, name: "Pilotage" }).name,
    ).toBe("Pilotage");
  });

  it("takes a dashboard with the widgets it starts from, each as one made alone", () => {
    const widget = {
      title: "Total",
      kind: "metric",
      config: { tableId: id, column: "amount", fn: "sum" },
    };
    const paths = (...widgets: unknown[]) =>
      createDashboardInputSchema
        .safeParse({ baseId: id, name: "Pilotage", widgets })
        .error?.issues.map((issue) => issue.path);
    expect(paths()).toBeUndefined();
    expect(paths(widget, { ...widget, x: 3, y: 0, w: 3, h: 2 })).toBe(
      undefined,
    );
    expect(paths(widget, { ...widget, config: { tableId: id } })).toEqual([
      ["widgets", 1, "config"],
    ]);
    expect(paths({ ...widget, h: 1 })).toEqual([["widgets", 0, "h"]]);
    // It is made with them: it names no dashboard, nor one of its widgets.
    expect(paths({ ...widget, dashboardId: id })).toEqual([["widgets", 0]]);
    expect(paths({ ...widget, widgetId: id })).toEqual([["widgets", 0]]);
    const many = Array.from({ length: MAX_DASHBOARD_WIDGETS }, () => widget);
    expect(paths(...many)).toBeUndefined();
    expect(paths(...many, widget)).toEqual([["widgets"]]);
  });

  it("checks widget configs by kind", () => {
    expect(
      dashboardWidgetConfigSchema.safeParse({
        kind: "metric",
        config: { tableId: id, column: "amount", fn: "sum" },
      }).success,
    ).toBe(true);
    expect(
      dashboardWidgetConfigSchema.safeParse({
        kind: "chart",
        config: {
          tableId: id,
          groupBy: "status",
          chartType: "pie",
        },
      }).success,
    ).toBe(true);
    // A figure reads an aggregate, or the last value by the field that
    // puts the rows in order: the one needs no order, the other has one.
    const figure = (config: Record<string, unknown>) =>
      dashboardWidgetConfigSchema.safeParse({
        kind: "metric",
        config: { tableId: id, column: "balance", ...config },
      }).success;
    expect(figure({ fn: "last", orderBy: "day" })).toBe(true);
    expect(figure({ fn: "last" })).toBe(false);
    expect(figure({ fn: "sum", orderBy: "day" })).toBe(false);
    expect(figure({ fn: "first", orderBy: "day" })).toBe(false);
    // A histogram bins one number field and counts rows.
    const histogram = (config: Record<string, unknown>) =>
      dashboardWidgetConfigSchema.safeParse({
        kind: "chart",
        config: { tableId: id, chartType: "histogram", ...config },
      }).success;
    expect(histogram({ column: "amount" })).toBe(true);
    expect(histogram({ column: "amount", bins: 12 })).toBe(true);
    expect(histogram({})).toBe(false);
    expect(histogram({ column: "amount", bins: 1 })).toBe(false);
    expect(histogram({ column: "amount", bins: 41 })).toBe(false);
    expect(histogram({ column: "amount", groupBy: "status" })).toBe(false);
    expect(histogram({ column: "amount", seriesBy: "status" })).toBe(false);
    expect(histogram({ column: "amount", fn: "sum" })).toBe(false);
    // Any other chart groups by a field, and has no bins.
    const columns = (config: Record<string, unknown>) =>
      dashboardWidgetConfigSchema.safeParse({
        kind: "chart",
        config: { tableId: id, chartType: "bar", ...config },
      }).success;
    expect(columns({ groupBy: "status" })).toBe(true);
    expect(columns({})).toBe(false);
    expect(columns({ groupBy: "status", bins: 12 })).toBe(false);
    expect(
      dashboardWidgetConfigSchema.safeParse({
        kind: "chart",
        config: { tableId: id, groupBy: "status", chartType: "scatter" },
      }).success,
    ).toBe(false);
    expect(
      dashboardWidgetConfigSchema.safeParse({
        kind: "view_embed",
        config: { tableId: id },
      }).success,
    ).toBe(false);
  });

  it("takes a chart's order, how many categories it draws, and series side by side", () => {
    const chart = (config: object) =>
      dashboardWidgetConfigSchema.safeParse({
        kind: "chart",
        config: { tableId: id, groupBy: "status", ...config },
      }).success;
    expect(chart({ order: "value", limit: 15, sideBySide: true })).toBe(true);
    expect(chart({ chartType: "line", order: "field", limit: 40 })).toBe(true);
    // Past what a chart draws, and an order nobody knows.
    expect(chart({ limit: 41 })).toBe(false);
    expect(chart({ limit: 0 })).toBe(false);
    expect(chart({ order: "random" })).toBe(false);
    // Dates grouped by a month; shares take a period too.
    expect(chart({ period: "month" })).toBe(true);
    expect(chart({ chartType: "pie", period: "quarter" })).toBe(true);
    expect(chart({ period: "decade" })).toBe(false);
    // Shares are each of the whole, largest first: how many is chosen, the
    // rest being one more, unless the figure does not add up.
    expect(chart({ chartType: "pie", limit: 5 })).toBe(true);
    expect(
      chart({ chartType: "pie", limit: 5, fn: "avg", column: "amount" }),
    ).toBe(false);
    expect(chart({ chartType: "pie", order: "value" })).toBe(false);
    expect(chart({ chartType: "pie", sideBySide: true })).toBe(false);
    expect(
      dashboardWidgetConfigSchema.safeParse({
        kind: "chart",
        config: {
          tableId: id,
          chartType: "histogram",
          column: "amount",
          limit: 5,
        },
      }).success,
    ).toBe(false);
    expect(
      dashboardWidgetConfigSchema.safeParse({
        kind: "chart",
        config: {
          tableId: id,
          chartType: "histogram",
          column: "amount",
          period: "month",
        },
      }).success,
    ).toBe(false);
  });

  it("takes a second figure of a chart's groups, where one can be drawn", () => {
    const chart = (config: object) =>
      dashboardWidgetConfigSchema.safeParse({
        kind: "chart",
        config: { tableId: id, groupBy: "status", ...config },
      }).success;
    const margin = { secondFn: "avg", secondColumn: "margin" };
    for (const chartType of ["bar", "line", "area"]) {
      expect(chart({ chartType, ...margin }), chartType).toBe(true);
    }
    expect(chart({ secondFn: "count_all" })).toBe(true);
    // Shares, steps and horizontal bars draw one; so does a chart of series.
    for (const chartType of ["pie", "funnel", "bar_horizontal"]) {
      expect(chart({ chartType, ...margin }), chartType).toBe(false);
    }
    expect(chart({ seriesBy: "town", ...margin })).toBe(false);
    // A field no figure reads, a figure without its field, a median.
    expect(chart({ secondColumn: "margin" })).toBe(false);
    expect(chart({ secondFn: "avg" })).toBe(false);
    expect(chart({ secondFn: "count_all", secondColumn: "margin" })).toBe(
      false,
    );
    expect(chart({ secondFn: "median", secondColumn: "margin" })).toBe(false);
  });

  it("takes a pivot table's lines, its columns, and what its cells measure", () => {
    const pivot = (config: Record<string, unknown>) =>
      dashboardWidgetConfigSchema.safeParse({
        kind: "pivot",
        config: { tableId: id, rowsBy: "region", ...config },
      }).success;
    // Lines alone, rows counted; then columns by month, a sum in each.
    expect(pivot({})).toBe(true);
    expect(
      pivot({
        rowsPeriod: "quarter",
        columnsBy: "day",
        columnsPeriod: "month",
        column: "amount",
        fn: "sum",
      }),
    ).toBe(true);
    // No lines; columns by the field of the lines; a period of no columns.
    expect(
      dashboardWidgetConfigSchema.safeParse({
        kind: "pivot",
        config: { tableId: id },
      }).success,
    ).toBe(false);
    expect(pivot({ columnsBy: "region" })).toBe(false);
    expect(pivot({ columnsPeriod: "month" })).toBe(false);
    // A measure that reads no field, the median, a chart's settings.
    expect(pivot({ fn: "sum" })).toBe(false);
    expect(pivot({ column: "amount", fn: "median" })).toBe(false);
    expect(pivot({ chartType: "bar" })).toBe(false);
    expect(pivot({ rowsPeriod: "decade" })).toBe(false);
  });

  it("leaves out of a widget's settings the fields hidden from its reader", () => {
    const config = {
      tableId: id,
      rowsBy: "salary",
      columnsBy: "team",
      column: "salary",
      fn: "sum",
    };
    expect(widgetConfigForReader(config, (name) => name === "salary")).toEqual({
      tableId: id,
      columnsBy: "team",
      fn: "sum",
    });
    expect(widgetConfigForReader(config, () => false)).toEqual(config);
    // Nor what the figure they are told nothing of is to reach.
    const aimed = {
      ...{ tableId: id, column: "salary", fn: "sum" },
      ...{ goal: "250000", goalName: "Payroll" },
    };
    expect(widgetConfigForReader(aimed, (name) => name === "salary")).toEqual({
      tableId: id,
      fn: "sum",
    });
    const counted = { ...aimed, fn: "count_all" };
    expect(
      widgetConfigForReader(counted, (name) => name === "salary"),
    ).toMatchObject({ goal: "250000", goalName: "Payroll" });
    const two = { ...config, secondFn: "avg", secondColumn: "salary" };
    expect(
      widgetConfigForReader(two, (name) => name === "salary"),
    ).not.toHaveProperty("secondColumn");
  });

  it("tells the fields a widget reads, each once", () => {
    expect(
      widgetFields({
        tableId: id,
        groupBy: "team",
        splitBy: "team",
        column: "pay",
        fn: "sum",
        secondColumn: "margin",
        secondFn: "avg",
      }).sort(),
    ).toEqual(["margin", "pay", "team"]);
    // A count reads no field, whatever its settings still name...
    expect(
      widgetFields({ tableId: id, column: "pay", fn: "count_all" }),
    ).toEqual([]);
    // ...but those it counts by, and the one a histogram makes its bins of.
    expect(
      widgetFields({
        tableId: id,
        groupBy: "team",
        column: "pay",
        fn: "count_all",
      }),
    ).toEqual(["team"]);
    expect(
      widgetFields({
        tableId: id,
        column: "pay",
        fn: "count_all",
        chartType: "histogram",
      }),
    ).toEqual(["pay"]);
  });

  it("marks a field deleted for good, in the widgets of its table", () => {
    const other = "7d2f4b1a-3c5e-4f6a-8b9c-0d1e2f3a4b5c";
    const config = { tableId: id, groupBy: "team", column: "pay", fn: "sum" };
    expect(forgetFieldInWidget(config, id, "team")).toEqual({
      ...config,
      groupBy: REMOVED_FIELD,
    });
    expect(
      forgetFieldInWidget({ ...config, secondColumn: "margin" }, id, "margin"),
    ).toEqual({ ...config, secondColumn: REMOVED_FIELD });
    expect(forgetFieldInWidget(config, other, "team")).toBeNull();
    expect(forgetFieldInWidget(config, id, "sum")).toBeNull();
  });

  it("refuses an upsert whose config does not match its kind", () => {
    expect(
      upsertWidgetInputSchema.safeParse({
        dashboardId: id,
        title: "Total",
        kind: "metric",
        config: { tableId: id, viewId: id },
      }).success,
    ).toBe(false);
  });

  it("parts a widget's settings from the table and the view it reads", () => {
    const other = "7d2f4b1a-3c5e-4f6a-8b9c-0d1e2f3a4b5c";
    const config = {
      tableId: id,
      viewId: id,
      column: "amount",
      fn: "sum",
    };
    // What a copy of the dashboard keeps: no id of the base it leaves.
    const settings = widgetSettings(config);
    expect(settings).toEqual({ column: "amount", fn: "sum" });
    // Given a table and a view of another base, a widget's config again.
    const placed = widgetConfigOn(settings, other, other);
    expect(placed).toEqual({ ...config, tableId: other, viewId: other });
    expect(
      dashboardWidgetConfigSchema.safeParse({ kind: "metric", config: placed })
        .success,
    ).toBe(true);
    // A widget that reads the whole table names no view.
    expect(widgetConfigOn(settings, other)).toEqual({
      column: "amount",
      fn: "sum",
      tableId: other,
    });
    // Rows drawn from a view need it: without, the config is refused.
    expect(
      dashboardWidgetConfigSchema.safeParse({
        kind: "view_embed",
        config: widgetConfigOn({}, other),
      }).success,
    ).toBe(false);
  });
});

describe("a text among a dashboard's figures", () => {
  const text = (config: object, more: object = {}) =>
    upsertWidgetInputSchema.safeParse({
      dashboardId: id,
      title: "Before tax",
      kind: "text",
      config,
      ...more,
    }).success;

  it("holds a title, and what it says under it", () => {
    expect(text({})).toBe(true);
    expect(text({ text: "All of it **before** tax." })).toBe(true);
    expect(text({ text: "a".repeat(WIDGET_TEXT_CHARS) })).toBe(true);
    expect(text({ text: "a".repeat(WIDGET_TEXT_CHARS + 1) })).toBe(false);
    expect(text({ text: " \n " })).toBe(false);
    expect(text({}, { title: " " })).toBe(false);
  });

  it("reads no table, no view and no field", () => {
    expect(text({ tableId: id })).toBe(false);
    expect(text({ text: "Orders", viewId: id })).toBe(false);
    expect(widgetFields({ text: "amount" })).toEqual([]);
    expect(forgetFieldInWidget({ text: "amount" }, id, "amount")).toBeNull();
    expect(widgetConfigOn({ text: "Orders" })).toEqual({ text: "Orders" });
  });

  it("stands on one row, where what draws rows takes two", () => {
    expect(text({}, { h: 1 })).toBe(true);
    expect(text({}, { h: 0 })).toBe(false);
    const figure = (h: number) =>
      upsertWidgetInputSchema.safeParse({
        dashboardId: id,
        title: "Total",
        kind: "metric",
        h,
        config: { tableId: id, column: "amount", fn: "sum" },
      }).success;
    expect([1, 2].map(figure)).toEqual([false, true]);
  });
});

describe("the size a widget is made with", () => {
  it("is its kind's, and a row more for a figure beside another", () => {
    const figure = { kind: "metric" as const, config: {} };
    expect(widgetSize(figure)).toEqual({ w: 3, h: 2 });
    const compared = { ...figure, config: { period: "month" } };
    expect(widgetSize(compared)).toEqual({ w: 3, h: 3 });
    // Of another kind, it says nothing.
    expect(widgetSize({ ...compared, kind: "chart" })).toEqual({ w: 6, h: 4 });
  });
});

describe("where a new widget stands", () => {
  const spot = (
    occupied: { x: number; y: number; w: number; h: number }[],
    w: number,
    h: number,
  ) => firstFreeSpot(occupied, { w, h });

  it("takes each kind's own size", () => {
    expect(WIDGET_SIZES).toEqual({
      metric: { w: 3, h: 2 },
      chart: { w: 6, h: 4 },
      pivot: { w: 8, h: 5 },
      view_embed: { w: 6, h: 4 },
      extension: { w: 6, h: 4 },
      text: { w: 12, h: 1 },
    });
  });

  it("stands beside or under a widget it only touches", () => {
    expect(spot([{ x: 3, y: 0, w: 3, h: 2 }], 3, 2)).toEqual({ x: 0, y: 0 });
    expect(spot([{ x: 0, y: 2, w: 12, h: 2 }], 12, 2)).toEqual({
      x: 0,
      y: 0,
    });
    expect(spot([{ x: 0, y: 0, w: 12, h: 2 }], 12, 2)).toEqual({
      x: 0,
      y: 2,
    });
  });

  it("goes under where the row has no room left for its width", () => {
    expect(spot([{ x: 0, y: 0, w: 8, h: 2 }], 6, 2)).toEqual({ x: 0, y: 2 });
    expect(spot([{ x: 0, y: 2, w: 12, h: 1 }], 12, 3)).toEqual({
      x: 0,
      y: 3,
    });
  });

  it("is one column wide at least and twelve at most, and one row high", () => {
    expect(spot([{ x: 0, y: 0, w: 11, h: 1 }], 0, 0)).toEqual({ x: 11, y: 0 });
    expect(spot([{ x: 0, y: 0, w: 1, h: 1 }], 20, 1)).toEqual({ x: 0, y: 1 });
  });

  it("stands under the lowest one, however low, and never over another", () => {
    const tall = Array.from({ length: MAX_DASHBOARD_WIDGETS - 1 }, (_, at) => ({
      x: 0,
      y: at * WIDGET_SIDE.max,
      w: 12,
      h: WIDGET_SIDE.max,
    }));
    const { x, y } = spot(tall, 12, WIDGET_SIDE.max);
    expect(x).toBe(0);
    expect(y).toBe(WIDGET_ROW_MAX - WIDGET_SIDE.max);
    // Where it stands, it may be moved like the others.
    expect(
      layoutWidgetsInputSchema.safeParse({
        dashboardId: id,
        widgets: [{ id, x, y, w: 12, h: WIDGET_SIDE.max }],
      }).success,
    ).toBe(true);
  });
});

describe("widgets covered by those someone placed", () => {
  const at = (name: string, x: number, y: number, w = 6, h = 2) => ({
    id: name,
    x,
    y,
    w,
    h,
  });

  it("go to the first free place, those placed and the others where they are", () => {
    const widgets = [
      at("placed", 0, 0, 12),
      at("under", 0, 0),
      at("beside", 6, 1),
      at("clear", 0, 2),
    ];
    expect(movedAside(widgets, new Set(["placed"]))).toEqual([
      at("under", 6, 2),
      at("beside", 0, 4),
    ]);
    expect(movedAside(widgets.slice(0, 1), new Set(["placed"]))).toEqual([]);
  });

  it("sets apart two that were one over the other already", () => {
    expect(
      movedAside([at("one", 0, 0), at("two", 0, 0)], new Set(["other"])),
    ).toEqual([at("two", 6, 0)]);
  });
});

describe("what each widget may be set to", () => {
  const refusedAt = (kind: string, config: Record<string, unknown>) => {
    const parsed = dashboardWidgetConfigSchema.safeParse({ kind, config });
    return parsed.success
      ? []
      : parsed.error.issues.map((issue) => issue.path.join("."));
  };
  const chart = (config: Record<string, unknown>) =>
    refusedAt("chart", { tableId: id, ...config });

  it("orders a figure's rows only for its last value", () => {
    const metric = { tableId: id, column: "amount" };
    expect(refusedAt("metric", { ...metric, fn: "last" })).toEqual([
      "config.orderBy",
    ]);
    expect(
      refusedAt("metric", { ...metric, fn: "sum", orderBy: "day" }),
    ).toEqual(["config.orderBy"]);
    expect(
      refusedAt("metric", { ...metric, fn: "last", orderBy: "day" }),
    ).toEqual([]);
  });

  it("compares a figure of a period told by a date, and not its last value", () => {
    const of = (config: Record<string, unknown>) =>
      refusedAt("metric", {
        tableId: id,
        column: "amount",
        fn: "sum",
        ...config,
      });
    const month = { datedBy: "day", period: "month" };
    expect(of(month)).toEqual([]);
    expect(of({ ...month, against: "year_before", rise: "worse" })).toEqual([]);
    expect(of({ period: "month" })).toEqual(["config.period"]);
    expect(of({ datedBy: "day" })).toEqual(["config.period"]);
    expect(of({ against: "before", rise: "better" })).toEqual([
      "config.against",
      "config.rise",
    ]);
    // The year before is the one before a year already.
    expect(of({ ...month, period: "year", against: "year_before" })).toEqual([
      "config.against",
    ]);
    expect(of({ ...month, fn: "last", orderBy: "day" })).toEqual([
      "config.datedBy",
    ]);
    expect(of({ ...month, period: "decade" })).toEqual(["config.period"]);
    expect(of({ ...month, rise: "good" })).toEqual(["config.rise"]);
    expect(
      refusedAt("chart", { tableId: id, groupBy: "stage", ...month }),
    ).toEqual(["config"]);
  });

  it("sets a goal in numbers, on a figure or on a chart that has a scale", () => {
    const figure = { tableId: id, column: "amount", fn: "sum" };
    const chart = { tableId: id, groupBy: "stage" };
    const goal = { goal: "50000.5" };
    expect(refusedAt("metric", { ...figure, ...goal })).toEqual([]);
    expect(
      refusedAt("metric", { ...figure, ...goal, goalName: "Budget" }),
    ).toEqual([]);
    for (const chartType of ["bar", "bar_horizontal", "line", "area"]) {
      expect(
        refusedAt("chart", { ...chart, ...goal, chartType }),
        chartType,
      ).toEqual([]);
    }
    // Shares, bins and steps have no scale it could be drawn on.
    for (const chartType of ["pie", "funnel"]) {
      expect(
        refusedAt("chart", { ...chart, ...goal, chartType }),
        chartType,
      ).toEqual(["config.goal"]);
    }
    expect(
      refusedAt("chart", {
        tableId: id,
        column: "amount",
        chartType: "histogram",
        ...goal,
      }),
    ).toEqual(["config.goal"]);
    for (const no of ["", "1e3", "50 000", "much", 50000]) {
      expect(refusedAt("metric", { ...figure, goal: no }), String(no)).toEqual([
        "config.goal",
      ]);
    }
    expect(refusedAt("metric", { ...figure, fn: "latest", ...goal })).toEqual([
      "config.goal",
    ]);
    expect(refusedAt("chart", { ...chart, fn: "earliest", ...goal })).toEqual(
      expect.arrayContaining(["config.goal"]),
    );
    for (const [kind, config] of [
      ["metric", figure],
      ["chart", chart],
    ] as const) {
      expect(refusedAt(kind, { ...config, goalName: "Budget" })).toEqual([
        "config.goalName",
      ]);
      expect(refusedAt(kind, { ...config, ...goal, goalName: " " })).toContain(
        "config.goalName",
      );
    }
  });

  it("names the date a figure is of a period by, of a figure alone", () => {
    const config = { datedBy: "day" };
    expect(figureDatedBy({ kind: "metric", config })).toBe("day");
    expect(figureDatedBy({ kind: "chart", config })).toBeUndefined();
    expect(figureDatedBy({ kind: "metric", config: {} })).toBeUndefined();
    // Read by the widget: hidden from its reader, nothing of it is told.
    expect(widgetFields({ fn: "count_all", column: "x", ...config })).toEqual([
      "day",
    ]);
  });

  it("draws bars by default, and never a median", () => {
    const parsed = dashboardWidgetConfigSchema.parse({
      kind: "chart",
      config: { tableId: id, groupBy: "status" },
    });
    expect(parsed.config).toMatchObject({ chartType: "bar", fn: "count_all" });
    expect(chart({ groupBy: "status", fn: "median", column: "n" })).toEqual([
      "config.fn",
    ]);
    expect(chart({ groupBy: "status", fn: "sum", column: "n" })).toEqual([]);
  });

  it("refuses what a chart of shares or bins draws on its own", () => {
    for (const chartType of ["pie", "histogram"]) {
      const own =
        chartType === "pie"
          ? { groupBy: "status", column: "n", fn: "avg" }
          : { column: "n" };
      expect(
        chart({
          chartType,
          ...own,
          order: "value",
          limit: 5,
          sideBySide: true,
        }),
        chartType,
      ).toEqual(["config.order", "config.limit", "config.sideBySide"]);
    }
    expect(chart({ chartType: "line" })).toEqual(["config.groupBy"]);
    expect(chart({ groupBy: "status", bins: 4 })).toEqual(["config.bins"]);
  });

  it("adds up a funnel's steps, in their own order and with no series", () => {
    const funnel = (config: Record<string, unknown>) =>
      chart({ chartType: "funnel", groupBy: "stage", ...config });
    expect(funnel({})).toEqual([]);
    expect(funnel({ fn: "sum", column: "n" })).toEqual([]);
    // Those at a step or past it have no mean the steps' means give.
    expect(funnel({ fn: "avg", column: "n" })).toEqual(["config.fn"]);
    expect(
      funnel({
        order: "value",
        limit: 5,
        sideBySide: true,
        seriesBy: "owner",
        period: "month",
      }),
    ).toEqual([
      "config.order",
      "config.limit",
      "config.sideBySide",
      "config.seriesBy",
      "config.period",
    ]);
    expect(chart({ chartType: "funnel" })).toEqual(["config.groupBy"]);
  });

  it("bins one field in a histogram, with no groups, series, dates or measure", () => {
    expect(chart({ chartType: "histogram", column: "n", bins: 4 })).toEqual([]);
    expect(chart({ chartType: "histogram" })).toEqual(["config.column"]);
    expect(
      chart({
        chartType: "histogram",
        column: "n",
        period: "month",
        groupBy: "status",
        seriesBy: "owner",
        fn: "sum",
      }),
    ).toEqual([
      "config.period",
      "config.groupBy",
      "config.seriesBy",
      "config.fn",
    ]);
  });

  it("groups a pivot table's columns by another field, and measures a field but to count", () => {
    const pivot = (config: Record<string, unknown>) =>
      refusedAt("pivot", { tableId: id, rowsBy: "status", ...config });
    expect(pivot({ columnsBy: "owner", columnsPeriod: "month" })).toEqual([]);
    expect(pivot({ columnsBy: "status" })).toEqual(["config.columnsBy"]);
    expect(pivot({ columnsPeriod: "month" })).toEqual(["config.columnsPeriod"]);
    expect(pivot({ fn: "sum" })).toEqual(["config.column"]);
    expect(pivot({ fn: "sum", column: "amount" })).toEqual([]);
  });

  it("keeps a field's name that is no text, whatever the reader may see", () => {
    expect(
      widgetConfigForReader({ column: 5, groupBy: "salary" }, () => true),
    ).toEqual({ column: 5 });
  });

  it("names no view where the widget reads the whole table", () => {
    expect(widgetConfigOn({ fn: "sum" }, id)).toStrictEqual({
      fn: "sum",
      tableId: id,
    });
  });
});

describe("what each call on dashboards takes", () => {
  const takes = (
    schema: { safeParse: (value: unknown) => { success: boolean } },
    value: Record<string, unknown>,
  ) => schema.safeParse(value).success;

  it("takes a dashboard's id, and nothing else, where it names one", () => {
    for (const schema of [
      deleteDashboardInputSchema,
      getDashboardInputSchema,
      updateDashboardInputSchema,
    ]) {
      expect(takes(schema, { dashboardId: id })).toBe(true);
      expect(takes(schema, { dashboardId: "d1" })).toBe(false);
      expect(takes(schema, { dashboardId: id, extra: 1 })).toBe(false);
    }
    expect(takes(listDashboardsInputSchema, { baseId: id })).toBe(true);
    expect(takes(listDashboardsInputSchema, { baseId: "b1" })).toBe(false);
    for (const schema of [deleteWidgetInputSchema, widgetDataInputSchema]) {
      expect(takes(schema, { dashboardId: id, widgetId: id })).toBe(true);
      expect(takes(schema, { dashboardId: id })).toBe(false);
    }
    const read = { dashboardId: id, widgetId: id };
    expect(takes(widgetDataInputSchema, { ...read, timeZone: "UTC" })).toBe(
      true,
    );
    expect(takes(widgetDataInputSchema, { ...read, timeZone: 2 })).toBe(false);
    expect(
      takes(updateDashboardInputSchema, {
        dashboardId: id,
        name: "Pilotage",
        description: null,
      }),
    ).toBe(true);
  });

  it("takes a widget of 2 to 12 columns and rows, its settings fit for its kind", () => {
    const widget = {
      dashboardId: id,
      title: "Total",
      kind: "metric",
      config: { tableId: id, column: "amount", fn: "sum" },
    };
    expect(takes(upsertWidgetInputSchema, widget)).toBe(true);
    for (const size of [2, 12]) {
      expect(
        takes(upsertWidgetInputSchema, { ...widget, w: size, h: size }),
      ).toBe(true);
    }
    for (const size of [1, 13]) {
      expect(takes(upsertWidgetInputSchema, { ...widget, w: size })).toBe(
        false,
      );
      expect(takes(upsertWidgetInputSchema, { ...widget, h: size })).toBe(
        false,
      );
    }
    const refused = upsertWidgetInputSchema.safeParse({
      ...widget,
      config: { tableId: id },
    });
    expect(refused.error?.issues.map((issue) => issue.path)).toEqual([
      ["config"],
    ]);
  });

  it("lays out every widget a dashboard holds, each on the grid", () => {
    const place = { id, x: 5, y: WIDGET_ROW_MAX, w: 2, h: 12 };
    const layout = (widgets: unknown[]) =>
      takes(layoutWidgetsInputSchema, { dashboardId: id, widgets });
    expect(layout([place])).toBe(true);
    const most = Array.from({ length: MAX_DASHBOARD_WIDGETS }, () => place);
    expect(layout(most)).toBe(true);
    expect(layout([...most, place])).toBe(false);
    expect(layout([])).toBe(false);
    for (const wrong of [
      { x: -1 },
      { x: 12 },
      { y: WIDGET_ROW_MAX + 1 },
      { w: 1 },
      { h: 13 },
      { extra: 1 },
    ]) {
      expect(layout([{ ...place, ...wrong }]), JSON.stringify(wrong)).toBe(
        false,
      );
    }
  });
});
