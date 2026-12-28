import { canKeepValue, rowHidden } from "@tableurdb/core";
import {
  grants,
  type CatalogColumn,
  type CatalogTable,
  type RowItem,
} from "../../lib/types";
import { editingOf, type Editing } from "../fields/field-editing";
import { cellLets, fieldTakesChanges } from "../table/cell-lets";
import type { TableContextValue } from "../table/table-context";

type Role = TableContextValue["role"];

/** Whoever may propose a change to rows of this table (ADR 0237). */
export function mayPropose(
  role: Role,
  table: Pick<CatalogTable, "external">,
): boolean {
  // A copy of a client's table takes no change: none is proposed there.
  return grants(role, "rows.comment") && !table.external?.synced;
}

/**
 * Whoever changes a row by proposing only: they may propose and may not
 * write. Where they look for a way to change a cell (its menu, the panel's
 * actions), proposing is offered; who writes is not shown it there.
 */
export function proposesOnly(
  role: Role,
  table: Pick<CatalogTable, "external">,
): boolean {
  return mayPropose(role, table) && !grants(role, "rows.write");
}

/**
 * What its reader may answer a waiting proposal with. `both`: every field
 * of it is theirs to change on this row, now. `decline`: the fields are
 * theirs but the row's state holds them (locked, signed, a step that fixes
 * them), so nobody can accept it while it lasts and the server still takes
 * a refusal: without it the proposal waited for ever with no button.
 * `none`: it is someone else's to answer.
 */
export function proposalAnswer(input: {
  role: Role;
  /** It changes fields its reader does not see. */
  partial: boolean;
  names: readonly string[];
  columns: readonly CatalogColumn[];
  row: RowItem;
  states: TableContextValue["states"];
}): "both" | "decline" | "none" {
  const { row, states } = input;
  if (!grants(input.role, "rows.write") || input.partial) return "none";
  const fields = input.names.map((name) =>
    input.columns.find((column) => column.name === name),
  );
  const theirs = fields.every(
    (column) =>
      column !== undefined &&
      fieldTakesChanges(column) &&
      !rowHidden(row, column.name),
  );
  if (!theirs) return "none";
  return fields.every(
    (column) => column !== undefined && cellLets(row, column, states),
  )
    ? "both"
    : "decline";
}

/** What the form of a proposal asks: every way of filling but a file's. */
const ASKED: ReadonlySet<Editing["by"]> = new Set([
  "typing",
  "date",
  "rating",
  "options",
  "checkbox",
  "people",
]);

/**
 * The fields of a row whose change may be proposed (ADR 0237): those a
 * form can ask, that its reader sees on this row. Whether they may write
 * them does not count: proposing is for who may not.
 */
export function proposalFields(
  columns: readonly CatalogColumn[],
  row: RowItem,
): CatalogColumn[] {
  return columns.filter(
    (column) =>
      !column.error &&
      canKeepValue(column) &&
      ASKED.has(editingOf(column.fieldType).by) &&
      !rowHidden(row, column.name),
  );
}
