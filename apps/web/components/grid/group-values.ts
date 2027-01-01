import { isBlankCell, isLinkArray, linksOneRow } from "@tableurdb/core";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { HeldValue } from "../table/row-writes";
import { type Members, takes } from "../table/view-read";
import { dayValue } from "../views/view-days";
import { isEditableColumn } from "./grid-clipboard";
import { isSharedLink } from "./grid-links";
import { type GroupLevel, groupPath, groupValuesOf } from "./group-layout";

/**
 * What a row holds to be in a group: a value for each field the group is
 * made by, `group` giving them from the outermost level down. None when one
 * of these fields takes no value by hand (a formula, a link to several rows,
 * a field its reader may not change): no row can then be put in the group.
 *
 * Instants are grouped by their day: `row` keeps its own time of day.
 */
export function valuesForGroup(
  group: readonly unknown[],
  levels: readonly GroupLevel[],
  columns: readonly CatalogColumn[],
  row?: RowItem,
): Record<string, HeldValue> | null {
  const values: Record<string, HeldValue> = {};
  for (const [depth, value] of group.entries()) {
    const level = levels[depth];
    const column = columns.find((item) => item.name === level?.column);
    if (!level || !column) return null;
    if (linksOneRow(column) && isSharedLink(column)) {
      values[column.name] = isLinkArray(value) ? value : [];
      continue;
    }
    if (!isEditableColumn(column)) return null;
    // A new row cannot leave a required field empty: its default fills it, or
    // the person is asked.
    if (!row && column.required && (value ?? null) === null) continue;
    values[column.name] =
      level.instant && typeof value === "string"
        ? dayValue(value, level.instant, row?.[column.name as keyof RowItem])
        : // Said, even for none: a field left out would take its default.
          ((value ?? null) as HeldValue);
  }
  return values;
}

/**
 * The values that take a row to a group, of the levels where it is not: one
 * that takes no value by hand holds back no row that stays in it.
 */
export function valuesToMove(
  row: RowItem,
  group: readonly unknown[],
  levels: readonly GroupLevel[],
  columns: readonly CatalogColumn[],
): Record<string, HeldValue> | null {
  const held = groupValuesOf(row, levels);
  const changed = [...group.keys()].filter(
    (depth) => groupPath([held[depth]]) !== groupPath([group[depth]]),
  );
  return valuesForGroup(
    changed.map((depth) => group[depth]),
    changed.flatMap((depth) => levels[depth] ?? []),
    columns,
    row,
  );
}

/**
 * The field that would refuse the value a group gives it: none at all where
 * it asks for one, an option its list has lost, a person who has left the
 * base.
 */
export function fieldRefusing(
  values: Readonly<Record<string, HeldValue>>,
  columns: readonly CatalogColumn[],
  members: Members,
): CatalogColumn | undefined {
  return columns.find((column) => {
    const value = values[column.name];
    if (value === undefined) return false;
    if (isBlankCell(value)) return column.required;
    return !isLinkArray(value) && !takes(column, value, members);
  });
}

/** Whether the server would take a row to a group (`fieldRefusing`). */
export function groupTakes(
  row: RowItem,
  group: readonly unknown[],
  levels: readonly GroupLevel[],
  columns: readonly CatalogColumn[],
  members: Members,
): boolean {
  const values = valuesToMove(row, group, levels, columns);
  return values !== null && !fieldRefusing(values, columns, members);
}
