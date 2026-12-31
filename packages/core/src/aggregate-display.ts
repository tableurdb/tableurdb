/**
 * A figure worked out of a field, as a person reads it: under a grid's
 * column, on a dashboard, and in the messages an automation sends.
 */
import {
  formatDate,
  formatDuration,
  formatNumber,
  type NumberFormat,
  type ShownColumn,
} from "./cell-display";
import { cellText } from "./csv";
import { compareDecimals, isDecimalString } from "./decimal";
import type { Locale } from "./locales";

/** Aggregates whose result is a value of the field: written as the field is. */
const VALUE_AGGREGATES = new Set([
  "sum",
  "avg",
  "median",
  "min",
  "max",
  "std_dev",
]);

/** What writing an aggregate asks of the field it was taken over. */
export type MeasuredColumn = Pick<ShownColumn, "kind" | "config"> &
  Partial<
    Pick<ShownColumn, "fieldType" | "duration" | "numberFormat" | "states">
  >;

/**
 * The format a field's numbers are written in, if it has one: its own, or
 * the one a lookup or a rollup brings from its target.
 */
export function numberFormatOf(
  column:
    | (Pick<ShownColumn, "config"> & Partial<Pick<ShownColumn, "numberFormat">>)
    | undefined,
): NumberFormat | undefined {
  return column?.config.number ?? column?.numberFormat ?? undefined;
}

/**
 * How a field writes its durations, when they are what it holds: its own
 * values, or those a lookup or a rollup brings.
 */
export function durationFormatOf(
  column: MeasuredColumn | undefined,
): string | undefined {
  if (column?.duration) return column.duration;
  return column?.fieldType === "duration"
    ? (column.config.durationFormat ?? "h:mm")
    : undefined;
}

/**
 * Whether an aggregate of a field is written in the field's format: a sum
 * of euros is euros, a count of them is a number.
 */
export function aggregateKeepsFormat(fn: string): boolean {
  return VALUE_AGGREGATES.has(fn);
}

/** Whether a figure is a percentage: its own, or its field's. */
export function sharesOf(
  fn: string,
  column: MeasuredColumn | undefined,
): boolean {
  return (
    fn.startsWith("percent") ||
    ((fn === "last" || aggregateKeepsFormat(fn)) &&
      numberFormatOf(column)?.style === "percent")
  );
}

/**
 * An aggregate as people read it, in a grid's footer and on a dashboard:
 * a value of the field in the field's format, a share as a percentage, a
 * count as a whole number, a date as a date. `maxDecimals` holds a value
 * whose field sets no precision to so many decimals.
 */
export function formatAggregate(
  value: unknown,
  fn: string,
  column: MeasuredColumn | undefined,
  locale: Locale,
  maxDecimals?: number,
): string {
  if (value === null || value === undefined) return "—";
  // Sums, means, and extremes of exact numbers come as decimal text.
  if (typeof value === "number" || isDecimalString(value)) {
    if (fn.startsWith("percent"))
      return `${formatNumber(value, locale, { precision: 1 })} %`;
    if (aggregateKeepsFormat(fn)) {
      const duration = durationFormatOf(column);
      if (duration) return formatDuration(Number(value), locale, duration);
      const format = numberFormatOf(column);
      return formatNumber(
        value,
        locale,
        maxDecimals === undefined ? format : { ...format, maxDecimals },
      );
    }
    return formatNumber(value, locale, {
      precision: fn === "date_range_days" ? 1 : 0,
    });
  }
  if (typeof value === "string" && (fn === "earliest" || fn === "latest")) {
    return formatDate(value, locale, undefined, column?.kind === "datetime");
  }
  return cellText(value);
}

/**
 * A figure said beside the value it is held to. Where it is another, and both
 * would read the same, it is written with all its decimals: 9.999, which is
 * under ten, is not said to be ten.
 */
export function formatAggregateBeside(
  figure: string,
  value: string,
  fn: string,
  column: MeasuredColumn | undefined,
  locale: Locale,
  maxDecimals?: number,
): string {
  const said = formatAggregate(figure, fn, column, locale, maxDecimals);
  if (
    !isDecimalString(figure) ||
    !isDecimalString(value) ||
    compareDecimals(figure, value) === 0 ||
    said !== formatAggregate(value, fn, column, locale, maxDecimals)
  ) {
    return said;
  }
  if (fn.startsWith("percent")) return `${formatNumber(figure, locale)} %`;
  if (durationFormatOf(column)) {
    return formatDuration(Number(figure), locale, "h:mm:ss");
  }
  const { precision: _precision, ...format } = numberFormatOf(column) ?? {};
  return formatNumber(figure, locale, { ...format, maxDecimals: 20 });
}
