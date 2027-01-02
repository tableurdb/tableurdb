import type { LinkedFrom } from "@tableurdb/core";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import type { FigureSearch } from "../dashboards/figure-address";
import type { CellValue } from "./table-context";

/**
 * How an address says that a table shows some rows and no other: those a link
 * names on one row, by the link's field (`by`) and the row that holds it
 * (`of`), or those behind a dashboard's figure (`behind`).
 */
export type LinkedAddress = {
  by?: string;
  of?: string;
  behind?: FigureSearch;
};

export function linkedAddress(
  column: Pick<CatalogColumn, "id">,
  rowId: string,
): LinkedAddress {
  return { by: column.id, of: rowId };
}

/** The table that holds the link, its field, and the row, as named. */
export type LinkedScope = {
  table: CatalogTable;
  column: CatalogColumn;
  rowId: string;
};

/**
 * What an address asks of a table's rows. Nothing for a field that is no
 * link to this table, or that the reader is not shown: the page then draws
 * the table as it is, and says of nothing that it is left out.
 */
export function linkedScope(
  tables: readonly CatalogTable[],
  tableId: string,
  address: LinkedAddress,
): LinkedScope | undefined {
  const { by, of: rowId } = address;
  if (!by || rowId === undefined) return undefined;
  for (const table of tables) {
    const column = table.columns.find(({ id }) => id === by);
    if (column) {
      return column.relation?.targetTableId === tableId
        ? { table, column, rowId }
        : undefined;
    }
  }
  return undefined;
}

/** The same, as the server is asked it. */
export function linkedFrom(
  scope: LinkedScope | undefined,
): LinkedFrom | undefined {
  return scope
    ? {
        tableId: scope.table.id,
        column: scope.column.name,
        rowId: scope.rowId,
      }
    : undefined;
}

/**
 * What a row added there takes so that it is one of them: the row they are
 * linked to, in the field that reads the link from this side. Nothing
 * without such a field, nor where the link names one row alone: the new one
 * would take the place of the row it shows.
 */
export function linkedPrefill(
  scope: LinkedScope | undefined,
  columns: readonly CatalogColumn[],
): Record<string, CellValue> {
  const relation = scope?.column.relation;
  if (!scope || !relation) return {};
  if (relation.kind === "one_to_many" && relation.direction === "forward") {
    return {};
  }
  const back = columns.find(({ id }) => id === relation.inverseColumnId);
  const written =
    back !== undefined &&
    !back.error &&
    back.access !== "read" &&
    // A client's row is linked from the table that holds its key.
    !scope.table.external;
  return written ? { [back.name]: [scope.rowId] } : {};
}
