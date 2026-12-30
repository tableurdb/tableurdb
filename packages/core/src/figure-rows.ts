/**
 * The rows a dashboard's figure is worked out from (ADR 0295): a figure, a
 * bar of a chart or a cell of a pivot table, told by its place in its widget,
 * as the read of a table keeps them (`rowsBehindSchema`). The page that draws
 * the figure offers the place, and the table's page asks for its rows.
 */
import { z } from "zod";
import { type DaysCovered, periodsCompared } from "./compared-periods";
import type { PeriodChoice } from "./dashboard-filters";
import { dashboardWidgetConfigSchema } from "./dashboards";
import { andFilters, type FilterGroup, type FilterKind } from "./filter";
import { ceilingOf } from "./limits";
import type { AggregateFn } from "./query/read";
import { type GroupKept, MAX_KEY_CHARS, type RowsBehind } from "./rows-behind";
import type { WeekStart } from "./week";

const keySchema = z.string().max(MAX_KEY_CHARS).nullable();

/** Where a figure stands in its widget; the whole of it when nothing is said. */
export const figurePlaceSchema = z.strictObject({
  /**
   * A chart's category or a pivot table's line: `null` for the rows that
   * hold nothing, absent for all of them together.
   */
  key: keySchema.optional(),
  /** A chart's series or a pivot table's column, the same way. */
  series: keySchema.optional(),
  /** The second of the two figures a chart draws. */
  second: z.literal(true).optional(),
  /** The figure one is compared with, of the period before (ADR 0296). */
  before: z.literal(true).optional(),
  /** A histogram's bin, from 0, among those its bounds are shared in. */
  bin: z
    .strictObject({
      at: z.int().min(0),
      of: z.int().min(1).max(ceilingOf("chart.histogram_bins")),
      lo: z.number(),
      hi: z.number(),
    })
    .refine(({ at, of, lo, hi }) => at < of && lo <= hi)
    .optional(),
});
export type FigurePlace = z.infer<typeof figurePlaceSchema>;

/** What a figure's place needs to know of a field of its table. */
export type FigureField = {
  name: string;
  kind: FilterKind;
  /** The zone it reads its days in, when it keeps one. */
  zone?: string | undefined;
};

/**
 * What a measure counts, as a condition: "how many are empty" is asked to see
 * the empty ones. A sum or a mean is worked out from every row of its group,
 * those it finds nothing in among them: none is left out unsaid.
 */
function counted(
  fn: AggregateFn,
  field: FigureField | undefined,
): FilterGroup | undefined {
  if (!field) return undefined;
  const { name: column, kind } = field;
  const only = (condition: FilterGroup["conditions"][number]): FilterGroup => ({
    conjunction: "and",
    conditions: [condition],
  });
  switch (fn) {
    case "checked":
    case "percent_checked":
      return only({ column, op: "is", value: true });
    case "unchecked":
    case "percent_unchecked":
      return only({ column, op: "is", value: false });
    case "count_empty":
    case "percent_empty":
      return kind === "boolean" ? undefined : only({ column, op: "is_empty" });
    case "count_filled":
    case "percent_filled":
    case "count_unique":
    case "percent_unique":
      return kind === "boolean"
        ? undefined
        : only({ column, op: "is_not_empty" });
    default:
      return undefined;
  }
}

/**
 * The rows behind a figure, in its table: under the view it reads, and kept
 * to its place. Undefined where the widget has no such place any more, or
 * draws no figure.
 */
export function figureRows(
  widget: { kind: string; config: unknown },
  place: FigurePlace,
  input: {
    fields: readonly FigureField[];
    /** The steps of a list, or the states of a circuit, in their order. */
    stepsOf: (column: string) => readonly string[] | null;
    /** What its dashboard's filters keep of the table (`dashboardFilterOn`). */
    filter: FilterGroup | undefined;
    /** What they say of the date a compared figure is of a period by. */
    chosen?: PeriodChoice | undefined;
    /** Now, where its reader is. */
    at: { now: Date; timeZone: string; weekStart: WeekStart | undefined };
  },
): {
  tableId: string;
  viewId: string | undefined;
  behind: RowsBehind;
  /** The days of a figure compared with others. */
  days?: DaysCovered;
} | null {
  const read = dashboardWidgetConfigSchema.safeParse({
    kind: widget.kind,
    config: widget.config,
  });
  // A text is worked out from no row.
  if (!read.success || read.data.kind === "text") return null;
  const { kind, config } = read.data;
  const fieldOf = (name: string | undefined) =>
    input.fields.find((field) => field.name === name);
  const rows = (
    kept: Pick<RowsBehind, "groups" | "bin">,
    ...filters: Array<FilterGroup | undefined>
  ) => {
    const filter = andFilters(input.filter, ...filters);
    return {
      tableId: config.tableId,
      viewId: config.viewId,
      behind: {
        ...(config.viewId === undefined ? {} : { viewId: config.viewId }),
        ...(filter ? { filter } : {}),
        ...kept,
      },
    };
  };
  const group = (
    column: string,
    period: "day" | GroupKept["span"],
    key: string | null | undefined,
  ): GroupKept[] =>
    key === undefined
      ? []
      : [
          {
            column,
            ...(period && period !== "day" ? { span: period } : {}),
            keys: [key],
          },
        ];

  if (kind === "metric") {
    if (config.fn === "last") {
      // The last value is looked for among the rows that hold both.
      const held = [config.column, config.orderBy].flatMap((name) =>
        name === undefined ? [] : [fieldOf(name)],
      );
      return rows({}, ...held.map((field) => counted("count_filled", field)));
    }
    const measured = counted(config.fn, fieldOf(config.column));
    const { datedBy, period, against } = config;
    if (datedBy === undefined || period === undefined) {
      // It is no longer compared with any.
      return place.before ? null : rows({}, measured);
    }
    const periods = periodsCompared(
      { period, against },
      fieldOf(datedBy),
      input.chosen,
      input.at,
    );
    const of = place.before ? periods?.before : periods?.now;
    return of ? { ...rows({}, of.filter, measured), days: of.days } : null;
  }
  if (kind === "pivot") {
    const { rowsBy, rowsPeriod, columnsBy, columnsPeriod } = config;
    return rows(
      {
        groups: [
          ...group(rowsBy, rowsPeriod, place.key),
          ...(columnsBy === undefined
            ? []
            : group(columnsBy, columnsPeriod, place.series)),
        ],
      },
      counted(config.fn, fieldOf(config.column)),
    );
  }
  if (kind !== "chart") return null;
  if (config.chartType === "histogram") {
    const { bin } = place;
    if (!bin || config.column === undefined) return null;
    const { of: bins, ...within } = bin;
    return rows({ bin: { column: config.column, ...within, bins } });
  }
  const { groupBy, seriesBy } = config;
  if (groupBy === undefined) return null;
  const measured = counted(config.fn, fieldOf(config.column));
  if (config.chartType === "funnel") {
    // A step counts the rows that stand there and those already past it.
    const steps = input.stepsOf(groupBy) ?? [];
    const from = steps.indexOf(place.key ?? "");
    if (from === -1) return null;
    return rows(
      { groups: [{ column: groupBy, keys: steps.slice(from) }] },
      measured,
    );
  }
  return rows(
    {
      groups: [
        ...group(groupBy, config.period, place.key),
        // A field that parts the bars it names is asked once.
        ...(seriesBy === undefined || seriesBy === groupBy
          ? []
          : group(seriesBy, undefined, place.series)),
      ],
    },
    place.second && config.secondFn
      ? counted(config.secondFn, fieldOf(config.secondColumn))
      : measured,
  );
}

/**
 * Whether the rows of one of a field's groups can be found again by its key:
 * the engine of a client's table keeps no list as one value to compare.
 */
export function groupOpens(
  field: { kind: FilterKind } | undefined,
  external: boolean,
): boolean {
  if (!field) return false;
  return !external || (field.kind !== "array" && field.kind !== "links");
}

/** Whether a key can be asked for: the rows of a longer one are not. */
export function keyOpens(key: string | null | undefined): boolean {
  return key === null || key === undefined || key.length <= MAX_KEY_CHARS;
}
