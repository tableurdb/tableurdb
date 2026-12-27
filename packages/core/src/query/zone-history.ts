/**
 * A zone's offsets from UTC where MySQL and MariaDB cannot say them (ADR
 * 0187). CONVERT_TZ leaves a value as it is once it falls outside the range
 * of TIMESTAMP, before 1970 on both and after 2038 on MariaDB, even between
 * two fixed offsets; and MySQL's own zone tables end in 2037, so it reads
 * no summer time after. Outside the span it converts, an instant's offset
 * comes from this process's IANA data, read once a zone.
 */
import { isTimeZone } from "../field-config";
import { currentZone, earlierZone } from "../time-zones";

/** The span CONVERT_TZ converts on every version, in UTC as in any wall clock. */
export const CONVERTED_SPAN = {
  from: "1970-01-02 00:00:00",
  until: "2038-01-01 00:00:00",
} as const;

const SPAN_FROM = Date.UTC(1970, 0, 2);
const SPAN_UNTIL = Date.UTC(2038, 0, 1);
/** Before 1800 no zone had left its local mean time; after 2100, 2100's rules hold. */
const HISTORY_FROM = Date.UTC(1800, 0, 1);
const HISTORY_UNTIL = Date.UTC(2101, 0, 1);
const DAY = 86_400_000;
/**
 * How far apart the offsets are read before a shift is looked for between
 * two readings: a stay at one offset shorter than this could be missed. The
 * shortest in the IANA data of 2026 lasts 167 hours (Gaza, October 2040);
 * two days read every zone's history as one day does, in half the time.
 */
const STEP = 2 * DAY;
/** The six numbers of a wall clock, whatever ICU writes between them. */
const WALL_CLOCK = /^(\d+)\D+(\d+)\D+(\d+)\D+(\d+)\D+(\d+)\D+(\d+)/;

/** Where every history starts, in UTC as in any wall clock. */
export const HISTORY_ORIGIN = "1800-01-01 00:00:00";

/** Whole seconds from `HISTORY_ORIGIN` to `at` (UTC, in milliseconds). */
export function historySeconds(at: number): number {
  return Math.floor((at - HISTORY_FROM) / 1000);
}

/** From `at` (UTC, in milliseconds), the zone is `offset` seconds east of UTC. */
type ZoneShift = { at: number; offset: number };

/** A zone's offset before its first shift, then each shift outside the span. */
export type ZoneHistory = { first: number; shifts: readonly ZoneShift[] };

const histories = new Map<string, ZoneHistory>();

function offsetReader(zone: string): (at: number) => number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  // A zone's history reads some 55,000 instants: `format` and a pattern
  // cost a third of what `formatToParts` does.
  return (at) => {
    const clock = WALL_CLOCK.exec(format.format(at));
    if (!clock) throw new Error(`No wall clock read in ${zone}`);
    const field = (index: number) => Number(clock[index]);
    // en-US writes the month, the day, then the year.
    const wall = Date.UTC(
      field(3),
      field(1) - 1,
      field(2),
      field(4),
      field(5),
      field(6),
    );
    return Math.round((wall - Math.floor(at / 1000) * 1000) / 1000);
  };
}

/** The shifts between `from` and `until`, each to the second. */
function shiftsBetween(
  offsetAt: (at: number) => number,
  from: number,
  until: number,
): ZoneShift[] {
  const shifts: ZoneShift[] = [];
  let before = offsetAt(from);
  for (let start = from; start < until;) {
    const end = Math.min(start + STEP, until);
    const offset = offsetAt(end);
    if (offset !== before) {
      let low = start;
      let high = end;
      while (high - low > 1000) {
        const middle = Math.floor((low + high) / 2000) * 1000;
        if (offsetAt(middle) === before) low = middle;
        else high = middle;
      }
      shifts.push({ at: high, offset });
      before = offset;
    }
    start = end;
  }
  return shifts;
}

/**
 * The offsets of `zone` outside the span CONVERT_TZ converts, or undefined
 * for a name that is not a zone. Inside the span they are left to the
 * engine, whose zone tables the rest of its reads use.
 */
export function zoneHistory(zone: string): ZoneHistory | undefined {
  const known = histories.get(zone);
  if (known) return known;
  if (!isTimeZone(zone)) return undefined;
  const offsetAt = offsetReader(zone);
  const history: ZoneHistory = {
    first: offsetAt(HISTORY_FROM),
    shifts: [
      ...shiftsBetween(offsetAt, HISTORY_FROM, SPAN_FROM + DAY),
      // Where the span ends, the zone's offset there, then its shifts.
      { at: SPAN_UNTIL - DAY, offset: offsetAt(SPAN_UNTIL - DAY) },
      ...shiftsBetween(offsetAt, SPAN_UNTIL - DAY, HISTORY_UNTIL),
    ],
  };
  histories.set(zone, history);
  return history;
}

/**
 * A CONVERT_TZ written by `through` with the zone as SQL names it. A
 * server's zone tables are often those of its install: one that does not
 * know a zone's new name answers nothing, and is then asked by the one it
 * had. `named` is the SQL of the name, its literal unless it is bound.
 */
export function throughZone(
  zone: string,
  through: (named: string) => string,
  named?: string,
): string {
  const asked = through(named ?? `'${currentZone(zone)}'`);
  const earlier = earlierZone(zone);
  return earlier === undefined
    ? asked
    : `coalesce(${asked}, ${through(`'${earlier}'`)})`;
}

/** The offset `history` gives at the instant `at` (UTC, in milliseconds). */
export function offsetAt(history: ZoneHistory, at: number): number {
  let offset = history.first;
  for (const shift of history.shifts) {
    if (shift.at > at) break;
    offset = shift.offset;
  }
  return offset;
}

/** Whether CONVERT_TZ converts the instant `at` (UTC, in milliseconds). */
export function insideConvertedSpan(at: number): boolean {
  return at >= SPAN_FROM && at < SPAN_UNTIL;
}

type ZoneEnds = { first: number; last: number };

const ends = new Map<string, ZoneEnds>();

/**
 * The offsets of `zone` at both ends of the calendar, in seconds east of
 * UTC: its local mean time in the year 1, and today's rules in 9999.
 */
export function zoneEnds(zone: string): ZoneEnds {
  const known = ends.get(zone);
  if (known) return known;
  const offsetAt = offsetReader(zone);
  const found = {
    first: offsetAt(HISTORY_FROM),
    last: offsetAt(HISTORY_UNTIL),
  };
  ends.set(zone, found);
  return found;
}

const reaches = new Map<string, { west: number; east: number }>();

/**
 * How far from UTC `zone` is at a turn of the year, in seconds, at its
 * furthest since 1970: what a server that keeps recent rules alone (SQL
 * Server's are those of Windows) may count at both ends of the calendar.
 */
export function zoneReach(zone: string): { west: number; east: number } {
  const known = reaches.get(zone);
  if (known) return known;
  const offsetAt = offsetReader(zone);
  const reach = { west: 0, east: 0 };
  for (let year = 1970; year <= 2030; year += 1) {
    const offset = offsetAt(Date.UTC(year, 0, 1));
    reach.west = Math.min(reach.west, offset);
    reach.east = Math.max(reach.east, offset);
  }
  reaches.set(zone, reach);
  return reach;
}
