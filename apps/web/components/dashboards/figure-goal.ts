/**
 * What a figure is to reach (ADR 0299): how a goal is typed, in the unit of
 * the figure it is of, and how far the figure is along the way to it.
 */
import {
  type CellRefusal,
  compareDecimals,
  isDecimalString,
  type Locale,
  numberToDecimal,
  readCellValue,
} from "@tableurdb/core";
import { editableNumber, readingIn } from "../../lib/cell-reading";
import {
  aggregateKeepsFormat,
  durationFormatOf,
  formatDuration,
  formatNumber,
  numberFormatOf,
} from "../../lib/format";
import type { CatalogColumn } from "../../lib/types";
import { durationText } from "../fields/field-editing";

/** A widget's goal, as its settings hold it. */
export type Goal = {
  value: string;
  /** What it is called, where that is not a goal. */
  name: string | null;
};

export function goalOf(config: Record<string, unknown>): Goal | null {
  const { goal, goalName } = config;
  if (!isDecimalString(goal)) return null;
  return {
    value: goal,
    name: typeof goalName === "string" && goalName !== "" ? goalName : null,
  };
}

/**
 * The goal a chart draws, its dates grouped by `period`: that of a month is
 * none of the weeks still drawn while the months are read (ADR 0300).
 */
export function goalDrawn(
  config: Record<string, unknown>,
  period: string | null | undefined,
): Goal | null {
  return (config.period ?? "day") === (period ?? "day") ? goalOf(config) : null;
}

/** Whether a figure is a duration, whose goal is typed as one: `7:30`. */
export function measuresDuration(
  fn: string,
  column: CatalogColumn | undefined,
): boolean {
  return (
    (fn === "last" || aggregateKeepsFormat(fn)) &&
    durationFormatOf(column) !== undefined
  );
}

const readGoal = (text: string, durations: boolean, locale: Locale) =>
  readCellValue(
    { fieldType: durations ? "duration" : "number", config: {} },
    text,
    readingIn(locale),
  );

/** Why what is typed is no goal: `50.000` reads two ways in German. */
export function goalRefusal(
  text: string,
  durations: boolean,
  locale: Locale,
): CellRefusal | undefined {
  const read = readGoal(text, durations, locale);
  return "refused" in read ? read.refused : undefined;
}

/**
 * A goal as typed in this language: null when nothing is, undefined where it
 * is no number.
 */
export function typedGoal(
  text: string,
  durations: boolean,
  locale: Locale,
): string | null | undefined {
  if (text.trim() === "") return null;
  const { value } = {
    value: undefined,
    ...readGoal(text, durations, locale),
  };
  return typeof value === "number"
    ? numberToDecimal(value)
    : isDecimalString(value)
      ? value
      : undefined;
}

/** The text a goal is typed as, which `typedGoal` reads back. */
export function goalText(
  goal: string,
  durations: boolean,
  locale: Locale,
): string {
  return durations && !goal.startsWith("-")
    ? durationText(Number(goal))
    : editableNumber(goal, locale);
}

/**
 * A goal as its figure is written, in its unit and its language, with the
 * decimals it was given: one of 10.5 rows is not of 11.
 */
export function goalWritten(
  goal: string,
  fn: string,
  column: CatalogColumn | undefined,
  locale: Locale,
): string {
  if (measuresDuration(fn, column)) {
    return formatDuration(Number(goal), locale, durationFormatOf(column));
  }
  if (fn.startsWith("percent")) {
    return formatNumber(goal, locale, { style: "percent" });
  }
  const format =
    fn === "last" || aggregateKeepsFormat(fn)
      ? numberFormatOf(column)
      : undefined;
  const decimals = goal.split(".")[1]?.length ?? 0;
  return formatNumber(
    goal,
    locale,
    format?.precision === undefined
      ? format
      : { ...format, precision: Math.max(format.precision, decimals) },
  );
}

export type GoalReach = {
  /** Of the goal, as it is written: never whole before it is reached. */
  percent: number | null;
  /** The part of the way done, from 0 to 1. */
  part: number;
};

/**
 * How far a figure is along the way to its goal. None where one of them is no
 * number, nor where the goal is nothing, or under it: no part of that is a way
 * there.
 */
export function goalReach(
  value: unknown,
  goal: string,
  /** Both are percentages: 40 % beside a goal of 80 % is not "50 %". */
  shares: boolean,
): GoalReach | null {
  const now =
    typeof value === "number" || isDecimalString(value)
      ? Number(value)
      : Number.NaN;
  const aim = Number(goal);
  if (!Number.isFinite(now) || !Number.isFinite(aim) || aim <= 0) return null;
  const done = now / aim;
  // Told by the numbers as they are kept: a share of them is a float.
  const reached =
    typeof value === "string" ? compareDecimals(value, goal) >= 0 : now >= aim;
  // Cut, not rounded, past what the division leaves behind the point.
  const cut = (scale: number) => Math.floor(done * 100 * scale + 1e-9) / scale;
  const whole = reached ? Math.max(100, cut(1)) : Math.min(99, cut(1));
  return {
    percent: shares || done < 0 ? null : done < 0.1 ? cut(10) : whole,
    part: Math.min(1, Math.max(0, done)),
  };
}
