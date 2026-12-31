/**
 * What a timeline's bar writes when the pointer drags it: by its middle,
 * both its dates move; by an edge, that date alone, never past the other,
 * to the minute where both keep one.
 * Days are counted as the field's cells show them, as the calendar does.
 */
import {
  addDays,
  dayOf,
  daysBetween,
  dayValue,
  type DayField,
} from "./view-days";

/** The part of a bar the pointer took. */
export type BarGrip = "move" | "start" | "end";

/** A date field a bar is drawn from, and what the row holds in it. */
export type BarDate = DayField & { value: string | null };

/** How far the pointer goes before a press is a drag, not a click. */
export const DRAG_THRESHOLD = 4;

/** Days a pointer moved across a scale of `perDay` pixels a day. */
export function draggedDays(pixels: number, perDay: number): number {
  return Math.round(pixels / perDay) || 0;
}

/**
 * The same for a bar carried down to another group. A hand going down goes
 * a little sideways, which is several days at the scale of a year: the bar
 * keeps its own until the pointer is clearly aside.
 */
export function carriedDays(pixels: number, perDay: number): number {
  return Math.abs(pixels) < 16 ? 0 : draggedDays(pixels, perDay);
}

/** Whether a row would end before it starts, both its dates keeping a time. */
function crosses(start: BarDate, end: BarDate): boolean {
  if (!start.withTime || !end.withTime) return false;
  return Date.parse(end.value ?? "") < Date.parse(start.value ?? "");
}

/**
 * What a bar dragged by `days` writes, by the field: both dates moved, or
 * the one its edge holds, which stops at the other. A bar without an end
 * moves as one day, and its right edge gives it one. One that only ends moves
 * its end, and its left edge gives it a start. Null when nothing changes.
 */
export function barDragValues(input: {
  grip: BarGrip;
  days: number;
  start: BarDate;
  end?: BarDate | undefined;
}): Record<string, string> | null {
  const { grip, days, start, end } = input;
  const endDay = end ? dayOf(end.value, end) : null;
  const ends = dayOf(start.value, start) === null;
  const startDay = dayOf(start.value, start) ?? endDay;
  if (days === 0 || startDay === null) return null;
  // A bar ending before it starts is drawn as its first day.
  const span = endDay === null ? 0 : Math.max(0, daysBetween(startDay, endDay));
  const moved = (field: BarDate, from: string, by: number) =>
    dayValue(addDays(from, by), field, field.value);
  // On the day of the other date, its own time may still be past it: the
  // edge then stops a day sooner.
  const held = (field: BarDate, from: string, by: number) => {
    const free = end !== undefined && crosses(start, end);
    for (const days of [by, by - Math.sign(by)]) {
      if (days === 0) return null;
      const value = moved(field, from, days);
      const [first, last] =
        grip === "start"
          ? [{ ...start, value }, end]
          : [start, { ...field, value }];
      if (free || !last || !crosses(first, last))
        return { [field.name]: value };
    }
    return null;
  };
  if (end && ends) {
    if (grip !== "start") return { [end.name]: moved(end, startDay, days) };
    return days > 0 ? null : { [start.name]: moved(start, startDay, days) };
  }
  if (grip === "move" || (grip === "start" && endDay === null)) {
    const values = { [start.name]: moved(start, startDay, days) };
    if (end && endDay !== null) values[end.name] = moved(end, endDay, days);
    return values;
  }
  if (grip === "start") {
    const by = Math.min(days, span);
    return by === 0 ? null : held(start, startDay, by);
  }
  if (!end) return null;
  const by = Math.max(days, -span);
  if (by === 0) return null;
  // The edge is where the bar is drawn to: its end, or its first day.
  const lastDay = endDay !== null && span > 0 ? endDay : startDay;
  return held(end, lastDay, by);
}
