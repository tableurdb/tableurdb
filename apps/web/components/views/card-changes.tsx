import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { onceMenuGivesBack } from "../../lib/menu-focus";
import { EditorPopover } from "../fields/editor-popover";
import { editingOf, opensPanel } from "../fields/field-editing";
import { cellLets } from "../table/cell-lets";
import { useTable } from "../table/table-context";
import { pickedOnCard } from "./card-fields";

/** What a card, or a line, lets its reader change without opening its row. */
export type CardChanges = {
  /** The fields it shows that may be changed on it, empty ones included. */
  columns: readonly CatalogColumn[];
  /** Changes one of them, beside its value; a box is ticked at once. */
  onValue: (column: CatalogColumn, value: Element) => void;
  /** The same from the card's menu, beside its button. */
  fromMenu: (column: CatalogColumn, button: Element | null) => void;
  /** The one being changed beside its value, which stays while it is emptied. */
  held: string | null;
  /** The editor of the field asked for, to draw in the card. */
  editor: ReactNode;
};

/**
 * The changes a card takes to the fields it shows, where `may` says so.
 * `onAsk` is told of each as it begins: it may take the row out of the view.
 */
export function useCardChanges(
  row: RowItem,
  shown: readonly CatalogColumn[],
  may: boolean,
  onAsk: () => void,
): CardChanges {
  const table = useTable();
  const [asked, setAsked] = useState<{ name: string; held: boolean } | null>(
    null,
  );
  const anchor = useRef<Element | null>(null);
  const columns = may
    ? shown.filter(
        (column) =>
          pickedOnCard(column.fieldType) && cellLets(row, column, table.states),
      )
    : [];
  const column = columns.find(({ name }) => name === asked?.name);
  // Taken from its reader meanwhile, it is asked for no more: its editor would
  // open by itself once it is given back.
  if (asked && !column) setAsked(null);

  function tick(column: CatalogColumn): boolean {
    if (editingOf(column.fieldType).by !== "checkbox") return false;
    const ticked = row[column.name as keyof RowItem] === true;
    void table.updateCells([
      { rowId: row.id, values: { [column.name]: !ticked } },
    ]);
    return true;
  }
  // The popover gives the keyboard back to the value it opened beside. That
  // has gone where the field was emptied, or taken from its reader: the card's
  // name takes it, or the line itself.
  const changing = column?.name;
  useEffect(() => {
    if (changing === undefined) return;
    const beside = anchor.current;
    const card = beside?.closest<HTMLElement>("[data-card], [data-line]");
    return () => {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (beside?.isConnected || document.activeElement !== document.body)
            return;
          const opener = card?.querySelector<HTMLElement>("[data-opens-card]");
          (opener ?? card)?.focus();
        }),
      );
    };
  }, [changing]);
  // Each choice is written as it is made, and may take the card elsewhere, its
  // editor with it: it stays until the last one is.
  const { holdPlaces } = table;
  const choosing = column !== undefined && opensPanel(column.fieldType);
  useEffect(
    () => (choosing ? holdPlaces() : undefined),
    [choosing, holdPlaces],
  );
  return {
    columns,
    onValue: (column, value) => {
      onAsk();
      if (tick(column)) return;
      anchor.current = value;
      setAsked({ name: column.name, held: true });
    },
    fromMenu: (column, button) => {
      onAsk();
      if (tick(column)) return;
      anchor.current = button;
      onceMenuGivesBack(() => setAsked({ name: column.name, held: false }));
    },
    held: asked?.held ? asked.name : null,
    editor: column ? (
      <EditorPopover
        anchor={anchor}
        column={column}
        row={row}
        onDone={() => setAsked(null)}
      />
    ) : null,
  };
}
