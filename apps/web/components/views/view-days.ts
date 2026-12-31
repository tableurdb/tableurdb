import {
  dayInZone,
  daysIntoWeek,
  MAX_GROUPS,
  type ShownDays,
  type WeekStart,
} from "@tableurdb/core";
import { getLocalTimeZone, parseAbsolute } from "@tableurdb/ui";

/**
 * Days as the views that place rows by a date count them, where the field's
 * cells show them: a calendar's month, a timeline's period.
 */

/** How a date field keeps its days. */
export type DayKept = {
  /** It keeps a time beside the day. */
  withTime: boolean;
  /** The zone it keeps for itself; the reader's when it keeps none. */
  zone?: string | undefined;
};

/** The day it is for whoever reads, whatever a field keeps for itself. */
export const READER_DAY: DayKept = { withTime: true };

/** A date field a view places rows by. */
export type DayField = DayKept & { name: string };

/** A row as these views read it: its dates, under its fields' names. */
export type DatedRow = Readonly<Record<string, unknown>>;

/** A date's day where the reader is, as a date field keeps it. */
export function isoDay(date: Date): string {
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The day a date field's value falls on, as its cell shows it. */
export function dayOf(value: unknown, kept: DayKept): string | null {
  if (typeof value !== "string") return null;
  return kept.withTime ? dayAt(new Date(value), kept.zone) : value.slice(0, 10);
}

/** An instant's day in `zone`, where the reader is without one. */
function dayAt(instant: Date, zone: string | undefined): string {
  return zone === undefined || Number.isNaN(instant.getTime())
    ? isoDay(instant)
    : dayInZone(instant, zone);
}

/** Today, as the field's days are counted. */
export function todayOf(kept: DayKept, now: Date = new Date()): string {
  return dayAt(now, kept.withTime ? kept.zone : undefined);
}

function dayParts(day: string): [number, number, number] {
  const [year, month, date] = day.split("-").map(Number);
  return [year ?? 2000, (month ?? 1) - 1, date ?? 1];
}

/** The day `days` after this one, before it when negative. */
export function addDays(day: string, days: number): string {
  const [year, month, date] = dayParts(day);
  return isoDay(new Date(year, month, date + days));
}

/** The day as a date where the reader is, at its first minute. */
export function dayDate(day: string): Date {
  const [year, month, date] = dayParts(day);
  return new Date(year, month, date);
}

/** Whether a day is a Saturday or a Sunday, which `WORKDAY` passes over. */
export function isWeekend(day: string): boolean {
  return dayDate(day).getDay() % 6 === 0;
}

/** Whole days from one day to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.UTC(...dayParts(to)) - Date.UTC(...dayParts(from))) / 86_400_000,
  );
}

/**
 * The days a row covers: from the day it starts to the day it ends. A row
 * without an end, or whose end comes before its start, is a row of one
 * day; a row without a start is on no day.
 */
export function daysOf(
  row: DatedRow,
  start: DayField,
  end: DayField | undefined,
): ShownDays | null {
  const from = dayOf(row[start.name], start);
  if (from === null) return null;
  const to = end ? dayOf(row[end.name], end) : null;
  if (!end || to === null || to <= from) return { from, to: from };
  return { from, to: endsWithItsDay(row, start, end) ? addDays(to, -1) : to };
}

/**
 * Whether a row ends at the midnight its last day ends with: an evening until
 * then takes nothing of the day that begins there. One of a day or more that
 * starts at midnight too keeps its last day: a field that keeps a time may hold
 * whole days, each at midnight.
 */
function endsWithItsDay(row: DatedRow, start: DayField, end: DayField) {
  const [from, to] = [row[start.name], row[end.name]];
  if (!start.withTime || !end.withTime) return false;
  if (typeof from !== "string" || typeof to !== "string") return false;
  const lasts = Date.parse(to) - Date.parse(from);
  return (
    lasts > 0 &&
    minuteOf(to, end) === 0 &&
    (lasts < 86_400_000 || minuteOf(from, start) !== 0)
  );
}

/** The minute of its day that a field's cell shows for an instant. */
export function minuteOf(value: string, kept: DayKept): number {
  const at = parseAbsolute(value, kept.zone ?? getLocalTimeZone());
  return at.hour * 60 + at.minute;
}

/** Which of its days a row of several days is drawn on. */
export type DayPart = { day: number; of: number };

/** The part of a row one day draws, when the row lasts several days. */
export function partOn(
  days: ShownDays | null,
  day: string,
): DayPart | undefined {
  if (!days || days.to <= days.from) return undefined;
  return {
    day: daysBetween(days.from, day) + 1,
    of: daysBetween(days.from, days.to) + 1,
  };
}

/**
 * What a date field takes for a day: the day itself, or, for a field that
 * keeps a time, that day at the time the row already had, and at nine in
 * the morning for a row that had none, by the clock its cell shows.
 */
export function dayValue(
  day: string,
  kept: DayKept,
  previous: unknown,
): string {
  if (!kept.withTime) return day;
  const zone = kept.zone ?? getLocalTimeZone();
  const [year, month, date] = dayParts(day);
  const at = parseAbsolute(
    typeof previous === "string" ? previous : `${day}T00:00:00Z`,
    zone,
  );
  const time =
    typeof previous === "string"
      ? at
      : at.set({ hour: 9, minute: 0, second: 0, millisecond: 0 });
  return time.set({ year, month: month + 1, day: date }).toAbsoluteString();
}

/**
 * How many of a day's rows a calendar does not draw: those past what a day
 * shows, and those past the page the calendar reads. `count` is the day's
 * rows as the database counts them, when it does; `read`, those of them
 * the page holds.
 */
export function undrawnOnDay(
  count: number | undefined,
  read: number,
  shown: number,
): number {
  return Math.max((count ?? read) - Math.min(shown, read), 0);
}

/** The first of the current month. */
export function thisMonth(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

/**
 * The day a row added to a view takes so that the view shows it: a day
 * the person has chosen when it is still among the days shown, otherwise
 * today when the days shown hold it, their first day otherwise.
 */
export function dayToAdd(
  shown: ShownDays,
  today: string,
  preferred?: string | null,
): string {
  if (preferred && preferred >= shown.from && preferred <= shown.to) {
    return preferred;
  }
  return today >= shown.from && today <= shown.to ? today : shown.from;
}

/**
 * The rows of each day shown: a row is on every day it covers, and the
 * days outside those shown are left out.
 */
export function rowsByDay<Row extends DatedRow>(
  rows: readonly Row[],
  start: DayField,
  end: DayField | undefined,
  shown: ShownDays,
): Map<string, Row[]> {
  const byDay = new Map<string, Row[]>();
  for (const row of rows) {
    const days = daysOf(row, start, end);
    if (!days) continue;
    const last = days.to < shown.to ? days.to : shown.to;
    let day = days.from > shown.from ? days.from : shown.from;
    while (day <= last) {
      const held = byDay.get(day);
      if (held) held.push(row);
      else byDay.set(day, [row]);
      day = addDays(day, 1);
    }
  }
  return byDay;
}

/**
 * A day's rows as a day goes. Those that last several days come first,
 * the one begun earliest on top and the longer of two begun together: a
 * row then keeps its place from one day to the next while the rows above
 * it last. The others follow, first hour first where the field keeps one.
 * A view with a sort of its own keeps it, and is not put through this.
 */
export function inDayOrder<Row extends DatedRow>(
  rows: readonly Row[],
  start: DayField,
  end: DayField | undefined,
): Row[] {
  const placed = rows.map((row) => {
    const days = daysOf(row, start, end);
    const value = row[start.name];
    return {
      row,
      from: days?.from ?? "",
      to: days?.to ?? "",
      at:
        start.withTime && typeof value === "string"
          ? Date.parse(value)
          : Number.NaN,
    };
  });
  const several = placed
    .filter((item) => item.to > item.from)
    .sort(
      (left, right) =>
        left.from.localeCompare(right.from) || right.to.localeCompare(left.to),
    );
  const others = placed.filter((item) => item.to <= item.from);
  if (start.withTime) others.sort((left, right) => left.at - right.at);
  return [...several, ...others].map((item) => item.row);
}

/**
 * How many rows each day shown holds, from a read grouped by the day a
 * row starts and, when the view names an end, by the day it ends: a row
 * counts on every day it covers. Undefined when the read gave as many
 * groups as it may: some are then missing, and a day counts only the
 * rows it draws.
 */
export function countsAcross(
  groups: readonly { keys: readonly unknown[]; depth: number; count: number }[],
  withEnd: boolean,
  shown: ShownDays,
): Map<string, number> | undefined {
  if (groups.length >= MAX_GROUPS) return undefined;
  const counts = new Map<string, number>();
  for (const group of groups) {
    if (group.depth !== (withEnd ? 2 : 1)) continue;
    const from = group.keys[0];
    if (typeof from !== "string") continue;
    const end = withEnd ? group.keys[1] : null;
    const to = typeof end === "string" && end > from ? end : from;
    const last = to < shown.to ? to : shown.to;
    let day = from > shown.from ? from : shown.from;
    while (day <= last) {
      counts.set(day, (counts.get(day) ?? 0) + group.count);
      day = addDays(day, 1);
    }
  }
  return counts;
}

/**
 * The days of a week, from its first: what stands over their column, and the
 * whole name, which is read out. Over a phone's columns, their first letter:
 * a language may write its short names whole ("segunda"), and each ran into
 * the next.
 */
export function weekdayNames(
  intl: string,
  narrow: boolean,
  weekStart: WeekStart,
): Array<{ shown: string; whole: string }> {
  const shown = new Intl.DateTimeFormat(intl, {
    weekday: narrow ? "narrow" : "short",
  });
  const whole = new Intl.DateTimeFormat(intl, { weekday: "long" });
  return Array.from({ length: 7 }, (_, index) => {
    // The first of January 2024 is a Monday.
    const day = new Date(2024, 0, 1 - daysIntoWeek(1, weekStart) + index);
    return { shown: shown.format(day), whole: whole.format(day) };
  });
}
