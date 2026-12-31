/**
 * What a calendar's row writes when its end is dragged: to another day on a
 * month's page or over a week's hours, to another quarter of an hour along
 * them. Its start stays, and its end never goes past it.
 *
 * The edge is on the last of its days the calendar draws (`lastDrawn`), which
 * its end may be past: let go where the edge is, the row ends where it did.
 */
import { endPast, quarterAt } from "./calendar-hours";
import { barDragValues } from "./timeline-drag";
import {
  type DatedRow,
  type DayField,
  dayOf,
  daysBetween,
  daysOf,
} from "./view-days";

/** Its end on this day, at the time it had. Null when nothing changes. */
export function stretchedToDay(input: {
  row: DatedRow;
  day: string;
  /** The day its edge was taken on. */
  edge: string;
  start: DayField;
  end: DayField;
}): Record<string, string> | null {
  const { row, day, edge, start, end } = input;
  const days = daysOf(row, start, end);
  if (!days || day === edge) return null;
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
  /** The day its edge was taken on. */
  edge: string;
  start: DayField;
  end: DayField;
}): Record<string, string> | null {
  const { row, day, down, edge, start, end } = input;
  const starts = row[start.name];
  if (typeof starts !== "string") return null;
  const ends = endPast(starts, quarterAt(day, down, start));
  const had = row[end.name];
  if (typeof had !== "string") return { [end.name]: ends };
  const past = Date.parse(had) - Date.parse(ends);
  // The bottom of a day is the first minute of the next.
  const stays = day === edge && dayOf(ends, start) !== day;
  return past === 0 || (stays && past > 0) ? null : { [end.name]: ends };
}
