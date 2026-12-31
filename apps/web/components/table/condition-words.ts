import {
  type FilterCondition,
  type FilterGroup,
  REMOVED_FIELD,
} from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useLocale } from "../../lib/i18n";
import type { People } from "../../lib/people";
import type { CatalogColumn } from "../../lib/types";
import { rowStateWord, useRowStates } from "../fields/use-row-states";
import { OPERATOR_LABELS, periodLabel } from "./filter-builder";
import { chipValueText, type ChipWords, filterChips } from "./filter-chips";
import { shownFilterValue } from "./filter-values";

/** What says conditions in words: "City is Paris", as a filter's chips do. */
export function useConditionWords(
  columns: readonly CatalogColumn[],
  people: People,
) {
  const { t, i18n } = useLingui();
  const { locale } = useLocale();
  const states = useRowStates();
  const chipWords: ChipWords = {
    me: t`Me`,
    checked: t`checked`,
    unchecked: t`unchecked`,
    period: (mode, op) => t(periodLabel(mode, op)),
    person: (id) => people.get(id)?.displayName,
    state: (key, of) => rowStateWord(of ?? states, key, i18n),
  };
  const one = ({ column: name, op, value }: FilterCondition) => {
    const column = columns.find((item) => item.name === name);
    return [
      column?.label ?? (name === REMOVED_FIELD ? t`Deleted field` : name),
      t(OPERATOR_LABELS[op]),
      chipValueText(
        { op, value: shownFilterValue(value, column, locale) },
        column,
        chipWords,
      ),
    ]
      .filter(Boolean)
      .join(" ");
  };
  const grouped = (count: number) =>
    plural(count, {
      one: "# grouped condition",
      other: "# grouped conditions",
    });
  /** The conditions of a filter that say something, each with its link. */
  const all = (group: FilterGroup | undefined) => {
    const { conjunction, chips } = filterChips(group);
    return chips
      .map((chip) =>
        chip.kind === "group" ? grouped(chip.count) : one(chip.condition),
      )
      .join(conjunction === "or" ? ` ${t`or`} ` : ` ${t`and`} `);
  };
  return { one, grouped, all };
}
