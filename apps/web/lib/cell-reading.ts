/**
 * How the screens read what a person types or pastes: with the decimal
 * mark of their language and their time zone, and what they are told when
 * a value is refused.
 */
import {
  isLocale,
  type CellRefusal,
  type DayOrder,
  type DecimalMark,
  type Locale,
  isListType,
} from "@tableurdb/core";
import { getLocalTimeZone } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useCallback } from "react";
import { intlLocale } from "./format";

/** What a value is read with: a reader's language, or a link's canonical text. */
export type Reading = {
  decimalMark?: DecimalMark;
  dayOrder?: DayOrder;
  timeZone: string;
  /** The language the cells it is read for are shown in. */
  shownIn?: Locale;
};

/** The decimal mark `Intl` uses for this language. */
function decimalMarkOf(locale: Locale): DecimalMark {
  const mark = new Intl.NumberFormat(intlLocale(locale))
    .formatToParts(1.1)
    .find((part) => part.type === "decimal")?.value;
  return mark === "," ? "," : ".";
}

/**
 * English dates are written both ways, so a typed date stays unset. The
 * other languages put the day before the month, as their own tags do.
 */
function dayFirst(locale: Locale): boolean {
  if (locale === "en") return false;
  const parts = new Intl.DateTimeFormat(intlLocale(locale), {
    day: "numeric",
    month: "numeric",
  }).formatToParts(new Date(Date.UTC(2026, 3, 5)));
  const day = parts.findIndex((part) => part.type === "day");
  const month = parts.findIndex((part) => part.type === "month");
  return day !== -1 && day < month;
}

/**
 * What a value typed or pasted by this reader is read with. `1,234` is a
 * thousand and more in English, a little over one where the comma is the
 * decimal mark.
 */
export function readingIn(locale: Locale): Reading {
  const dayOrder: DayOrder | undefined = dayFirst(locale)
    ? "day-first"
    : undefined;
  return {
    decimalMark: decimalMarkOf(locale),
    ...(dayOrder ? { dayOrder } : {}),
    timeZone: getLocalTimeZone(),
  };
}

/**
 * The same for a cell of a grid, where a number is taken as the field shows
 * it: `1.000`, which a German reads there as a thousand.
 */
export function readingInCell(locale: Locale): Reading {
  return { ...readingIn(locale), shownIn: locale };
}

/**
 * What a value given by a link or the page is read with: it was not written
 * in the reader's language, so its point is a decimal point.
 */
export function readingGiven(): Reading {
  return { timeZone: getLocalTimeZone() };
}

/** A number as an editor shows it: with the decimal mark of the language. */
export function editableNumber(text: string, locale: Locale): string {
  return decimalMarkOf(locale) === "," ? text.replace(".", ",") : text;
}

/**
 * A value a field of this type reads, in the reader's language, to show
 * with a refusal: what to write instead. None for a type whose values are
 * chosen rather than typed, or written in too many ways to show one.
 */
export function typedExample(
  fieldType: string,
  locale: Locale,
): string | undefined {
  switch (fieldType) {
    case "number":
      return editableNumber("1234.5", locale);
    case "date":
      return "2026-12-31";
    case "datetime":
      return "2026-12-31 14:30";
    case "duration":
      return "1:30";
    case "email":
      return "name@example.com";
    case "url":
      return "https://example.com";
    case "color":
      return "#1f3fae";
    default:
      return undefined;
  }
}

/**
 * What a person is told about a value refused for a field: why, and, when
 * the field's type says it, a value it takes (`typedExample`).
 */
export function useRefusedText(): (
  label: string,
  refused?: CellRefusal,
  fieldType?: string,
) => string {
  const { t, i18n } = useLingui();
  return useCallback(
    (label: string, refused?: CellRefusal, fieldType?: string) => {
      switch (refused?.code) {
        case "value_too_long":
          return t`“${{ field: label }}” holds at most ${{ limit: refused.limit }} characters`;
        case "value_out_of_range":
          return t`“${{ field: label }}” takes ${{ bounds: refused.bounds }}`;
        case "value_mismatch":
          return t`“${{ field: label }}” takes the form ${{ mask: refused.mask }}`;
        case "ambiguous_number":
          return t`“${{ field: label }}”: this number reads two ways. Write it without a thousands separator`;
        case "ambiguous_point":
          return t`“${{ field: label }}”: with a comma for decimals, a point here reads two ways. Write it 1234 or 1,234`;
        case "ambiguous_date":
          return t`“${{ field: label }}”: this date reads two ways. Write it YYYY-MM-DD, or set the field's date format`;
        case "ambiguous_person":
          return t`“${{ field: label }}”: two people share this name. Choose the one you mean in the list`;
        default:
          break;
      }
      const example = fieldType
        ? typedExample(fieldType, isLocale(i18n.locale) ? i18n.locale : "en")
        : undefined;
      if (example !== undefined) {
        switch (fieldType) {
          case "number":
            return t`“${{ field: label }}” takes a number, such as ${{ example }}`;
          case "date":
            return t`“${{ field: label }}” takes a date, such as ${{ example }}`;
          case "datetime":
            return t`“${{ field: label }}” takes a date and a time, such as ${{ example }}`;
          case "duration":
            return t`“${{ field: label }}” takes a duration in hours and minutes, such as ${{ example }}`;
          case "email":
            return t`“${{ field: label }}” takes an email address, such as ${{ example }}`;
          case "url":
            return t`“${{ field: label }}” takes a web address, such as ${{ example }}`;
          case "color":
            return t`“${{ field: label }}” takes a colour, such as ${{ example }}`;
          default:
            break;
        }
      }
      if (isListType(fieldType)) {
        return t`“${{ field: label }}” has no such option`;
      }
      if (fieldType === "rating") {
        return t`“${{ field: label }}” takes a whole number, such as 3`;
      }
      if (fieldType === "boolean") {
        return t`“${{ field: label }}” takes a yes or a no`;
      }
      if (fieldType === "user") {
        return t`“${{ field: label }}” takes a person of this base`;
      }
      return t`Invalid value for ${{ field: label }}`;
    },
    [t, i18n],
  );
}
