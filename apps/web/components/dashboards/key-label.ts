import { isDecimalString } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { formatAggregate, intlLocale, peopleNames } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { rowStateWord } from "../fields/use-row-states";
import { groupsDates, spanLabel, type DateSpan } from "./span-label";
import type { CatalogColumn } from "../../lib/types";
import type { People } from "../../lib/people";

/** A state of a circuit, by its key and the name the circuit gives it. */
export type RowStateName = { key: string; label: string };

/**
 * A group's key as its reader reads it, in their language: a checkbox's
 * yes or no, a date written out, the first day of a period named as the
 * period, people by their names, a row's state by its circuit's word, a
 * number as `column`, the field it groups by, writes it, and the group of
 * rows that hold nothing (`null`) named so.
 */
export function useKeyLabel(
  people: People,
  states?: readonly RowStateName[] | null,
): (
  key: string | null,
  fieldType: string | null,
  span?: DateSpan | null,
  column?: CatalogColumn,
) => string {
  const { t, i18n } = useLingui();
  const { locale } = useLocale();
  return useMemo(() => {
    const dates = new Intl.DateTimeFormat(intlLocale(i18n.locale), {
      dateStyle: "medium",
      // A key is a day, not an instant: at noon in London it is tomorrow
      // in Auckland.
      timeZone: "UTC",
    });
    return (key, fieldType, span, column) => {
      if (key === null) return t`No value`;
      if (fieldType === "user") return peopleNames(key, people).join(", ");
      if (fieldType === "row_state") {
        return rowStateWord(states ?? [], key, i18n);
      }
      // A formula's box as a box, its number as a number: by what it gives.
      if (fieldType === "boolean" || column?.kind === "boolean") {
        return key === "true" ? t`Yes` : key === "false" ? t`No` : key;
      }
      if (groupsDates(fieldType) && /^\d{4}-\d{2}-\d{2}/.test(key)) {
        if (span) {
          return spanLabel(key, span, i18n.locale, (place, year) => {
            const quarter = String(place);
            return t`Q${quarter} ${year}`;
          });
        }
        return dates.format(new Date(`${key.slice(0, 10)}T12:00:00Z`));
      }
      if (column?.kind === "number" && isDecimalString(key)) {
        // Any value of the field, as the greatest of them is.
        return formatAggregate(key, "max", column, locale);
      }
      return key;
    };
  }, [i18n, locale, people, states, t]);
}
