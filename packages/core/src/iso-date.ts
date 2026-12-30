import { z } from "zod";

/**
 * The zone an instant names: `Z`, or an offset of at most 15:59 either
 * way. RFC 3339 writes offsets up to 23:59, but PostgreSQL keeps none past
 * 15:59 and refuses the whole statement; no zone in use goes past 14:00.
 */
export const INSTANT_ZONE = "(?:Z|[+-](?:0\\d|1[0-5]):[0-5]\\d)$";

const KEPT_ZONE = new RegExp(INSTANT_ZONE);

const ISO_DATETIME = new RegExp(
  `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.(\\d{1,7}))?)?${INSTANT_ZONE}`,
);

/**
 * An instant as a request writes it, its zone said (RFC 3339), and one
 * the database keeps (`INSTANT_ZONE`).
 */
export const zonedInstantSchema = z.iso
  .datetime({ offset: true })
  .refine((value) => KEPT_ZONE.test(value));

/** The decimals of a second an instant keeps, unless its column says more. */
export const INSTANT_DIGITS = 6;

/**
 * The time of a day in UTC. `Date.UTC` reads the years 0 to 99 as 19xx,
 * so the year is set on its own.
 */
export function utcMillis(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

/** Whether a text is a calendar day that exists, written `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const date = new Date(utcMillis(year, month, day));
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Whether a text is an instant, with a zone the database keeps
 * (`INSTANT_ZONE`), whose day exists and whose year in UTC is one a field
 * takes: an offset can carry the last hours of the year 9999 into the next.
 */
export function isIsoDateTime(
  value: string,
  digits: number = INSTANT_DIGITS,
): boolean {
  const written = ISO_DATETIME.exec(value);
  if (!written || !isIsoDate(value.slice(0, 10))) return false;
  const fraction = written[1] ?? "";
  if (fraction.length > digits) return false;
  // The clock reads milliseconds: what follows them changes no year.
  const time = Date.parse(value.replace(`.${fraction}`, ""));
  if (!Number.isFinite(time)) return false;
  const year = new Date(time).getUTCFullYear();
  return year >= 1 && year <= 9_999;
}

/** The day `days` after this one, before it when negative. */
export function plusDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Months added as PostgreSQL adds them: a day past the month's end is its last. */
export function plusMonths(day: string, months: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  const target = new Date(
    utcMillis(date.getUTCFullYear(), date.getUTCMonth() + 1 + months, 1),
  );
  const last = new Date(
    utcMillis(target.getUTCFullYear(), target.getUTCMonth() + 2, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), last));
  return target.toISOString().slice(0, 10);
}

/**
 * Calendar days in `YYYY-MM-DD` order. Zero-padded, so the text order is
 * the calendar order.
 */
export function compareIsoDates(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Instants by the moment they name. Offsets do not sort as text:
 * `12:00-05:00` is later than `12:00Z`.
 */
export function compareInstants(left: string, right: string): number {
  return Date.parse(left) - Date.parse(right);
}

/** What writes a zone's days: one is slow to make, and a page asks a lot. */
const DAY_FORMATS = new Map<string, Intl.DateTimeFormat>();

/** The day an instant falls on in the zone `timeZone`, as `YYYY-MM-DD`. */
export function dayInZone(instant: Date, timeZone: string): string {
  let format = DAY_FORMATS.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    if (DAY_FORMATS.size >= 64) DAY_FORMATS.clear();
    DAY_FORMATS.set(timeZone, format);
  }
  // A year before 1000 is written without its zeros.
  return format.format(instant).padStart(10, "0");
}
