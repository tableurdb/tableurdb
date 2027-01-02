import { useLingui } from "@lingui/react/macro";
import type { Virtualizer } from "@tanstack/react-virtual";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { useCopy } from "../../lib/clipboard";
import { useGiveBack } from "../../lib/give-back";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { editingOf } from "../fields/field-editing";
import type { GridItem } from "./group-layout";
import type { GridSelection } from "./selection";
import type { RowsState } from "./use-rows";

/** The row being edited, and where it is drawn: as last seen, once gone. */
type HeldEdit = { row: RowItem; index: number; top: number };

/**
 * The row being edited, as last seen: it stays drawn, and its editor
 * open, while it is out of the rows read or scrolled out of view. Rows
 * added or removed around it move it: the edit goes with it
 * (`GridSelection.follow`). A field or a row that is gone ends the edit,
 * with nothing written, and gives back what was typed.
 */
export function useHeldEdit(input: {
  selection: GridSelection;
  columns: readonly CatalogColumn[];
  rows: RowsState;
  items: readonly GridItem[];
  /** Where a row of the view is shown; -1 in a folded group. */
  positionOfRow: (index: number) => number;
  rowVirtualizer: Virtualizer<HTMLDivElement, Element>;
  scroller: RefObject<HTMLDivElement | null>;
}): (rowId: string) => HeldEdit | null {
  const { selection, columns, rows, items } = input;
  const { t } = useLingui();
  const copy = useCopy();
  const lastSeen = useRef<HeldEdit | null>(null);
  const askedAfter = useRef<number | null>(null);

  // The grid itself gone, its view deleted or the session over: what its
  // editor held goes nowhere either.
  const giveBack = useGiveBack();
  const leave = useEffectEvent(() => giveBack(selection.takeDraft()));
  useEffect(() => () => leave(), []);

  // The rows read anew, because someone sorted or filtered the view
  // otherwise, or deleted it, take the grid off the screen, and its editor
  // with it. The edit goes on once they are drawn.
  const drawn = !rows.loading && !rows.error;
  const carry = useEffectEvent(() => {
    const { editing } = selection.getState();
    const text = selection.takeDraft();
    if (!editing || !text) return;
    const column = columns.find(({ name }) => name === editing.column);
    // A date is typed in parts, and opens on a date: its text is given back.
    if (column && editingOf(column.fieldType).by === "date") giveBack(text);
    else selection.carryEdit(text);
  });
  useLayoutEffect(() => {
    if (!drawn) carry();
  }, [drawn]);

  /** The edit can go nowhere: nothing is written, and the text comes back. */
  function giveUpEdit(rowId: string, reason: string) {
    if (selection.getState().editing?.rowId !== rowId) return;
    const text = selection.takeDraft().trim();
    // Gone before the keyboard moves: leaving an open editor saves it.
    flushSync(() => selection.update({ editing: null }));
    lastSeen.current = null;
    input.scroller.current?.focus({ preventScroll: true });
    toast.warning(reason, {
      duration: Number.POSITIVE_INFINITY,
      ...(text
        ? {
            description: t`What you typed: ${text}`,
            action: { label: t`Copy`, onClick: () => copy(text) },
          }
        : {}),
    });
  }

  /**
   * Read as the grid is drawn: an edit begun on a row out of sight has its
   * editor at once, or the next keys would have none to go to.
   */
  function heldEdit(rowId: string): HeldEdit | null {
    const last = lastSeen.current?.row.id === rowId ? lastSeen.current : null;
    const index = rows.indexOfRow(rowId);
    const row = index === undefined ? undefined : rows.rowAt(index);
    if (index === undefined || !row) return last;
    const line = items.findIndex(
      (item) => item.type === "row" && item.index === index,
    );
    const top = input.rowVirtualizer.measurementsCache[line]?.start;
    return { row, index, top: top ?? last?.top ?? 0 };
  }

  useLayoutEffect(() => {
    const { editing } = selection.getState();
    if (!editing) {
      lastSeen.current = null;
      return;
    }
    if (!columns.some(({ name }) => name === editing.column)) {
      const { rowId } = editing;
      queueMicrotask(() =>
        giveUpEdit(
          rowId,
          t`The field you were editing is gone. Nothing was saved.`,
        ),
      );
      return;
    }
    const index = rows.indexOfRow(editing.rowId);
    if (index !== undefined && input.positionOfRow(index) >= 0) {
      lastSeen.current = heldEdit(editing.rowId);
      return;
    }
    if (askedAfter.current === rows.version) return;
    askedAfter.current = rows.version;
    const { rowId } = editing;
    void rows.rowExists(rowId).then((exists) => {
      if (exists === false) {
        giveUpEdit(
          rowId,
          t`The row you were editing was deleted. Nothing was saved.`,
        );
      }
    });
  });

  return heldEdit;
}
