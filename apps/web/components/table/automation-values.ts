import { isRelationType, WRITABLE_TYPES } from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";

/** The fields whose cells an automation writes from a text. */
export function writable(columns: readonly CatalogColumn[]): CatalogColumn[] {
  return columns.filter((column) =>
    (WRITABLE_TYPES as readonly string[]).includes(column.fieldType),
  );
}

/**
 * Those an action fills: their cells, and the fields of links. A client's row
 * holds a link when its own column is the key (`linkColumns`, on the server).
 */
export function filled(
  columns: readonly CatalogColumn[],
  external: boolean,
): CatalogColumn[] {
  const cells = new Set(writable(columns));
  return columns.filter(
    (column) =>
      cells.has(column) ||
      (isRelationType(column.fieldType) &&
        (!external ||
          (column.relation?.kind === "one_to_many" &&
            column.relation.direction === "forward"))),
  );
}

/**
 * What a field starts with when it is chosen: one of links to the rows the
 * action is about, that very row; any other, nothing yet.
 */
export function begunWith(
  column: CatalogColumn | undefined,
  rowsOf: string | undefined,
): string {
  return rowsOf !== undefined && column?.relation?.targetTableId === rowsOf
    ? "{{record_id}}"
    : "";
}
