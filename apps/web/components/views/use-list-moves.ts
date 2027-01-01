import { useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { toast } from "sonner";
import { sayAndReport } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import { trpc } from "../../lib/trpc";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { Keep } from "../../lib/undo-stack";
import { whileUnsent } from "../../lib/unsent-changes";
import { groupLevels } from "../grid/group-layout";
import { groupTakes, valuesForGroup } from "../grid/group-values";
import { rowLets } from "../record/row-status-model";
import { cellLets, linkedRowLets } from "../table/cell-lets";
import { useMovedSince } from "../table/moved-since";
import { useTable } from "../table/table-context";
import { linkAbove } from "./list-lines";
import {
  type Holder,
  liesUnder,
  type ListPlace,
  listTree,
  withMoved,
} from "./list-moves";
import { useCarriedCards } from "./use-carried-cards";
import type { ViewProps } from "./view-common";

/**
 * The rows of a list as they are arranged by hand: under another by the link
 * the list nests by, and in the order rows keep of their own, where they keep
 * one. A row sent somewhere is drawn there while it is saved.
 */
export function useListMoves(
  props: ViewProps,
  parent: CatalogColumn | undefined,
  title: (row: RowItem) => string,
) {
  const { t } = useLingui();
  const table = useTable();
  const errorText = useErrorText();
  const movedSince = useMovedSince();
  const { carried, carry } = useCarriedCards(props.readsEnd);
  const { rows: read, onMoveRows, canEdit, allColumns } = props;
  const name = parent?.name;
  const rows = useMemo(
    () => withMoved(read, name, carried),
    [read, name, carried],
  );
  const tree = useMemo(() => listTree(rows, name), [rows, name]);
  const levels = groupLevels(name ? [{ column: name }] : [], allColumns);
  /** What a row is called that others are under, read or not. */
  const nameOf = ({ id, label }: Holder) => {
    const row = rows.find((one) => one.id === id);
    return row ? title(row) : (label ?? "");
  };
  const linkTo = (under: Holder | undefined) =>
    under ? [{ id: under.id, label: nameOf(under) }] : [];

  const places = canEdit && onMoveRows !== undefined;
  const nests =
    canEdit &&
    valuesForGroup([[]], levels, allColumns) !== null &&
    levels.length > 0;
  const mayPlace = (row: RowItem) =>
    places && rowLets(row, table.states, { fields: [] });
  const mayNest = (row: RowItem) =>
    nests && parent !== undefined && cellLets(row, parent, table.states);
  const leaves = (row: RowItem, { under }: ListPlace) =>
    tree.named(row.id) !== under?.id;
  const letsGo = (rowId: string | undefined) => {
    const holder = rows.find(({ id }) => id === rowId);
    return (
      !holder ||
      !parent ||
      linkedRowLets(
        holder,
        parent,
        Boolean(table.table.external),
        allColumns,
        table.states,
      )
    );
  };
  /**
   * Whether a row may go there, by who asks, its state and its fields, and by
   * the states of the rows it leaves and joins.
   */
  const goes = (row: RowItem, place: ListPlace) =>
    leaves(row, place)
      ? mayNest(row) &&
        letsGo(tree.named(row.id)) &&
        letsGo(place.under?.id) &&
        groupTakes(
          row,
          [linkTo(place.under)],
          levels,
          allColumns,
          table.people.members,
        )
      : mayPlace(row);

  /** The row that one names, read by itself where the view has not. */
  async function nextAbove(rowId: string): Promise<string | undefined> {
    const held = table.rowNow(rowId);
    if (held) return linkAbove(held, name);
    const { rows: found } = await trpc.rows.get.query({
      tableId: table.table.id,
      rowIds: [rowId],
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    return found[0] && linkAbove(found[0], name);
  }
  /**
   * Writes a row there. What changes is told from the row as the move before
   * left it, taken or not, and not from what was drawn meanwhile.
   */
  async function save(
    known: RowItem,
    { under, beside }: ListPlace,
    keep: Keep,
  ) {
    const changes = linkAbove(known, name) !== under?.id;
    if (
      changes &&
      under &&
      // Asked of the server for a row the view has not read: a page left
      // meanwhile would lose the move.
      (await whileUnsent(() => liesUnder(under.id, known.id, nextAbove)))
    ) {
      toast.error(
        t`Not moved: “${{ name: nameOf(under) }}” is itself under “${{ holder: title(known) }}”`,
      );
      return null;
    }
    const values = changes
      ? valuesForGroup([linkTo(under)], levels, allColumns)
      : {};
    if (!values) return null;
    const went = await table.carryRow(known.id, values, {
      to: beside,
      seen:
        changes && name
          ? { [name]: known[name as keyof RowItem] as never }
          : undefined,
      keep,
    });
    return went ? values : null;
  }

  /** Sends a row there, in one step to undo. Says whether it went. */
  function send(rowId: string, place: ListPlace): Promise<boolean> {
    const row = read.find(({ id }) => id === rowId);
    if (!row || !goes(row, place)) return Promise.resolve(false);
    const beside = mayPlace(row) ? place.beside : undefined;
    return carry(
      row,
      { to: place.under?.id ?? "", place: beside },
      (known, keep) =>
        save(known, { under: place.under, beside }, keep).catch(
          (cause: unknown) => {
            sayAndReport(cause, errorText);
            return null;
          },
        ),
    );
  }
  /** The row that one is under, as a name for it (`ListSlot`). */
  const seenIn = (rowId: string) => tree.named(rowId) ?? "";

  return {
    /** The rows read, each where it was last sent. */
    rows,
    tree,
    /** Whether a row dropped on a line goes under it, and beside it. */
    sides: { nests, places },
    movable: (row: RowItem) => mayPlace(row) || mayNest(row),
    nameOf,
    goes,
    send,
    seenIn,
    /** Sends a row there by hand, unless someone has moved it meanwhile. */
    drop: (
      rowId: string,
      place: ListPlace,
      seen: string | undefined,
    ): boolean => {
      const now = read.some(({ id }) => id === rowId)
        ? seenIn(rowId)
        : undefined;
      if (movedSince(seen, now, place.under?.id ?? "")) return false;
      void send(rowId, place);
      return true;
    },
  };
}
