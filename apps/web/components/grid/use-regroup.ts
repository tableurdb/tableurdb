import { formerPlace, type RowPlace } from "../../lib/row-place";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { useTable } from "../table/table-context";
import { type GroupLevel, groupPath, groupValuesOf } from "./group-layout";
import { valuesForGroup, valuesToMove } from "./group-values";

/**
 * Rows put in a group by hand, in a view that groups them: one added to a
 * group, one taken to another. A row is in a group by what its fields hold,
 * so moving it writes them.
 */
export function useRegroup(input: {
  levels: readonly GroupLevel[];
  columns: readonly CatalogColumn[];
  canEdit: boolean;
  rowAt: (index: number) => RowItem | undefined;
  /** Whether rows keep the order given by hand: not where the view sorts. */
  ordered: boolean;
}) {
  const { rowNow, carryRow } = useTable();
  const { levels, columns, rowAt, ordered } = input;
  /** Whether every field the groups are made by takes a value by hand. */
  const settable =
    levels.length > 0 &&
    valuesForGroup(
      levels.map(() => null),
      levels,
      columns,
    ) !== null;
  const groupOf = (row: RowItem) => groupPath(groupValuesOf(row, levels));

  /** Takes a row to a group, then beside another row where one is named. */
  function take(
    rowId: string,
    group: readonly unknown[],
    beside?: { place: RowPlace; from: number | undefined },
  ): void {
    const row = rowNow(rowId);
    const values = row && valuesToMove(row, group, levels, columns);
    if (!row || !values) return;
    const to =
      beside && ordered
        ? {
            place: beside.place,
            back: formerPlace(
              beside.from,
              rowAt,
              (next) => groupOf(next) === groupOf(row),
            ),
          }
        : undefined;
    void carryRow(rowId, values, to);
  }

  return {
    /** Whether rows go from a group to another. */
    canTake: settable && input.canEdit,
    take,
    /** The values that take a row to a group, or null where none do. */
    valuesTo: (row: RowItem, group: readonly unknown[]) =>
      valuesToMove(row, group, levels, columns),
    /** A row dropped on another goes to its group, and beside it. */
    drop: (rowId: string, place: RowPlace, from: number | undefined) => {
      const target = rowNow("before" in place ? place.before : place.after);
      if (target) take(rowId, groupValuesOf(target, levels), { place, from });
    },
    /**
     * What a row added to a group holds; null for a group that holds groups,
     * and where one of its fields takes no value by hand.
     */
    valuesIn: (group: readonly unknown[]) =>
      group.length === levels.length
        ? valuesForGroup(group, levels, columns)
        : null,
  };
}
