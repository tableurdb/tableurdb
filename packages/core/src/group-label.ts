/**
 * A group's key as people read it, in their language: under a chart's bar, in
 * a pivot table's line, and in a message an automation sends.
 */
import { formatAggregate, type MeasuredColumn } from "./aggregate-display";
import { type NamesOfPeople, peopleNames, yesOrNo } from "./cell-display";
import { groupsDates, spanLabel } from "./date-spans";
import { isDecimalString } from "./decimal";
import { intlTag, type Locale } from "./locales";
import type { DateSpan } from "./query/dialect";
import { stateSaid } from "./state-words";

/** Who reads it, and the words their language has for what no key says. */
export type GroupVoice = {
  locale: Locale;
  people: NamesOfPeople;
  /** What a row's state is called in its circuit. */
  state: (key: string) => string;
  /** The group of the rows that hold nothing. */
  none: string;
  quarter: (place: number, year: string) => string;
};

/**
 * A checkbox's yes or no, a date written out, the first day of a period named
 * as the period, people by their names, a row's state by its circuit's word, a
 * number as `column`, the field it groups by, writes it, and the group of rows
 * that hold nothing (`null`) named so.
 */
export function groupLabel(
  key: string | null,
  group: {
    fieldType: string | null;
    span?: DateSpan | null | undefined;
    column?: MeasuredColumn | undefined;
  },
  voice: GroupVoice,
): string {
  const { fieldType, span, column } = group;
  const { locale } = voice;
  if (key === null) return voice.none;
  if (fieldType === "user") return peopleNames(key, voice.people).join(", ");
  if (fieldType === "row_state") return voice.state(key);
  if (column?.states) return stateSaid(column.states, key, locale);
  // A formula's box as a box, its number as a number: by what it gives.
  if (fieldType === "boolean" || column?.kind === "boolean") {
    return key === "true" || key === "false"
      ? yesOrNo(key === "true", locale)
      : key;
  }
  if (groupsDates(fieldType) && /^\d{4}-\d{2}-\d{2}/.test(key)) {
    if (span) return spanLabel(key, span, locale, voice.quarter);
    return new Intl.DateTimeFormat(intlTag(locale), {
      dateStyle: "medium",
      // A key is a day, not an instant: at noon in London it is tomorrow
      // in Auckland.
      timeZone: "UTC",
    }).format(new Date(`${key.slice(0, 10)}T12:00:00Z`));
  }
  if (column?.kind === "number" && isDecimalString(key)) {
    // Any value of the field, as the greatest of them is.
    return formatAggregate(key, "max", column, locale);
  }
  return key;
}
