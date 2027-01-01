import {
  dayInZone,
  dayKept,
  daysIntoWeek,
  daysKept,
  instantAtWall,
  MAX_GROUPS,
  type ShownDays,
  utcMillis,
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

/**
 * A day where the reader is, at its first minute. `new Date` reads the years 0
 * to 99 as 19xx, so the year is set on its own.
 */
export function localDay(year: number, month: number, date: number): Date {
  const day = new Date(2000, 0, 1);
  day.setFullYear(year, month, date);
  return day;
}

/** A date's day where the reader is, as a date field keeps it. */
export function isoDay(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The day a date field's value falls on, as its cell shows it. */
export function dayOf(value: unknown, kept: DayKept): string | null {
  if (typeof value !== "string") return null;
  return kept.withTime ? dayAt(new Date(value), kept.zone) : value.slice(0, 10);
}

/**
 * An instant's day in `zone`, where the reader is without one. The last hours
 * of the year 9999 are of no other day, wherever they are read.
 */
function dayAt(instant: Date, zone: string | undefined): string {
  return dayKept(
    zone === undefined || Number.isNaN(instant.getTime())
      ? isoDay(instant)
      : dayInZone(instant, zone),
  );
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
  return isoDay(localDay(year, month, date + days));
}

/** The day as a date where the reader is, at its first minute. */
export function dayDate(day: string): Date {
  return localDay(...dayParts(day));
}

/** Whether a day is a Saturday or a Sunday, which `WORKDAY` passes over. */
export function isWeekend(day: string): boolean {
  return dayDate(day).getDay() % 6 === 0;
}

/** Whole days from one day to another. */
export function daysBetween(from: string, to: string): number {
  const millis = (day: string) => {
    const [year, month, date] = dayParts(day);
    return utcMillis(year, month + 1, date);
  };
  return Math.round((millis(to) - millis(from)) / 86_400_000);
}

/** Every day from the first to the last; none where the last comes first. */
export function eachDay({ from, to }: ShownDays): string[] {
  return Array.from(
    { length: Math.max(daysBetween(from, to) + 1, 0) },
    (_, index) => addDays(from, index),
  );
}

/**
 * Whether a row only ends: a delivery, a deadline, whose day is known and not
 * when it begins. It is drawn on that day.
 */
export function onlyEnds(
  row: DatedRow,
  start: DayField,
  end: DayField | undefined,
): boolean {
  return (
    end !== undefined &&
    typeof row[start.name] !== "string" &&
    typeof row[end.name] === "string"
  );
}

/**
 * The days a row covers: from the day it starts to the day it ends. A row
 * without an end, or whose end comes before its start, is a row of one
 * day, and so is one that only ends; a row without either is on no day.
 */
export function daysOf(
  row: DatedRow,
  start: DayField,
  end: DayField | undefined,
): ShownDays | null {
  const to = end ? dayOf(row[end.name], end) : null;
  const from = dayOf(row[start.name], start) ?? to;
  if (from === null) return null;
  if (!end || to === null || to <= from) return { from, to: from };
  return { from, to: endsWithItsDay(row, start, end) ? addDays(to, -1) : to };
}

/**
 * Whether a row ends at the midnight its last day ends with: an evening until
 * then takes nothing of the day that begins there. One that starts as its day
 * begins keeps its last day: a field that keeps a time may hold whole days, each
 * at its first instant (`endLikeStart` says the same in a calendar's address).
 * Asked of a row whose two days differ.
 */
function endsWithItsDay(row: DatedRow, start: DayField, end: DayField) {
  const [from, to] = [row[start.name], row[end.name]];
  if (!start.withTime || !end.withTime) return false;
  if (typeof from !== "string" || typeof to !== "string") return false;
  return (
    Date.parse(to) > Date.parse(from) &&
    minuteInDay(to, end) === 0 &&
    minuteInDay(from, start) !== 0
  );
}

/** Minutes from one instant to a later one, by the clock their cells show. */
export function minutesShown(
  from: string,
  start: DayKept,
  to: string,
  end: DayKept,
): number {
  const days = daysBetween(dayOf(from, start) ?? "", dayOf(to, end) ?? "");
  return days * 24 * 60 + minuteInDay(to, end) - minuteInDay(from, start);
}

/**
 * The last of a row's days that a calendar draws: where it leaves weekends out,
 * the one before the weekend the row ends on.
 */
export function lastDrawn({ from, to }: ShownDays, weekends: boolean): string {
  let day = to;
  while (!weekends && day > from && isWeekend(day)) day = addDays(day, -1);
  return day;
}

/** The minute of its day that a field's cell shows for an instant. */
export function minuteOf(value: string, kept: DayKept): number {
  const at = parseAbsolute(value, kept.zone ?? getLocalTimeZone());
  return at.hour * 60 + at.minute;
}

/**
 * The same counted from its day's first instant, which is no midnight where the
 * clocks skip it: in Santiago a day a year begins at one.
 */
export function minuteInDay(value: string, kept: DayKept): number {
  const minute = minuteOf(value, kept);
  // They skip an hour at most: a later minute begins no day.
  if (minute === 0 || minute > 60) return minute;
  const midnight = Date.parse(`${dayOf(value, kept) ?? ""}T00:00:00Z`);
  const begins = instantAtWall(midnight, kept.zone ?? getLocalTimeZone());
  return Math.floor((Date.parse(value) - begins) / 60_000) === 0 ? 0 : minute;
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

/** The current day, by the reader's clock. */
export function thisDay(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * The day a row added to a view takes so that the view shows it: a day
 * the person has chosen when it is still among the days shown, otherwise
 * today when the days shown hold it, their first day otherwise. Where the
 * view leaves weekends out, the Monday after one, or the Friday before when
 * the days shown end on it.
 */
export function dayToAdd(
  shown: ShownDays,
  today: string,
  preferred?: string | null,
  weekends = true,
): string {
  const within = (day: string) => day >= shown.from && day <= shown.to;
  const day =
    preferred && within(preferred)
      ? preferred
      : within(today)
        ? today
        : shown.from;
  if (weekends || !isWeekend(day)) return day;
  const sunday = dayDate(day).getDay() === 0;
  const monday = addDays(day, sunday ? 1 : 2);
  return within(monday) ? monday : addDays(day, sunday ? -2 : -1);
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
  const kept = daysKept(shown);
  for (const row of rows) {
    const days = daysOf(row, start, end);
    if (!days) continue;
    for (const day of eachDay({
      from: laterOf(days.from, kept.from),
      to: earlierOf(days.to, kept.to),
    })) {
      const held = byDay.get(day);
      if (held) held.push(row);
      else byDay.set(day, [row]);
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
      // One that only ends has no hour to start at: it comes first.
      at: typeof value === "string" ? Date.parse(value) : 0,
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

/** Rows as a read groups them: by the day they start, then by the day they end. */
type DayGroups = readonly {
  keys: readonly unknown[];
  depth: number;
  count: number;
}[];

const laterOf = (day: string, other: string) =>
  day.localeCompare(other) > 0 ? day : other;
const earlierOf = (day: string, other: string) =>
  day.localeCompare(other) > 0 ? other : day;

/** The days shown that each group's rows cover: none where `to` comes first. */
function coveredDays(
  groups: DayGroups,
  withEnd: boolean,
  shown: ShownDays,
): Array<ShownDays & { count: number }> {
  const kept = daysKept(shown);
  return groups.flatMap(({ keys, depth, count }) => {
    if (depth !== (withEnd ? 2 : 1)) return [];
    const end = withEnd ? keys[1] : null;
    // A row that only ends is of the day it ends on.
    const from = keys[0] ?? end;
    if (typeof from !== "string") return [];
    const to = typeof end === "string" && end > from ? end : from;
    return [
      {
        from: laterOf(from, kept.from),
        to: earlierOf(to, kept.to),
        count,
      },
    ];
  });
}

/**
 * How many rows each day shown holds, from a read grouped by the day a
 * row starts and, when the view names an end, by the day it ends: a row
 * counts on every day it covers. Undefined when the read gave as many
 * groups as it may: some are then missing, and a day counts only the
 * rows it draws.
 */
export function countsAcross(
  groups: DayGroups,
  withEnd: boolean,
  shown: ShownDays,
): Map<string, number> | undefined {
  if (groups.length >= MAX_GROUPS) return undefined;
  const counts = new Map<string, number>();
  for (const { from, to, count } of coveredDays(groups, withEnd, shown)) {
    for (const day of eachDay({ from, to })) {
      counts.set(day, (counts.get(day) ?? 0) + count);
    }
  }
  return counts;
}

/**
 * How many of those rows are on weekends alone, which a calendar may leave
 * out; undefined as above.
 */
export function countOnWeekends(
  groups: DayGroups,
  withEnd: boolean,
  shown: ShownDays,
): number | undefined {
  if (groups.length >= MAX_GROUPS) return undefined;
  let rows = 0;
  for (const { from, to, count } of coveredDays(groups, withEnd, shown)) {
    if (from <= to && eachDay({ from, to }).every(isWeekend)) rows += count;
  }
  return rows;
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
  weekends = true,
): Array<{ shown: string; whole: string }> {
  const shown = new Intl.DateTimeFormat(intl, {
    weekday: narrow ? "narrow" : "short",
  });
  const whole = new Intl.DateTimeFormat(intl, { weekday: "long" });
  // The first of January 2024 is a Monday.
  const first = isoDay(new Date(2024, 0, 1 - daysIntoWeek(1, weekStart)));
  return Array.from({ length: 7 }, (_, index) => addDays(first, index))
    .filter((day) => weekends || !isWeekend(day))
    .map((day) => ({
      shown: shown.format(dayDate(day)),
      whole: whole.format(dayDate(day)),
    }));
}
