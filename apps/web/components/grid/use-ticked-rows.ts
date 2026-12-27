import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { RowItem } from "../../lib/types";
import { MAX_RANGE_ROWS } from "./grid-edits";
import type { RowsState } from "./use-rows";

const NONE: ReadonlySet<string> = new Set();

/** These rows ticked, or let go, among those that were. */
export function withTicks(
  ticked: ReadonlySet<string>,
  rowIds: readonly string[],
  value: boolean,
): ReadonlySet<string> {
  const next = new Set(ticked);
  for (const id of rowIds) {
    if (value) next.add(id);
    else next.delete(id);
  }
  return next;
}

/**
 * The rows ticked in the grid's margin. With Shift, a box ticks every row
 * from the one ticked last, as a file list does. A row the view no longer
 * holds (its value changed, someone deleted it) is not one of them: what is
 * done to the ticked rows is never done to one out of reach.
 */
export function useTickedRows(input: {
  rows: RowsState;
  /** The row shown at a place, folded groups aside, if it is read. */
  rowAt: (position: number) => RowItem | undefined;
  /** Where a row of the view is shown; -1 in a folded group. */
  positionOfRow: (index: number) => number;
  /** Reads the rows shown from one place to another. */
  waitFor: (from: number, to: number) => Promise<boolean>;
}) {
  const { rows, rowAt, positionOfRow, waitFor } = input;
  const { t } = useLingui();
  const [ticked, setTicked] = useState(NONE);
  /** The box pressed last: where a range starts. */
  const last = useRef<string | null>(null);
  // Ticks are of the rows on the sheet: another search or filter lets go of
  // them, or "Delete" would act on rows no longer in sight.
  const [tickedIn, setTickedIn] = useState(rows.reading);
  if (tickedIn !== rows.reading) {
    setTickedIn(rows.reading);
    if (ticked.size > 0) setTicked(NONE);
  }
  const held = useMemo(
    () =>
      ticked.size === 0
        ? []
        : rows.loadedRows().filter((row) => ticked.has(row.id)),
    [rows, ticked],
  );
  const heldIds = useMemo(() => new Set(held.map((row) => row.id)), [held]);

  const set = (rowIds: readonly string[], value: boolean) =>
    setTicked((current) => withTicks(current, rowIds, value));

  async function tickThrough(to: number, value: boolean) {
    const start = last.current ? rows.indexOfRow(last.current) : undefined;
    const from = start === undefined ? -1 : positionOfRow(start);
    if (from < 0) return;
    const first = Math.min(from, to);
    const count = Math.abs(to - from) + 1;
    if (count > MAX_RANGE_ROWS) {
      toast.error(
        plural(MAX_RANGE_ROWS, {
          one: "Select # row at most at once.",
          other: "Select # rows at most at once.",
        }),
      );
      return;
    }
    if (!(await waitFor(first, first + count - 1))) {
      toast.error(t`Could not load the rows selected`);
      return;
    }
    set(
      Array.from(
        { length: count },
        (_, offset) => rowAt(first + offset)?.id,
      ).filter((id) => id !== undefined),
      value,
    );
  }

  return {
    /** The ticked rows the view holds, in its order. */
    held,
    has: (rowId: string) => heldIds.has(rowId),
    /** A box pressed; `through`: with Shift, those before it too. */
    tick: (
      rowId: string,
      position: number,
      value: boolean,
      through = false,
    ) => {
      set([rowId], value);
      if (through && position >= 0) void tickThrough(position, value);
      last.current = rowId;
    },
    set,
    clear: () => setTicked(NONE),
  };
}
