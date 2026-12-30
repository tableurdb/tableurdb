/**
 * A figure of a period beside the one before (ADR 0296): the days each covers,
 * and what keeps a table's rows to them. The present one goes as far as today,
 * and the earlier as far as the same day of its own: a month begun is never
 * set beside a whole one. The server reads both figures from here, and the
 * page the rows behind either.
 */
import { chosenCondition, type PeriodChoice } from "./dashboard-filters";
import type { ChartPeriod } from "./dashboards";
import {
  calendarPeriod,
  type FilterCondition,
  type FilterGroup,
  type FilterKind,
  MAX_FILTER_DAYS,
} from "./filter";
import { dayRange, startOf } from "./filter-eval";
import { dayInZone, isIsoDate, plusDays, plusMonths } from "./iso-date";
import { instantAtWall, wallMillis } from "./typed-text";
import type { WeekStart } from "./week";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** What a figure's period is compared with. */
export const COMPARED_WITH = ["before", "year_before"] as const;
export type ComparedWith = (typeof COMPARED_WITH)[number];

/** Days, both within; one that is absent leaves its end open. */
export type DaysCovered = { from?: string; until?: string };

export type PeriodCovered = {
  days: DaysCovered;
  /** It stops at the hour it is now, on its last day. */
  toTheHour: boolean;
  filter: FilterGroup;
};

/** A period, whole, and what it is moved by to find the one before. */
type Span = {
  from: string;
  until: string;
  unit: ChartPeriod | "days";
};

const MONTHS_OF = { month: 1, quarter: 3, year: 12 } as const;

function spanAround(
  today: string,
  period: ChartPeriod,
  weekStart: WeekStart | undefined,
): Span {
  if (period === "day") return { from: today, until: today, unit: period };
  if (period === "week") {
    const from = startOf(today, "week", weekStart);
    return { from, until: plusDays(from, 6), unit: period };
  }
  const month = startOf(today, "month", weekStart);
  const into = (Number(today.slice(5, 7)) - 1) % MONTHS_OF[period];
  const from = plusMonths(month, -into);
  return {
    from,
    until: plusDays(plusMonths(from, MONTHS_OF[period]), -1),
    unit: period,
  };
}

/** The first day a period chosen by its name covers, and the last. */
export function periodDays(
  field: { name: string; kind: FilterKind },
  choice: PeriodChoice,
  today: string,
  weekStart: WeekStart | undefined,
): { from: string; until: string } | undefined {
  const named = chosenCondition({ ...field, fieldType: field.kind }, choice);
  const days =
    named && dayRange(named.value, named.op === "is_within", today, weekStart);
  return days && { from: days.start, until: plusDays(days.end, -1) };
}

/** The days a reader chose; one with no first day has none before it. */
function spanChosen(
  field: { name: string; kind: FilterKind },
  choice: PeriodChoice,
  today: string,
  weekStart: WeekStart | undefined,
): Span | { unit: null; days: DaysCovered } | undefined {
  if (!("period" in choice)) {
    const { from, until = today } = choice;
    // From no day on, or from one still to come: how long is not said.
    return from === undefined || until < from
      ? { unit: null, days: choice }
      : { from, until, unit: "days" };
  }
  const days = periodDays(field, choice, today, weekStart);
  if (!days) return undefined;
  const [unit] = calendarPeriod(choice.period) ?? [
    choice.period.startsWith("past_") ? ("days" as const) : ("day" as const),
  ];
  return { ...days, unit };
}

const daysBetween = (from: string, until: string) =>
  Math.round((Date.parse(until) - Date.parse(from)) / DAY_MS);

/** How far back what a period is compared with is: so many days, or months. */
function wayBack(
  { from, until, unit }: Span,
  against: ComparedWith,
): { days: number } | { months: number } {
  const short = unit === "day" || unit === "week";
  if (against === "year_before") {
    // The same day of the week, for what is counted by the day or the week.
    return short ? { days: 364 } : { months: 12 };
  }
  if (short) return { days: unit === "day" ? 1 : 7 };
  if (unit === "days") return { days: daysBetween(from, until) + 1 };
  return { months: MONTHS_OF[unit] };
}

/** Whether a day moved back is that day: a shorter month may lack it. */
const onItsDay = (back: { days: number } | object, day: string, then: string) =>
  "days" in back || then.slice(8) === day.slice(8);

/** None past the calendar's ends: what lies there has no day to say. */
function coveredBefore(
  field: { name: string },
  from: string,
  until: string,
  hour?: FilterCondition["value"],
): PeriodCovered | null {
  return isIsoDate(from) && isIsoDate(until)
    ? covered(field, { from, until }, hour)
    : null;
}

function covered(
  field: { name: string },
  days: DaysCovered,
  hour?: FilterCondition["value"],
): PeriodCovered {
  const { name: column } = field;
  return {
    days,
    toTheHour: hour !== undefined,
    filter: {
      conjunction: "and",
      conditions: [
        {
          column,
          op: "is_between",
          value: [days.from ?? "", days.until ?? ""],
        },
        ...(hour === undefined
          ? []
          : [{ column, op: "is_before" as const, value: hour }]),
      ],
    },
  };
}

/**
 * The period a figure is of, by the date in `field`, and the one it is
 * compared with. What the reader chose of that date in the dashboard's filters
 * takes the place of the widget's own period: `own` says whether it is one of
 * the same length, a month for a month. Undefined where the field holds no
 * date.
 */
export function periodsCompared(
  settings: { period: ChartPeriod; against?: ComparedWith | undefined },
  field:
    { name: string; kind: FilterKind; zone?: string | undefined } | undefined,
  chosen: PeriodChoice | undefined,
  at: { now: Date; timeZone: string; weekStart: WeekStart | undefined },
):
  | { now: PeriodCovered; before: PeriodCovered | null; own: boolean }
  | undefined {
  if (field?.kind !== "date" && field?.kind !== "datetime") return undefined;
  // Its days are those its cells show: its own zone's, else the reader's. One
  // of days has none, though its settings may keep that of when it had hours.
  const zone = (field.kind === "datetime" && field.zone) || at.timeZone;
  const today = dayInZone(at.now, zone);
  const span =
    (chosen && spanChosen(field, chosen, today, at.weekStart)) ??
    spanAround(today, settings.period, at.weekStart);
  if (span.unit === null) {
    return { now: covered(field, span.days), before: null, own: false };
  }
  const own = span.unit === settings.period;
  const back = wayBack(span, settings.against ?? "before");
  const earlier = (day: string) =>
    "days" in back ? plusDays(day, -back.days) : plusMonths(day, -back.months);
  const from = earlier(span.from);
  const begun = span.from <= today && today <= span.until;
  if (!begun) {
    // The day before what follows it: February whole beside March whole. What
    // follows it may be a day that month has not, the 29th: its last, then.
    const next = plusDays(span.until, 1);
    const then = earlier(next);
    return {
      now: covered(field, { from: span.from, until: span.until }),
      before: coveredBefore(
        field,
        from,
        onItsDay(back, next, then) ? plusDays(then, -1) : then,
      ),
      own,
    };
  }
  const until = earlier(today);
  const clock = field.kind === "datetime";
  // The 31st beside a month of 30 days: its last day, whole.
  const cut = onItsDay(back, today, until);
  const wall =
    wallMillis(at.now.getTime(), zone) - daysBetween(until, today) * DAY_MS;
  const hours = Math.round(
    (at.now.getTime() - instantAtWall(wall, zone)) / HOUR_MS,
  );
  return {
    now: covered(
      field,
      { from: span.from, until: today },
      clock ? { mode: "now" } : undefined,
    ),
    before: coveredBefore(
      field,
      from,
      until,
      clock && cut && hours <= MAX_FILTER_DAYS
        ? { mode: "hours_ago", hours }
        : undefined,
    ),
    own,
  };
}
