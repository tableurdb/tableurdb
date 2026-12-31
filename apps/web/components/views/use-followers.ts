import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useRef } from "react";
import { toast } from "sonner";
import { sayAndReport } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import { trpc } from "../../lib/trpc";
import type { RowItem } from "../../lib/types";
import { useTable } from "../table/table-context";
import {
  filtersAfter,
  type Follower,
  followersOf,
  type Movable,
} from "./timeline-followers";
import type { DayField } from "./view-days";

/** How many of the rows that follow are named beside the offer. */
const NAMED = 3;
/** As many rows that come after others as are read at once. */
const READ_AT_MOST = 500;

/**
 * Offers to move the rows that come after one that was dropped later, where
 * they start too soon now. Nothing moves until it is asked: what follows a
 * delivery may have been agreed with someone. What moves is worked out again
 * then, from the rows as they are: the drop may have been undone meanwhile.
 */
export function useFollowers(input: {
  dependency: string | undefined;
  start: DayField | undefined;
  end: DayField | undefined;
  movable: (row: RowItem) => Movable | undefined;
  title: (row: RowItem) => string;
}): (rowId: string) => Promise<void> {
  const { t } = useLingui();
  const table = useTable();
  const errorText = useErrorText();
  const { dependency, start, end, movable, title } = input;
  const tableId = table.table.id;
  // One offer at a time, that of the last row dropped, and none once the
  // view is left, a drop still being saved then included: what it moved
  // could not be undone from another page.
  const last = useRef<string>(undefined);
  const offered = useRef<string | number>(undefined);
  const shown = useRef(false);
  const takeBack = () => {
    if (offered.current !== undefined) toast.dismiss(offered.current);
  };
  const leave = useEffectEvent(takeBack);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      last.current = undefined;
      leave();
    };
  }, []);
  const zone = {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  /**
   * The rows that come straight after any of these, in the whole table: one
   * the view leaves out comes after them too. Null where not all are read.
   */
  async function readAfter(
    column: string,
    ids: readonly string[],
  ): Promise<RowItem[] | null> {
    const filters = filtersAfter(column, ids);
    if (!filters) return null;
    const pages = await Promise.all(
      filters.map((filter) =>
        trpc.rows.read.query({
          tableId,
          filter,
          limit: READ_AT_MOST + 1,
          withTotal: false,
          ...zone,
        }),
      ),
    );
    const rows = new Map(
      pages.flatMap((page) => page.rows.map((row) => [row.id, row] as const)),
    );
    return rows.size > READ_AT_MOST ? null : [...rows.values()];
  }
  async function followers(
    rowId: string,
  ): Promise<{ name: string; found: readonly Follower[] }> {
    const none = { name: "", found: [] };
    if (!dependency || !start) return none;
    const { rows } = await trpc.rows.get.query({
      tableId,
      rowIds: [rowId],
      ...zone,
    });
    const [moved] = rows;
    if (!moved) return none;
    const found = await followersOf({
      moved,
      dependency,
      start,
      end,
      movable,
      read: (ids) => readAfter(dependency, ids),
    });
    return { name: title(moved), found: found ?? [] };
  }
  const say = (cause: unknown) => sayAndReport(cause, errorText);
  async function move(rowId: string) {
    const { found } = await followers(rowId);
    // Under other headers, where the view groups by one of these dates.
    await table.updateCells(
      found.map(({ row, values, seen }) => ({ rowId: row.id, values, seen })),
      { carries: true },
    );
  }
  async function offer(rowId: string) {
    if (!shown.current) return;
    last.current = rowId;
    takeBack();
    const { name, found } = await followers(rowId);
    if (found.length === 0 || last.current !== rowId) return;
    const names = found.slice(0, NAMED).map(({ row }) => title(row));
    // Each under a name of its own: one that is going away takes with it
    // what comes under its name.
    offered.current = toast.info(
      plural(found.length, {
        one: `# row to move after “${name}”, which ends later now`,
        other: `# rows to move after “${name}”, which ends later now`,
      }),
      {
        description:
          found.length > NAMED ? `${names.join(", ")}…` : names.join(", "),
        duration: 15_000,
        action: {
          label: t`Move after it`,
          onClick: () => void move(rowId).catch(say),
        },
      },
    );
  }
  return (rowId) => offer(rowId).catch(say);
}
