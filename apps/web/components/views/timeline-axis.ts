import { daysIntoWeek, type WeekStart } from "@tableurdb/core";
import type { TimelineScale } from "./timeline-period";
import { addDays, dayDate, isWeekend } from "./view-days";

/** A stretch of a timeline's axis: where it begins, and how long it is. */
export type AxisPart = {
  /** Days from the period's first. */
  at: number;
  days: number;
  /** Its first day. */
  day: string;
};

/** The parts that begin where `begins` says so, each up to the next. */
function parts(
  from: string,
  days: number,
  begins: (day: Date, at: number) => boolean,
): AxisPart[] {
  const starts = Array.from({ length: days }, (_, at) => ({
    at,
    day: addDays(from, at),
  })).filter(({ at, day }) => begins(dayDate(day), at));
  return starts.map(({ at, day }, index) => ({
    at,
    day,
    days: (starts[index + 1]?.at ?? days) - at,
  }));
}

/**
 * What a timeline's axis is ruled by, over two lines: the days of a month, or
 * of four weeks, one by one, under the weekday each is; past that the months, over the weeks
 * that begin in them. A period that opens inside a week leaves its first days
 * without a number of their own: the month's name is over them.
 */
export function axisParts(
  period: { from: string; days: number },
  scale: TimelineScale,
  weekStart: WeekStart,
): { over: AxisPart[]; under: AxisPart[] } {
  const { from, days } = period;
  if (scale === "day" || scale === "weeks") {
    const each = parts(from, days, () => true);
    return { over: each, under: each };
  }
  return {
    over: parts(from, days, (day, at) => at === 0 || day.getDate() === 1),
    under: parts(
      from,
      days,
      (day) => daysIntoWeek(day.getDay(), weekStart) === 0,
    ),
  };
}

/** The Saturdays and Sundays of a period, those side by side as one. */
export function weekendsOf(from: string, days: number): AxisPart[] {
  return parts(
    from,
    days,
    (day, at) =>
      at === 0 ||
      isWeekend(addDays(from, at)) !== isWeekend(addDays(from, at - 1)),
  ).filter(({ day }) => isWeekend(day));
}
