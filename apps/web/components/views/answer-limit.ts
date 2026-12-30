import {
  type ColumnConfig,
  formatDate,
  isLocale,
  type Locale,
  maskExample,
} from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { editableNumber } from "../../lib/cell-reading";

/** What of a field says its limits. */
type Limited = { fieldType: string; config: ColumnConfig };

/** A bound as its reader writes the value, or reads a day and a time. */
function boundText(
  bound: string | undefined,
  fieldType: string,
  locale: Locale,
): string | undefined {
  if (bound === undefined) return undefined;
  switch (fieldType) {
    case "number":
      return editableNumber(bound, locale);
    case "date":
      return formatDate(bound, locale, { format: "long" });
    case "datetime":
      return formatDate(bound, locale, { format: "long" }, true);
    default:
      return undefined;
  }
}

/**
 * What an answer must keep to, said under its field before anything is
 * typed: how many characters, how it is written, between what and what.
 * Nothing for a field with no limit of its own.
 */
export function useAnswerLimit(): (column: Limited) => string | undefined {
  const { t, i18n } = useLingui();
  const locale = isLocale(i18n.locale) ? i18n.locale : "en";
  return ({ fieldType, config }) => {
    if (fieldType === "text") {
      // A pattern says how long the value is, too.
      if (config.mask !== undefined) {
        return t`Written like ${{ example: maskExample(config.mask) }}`;
      }
      return config.maxLength === undefined
        ? undefined
        : plural(config.maxLength, {
            one: "# character at most",
            other: "# characters at most",
          });
    }
    const least = boundText(config.min, fieldType, locale);
    const most = boundText(config.max, fieldType, locale);
    const days = fieldType !== "number";
    if (least !== undefined && most !== undefined) {
      return days
        ? t`Between ${{ least }} and ${{ most }}`
        : t`From ${{ least }} to ${{ most }}`;
    }
    if (least !== undefined) {
      return days ? t`${{ least }} or later` : t`${{ least }} or more`;
    }
    if (most !== undefined) {
      return days ? t`${{ most }} or earlier` : t`${{ most }} or less`;
    }
    return undefined;
  };
}

/**
 * How many characters an answer holds of those its field takes, as the
 * server counts them; nothing for a field that counts none, or a pattern.
 */
export function charactersTyped(
  { fieldType, config }: Limited,
  answer: unknown,
): { typed: number; most: number } | undefined {
  return fieldType === "text" &&
    config.maxLength !== undefined &&
    config.mask === undefined &&
    typeof answer === "string" &&
    answer !== ""
    ? { typed: Array.from(answer).length, most: config.maxLength }
    : undefined;
}
