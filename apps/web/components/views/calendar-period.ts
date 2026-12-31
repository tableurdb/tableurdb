import {
  daysIntoWeek,
  MONTH_PAGE_WEEKS,
  type ShownDays,
  type WeekStart,
} from "@tableurdb/core";
import type { ViewConfig } from "../../lib/types";
import {
  addDays,
  dayDate,
  daysBetween,
  isoDay,
  isWeekend,
  type DatedRow,
} from "./view-days";

/** What a calendar shows at once: a month, a week, or a day. */
export type CalendarScale = NonNullable<ViewConfig["calendarScale"]>;

/** The scale a view keeps, or months when what it keeps is unknown. */
export function calendarScale(value: unknown): CalendarScale {
  return value === "week" || value === "day" ? value : "month";
}

export type CalendarPeriod = {
  /** The month, the week, or the day itself: what one adds a row to. */
  own: ShownDays;
  /**
   * The days drawn, whose rows are read: a month's page shows the whole
   * weeks around it.
   */
  drawn: ShownDays;
};

/** The first day of a day's week. */
function weekOf(day: string, weekStart: WeekStart): string {
  return addDays(day, -daysIntoWeek(dayDate(day).getDay(), weekStart));
}

/** The first day of the month `by` months from a day's. */
function monthFrom(day: string, by: number): Date {
  const date = dayDate(day);
  return new Date(date.getFullYear(), date.getMonth() + by, 1);
}

/** The period that holds `day` at this scale. */
export function calendarPeriod(
  day: string,
  scale: CalendarScale,
  weekStart: WeekStart,
): CalendarPeriod {
  if (scale === "day") {
    const own = { from: day, to: day };
    return { own, drawn: own };
  }
  if (scale === "week") {
    const from = weekOf(day, weekStart);
    const own = { from, to: addDays(from, 6) };
    return { own, drawn: own };
  }
  const first = isoDay(monthFrom(day, 0));
  const from = weekOf(first, weekStart);
  return {
    own: { from: first, to: addDays(isoDay(monthFrom(day, 1)), -1) },
    drawn: { from, to: addDays(from, MONTH_PAGE_WEEKS * 7 - 1) },
  };
}

/** A day of the period before (`-1`) or after (`1`) the one that holds `day`. */
export function stepPeriod(
  day: string,
  scale: CalendarScale,
  step: -1 | 1,
): string {
  if (scale === "month") return isoDay(monthFrom(day, step));
  return addDays(day, scale === "week" ? 7 * step : step);
}

/**
 * What a calendar opened on `day` keeps of it: nothing while its period holds
 * today, so that it opens on today's again tomorrow, whatever the scale.
 */
export function openedOn(
  day: string,
  scale: CalendarScale,
  today: string,
  weekStart: WeekStart,
): string | undefined {
  return holdsDay(calendarPeriod(day, scale, weekStart).own, today)
    ? undefined
    : day;
}

/** Whether weekends are drawn: a day alone is, whichever it is. */
export function showsWeekends(
  scale: CalendarScale,
  hidden: boolean | undefined,
): boolean {
  return scale === "day" || hidden !== true;
}

/** Every day from the first shown to the last, weekends left out or not. */
export function daysShown(shown: ShownDays, weekends = true): string[] {
  return Array.from(
    { length: daysBetween(shown.from, shown.to) + 1 },
    (_, index) => addDays(shown.from, index),
  ).filter((day) => weekends || !isWeekend(day));
}

/** How many rows are on days that are not drawn, and on none that is. */
export function rowsUndrawn(
  byDay: ReadonlyMap<string, readonly DatedRow[]>,
  days: readonly string[],
): number {
  const idsOf = (rows: readonly DatedRow[] | undefined) =>
    (rows ?? []).map(({ id }) => id);
  const drawn = new Set(days.flatMap((day) => idsOf(byDay.get(day))));
  const all = new Set([...byDay.values()].flatMap(idsOf));
  return all.size - drawn.size;
}

/** Whether a day is one of those shown. */
export function holdsDay(shown: ShownDays, day: string): boolean {
  return day >= shown.from && day <= shown.to;
}
