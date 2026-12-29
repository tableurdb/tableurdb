/**
 * Whether a date moved by a whole amount of a unit stays in the years 1 to
 * 9999, asked before the engine makes the sum: PostgreSQL, SQL Server and
 * Oracle raise past their calendar, and one row would refuse the read of
 * all, where MySQL and MariaDB answer a blank (ADR 0036). Each dialect gives
 * the parts of the date in its own words (`SqlDialect.addUnit`).
 */
import type { TimeUnit } from "./dialect";

/**
 * The calendar's last day. A source writes it for "never", and the first day
 * for "always" or "nothing yet": neither is rare, and a sum or a zone that
 * passes them raises, for one row and the whole page with it.
 */
export const LAST_DAY = "9999-12-31";

/** The first and the last instant of the years 1 to 9999. */
const CALENDAR_ENDS = {
  first: "0001-01-01 00:00:00",
  end: `${LAST_DAY} 23:59:59.999999`,
} as const;

/**
 * The first day of a date's week, `first`, for a week that starts `shift` days
 * before Monday. The calendar opens on a Monday: the week it opens in then
 * starts on that very day, for one of a day or two before is out of it.
 */
export function weekFrom(
  date: string,
  first: string,
  shift: number,
  day: (text: string) => string,
): string {
  if (shift === 0) return first;
  const opening = day("0001-01-01");
  return `(case when ${date} between ${opening} and ${day(`0001-01-0${String(7 - shift)}`)} then ${opening} else ${first} end)`;
}

/** The whole seconds of each unit whose length never changes. */
const SECONDS = {
  week: 604_800,
  day: 86_400,
  hour: 3600,
  minute: 60,
  second: 1,
} as const;

/** The days from the first of the year 1 to the last of 9999. */
const CALENDAR_LENGTH = 3_652_059;

/**
 * `year` and `month` are those of the date; `seconds` the whole seconds
 * from the first of the year 1 to it, and `amount` a number the engine
 * multiplies by a week's without overflow. `days` is how many the engine
 * counts in those years, where it is not the others' number.
 */
export function staysInCalendar(
  parts: { year: string; month: string; seconds: string },
  amount: string,
  unit: TimeUnit,
  days = CALENDAR_LENGTH,
): string {
  switch (unit) {
    case "year":
      return `${parts.year} + ${amount} between 1 and 9999`;
    case "month":
      return `${parts.year} * 12 + ${parts.month} + ${amount} between 13 and 120000`;
    default:
      return `${parts.seconds} + ${amount} * ${String(SECONDS[unit])} between 0 and ${String(days * SECONDS.day - 1)}`;
  }
}

/** Where a clock stops: `at` for whatever is `before` an instant, or `after` it. */
type Stops = {
  early?: { before: string; at: string };
  late?: { after: string; at: string };
};

/** No zone is further from UTC, for a read that does not say which it is. */
export const FURTHEST = { west: -12 * 3600, east: 14 * 3600 };

/**
 * Where a clock must stop instead of leaving the years 1 to 9999: moved by
 * `early` seconds in the year 1, or by `late` in the year 9999, it passes an
 * end one way only, or never.
 */
export function stopsAtTheEnds(early: number, late: number): Stops {
  const { first, end } = CALENDAR_ENDS;
  return {
    ...(early < 0
      ? { early: { before: secondsBefore(first, early), at: first } }
      : {}),
    ...(late > 0 ? { late: { after: secondsBefore(end, late), at: end } } : {}),
  };
}

/** Those stops as the first arms of a CASE, `at` an instant in SQL. */
export function stopArms(
  { early, late }: Stops,
  value: string,
  at: (instant: string) => string,
): string {
  return [
    early ? `when ${value} < ${at(early.before)} then ${at(early.at)} ` : "",
    late ? `when ${value} > ${at(late.after)} then ${at(late.at)} ` : "",
  ].join("");
}

/** Whether a date written `YYYY-MM-DD …` is on neither end's last two days. */
export function awayFromTheEnds(date: string): boolean {
  return date >= "0001-01-03" && date < "9999-12-30";
}

/** The clock `seconds` before `instant`, its microseconds kept. */
function secondsBefore(instant: string, seconds: number): string {
  const [whole = "", fraction] = instant.split(".");
  const at = Date.parse(`${whole.replace(" ", "T")}Z`) - seconds * 1000;
  const text = new Date(at).toISOString().slice(0, 19).replace("T", " ");
  return fraction === undefined ? text : `${text}.${fraction}`;
}
