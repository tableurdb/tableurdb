import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { byPointer, linkClick, SECOND_CLICK_MS } from "./cell-links";
import { type Cell, type GridSelection, holdsCell } from "./selection";

/** The primary button, among those held (`PointerEvent.buttons`). */
const PRIMARY = 1;

/**
 * What the pointer does on cells: a press makes a cell active (with Shift,
 * stretches the selection to it), a drag selects a range, and a drag from
 * the fill handle fills down to where it is let go. A right-click makes
 * its cell active too, since the menu it opens acts on the selection; one
 * inside the range keeps it. A link opens from the cell already chosen.
 */
export function useCellPointer(input: {
  selection: GridSelection;
  scroller: RefObject<HTMLDivElement | null>;
  applyFill: (to: number) => Promise<void>;
}): {
  onPointerDown: (event: ReactPointerEvent, cell: Cell) => void;
  onPointerEnter: (event: ReactPointerEvent, cell: Cell) => void;
  /**
   * A press on what a cell shows, heard by the grid: the keyboard stays there,
   * and the browser drags neither the link nor the picture pressed on.
   */
  onMouseDown: (event: ReactMouseEvent) => void;
  /** A click on what a cell shows, before the link it may be on has it. */
  onValueClick: (event: ReactMouseEvent) => void;
} {
  const { selection, applyFill } = input;
  const dragging = useRef(false);
  /** Whether the last press was on the one cell chosen. */
  const onChosen = useRef(false);
  /** The link about to open, unless one goes on with its cell, or types. */
  const opening = useRef<number>(undefined);

  useEffect(() => {
    // The page it opens would take the keyboard in the middle of a word.
    const typing = () => window.clearTimeout(opening.current);
    window.addEventListener("keydown", typing, true);
    return () => window.removeEventListener("keydown", typing, true);
  }, []);

  /** The drag is over, and not by the person: a fill writes nothing. */
  const giveUp = useCallback(() => {
    dragging.current = false;
    selection.update({ fillTo: null });
  }, [selection]);

  useEffect(() => {
    const up = () => {
      dragging.current = false;
      const { fillTo } = selection.getState();
      if (fillTo === null) return;
      selection.update({ fillTo: null });
      void applyFill(fillTo);
    };
    window.addEventListener("pointerup", up);
    // Taken by the browser for a gesture of its own, a scroll by a finger,
    // the pointer is never let go.
    window.addEventListener("pointercancel", giveUp);
    window.addEventListener("lostpointercapture", giveUp);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", giveUp);
      window.removeEventListener("lostpointercapture", giveUp);
    };
  }, [selection, applyFill, giveUp]);

  function onPointerDown(event: ReactPointerEvent, cell: Cell) {
    const { active, anchor, editing } = selection.getState();
    const onActive = active?.r === cell.r && active.c === cell.c;
    // Two clicks are counted from press to press, however long the second one
    // is held: the link waits no longer than this press.
    if (onActive) window.clearTimeout(opening.current);
    if (event.button === 2) {
      if (cell.r >= 0 && !holdsCell(selection.getRange(), cell)) {
        selection.update({ anchor: null, active: cell });
      }
      return;
    }
    if (event.button !== 0) return;
    onChosen.current = !event.shiftKey && anchor === null && onActive;
    input.scroller.current?.focus({ preventScroll: true });
    // A row kept drawn for its edit, which the view no longer holds.
    if (cell.r < 0) {
      selection.update({ editing: null });
      return;
    }
    if (event.shiftKey && active) {
      selection.update({ anchor: anchor ?? active, active: cell });
      return;
    }
    selection.update({
      anchor: null,
      active: cell,
      ...(editing && !onActive ? { editing: null } : {}),
    });
    dragging.current = true;
  }

  function onPointerEnter(event: ReactPointerEvent, cell: Cell) {
    const { active, anchor, fillTo } = selection.getState();
    if (!dragging.current && fillTo === null) return;
    const held = (event.buttons & PRIMARY) !== 0;
    // Let go out of the window's sight.
    if (!held) {
      giveUp();
      return;
    }
    if (cell.r < 0) return;
    const range = selection.getRange();
    if (fillTo !== null && range) {
      selection.update({ fillTo: Math.max(range.r2, cell.r) });
      return;
    }
    if (active) selection.update({ anchor: anchor ?? active, active: cell });
  }

  function onMouseDown(event: ReactMouseEvent) {
    if (
      event.button === 0 &&
      event.target instanceof Element &&
      event.target.closest("[data-pressed-for-range]")
    ) {
      event.preventDefault();
    }
  }

  function onValueClick(event: ReactMouseEvent) {
    const link =
      event.target instanceof Element ? event.target.closest("a") : null;
    // One the page made, below.
    if (!link || !event.isTrusted) return;
    window.clearTimeout(opening.current);
    const { detail, ctrlKey, metaKey } = event;
    const does = linkClick({
      chosen: onChosen.current,
      count: detail,
      pointed: byPointer(event.nativeEvent),
      ctrlKey,
      metaKey,
    });
    if (does === "opens") return;
    event.preventDefault();
    if (does === "waits") {
      opening.current = window.setTimeout(() => link.click(), SECOND_CLICK_MS);
    }
  }

  return { onPointerDown, onPointerEnter, onMouseDown, onValueClick };
}
