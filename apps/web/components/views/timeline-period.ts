import { dayKept, daysIntoWeek, type WeekStart } from "@tableurdb/core";
import { addDays, dayDate, daysBetween, isoDay, localDay } from "./view-days";

/** Months one period shows at each scale: a month, a quarter, a year. */
const MONTHS = { day: 1, week: 3, month: 12 };
/** Days it shows at the scale of the weeks, and how many a step moves. */
const WEEKS = 28;
const WEEKS_STEP = 14;

export type TimelineScale = keyof typeof MONTHS | "weeks";

/** The scale a view keeps, or a quarter when what it keeps is unknown. */
export function timelineScale(value: unknown): TimelineScale {
  return value === "weeks" || value === "day" || value === "month"
    ? value
    : "week";
}

function dayLater(date: Date, days: number): Date {
  return localDay(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function monthIndex(date: Date): number {
  return date.getFullYear() * 12 + date.getMonth();
}

function fromIndex(index: number): Date {
  return localDay(Math.floor(index / 12), ((index % 12) + 12) % 12, 1);
}

type TimelinePeriod = {
  /** The first day shown. */
  first: Date;
  /** The last one. */
  last: Date;
  /** The first and last days shown, as ISO dates. */
  from: string;
  to: string;
  /** Days shown. */
  days: number;
};

/** The days from one to another, cut to those a field may keep. */
function periodOf(begins: Date, ends: Date): TimelinePeriod {
  const from = dayKept(isoDay(begins));
  const to = dayKept(isoDay(ends));
  return {
    first: dayDate(from),
    last: dayDate(to),
    from,
    to,
    days: daysBetween(from, to) + 1,
  };
}

/**
 * The period that holds `focus` at this scale: its month, its quarter, its
 * year, or the four weeks that begin with its own, which no end of a month
 * cuts. Changing the scale keeps the same moment in view.
 */
export function timelinePeriod(
  focus: Date,
  scale: TimelineScale,
  weekStart: WeekStart,
): TimelinePeriod {
  if (scale === "weeks") {
    const first = dayLater(focus, -daysIntoWeek(focus.getDay(), weekStart));
    return periodOf(first, dayLater(first, WEEKS - 1));
  }
  const months = MONTHS[scale];
  const index = monthIndex(focus);
  const start = index - (((index % months) + months) % months);
  return periodOf(fromIndex(start), dayLater(fromIndex(start + months), -1));
}

/**
 * The moment another scale opens on: today where the period shown holds it.
 * From November, four weeks begin with the current one, not with that of the
 * first.
 */
export function momentShown(
  period: Pick<TimelinePeriod, "first" | "last">,
  focus: Date,
  today: Date,
): Date {
  return period.first <= today && today <= period.last ? today : focus;
}

/**
 * Pixels a day takes: the scale's own, or more when the whole period is
 * narrower than the axis that shows it. At a wide screen's width a
 * quarter left the right fifth of the axis empty; stretched, it fills it,
 * and a drag reads the same width as the bars it moves. Cut to a
 * hundredth of a pixel: the sheet comes within a pixel of the axis's edge
 * and never passes it, which would scroll it sideways.
 */
export function dayWidth(input: {
  /** The scale's own width of a day, the least it takes. */
  least: number;
  /** Days of the period. */
  days: number;
  /** Pixels of the axis that show at once; 0 before it is measured. */
  shown: number;
}): number {
  if (input.days <= 0) return input.least;
  const fitted = Math.floor((input.shown / input.days) * 100) / 100;
  return Math.max(input.least, fitted);
}

/**
 * How far along its axis a period opens, in pixels: today a third of the
 * way into what shows, when the period holds it, so that what is under
 * way and what comes next are both there; at its first day otherwise. A
 * year is wider than the page: opened at January, its bars of the autumn
 * were out of sight and the timeline looked empty.
 */
export function openingScroll(input: {
  /** Days from the period's first day to today; null outside the period. */
  today: number | null;
  /** Pixels a day takes at the scale shown. */
  perDay: number;
  /** Pixels of the axis that show at once. */
  shown: number;
}): number {
  if (input.today === null) return 0;
  return Math.max(0, Math.round(input.today * input.perDay - input.shown / 3));
}

/**
 * Whether a bar this wide has room for its row's name. A bar too short
 * for it showed the first letter cut in two; the name is beside it, at
 * the head of its line.
 */
export function barHoldsName(width: number): boolean {
  return width >= 56;
}

/**
 * The width a bar is opened by: its own, and never less than the least
 * a pointer's target may be (24 pixels). A day's bar is drawn four
 * pixels wide at the scale of a year: drawn so, it is still found.
 */
export function barTarget(width: number): number {
  return Math.max(width, 24);
}

/**
 * The width of the column of names at the left of the axis. On a narrow
 * screen the wide one left the axis less than half of the page.
 */
export function namesWidth(narrow: boolean): number {
  return narrow ? 128 : 224;
}

/** The day drawn `across` pixels from the start of a period, never past it. */
export function dayAcross(
  across: number,
  perDay: number,
  period: Pick<TimelinePeriod, "from" | "days">,
): { index: number; day: string } {
  const index = Math.min(
    Math.max(Math.floor(across / perDay), 0),
    period.days - 1,
  );
  return { index, day: addDays(period.from, index) };
}

/**
 * The same month of the period before (`-1`) or after (`1`) this one: a finer
 * scale chosen afterwards shows the moment one had come from, not January.
 * Four weeks move by two, so that half of what one read stays in view.
 */
export function shiftPeriod(
  focus: Date,
  scale: TimelineScale,
  step: -1 | 1,
): Date {
  const moment =
    scale === "weeks"
      ? dayLater(focus, step * WEEKS_STEP)
      : fromIndex(monthIndex(focus) + step * MONTHS[scale]);
  return dayDate(dayKept(isoDay(moment)));
}
