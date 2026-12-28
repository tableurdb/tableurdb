import {
  OPERATORS_BY_KIND,
  attributeOf,
  awaitsValue,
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
} from "../filter";
import { ownZone } from "../cell-values";
import type { ColumnConfig } from "../field-config";
import { isIsoDate } from "../iso-date";
import { searchTerms } from "../search-terms";
import { LAST_DAY } from "./calendar";
import type { ScalarKind } from "./expressions";
import { POSTGRES, type SqlDialect } from "./dialect";
import { quoteIdent, type SqlParams } from "./params";
import { AppError } from "../errors";

/** A column as the derived table `q` exposes it to filters, sorts, and groups. */
export type ColumnRef = {
  name: string;
  kind: FilterKind;
  /**
   * The SQL that reads the column, where it is not `q."name"`: a linked
   * row's field, for a lookup's or rollup's condition.
   */
  expression?: string;
  elem?: ScalarKind;
  /** A computed field whose values are people's keys: "me" names one. */
  people?: true;
  /**
   * The zone a date and time field keeps for itself: its cells are shown
   * and typed there, whoever reads. Left out, the reader's.
   */
  ownZone?: string;
  /** Held as a large object: a pattern reads it, an equality does not. */
  noCompare?: boolean;
  /** Option names in display order, for single and multi selects. */
  options?: readonly string[];
  /**
   * Set when the field cannot be read: a formula, a lookup or a rollup
   * whose field went. It reads as empty, so a condition on it is refused
   * wherever a filter is checked, never read against that emptiness.
   */
  error?: string;
  /**
   * Values kept apart from the rows the query reads (ADR 0046): the
   * query cannot filter on them, the caller resolves them first.
   */
  apart?: boolean;
  /**
   * The stored value a date field reads its day from, where midnight
   * bounds compare it as it is (`SqlDialect.comparesStoredDay`).
   */
  stored?: string;
  /**
   * Set where the store can hold a value this read cannot (`storedError`):
   * the column of `q` that says so. Such a cell is not an empty one.
   */
  unread?: string;
  /** The stored number behind such a value, for a comparison to read. */
  storedNumber?: string;
  /**
   * A link matched on the rows it points to. Left out, the cell's JSON is
   * read instead.
   */
  links?: {
    any: () => string;
    labelLike: (pattern: string) => string;
    idIn: (ids: readonly string[]) => string;
  };
};

/**
 * What becomes of a condition whose value its field cannot use. Left out,
 * it is skipped: a view being edited holds a condition still blank, and a
 * view saved before its field changed type a value the field no longer
 * takes. `values`: a value the field cannot hold is refused, a blank one
 * still skipped (a request's own filter, and every stored one a read
 * applies: a view's, a webhook's, a link field's). `rule`: both are
 * refused, and a group without a condition too, since a row rule that
 * lost a condition would show the rows it was set to hide. Under either,
 * a condition on a field that cannot be read is refused, and so is "has
 * none of" an option the field no longer has: renamed or removed, it
 * would keep out none of the rows it was written for.
 */
export type FilterCheck = "values" | "rule";

export type FilterContext = {
  params: SqlParams;
  check?: FilterCheck;
  /** The engine the query runs on (ADR 0005). */
  d: SqlDialect;
  /** Bound time-zone placeholder. */
  tz: string;
  /** The zone `tz` binds, where it is known (ADR 0187). */
  zone?: string;
  /** Session user id, substituted for `me`. */
  me?: string;
  columns: ReadonlyMap<string, ColumnRef>;
};

/** What asks an engine to compare a whole value with another. */
export const COMPARING_OPERATORS: ReadonlySet<string> = new Set([
  "is",
  "is_not",
  "is_any_of",
  "is_none_of",
]);

export function refSql(name: string): string {
  return `q.${quoteIdent(name)}`;
}

/**
 * What LIKE reads as more than itself: SQL Server reads `[` as the start
 * of a set of characters too. Oracle refuses an escape before anything
 * but `%`, `_` and the escape itself, and has no set.
 */
const LIKE_SPECIAL = /[\\%_]/g;
const LIKE_SPECIAL_SQLSERVER = /[\\%_[]/g;

function likePattern(
  value: string,
  mode: "contains" | "starts" | "ends",
  d: SqlDialect,
): string {
  const special =
    d.name === "sqlserver" ? LIKE_SPECIAL_SQLSERVER : LIKE_SPECIAL;
  const escaped = value.replace(special, (char) => `\\${char}`);
  if (mode === "starts") return `${escaped}%`;
  if (mode === "ends") return `%${escaped}`;
  return `%${escaped}%`;
}

export function emptySql(ref: ColumnRef, d: SqlDialect = POSTGRES): string {
  const x = ref.expression ?? refSql(ref.name);
  switch (ref.kind) {
    case "text":
      // Oracle treats '' as null, so `coalesce(x, '') = ''` is never true
      // and is_not_empty would drop every row. Null alone means empty.
      return d.name === "oracle"
        ? `(${x} is null)`
        : `(coalesce(${x}, '') = '')`;
    case "links":
      return `(coalesce(${d.linksLength(x)}, 0) = 0)`;
    case "options":
    case "users":
    case "files":
      return `(coalesce(${d.listLength(x)}, 0) = 0)`;
    // The values a lookup brings: blanks alone show nothing in the cell.
    case "array":
      return `(coalesce(${d.listLength(d.listCompact(x, ref.elem ?? "text"))}, 0) = 0)`;
    default:
      return ref.unread
        ? `(${x} is null and ${ref.unread} is null)`
        : `(${x} is null)`;
  }
}

/**
 * A comparison of a number by what is stored, where a read of it may round
 * or hold nothing (`storedNumber`): 1e-11 is above zero.
 */
function comparedNumber(
  ref: ColumnRef,
  x: string,
  compare: (subject: string) => string,
): string {
  return compare(ref.storedNumber ?? x);
}

function textValue(value: FilterValue | undefined): string | undefined {
  if (typeof value === "string") {
    return value === "" ? undefined : value;
  }
  if (typeof value === "number") {
    return String(value);
  }
  return undefined;
}

/**
 * A condition's values. `me`, given for a field of people alone, is who the
 * word "me" stands for: a text or a choice may be called so.
 */
function listValue(
  value: FilterValue | undefined,
  me?: string,
): string[] | undefined {
  const items = Array.isArray(value)
    ? value
    : typeof value === "string" && value !== ""
      ? [value]
      : undefined;
  if (!items || items.length === 0) {
    return undefined;
  }
  return items.map((item) => (item === "me" && me ? me : item));
}

/** Days from `start` up to `end`, not included; none, up to the last there is. */
type DateRange = { start: string; end: string | undefined };

/** `day` before the end of a range, or any day where the range has no end. */
const beforeEnd = (day: string, end: string | undefined) =>
  end === undefined ? `${day} is not null` : `${day} < ${end}`;

/** A calendar day, bound and cast to the engine's date. */
function dateParam(ctx: FilterContext, date: string): string {
  const bound = ctx.params.bind(date);
  return ctx.d.name === "postgres"
    ? `${bound}::date`
    : `cast(${bound} as date)`;
}

/** Operators that keep out the rows holding what they name. */
const EXCLUDING: ReadonlySet<string> = new Set([
  "is_not",
  "is_none_of",
  "has_none_of",
]);

/**
 * Refuses, where filters are checked, a condition that keeps out an option
 * the field no longer has ("is not", "is none of", "has none of"): renamed,
 * its rows hold the new name, and the condition keeps none of them out. The
 * other operators keep fewer rows for a name no row holds, never more.
 * "Is not" compares without case, as it reads.
 */
function assertOptionsHeld(
  ctx: FilterContext,
  ref: ColumnRef,
  condition: FilterCondition,
  items: readonly string[],
): void {
  if (!ctx.check || !EXCLUDING.has(condition.op) || !ref.options) return;
  const folded = condition.op === "is_not";
  const fold = (name: string) => (folded ? name.toLowerCase() : name);
  const held = new Set(ref.options.map(fold));
  if (items.some((item) => !held.has(fold(item)))) {
    throw new AppError("invalid_filter", condition.column);
  }
}

/** A condition whose value cannot be used: skipped, or refused as `ctx.check` says. */
function unusable(ctx: FilterContext, condition: FilterCondition): null {
  if (
    ctx.check === "rule" ||
    (ctx.check === "values" && !awaitsValue(condition))
  ) {
    throw new AppError("invalid_filter", condition.column);
  }
  return null;
}

/**
 * `is_between`: `[from, to]`, both ends included, a blank end open. Dates
 * compare by calendar day, a date and time in the reader's time zone.
 */
function betweenSql(
  ctx: FilterContext,
  ref: ColumnRef,
  condition: FilterCondition,
): string | null {
  const { value } = condition;
  if (value === undefined || value === null || value === "") {
    return unusable(ctx, condition);
  }
  if (!Array.isArray(value) || value.length !== 2) {
    throw new AppError("invalid_filter", condition.column);
  }
  const d = ctx.d;
  const x = ref.expression ?? refSql(ref.name);
  let subject: string;
  let bound: (end: string) => string | undefined;
  if (ref.kind === "number") {
    subject = x;
    bound = (end) => {
      const number = filterNumber(end);
      return number === undefined
        ? undefined
        : d.numberParam(ctx.params.bind(number));
    };
  } else if (ref.kind === "date" || ref.kind === "datetime") {
    subject =
      ref.kind === "datetime" ? dayShown(ctx, ref, x) : (ref.stored ?? x);
    bound = (end) => {
      const day = end.slice(0, 10);
      return isIsoDate(day) ? dateParam(ctx, day) : undefined;
    };
  } else {
    throw new AppError("invalid_filter", condition.column);
  }
  const [from, to] = value.map((end) => {
    const sql = bound(end);
    // A blank end is open; another that does not read is not one.
    if (sql === undefined && end !== "" && ctx.check) {
      throw new AppError("invalid_filter", condition.column);
    }
    return sql;
  });
  // A stored value with a time of day stays on the last day until the next;
  // the calendar's last day has no next.
  const upTo = (on: string, end: string) =>
    ref.kind === "date" && ref.stored
      ? beforeEnd(
          on,
          value[1]?.slice(0, 10) === LAST_DAY ? undefined : d.addDays(end, "1"),
        )
      : `${on} <= ${end}`;
  if (from === undefined && to === undefined) {
    return unusable(ctx, condition);
  }
  const within = (on: string) =>
    `(${[
      ...(from === undefined ? [] : [`${on} >= ${from}`]),
      ...(to === undefined ? [] : [upTo(on, to)]),
    ].join(" and ")})`;
  return ref.kind === "number"
    ? comparedNumber(ref, subject, within)
    : within(subject);
}

/** What reads an instant's day: the engine, and the reader's zone. */
type ZoneContext = Pick<FilterContext, "d" | "params" | "tz" | "zone">;

/**
 * The zone a field's days are counted in, bound, and its name. A field's own
 * is bound once a statement, whatever reads it: a group's key is written
 * several times over, and must be the same expression each time.
 */
function zoneShown(
  ctx: ZoneContext,
  ref: Pick<ColumnRef, "kind" | "ownZone">,
): { tz: string; zone: string | undefined } {
  // A day is the same wherever it is read, and today is the reader's.
  if (ref.kind !== "datetime" || ref.ownZone === undefined)
    return { tz: ctx.tz, zone: ctx.zone };
  const { d, params } = ctx;
  return {
    tz: d.textParam(params.bindRepeated(d.zone(ref.ownZone))),
    zone: ref.ownZone,
  };
}

/** The day an instant falls on as its field's cell shows it. */
export function dayShown(
  ctx: ZoneContext,
  ref: Pick<ColumnRef, "kind" | "ownZone">,
  instant: string,
): string {
  const { tz, zone } = zoneShown(ctx, ref);
  return ctx.d.localDate(instant, tz, zone);
}

/** The own zone of a field's date settings, as a column of a read says it. */
export function keptZone(
  date: ColumnConfig["date"],
): Pick<ColumnRef, "ownZone"> {
  const own = ownZone(date);
  return own === undefined ? {} : { ownZone: own };
}

/** What a condition compares with by the clock, the same wherever it is read. */
function clockSql(
  ctx: FilterContext,
  condition: FilterCondition,
  x: string,
  span: ClockSpan,
): string {
  const { d, params } = ctx;
  const at = (count: number): string =>
    count === 0
      ? d.now()
      : d.addUnit(d.now(), d.intParam(params.bind(count)), span.unit, false);
  switch (condition.op) {
    case "is_within":
      return `(${x} >= ${at(span.from)} and ${x} <= ${at(span.to)})`;
    case "is_before":
      return `(${x} < ${at(span.from)})`;
    case "is_after":
      return `(${x} > ${at(span.from)})`;
    default:
      throw new AppError("invalid_filter", condition.column);
  }
}

/** The days a condition names; "today" is where the field's days are read. */
function dateRange(
  ctx: FilterContext,
  ref: ColumnRef,
  value: FilterValue | undefined,
  within: boolean,
): DateRange | undefined {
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
  if (!spec) {
    return undefined;
  }
  const d = ctx.d;
  const today = (): string => d.today(zoneShown(ctx, ref).tz);
  const days = (): string => d.intParam(ctx.params.bind(spec.days ?? 0));
  const plus = (base: string, amount: string): string =>
    d.addDays(base, amount);
  const minus = (base: string, amount: string): string =>
    d.addDays(base, `-${amount}`);
  const months = (base: string, amount: number, unit: "month" | "year") =>
    d.addPeriod(base, amount, unit);
  const period = (
    unit: "week" | "month" | "year",
    offset: number,
  ): DateRange => {
    const first = d.startOf(today(), unit);
    const start =
      offset === 0
        ? first
        : unit === "week"
          ? plus(first, String(offset * 7))
          : months(first, offset, unit);
    const end = unit === "week" ? plus(start, "7") : months(start, 1, unit);
    return { start, end };
  };
  const named = calendarPeriod(spec.mode);
  if (within) {
    switch (spec.mode) {
      case "past_week":
        return { start: minus(today(), "7"), end: plus(today(), "1") };
      case "past_month":
        return {
          start: months(today(), -1, "month"),
          end: plus(today(), "1"),
        };
      case "past_year":
        return {
          start: months(today(), -1, "year"),
          end: plus(today(), "1"),
        };
      case "next_week":
        return { start: today(), end: plus(today(), "8") };
      case "next_month":
        return {
          start: today(),
          end: plus(months(today(), 1, "month"), "1"),
        };
      case "next_year":
        return {
          start: today(),
          end: plus(months(today(), 1, "year"), "1"),
        };
      case "past_days": {
        const n = days();
        return { start: minus(today(), n), end: plus(today(), "1") };
      }
      case "next_days": {
        const n = days();
        return { start: today(), end: plus(plus(today(), n), "1") };
      }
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
      return { start: today(), end: plus(today(), "1") };
    case "yesterday":
      return { start: minus(today(), "1"), end: today() };
    case "tomorrow":
      return { start: plus(today(), "1"), end: plus(today(), "2") };
    case "days_ago": {
      const n = days();
      const start = minus(today(), n);
      return { start, end: plus(start, "1") };
    }
    case "days_from_now": {
      const n = days();
      const start = plus(today(), n);
      return { start, end: plus(start, "1") };
    }
    case "exact": {
      if (!spec.date) {
        return undefined;
      }
      const date = dateParam(ctx, spec.date);
      // "9999-12-31" is what many sources write for "never": the day after it
      // is none, and asking for it raises.
      const last = spec.date.slice(0, 10) === LAST_DAY;
      return { start: date, end: last ? undefined : plus(date, "1") };
    }
    default:
      return undefined;
  }
}

/**
 * A rule's condition that still names the reader's attribute (ADR 0142):
 * a reader's values replace it when their rules are read
 * (`resolveAttributes`), so one left is a reader without a value, who
 * keeps no row by it. Only a rule takes one, on a text or a single select
 * (`is`, `is any of`) or a multiple select (`has any of`).
 */
function attributeSql(
  ctx: FilterContext,
  ref: ColumnRef,
  condition: FilterCondition,
): string {
  const fits =
    (ref.kind === "text" &&
      (condition.op === "is" || condition.op === "is_any_of")) ||
    (ref.kind === "options" && condition.op === "has_any_of");
  if (!fits || ctx.check !== "rule") {
    throw new AppError("invalid_filter", condition.column);
  }
  return "(1 = 0)";
}

/**
 * Compiles one condition, or returns null when its value cannot be used and
 * `ctx.check` lets it be skipped.
 */
export function compileCondition(
  ctx: FilterContext,
  condition: FilterCondition,
): string | null {
  const ref = ctx.columns.get(condition.column);
  if (!ref) {
    throw new AppError("unknown_column", condition.column);
  }
  if (ref.apart) {
    throw new AppError("control_plane_filter", condition.column);
  }
  if (ref.error !== undefined && ctx.check) {
    throw new AppError("invalid_filter", condition.column);
  }
  if (!OPERATORS_BY_KIND[ref.kind].includes(condition.op)) {
    throw new AppError("invalid_filter", condition.column);
  }
  if (ref.noCompare && COMPARING_OPERATORS.has(condition.op)) {
    throw new AppError("not_comparable", condition.column);
  }
  if (attributeOf(condition.value) !== undefined) {
    return attributeSql(ctx, ref, condition);
  }
  const x = ref.expression ?? refSql(ref.name);
  const { op, value } = condition;
  const d = ctx.d;
  if (op === "is_empty") {
    return ref.links ? `(not ${ref.links.any()})` : emptySql(ref, d);
  }
  if (op === "is_not_empty") {
    return ref.links ? ref.links.any() : `(not ${emptySql(ref, d)})`;
  }
  if (op === "is_between") {
    return betweenSql(ctx, ref, condition);
  }
  switch (ref.kind) {
    case "boolean": {
      if (typeof value !== "boolean") {
        return unusable(ctx, condition);
      }
      return `(coalesce(${x}, ${d.boolLiteral(false)}) = ${d.boolLiteral(value)})`;
    }
    case "text": {
      if (op === "is_any_of" || op === "is_none_of") {
        const items = listValue(value);
        if (!items) return unusable(ctx, condition);
        assertOptionsHeld(ctx, ref, condition, items);
        const list = d.textList(items, (item) => ctx.params.bind(item));
        return op === "is_any_of"
          ? `(${d.inTexts(x, list)})`
          : `(${x} is null or not (${d.inTexts(x, list)}))`;
      }
      const text = textValue(value);
      if (text === undefined) {
        return unusable(ctx, condition);
      }
      if (op === "is_not") assertOptionsHeld(ctx, ref, condition, [text]);
      switch (op) {
        case "is":
          return `(lower(${x}) = lower(${d.textParam(ctx.params.bind(text))}))`;
        case "is_not":
          return `(${x} is null or lower(${x}) <> lower(${d.textParam(ctx.params.bind(text))}))`;
        case "contains":
          return `(${d.like(x, ctx.params.bind(likePattern(text, "contains", d)))})`;
        case "not_contains":
          // Not `coalesce(x, '')`: Oracle takes '' for NULL, and refuses
          // to mix it with a national character column.
          return `(${x} is null or not ${d.like(x, ctx.params.bind(likePattern(text, "contains", d)))})`;
        case "starts_with":
          return `(${d.like(x, ctx.params.bind(likePattern(text, "starts", d)))})`;
        case "ends_with":
          return `(${d.like(x, ctx.params.bind(likePattern(text, "ends", d)))})`;
        default:
          throw new AppError("invalid_filter", condition.column);
      }
    }
    case "number": {
      const number = filterNumber(value);
      if (number === undefined) {
        return unusable(ctx, condition);
      }
      const bound = d.numberParam(ctx.params.bind(number));
      const symbol = {
        is: "=",
        is_not: "<>",
        gt: ">",
        gte: ">=",
        lt: "<",
        lte: "<=",
      }[op as "is" | "is_not" | "gt" | "gte" | "lt" | "lte"];
      if (!symbol) {
        throw new AppError("invalid_filter", condition.column);
      }
      return op === "is_not"
        ? `(${x} is null or ${x} <> ${bound})`
        : comparedNumber(ref, x, (on) => `(${on} ${symbol} ${bound})`);
    }
    case "date":
    case "datetime": {
      const span = clockSpan(ref.kind, op, value);
      if (span) return clockSql(ctx, condition, x, span);
      const range = dateRange(ctx, ref, value, op === "is_within");
      if (!range) {
        return unusable(ctx, condition);
      }
      const day =
        ref.kind === "datetime" ? dayShown(ctx, ref, x) : (ref.stored ?? x);
      const inside = `(${day} >= ${range.start} and ${beforeEnd(day, range.end)})`;
      switch (op) {
        case "is":
        case "is_within":
          return inside;
        case "is_not":
          return `(${day} is null or not ${inside})`;
        case "is_before":
          return `(${day} < ${range.start})`;
        case "is_after":
          return range.end === undefined
            ? "(1 = 0)"
            : `(${day} >= ${range.end})`;
        case "is_on_or_before":
          return `(${beforeEnd(day, range.end)})`;
        case "is_on_or_after":
          return `(${day} >= ${range.start})`;
        default:
          throw new AppError("invalid_filter", condition.column);
      }
    }
    case "user": {
      const items = listValue(value, ctx.me);
      if (!items) return unusable(ctx, condition);
      if (d.name !== "postgres") return d.unavailable("user");
      const list = ctx.params.bindTextArray(items);
      switch (op) {
        case "is":
        case "is_any_of":
          return `(${x}::text = any(${list}))`;
        case "is_not":
        case "is_none_of":
          return `(${x} is null or not (${x}::text = any(${list})))`;
        default:
          throw new AppError("invalid_filter", condition.column);
      }
    }
    case "links": {
      if (op === "contains" || op === "not_contains") {
        const text = textValue(value);
        if (text === undefined) return unusable(ctx, condition);
        const pattern = ctx.params.bind(likePattern(text, "contains", d));
        const exists = ref.links
          ? ref.links.labelLike(pattern)
          : d.linksLabelLike(x, pattern);
        return op === "contains" ? exists : `(not ${exists})`;
      }
      const items = listValue(value);
      if (!items) return unusable(ctx, condition);
      const exists = ref.links
        ? ref.links.idIn(items)
        : d.linksIdIn(
            x,
            d.textList(items, (item) => ctx.params.bind(item)),
          );
      return op === "has_any_of" ? exists : `(not ${exists})`;
    }
    case "options":
    case "users":
    case "files":
    case "array": {
      if (d.name !== "postgres") {
        // Lists of an engine without arrays are JSON lists of text.
        if (ref.kind !== "array") return d.unavailable(ref.kind);
        if (op === "contains" || op === "not_contains") {
          const text = textValue(value);
          if (text === undefined) return unusable(ctx, condition);
          const like = d.listTextLike(
            x,
            ctx.params.bind(likePattern(text, "contains", d)),
          );
          return op === "contains" ? like : `(not ${like})`;
        }
        const items = listValue(value, ref.people ? ctx.me : undefined);
        if (!items) return unusable(ctx, condition);
        assertOptionsHeld(ctx, ref, condition, items);
        const test = {
          has_any_of: "any",
          has_all_of: "all",
          has_none_of: "none",
          is_exactly: "exactly",
        } as const;
        const kind = test[op as keyof typeof test] as
          (typeof test)[keyof typeof test] | undefined;
        if (!kind) throw new AppError("invalid_filter", condition.column);
        return d.listHas(x, kind, items, (item) => ctx.params.bind(item));
      }
      const asText =
        ref.kind === "options" || (ref.kind === "array" && ref.elem === "text")
          ? x
          : `${x}::text[]`;
      if (op === "contains" || op === "not_contains") {
        const text = textValue(value);
        if (text === undefined) return unusable(ctx, condition);
        const pattern = ctx.params.bind(likePattern(text, "contains", d));
        const exists = `exists (select 1 from unnest(${asText}) v where v ilike ${pattern} escape '\\')`;
        return op === "contains" ? exists : `(not ${exists})`;
      }
      const items = listValue(
        value,
        ref.kind === "users" || ref.people ? ctx.me : undefined,
      );
      if (!items) return unusable(ctx, condition);
      assertOptionsHeld(ctx, ref, condition, items);
      const list = ctx.params.bindTextArray(items);
      switch (op) {
        case "has_any_of":
          return `coalesce(${asText} && ${list}, false)`;
        case "has_all_of":
          return `coalesce(${asText} @> ${list}, false)`;
        case "has_none_of":
          return `(not coalesce(${asText} && ${list}, false))`;
        case "is_exactly":
          return `coalesce(${asText} @> ${list} and ${asText} <@ ${list}, false)`;
        default:
          throw new AppError("invalid_filter", condition.column);
      }
    }
  }
}

/** Compiles a filter tree. Returns null when nothing constrains the rows. */
export function compileFilter(
  ctx: FilterContext,
  group: FilterGroup | undefined,
): string | null {
  if (!group) {
    return null;
  }
  const parts: string[] = [];
  for (const node of group.conditions) {
    const sql = isFilterGroup(node)
      ? compileFilter(ctx, node)
      : compileCondition(ctx, node);
    if (sql) {
      parts.push(sql);
    }
  }
  if (parts.length === 0) {
    if (ctx.check === "rule") throw new AppError("invalid_filter");
    return null;
  }
  return `(${parts.join(group.conjunction === "and" ? " and " : " or ")})`;
}

/** The kinds of column a search reads. */
const SEARCHED_KINDS: ReadonlySet<string> = new Set([
  "text",
  "number",
  "date",
  "options",
  "array",
  "links",
]);

/**
 * Every character a number's text holds, in every engine: digits, a sign,
 * a point, an exponent (`1e+20`, `1.0E+20`), `NaN`, `Inf`, `Infinity`.
 */
const NUMBER_TEXT = /^[0-9.+\-aefinty]+$/i;
/** A decimal written with a comma, whole or still being typed. */
const DECIMAL_COMMA = /^[+-]?\d+,\d*$/;
/**
 * A part of a day's text, `YYYY-MM-DD`, that tells of a day: a year, or a
 * month and its day. The 11 of "Task 11" is in every day of November.
 */
const DATE_TEXT = /^[0-9-]{4,}$/;

/**
 * Whether a column of this kind could hold the text searched. A number or
 * a day written as text is never searched for a word: on every row it
 * would cost a conversion, and could match nothing.
 */
function mayHold(kind: string, text: string): boolean {
  switch (kind) {
    case "number":
      return NUMBER_TEXT.test(text);
    case "date":
      return DATE_TEXT.test(text);
    default:
      return SEARCHED_KINDS.has(kind);
  }
}

/**
 * Global search: each word in one of the text-like columns that may hold it,
 * not all in the same (`searchTerms`).
 */
export function compileSearch(
  ctx: FilterContext,
  search: string | undefined,
): string | null {
  const terms = searchTerms(search).map((text) => {
    // `11,5` is how many languages write the 11.5 a number's text holds.
    const number = DECIMAL_COMMA.test(text) ? text.replace(",", ".") : text;
    const searched = [...ctx.columns.values()].filter((ref) =>
      mayHold(ref.kind, ref.kind === "number" ? number : text),
    );
    return { text, number, searched };
  });
  if (terms.length === 0) return null;
  // With a word nothing could hold, none is bound: a parameter no statement
  // reads has no type, and PostgreSQL refuses the whole statement (42P18).
  // Not every engine takes a bare `false` for a condition.
  if (terms.some(({ searched }) => searched.length === 0)) {
    return "(1 = 0)";
  }
  const found = terms.map((term) => searchWord(ctx, term));
  return found.length === 1 ? (found[0] ?? null) : `(${found.join(" and ")})`;
}

/** The rows one of `searched` holds the word of: `number` where one is. */
function searchWord(
  ctx: FilterContext,
  {
    text,
    number,
    searched,
  }: { text: string; number: string; searched: readonly ColumnRef[] },
): string {
  const d = ctx.d;
  const bound = new Map<string, string>();
  const holds = (looked: string) => {
    const pattern =
      bound.get(looked) ??
      d.textParam(ctx.params.bind(likePattern(looked, "contains", d)));
    bound.set(looked, pattern);
    return pattern;
  };
  const parts: string[] = [];
  for (const ref of searched) {
    const x = refSql(ref.name);
    const pattern = holds(ref.kind === "number" ? number : text);
    switch (ref.kind) {
      case "text":
        parts.push(d.like(x, pattern));
        break;
      case "number":
        parts.push(d.like(d.numberText(x), pattern));
        break;
      case "date":
        parts.push(d.like(d.dateText(x), pattern));
        break;
      case "options":
      case "array":
        parts.push(
          d.name === "postgres"
            ? `array_to_string(${x}, ' ') ilike ${pattern}`
            : d.listTextLike(x, pattern),
        );
        break;
      case "links":
        parts.push(
          ref.links
            ? ref.links.labelLike(pattern)
            : d.linksLabelLike(x, pattern),
        );
        break;
      default:
        break;
    }
  }
  return `(${parts.join(" or ")})`;
}
