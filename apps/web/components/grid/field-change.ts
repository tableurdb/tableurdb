import { isBlankCell, sameDocument } from "@tableurdb/core";
import type { LinkValue } from "../../lib/format";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { editingOf } from "../fields/field-editing";
import { cellLets } from "../table/cell-lets";
import type { CellUpdate, HeldValue } from "../table/row-writes";
import type { CellValue, TableContextValue } from "../table/table-context";
import { isEditableColumn } from "./grid-clipboard";
import { isSharedLink, linkedRows, linkRefusal } from "./grid-links";

/** What a change of one field writes in several rows, and what it leaves. */
export type FieldChange = {
  updates: CellUpdate[];
  /** Rows whose state, or a rule, keeps the field as it is. */
  locked: number;
  /** Rows that hold this value already. */
  same: number;
};

/**
 * Whether several rows may be given one value of this field: not its files,
 * nor a value each row keeps to itself, nor a link whose rows each go with
 * one row. `external`: the table is a client's.
 */
export function takesOneValue(
  column: CatalogColumn,
  external: boolean,
): boolean {
  if (column.isUnique) return false;
  if (column.relation) {
    return (
      isSharedLink(column) &&
      !(external && column.relation.direction === "inverse")
    );
  }
  return isEditableColumn(column) && editingOf(column.fieldType).by !== "files";
}

/** One value for a field in each of these rows; a link takes the rows named. */
export function planFieldChange(input: {
  rows: readonly RowItem[];
  column: CatalogColumn;
  value: CellValue | LinkValue[];
  states: TableContextValue["states"];
  external: boolean;
}): FieldChange {
  const { column, value, states, external } = input;
  const { name } = column;
  const change: FieldChange = { updates: [], locked: 0, same: 0 };
  for (const row of input.rows) {
    const before = (row[name as keyof RowItem] ?? null) as HeldValue;
    const links = column.relation ? linkedRows(row, column) : null;
    if (
      !cellLets(row, column, states) ||
      (links &&
        linkRefusal(column, links, value as LinkValue[], external) !== null)
    ) {
      change.locked += 1;
      continue;
    }
    const kept = links
      ? sameDocument(ids(links), ids(value as LinkValue[]))
      : sameDocument(before, value) ||
        (isBlankCell(before) && isBlankCell(value));
    if (kept) {
      change.same += 1;
      continue;
    }
    change.updates.push({ rowId: row.id, values: { [name]: value } });
  }
  return change;
}

const ids = (links: readonly LinkValue[]) => links.map((link) => link.id);
