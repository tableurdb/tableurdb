import { rowStateWord, useRowStates } from "../fields/use-row-states";
import { useLingui } from "@lingui/react/macro";
import { useTable } from "../table/table-context";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { shownText } from "../../lib/formatted-text";
import { drawnFields } from "./card-fields";

/**
 * In words, what a cell draws: a box, and the state a row is in. Nothing for
 * any other field, which is written as its cell writes it.
 */
function useWordsOfDrawn() {
  const { t, i18n } = useLingui();
  const inView = useRowStates();
  return (value: unknown, column: CatalogColumn): string | undefined => {
    if (typeof value === "boolean") return value ? t`Yes` : t`No`;
    return column.fieldType === "row_state" && typeof value === "string"
      ? rowStateWord(column.states ?? inView, value, i18n)
      : undefined;
  };
}

/**
 * What a row says of itself where it is drawn too short to: its name, when it
 * is, and the fields the view chose. In a tooltip, so that a pointer resting
 * on it and the keyboard are told the same, without its panel.
 */
export function RowSays({
  row,
  name,
  when,
  columns,
}: {
  row: RowItem;
  name: string;
  /** Its days, or its hours. */
  when?: string | undefined;
  columns: readonly CatalogColumn[];
}) {
  const wordsOf = useWordsOfDrawn();
  const { t } = useLingui();
  const table = useTable();
  return (
    <div className="flex flex-col gap-0.5 break-words">
      {/* What it is drawn on is named so already. */}
      <div aria-hidden className="line-clamp-2 font-medium">
        {name}
      </div>
      {when ? <div>{when}</div> : null}
      {drawnFields(row, columns)
        .filter(({ error }) => error === null)
        .map(({ column, value }) => {
          const said = shownText(value, column, table.locale, table.people);
          return (
            <div key={column.name} className="line-clamp-3">
              {t`${{ field: column.label }}: ${{ value: wordsOf(value, column) ?? said }}`}
            </div>
          );
        })}
    </div>
  );
}
