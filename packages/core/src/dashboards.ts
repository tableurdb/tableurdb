import { ceilingOf } from "./limits";
import { z } from "zod";
import { COMPARED_WITH } from "./compared-periods";
import {
  periodChoiceSchema,
  dashboardFiltersSchema,
} from "./dashboard-filters";
import { extensionIdSchema, extensionOptionsSchema } from "./extensions";
import { filterInputSchema } from "./filter";
import { REMOVED_FIELD } from "./view-config";
import { isDecimalString } from "./decimal";
import { columnNameSchema, labelSchema } from "./names";
import {
  aggregateAddsUp,
  AGGREGATE_FNS,
  MAX_HISTOGRAM_BINS,
} from "./query/read";
import {
  descriptionSchema,
  timeZoneInputSchema,
  wholeOrderSchema,
} from "./schemas";

/** The widgets of one dashboard: all of them move in one call. */
export const MAX_DASHBOARD_WIDGETS = ceilingOf("snapshot.widgets");

export const DASHBOARD_WIDGET_KINDS = [
  "metric",
  "chart",
  "pivot",
  "view_embed",
  "extension",
  "text",
] as const;
/**
 * Columns, bars, a line, an area, each group's share of the total
 * (`pie`, kept for saved charts: drawn as bars of shares, which compare
 * better than slices), the rows counted in equal bins of a number field
 * (`histogram`), or the steps of a list with the rows that reached each
 * (`funnel`).
 */
const CHART_TYPES = [
  "bar",
  "bar_horizontal",
  "line",
  "area",
  "pie",
  "histogram",
  "funnel",
] as const;
export type ChartType = (typeof CHART_TYPES)[number];
/** The bins of a histogram that does not say how many it has. */
export const DEFAULT_HISTOGRAM_BINS = 12;
/** The categories a chart draws, at most: the rest are counted. */
export const MAX_CHART_CATEGORIES = ceilingOf("chart.categories");
/**
 * A chart's categories in their field's own order (a list's options,
 * else the alphabet, a date's days), or by their value, greatest first.
 */
const CHART_ORDERS = ["field", "value"] as const;
export type ChartOrder = (typeof CHART_ORDERS)[number];
/**
 * What a category of dates covers: each day, or the days of a week (from
 * the instance's first), a month, a quarter, or a year together.
 */
const CHART_PERIODS = ["day", "week", "month", "quarter", "year"] as const;
export type ChartPeriod = (typeof CHART_PERIODS)[number];
export const chartPeriodSchema = z.enum(CHART_PERIODS);
/** The columns a pivot table shows, at most: the rest are counted. */
export const MAX_PIVOT_COLUMNS = ceilingOf("pivot.columns");

/**
 * What a figure measures: an aggregate of its field over the rows, or the
 * value the field holds in the last of them (`last`).
 */
const METRIC_FNS = [...AGGREGATE_FNS, "last"] as const;
export type MetricFn = (typeof METRIC_FNS)[number];

/** Whether it is better or worse for a figure to go up. */
export const FIGURE_RISES = ["better", "worse"] as const;

const gridInt = (max: number) => z.int().min(0).max(max);

/**
 * The size a widget takes when none is given, by its kind: a figure is
 * small, a chart and a view are wide.
 */
export const WIDGET_SIZES: Record<
  (typeof DASHBOARD_WIDGET_KINDS)[number],
  { w: number; h: number }
> = {
  metric: { w: 3, h: 2 },
  chart: { w: 6, h: 4 },
  pivot: { w: 8, h: 5 },
  view_embed: { w: 6, h: 4 },
  extension: { w: 6, h: 4 },
  text: { w: 12, h: 1 },
};

/** The size a widget is made with: a figure set beside another says more. */
export function widgetSize(widget: {
  kind: (typeof DASHBOARD_WIDGET_KINDS)[number];
  config: Record<string, unknown>;
}): { w: number; h: number } {
  const { w, h } = WIDGET_SIZES[widget.kind];
  const compared = widget.kind === "metric" && Boolean(widget.config.period);
  return { w, h: compared ? h + 1 : h };
}

/** How wide and how tall a widget may be: columns of the twelve, and rows. */
export const WIDGET_SIDE = { min: 2, max: 12 } as const;
const widgetSide = z.int().min(WIDGET_SIDE.min).max(WIDGET_SIDE.max);
/** A title over the widgets under it takes one row; what draws rows, two. */
const widgetHeight = z.int().min(1).max(WIDGET_SIDE.max);

/**
 * The lowest row of the grid a widget may stand on: under as many as a
 * dashboard holds, each as tall as one may be and across the whole page.
 */
export const WIDGET_ROW_MAX = MAX_DASHBOARD_WIDGETS * WIDGET_SIDE.max;

/** The fewest rows of the grid a widget of this kind stands on. */
export function widgetRowsMin(kind: string): number {
  return kind === "text" ? 1 : WIDGET_SIDE.min;
}

/** A widget's place on the twelve columns, and its size. */
export type WidgetSpot = { x: number; y: number; w: number; h: number };

/** Whether one widget stands over a part of another. */
export function widgetsOverlap(a: WidgetSpot, b: WidgetSpot): boolean {
  return (
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  );
}

/**
 * First free place on the 12-column grid for a widget of size `w`×`h`, by row
 * then by column. Room begins at the top or right under a widget, and there is
 * some under the lowest one: no other row is tried.
 */
export function firstFreeSpot(
  occupied: readonly WidgetSpot[],
  size: { w: number; h: number },
): { x: number; y: number } {
  const columns = 12;
  const w = Math.min(Math.max(size.w, 1), columns);
  const h = Math.max(size.h, 1);
  const under = new Set([0, ...occupied.map((other) => other.y + other.h)]);
  const rows = [...under].sort((a, b) => a - b);
  for (const y of rows.slice(0, -1)) {
    const beside = occupied.filter(
      (other) => y < other.y + other.h && other.y < y + h,
    );
    for (let x = 0; x + w <= columns; x += 1) {
      if (!beside.some((other) => widgetsOverlap({ x, y, w, h }, other))) {
        return { x, y };
      }
    }
  }
  return { x: 0, y: rows.at(-1) ?? 0 };
}

/**
 * The widgets that no longer stand where they did once those of `placed` took
 * their places: each that one of them, or another widget, now covers goes to
 * the first free place. Those placed stay where they were put.
 */
export function movedAside<Widget extends WidgetSpot & { id: string }>(
  widgets: readonly Widget[],
  placed: ReadonlySet<string>,
): Widget[] {
  const standing: WidgetSpot[] = widgets.filter(({ id }) => placed.has(id));
  const covered: Widget[] = [];
  for (const widget of widgets) {
    if (placed.has(widget.id)) continue;
    if (standing.some((other) => widgetsOverlap(widget, other))) {
      covered.push(widget);
    } else standing.push(widget);
  }
  return covered.map((widget) => {
    const moved = { ...widget, ...firstFreeSpot(standing, widget) };
    standing.push(moved);
    return moved;
  });
}

/** Where a widget sits on the dashboard's twelve columns, and its size. */
export const widgetPlace = {
  x: gridInt(11),
  y: gridInt(WIDGET_ROW_MAX),
  w: widgetSide,
  h: widgetHeight,
};

/**
 * Whether a chart draws a second figure of its groups. Shares are of one
 * whole, steps and bins count one thing, and horizontal bars leave no room
 * for a second scale beside their names.
 */
export function chartTakesSecond(chartType: ChartType): boolean {
  return chartType === "bar" || chartType === "line" || chartType === "area";
}

/**
 * What a figure is to reach, in its own unit (a duration's is the second),
 * and what that is called: a goal, unless said (ADR 0299).
 */
const goalSettings = {
  goal: z.string().refine(isDecimalString).optional(),
  goalName: labelSchema.optional(),
};

/** Whether a measure gives a number, which a goal may stand beside. */
export function measuresNumber(fn: string): boolean {
  return fn !== "earliest" && fn !== "latest";
}

/** Whether a chart has a scale to draw a goal across. */
export function chartTakesGoal(chartType: ChartType): boolean {
  return chartTakesSecond(chartType) || chartType === "bar_horizontal";
}

const metricConfigSchema = z
  .object({
    tableId: z.uuid(),
    viewId: z.uuid().optional(),
    column: columnNameSchema,
    fn: z.enum(METRIC_FNS),
    /**
     * The field that puts the rows in order for the last value: the last
     * row holds its greatest value and, among several that do, is the
     * one made last.
     */
    orderBy: columnNameSchema.optional(),
    /**
     * The date that says which rows are of the figure's period, and that
     * period: this month as far as today, beside the one before (ADR 0296).
     */
    datedBy: columnNameSchema.optional(),
    period: chartPeriodSchema.optional(),
    /** What it is compared with: the period before, unless said. */
    against: z.enum(COMPARED_WITH).optional(),
    /** Whether a figure that goes up is good news; not said, neither. */
    rise: z.enum(FIGURE_RISES).optional(),
    ...goalSettings,
  })
  .strict()
  .superRefine((config, context) => {
    const refuse = (path: string, message: string) =>
      context.addIssue({ code: "custom", message, path: [path] });
    if ((config.datedBy === undefined) !== (config.period === undefined)) {
      refuse("period", "A period is told by a date, and a date by its period");
    }
    if (config.datedBy === undefined) {
      if (config.against !== undefined)
        refuse("against", "A figure of every date is compared with none");
      if (config.rise !== undefined)
        refuse("rise", "A figure of every date neither goes up nor down");
    } else if (config.fn === "last") {
      refuse("datedBy", "The last value is of one row, not of a period");
    }
    if (config.period === "year" && config.against === "year_before") {
      refuse("against", "The year before is the one before");
    }
    if (config.goalName !== undefined && config.goal === undefined)
      refuse("goalName", "There is no goal to name");
    if (config.goal !== undefined && !measuresNumber(config.fn))
      refuse("goal", "A date has no goal in numbers");
  })
  // The last value is the last by a field; an aggregate has no order.
  .superRefine((config, context) => {
    if (config.fn === "last" && config.orderBy === undefined) {
      context.addIssue({
        code: "custom",
        message: "The last value needs the field that orders the rows",
        path: ["orderBy"],
      });
    }
    if (config.fn !== "last" && config.orderBy !== undefined) {
      context.addIssue({
        code: "custom",
        message: "Only the last value is ordered",
        path: ["orderBy"],
      });
    }
  });

const chartConfigSchema = z
  .object({
    tableId: z.uuid(),
    viewId: z.uuid().optional(),
    /** The field whose values name the groups; a histogram has none. */
    groupBy: columnNameSchema.optional(),
    /** A second field: one series per value, stacked or side by side. */
    seriesBy: columnNameSchema.optional(),
    chartType: z.enum(CHART_TYPES).default("bar"),
    /**
     * The field a measure reads; without one, rows are counted. A
     * histogram needs it: the number field it bins.
     */
    column: columnNameSchema.optional(),
    /** How many equal bins a histogram has. */
    bins: z.int().min(2).max(MAX_HISTOGRAM_BINS).optional(),
    /** What a category covers when the groups are dates: a day unless said. */
    period: chartPeriodSchema.optional(),
    /** The order of the categories: the field's own unless said. */
    order: z.enum(CHART_ORDERS).optional(),
    /** How many categories are drawn, the first of that order. */
    limit: z.int().min(1).max(MAX_CHART_CATEGORIES).optional(),
    /** Series drawn side by side, where they would stand one on another. */
    sideBySide: z.boolean().optional(),
    // The median needs each group's rows again: not per group.
    fn: z
      .enum(AGGREGATE_FNS)
      .refine((fn) => fn !== "median")
      .default("count_all"),
    /** A second figure of the same groups: revenue, and its margin. */
    secondFn: z
      .enum(AGGREGATE_FNS)
      .refine((fn) => fn !== "median")
      .optional(),
    /** The field the second figure reads; counting rows reads none. */
    secondColumn: columnNameSchema.optional(),
    // Of the first figure, where there are two.
    ...goalSettings,
  })
  .strict()
  // A histogram bins one number field and counts rows: it has no groups,
  // no series and no other measure. Every other chart groups by a field.
  .superRefine((config, context) => {
    const refuse = (path: string, message: string) =>
      context.addIssue({ code: "custom", message, path: [path] });
    // Shares are drawn largest first, each of the whole: those left out are
    // one more share, which only a figure that adds up has. Bins and steps
    // are in their order.
    if (
      config.chartType === "pie" ||
      config.chartType === "histogram" ||
      config.chartType === "funnel"
    ) {
      if (config.order !== undefined)
        refuse("order", "This chart has its own order");
      if (
        config.limit !== undefined &&
        (config.chartType !== "pie" || !aggregateAddsUp(config.fn))
      )
        refuse("limit", "This chart draws every category");
      if (config.sideBySide !== undefined)
        refuse("sideBySide", "This chart has no series to set apart");
    }
    if (config.goalName !== undefined && config.goal === undefined)
      refuse("goalName", "There is no goal to name");
    if (
      config.goal !== undefined &&
      !(chartTakesGoal(config.chartType) && measuresNumber(config.fn))
    )
      refuse("goal", "This chart has no scale to draw a goal across");
    if (config.secondFn === undefined) {
      if (config.secondColumn !== undefined)
        refuse("secondColumn", "There is no second figure to read it");
    } else {
      if (!chartTakesSecond(config.chartType))
        refuse("secondFn", "This chart draws one figure");
      if (config.seriesBy !== undefined)
        refuse("secondFn", "A chart of series draws one figure");
      if ((config.secondFn === "count_all") !== !config.secondColumn)
        refuse("secondColumn", "A figure reads a field, but a count of rows");
    }
    // A step holds its own rows and those of the steps after it: a figure
    // of them all is the sum of theirs, or it is none.
    if (config.chartType === "funnel") {
      if (config.seriesBy) refuse("seriesBy", "A funnel has no series");
      if (config.period !== undefined)
        refuse("period", "A funnel has no dates to group");
      if (!aggregateAddsUp(config.fn))
        refuse("fn", "A funnel counts or adds up");
    }
    if (config.chartType !== "histogram") {
      if (!config.groupBy) refuse("groupBy", "A chart groups by a field");
      if (config.bins !== undefined)
        refuse("bins", "Only a histogram has bins");
      return;
    }
    if (!config.column) refuse("column", "A histogram bins a field");
    if (config.period !== undefined)
      refuse("period", "A histogram has no dates to group");
    if (config.groupBy) refuse("groupBy", "A histogram has no groups");
    if (config.seriesBy) refuse("seriesBy", "A histogram has no series");
    if (config.fn !== "count_all") refuse("fn", "A histogram counts rows");
  });

/**
 * A pivot table: the rows of a table grouped by a field down its side
 * and, when it has one, by another across its top; in each cell an
 * aggregate of the rows of both groups, and the totals of each line, of
 * each column, and of every row, each computed by the source over the
 * rows themselves (ADR 0152).
 */
const pivotConfigSchema = z
  .object({
    tableId: z.uuid(),
    viewId: z.uuid().optional(),
    /** The field whose values name the table's lines. */
    rowsBy: columnNameSchema,
    /** What a line covers when its values are dates: a day unless said. */
    rowsPeriod: chartPeriodSchema.optional(),
    /** A second field, whose values name the columns. */
    columnsBy: columnNameSchema.optional(),
    /** What a column covers when its values are dates. */
    columnsPeriod: chartPeriodSchema.optional(),
    /** The field a measure reads; without one, rows are counted. */
    column: columnNameSchema.optional(),
    // The median needs each group's rows again: not per group.
    fn: z
      .enum(AGGREGATE_FNS)
      .refine((fn) => fn !== "median")
      .default("count_all"),
  })
  .strict()
  .superRefine((config, context) => {
    const refuse = (path: string, message: string) =>
      context.addIssue({ code: "custom", message, path: [path] });
    if (config.columnsBy === config.rowsBy) {
      refuse("columnsBy", "The columns are grouped by another field");
    }
    if (config.columnsBy === undefined && config.columnsPeriod !== undefined) {
      refuse("columnsPeriod", "There are no columns to group");
    }
    // Counting rows reads no field; any other measure reads one.
    if (config.fn !== "count_all" && config.column === undefined) {
      refuse("column", "This measure reads a field");
    }
  });

const viewEmbedConfigSchema = z
  .object({
    tableId: z.uuid(),
    viewId: z.uuid(),
  })
  .strict();

/**
 * An extension's page (ADR 0240), by the name of its folder, with the view
 * whose rows it is given when it reads rows, and the options typed for it.
 * The view chooses the fields and their order: no setting names a field.
 */
const extensionConfigSchema = z
  .object({
    extensionId: extensionIdSchema,
    tableId: z.uuid(),
    viewId: z.uuid(),
    options: extensionOptionsSchema.default({}),
  })
  .strict();

/** The characters a widget's text holds. */
export const WIDGET_TEXT_CHARS = ceilingOf("widget.text_chars");

/**
 * A text among the figures (ADR 0297), under its widget's title, written as a
 * formatted text is (Markdown). It reads no table. Without one, the title
 * stands alone, over the widgets under it.
 */
const textConfigSchema = z
  .object({ text: z.string().trim().min(1).max(WIDGET_TEXT_CHARS).optional() })
  .strict();

export const dashboardWidgetConfigSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("metric"), config: metricConfigSchema }).strict(),
  z.object({ kind: z.literal("chart"), config: chartConfigSchema }).strict(),
  z.object({ kind: z.literal("pivot"), config: pivotConfigSchema }).strict(),
  z
    .object({ kind: z.literal("view_embed"), config: viewEmbedConfigSchema })
    .strict(),
  z
    .object({ kind: z.literal("extension"), config: extensionConfigSchema })
    .strict(),
  z.object({ kind: z.literal("text"), config: textConfigSchema }).strict(),
]);

/**
 * A widget's settings without the table and the view it reads. Those two
 * are ids of the widget's own base: a copy of its dashboard in another
 * base keeps the rest, and reads that base's.
 */
export function widgetSettings(
  config: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const { tableId: _tableId, viewId: _viewId, ...settings } = config;
  return settings;
}

/** Those settings, reading a table and a view, where the widget reads them. */
export function widgetConfigOn(
  settings: Readonly<Record<string, unknown>>,
  tableId?: string,
  viewId?: string,
): Record<string, unknown> {
  return {
    ...settings,
    ...(tableId === undefined ? {} : { tableId }),
    ...(viewId === undefined ? {} : { viewId }),
  };
}

/** A widget as it is made: what it is called, what it draws, and where. */
const widgetMade = {
  title: labelSchema,
  kind: z.enum(DASHBOARD_WIDGET_KINDS),
  /**
   * Its place and its size on the grid. A new widget given none stands
   * under the others, at the size of its kind; one that is changed
   * keeps what it had.
   */
  x: gridInt(11).optional(),
  y: gridInt(WIDGET_ROW_MAX).optional(),
  w: widgetSide.optional(),
  h: widgetHeight.optional(),
  config: z.record(z.string(), z.unknown()),
};

/** Refuses a widget whose settings its kind does not take, or too low. */
function checkWidgetMade(
  input: {
    kind: (typeof DASHBOARD_WIDGET_KINDS)[number];
    h?: number | undefined;
    config: Record<string, unknown>;
  },
  context: z.RefinementCtx,
): void {
  const parsed = dashboardWidgetConfigSchema.safeParse({
    kind: input.kind,
    config: input.config,
  });
  if (!parsed.success) {
    context.addIssue({
      code: "custom",
      message: "Invalid widget",
      path: ["config"],
    });
  }
  if (input.h !== undefined && input.h < widgetRowsMin(input.kind)) {
    context.addIssue({
      code: "custom",
      message: "This widget is taller",
      path: ["h"],
    });
  }
}

const widgetMadeSchema = z
  .object(widgetMade)
  .strict()
  .superRefine(checkWidgetMade);

export const createDashboardInputSchema = z
  .object({
    baseId: z.uuid(),
    name: labelSchema,
    description: descriptionSchema.optional(),
    /** What it holds from the start, made with it or not at all (ADR 0306). */
    widgets: z.array(widgetMadeSchema).max(MAX_DASHBOARD_WIDGETS).optional(),
  })
  .strict();

export const updateDashboardInputSchema = z
  .object({
    dashboardId: z.uuid(),
    name: labelSchema.optional(),
    description: descriptionSchema.nullable().optional(),
    filters: dashboardFiltersSchema.optional(),
    /**
     * The filters their editor was opened on, as `dashboards.get` gave them:
     * refused when someone else saved others meanwhile (ADR 0311).
     */
    opened: dashboardFiltersSchema.optional(),
  })
  .strict();

export const deleteDashboardInputSchema = z
  .object({ dashboardId: z.uuid() })
  .strict();

/** A copy in the same base, named after it when nobody says otherwise. */
export const duplicateDashboardInputSchema = z
  .object({ dashboardId: z.uuid(), name: labelSchema.optional() })
  .strict();

export const listDashboardsInputSchema = z
  .object({ baseId: z.uuid() })
  .strict();

export const reorderDashboardsInputSchema = z
  .object({
    baseId: z.uuid(),
    order: wholeOrderSchema,
  })
  .strict();

export const getDashboardInputSchema = z
  .object({ dashboardId: z.uuid() })
  .strict();

export const upsertWidgetInputSchema = z
  .object({
    dashboardId: z.uuid(),
    widgetId: z.uuid().optional(),
    /**
     * The id a new one takes, as its page named it: sent again, its answer
     * lost, it is the one already there (ADR 0311).
     */
    id: z.uuid().optional(),
    ...widgetMade,
    /**
     * The widget its editor was opened on, as `dashboards.get` gave it. What
     * is as it was there is not written; what it draws, once changed, is
     * refused when someone else changed it meanwhile (ADR 0311).
     */
    opened: z
      .object({
        title: z.string(),
        kind: z.string(),
        config: z.record(z.string(), z.unknown()),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine(checkWidgetMade);

/** The date a widget's figure is of a period by, when it is compared. */
export function figureDatedBy(widget: {
  kind: string;
  config: Readonly<Record<string, unknown>>;
}): string | undefined {
  const { datedBy } = widget.config;
  return widget.kind === "metric" && typeof datedBy === "string"
    ? datedBy
    : undefined;
}

/** The settings of a widget that name a field of its table. */
const WIDGET_FIELD_KEYS = [
  "column",
  "secondColumn",
  "groupBy",
  "seriesBy",
  "orderBy",
  "datedBy",
  "rowsBy",
  "columnsBy",
] as const;

/**
 * The fields of its table a widget reads, each once. A count of the rows
 * reads none, whatever field its settings still name; a histogram counts
 * them too, in bins of the field it names.
 */
export function widgetFields(
  config: Readonly<Record<string, unknown>>,
): string[] {
  const counts = config.fn === "count_all" && config.chartType !== "histogram";
  const named = WIDGET_FIELD_KEYS.flatMap((key) => {
    const name = counts && key === "column" ? undefined : config[key];
    return typeof name === "string" ? [name] : [];
  });
  return [...new Set(named)];
}

/** A widget's settings for a reader, without the fields hidden from them. */
export function widgetConfigForReader(
  config: Record<string, unknown>,
  hidden: (name: string) => boolean,
): Record<string, unknown> {
  const next = { ...config };
  // What a figure is to reach says something of it: it goes with it.
  if (widgetFields(config).some(hidden)) {
    Reflect.deleteProperty(next, "goal");
    Reflect.deleteProperty(next, "goalName");
  }
  for (const key of WIDGET_FIELD_KEYS) {
    const name = next[key];
    if (typeof name === "string" && hidden(name)) {
      Reflect.deleteProperty(next, key);
    }
  }
  return next;
}

/**
 * A widget's settings once `name`, a field of its table, is deleted for
 * good: marked where they name it, so that the widget says its field is gone
 * and a field made later under that name is not taken for it. Null when they
 * do not name it.
 */
export function forgetFieldInWidget(
  config: Record<string, unknown>,
  tableId: string,
  name: string,
): Record<string, unknown> | null {
  if (config.tableId !== tableId) return null;
  const naming = WIDGET_FIELD_KEYS.filter((key) => config[key] === name);
  if (naming.length === 0) return null;
  return {
    ...config,
    ...Object.fromEntries(naming.map((key) => [key, REMOVED_FIELD])),
  };
}

export const deleteWidgetInputSchema = z
  .object({
    dashboardId: z.uuid(),
    widgetId: z.uuid(),
  })
  .strict();

export const layoutWidgetsInputSchema = z
  .object({
    dashboardId: z.uuid(),
    widgets: z
      .array(z.object({ id: z.uuid(), ...widgetPlace }).strict())
      .min(1)
      .max(MAX_DASHBOARD_WIDGETS),
  })
  .strict();

export const widgetDataInputSchema = z
  .object({
    dashboardId: z.uuid(),
    widgetId: z.uuid(),
    /** The reader's: where a day of a time starts and ends. */
    timeZone: timeZoneInputSchema.optional(),
    /** What the reader chose for the whole dashboard, on the widget's table. */
    filter: filterInputSchema.optional(),
    /** What they chose there of the date a compared figure is of a period by. */
    chosen: periodChoiceSchema.optional(),
    /** What they ask the dates of the dashboard's groups to be brought to. */
    dates: chartPeriodSchema.optional(),
  })
  .strict();

export type CreateDashboardInput = z.infer<typeof createDashboardInputSchema>;
export type WidgetMade = z.infer<typeof widgetMadeSchema>;
export type ReorderDashboardsInput = z.infer<
  typeof reorderDashboardsInputSchema
>;
export type UpsertWidgetInput = z.infer<typeof upsertWidgetInputSchema>;
