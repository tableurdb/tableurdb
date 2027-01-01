/**
 * How a widget's goal is typed (ADR 0299), in the unit of the figure it is of
 * and its reader's language.
 */
import {
  type CellRefusal,
  type Goal,
  goalOf,
  isDecimalString,
  type Locale,
  numberToDecimal,
  readCellValue,
  toDecimalString,
} from "@tableurdb/core";
import { editableNumber, readingIn } from "../../lib/cell-reading";
import { durationText } from "../fields/field-editing";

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
    : editableNumber(toDecimalString(goal) ?? goal, locale);
}
