import { z } from "zod";
import type { FilterGroup } from "./filter";
import { isIsoDate, utcMillis } from "./iso-date";
import { LAST_DAY } from "./query/calendar";

/**
 * Views that place rows by a date: a calendar's month, a timeline's
 * period. Which field such a view places its rows by, and which rows fall
 * on the days it shows, are worked out here once: the app asks it for its
 * pages, the server for a link that shows a calendar.
 */

/** The first and last days a view shows, as date fields keep a day. */
export type ShownDays = { from: string; to: string };

const FIRST_DAY = "0001-01-01";

/** A day a field may keep: this one, or the nearest of the years 1 to 9999. */
export function dayKept(day: string): string {
  if (day.length > LAST_DAY.length) return LAST_DAY;
  return day < FIRST_DAY ? FIRST_DAY : day;
}

/**
 * The days shown that a field may keep: the month that ends the year 9999
 * draws a week of the next, which no row has and no filter takes.
 */
export const daysKept = ({ from, to }: ShownDays): ShownDays => ({
  from: dayKept(from),
  to: dayKept(to),
});

/** What a view that places rows by a date reads of a field. */
type DatedField = {
  name: string;
  kind: string;
  controlPlane?: boolean | undefined;
};

/**
 * A calendar or a timeline can place rows by the field: a day or a moment.
 * A field TableurDB keeps beside the rows of a live client table (ADR 0046)
 * cannot choose them by a period.
 */
export function canDateBy(column: DatedField): boolean {
  return (
    (column.kind === "date" || column.kind === "datetime") &&
    !column.controlPlane
  );
}

/**
 * The field a calendar or a timeline places rows by: the one its view
 * names while it can, else the table's first day or moment that can.
 */
export function startField<Field extends DatedField>(
  config: { startColumn?: string | undefined },
  columns: readonly Field[],
): Field | undefined {
  const dated = columns.filter(canDateBy);
  return dated.find((column) => column.name === config.startColumn) ?? dated[0];
}

/** Where a view's rows end: the field its view names, while it can. */
export function endField<Field extends DatedField>(
  config: { endColumn?: string | undefined },
  columns: readonly Field[],
): Field | undefined {
  return columns
    .filter(canDateBy)
    .find((column) => column.name === config.endColumn);
}

/**
 * The rows that fall on the days shown, filtered in the database: those
 * that start before the days end and end, or start, once they have begun.
 * A row without an end is a row of one day, and so is every row when the
 * view names no end. One that only ends, a delivery whose day alone is known,
 * is of the day it ends on.
 */
export function rowsAcross(
  start: string,
  end: string | undefined,
  shown: ShownDays,
): FilterGroup {
  const { from, to } = daysKept(shown);
  const startsBy = {
    column: start,
    op: "is_on_or_before" as const,
    value: { mode: "exact" as const, date: to },
  };
  const startsIn = {
    column: start,
    op: "is_on_or_after" as const,
    value: { mode: "exact" as const, date: from },
  };
  if (!end || end === start) {
    return { conjunction: "and", conditions: [startsIn, startsBy] };
  }
  return {
    conjunction: "and",
    conditions: [
      {
        conjunction: "or",
        conditions: [startsBy, { column: start, op: "is_empty" }],
      },
      {
        conjunction: "or",
        conditions: [{ ...startsIn, column: end }, startsIn],
      },
      {
        conjunction: "or",
        conditions: [
          { ...startsBy, column: end },
          { column: start, op: "is_not_empty" },
        ],
      },
    ],
  };
}

/**
 * The rows that have no date, neither the start nor the end the view names:
 * no day of a calendar or a timeline is theirs.
 */
export function rowsUndated(
  start: string,
  end: string | undefined,
): FilterGroup {
  const dates = end && end !== start ? [start, end] : [start];
  return {
    conjunction: "and",
    conditions: dates.map((column) => ({ column, op: "is_empty" })),
  };
}

/** The weeks a month's page shows, whatever the month: its rows of days. */
export const MONTH_PAGE_WEEKS = 6;

const daySchema = z.string().refine(isIsoDate);

function dayMillis(day: string): number {
  return utcMillis(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)),
    Number(day.slice(8, 10)),
  );
}

/** The longest a dated view shows at once, in days: a timeline's year. */
const LONGEST_SHOWN = 366;

/**
 * The days a link's calendar or timeline asks the rows of: two days that
 * exist, in their order, and no more of them than a year holds.
 */
export const shownDaysSchema = z
  .object({ from: daySchema, to: daySchema })
  .refine(
    ({ from, to }) =>
      from <= to &&
      dayMillis(to) - dayMillis(from) < LONGEST_SHOWN * 86_400_000,
  );
