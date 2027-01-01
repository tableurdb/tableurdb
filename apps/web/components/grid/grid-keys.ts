import type { EditDirection } from "./grid-cell";
import type { Cell } from "./selection";

/** What a key press holds, as a keyboard event gives it. */
export type KeyPress = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

/** What a key asks of the grid. */
export type GridKeyAction =
  /** The active cell goes there (kept within the sheet); Shift extends the range. */
  | { kind: "move"; cell: Cell; extend: boolean }
  /** Tab past a row's end: the focus leaves the grid, forward or backward. */
  | { kind: "leave"; backward: boolean }
  /** Down from the last row: the line that adds one takes the keyboard. */
  | { kind: "addLine" }
  /** The active cell is edited; a typed character starts its new text. */
  | { kind: "edit"; text?: string }
  /** The active row opens in its panel. */
  | { kind: "open" }
  /** The active row opens on what is said of the active cell. */
  | { kind: "comment" }
  /** The range is given up; the active cell stays. */
  | { kind: "deselect" }
  /** The range's cells are emptied. */
  | { kind: "clear" }
  /** The range's first row is copied down it. */
  | { kind: "fillDown" }
  /** Every cell is selected. */
  | { kind: "selectAll" }
  /** A text is looked for in the cells, and replaced. */
  | { kind: "replace" }
  /** The menu of the active cell's field opens. */
  | { kind: "fieldMenu" };

/** How far Page Up and Page Down go. */
const PAGE = 15;

/**
 * What a key pressed on the grid asks of it, when no cell is being
 * edited: the arrows, Home, End, and the page keys move the active cell
 * (with Ctrl or Cmd, to an end of the sheet); Tab walks a row and leaves
 * the grid past its ends; Enter and F2 edit, Shift Enter and Space open
 * the row, Shift F2 comments on the cell; Delete empties the range; Ctrl D fills it down, Ctrl A takes
 * every cell, Ctrl H finds and replaces a text; Alt Down opens the field's menu; a character starts typing.
 * Down from the last row, or from a sheet without rows, goes to the line
 * that adds one.
 * Nothing for any other key.
 */
export function gridKeyAction(
  press: KeyPress,
  state: {
    /** The active cell, if any: with it, a range is selected. */
    active: Cell | null;
    /** Where it was, when its row or its field went from under it. */
    left?: Cell | undefined;
    /** How many rows and fields the sheet shows. */
    rows: number;
    columns: number;
    /** A line under the last row adds one. */
    adds: boolean;
  },
): GridKeyAction | null {
  const { active } = state;
  const mod = press.ctrlKey || press.metaKey;
  const extend = press.shiftKey;
  // With Shift too: a Mac keeps ⌘ H for itself.
  if (mod && press.key.toLowerCase() === "h") return { kind: "replace" };
  if (!active) {
    if (!press.key.startsWith("Arrow")) return null;
    // The first arrow enters the sheet at its first cell, or where the last
    // one chosen was; Down goes to the line that adds a row where there is
    // none yet.
    if (state.rows > 0) {
      const cell = state.left ?? { r: 0, c: 0 };
      return { kind: "move", cell, extend: false };
    }
    return state.adds && press.key === "ArrowDown" ? { kind: "addLine" } : null;
  }
  if (press.altKey && press.key === "ArrowDown") return { kind: "fieldMenu" };
  const lastRow = state.rows - 1;
  const lastColumn = state.columns - 1;
  switch (press.key) {
    case "ArrowUp":
      return {
        kind: "move",
        cell: { r: mod ? 0 : active.r - 1, c: active.c },
        extend,
      };
    case "ArrowDown":
      if (state.adds && !mod && !extend && active.r >= lastRow) {
        return { kind: "addLine" };
      }
      return {
        kind: "move",
        cell: { r: mod ? lastRow : active.r + 1, c: active.c },
        extend,
      };
    case "ArrowLeft":
      return {
        kind: "move",
        cell: { r: active.r, c: mod ? 0 : active.c - 1 },
        extend,
      };
    case "ArrowRight":
      return {
        kind: "move",
        cell: { r: active.r, c: mod ? lastColumn : active.c + 1 },
        extend,
      };
    case "Tab": {
      // Past the row's last field, or before its first, Tab leaves the
      // grid for the page's next control, as from any other: the
      // keyboard is never held in it.
      const next = active.c + (extend ? -1 : 1);
      return next < 0 || next > lastColumn
        ? { kind: "leave", backward: extend }
        : { kind: "move", cell: { r: active.r, c: next }, extend: false };
    }
    case "Home":
      return {
        kind: "move",
        cell: { r: mod ? 0 : active.r, c: 0 },
        extend,
      };
    case "End":
      return {
        kind: "move",
        cell: { r: mod ? lastRow : active.r, c: lastColumn },
        extend,
      };
    case "PageDown":
      return {
        kind: "move",
        cell: { r: active.r + PAGE, c: active.c },
        extend,
      };
    case "PageUp":
      return {
        kind: "move",
        cell: { r: active.r - PAGE, c: active.c },
        extend,
      };
    case "Enter":
      return extend ? { kind: "open" } : { kind: "edit" };
    case "F2":
      return extend ? { kind: "comment" } : { kind: "edit" };
    case " ":
      return mod ? null : { kind: "open" };
    case "Escape":
      return { kind: "deselect" };
    case "Delete":
    case "Backspace":
      return { kind: "clear" };
  }
  if (mod && press.key.toLowerCase() === "d") return { kind: "fillDown" };
  if (mod && press.key.toLowerCase() === "a") return { kind: "selectAll" };
  if (!mod && !press.altKey && press.key.length === 1) {
    return { kind: "edit", text: press.key };
  }
  return null;
}

/**
 * Where the keyboard goes as an edit ends: on from the active cell, which
 * went with the row edited; nowhere once the view leaves that row out, for
 * another stands at its place.
 */
export function cellAfterEdit(
  active: Cell | null,
  direction: EditDirection,
): Cell | null {
  if (!active || !direction) return null;
  const { r, c } = active;
  if (direction === "down") return { r: r + 1, c };
  return { r, c: direction === "right" ? c + 1 : c - 1 };
}

/**
 * Whether a request to edit a checkbox toggles it: Enter, F2, and a double
 * click do. A character typed on it is not a request to change it.
 */
export function togglesCheckbox(typed: string | undefined): boolean {
  return typed === undefined;
}
