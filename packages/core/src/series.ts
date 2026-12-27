/**
 * What comes after a few cells when someone drags them on: 1, 3 goes on
 * with 5; the 1st and the 8th with the 15th; Lot 1, Lot 2 with Lot 3.
 * Cells that begin no series have none, and are repeated instead.
 */
import { decimalSeries, isDecimalString, toDecimalString } from "./decimal";
import type { FieldType } from "./field-types";
import { isIsoDate, isIsoDateTime, utcMillis } from "./iso-date";
import {
  instantAtWall,
  instantText,
  readDayText,
  wallMillis,
} from "./typed-text";

const DAY_MS = 86_400_000;

/** The last two of a list; undefined when it holds fewer. */
function lastTwo<T>(values: readonly T[]): [T, T] | undefined {
  const [previous, last] = values.slice(-2);
  return previous === undefined || last === undefined
    ? undefined
    : [previous, last];
}

/** The terms from 1 to `count`, or nothing when one of them does not exist. */
function terms<T>(
  count: number,
  term: (index: number) => T | undefined,
): T[] | undefined {
  const found: T[] = [];
  for (let index = 1; index <= count; index += 1) {
    const value = term(index);
    if (value === undefined) return undefined;
    found.push(value);
  }
  return found;
}

function everyOf<T>(
  values: readonly unknown[],
  is: (value: unknown) => value is T,
): readonly T[] | undefined {
  return values.every(is) ? values : undefined;
}

const isText = (value: unknown): value is string => typeof value === "string";

function numberSeries(
  values: readonly unknown[],
  count: number,
): Array<string | number> | undefined {
  // Exact numbers come as decimal text: they extend exactly (ADR 0023).
  const decimals = lastTwo(everyOf(values, isDecimalString) ?? []);
  if (decimals) return decimalSeries(...decimals, count);
  const numbers = lastTwo(
    everyOf(values, (value) => typeof value === "number") ?? [],
  );
  if (!numbers) return undefined;
  const [previous, last] = numbers;
  return terms(count, (index) => last + (last - previous) * index);
}

/** A day as its month, counted from the year 0, and its place in it. */
function monthAndDay(day: string): { month: number; day: number } {
  return {
    month: Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1,
    day: Number(day.slice(8, 10)),
  };
}

function lengthOf(month: number): number {
  const next = utcMillis(Math.floor(month / 12), (month % 12) + 2, 0);
  return new Date(next).getUTCDate();
}

/** The calendar day at a time in UTC, if it is one a field takes. */
function dayAt(at: number): string | undefined {
  const day = new Date(at).toISOString().slice(0, 10);
  return isIsoDate(day) ? day : undefined;
}

/**
 * Days a whole number of months apart go on by the month, on the same day of
 * it or on its last one where it is shorter: 31 January and 28 February give
 * 31 March. Any others go on by the days between the last two.
 */
function daySeries(
  days: readonly string[],
  count: number,
): string[] | undefined {
  const two = lastTwo(days);
  if (!two) return undefined;
  const parts = days.map(monthAndDay);
  const kept = Math.max(...parts.map(({ day }) => day));
  const inMonth = (month: number) => Math.min(kept, lengthOf(month));
  const [previous, last] = two.map(monthAndDay) as [
    ReturnType<typeof monthAndDay>,
    ReturnType<typeof monthAndDay>,
  ];
  const months = last.month - previous.month;
  if (months !== 0 && parts.every(({ month, day }) => day === inMonth(month))) {
    return terms(count, (index) => {
      const month = last.month + months * index;
      return dayAt(
        utcMillis(Math.floor(month / 12), (month % 12) + 1, inMonth(month)),
      );
    });
  }
  const [from, to] = two.map((day) => Date.parse(day)) as [number, number];
  return terms(count, (index) => dayAt(to + (to - from) * index));
}

/**
 * Instants at one time of the day go on as days do, at that time on the
 * zone's clocks, summer and winter; any others by the time between the last
 * two.
 */
function instantSeries(
  instants: readonly string[],
  count: number,
  timeZone: string,
): string[] | undefined {
  const read = instants.map((instant) => {
    const fraction = /\.(\d+)/.exec(instant)?.[1] ?? "";
    const at = Date.parse(instant.replace(`.${fraction}`, ""));
    return { at, fraction, wall: wallMillis(at, timeZone) };
  });
  const two = lastTwo(read);
  if (!two) return undefined;
  const [previous, last] = two;
  const { fraction } = last;
  const partOf = (digits: string) => Number(`0.${digits}`);
  if (read.some((instant) => partOf(instant.fraction) !== partOf(fraction))) {
    return undefined;
  }
  const clock = last.wall - Math.floor(last.wall / DAY_MS) * DAY_MS;
  if (read.every(({ wall }) => (wall - clock) % DAY_MS === 0)) {
    const days = everyOf(
      read.map(({ wall }) => dayAt(wall - clock)),
      isText,
    );
    const next = days && daySeries(days, count);
    return (
      next &&
      terms(count, (index) =>
        instantText(
          instantAtWall(Date.parse(next[index - 1] ?? "") + clock, timeZone),
          fraction,
        ),
      )
    );
  }
  return terms(count, (index) =>
    instantText(last.at + (last.at - previous.at) * index, fraction),
  );
}

/** Digits a text counts with; more are a reference, not a count. */
const COUNTER = /(\d{1,15})/;
/** A time, or a quarter and its year: the figure after the last is another. */
const COMES_ROUND = /\d:\d|\b[QT][1-4]\W?\d{4}\b|\b\d{4}\W?[QT][1-4]\b/i;

/**
 * Texts that differ by one number alone go on by it, with the zeros it is
 * written with: INV-009 and INV-010 give INV-011.
 */
function textSeries(
  texts: readonly string[],
  count: number,
): string[] | undefined {
  const days = everyOf(
    texts,
    (text): text is string => typeof text === "string" && isIsoDate(text),
  );
  if (days) return daySeries(days, count);
  if (
    texts.some(
      (text) =>
        COMES_ROUND.test(text) ||
        /\d{16}/.test(text) ||
        readDayText(text, "day-first") !== undefined ||
        readDayText(text, "month-first") !== undefined,
    )
  ) {
    return undefined;
  }
  // Text, digits, text, digits…: the digits are at the odd places.
  const parts = texts.map((text) => text.split(COUNTER));
  const two = lastTwo(parts);
  if (!two) return undefined;
  const [previous, last] = two;
  const place = last.findIndex(
    (part, index) =>
      index % 2 === 1 && Number(part) !== Number(previous[index]),
  );
  const alike = parts.every(
    (part) =>
      part.length === last.length &&
      part.every((text, index) => index === place || text === last[index]),
  );
  if (place === -1 || !alike) return undefined;
  const written = parts.map((part) => part[place] ?? "");
  const width = written.some((digits) => /^0\d/.test(digits))
    ? (last[place] ?? "").length
    : 0;
  const to = Number(last[place]);
  const step = to - Number(previous[place]);
  return terms(count, (index) => {
    const next = to + step * index;
    if (next < 0 || !Number.isSafeInteger(next)) return undefined;
    const digits = String(next).padStart(width, "0");
    return last.map((part, at) => (at === place ? digits : part)).join("");
  });
}

/** The fields whose text can count; an address or a list's choice does not. */
const COUNTED_TEXT: ReadonlySet<FieldType> = new Set(["text", "long_text"]);

/**
 * The `count` values that go on from `values`, of a field of this type, with
 * its instants on the clocks of `timeZone`. Undefined when they begin no
 * series: fewer than two, a hole, no one step, or a term no field would take.
 */
export function seriesAfter(
  values: readonly unknown[],
  count: number,
  field: { fieldType: FieldType; timeZone: string },
): Array<string | number> | undefined {
  if (values.length < 2) return undefined;
  const { fieldType, timeZone } = field;
  if (fieldType === "date" || fieldType === "datetime") {
    const texts = everyOf(values, isText);
    if (fieldType === "date") {
      return texts?.every((text) => isIsoDate(text))
        ? daySeries(texts, count)
        : undefined;
    }
    return texts?.every((text) => isIsoDateTime(text))
      ? instantSeries(texts, count, timeZone)
      : undefined;
  }
  if (COUNTED_TEXT.has(fieldType)) {
    const texts = everyOf(values, isText);
    // `007` is a text that counts; `7` and `0.9`, numbers written in one.
    if (!texts?.every((text) => toDecimalString(text) === text)) {
      return texts && textSeries(texts, count);
    }
  }
  return numberSeries(values, count);
}
