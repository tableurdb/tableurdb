import { getLocalTimeZone, parseAbsolute } from "@tableurdb/ui";
import {
  addDays,
  dayDate,
  dayOf,
  daysBetween,
  daysOf,
  minuteInDay,
  minuteOf,
  minutesShown,
  onlyEnds,
  type DatedRow,
  type DayField,
  type DayKept,
} from "./view-days";

/**
 * Where the rows of a day stand along its hours, on a calendar shown by the
 * week or by the day: by the clock the field's cells show.
 */

/** A day, in minutes. */
export const WHOLE_DAY = 24 * 60;

/** Pixels an hour takes. */
export const HOUR_HEIGHT = 48;

/** The least a row is drawn for, to be read and pressed: in minutes. */
const LEAST_DRAWN = 30;

/** A row carried along the hours stops at each quarter: in minutes. */
export const DROP_STEP = 15;

/** The instant of a day's minute, as a field that keeps a time takes it. */
export function instantAt(day: string, minute: number, kept: DayKept): string {
  const date = dayDate(day);
  return parseAbsolute(`${day}T00:00:00Z`, kept.zone ?? getLocalTimeZone())
    .set({
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      hour: Math.floor(minute / 60),
      minute: minute % 60,
      second: 0,
      millisecond: 0,
    })
    .toAbsoluteString();
}

/** The instant a row ends at, where its end keeps a time and follows its start. */
export function endInstant(
  row: DatedRow,
  start: DayField,
  end: DayField | undefined,
): string | undefined {
  const from = row[start.name];
  const to = end?.withTime ? row[end.name] : undefined;
  return typeof from === "string" &&
    typeof to === "string" &&
    Date.parse(to) > Date.parse(from)
    ? to
    : undefined;
}

/**
 * When a row is, in full: the day or days it covers and, where its dates keep
 * a time, its hours. Of one that only ends, when that is.
 */
export function whenSaid(
  row: DatedRow,
  start: DayField,
  end: DayField | undefined,
  intl: string,
): string {
  const alone = onlyEnds(row, start, end) ? end : undefined;
  const placed = alone ?? start;
  const value = row[placed.name];
  const days = daysOf(row, start, end);
  if (!days || typeof value !== "string") return "";
  const ends = endInstant(row, start, end);
  if (placed.withTime && (ends !== undefined || days.from === days.to)) {
    const at = new Intl.DateTimeFormat(intl, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: placed.zone,
    });
    return fromTo(at, new Date(value), new Date(ends ?? value));
  }
  const day = new Intl.DateTimeFormat(intl, { dateStyle: "medium" });
  return fromTo(day, dayDate(days.from), dayDate(days.to));
}

/**
 * From one date to another, or the one there is: a database may keep an
 * "infinity", which is no day and which no range can be written with.
 */
function fromTo(format: Intl.DateTimeFormat, from: Date, to: Date): string {
  const [first, last] = [from, to].filter(
    (date) => !Number.isNaN(date.getTime()),
  );
  if (!first) return "";
  return last ? format.formatRange(first, last) : format.format(first);
}

/**
 * A row's end as the hours place it: by the clock of its start, the one they
 * run by, even where the end's own cell shows another zone's.
 */
export function endAlongHours(
  start: DayField,
  end: DayField | undefined,
): DayField | undefined {
  return start.withTime && end?.withTime ? { ...end, zone: start.zone } : end;
}

/** Minutes of a day, from the first drawn to the one it stops at. */
export type HourSpan = { from: number; until: number };

/**
 * The part of a day a row takes by the hour. Null for one that stands over
 * the hours: its field keeps none, it ends on a day without an hour, or it
 * lasts a day or more by the clock, which 23 hours are on one Sunday a year. A
 * row that ends at midnight takes its day to the end.
 */
function hoursOn(
  row: DatedRow,
  day: string,
  start: DayField,
  end: DayField | undefined,
): HourSpan | null {
  const value = row[start.name];
  const days = daysOf(row, start, end);
  if (!start.withTime || typeof value !== "string" || !days) return null;
  const ends = endInstant(row, start, end);
  if (!ends) {
    const at = minuteOf(value, start);
    return days.to > days.from ? null : { from: at, until: at };
  }
  if (end && minutesShown(value, start, ends, end) >= WHOLE_DAY) return null;
  return {
    from: day === days.from ? minuteOf(value, start) : 0,
    until:
      day === days.to && end ? minuteInDay(ends, end) || WHOLE_DAY : WHOLE_DAY,
  };
}

/** A row by the hour: where it stands, and beside how many others. */
export type PlacedRow<Row> = HourSpan & {
  row: Row;
  /** Its place among the rows of the same moment, from the left. */
  lane: number;
  /** How many share that moment. */
  lanes: number;
};

export type DayHours<Row> = {
  /** The rows named over the hours, in the order given. */
  whole: Row[];
  timed: PlacedRow<Row>[];
  /** Of the rows given, how many need no other mention. */
  drawn: number;
  /** The minutes its rows start at: not a night's, on its morning. */
  firsts: number[];
};

/** The rows a day has room for: over its hours, and side by side along them. */
export type DayRoom = { over: number; beside: number };

/**
 * The room of a day among as many. Three rows side by side in a week, eight
 * in a day alone: past that they would be too narrow to press. Over its hours
 * a day names a few, so that the hours stay in sight; a field of days has
 * none, and its rows take the page.
 */
export function dayRoom(days: number, withTime: boolean): DayRoom {
  return { over: withTime ? 3 : 50, beside: days > 1 ? 3 : 8 };
}

/**
 * A day's rows as its hours show them, those that share a moment side by
 * side. What the day has no room for is counted.
 */
export function dayHours<Row extends DatedRow>(
  rows: readonly Row[],
  day: string,
  start: DayField,
  end: DayField | undefined,
  room: DayRoom,
): DayHours<Row> {
  const whole: Row[] = [];
  const firsts: number[] = [];
  const spans: Array<HourSpan & { row: Row }> = [];
  for (const row of rows) {
    const span = hoursOn(row, day, start, end);
    const begins = dayOf(row[start.name], start) === day;
    if (span && begins) firsts.push(span.from);
    if (!span) whole.push(row);
    else {
      spans.push({
        row,
        from: Math.min(span.from, WHOLE_DAY - LEAST_DRAWN),
        until: Math.min(
          Math.max(span.until, span.from + LEAST_DRAWN),
          WHOLE_DAY,
        ),
      });
    }
  }
  spans.sort(
    (left, right) => left.from - right.from || right.until - left.until,
  );
  const timed: PlacedRow<Row>[] = [];
  let unplaced = 0;
  /** The rows that overlap, one after the other, and where each lane ends. */
  let together: PlacedRow<Row>[] = [];
  let lanes: number[] = [];
  const close = () => {
    for (const placed of together) placed.lanes = lanes.length;
    timed.push(...together);
    together = [];
    lanes = [];
  };
  for (const span of spans) {
    if (lanes.every((until) => until <= span.from)) close();
    const free = lanes.findIndex((until) => until <= span.from);
    const lane = free === -1 ? lanes.length : free;
    if (lane >= room.beside) {
      unplaced += 1;
      continue;
    }
    lanes[lane] = span.until;
    together.push({ ...span, lane, lanes: 0 });
  }
  close();
  const named = whole.slice(0, room.over);
  return {
    whole: named,
    timed,
    drawn: rows.length - (whole.length - named.length) - unplaced,
    firsts,
  };
}

/** The minute `down` pixels from midnight, never outside its day. */
function minuteAt(down: number): number {
  return Math.min(Math.max((down / HOUR_HEIGHT) * 60, 0), WHOLE_DAY - 1);
}

/**
 * The minute a row dropped `down` pixels from midnight starts at: the
 * nearest quarter, or the minute it already had when it is dropped at its
 * own height, on another day.
 */
export function landingMinute(down: number, had?: number): number {
  const minute = minuteAt(down);
  if (had !== undefined && Math.abs(minute - had) < DROP_STEP / 2) {
    return had;
  }
  return Math.min(
    Math.round(minute / DROP_STEP) * DROP_STEP,
    WHOLE_DAY - DROP_STEP,
  );
}

/**
 * The quarter of an hour `down` pixels from a day's midnight: the nearest,
 * the one before or the one after, never outside its day.
 */
export function quarterAt(
  day: string,
  down: number,
  kept: DayKept,
  to: "near" | "down" | "up" = "near",
): string {
  const round = { near: Math.round, down: Math.floor, up: Math.ceil }[to];
  const minute = Math.min(
    Math.max(round(((down / HOUR_HEIGHT) * 60) / DROP_STEP) * DROP_STEP, 0),
    WHOLE_DAY,
  );
  return minute === WHOLE_DAY
    ? instantAt(addDays(day, 1), 0, kept)
    : instantAt(day, minute, kept);
}

/**
 * An end drawn along the hours, a quarter after its start at least: the page
 * draws an hour that the night the clocks go forward does not have.
 */
export function endPast(starts: string, ends: string): string {
  return new Date(
    Math.max(Date.parse(ends), Date.parse(starts) + DROP_STEP * 60_000),
  ).toISOString();
}

/** The half-hour a day was pressed on, for the row added there. */
export function pressedMinute(down: number): number {
  return Math.floor(minuteAt(down) / LEAST_DRAWN) * LEAST_DRAWN;
}

/**
 * What is carried by its top: the row's start or, for the part of a night
 * that a morning draws, that morning's first minute.
 */
function carriedTop(
  starts: string,
  takenOn: string | undefined,
  start: DayField,
): string {
  const from = dayOf(starts, start);
  return takenOn !== undefined && from !== null && takenOn > from
    ? instantAt(takenOn, 0, start)
    : starts;
}

/** The minute a row carried over a day would be dropped at. */
export function landsAt(input: {
  row: DatedRow | undefined;
  takenOn?: string | undefined;
  down: number;
  start: DayField;
}): number {
  const { row, takenOn, down, start } = input;
  const starts = row?.[start.name];
  return landingMinute(
    down,
    typeof starts === "string"
      ? minuteOf(carriedTop(starts, takenOn, start), start)
      : undefined,
  );
}

/**
 * What a row dropped at a minute of a day writes: its start there, and its
 * end as far from it as it was. Null when nothing moves.
 */
export function droppedAtMinute(input: {
  row: DatedRow;
  day: string;
  /** The day whose hours it was taken on: a night is taken by its morning too. */
  takenOn?: string | undefined;
  /** Pixels from midnight to where the row's top is dropped. */
  down: number;
  start: DayField;
  /** The end the move writes too: not one the table works out. */
  end?: DayField | undefined;
}): Record<string, string> | null {
  const { row, day, takenOn, down, start, end } = input;
  const value = row[start.name];
  if (typeof value !== "string") {
    // One that only ends goes on ending there.
    const placed = end && onlyEnds(row, start, end) ? end : start;
    const at = instantAt(day, landingMinute(down), start);
    return { [placed.name]: placed.withTime ? at : day };
  }
  const from = dayOf(value, start) ?? day;
  const top = carriedTop(value, takenOn, start);
  const had = minuteOf(top, start);
  const minute = landingMinute(down, had);
  // Compared by the clock: the night it goes back, an hour is on the page
  // once and comes twice, and the row may be in the second.
  if (minute === had && day === dayOf(top, start)) return null;
  const by = Date.parse(instantAt(day, minute, start)) - Date.parse(top);
  if (by === 0) return null;
  const moved = (instant: string) =>
    new Date(Date.parse(instant) + by).toISOString();
  const starts = moved(value);
  const values = { [start.name]: starts };
  const ends = end ? row[end.name] : undefined;
  if (end && typeof ends === "string") {
    const days = daysBetween(from, dayOf(starts, start) ?? day);
    if (!end.withTime) values[end.name] = addDays(ends, days);
    // Some hours are kept as they last; days, by the clock they end at, the
    // week the clocks change too.
    else if (Date.parse(ends) - Date.parse(value) < WHOLE_DAY * 60_000) {
      values[end.name] = moved(ends);
    } else {
      const shift = minuteOf(starts, start) - minuteOf(value, start);
      const minutes = minuteOf(ends, end) + shift;
      const over = Math.floor(minutes / WHOLE_DAY);
      values[end.name] = instantAt(
        addDays(dayOf(ends, end) ?? day, days + over),
        minutes - over * WHOLE_DAY,
        end,
      );
    }
  }
  return values;
}

/**
 * How far down the hours open, in pixels: at eight in the morning, or at the
 * first row when one starts earlier, with a little of the hour before.
 */
export function openingHours(firsts: readonly number[]): number {
  return justAbove(Math.min(8 * 60, ...firsts));
}

/** Pixels down to a minute, with a little of the hour before it. */
function justAbove(minute: number): number {
  return Math.max(0, ((minute - LEAST_DRAWN) / 60) * HOUR_HEIGHT);
}

/**
 * How far down the hours are for a row that starts at `minute` to be read: where
 * they are, `down` with `room` pixels in sight, moved by what its first lines
 * lack there, or just above it where it starts out of sight. With `least`, they
 * move by what it lacks wherever it is.
 */
export function hoursShowing(
  minute: number,
  { down, room, least }: { down: number; room: number; least: boolean },
): number {
  const from = (minute / 60) * HOUR_HEIGHT;
  const until = ((minute + LEAST_DRAWN) / 60) * HOUR_HEIGHT;
  const unseen = until <= down || from >= down + room;
  if (unseen && !least) return justAbove(minute);
  return Math.min(from, Math.max(down, until - room));
}
