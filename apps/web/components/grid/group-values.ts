import type { CatalogColumn, RowItem } from "../../lib/types";
import { dayValue } from "../views/view-days";
import { isEditableColumn } from "./grid-clipboard";
import { type GroupLevel, groupPath, groupValuesOf } from "./group-layout";

/**
 * What a row holds to be in a group: a value for each field the group is
 * made by, `group` giving them from the outermost level down. None when one
 * of these fields takes no value by hand (a formula, a link, a field its
 * reader may not change): no row can then be put in the group.
 *
 * Instants are grouped by their day: `row` keeps its own time of day.
 */
export function valuesForGroup(
  group: readonly unknown[],
  levels: readonly GroupLevel[],
  columns: readonly CatalogColumn[],
  row?: RowItem,
): Record<string, unknown> | null {
  const values: Record<string, unknown> = {};
  for (const [depth, value] of group.entries()) {
    const level = levels[depth];
    const column = columns.find((item) => item.name === level?.column);
    if (!level || !column || !isEditableColumn(column)) return null;
    values[column.name] =
      level.instant && typeof value === "string"
        ? dayValue(value, level.instant, row?.[column.name as keyof RowItem])
        : // Said, even for none: a field left out would take its default.
          (value ?? null);
  }
  return values;
}

/** The values that take a row to a group, of the levels where it is not. */
export function valuesToMove(
  row: RowItem,
  group: readonly unknown[],
  levels: readonly GroupLevel[],
  columns: readonly CatalogColumn[],
): Record<string, unknown> | null {
  const values = valuesForGroup(group, levels, columns, row);
  if (!values) return null;
  const held = groupValuesOf(row, levels);
  return Object.fromEntries(
    levels.flatMap(({ column }, depth) =>
      depth < group.length &&
      groupPath([held[depth]]) !== groupPath([group[depth]])
        ? [[column, values[column]]]
        : [],
    ),
  );
}
