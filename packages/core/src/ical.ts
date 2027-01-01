/**
 * An iCalendar document (RFC 5545) of a calendar view's rows, as a
 * calendar application subscribes to it: one VEVENT per row.
 */
import type { Place } from "./cell-values";
import { dayInZone, plusDays } from "./iso-date";
import { instantAtWall } from "./typed-text";

/** A day (`2026-02-28`), or an instant (ISO 8601 with its zone). */
export type CalendarMoment = { date: string } | { instant: string };

export type CalendarEvent = {
  /** Stable across reads, so applications update an event in place. */
  uid: string;
  summary: string;
  start: CalendarMoment;
  end?: CalendarMoment;
  url?: string;
  /** Where it is, in words. */
  location?: string | undefined;
  /** The same, on the globe. */
  place?: Place | undefined;
  description?: string | undefined;
};

const HOUR = 3_600_000;

/** Escapes TEXT: backslash, semicolon, comma, and line breaks. */
export function escapeICalText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** The octets UTF-8 takes for one character. */
function octetsOf(char: string): number {
  const point = char.codePointAt(0) ?? 0;
  if (point < 0x80) return 1;
  if (point < 0x800) return 2;
  return point < 0x10000 ? 3 : 4;
}

/**
 * Folds a content line at 75 octets, continuation lines starting with a
 * space, never inside a UTF-8 character.
 */
export function foldICalLine(line: string): string {
  const parts: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const bytes = octetsOf(char);
    // The first line holds 75 octets; the others 74, after their space.
    if (size + bytes > (parts.length === 0 ? 75 : 74)) {
      parts.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

/**
 * The last moment a calendar can write: its years have four digits. Many
 * databases keep the last day of 9999 for "no end", and the day after it,
 * where such an event ends, has five.
 */
const LAST = new Date("9999-12-31T23:59:59Z");

/** The day after the last one comes with a sign and two more digits. */
function day(date: string): string {
  const written = date.startsWith("+") ? LAST.toISOString() : date;
  return written.slice(0, 10).replace(/-/g, "");
}

function utc(instant: Date): string {
  const held = instant > LAST ? LAST : instant;
  return `${held.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

function moment(
  name: "DTSTART" | "DTEND",
  value: CalendarMoment,
): string | undefined {
  if ("date" in value) return `${name};VALUE=DATE:${day(value.date)}`;
  const instant = new Date(value.instant);
  return Number.isNaN(instant.getTime())
    ? undefined
    : `${name}:${utc(instant)}`;
}

/**
 * The last day of a row of whole days, each kept at midnight by the clock of
 * its field: a calendar draws that day too. Undefined for any other row.
 */
function lastWholeDay(
  start: string,
  end: string,
  zones: { start: string; end: string },
): string | undefined {
  const [from, to] = [new Date(start), new Date(end)];
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return undefined;
  }
  const first = dayInZone(from, zones.start);
  const last = dayInZone(to, zones.end);
  return first < last &&
    from.getTime() === startOfDay(first, zones.start) &&
    to.getTime() === startOfDay(last, zones.end)
    ? last
    : undefined;
}

/** The instant a day begins at in a zone; not a number for no day. */
function startOfDay(date: string, zone: string, later = 0): number {
  const midnight = Date.parse(`${date}T00:00:00Z`) + later * 24 * HOUR;
  return Number.isNaN(midnight) ? midnight : instantAtWall(midnight, zone);
}

/**
 * An end said the way its start is, as an event's two must be: for one that
 * starts on a day, the day the end falls on; for one that starts at a time,
 * the last moment of the end's day, where that end is a day or the last of
 * whole days kept at midnight.
 */
export function endLikeStart(
  start: CalendarMoment,
  end: CalendarMoment,
  zones: { start: string; end: string },
): CalendarMoment | undefined {
  if ("date" in start) {
    if ("date" in end) return end;
    const instant = new Date(end.instant);
    return Number.isNaN(instant.getTime())
      ? undefined
      : { date: dayInZone(instant, zones.end) };
  }
  const last =
    "date" in end ? end.date : lastWholeDay(start.instant, end.instant, zones);
  if (last === undefined) return end;
  const until = startOfDay(last, "date" in end ? zones.start : zones.end, 1);
  return Number.isNaN(until)
    ? undefined
    : { instant: new Date(until).toISOString() };
}

/**
 * The end an event shows: a day's ends the day after (DTEND is exclusive),
 * a time's an hour later, unless the row gives its own of the same kind.
 */
function endOf(event: CalendarEvent): CalendarMoment | undefined {
  const { start, end } = event;
  if ("date" in start) {
    const last =
      end && "date" in end && end.date >= start.date ? end.date : start.date;
    return { date: plusDays(last.slice(0, 10), 1) };
  }
  const from = new Date(start.instant).getTime();
  if (Number.isNaN(from)) return undefined;
  if (end && "instant" in end && new Date(end.instant).getTime() > from) {
    return end;
  }
  return { instant: new Date(from + HOUR).toISOString() };
}

/** What a line of a date says, past its name. */
function said(line: string): string {
  return line.slice(line.indexOf(":") + 1);
}

/** The document: CRLF line ends, lines folded, every text escaped. */
export function buildICalendar(input: {
  name: string;
  events: readonly CalendarEvent[];
  now: Date;
}): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TableurDB//Calendar feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeICalText(input.name)}`,
    // How often to read it again, by its standard name (RFC 7986) and by the
    // one read before it.
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];
  const stamp = utc(input.now);
  for (const event of input.events) {
    const start = moment("DTSTART", event.start);
    const until = endOf(event);
    const end = until && moment("DTEND", until);
    if (!start || !end) continue;
    lines.push(
      "BEGIN:VEVENT",
      `UID:${escapeICalText(event.uid)}`,
      `DTSTAMP:${stamp}`,
      start,
      // One of the last day there is goes without: it is of that day alone.
      ...(said(end) > said(start) ? [end] : []),
      `SUMMARY:${escapeICalText(event.summary)}`,
      ...(event.location ? [`LOCATION:${escapeICalText(event.location)}`] : []),
      ...(event.place
        ? [
            `GEO:${String(event.place.latitude)};${String(event.place.longitude)}`,
          ]
        : []),
      ...(event.description
        ? [`DESCRIPTION:${escapeICalText(event.description)}`]
        : []),
      ...(event.url ? [`URL:${event.url}`] : []),
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(foldICalLine).join("\r\n")}\r\n`;
}
