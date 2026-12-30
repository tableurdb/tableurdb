import {
  attachmentList,
  cellText,
  formatDate,
  formatDuration,
  formatNumber,
  intlTag,
  isDecimalString,
  type Locale,
  type NumberFormat,
} from "@tableurdb/core";
import type { CatalogColumn } from "./types";

// A cell's own text is written as everywhere else: the messages an
// automation sends say it alike.
export {
  attachmentList,
  type AttachmentValue,
  cellDisplay,
  formatDate,
  formatDuration,
  formatNumber,
  isLinkArray,
  type LinkValue,
  type NumberFormat,
  peopleNames,
} from "@tableurdb/core";

/**
 * The tag dates and numbers are written in, for the language the app is
 * read in: the day first and a clock of 24 hours, in English as in every
 * other language it speaks. Said in one place, so that an instant reads
 * the same on every screen: left to the browser, one screen wrote
 * `11/19/2026, 8:56 PM` and the next `19/11/2026, 20:56`, and the third
 * of April could be read as the fourth of March. A language the app does
 * not speak stays on the English tag.
 */
export function intlLocale(language: string): string {
  return intlTag(language);
}

/** Which of two names comes first in a list, as the reader's language does. */
export function byName(left: string, right: string, language: string): number {
  return left.localeCompare(right, intlLocale(language));
}

type Instant = string | number | Date;

/** An instant where the reader is: its day and its time, to the second. */
export function formatInstant(value: Instant, language: string): string {
  return new Date(value).toLocaleString(intlLocale(language));
}

/** The day of an instant, where the reader is. */
export function formatDay(value: Instant, language: string): string {
  return new Date(value).toLocaleDateString(intlLocale(language));
}

/**
 * Days, the first and the last both within: written once where they share a
 * month or a year. One that is absent leaves its end open.
 */
export function formatDays(
  { from, until }: { from?: string | undefined; until?: string | undefined },
  language: string,
): string {
  const format = new Intl.DateTimeFormat(intlLocale(language), {
    dateStyle: "medium",
    timeZone: "UTC",
  });
  const at = (day: string) => new Date(`${day}T12:00:00Z`);
  if (from === undefined || until === undefined) {
    const only = from ?? until;
    if (only === undefined) return "";
    return from === undefined
      ? `… – ${format.format(at(only))}`
      : `${format.format(at(only))} – …`;
  }
  return from === until
    ? format.format(at(from))
    : format.formatRange(at(from), at(until));
}

/** The time of an instant where the reader is, to the minute. */
export function formatClock(value: Instant, language: string): string {
  return new Date(value).toLocaleTimeString(intlLocale(language), {
    hour: "2-digit",
    minute: "2-digit",
  });
}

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
type MeasuredColumn = Pick<CatalogColumn, "kind" | "config"> &
  Partial<Pick<CatalogColumn, "fieldType" | "duration" | "numberFormat">>;

/**
 * The format a field's numbers are written in, if it has one: its own, or
 * the one a lookup or a rollup brings from its target.
 */
export function numberFormatOf(
  column:
    | (Pick<CatalogColumn, "config"> &
        Partial<Pick<CatalogColumn, "numberFormat">>)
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
 * How long ago an instant was, in the largest unit that fits: now, then
 * minutes, hours, and days ("yesterday" past a day).
 */
export function formatAgo(
  value: string,
  locale: Locale,
  now: number = Date.now(),
): string {
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return value;
  const seconds = Math.round((at - now) / 1000);
  const format = new Intl.RelativeTimeFormat(intlLocale(locale), {
    numeric: "auto",
  });
  const size = Math.abs(seconds);
  if (size < 45) return format.format(0, "second");
  if (size < 3_600) return format.format(Math.round(seconds / 60), "minute");
  if (size < 86_400) return format.format(Math.round(seconds / 3_600), "hour");
  return format.format(Math.round(seconds / 86_400), "day");
}

const SPANS = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1000],
  ["millisecond", 1],
] as const;

/**
 * A length of time said whole, in the longest unit that takes it without a
 * rest: "24 hours" would be "1 day", and 90,000 ms are "90 seconds".
 */
export function formatSpan(milliseconds: number, language: string): string {
  const [unit, length] =
    SPANS.find(
      ([, size]) => milliseconds >= size && milliseconds % size === 0,
    ) ?? (["millisecond", 1] as const);
  return new Intl.NumberFormat(intlLocale(language), {
    style: "unit",
    unit,
    unitDisplay: "long",
  }).format(milliseconds / length);
}

/**
 * How long something took, about: in the longest unit it fills, with one
 * decimal under ten of them ("1.5 min", "38 sec").
 */
export function formatElapsed(milliseconds: number, language: string): string {
  const whole = Math.max(0, Math.round(milliseconds));
  const [unit, length] = SPANS.find(([, size]) => whole >= size) ?? [
    "millisecond" as const,
    1,
  ];
  const count = whole / length;
  return new Intl.NumberFormat(intlLocale(language), {
    style: "unit",
    unit,
    unitDisplay: "short",
    maximumFractionDigits: count < 10 && unit !== "millisecond" ? 1 : 0,
  }).format(count);
}

/** Shape a value for writing: attachment objects become keys, links stay with setLinks. */
export function toWriteValue(
  fieldType: string,
  value: unknown,
): string | number | boolean | null | string[] {
  if (value === undefined || value === null) return null;
  if (fieldType === "attachment")
    return attachmentList(value).map((item) => item.key);
  if (Array.isArray(value)) return value.map(String);
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  return null;
}
