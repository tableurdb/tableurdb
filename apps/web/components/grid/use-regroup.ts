import { toast } from "sonner";
import type { RowPlace } from "../../lib/row-place";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { whileUnsent } from "../../lib/unsent-changes";
import { useMovedSince } from "../table/moved-since";
import { useTable } from "../table/table-context";
import { type GroupLevel, groupPath, groupValuesOf } from "./group-layout";
import { useGroupRefusal } from "./group-refusal";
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
  /** Whether rows keep the order given by hand: not where the view sorts. */
  ordered: boolean;
}) {
  const { rowNow, carryRow, gesture } = useTable();
  const movedSince = useMovedSince();
  const refusalOf = useGroupRefusal();
  const { levels, columns, ordered } = input;
  /** Whether every field the groups are made by takes a value by hand. */
  const settable =
    levels.length > 0 &&
    valuesForGroup(
      levels.map(() => null),
      levels,
      columns,
    ) !== null;
  /** The group a row is in, by what it holds. */
  const seenIn = (row: RowItem) => groupPath(groupValuesOf(row, levels));

  /**
   * Takes a row to a group, then beside another row where one is named.
   * `seen` is the group it was in as it was picked up (`seenIn`). Sent while
   * an undo is still to be done, it goes after it, from where that leaves it.
   */
  function take(
    rowId: string,
    group: readonly unknown[],
    seen: string | undefined,
    place?: RowPlace,
  ): void {
    const row = rowNow(rowId);
    if (movedSince(seen, row && seenIn(row), groupPath(group))) return;
    const values = row && valuesToMove(row, group, levels, columns);
    if (!values) return;
    const refused = refusalOf(values);
    if (refused) {
      toast.error(refused);
      return;
    }
    void gesture(async (keep, undoing) => {
      if (undoing) await whileUnsent(() => undoing);
      const now = undoing ? rowNow(rowId) : row;
      const left = now && valuesToMove(now, group, levels, columns);
      if (left) {
        await carryRow(rowId, left, { to: ordered ? place : undefined, keep });
      }
    });
  }

  return {
    /** Whether rows go from a group to another. */
    canTake: settable && input.canEdit,
    take,
    seenIn,
    /** The values that take a row to a group, or null where none do. */
    valuesTo: (row: RowItem, group: readonly unknown[]) =>
      valuesToMove(row, group, levels, columns),
    /** A row dropped on another goes to its group, and beside it. */
    drop: (rowId: string, place: RowPlace, seen: string | undefined) => {
      const target = rowNow("before" in place ? place.before : place.after);
      if (target) take(rowId, groupValuesOf(target, levels), seen, place);
    },
    /**
     * What a row added to a group holds; null for a group that holds groups,
     * and where one of its fields takes no value by hand, or not this one.
     */
    valuesIn: (group: readonly unknown[]) => {
      if (group.length !== levels.length) return null;
      const values = valuesForGroup(group, levels, columns);
      return values && !refusalOf(values) ? values : null;
    },
  };
}
