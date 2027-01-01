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
  /**
   * What the row is drawn in, as its view names it: its stack, its group, the
   * row it is under. Given back to the drop, it tells a row that someone else
   * has moved while it was carried.
   */
  seen?: string | undefined;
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

/** Puts a row dropped beside another; `seen` is as in `DroppedAt`. */
export type OnPlace = (
  rowId: string,
  place: RowPlace,
  seen: string | undefined,
) => void;

/** Where on its target a row was dropped. */
export type DroppedAt = DropPoint & {
  /** What it was drawn in as it was picked up, when its drag says so. */
  seen: string | undefined;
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
  /**
   * What stays of it for its drop. Once it is scrolled far away, or someone
   * else has moved it, what it was carried by is drawn no more, and its drag
   * reads as ended.
   */
  taken: {
    rowId: string;
    /** What it was drawn in as it was picked up. */
    seen: string | undefined;
    /** Whether a pointer carries it, and not the keyboard or a screen reader. */
    pointed: boolean;
  } | null;
  /** Undos and redos of the person's own, asked for and not done yet. */
  undoing: number;
} = { row: null, taken: null, undoing: 0 };

/** Whether a row is being carried: what it was taken from has to stay. */
export function isCarryingRow(): boolean {
  return drag.row !== null;
}

/**
 * Undoes or redoes a change of the person's own. Where it leaves a row they
 * carry meanwhile is no one else's doing: its drop is not told where the row
 * was.
 */
export async function whileUndoing(work: () => Promise<unknown>) {
  const forget = () => {
    if (drag.taken) drag.taken.seen = undefined;
  };
  drag.undoing += 1;
  forget();
  try {
    await work();
  } finally {
    drag.undoing -= 1;
    forget();
  }
}

/** What a row dropped was drawn in as it was picked up. It is told once. */
function takenIn(): (rowId: string) => string | undefined {
  const { taken } = drag;
  drag.taken = null;
  return (rowId) => (taken?.rowId === rowId ? taken.seen : undefined);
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
    pointed: drag.taken?.pointed === true,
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
      const seen = drag.undoing > 0 ? undefined : from?.seen;
      drag.taken = { rowId, seen, pointed: false };
    },
    onDragEnd: () => {
      drag.row = null;
    },
  });
  return {
    ...rest,
    dragProps: {
      ...dragProps,
      // The browser's own drag, which only a pointer starts.
      onDragStart: (event: DragEvent<HTMLElement>) => {
        dragProps.onDragStart?.(event);
        if (drag.taken) drag.taken.pointed = true;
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
  onRow: (rowId: string, from: string | undefined, at: DroppedAt) => void,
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
      const seenOf = takenIn();
      for (const item of event.items) {
        if (isTextDropItem(item) && item.types.has(ROW_TYPE)) {
          // The text of a drag item is read asynchronously.
          void item.getText(ROW_TYPE).then((rowId) =>
            onRow(rowId, from?.rowId === rowId ? from.list : undefined, {
              ...at,
              seen: seenOf(rowId),
            }),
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
  onPlace: OnPlace,
  enabled: boolean,
) {
  const [lower, setLower] = useState(false);
  const isLower = (event: { y: number }) =>
    drag.taken?.pointed === true &&
    event.y > (ref.current?.offsetHeight ?? 0) / 2;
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
      const seenOf = takenIn();
      for (const item of event.items) {
        if (!isTextDropItem(item) || !item.types.has(ROW_TYPE)) continue;
        void item.getText(ROW_TYPE).then((rowId) => {
          if (rowId === target.rowId) return;
          const known = from?.rowId === rowId ? from : null;
          onPlace(rowId, placeFor(known, under), seenOf(rowId));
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
