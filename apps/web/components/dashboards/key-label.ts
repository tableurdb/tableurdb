import { type DateSpan, groupLabel } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { useLocale } from "../../lib/i18n";
import { rowStateWord } from "../fields/use-row-states";
import type { CatalogColumn } from "../../lib/types";
import type { People } from "../../lib/people";

/** A state of a circuit, by its key and the name the circuit gives it. */
export type RowStateName = { key: string; label: string };

/** A group's key as its reader reads it, in their language (`groupLabel`). */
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
    const voice = {
      locale,
      people,
      state: (key: string) => rowStateWord(states ?? [], key, i18n),
      none: t`No value`,
      quarter: (place: number, year: string) => {
        const quarter = String(place);
        return t`Q${quarter} ${year}`;
      },
    };
    return (key, fieldType, span, column) =>
      groupLabel(key, { fieldType, span, column }, voice);
  }, [i18n, locale, people, states, t]);
}
