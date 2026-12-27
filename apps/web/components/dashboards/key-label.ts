import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { intlLocale, peopleNames } from "../../lib/format";
import type { Collaborator } from "../../lib/types";
import { rowStateWord } from "../fields/use-row-states";
import { groupsDates, spanLabel, type DateSpan } from "./span-label";

/** A state of a circuit, by its key and the name the circuit gives it. */
export type RowStateName = { key: string; label: string };

/**
 * A group's key as its reader reads it, in their language: a checkbox's
 * yes or no, a date written out, the first day of a period named as the
 * period, people by their names, a row's state by its circuit's word, and
 * the group of rows that hold nothing (`null`) named so.
 */
export function useKeyLabel(
  people: ReadonlyMap<string, Collaborator>,
  states?: readonly RowStateName[] | null,
): (
  key: string | null,
  fieldType: string | null,
  span?: DateSpan | null,
) => string {
  const { t, i18n } = useLingui();
  return useMemo(() => {
    const dates = new Intl.DateTimeFormat(intlLocale(i18n.locale), {
      dateStyle: "medium",
    });
    return (key, fieldType, span) => {
      if (key === null) return t`No value`;
      if (fieldType === "user") return peopleNames(key, people).join(", ");
      if (fieldType === "row_state") {
        return rowStateWord(states ?? [], key, i18n);
      }
      if (fieldType === "boolean") {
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
      return key;
    };
  }, [i18n, people, states, t]);
}

/** Whether a widget's groups are people, whom their names must be read for. */
export function groupsPeople(
  data:
    | { kind: string; keyTypes?: Readonly<Record<string, string | null>> }
    | undefined,
): boolean {
  return Object.values(data?.keyTypes ?? {}).includes("user");
}
