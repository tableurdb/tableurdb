import { intlTag } from "./locales";
import type { DateSpan } from "./query/dialect";

/** The fields whose groups are dates: a date, an instant, a row's own. */
const DATED = new Set([
  "date",
  "datetime",
  "created_time",
  "last_modified_time",
]);

/** Whether a chart grouped by a field of this type groups dates. */
export function groupsDates(fieldType: string | null | undefined): boolean {
  return DATED.has(fieldType ?? "");
}

/** A quarter's place in its year, from the first day it is named by. */
export function quarterOf(key: string): number {
  return Math.floor((Number(key.slice(5, 7)) - 1) / 3) + 1;
}

/**
 * A category of dates as people read it, from the first day it is named
 * by: a week by its first day, a month by its name and year, a quarter as
 * `quarter` writes it, a year by its number.
 */
export function spanLabel(
  key: string,
  span: DateSpan,
  language: string,
  quarter: (place: number, year: string) => string,
): string {
  const year = key.slice(0, 4);
  if (span === "year") return year;
  if (span === "quarter") return quarter(quarterOf(key), year);
  return new Intl.DateTimeFormat(
    intlTag(language),
    span === "month"
      ? { month: "short", year: "numeric", timeZone: "UTC" }
      : { dateStyle: "medium", timeZone: "UTC" },
  ).format(new Date(`${key.slice(0, 10)}T12:00:00Z`));
}

/**
 * Days, the first and the last both within: written once where they share a
 * month or a year. One that is absent leaves its end open.
 */
export function formatDays(
  { from, until }: { from?: string | undefined; until?: string | undefined },
  language: string,
): string {
  const format = new Intl.DateTimeFormat(intlTag(language), {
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
