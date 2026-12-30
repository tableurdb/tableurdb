/**
 * What a figure is to reach (ADR 0299): how a goal is written, in the unit of
 * the figure it is of, and how far the figure is along the way to it.
 */
import {
  aggregateKeepsFormat,
  durationFormatOf,
  type MeasuredColumn,
  numberFormatOf,
} from "./aggregate-display";
import { formatDuration, formatNumber } from "./cell-display";
import { compareDecimals, isDecimalString } from "./decimal";
import type { Locale } from "./locales";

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

/** Whether a figure is a duration, whose goal is typed as one: `7:30`. */
export function measuresDuration(
  fn: string,
  column: MeasuredColumn | undefined,
): boolean {
  return (
    (fn === "last" || aggregateKeepsFormat(fn)) &&
    durationFormatOf(column) !== undefined
  );
}

/**
 * A goal as its figure is written, in its unit and its language, with the
 * decimals it was given: one of 10.5 rows is not of 11.
 */
export function goalWritten(
  goal: string,
  fn: string,
  column: MeasuredColumn | undefined,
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
