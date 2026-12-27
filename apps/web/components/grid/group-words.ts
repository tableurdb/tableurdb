import { useLingui } from "@lingui/react/macro";
import { shownText } from "../../lib/formatted-text";
import type { CatalogColumn } from "../../lib/types";
import { rowStateWord } from "../fields/use-row-states";
import { useTable } from "../table/table-context";

/** A group, by the field it is of and the value its rows hold. */
export type GroupValue = { column: string; value: unknown; label: string };

/**
 * What a group's header says: its value as the cells of its field show it, a
 * person by their name, a duration in its format, a day written out, a box by
 * yes or no. Rows that hold nothing are named so.
 */
export function useGroupWords(columns: readonly CatalogColumn[]): {
  words: (group: GroupValue) => string;
  /** The same where nothing says which field it is of: a box names its own. */
  title: (group: GroupValue) => string;
} {
  const { t, i18n } = useLingui();
  const table = useTable();
  const columnOf = (group: GroupValue) =>
    columns.find((column) => column.name === group.column);
  const words = (group: GroupValue) => {
    const column = columnOf(group);
    const { value } = group;
    if (!column) return group.label || t`No value`;
    if (column.kind === "boolean") return value === true ? t`Yes` : t`No`;
    if (column.fieldType === "row_state" && typeof value === "string") {
      return rowStateWord(table.states, value, i18n);
    }
    // Instants are grouped by their day.
    const shown =
      column.kind === "datetime" ? { ...column, kind: "date" } : column;
    return shownText(value, shown, table.locale, table.people) || t`No value`;
  };
  return {
    words,
    title: (group) => {
      const column = columnOf(group);
      if (column?.kind !== "boolean") return words(group);
      return t`${{ field: column.label }}: ${{ value: words(group) }}`;
    },
  };
}
