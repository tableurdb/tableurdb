/**
 * Reads compared with a model of what they mean, on generated rows and
 * generated questions: rows of every kind of value written through the
 * router, then filters, sorts, pages, searches and the footer's figures
 * asked of them, each answer held to what the model, written here apart
 * from the read engine, says it must be; and a formula's sums, products
 * and quotients held to exact decimals. A failure prints its seed and
 * the smallest rows and question found that show it; `FC_SEED` replays
 * it, `FC_NUM_RUNS` runs more.
 */
import { randomBytes } from "node:crypto";
import {
  aggregateFunctionsFor,
  type AggregateFn,
  filterOperatorsFor,
  type FilterCondition,
  type FilterGroup,
  type FilterKind,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import { browserFactory, enrollTotp } from "./caller.test-helpers.js";

const SEED = Number(process.env.FC_SEED ?? 20_261_204);
const RUNS = Number(process.env.FC_NUM_RUNS ?? 100);
const BENCH = process.env.FC_NUM_RUNS !== undefined;
const TIMEOUT = BENCH ? 3_600_000 : 300_000;

/** The runs, and a shrink cut short before the test's time: the smallest case found so far is printed. */
const RUN = {
  seed: SEED,
  numRuns: RUNS,
  plugins: [fc.interruptAfterTimeLimit(TIMEOUT - 60_000)],
};

/* ------------------------------------------------------------------ */
/* The model: numbers, days, instants and text as the reads promise   */
/* ------------------------------------------------------------------ */

const NUMBER_TEXT = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,4}))?$/;

/** A decimal exactly: digits and how many of them are decimals. */
type Decimal = { units: bigint; scale: number };

/** The decimal a text writes, plain or with an exponent, up to 60 digits. */
function decimalOf(raw: string): Decimal | undefined {
  const match = NUMBER_TEXT.exec(raw.trim());
  if (!match) return undefined;
  const [, sign = "", whole = "", fraction = "", exponent = "0"] = match;
  if (whole === "" && fraction === "") return undefined;
  let units = BigInt(`${whole}${fraction}` || "0");
  let scale = fraction.length - Number(exponent);
  if (scale < 0) {
    units *= 10n ** BigInt(-scale);
    scale = 0;
  }
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n;
    scale -= 1;
  }
  const digits = units.toString().padStart(scale + 1, "0").length;
  if (digits > 60) return undefined;
  return { units: sign === "-" ? -units : units, scale };
}

function compareDecimals(a: Decimal, b: Decimal): number {
  const scale = Math.max(a.scale, b.scale);
  const left = a.units * 10n ** BigInt(scale - a.scale);
  const right = b.units * 10n ** BigInt(scale - b.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** A decimal as a computed number and a search read it: no trailing zero, no sign on zero. */
function canonical(value: Decimal): string {
  const negative = value.units < 0n;
  let units = negative ? -value.units : value.units;
  let scale = value.scale;
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n;
    scale -= 1;
  }
  const digits = units.toString().padStart(scale + 1, "0");
  const text =
    scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return negative && units !== 0n ? `-${text}` : text;
}

/** A filter's number: a JavaScript number by its shortest text, or a text. */
function filterNumber(value: unknown): Decimal | undefined {
  if (typeof value === "number") return decimalOf(String(value));
  if (typeof value === "string" && value.trim() !== "") return decimalOf(value);
  return undefined;
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function isDay(text: string): boolean {
  const match = ISO_DAY.exec(text);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number) as [
    number,
    number,
    number,
  ];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** A day's midnight in UTC: years past 9999 included, which a range's end may reach. */
function dayToDate(day: string): Date {
  const [, year = "", month = "", date = ""] =
    /^(\d+)-(\d{2})-(\d{2})/.exec(day) ?? [];
  const at = new Date(0);
  at.setUTCFullYear(Number(year), Number(month) - 1, Number(date));
  return at;
}

/** Days compared by when they are: as text, 10000-01-01 would sort before 2026. */
function dayAt(day: string): number {
  return dayToDate(day).getTime();
}

function dateToDay(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function plusDays(day: string, days: number): string {
  const date = dayToDate(day);
  date.setUTCDate(date.getUTCDate() + days);
  return dateToDay(date);
}

/** Months added as a calendar does: the 31st of a short month is its last day. */
function plusMonths(day: string, months: number): string {
  const date = dayToDate(day);
  const first = new Date(0);
  first.setUTCFullYear(date.getUTCFullYear(), date.getUTCMonth() + months, 1);
  const last = new Date(0);
  last.setUTCFullYear(first.getUTCFullYear(), first.getUTCMonth() + 1, 0);
  first.setUTCDate(Math.min(date.getUTCDate(), last.getUTCDate()));
  return dateToDay(first);
}

function startOf(day: string, unit: "week" | "month" | "year"): string {
  if (unit === "year") return `${day.slice(0, 4)}-01-01`;
  if (unit === "month") return `${day.slice(0, 7)}-01`;
  return plusDays(day, -((dayToDate(day).getUTCDay() + 6) % 7));
}

/** An instant, in microseconds since 1970, from its ISO text. */
function microsOf(text: string): bigint {
  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:\d{2})$/.exec(
      text,
    );
  if (!match) throw new Error(`not an instant: ${text}`);
  const [
    ,
    day = "",
    hour = "0",
    minute = "0",
    second = "0",
    fraction = "",
    zone = "Z",
  ] = match;
  const wall =
    dayToDate(day).getTime() +
    Number(hour) * 3_600_000 +
    Number(minute) * 60_000 +
    Number(second) * 1_000;
  const offset =
    zone === "Z"
      ? 0
      : (zone.startsWith("-") ? -1 : 1) *
        (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6))) *
        60_000;
  return BigInt(wall - offset) * 1_000n + BigInt(fraction.padEnd(6, "0"));
}

const DAY_IN_ZONE = new Map<string, Intl.DateTimeFormat>();

/** The day an instant falls on where the reader is. */
function localDay(micros: bigint, timeZone: string): string {
  let format = DAY_IN_ZONE.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    DAY_IN_ZONE.set(timeZone, format);
  }
  const ms = Number(
    micros / 1_000n - (micros < 0n && micros % 1_000n !== 0n ? 1n : 0n),
  );
  return format.format(new Date(ms));
}

/**
 * Text without case, one character at a time, as the database folds it:
 * a capital dotted I is a plain i, a final sigma a sigma.
 */
function folded(text: string): string {
  return Array.from(text, (char) => {
    const lower = char.toLowerCase();
    if (Array.from(lower).length === 1) return lower;
    return char === "İ" ? "i" : char;
  }).join("");
}

/* ------------------------------------------------------------------ */
/* The table, its rows, and what a condition means                    */
/* ------------------------------------------------------------------ */

const STAGES = ["Open", "Closed", "Waiting"] as const;
const TAGS = ["red", "Green", "blue, sky"] as const;

const KINDS: Readonly<Record<string, FilterKind>> = {
  title: "text",
  code: "text",
  stage: "text",
  amount: "number",
  due: "date",
  at: "datetime",
  done: "boolean",
  tags: "options",
};

type Row = {
  title: string | null;
  code: string | null;
  amount: string | null;
  due: string | null;
  at: string | null;
  done: boolean | null;
  stage: string | null;
  tags: string[] | null;
};

type Kept = Row & { id: string; at_micros: bigint | null; index: number };

function textOf(value: unknown): string | undefined {
  if (typeof value === "string") return value === "" ? undefined : value;
  if (typeof value === "number") return String(value);
  return undefined;
}

function listOf(value: unknown): string[] | undefined {
  const items = Array.isArray(value)
    ? (value as string[])
    : typeof value === "string" && value !== ""
      ? [value]
      : undefined;
  return items && items.length > 0 ? items : undefined;
}

type Range = { start: string; end: string };

/** The days a date condition names, `[start, end)`, or none when it names none. */
function rangeOf(
  value: unknown,
  within: boolean,
  today: string,
): Range | undefined {
  let mode: string;
  let days = 0;
  let date: string | undefined;
  if (typeof value === "string") {
    if (!isDay(value.slice(0, 10))) return undefined;
    mode = "exact";
    date = value.slice(0, 10);
  } else if (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "mode" in value
  ) {
    const spec = value as { mode: string; days?: number; date?: string };
    mode = spec.mode;
    days = spec.days ?? 0;
    date = spec.date;
  } else {
    return undefined;
  }
  const period = (unit: "week" | "month" | "year", offset: number): Range => {
    const first = startOf(today, unit);
    const start =
      unit === "week"
        ? plusDays(first, offset * 7)
        : plusMonths(first, unit === "year" ? offset * 12 : offset);
    return {
      start,
      end:
        unit === "week"
          ? plusDays(start, 7)
          : plusMonths(start, unit === "year" ? 12 : 1),
    };
  };
  const periods: Record<
    string,
    [unit: "week" | "month" | "year", offset: number]
  > = {
    this_week: ["week", 0],
    last_week: ["week", -1],
    next_week: ["week", 1],
    this_month: ["month", 0],
    last_month: ["month", -1],
    next_month: ["month", 1],
    this_year: ["year", 0],
    last_year: ["year", -1],
    next_year: ["year", 1],
  };
  if (within) {
    switch (mode) {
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
        return period(...(periods[mode] ?? ["week", 0]));
      default:
        return undefined;
    }
  }
  const named = periods[mode];
  if (named) return period(...named);
  switch (mode) {
    case "today":
      return { start: today, end: plusDays(today, 1) };
    case "yesterday":
      return { start: plusDays(today, -1), end: today };
    case "tomorrow":
      return { start: plusDays(today, 1), end: plusDays(today, 2) };
    case "days_ago":
      return { start: plusDays(today, -days), end: plusDays(today, -days + 1) };
    case "days_from_now":
      return { start: plusDays(today, days), end: plusDays(today, days + 1) };
    case "exact":
      return date !== undefined && isDay(date)
        ? { start: date, end: plusDays(date, 1) }
        : undefined;
    default:
      return undefined;
  }
}

type Reader = { timeZone: string; today: string };

/** Whether a row passes a condition: null when the condition cannot apply, and is left out. */
function passes(
  row: Kept,
  condition: FilterCondition,
  reader: Reader,
): boolean | null {
  const kind = KINDS[condition.column];
  if (kind === undefined) throw new Error(`no field ${condition.column}`);
  const { op, value } = condition;
  const x = row[condition.column as keyof Row];
  if (op === "is_empty" || op === "is_not_empty") {
    const empty =
      x === null || x === "" || (Array.isArray(x) && x.length === 0);
    return op === "is_empty" ? empty : !empty;
  }
  switch (kind) {
    case "boolean":
      return typeof value === "boolean" ? (x === true) === value : null;
    case "text": {
      const text = x as string | null;
      if (op === "is_any_of" || op === "is_none_of") {
        const items = listOf(value);
        if (!items) return null;
        const found = text !== null && items.includes(text);
        return op === "is_any_of" ? found : !found;
      }
      const wanted = textOf(value);
      if (wanted === undefined) return null;
      const [a, b] = [text === null ? null : folded(text), folded(wanted)];
      switch (op) {
        case "is":
          return a === b;
        case "is_not":
          return a !== b;
        case "contains":
          return a !== null && a.includes(b);
        case "not_contains":
          return a === null || !a.includes(b);
        case "starts_with":
          return a !== null && a.startsWith(b);
        case "ends_with":
          return a !== null && a.endsWith(b);
        default:
          throw new Error(op);
      }
    }
    case "number": {
      const n = x === null ? undefined : decimalOf(x as string);
      if (op === "is_between") {
        if (!Array.isArray(value)) return null;
        const [from, to] = value.map(filterNumber);
        if (from === undefined && to === undefined) return null;
        return (
          n !== undefined &&
          (from === undefined || compareDecimals(n, from) >= 0) &&
          (to === undefined || compareDecimals(n, to) <= 0)
        );
      }
      const wanted = filterNumber(value);
      if (wanted === undefined) return null;
      if (op === "is_not")
        return n === undefined || compareDecimals(n, wanted) !== 0;
      if (n === undefined) return false;
      const order = compareDecimals(n, wanted);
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
          throw new Error(op);
      }
    }
    case "date":
    case "datetime": {
      const day =
        x === null
          ? null
          : dayAt(
              kind === "date"
                ? (x as string)
                : localDay(row.at_micros ?? 0n, reader.timeZone),
            );
      if (op === "is_between") {
        if (!Array.isArray(value)) return null;
        const [from, to] = value.map((end) =>
          isDay(end.slice(0, 10)) ? dayAt(end.slice(0, 10)) : undefined,
        );
        if (from === undefined && to === undefined) return null;
        return (
          day !== null &&
          (from === undefined || day >= from) &&
          (to === undefined || day <= to)
        );
      }
      const range = rangeOf(value, op === "is_within", reader.today);
      if (!range) return null;
      const [start, end] = [dayAt(range.start), dayAt(range.end)];
      const inside = day !== null && day >= start && day < end;
      switch (op) {
        case "is":
        case "is_within":
          return inside;
        case "is_not":
          return !inside;
        case "is_before":
          return day !== null && day < start;
        case "is_after":
          return day !== null && day >= end;
        case "is_on_or_before":
          return day !== null && day < end;
        case "is_on_or_after":
          return day !== null && day >= start;
        default:
          throw new Error(op);
      }
    }
    case "options": {
      const have = (x as string[] | null) ?? [];
      if (op === "contains" || op === "not_contains") {
        const wanted = textOf(value);
        if (wanted === undefined) return null;
        const found = have.some((item) =>
          folded(item).includes(folded(wanted)),
        );
        return op === "contains" ? found : !found;
      }
      const items = listOf(value);
      if (!items) return null;
      const any = items.some((item) => have.includes(item));
      switch (op) {
        case "has_any_of":
          return any;
        case "has_none_of":
          return !any;
        case "has_all_of":
          return items.every((item) => have.includes(item));
        case "is_exactly":
          return (
            items.every((item) => have.includes(item)) &&
            have.every((item) => items.includes(item))
          );
        default:
          throw new Error(op);
      }
    }
    default:
      throw new Error(kind);
  }
}

function passesGroup(
  row: Kept,
  group: FilterGroup,
  reader: Reader,
): boolean | null {
  const results = group.conditions
    .map((node) =>
      "conditions" in node
        ? passesGroup(row, node, reader)
        : passes(row, node, reader),
    )
    .filter((result): result is boolean => result !== null);
  if (results.length === 0) return null;
  return group.conjunction === "and"
    ? results.every(Boolean)
    : results.some(Boolean);
}

/**
 * What a search reads of a text: neither case nor the accents of a Latin
 * letter, and ß as the two letters it stands for.
 */
function bare(text: string): string {
  return Array.from(folded(text), (char) => {
    const [letter = "", ...marks] = Array.from(char.normalize("NFD"));
    if (char === "ß") return "ss";
    if (char === "ı") return "i";
    // One letter in both its small forms.
    if (char === "ς") return "σ";
    return marks.length > 0 && /[a-z]/.test(letter) ? letter : char;
  }).join("");
}

/**
 * What a search looks for: its words, those after a quote together, up to the
 * next quote or to the end; past five of them, the whole as it was typed.
 */
function wordsOf(search: string): string[] {
  const words: string[] = [];
  let rest = search.trim();
  while (rest !== "") {
    const quote = rest.startsWith('"');
    const next = quote ? rest.indexOf('"', 1) : -1;
    const end = next === -1 ? rest.length : next;
    const together = quote ? rest.slice(1, end) : "";
    const taken =
      together === "" ? (rest.split(/\s/u)[0] ?? rest) : rest.slice(0, end + 1);
    words.push(together.trim() || taken);
    rest = rest.slice(taken.length).trim();
  }
  const apart = new Set(words.map((word) => word.toLowerCase()));
  return apart.size > 5 ? [search.trim()] : words;
}

/**
 * Whether a row holds each word of a search, wherever it is: in a text, an
 * option, a list joined by a space, a number, which may be typed with a comma,
 * or, from four characters on, a day.
 */
function found(row: Kept, search: string): boolean {
  const texts = [
    row.title,
    row.code,
    row.stage,
    row.tags === null ? null : row.tags.join(" "),
  ].flatMap((text) => (text === null ? [] : bare(text)));
  const amount = row.amount === null ? undefined : decimalOf(row.amount);
  const number = amount === undefined ? "" : canonical(amount);
  return wordsOf(search).every(
    (word) =>
      texts.some((text) => text.includes(bare(word))) ||
      number.includes(word.replace(/^([+-]?\d+),(\d*)$/, "$1.$2")) ||
      (/^[\d-]{4,}$/.test(word) && (row.due ?? "").includes(word)),
  );
}

type Sort = {
  column: "code" | "amount" | "due" | "at" | "done" | "stage";
  direction: "asc" | "desc";
  emptyFirst?: boolean | undefined;
};

/** A row's place under one sort: a key, or null for a row whose cell is empty. */
function sortKey(
  row: Kept,
  column: Sort["column"],
): string | Decimal | bigint | number | null {
  switch (column) {
    case "code":
      return row.code === null || row.code === "" ? null : folded(row.code);
    case "amount":
      return row.amount === null ? null : (decimalOf(row.amount) ?? null);
    case "due":
      return row.due;
    case "at":
      return row.at_micros;
    case "done":
      // A box never ticked sorts with the boxes unticked.
      return row.done === true ? 1 : 0;
    case "stage":
      return row.stage === null
        ? null
        : STAGES.indexOf(row.stage as (typeof STAGES)[number]) + 1;
  }
}

function compareKeys(
  a: NonNullable<ReturnType<typeof sortKey>>,
  b: typeof a,
): number {
  if (typeof a === "object" && typeof b === "object")
    return compareDecimals(a, b);
  return a < b ? -1 : a > b ? 1 : 0;
}

function ordered(rows: readonly Kept[], sorts: readonly Sort[]): Kept[] {
  return [...rows].sort((left, right) => {
    for (const { column, direction, emptyFirst } of sorts) {
      const [a, b] = [sortKey(left, column), sortKey(right, column)];
      if (a === null && b === null) continue;
      if (a === null) return emptyFirst ? -1 : 1;
      if (b === null) return emptyFirst ? 1 : -1;
      const order = compareKeys(a, b);
      if (order !== 0) return direction === "asc" ? order : -order;
    }
    return left.index - right.index;
  });
}

/* ------------------------------------------------------------------ */
/* Figures over the rows a question keeps                             */
/* ------------------------------------------------------------------ */

/** Every figure each field offers. */
const FIGURES: ReadonlyArray<{ column: string; fn: AggregateFn }> =
  Object.entries(KINDS).flatMap(([column, kind]) =>
    aggregateFunctionsFor(kind).map((fn) => ({ column, fn })),
  );

/** Those a group may show: a median reads its rows twice. */
const BY_GROUP = FIGURES.filter(({ fn }) => fn !== "median");

type Figure = number | string | null;

function atScale(value: Decimal, scale: number): bigint {
  return value.units * 10n ** BigInt(scale - value.scale);
}

/** A number as the database writes it: its digits, and how many are decimals. */
function written(figure: Figure): Decimal {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(figure));
  if (!match) throw new Error(`not a number as written: ${String(figure)}`);
  const [, sign = "", whole = "", fraction = ""] = match;
  const units = BigInt(`${whole}${fraction}`);
  return { units: sign === "-" ? -units : units, scale: fraction.length };
}

/** Whether `value` is `num / den` rounded to its own last digit. */
function roundsTo(value: Decimal, num: bigint, den: bigint): boolean {
  const gap = 2n * value.units * den - 2n * num * 10n ** BigInt(value.scale);
  return (gap < 0n ? -gap : gap) <= den;
}

/** Whether `value` is the square root of `num / den`, to its last digit or a part in 10^12. */
function rootOf(value: Decimal, num: bigint, den: bigint): boolean {
  const unit = 10n ** BigInt(value.scale + 12);
  const slack = value.units + 10n ** 12n;
  const [low, high] = [
    value.units * 10n ** 12n - slack,
    value.units * 10n ** 12n + slack,
  ];
  return (
    (low <= 0n || low * low * den <= num * unit * unit) &&
    num * unit * unit <= high * high * den
  );
}

/** `part / whole` in percent, two places, half away from zero, as a JSON number reads. */
function percentOf(part: number, whole: number): number | null {
  if (whole === 0) return null;
  const hundredths =
    (BigInt(part) * 20_000n + BigInt(whole)) / (2n * BigInt(whole));
  return Number(hundredths) / 100;
}

/** A filled value as distinct values are told apart, or nothing for an empty one. */
function filledKey(row: Kept, column: string): string | undefined {
  const value = row[column as keyof Row];
  if (
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  ) {
    return undefined;
  }
  if (column === "amount") {
    const number = decimalOf(value as string);
    return number && `${number.units.toString()}e${String(number.scale)}`;
  }
  if (column === "at") return String(row.at_micros);
  return JSON.stringify(value);
}

/**
 * What a figure over `rows` must be: a value, or for a mean, a median and
 * a deviation, which the database writes to a scale of its own, a test of
 * the number it wrote.
 */
type Expected = { is: Figure } | { holds: (value: Decimal) => boolean };

function expectedFigure(
  { column, fn }: { column: string; fn: AggregateFn },
  rows: readonly Kept[],
): Expected {
  const n = rows.length;
  const keys = rows.flatMap((row) => filledKey(row, column) ?? []);
  const checked = rows.filter((row) => row.done === true).length;
  const amounts = rows
    .flatMap((row) => (row.amount === null ? [] : [decimalOf(row.amount)]))
    .filter((amount) => amount !== undefined)
    .sort(compareDecimals);
  const days = rows.flatMap((row) => row.due ?? []).sort();
  const instants = rows
    .flatMap((row) => row.at_micros ?? [])
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const scale = Math.max(0, ...amounts.map((amount) => amount.scale));
  const total = amounts.reduce(
    (sum, amount) => sum + atScale(amount, scale),
    0n,
  );
  const exactly = (value: Decimal | undefined): Expected =>
    value === undefined
      ? { is: null }
      : { holds: (got) => compareDecimals(got, value) === 0 };
  const none = amounts.length === 0;
  switch (fn) {
    case "count_all":
      return { is: n };
    case "count_empty":
      return { is: n - keys.length };
    case "count_filled":
      return { is: keys.length };
    case "count_unique":
      return { is: new Set(keys).size };
    case "percent_empty":
      return { is: percentOf(n - keys.length, n) };
    case "percent_filled":
      return { is: percentOf(keys.length, n) };
    case "percent_unique":
      return { is: percentOf(new Set(keys).size, n) };
    case "checked":
      return { is: checked };
    case "unchecked":
      return { is: n - checked };
    case "percent_checked":
      return { is: percentOf(checked, n) };
    case "percent_unchecked":
      return { is: percentOf(n - checked, n) };
    case "sum":
      return exactly(none ? undefined : { units: total, scale });
    case "min":
      return exactly(amounts[0]);
    case "max":
      return exactly(amounts.at(-1));
    case "avg": {
      const den = 10n ** BigInt(scale) * BigInt(amounts.length);
      return none
        ? { is: null }
        : { holds: (got) => roundsTo(got, total, den) };
    }
    case "median": {
      const middle = Math.floor((amounts.length - 1) / 2);
      const [low, high] = [
        amounts[middle],
        amounts[amounts.length - 1 - middle],
      ];
      if (!low || !high) return { is: null };
      const num = atScale(low, scale) + atScale(high, scale);
      return { holds: (got) => roundsTo(got, num, 2n * 10n ** BigInt(scale)) };
    }
    case "std_dev": {
      if (amounts.length < 2) return { is: null };
      const count = BigInt(amounts.length);
      const squares = amounts.reduce(
        (sum, amount) => sum + atScale(amount, scale) ** 2n,
        0n,
      );
      const num = count * squares - total * total;
      const den = 10n ** BigInt(2 * scale) * count * (count - 1n);
      return { holds: (got) => rootOf(got, num, den) };
    }
    case "earliest":
    case "latest": {
      const pick = fn === "earliest" ? 0 : -1;
      if (column === "due") return { is: days.at(pick) ?? null };
      // An instant is compared as one, whatever offset it is written with.
      const instant = instants.at(pick);
      return { is: instant === undefined ? null : String(instant) };
    }
    case "date_range_days": {
      if (column === "due") {
        const [first, last] = [days[0], days.at(-1)];
        return {
          is:
            first === undefined || last === undefined
              ? null
              : (dayToDate(last).getTime() - dayToDate(first).getTime()) /
                86_400_000,
        };
      }
      const [first, last] = [instants[0], instants.at(-1)];
      if (first === undefined || last === undefined) return { is: null };
      const day = 86_400_000_000n;
      return { is: Number(((last - first) * 200n + day) / (2n * day)) / 100 };
    }
  }
}

/** Holds a figure the read engine gave to what it must be over `rows`. */
function expectFigure(
  item: { column: string; fn: AggregateFn },
  rows: readonly Kept[],
  got: Figure,
): void {
  const label = `${item.fn} of ${item.column}: ${String(got)}`;
  const expected = expectedFigure(item, rows);
  if ("holds" in expected) {
    expect(got, label).not.toBeNull();
    expect(expected.holds(written(got)), label).toBe(true);
    return;
  }
  const instant =
    item.column === "at" && (item.fn === "earliest" || item.fn === "latest");
  expect(
    instant && typeof got === "string" ? String(microsOf(got)) : got,
    label,
  ).toBe(expected.is);
}

/* ------------------------------------------------------------------ */
/* Generated rows and questions                                       */
/* ------------------------------------------------------------------ */

/** Characters whose case, width, or meaning to SQL is easy to get wrong. */
const TEXT_UNITS = [
  "a",
  "b",
  "A",
  "B",
  "z",
  "é",
  "É",
  "ß",
  "ẞ",
  "İ",
  "ı",
  "i",
  "I",
  "Σ",
  "σ",
  "ς",
  "Ж",
  "ж",
  "ǅ",
  "Ǆ",
  "Ω",
  "\u2126",
  "K",
  "\u212a",
  "\u212b",
  "中",
  "😀",
  " ",
  "%",
  "_",
  "\\",
  "'",
  '"',
  ",",
  ";",
  "-",
  "1",
  "0",
  "\t",
  "\n",
  "$1",
  "--",
];

const NOW = Date.now();
/** Days around today, most within a week or two, where weeks and months turn. */
const nearToday = fc
  .oneof(
    { weight: 3, arbitrary: fc.integer({ min: -9, max: 9 }) },
    fc.integer({ min: -45, max: 45 }),
  )
  .map((days) => dateToDay(new Date(NOW + days * 86_400_000)));
const anyDay = fc
  .tuple(
    fc.integer({ min: 1, max: 9999 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 31 }),
  )
  .map(
    ([year, month, day]) =>
      `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  )
  .filter(isDay);
/** The first and last days of this, last and next week and month, and the days beside them. */
const EDGES = (() => {
  const today = dateToDay(new Date(NOW));
  const firsts = (["week", "month"] as const).flatMap((unit) =>
    [-1, 0, 1, 2].map((offset) =>
      unit === "week"
        ? plusDays(startOf(today, "week"), offset * 7)
        : plusMonths(startOf(today, "month"), offset),
    ),
  );
  return [
    ...new Set(
      firsts.flatMap((first) => [-1, 0, 1].map((by) => plusDays(first, by))),
    ),
  ];
})();

const day = fc.oneof(
  { weight: 4, arbitrary: nearToday },
  { weight: 3, arbitrary: fc.constantFrom(...EDGES) },
  anyDay,
  fc.constantFrom(
    "2024-02-29",
    "2026-12-31",
    "2027-01-01",
    "0001-01-01",
    "9999-12-31",
  ),
);

const instant = fc
  .tuple(
    fc.oneof(
      {
        weight: 3,
        arbitrary: fc.integer({
          min: NOW - 9 * 86_400_000,
          max: NOW + 9 * 86_400_000,
        }),
      },
      fc.integer({ min: NOW - 45 * 86_400_000, max: NOW + 45 * 86_400_000 }),
      {
        weight: 3,
        arbitrary: fc
          .tuple(
            fc.constantFrom(...EDGES),
            fc.integer({ min: 0, max: 86_399_999 }),
          )
          .map(([edge, ms]) => dayToDate(edge).getTime() + ms),
      },
      fc.integer({ min: Date.UTC(1900, 0, 1), max: Date.UTC(2100, 0, 1) }),
    ),
    fc.constantFrom("", ".5", ".123456", ".000001"),
  )
  .map(
    ([ms, fraction]) =>
      `${new Date(Math.floor(ms / 1_000) * 1_000).toISOString().slice(0, 19)}${fraction}Z`,
  );

const decimal = fc.oneof(
  fc.integer({ min: -5, max: 5 }).map(String),
  fc
    .tuple(
      fc.constantFrom("", "-"),
      fc.bigInt({ min: 0n, max: 10n ** 24n }),
      fc.option(fc.stringMatching(/^\d{1,12}$/), { nil: undefined }),
    )
    .map(
      ([sign, whole, fraction]) =>
        `${sign}${whole.toString()}${fraction === undefined ? "" : `.${fraction}`}`,
    ),
);

const row: fc.Arbitrary<Row> = fc.record({
  title: fc.option(
    fc.string({ unit: fc.constantFrom(...TEXT_UNITS), maxLength: 6 }),
    { nil: null },
  ),
  code: fc.option(
    fc.string({
      unit: fc.constantFrom(..."abcABC019".split("")),
      minLength: 1,
      maxLength: 3,
    }),
    { nil: null },
  ),
  amount: fc.option(decimal, { nil: null }),
  due: fc.option(day, { nil: null }),
  at: fc.option(instant, { nil: null }),
  done: fc.option(fc.boolean(), { nil: null }),
  stage: fc.option(fc.constantFrom(...STAGES), { nil: null }),
  tags: fc.option(
    fc.uniqueArray(fc.constantFrom(...TAGS), { minLength: 1, maxLength: 3 }),
    { nil: null },
  ),
});

/** Zones whose day differs most from UTC's first: generation leans to the first. */
const ZONES = [
  "Pacific/Kiritimati",
  "Etc/GMT+12",
  "Pacific/Chatham",
  "Asia/Kathmandu",
  "America/St_Johns",
  "Europe/Paris",
  "UTC",
];

/** A text with its second character, or its only one, made `wildcard`. */
function wildcarded(text: string, wildcard: "_" | "%"): string {
  const chars = Array.from(text);
  chars.splice(chars.length > 1 ? 1 : 0, 1, wildcard);
  return chars.join("");
}

const PERIODS = [
  "this_week",
  "last_week",
  "next_week",
  "this_month",
  "last_month",
  "next_month",
] as const;

/**
 * A period that starts or ends beside a day a row falls on, where a range
 * one day short or long shows; today as read in UTC, a day from most zones.
 */
function periodAround(
  days: readonly string[],
): fc.Arbitrary<{ mode: (typeof PERIODS)[number] }> {
  const today = dateToDay(new Date(NOW));
  const near = PERIODS.filter((mode) => {
    const range = rangeOf({ mode }, false, today);
    return (
      range !== undefined &&
      days.some((held) =>
        [range.start, range.end].some(
          (edge) => held === edge || held === plusDays(edge, -1),
        ),
      )
    );
  });
  return fc
    .constantFrom(...(near.length > 0 ? near : PERIODS))
    .map((mode) => ({ mode }));
}

/** A value for a condition, often one the rows hold, as people filter. */
function valueFor(
  rows: readonly Row[],
  column: string,
  op: string,
  timeZone: string,
): fc.Arbitrary<FilterCondition["value"]> {
  const held = rows
    .map((item) => item[column as keyof Row])
    .filter((value) => value !== null);
  // Mostly a value a row holds: the edges of a range are where it errs.
  const some = <T>(fallback: fc.Arbitrary<T>) =>
    held.length === 0
      ? fallback
      : fc.oneof(fallback, {
          weight: 3,
          arbitrary: fc.constantFrom(...(held as T[])),
        });
  const kind = KINDS[column];
  if (op === "is_empty" || op === "is_not_empty") return fc.constant(undefined);
  switch (kind) {
    case "boolean":
      return fc.oneof(fc.boolean(), fc.constant("true"));
    case "text": {
      const text = some(
        fc.string({ unit: fc.constantFrom(...TEXT_UNITS), maxLength: 4 }),
      ).chain((text) =>
        typeof text !== "string"
          ? fc.constant(text)
          : fc.constantFrom(
              text,
              text.toUpperCase(),
              text.toLowerCase(),
              // Cut between characters, never inside one.
              Array.from(text).slice(1).join(""),
              Array.from(text).slice(0, -1).join(""),
              // A wildcard where the text has a character: it means itself.
              wildcarded(text, "_"),
              wildcarded(text, "%"),
              "",
            ),
      );
      return op === "is_any_of" || op === "is_none_of"
        ? fc.oneof(fc.array(text, { maxLength: 3 }), text)
        : fc.oneof(
            { weight: 6, arbitrary: text },
            fc.integer({ min: 0, max: 20 }),
            fc.constant(null),
          );
    }
    case "number": {
      const number = fc.oneof(
        some(decimal),
        fc.double({
          noNaN: true,
          noDefaultInfinity: true,
          min: -1e30,
          max: 1e30,
        }),
        fc.constantFrom(
          " 1e3 ",
          "+.5",
          "5.",
          "-0",
          "1e-7",
          "abc",
          "0x10",
          "",
          "1e9999",
          "0e9999",
        ),
      );
      return op === "is_between"
        ? fc
            .tuple(number, number)
            .map((ends) =>
              ends.map((end) => (typeof end === "number" ? String(end) : end)),
            )
        : number;
    }
    case "date":
    case "datetime": {
      // A day a row falls on, or for an instant the days around it.
      // A day a row falls on: for an instant, where the reader is, the
      // days beside it, and its day in UTC, which a zone moves.
      const days = (held as string[]).flatMap((value) => {
        if (kind === "date") return [value];
        const local = localDay(microsOf(value), timeZone);
        return [
          local,
          plusDays(local, -1),
          plusDays(local, 1),
          value.slice(0, 10),
        ];
      });
      const onDay =
        days.length === 0
          ? day
          : fc.oneof(day, { weight: 3, arbitrary: fc.constantFrom(...days) });
      const relative = fc.record(
        {
          mode: fc.oneof(
            fc.constantFrom(
              "this_week",
              "last_week",
              "next_week",
              "this_month",
              "last_month",
              "next_month",
            ),
            fc.constantFrom(
              "today",
              "yesterday",
              "tomorrow",
              "days_ago",
              "days_from_now",
              "this_week",
              "last_week",
              "next_week",
              "this_month",
              "last_month",
              "next_month",
              "this_year",
              "last_year",
              "next_year",
              "past_week",
              "past_month",
              "past_year",
              "past_days",
              "next_days",
              "exact",
            ),
          ),
          days: fc.integer({ min: 0, max: 400 }),
          date: onDay,
        },
        { requiredKeys: ["mode"] },
      );
      return op === "is_between"
        ? fc.tuple(
            fc.oneof({ weight: 4, arbitrary: onDay }, fc.constant("")),
            fc.oneof({ weight: 4, arbitrary: onDay }, fc.constant("")),
          )
        : fc.oneof(
            // An instant's day is where its zone moves it: name days the most.
            { weight: kind === "datetime" ? 6 : 2, arbitrary: onDay },
            { weight: 3, arbitrary: relative },
            { weight: 3, arbitrary: periodAround(days) },
            fc.constantFrom("2026-02-30", "soon", ""),
          );
    }
    case "options": {
      const tag = fc.constantFrom(...TAGS, "RED", "blue", "sky");
      return op === "contains" || op === "not_contains"
        ? fc.oneof(tag, fc.constantFrom("e", "UE", ", "))
        : fc.oneof(fc.array(tag, { maxLength: 3 }), tag);
    }
    default:
      return fc.constant(undefined);
  }
}

function conditionOn(
  rows: readonly Row[],
  timeZone: string,
): fc.Arbitrary<FilterCondition> {
  // Days and instants more often: their edges move with the reader's zone and day.
  const column = fc.oneof(
    fc.constantFrom(...Object.keys(KINDS)),
    fc.constantFrom("due", "at"),
  );
  return column.chain((column) =>
    fc
      .constantFrom(...filterOperatorsFor(KINDS[column] ?? "text"))
      .chain((op) =>
        fc.record({
          column: fc.constant(column),
          op: fc.constant(op),
          value: valueFor(rows, column, op, timeZone),
        }),
      )
      .map(({ value, ...rest }) =>
        value === undefined ? rest : { ...rest, value },
      ),
  );
}

type Question = {
  filter?: FilterGroup;
  sort: Sort[];
  search?: string;
  limit: number;
  offset: number;
  timeZone: string;
};

function questionOn(rows: readonly Row[]): fc.Arbitrary<Question> {
  return fc
    .constantFrom(...ZONES)
    .chain((timeZone) => questionIn(rows, timeZone));
}

/** A question asked from `timeZone`, whose filter aims at the days the rows fall on there. */
function questionIn(rows: readonly Row[], timeZone: string) {
  const group: fc.Arbitrary<FilterGroup> = fc.letrec<{ group: FilterGroup }>(
    (tie) => ({
      group: fc.record({
        conjunction: fc.constantFrom<"and" | "or">("and", "or"),
        conditions: fc.array(
          fc.oneof(
            { depthSize: "small", maxDepth: 2 },
            conditionOn(rows, timeZone),
            tie("group"),
          ),
          { maxLength: 3 },
        ),
      }),
    }),
  ).group;
  const searched = rows
    .flatMap((item) => [item.title, item.stage, ...(item.tags ?? [])])
    .filter((text): text is string => text !== null && /\p{L}/u.test(text));
  // Words a row holds, each in a field of its own.
  const word = fc
    .constantFrom(
      "a",
      ...rows.flatMap((item) => [
        item.title,
        item.code,
        item.stage,
        item.amount,
        item.due,
        ...(item.tags ?? []),
      ]),
    )
    .map((text) => text ?? "Open");
  const words = fc
    .tuple(word, word, fc.constantFrom(" ", ' "', '" '))
    .map(([one, other, between]) => `${one}${between}${other}`);
  return fc
    .record(
      {
        filter: group,
        sort: fc.uniqueArray(
          fc.record({
            column: fc.constantFrom<Sort["column"]>(
              "code",
              "amount",
              "due",
              "at",
              "done",
              "stage",
            ),
            direction: fc.constantFrom<"asc" | "desc">("asc", "desc"),
            emptyFirst: fc.boolean(),
          }),
          { maxLength: 3, selector: (sort) => sort.column },
        ),
        search: (searched.length === 0
          ? fc.constantFrom("a", "Open")
          : fc.constantFrom(...searched, "a", "Open")
        ).chain((text) =>
          fc.oneof(fc.constantFrom(text, wildcarded(text, "_")), words),
        ),
        limit: fc.oneof(fc.integer({ min: 1, max: 5 }), fc.constant(1_000)),
        offset: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 8 })),
        timeZone: fc.constant(timeZone),
      },
      { requiredKeys: ["sort", "limit", "offset", "timeZone"] },
    )
    .chain((question) =>
      // A search narrows to few rows, where a filter's edge shows less: one in four.
      fc.boolean().chain((searching) =>
        fc.boolean().map((also) => {
          if (question.search === undefined || (searching && also))
            return question;
          const { search: _search, ...rest } = question;
          return rest;
        }),
      ),
    );
}

/**
 * A question on one edge: a single condition on a day, an instant or a
 * number, its value one a row holds (an instant's day as the reader sees
 * it, or the day beside it), every row in view. Where a range is a day
 * short or a zone is ignored, the total shows it.
 */
function edgeQuestion(rows: readonly Row[]): fc.Arbitrary<Question> {
  return fc
    .tuple(
      fc.constantFrom(...ZONES),
      fc.constantFrom("due", "at", "amount", "title"),
    )
    .chain(([timeZone, column]) => {
      const held = rows.flatMap((item): string[] => {
        if (column === "title")
          return item.title === null || item.title === "" ? [] : [item.title];
        if (column === "amount")
          return item.amount === null ? [] : [item.amount];
        if (column === "due") return item.due === null ? [] : [item.due];
        if (item.at === null) return [];
        const local = localDay(microsOf(item.at), timeZone);
        return [local, plusDays(local, -1), plusDays(local, 1)];
      });
      const kind = KINDS[column] ?? "number";
      const usable = held.filter(
        (text) => kind === "number" || kind === "text" || isDay(text),
      );
      const value =
        usable.length === 0
          ? fc.constant("")
          : kind !== "text"
            ? fc.constantFrom(...usable)
            : // A text in another case, cut short, or with a wildcard in it.
              fc
                .constantFrom(...usable)
                .chain((text) =>
                  fc.constantFrom(
                    text,
                    text.toUpperCase(),
                    text.toLowerCase(),
                    Array.from(text).slice(1).join(""),
                    Array.from(text).slice(0, -1).join(""),
                    wildcarded(text, "_"),
                  ),
                );
      const ops = filterOperatorsFor(kind).filter(
        (op) => op !== "is_empty" && op !== "is_not_empty",
      );
      return fc.constantFrom(...ops).chain((op) => {
        // A range is a pair, which a period is not: a read refuses one.
        const aimed: fc.Arbitrary<FilterCondition["value"]> =
          op === "is_between"
            ? fc.tuple(value, fc.oneof(value, fc.constant("")))
            : op === "is_any_of" || op === "is_none_of"
              ? fc.array(value, { minLength: 1, maxLength: 2 })
              : value;
        return fc
          .oneof(
            { weight: 3, arbitrary: aimed },
            kind === "date" || kind === "datetime"
              ? op === "is_between"
                ? aimed
                : periodAround(held)
              : aimed,
          )
          .map((chosen) => ({
            filter: {
              conjunction: "and" as const,
              conditions: [{ column, op, value: chosen }],
            },
            sort: [{ column: "code" as const, direction: "asc" as const }],
            limit: 1_000,
            offset: 0,
            timeZone,
          }));
      });
    });
}

const world = fc.array(row, { maxLength: 14, size: "max" }).chain((rows) =>
  fc.record({
    rows: fc.constant(rows),
    questions: fc.array(fc.oneof(questionOn(rows), edgeQuestion(rows)), {
      minLength: 1,
      maxLength: 5,
    }),
  }),
);

/* ------------------------------------------------------------------ */
/* The router                                                         */
/* ------------------------------------------------------------------ */

const suffix = randomBytes(6).toString("hex");

function todayIn(timeZone: string): string {
  return localDay(BigInt(Date.now()) * 1_000n, timeZone);
}

describe("reads, against a model of what they mean", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const owner = browserFactory({ db: () => db, env, hub })();
  let baseId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("read_model");
    db = created.db;
    close = created.close;
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: "correct horse battery staple",
    });
    await enrollTotp(owner);
    baseId = (await owner.call().catalog.createBase({ name: "Model" })).id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  /** A table of its own for one run, with the rows written in their order. */
  async function tableWith(
    rows: readonly Row[],
  ): Promise<{ tableId: string; kept: Kept[] }> {
    const tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: `Model ${randomBytes(4).toString("hex")}`,
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "code", label: "Code", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "due", label: "Due", fieldType: "date" },
          { name: "at", label: "At", fieldType: "datetime" },
          { name: "done", label: "Done", fieldType: "boolean" },
          {
            name: "stage",
            label: "Stage",
            fieldType: "single_select",
            options: [...STAGES],
          },
          {
            name: "tags",
            label: "Tags",
            fieldType: "multi_select",
            options: [...TAGS],
          },
        ],
      })
    ).id;
    const ids =
      rows.length === 0
        ? []
        : (
            await owner.call().rows.insertMany({
              tableId,
              rows: rows.map((values) => ({ ...values })),
            })
          ).ids;
    return {
      tableId,
      kept: rows.map((values, index) => ({
        ...values,
        id: ids[index] ?? "",
        index,
        at_micros: values.at === null ? null : microsOf(values.at),
      })),
    };
  }

  it(
    "keeps what is written, and answers each filter, sort, search and page as the model does",
    async () => {
      await fc.assert(
        fc.property(world, async ({ rows, questions }) => {
          const { tableId, kept } = await tableWith(rows);
          // What was written reads back as it was written, in its order.
          const whole = await owner.call().rows.read({ tableId, limit: 1_000 });
          expect(whole.rows.map((read) => read.id)).toEqual(
            kept.map((item) => item.id),
          );
          for (const [at, read] of whole.rows.entries()) {
            const written = kept[at];
            if (!written) continue;
            expect({
              title: read.title ?? null,
              code: read.code ?? null,
              amount:
                typeof read.amount === "string"
                  ? decimalOf(read.amount)
                  : (read.amount ?? null),
              due: read.due ?? null,
              at:
                typeof read.at === "string"
                  ? microsOf(read.at)
                  : (read.at ?? null),
              done: read.done ?? null,
              stage: read.stage ?? null,
              tags:
                Array.isArray(read.tags) && read.tags.length > 0
                  ? read.tags
                  : null,
            }).toEqual({
              title:
                written.title === ""
                  ? read.title === null
                    ? null
                    : ""
                  : written.title,
              code: written.code,
              amount:
                written.amount === null ? null : decimalOf(written.amount),
              due: written.due,
              at: written.at_micros,
              done: written.done,
              stage: written.stage,
              tags: written.tags,
            });
          }
          for (const question of questions) {
            const { filter, search, timeZone } = question;
            const before = todayIn(timeZone);
            const page = await owner.call().rows.read({ tableId, ...question });
            // The figures over the same rows, asked as the footer asks them.
            const figures: Figure[] = [];
            for (const items of [FIGURES.slice(0, 30), FIGURES.slice(30)]) {
              const { values } = await owner.call().rows.aggregate({
                tableId,
                items: [...items],
                timeZone,
                ...(filter === undefined ? {} : { filter }),
                ...(search === undefined ? {} : { search }),
              });
              figures.push(...(values as Figure[]));
            }
            // And those of each group, level by level, as a grouped grid and
            // a kanban ask them.
            const told = new Map<string, Figure[]>();
            for (let from = 0; from < BY_GROUP.length; from += 30) {
              const { groups } = await owner.call().rows.aggregate({
                tableId,
                by: [
                  { column: "stage", direction: "asc" },
                  { column: "done", direction: "desc" },
                ],
                items: BY_GROUP.slice(from, from + 30),
                timeZone,
                ...(filter === undefined ? {} : { filter }),
                ...(search === undefined ? {} : { search }),
              });
              for (const { keys, values } of groups) {
                const name = JSON.stringify(keys);
                told.set(name, [
                  ...(told.get(name) ?? []),
                  ...(values as Figure[]),
                ]);
              }
            }
            // A question asked over midnight where the reader is reads two days.
            if (todayIn(timeZone) !== before) continue;
            const reader = { timeZone, today: before };
            const kept1 = kept.filter(
              (item) =>
                (filter === undefined ||
                  passesGroup(item, filter, reader) !== false) &&
                (search === undefined || found(item, search)),
            );
            const expected = ordered(kept1, question.sort).slice(
              question.offset,
              question.offset + question.limit,
            );
            expect(page.total).toBe(kept1.length);
            expect(page.rows.map((read) => read.id)).toEqual(
              expected.map((item) => item.id),
            );
            for (const [at, item] of FIGURES.entries()) {
              expectFigure(item, kept1, figures[at] ?? null);
            }
            // A box never checked is with those unchecked.
            const pathsOf = (item: Kept) => [
              JSON.stringify([item.stage]),
              JSON.stringify([item.stage, item.done ?? false]),
            ];
            expect(new Set(told.keys())).toEqual(
              new Set(kept1.flatMap(pathsOf)),
            );
            for (const [name, figuresOf] of told) {
              const within = kept1.filter((item) =>
                pathsOf(item).includes(name),
              );
              for (const [at, item] of BY_GROUP.entries()) {
                expectFigure(item, within, figuresOf[at] ?? null);
              }
            }
          }
        }),
        RUN,
      );
    },
    TIMEOUT,
  );

  /** Decimals as people type them, and divisors whose quotients run long. */
  const operand = fc.oneof(
    { weight: 3, arbitrary: decimal },
    fc.integer({ min: 1, max: 9 }).map(String),
    fc.integer({ min: 10_001, max: 99_999_999 }).map(String),
    fc.constantFrom("0", "-0.000", "0.000000000001"),
  );

  function added(a: Decimal, b: Decimal, sign: bigint): Decimal {
    const scale = Math.max(a.scale, b.scale);
    return { units: atScale(a, scale) + sign * atScale(b, scale), scale };
  }

  /** `a / b` to 20 places, half away from zero, or nothing for a zero `b`. */
  function quotient(a: Decimal, b: Decimal): Decimal | null {
    if (b.units === 0n) return null;
    const sign = a.units < 0n !== b.units < 0n ? -1n : 1n;
    const num =
      (a.units < 0n ? -a.units : a.units) * 10n ** BigInt(b.scale + 20);
    const den = (b.units < 0n ? -b.units : b.units) * 10n ** BigInt(a.scale);
    return { units: sign * ((2n * num + den) / (2n * den)), scale: 20 };
  }

  it(
    "computes a sum, a difference and a product exactly, and a quotient to 20 places",
    async () => {
      const operations: ReadonlyArray<
        readonly [string, string, (a: Decimal, b: Decimal) => Decimal | null]
      > = [
        ["total", "{A} + {B}", (a, b) => added(a, b, 1n)],
        ["gap", "{A} - {B}", (a, b) => added(a, b, -1n)],
        [
          "product",
          "{A} * {B}",
          (a, b) => ({ units: a.units * b.units, scale: a.scale + b.scale }),
        ],
        ["ratio", "{A} / {B}", quotient],
      ];
      const tableId = (
        await owner.call().catalog.createTable({
          baseId,
          name: `Sums ${randomBytes(4).toString("hex")}`,
          columns: [
            { name: "a", label: "A", fieldType: "number" },
            { name: "b", label: "B", fieldType: "number" },
            ...operations.map(([name, formulaSource]) => ({
              name,
              label: name,
              fieldType: "formula" as const,
              formulaSource,
            })),
          ],
        })
      ).id;
      await fc.assert(
        fc.property(
          fc.array(
            fc.record({
              a: fc.option(operand, { nil: null, freq: 10 }),
              b: fc.option(operand, { nil: null, freq: 10 }),
            }),
            { minLength: 1, maxLength: 40 },
          ),
          async (pairs) => {
            const { ids } = await owner.call().rows.insertMany({
              tableId,
              rows: pairs.map((pair) => ({ ...pair })),
            });
            const page = await owner
              .call()
              .rows.read({ tableId, limit: 1_000 });
            const read = new Map(page.rows.map((row) => [row.id, row]));
            for (const [at, { a, b }] of pairs.entries()) {
              const row = read.get(ids[at] ?? "");
              expect(row, `row ${String(at)}`).toBeDefined();
              const [x, y] = [
                a === null ? undefined : decimalOf(a),
                b === null ? undefined : decimalOf(b),
              ];
              for (const [name, , compute] of operations) {
                const expected =
                  x === undefined || y === undefined ? null : compute(x, y);
                expect(
                  row?.[name] ?? null,
                  `${name} of ${String(a)} and ${String(b)}`,
                ).toBe(expected === null ? null : canonical(expected));
              }
            }
            await owner.call().rows.deleteMany({ tableId, rowIds: ids });
          },
        ),
        {
          ...RUN,
          // A quotient whose 21st decimal is a 4 that the engine's own
          // scale, rounded first, would turn into a 5.
          examples: [
            [
              [
                { a: "1", b: "20002" },
                { a: "-1", b: "20002" },
                { a: "1", b: "-20002" },
              ],
            ],
          ],
        },
      );
    },
    TIMEOUT,
  );
});
