import {
  type KeyboardEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { onceMenuGivesBack } from "../../lib/menu-focus";
import type { CatalogColumn } from "../../lib/types";
import { isEditableColumn } from "./grid-clipboard";
import { positionOf } from "./group-layout";
import type { Cell, GridSelection } from "./selection";
import { typedAhead } from "./typed-ahead";
import type { RowsState } from "./use-rows";

/** How long a row just added is waited for; past it, the cursor stays. */
const WAIT_MS = 3_000;

type Asked = {
  /** What was chosen when the row was asked for: rows may move under it. */
  choice: object;
  /** What was typed since. */
  text: string;
};

type Added = { rowId: string; asked: Asked; until: number };

/** The cell a new row is filled from: its first field one can type in. */
function firstCellToFill(columns: readonly CatalogColumn[]): number {
  return Math.max(0, columns.findIndex(isEditableColumn));
}

/**
 * Whether the keyboard is still where the row was asked for: on the grid, on
 * a control it holds, or nowhere once a menu closed. Someone who went to
 * the search meanwhile keeps it.
 */
function keyboardFree(grid: HTMLElement): boolean {
  const at = grid.ownerDocument.activeElement;
  return at === null || at === grid.ownerDocument.body || grid.contains(at);
}

/**
 * A row added in the grid takes the cursor once the grid holds it, and what
 * was typed since it was asked for: whoever adds a row writes in it next.
 * Not when the person chose another cell meanwhile, nor when the view keeps
 * the row out of the rows read (its filter, its sort).
 */
export function useAddedRow(input: {
  selection: GridSelection;
  columns: readonly CatalogColumn[];
  rows: RowsState;
  visibleRowIndexes: readonly number[];
  scroller: RefObject<HTMLDivElement | null>;
  /** The button of the line that adds a row. */
  addLine: RefObject<HTMLButtonElement | null>;
  scrollTo: (cell: Cell) => void;
  startEdit: (cell: Cell, text?: string) => void;
}): {
  /** Adds a row, then goes to it. */
  goToAdded: (add: () => Promise<string | undefined>) => Promise<void>;
  /** Keeps a key typed while the row is on its way; says whether it did. */
  holdKey: (event: KeyboardEvent<HTMLDivElement>) => boolean;
} {
  const { selection, columns, rows, visibleRowIndexes, scroller } = input;
  const [added, setAdded] = useState<Added | null>(null);
  const done = useRef<Added | null>(null);
  /** The row waited for; null while none is. */
  const waiting = useRef<Asked | null>(null);

  useLayoutEffect(() => {
    if (!added || done.current === added) return;
    if (waiting.current !== added.asked || Date.now() > added.until) {
      done.current = added;
      return;
    }
    if (selection.getChoice() !== added.asked.choice) {
      done.current = added;
      waiting.current = null;
      return;
    }
    const index = rows.indexOfRow(added.rowId);
    const r = index === undefined ? -1 : positionOf(visibleRowIndexes, index);
    if (r < 0) return;
    done.current = added;
    waiting.current = null;
    const { text } = added.asked;
    const grid = scroller.current;
    if (!grid || !keyboardFree(grid)) return;
    const cell = { r, c: firstCellToFill(columns) };
    selection.update({ active: cell, anchor: null });
    input.scrollTo(cell);
    grid.focus({ preventScroll: true });
    if (text) input.startEdit(cell, text);
  });

  return {
    goToAdded: async (add) => {
      const asked: Asked = { choice: selection.getChoice(), text: "" };
      waiting.current = asked;
      // Asked for from a cell's menu: the menu, closing, would take back the
      // keyboard from the new row's cell.
      const keyboardBack = new Promise<void>((resolve) => {
        onceMenuGivesBack(resolve);
      });
      const rowId = await add();
      await keyboardBack;
      if (rowId !== undefined)
        setAdded({ rowId, asked, until: Date.now() + WAIT_MS });
      else if (waiting.current === asked) waiting.current = null;
    },
    holdKey: (event) => {
      const asked = waiting.current;
      if (!asked) return false;
      // A control the grid holds keeps its keys, but for the one that adds.
      const { target, currentTarget } = event;
      if (target !== currentTarget && target !== input.addLine.current) {
        return false;
      }
      const late = added?.asked === asked && Date.now() > added.until;
      // Another cell was chosen, or opened to be edited: its keys are its own.
      if (late || selection.getChoice() !== asked.choice) {
        waiting.current = null;
        return false;
      }
      const text = typedAhead(asked.text, event);
      if (text === undefined) {
        if (event.key === "Escape") asked.text = "";
        return false;
      }
      asked.text = text;
      event.preventDefault();
      return true;
    },
  };
}
