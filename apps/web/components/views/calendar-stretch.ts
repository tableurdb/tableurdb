/**
 * What a calendar's row writes when its end is dragged: to another day on a
 * month's page or over a week's hours, to another quarter of an hour along
 * them. Its start stays, and its end never goes past it.
 */
import { endPast, quarterAt } from "./calendar-hours";
import { barDragValues } from "./timeline-drag";
import { type DatedRow, type DayField, daysBetween, daysOf } from "./view-days";

/** Its end on this day, at the time it had. Null when nothing changes. */
export function stretchedToDay(input: {
  row: DatedRow;
  day: string;
  start: DayField;
  end: DayField;
}): Record<string, string> | null {
  const { row, day, start, end } = input;
  const days = daysOf(row, start, end);
  if (!days) return null;
  const held = (field: DayField) => {
    const value = row[field.name];
    return { ...field, value: typeof value === "string" ? value : null };
  };
  return barDragValues({
    grip: "end",
    days: daysBetween(days.to, day),
    start: held(start),
    end: held(end),
  });
}

/**
 * Its end `down` pixels from this day's midnight, by the clock of its start:
 * the nearest quarter, one at least after the start, the day's own end at
 * most. Null when nothing changes.
 */
export function stretchedToMinute(input: {
  row: DatedRow;
  day: string;
  down: number;
  start: DayField;
  end: DayField;
}): Record<string, string> | null {
  const { row, day, down, start, end } = input;
  const starts = row[start.name];
  if (typeof starts !== "string") return null;
  const ends = endPast(starts, quarterAt(day, down, start));
  const had = row[end.name];
  return typeof had === "string" && Date.parse(had) === Date.parse(ends)
    ? null
    : { [end.name]: ends };
}
