import { MONTH_PAGE_WEEKS, type ShownDays } from "@tableurdb/core";
import type { ViewConfig } from "../../lib/types";
import { addDays, dayDate, daysBetween, isoDay } from "./view-days";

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

/** The Monday of a day's week. */
function monday(day: string): string {
  return addDays(day, -((dayDate(day).getDay() + 6) % 7));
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
): CalendarPeriod {
  if (scale === "day") {
    const own = { from: day, to: day };
    return { own, drawn: own };
  }
  if (scale === "week") {
    const from = monday(day);
    const own = { from, to: addDays(from, 6) };
    return { own, drawn: own };
  }
  const first = isoDay(monthFrom(day, 0));
  const from = monday(first);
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
): string | undefined {
  return holdsDay(calendarPeriod(day, scale).own, today) ? undefined : day;
}

/** Every day from the first shown to the last. */
export function daysShown(shown: ShownDays): string[] {
  return Array.from(
    { length: daysBetween(shown.from, shown.to) + 1 },
    (_, index) => addDays(shown.from, index),
  );
}

/** Whether a day is one of those shown. */
export function holdsDay(shown: ShownDays, day: string): boolean {
  return day >= shown.from && day <= shown.to;
}
