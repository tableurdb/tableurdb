import { linksOneRow, MAX_LINKS_WRITTEN } from "@tableurdb/core";
import { isLinkArray, type LinkValue } from "../../lib/format";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { CopiedCell } from "./copy-buffer";

/**
 * Why a range's gesture leaves a link cell as it is: the field is not the
 * person's to change; its rows go with one row only, and a copy would take
 * them from it; the cell names more rows than one write takes; it holds one
 * row and several were copied; what was copied names another table's rows;
 * or its rows are only chosen in the cell.
 */
export type LinkRefusal =
  "readOnly" | "exclusive" | "many" | "one" | "elsewhere" | "inCell";

/** A link the reader may change: field rules can make it read-only. */
export function isEditableLink(column: CatalogColumn): boolean {
  return Boolean(column.relation) && column.access !== "read";
}

/** Whether each row this link names goes with one row only. */
function isExclusive({ relation }: CatalogColumn): boolean {
  return relation?.kind === "one_to_many" && relation.direction === "inverse";
}

/**
 * A link a copy of the row may hold too. One whose rows each go with one row
 * only would be taken from the row copied.
 */
export function isSharedLink(column: CatalogColumn): boolean {
  return isEditableLink(column) && !column.error && !isExclusive(column);
}

/** The rows a link cell names. */
export function linkedRows(
  row: RowItem | undefined,
  column: CatalogColumn,
): LinkValue[] {
  const value: unknown = row?.[column.name as keyof RowItem];
  return isLinkArray(value) ? value : [];
}

/**
 * Why these rows cannot be written over those a link cell holds, if they
 * cannot. `external`: the table is a client's, whose links back are another
 * table's keys, written one cell at a time.
 */
export function linkRefusal(
  column: CatalogColumn,
  before: readonly LinkValue[],
  after: readonly LinkValue[],
  external: boolean,
): LinkRefusal | null {
  if (!isEditableLink(column) || column.error) return "readOnly";
  if (external && column.relation?.direction === "inverse") return "inCell";
  if (after.length > 0 && isExclusive(column)) return "exclusive";
  // What is written over must be something an undo can write back.
  if (Math.max(before.length, after.length) > MAX_LINKS_WRITTEN) return "many";
  return linksOneRow(column) && after.length > 1 ? "one" : null;
}

/** What a copied cell gives a link: rows of the table it names, or why not. */
export function pastedLinks(
  copied: CopiedCell | undefined,
  column: CatalogColumn,
  before: readonly LinkValue[],
  external: boolean,
): LinkValue[] | LinkRefusal {
  if (!isEditableLink(column)) return "readOnly";
  // A text names no row for sure: two rows may share a label.
  if (copied?.linkedTable === undefined) return "inCell";
  if (copied.linkedTable !== column.relation?.targetTableId) return "elsewhere";
  const after = isLinkArray(copied.value) ? copied.value : [];
  return linkRefusal(column, before, after, external) ?? after;
}
