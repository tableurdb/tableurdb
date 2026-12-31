/**
 * A filter read in the application: over a form's answers, which are not
 * rows yet, and over the rows a page holds, for a view's colour rules. It
 * means what the compiled filter means (`query/filter-sql.ts`): the same
 * operators, a blank value leaving a condition out, `me`, and days where
 * the field's cells show them: its own time zone, else the reader's.
 */
import { ownValue } from "./own-value";
import {
  OPERATORS_BY_KIND,
  attributeOf,
  calendarPeriod,
  clockSpan,
  filterNumber,
  isFilterGroup,
  type ClockSpan,
  type DateFilterValue,
  type FilterCondition,
  type FilterGroup,
  type FilterKind,
  type FilterValue,
} from "./filter";
import { compareDecimals, numberToDecimal } from "./decimal";
import { dayInZone, isIsoDate, plusDays, plusMonths } from "./iso-date";
import { readInstantText, readNumberText } from "./typed-text";
import { daysIntoWeek, type WeekStart } from "./week";

export type FilterEvalContext = {
  /** The kind of each field the filter may name. */
  kinds: ReadonlyMap<string, FilterKind>;
  /** The reader's time zone, for relative dates and a time's day. */
  timeZone: string;
  /** The zone of each date and time field that keeps its own. */
  zones?: ReadonlyMap<string, string>;
  /** The reader's id, for `me` on a field of people. */
  me?: string;
  /** The day a week starts on: Monday where none is said (ADR 0275). */
  weekStart: WeekStart | undefined;
  /** The computed fields among them whose values are people's keys. */
  people?: ReadonlySet<string>;
  /** Now, for tests; the clock otherwise. */
  now?: Date;
};

/** What an evaluation reads of the fields: their kinds, and their own zones. */
export function filterFields(
  columns: Iterable<{
    name: string;
    kind: FilterKind;
    ownZone?: string | undefined;
  }>,
): Pick<Required<FilterEvalContext>, "kinds" | "zones"> {
  const kinds = new Map<string, FilterKind>();
  const zones = new Map<string, string>();
  for (const { name, kind, ownZone } of columns) {
    kinds.set(name, kind);
    if (ownZone !== undefined) zones.set(name, ownZone);
  }
  return { kinds, zones };
}

/**
 * Whether `values` pass `group`: null when no condition applies (each is
 * blank, or names a field the context does not know, or an operator its
 * kind does not take), which constrains nothing.
 */
export function evaluateFilter(
  group: FilterGroup,
  values: Readonly<Record<string, unknown>>,
  context: FilterEvalContext,
): boolean | null {
  const results = group.conditions
    .map((node) =>
      isFilterGroup(node)
        ? evaluateFilter(node, values, context)
        : evaluateCondition(node, values, context),
    )
    .filter((result): result is boolean => result !== null);
  if (results.length === 0) return null;
  return group.conjunction === "and"
    ? results.every(Boolean)
    : results.some(Boolean);
}

/**
 * Whether `group` keeps out every row that holds `value` in `column`,
 * whatever its other fields hold: a board draws no column for such a value.
 * What it says of another field, or of the reader's attributes, is not known
 * here, and settles nothing.
 */
export function filterKeepsOut(
  group: FilterGroup,
  column: string,
  value: unknown,
  context: FilterEvalContext,
): boolean {
  const settled = (node: FilterGroup): boolean | null | "open" => {
    const results = node.conditions
      .map((part) => {
        if (isFilterGroup(part)) return settled(part);
        if (part.column !== column || attributeOf(part.value) !== undefined)
          return "open";
        return evaluateCondition(part, { [column]: value }, context);
      })
      .filter((result) => result !== null);
    if (results.length === 0) return null;
    const ends = node.conjunction === "or";
    if (results.includes(ends)) return ends;
    return results.includes("open") ? "open" : !ends;
  };
  return settled(group) === false;
}

/**
 * Whether a condition says something of its field as it is now: it has a
 * value, and an operator that the field's kind takes. One that does not is
 * left out of its filter, which then says less than was written.
 */
export function conditionApplies(
  condition: FilterCondition,
  context: FilterEvalContext,
): boolean {
  return evaluateCondition(condition, {}, context) !== null;
}

/** One condition: null when it cannot apply, as the compiler leaves it out. */
function evaluateCondition(
  condition: FilterCondition,
  values: Readonly<Record<string, unknown>>,
  context: FilterEvalContext,
): boolean | null {
  const kind = context.kinds.get(condition.column);
  if (!kind || !OPERATORS_BY_KIND[kind].includes(condition.op)) return null;
  // A condition still naming the reader's attribute keeps no row, as the
  // compiler reads it (ADR 0142).
  if (attributeOf(condition.value) !== undefined) return false;
  const x = ownValue(values, condition.column);
  const { op, value } = condition;
  if (op === "is_empty") return isEmpty(x, kind);
  if (op === "is_not_empty") return !isEmpty(x, kind);
  switch (kind) {
    case "boolean":
      return typeof value === "boolean" ? (x === true) === value : null;
    case "text":
      return textCondition(op, textOf(x), value);
    case "number":
      return numberCondition(op, numberOf(x), value);
    case "date":
    case "datetime": {
      const zone =
        (kind === "datetime" && context.zones?.get(condition.column)) ||
        context.timeZone;
      const now = context.now ?? new Date();
      const span = clockSpan(kind, op, value);
      if (span) return clockCondition(op, x, span, zone, now);
      const today = dayInZone(now, zone);
      return dateCondition(op, dayOf(x, zone), value, today, context.weekStart);
    }
    case "user": {
      const items = listValue(value, context.me);
      if (!items) return null;
      const id = Array.isArray(x) ? (x[0] as unknown) : x;
      const found = typeof id === "string" && items.includes(id);
      return op === "is" || op === "is_any_of" ? found : !found;
    }
    case "options":
      return listCondition(op, x, value);
    case "users":
      return listCondition(op, x, value, context.me);
    case "array":
      return listCondition(
        op,
        x,
        value,
        context.people?.has(condition.column) ? context.me : undefined,
      );
    case "links":
      // Rows linked are named by their ids, or by a part of their labels.
      return listCondition(
        op,
        linksRead(x, op === "has_any_of" || op === "has_none_of"),
        value,
      );
    case "files":
      return null;
  }
}

/** The ids, or the labels, of the links a cell holds: `[{ id, label }]`. */
function linksRead(x: unknown, ids: boolean): unknown[] {
  if (!Array.isArray(x)) return [];
  return x.map((link: unknown) => {
    if (typeof link !== "object" || link === null) return undefined;
    const { id, label } = link as { id?: unknown; label?: unknown };
    return ids ? id : label;
  });
}

function isEmpty(x: unknown, kind: FilterKind): boolean {
  if (x === null || x === undefined) return true;
  if (kind === "text") return x === "";
  // The values a lookup brings: blanks alone show nothing in the cell.
  if (kind === "array" && Array.isArray(x)) {
    return x.every((item) => item === null || item === "");
  }
  if (Array.isArray(x)) return x.length === 0;
  return x === "";
}

function textOf(x: unknown): string | null {
  if (typeof x === "string") return x;
  if (typeof x === "number") return String(x);
  return null;
}

function textValue(value: FilterValue | undefined): string | undefined {
  if (typeof value === "string") return value === "" ? undefined : value;
  if (typeof value === "number") return String(value);
  return undefined;
}

/** A condition's values; `me` where the field is one of people alone. */
function listValue(
  value: FilterValue | undefined,
  me?: string,
): string[] | undefined {
  const items = Array.isArray(value)
    ? value
    : typeof value === "string" && value !== ""
      ? [value]
      : undefined;
  if (!items || items.length === 0) return undefined;
  return items.map((item) => (item === "me" && me ? me : item));
}

function textCondition(
  op: FilterCondition["op"],
  x: string | null,
  value: FilterValue | undefined,
): boolean | null {
  if (op === "is_any_of" || op === "is_none_of") {
    const items = listValue(value);
    if (!items) return null;
    const found = x !== null && items.includes(x);
    return op === "is_any_of" ? found : !found;
  }
  const text = textValue(value);
  if (text === undefined) return null;
  // Text compares without case, as the compiled filter does.
  const [a, b] = [x?.toLowerCase() ?? null, text.toLowerCase()];
  switch (op) {
    case "is":
      return a === b;
    case "is_not":
      return a !== b;
    case "contains":
      return a !== null && a.includes(b);
    case "not_contains":
      return !(a ?? "").includes(b);
    case "starts_with":
      return a !== null && a.startsWith(b);
    case "ends_with":
      return a !== null && a.endsWith(b);
    default:
      return null;
  }
}

/*
 * Numbers: exact decimals (ADR 0023), compared as the SQL compares the
 * numeric a row keeps, never as floats.
 */

/**
 * An answer, or a row's value, as its field keeps it: a typed text is read
 * as the form's answers are when they are sent.
 */
function numberOf(x: unknown): string | null {
  if (typeof x === "number") return numberToDecimal(x) ?? null;
  if (typeof x === "string" && x.trim() !== "") {
    return readNumberText(x) ?? null;
  }
  return null;
}

/** A condition's number as the SQL binds it. */
function conditionNumber(value: unknown): string | null {
  return filterNumber(value) ?? null;
}

function numberCondition(
  op: FilterCondition["op"],
  x: string | null,
  value: FilterValue | undefined,
): boolean | null {
  if (op === "is_between") {
    if (!Array.isArray(value) || value.length !== 2) return null;
    // An end that does not read is open, as the SQL leaves it.
    const [from, to] = [conditionNumber(value[0]), conditionNumber(value[1])];
    if (from === null && to === null) return null;
    return (
      x !== null &&
      (from === null || compareDecimals(x, from) >= 0) &&
      (to === null || compareDecimals(x, to) <= 0)
    );
  }
  const n = conditionNumber(value);
  if (n === null) return null;
  if (op === "is_not") return x === null || compareDecimals(x, n) !== 0;
  if (x === null) return false;
  const order = compareDecimals(x, n);
  switch (op) {
    case "is":
      return order === 0;
    case "gt":
      return order > 0;
    case "gte":
      return order >= 0;
    case "lt":
      return order < 0;
    case "lte":
      return order <= 0;
    default:
      return null;
  }
}

/* Dates: ISO days (`YYYY-MM-DD`), which compare as text. */

const WITH_ZONE = /(Z|[+-]\d{2}:?\d{2})$/;

/** The day of a date, or of an instant in the zone `timeZone`. */
function dayOf(x: unknown, timeZone: string): string | null {
  if (typeof x !== "string" || x.length < 10) return null;
  const day = x.slice(0, 10);
  if (!isIsoDate(day)) return null;
  // An instant with its zone (`Z`, `+02:00`) falls on its day in
  // `timeZone`; a wall-clock time (a form's input) is already there.
  if (WITH_ZONE.test(x)) {
    const instant = new Date(x);
    return Number.isNaN(instant.getTime())
      ? null
      : dayInZone(instant, timeZone);
  }
  return day;
}

function toUtc(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

/** The first day of the week, the month or the year a day is in. */
export function startOf(
  day: string,
  unit: "week" | "month" | "year",
  weekStart: WeekStart | undefined,
): string {
  if (unit === "year") return `${day.slice(0, 4)}-01-01`;
  if (unit === "month") return `${day.slice(0, 7)}-01`;
  return plusDays(day, -daysIntoWeek(toUtc(day).getUTCDay(), weekStart));
}

type Range = { start: string; end: string };

/** The days a date filter's value names, `[start, end)`, as `dateRange` does. */
export function dayRange(
  value: FilterValue | undefined,
  within: boolean,
  today: string,
  weekStart: WeekStart | undefined,
): Range | undefined {
  let spec: DateFilterValue | undefined;
  if (typeof value === "string") {
    spec = isIsoDate(value.slice(0, 10))
      ? { mode: "exact", date: value.slice(0, 10) }
      : undefined;
  } else if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "mode" in value
  ) {
    spec = value;
  }
  if (!spec) return undefined;
  const days = spec.days ?? 0;
  const period = (unit: "week" | "month" | "year", offset: number): Range => {
    const first = startOf(today, unit, weekStart);
    const start =
      offset === 0
        ? first
        : unit === "week"
          ? plusDays(first, offset * 7)
          : plusMonths(first, unit === "year" ? offset * 12 : offset);
    const end =
      unit === "week"
        ? plusDays(start, 7)
        : plusMonths(start, unit === "year" ? 12 : 1);
    return { start, end };
  };
  const named = calendarPeriod(spec.mode);
  if (within) {
    switch (spec.mode) {
      case "past_week":
        return { start: plusDays(today, -7), end: plusDays(today, 1) };
      case "past_month":
        return { start: plusMonths(today, -1), end: plusDays(today, 1) };
      case "past_year":
        return { start: plusMonths(today, -12), end: plusDays(today, 1) };
      case "next_week":
        return { start: today, end: plusDays(today, 8) };
      case "next_month":
        return { start: today, end: plusDays(plusMonths(today, 1), 1) };
      case "next_year":
        return { start: today, end: plusDays(plusMonths(today, 12), 1) };
      case "past_days":
        return { start: plusDays(today, -days), end: plusDays(today, 1) };
      case "next_days":
        return { start: today, end: plusDays(today, days + 1) };
      case "this_week":
      case "this_month":
      case "this_year":
        return named && period(...named);
      default:
        return undefined;
    }
  }
  if (named) return period(...named);
  switch (spec.mode) {
    case "today":
      return { start: today, end: plusDays(today, 1) };
    case "yesterday":
      return { start: plusDays(today, -1), end: today };
    case "tomorrow":
      return { start: plusDays(today, 1), end: plusDays(today, 2) };
    case "days_ago": {
      const start = plusDays(today, -days);
      return { start, end: plusDays(start, 1) };
    }
    case "days_from_now": {
      const start = plusDays(today, days);
      return { start, end: plusDays(start, 1) };
    }
    case "exact":
      return spec.date && isIsoDate(spec.date)
        ? { start: spec.date, end: plusDays(spec.date, 1) }
        : undefined;
    default:
      return undefined;
  }
}

/** An instant beside now. A wall clock (a form's input) is read in its zone. */
function clockCondition(
  op: FilterCondition["op"],
  x: unknown,
  span: ClockSpan,
  timeZone: string,
  now: Date,
): boolean {
  if (typeof x !== "string") return false;
  const instant = WITH_ZONE.test(x) ? x : readInstantText(x, { timeZone });
  const away =
    (Date.parse(instant ?? "") - now.getTime()) /
    (span.unit === "hour" ? 3_600_000 : 60_000);
  if (op === "is_before") return away < span.from;
  if (op === "is_after") return away > span.from;
  return away >= span.from && away <= span.to;
}

function dateCondition(
  op: FilterCondition["op"],
  day: string | null,
  value: FilterValue | undefined,
  today: string,
  weekStart: WeekStart | undefined,
): boolean | null {
  if (op === "is_between") {
    if (!Array.isArray(value) || value.length !== 2) return null;
    const day10 = (end: string | undefined) => {
      const text = end?.slice(0, 10) ?? "";
      return isIsoDate(text) ? text : null;
    };
    const [from, to] = [day10(value[0]), day10(value[1])];
    if (!from && !to) return null;
    return day !== null && (!from || day >= from) && (!to || day <= to);
  }
  const range = dayRange(value, op === "is_within", today, weekStart);
  if (!range) return null;
  const inside = day !== null && day >= range.start && day < range.end;
  switch (op) {
    case "is":
    case "is_within":
      return inside;
    case "is_not":
      return !inside;
    case "is_before":
      return day !== null && day < range.start;
    case "is_after":
      return day !== null && day >= range.end;
    case "is_on_or_before":
      return day !== null && day < range.end;
    case "is_on_or_after":
      return day !== null && day >= range.start;
    default:
      return null;
  }
}

/** A list's value as the SQL compares it: a checkbox's is `true` or `false`. */
function listedText(item: unknown): string | null {
  return typeof item === "boolean" ? String(item) : textOf(item);
}

function listCondition(
  op: FilterCondition["op"],
  x: unknown,
  value: FilterValue | undefined,
  me?: string,
): boolean | null {
  const have = Array.isArray(x)
    ? x.flatMap((item: unknown) => listedText(item) ?? [])
    : typeof x === "string" && x !== ""
      ? [x]
      : [];
  if (op === "contains" || op === "not_contains") {
    const text = textValue(value)?.toLowerCase();
    if (text === undefined) return null;
    const found = have.some((item) => item.toLowerCase().includes(text));
    return op === "contains" ? found : !found;
  }
  const items = listValue(value, me);
  if (!items) return null;
  switch (op) {
    case "has_any_of":
      return items.some((item) => have.includes(item));
    case "has_all_of":
      return items.every((item) => have.includes(item));
    case "has_none_of":
      return !items.some((item) => have.includes(item));
    case "is_exactly":
      return (
        items.every((item) => have.includes(item)) &&
        have.every((item) => items.includes(item))
      );
    default:
      return null;
  }
}
