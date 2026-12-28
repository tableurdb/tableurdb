import { canKeepValue, ownValue } from "@tableurdb/core";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { newRowFields } from "./new-row-fields";

/**
 * The fields a template may fill, in grid order. What a field of unique
 * values holds would serve once: the second row would be refused.
 */
export function templateFields(
  columns: readonly CatalogColumn[],
): CatalogColumn[] {
  return newRowFields(columns).filter(
    (column) => !column.isUnique && canKeepValue(column),
  );
}

/** What a row holds that a template may keep: its files and links stay. */
export function templateOfRow(
  row: RowItem,
  columns: readonly CatalogColumn[],
): Record<string, unknown> {
  return Object.fromEntries(
    templateFields(columns).flatMap((column) => {
      const value: unknown = ownValue(
        row as unknown as Record<string, unknown>,
        column.name,
      );
      return value === null || value === undefined || value === ""
        ? []
        : [[column.name, value]];
    }),
  );
}

/** What a template puts in a new row: the fields its reader may fill. */
export function valuesOfTemplate(
  values: Readonly<Record<string, unknown>>,
  columns: readonly CatalogColumn[],
): Record<string, unknown> {
  const fills = new Set(templateFields(columns).map((column) => column.name));
  return Object.fromEntries(
    Object.entries(values).filter(([name]) => fills.has(name)),
  );
}
