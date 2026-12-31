/**
 * The dates of a row drawn on a calendar's free days: from the day it is
 * pressed on to the one it is let go on, whichever comes first, or from one
 * quarter of an hour to another along the hours.
 */
import { DROP_STEP, endPast, HOUR_HEIGHT, quarterAt } from "./calendar-hours";
import type { Along, PagePoint } from "./page-drag";
import { dayValue, type DayField } from "./view-days";

/**
 * What the new row takes, or null while the pointer has not gone further
 * than a click does: to another day, or down a quarter of an hour.
 */
export function tracedDates(input: {
  from: PagePoint;
  to: PagePoint;
  along: Along;
  start: DayField;
  end: DayField;
}): Record<string, string> | null {
  const { from, to, along, start, end } = input;
  const { down: pressed } = from;
  const { down: reached } = to;
  if (along === "days" || pressed === undefined || reached === undefined) {
    if (from.day === to.day) return null;
    const [first, last] =
      from.day < to.day ? [from.day, to.day] : [to.day, from.day];
    return {
      [start.name]: dayValue(first, start, null),
      [end.name]: dayValue(last, end, null),
    };
  }
  const quarter = (HOUR_HEIGHT * DROP_STEP) / 60;
  if (from.day === to.day && Math.abs(reached - pressed) < quarter) return null;
  const forward = from.day === to.day ? pressed < reached : from.day < to.day;
  // The quarters it goes over are all its own: the one it is pressed in, and
  // the one it is let go in.
  const [top, bottom] = forward
    ? [
        quarterAt(from.day, pressed, start, "down"),
        quarterAt(to.day, reached, start, "up"),
      ]
    : [
        quarterAt(to.day, reached, start, "down"),
        quarterAt(from.day, pressed, start, "up"),
      ];
  return {
    [start.name]: top,
    [end.name]: end.withTime
      ? endPast(top, bottom)
      : forward
        ? to.day
        : from.day,
  };
}
