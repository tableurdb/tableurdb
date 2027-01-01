/**
 * Moving a row by drag and drop: onto a kanban column or a calendar day,
 * or beside another row of a grid or a kanban stack. React Aria's hooks
 * (ADR 0012) drive it by mouse, touch, keyboard, and screen reader alike;
 * the row travels as its id under a type of its own.
 */
import { isTextDropItem, useDrag, useDrop } from "@tableurdb/ui";
import { type DragEvent, type RefObject, useState } from "react";
import { dropPlace, type RowPlace } from "./row-place";

const ROW_TYPE = "application/x-tableurdb-row";

/**
 * Where a row sits in a list of rows: a grid, one kanban stack, or one
 * day of a calendar.
 */
export type ListSlot = {
  list: string;
  index: number;
  /**
   * The element it is carried by, when it is dropped where its top is and not
   * where the pointer holds it: a row drawn along the hours of a day.
   */
  byTopOf?: RefObject<HTMLElement | null> | undefined;
};

/** Where a row is over a place to drop it, in pixels from its corner. */
export type DropPoint = {
  across: number;
  down: number;
  /** `down` is the top of the row carried, not the pointer. */
  byTop: boolean;
  /** The row carried, and where it was taken from, when its drag says so. */
  carried?: { rowId: string; list: string; index: number } | undefined;
  /** A pointer carries it: from the keyboard, no point is chosen. */
  pointed: boolean;
};

/**
 * The row being dragged in this tab, and where it was, while it is. Held
 * in an object that is never replaced: the React Compiler takes a
 * module's variable for a constant and reads it where it is used, so a
 * drop that noted where the row came from would read it again once the
 * drag had ended, and find nothing (a card dropped from the keyboard on
 * the one below it stayed where it was).
 */
const drag: {
  row:
    | (ListSlot & {
        rowId: string;
        /** How far under its top the pointer holds it, when that counts. */
        held: number | null;
      })
    | null;
  /** Whether a pointer carries it, and not the keyboard or a screen reader. */
  pointed: boolean;
} = { row: null, pointed: false };

/** Whether a row is being carried: what it was taken from has to stay. */
export function isCarryingRow(): boolean {
  return drag.row !== null;
}

/** Where the pointer is over a target, or the top of the row it carries. */
function pointOf(event: { x: number; y: number }): DropPoint {
  return {
    across: event.x,
    down: event.y - (drag.row?.held ?? 0),
    byTop: typeof drag.row?.held === "number",
    carried: drag.row
      ? {
          rowId: drag.row.rowId,
          list: drag.row.list,
          index: drag.row.index,
        }
      : undefined,
    pointed: drag.pointed,
  };
}

/**
 * A row carried by the pointer from the element that takes `dragProps`.
 * From the keyboard and a screen reader it is picked up by a handle of
 * its own (`dragButtonProps`, on a `DragHandle`), never by the element:
 * what a card holds, such as the button that opens its row, keeps its
 * keys and its clicks.
 */
export function useRowDrag(
  rowId: string,
  label: string,
  enabled: boolean,
  from?: ListSlot,
) {
  const { dragProps, ...rest } = useDrag({
    isDisabled: !enabled,
    hasDragButton: true,
    getItems: () => [{ [ROW_TYPE]: rowId, "text/plain": label }],
    onDragStart: (event) => {
      // A drag starts at a point of the window, where a drop is one of its
      // target.
      const top = from?.byTopOf?.current?.getBoundingClientRect().top;
      drag.row = from
        ? { rowId, ...from, held: top === undefined ? null : event.y - top }
        : null;
    },
    onDragEnd: () => {
      drag.row = null;
      drag.pointed = false;
    },
  });
  return {
    ...rest,
    dragProps: {
      ...dragProps,
      // The browser's own drag, which only a pointer starts.
      onDragStart: (event: DragEvent<HTMLElement>) => {
        drag.pointed = true;
        dragProps.onDragStart?.(event);
      },
    },
  };
}

/**
 * Calls `onRow` with the id of each row dropped on `ref`, with the list it
 * was taken from when its drag said one, and with where on `ref` it was
 * dropped. `onOver` follows that place while a row is carried over it, and
 * is told null once none is.
 */
export function useRowDrop(
  ref: RefObject<HTMLElement | null>,
  onRow: (rowId: string, from: string | undefined, at: DropPoint) => void,
  options: {
    enabled?: boolean;
    onOver?: (at: DropPoint | null) => void;
  } = {},
) {
  const { enabled, onOver } = options;
  return useDrop({
    ref,
    isDisabled: enabled === false,
    getDropOperation: (types) => (types.has(ROW_TYPE) ? "move" : "cancel"),
    onDropEnter: (event) => onOver?.(pointOf(event)),
    onDropMove: (event) => onOver?.(pointOf(event)),
    onDropExit: () => onOver?.(null),
    onDrop: (event) => {
      const at = pointOf(event);
      onOver?.(null);
      // Where the row came from is read now: the drag ends before its id
      // is read.
      const from = drag.row;
      for (const item of event.items) {
        if (isTextDropItem(item) && item.types.has(ROW_TYPE)) {
          // The text of a drag item is read asynchronously.
          void item
            .getText(ROW_TYPE)
            .then((rowId) =>
              onRow(rowId, from?.rowId === rowId ? from.list : undefined, at),
            );
        }
      }
    },
  });
}

/**
 * A row as a place to drop another: the row dropped takes its slot, or from
 * another list the side the pointer is on (`dropPlace`). `side` says where it
 * would land while one hovers it.
 */
export function useRowPlaceDrop(
  ref: RefObject<HTMLElement | null>,
  target: ListSlot & { rowId: string },
  /** The row dropped, where it goes, and where it was among the view's rows. */
  onPlace: (rowId: string, place: RowPlace, from: number | undefined) => void,
  enabled: boolean,
) {
  const [lower, setLower] = useState(false);
  const isLower = (event: { y: number }) =>
    drag.pointed && event.y > (ref.current?.offsetHeight ?? 0) / 2;
  const placeFor = (from: ListSlot | null, under: boolean) =>
    dropPlace(
      from?.list === target.list ? from.index : undefined,
      target.index,
      target.rowId,
      under,
    );
  const drop = useDrop({
    ref,
    isDisabled: !enabled,
    getDropOperation: (types) => (types.has(ROW_TYPE) ? "move" : "cancel"),
    onDropEnter: (event) => setLower(isLower(event)),
    onDropMove: (event) => setLower(isLower(event)),
    onDrop: (event) => {
      // Where the row came from is read now: the drag ends before its id
      // is read.
      const from = drag.row;
      const under = isLower(event);
      for (const item of event.items) {
        if (!isTextDropItem(item) || !item.types.has(ROW_TYPE)) continue;
        void item.getText(ROW_TYPE).then((rowId) => {
          if (rowId === target.rowId) return;
          const known = from?.rowId === rowId ? from : null;
          onPlace(rowId, placeFor(known, under), known?.index);
        });
      }
    },
  });
  const side: "before" | "after" | null = drop.isDropTarget
    ? "after" in placeFor(drag.row, lower)
      ? "after"
      : "before"
    : null;
  return { ...drop, side };
}
