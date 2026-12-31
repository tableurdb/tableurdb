/**
 * What a calendar's row writes when its end is dragged: to another day on a
 * month's page or over a week's hours, to another quarter of an hour along
 * them. Its start stays, and its end never goes past it.
 */
import { DROP_STEP, HOUR_HEIGHT, instantAt, WHOLE_DAY } from "./calendar-hours";
import { barDragValues } from "./timeline-drag";
import { addDays, daysBetween, daysOf, type DayField } from "./view-days";

type DatedRow = Readonly<Record<string, unknown>>;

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
  const quarter = Math.round(((down / HOUR_HEIGHT) * 60) / DROP_STEP);
  const minute = Math.min(Math.max(quarter * DROP_STEP, 0), WHOLE_DAY);
  const at =
    minute === WHOLE_DAY
      ? instantAt(addDays(day, 1), 0, start)
      : instantAt(day, minute, start);
  const ends = new Date(
    Math.max(Date.parse(at), Date.parse(starts) + DROP_STEP * 60_000),
  ).toISOString();
  const had = row[end.name];
  return typeof had === "string" && Date.parse(had) === Date.parse(ends)
    ? null
    : { [end.name]: ends };
}
