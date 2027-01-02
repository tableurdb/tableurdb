/**
 * The grid's selection, outside React state (ADR 0012): the active cell,
 * the anchor of a range, the cell being edited, and the end of a fill.
 * A cell reads only its own flags, so moving the selection re-renders the
 * cells whose look changes, never the whole grid.
 */
import { useSyncExternalStore } from "react";

export type Cell = { r: number; c: number };
export type Range = { r1: number; c1: number; r2: number; c2: number };

function normalize(a: Cell, b: Cell): Range {
  return {
    r1: Math.min(a.r, b.r),
    c1: Math.min(a.c, b.c),
    r2: Math.max(a.r, b.r),
    c2: Math.max(a.c, b.c),
  };
}

/** Whether a range holds a cell. */
export function holdsCell(range: Range | null, { r, c }: Cell): boolean {
  return (
    range !== null &&
    r >= range.r1 &&
    r <= range.r2 &&
    c >= range.c1 &&
    c <= range.c2
  );
}

/**
 * The cell being edited, by its row and its field alone: where it stands is
 * where the active cell does, and nowhere once the view leaves its row out.
 */
type Editing = {
  rowId: string;
  column: string;
  /** What was typed to open it. */
  text?: string | undefined;
  /** What the cell drew before the point clicked to open it. */
  clickedAfter?: string | undefined;
};

type SelectionState = {
  active: Cell | null;
  anchor: Cell | null;
  editing: Editing | null;
  /** The last row a fill drag reaches, while it lasts. */
  fillTo: number | null;
  /**
   * What is no longer chosen since rows or fields moved or went: the cell,
   * and none is; or the range, and its active cell alone is. And where the
   * active cell was, for the next arrow to start from.
   */
  lost: { what: "cell" | "range"; at: Cell } | null;
};

type Patch = Partial<Omit<SelectionState, "lost">>;

/** What the grid shows now: the rows and the fields its places stand for. */
export type Sheet = {
  /** How many rows are shown; undefined while that is an estimate. */
  count: number | undefined;
  /** The row shown at a place; undefined for one not read. */
  rowIdAt: (r: number) => string | undefined;
  /** Where those of these rows stand that are shown, and read. */
  placesOf: (rowIds: ReadonlySet<string>) => ReadonlyMap<string, number>;
  /** The names of the fields, in order. */
  columns: readonly string[];
};

/** Rows shown one after the other, from a place on. */
export type RowsAt = {
  from: number;
  /** By id; undefined for one not read. */
  ids: ReadonlyArray<string | undefined>;
  /** How many rows the sheet then showed (`Sheet.count`). */
  count: number | undefined;
};

/** What was chosen, by its rows and its fields rather than by its places. */
export type Chosen = {
  rows: RowsAt;
  /** Whether some of these rows are not read: only their places tell them. */
  unread: boolean;
  columns: readonly string[];
  /** Its active cell, by its rank among these rows and these fields. */
  active: { row: number; column: number };
  /** Whether it is a range, whose other end is the cell farthest from it. */
  ranged: boolean;
};

const sameCell = (a: Cell | null, b: Cell | null) =>
  a === b || (a !== null && b !== null && a.r === b.r && a.c === b.c);

/**
 * Whether these rows still are where they were. One not read is told by its
 * place alone: it is the same as long as the sheet has as many rows.
 */
function standStill({ from, ids, count }: RowsAt, sheet: Sheet): boolean {
  const counted = count !== undefined && sheet.count !== undefined;
  return (
    ids.every(
      (id, offset) => id === undefined || sheet.rowIdAt(from + offset) === id,
    ) &&
    (!counted || count === sheet.count || !ids.includes(undefined))
  );
}

/**
 * The other end of these places, where they are side by side and `end` is
 * the first or the last of them; none otherwise.
 */
function otherEnd(places: readonly number[], end: number): number | undefined {
  let first = end;
  let last = end;
  for (const place of places) {
    first = Math.min(first, place);
    last = Math.max(last, place);
  }
  if (last - first + 1 !== places.length) return undefined;
  return end === first ? last : end === last ? first : undefined;
}

/**
 * The active end of a range, and its other one where what is left of it is
 * side by side. `places` are those of its rows, or of its fields, in the
 * order they were chosen in, and `active` the rank of the active one among
 * them: once it is gone, the nearest of those left `standsIn` for it.
 */
function endsOf(
  places: ReadonlyArray<number | undefined>,
  active: number,
  standsIn: boolean,
) {
  const left = places.filter((place) => place !== undefined);
  const nearest = active === 0 ? left[0] : left.at(-1);
  const end = places[active] ?? (standsIn ? nearest : undefined);
  return { end, other: end === undefined ? undefined : otherEnd(left, end) };
}

/**
 * Where what was chosen now stands. A range is what is left of it, as long
 * as its rows and its fields are side by side; else its active cell alone is
 * left: what is done to a selection is never done to a row nobody chose. A
 * cell being edited has none to stand in for it: the keyboard would go on
 * from a cell it was not on.
 */
function standing(
  chosen: Chosen,
  still: boolean,
  sheet: Sheet,
  editing: boolean,
): Pick<SelectionState, "active" | "anchor"> {
  const { rows, columns, active } = chosen;
  const found = still
    ? null
    : sheet.placesOf(new Set(rows.ids.filter((id) => id !== undefined)));
  // Of the rows not read, nobody knows which are left.
  const ranged = chosen.ranged && !(found && chosen.unread);
  const r = endsOf(
    rows.ids.map((id, offset) => {
      if (!found) return rows.from + offset;
      return id === undefined ? undefined : found.get(id);
    }),
    active.row,
    ranged && !editing,
  );
  const c = endsOf(
    columns.map((name) => {
      const place = sheet.columns.indexOf(name);
      return place < 0 ? undefined : place;
    }),
    active.column,
    ranged && !editing,
  );
  if (r.end === undefined || c.end === undefined) {
    return { active: null, anchor: null };
  }
  return {
    active: { r: r.end, c: c.end },
    anchor:
      !ranged || r.other === undefined || c.other === undefined
        ? null
        : { r: r.other, c: c.other },
  };
}

/** What a cell draws. */
export const SELECTED = 1;
export const ACTIVE = 2;
/** Inside the rows a fill drag would write. */
export const FILLING = 4;
/**
 * The bottom-right cell of the range, whichever way it was drawn, which
 * holds the fill handle; none while a cell is edited.
 */
export const CORNER = 8;
export const EDITING = 16;

const EMPTY: SelectionState = {
  active: null,
  anchor: null,
  editing: null,
  fillTo: null,
  lost: null,
};

export class GridSelection {
  private state = EMPTY;
  private range: Range | null = null;
  /** What the grid shows, as it was last drawn. */
  private sheet: Sheet | null = null;
  private chosen: Chosen | null = null;
  /** The rows a fill drag would write, while it lasts. */
  private filling: RowsAt | null = null;
  private choice: object = {};
  /** Reads what the open editor holds; it still answers once it is gone. */
  private draft: (() => string) | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getState = () => this.state;

  /** The selected range, from the anchor (or the active cell) to the active cell. */
  readonly getRange = (): Range | null => this.range;

  /** Another with each choice made; the same while rows move under one. */
  readonly getChoice = (): object => this.choice;

  update(patch: Patch): void {
    const chooses = "active" in patch || "anchor" in patch;
    const next = {
      ...this.state,
      ...patch,
      ...(chooses ? { lost: null } : {}),
    };
    if (
      next.active === this.state.active &&
      next.anchor === this.state.anchor &&
      next.editing === this.state.editing &&
      next.fillTo === this.state.fillTo &&
      next.lost === this.state.lost
    ) {
      return;
    }
    // What an editor held is its own: the next edit starts without it.
    if (
      next.editing?.rowId !== this.state.editing?.rowId ||
      next.editing?.column !== this.state.editing?.column
    ) {
      this.draft = null;
    }
    this.choice = {};
    this.become(next);
    if (chooses) this.chosen = this.held();
    this.filling =
      next.fillTo === null || !this.range
        ? null
        : this.rowsAt(this.range.r2 + 1, next.fillTo);
    this.tell();
  }

  private become(next: SelectionState): void {
    this.state = next;
    this.range = next.active
      ? normalize(next.anchor ?? next.active, next.active)
      : null;
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }

  /** What is chosen now, by its rows and its fields. */
  held(): Chosen | null {
    const { range, sheet } = this;
    const { active, anchor } = this.state;
    if (!range || !active || !sheet) return null;
    const rows = this.rowsAt(range.r1, range.r2);
    return {
      rows,
      unread: rows.ids.includes(undefined),
      columns: sheet.columns.slice(range.c1, range.c2 + 1),
      active: { row: active.r - range.r1, column: active.c - range.c1 },
      ranged: anchor !== null,
    };
  }

  /** The rows shown from one place to another, to tell later if they moved. */
  rowsAt(from: number, to: number): RowsAt {
    const { sheet } = this;
    return {
      from,
      ids: Array.from({ length: Math.max(to - from + 1, 0) }, (_, offset) =>
        sheet?.rowIdAt(from + offset),
      ),
      count: sheet?.count,
    };
  }

  /** Whether these rows still are at their places. */
  stillAt(rows: RowsAt): boolean {
    return this.sheet === null || standStill(rows, this.sheet);
  }

  /**
   * Whether all of this is chosen still, in its order, wherever it now
   * stands: what was asked of it is not done to what is left of it.
   */
  stillHeld({ rows, columns }: Chosen): boolean {
    const now = this.held();
    return (
      now !== null &&
      this.stillAt({ ...rows, from: now.rows.from }) &&
      columns.every((name, place) => name === now.columns[place])
    );
  }

  /**
   * The rows or the fields shown are others, or stand elsewhere: what was
   * chosen goes with them. What is off the sheet is chosen no more, and is
   * again once it comes back: pages are read one after the other, and a row
   * that goes from one to the next is for a moment on neither.
   */
  follow(sheet: Sheet): void {
    this.sheet = sheet;
    const { chosen, state } = this;
    if (!chosen) return;
    const still = standStill(chosen.rows, sheet);
    const editing = state.editing !== null;
    const { active, anchor } = standing(chosen, still, sheet, editing);
    const moved =
      !sameCell(active, state.active) || !sameCell(anchor, state.anchor);
    const fills =
      !moved && this.filling !== null && standStill(this.filling, sheet);
    const lost = !active ? "cell" : chosen.ranged && !anchor ? "range" : null;
    if (moved || (state.fillTo !== null && !fills)) {
      const at = state.active ?? state.lost?.at;
      this.become({
        active,
        anchor,
        editing: state.editing,
        fillTo: fills ? state.fillTo : null,
        lost: lost && at ? { what: lost, at } : null,
      });
    }
    const { range } = this;
    if (chosen.unread) {
      // Those read since are known from now on; those not read, which only
      // their places told, are let go of for good once rows moved.
      this.chosen = this.held();
    } else if (editing && !active) {
      // The edit over, the rest of its range does not come back either.
      this.chosen = { ...chosen, ranged: false };
    } else if (
      !still &&
      lost === null &&
      range !== null &&
      range.r2 - range.r1 + 1 === chosen.rows.ids.length &&
      range.c2 - range.c1 + 1 === chosen.columns.length
    ) {
      // All there: looked for next time where it now stands.
      this.chosen = this.held();
    }
    if (this.state !== state) this.tell();
  }

  /**
   * Updates the selection only while it is still `held`, the state read
   * before a save began, and these rows, those it wrote, are where they
   * were: what a fill or a paste selects once it is saved must not replace
   * what the person chose meanwhile, nor take rows that came to these places.
   * Says whether it did.
   */
  updateIfStill(held: SelectionState, rows: RowsAt, patch: Patch): boolean {
    if (this.state !== held || !this.stillAt(rows)) return false;
    this.update(patch);
    return true;
  }

  /** Notes how to read what the open editor holds. */
  holdDraft(read: () => string): void {
    this.draft = read;
  }

  /**
   * The grid is drawn anew under the edit: its next editor opens on what
   * was typed in the one that went with the old drawing.
   */
  carryEdit(text: string): void {
    const { editing } = this.state;
    if (!editing) return;
    this.update({ editing: { ...editing, text } });
    this.draft = () => text;
  }

  /** What the last editor held, once. */
  takeDraft(): string {
    const text = this.draft?.() ?? "";
    this.draft = null;
    return text;
  }

  /**
   * The flags of the cell at row position `r`, column `c`, which holds
   * `column` of the row `rowId`: only those two say that it is edited.
   */
  flags(r: number, c: number, rowId?: string, column?: string): number {
    const { active, editing, fillTo } = this.state;
    const range = this.range;
    let flags = 0;
    if (range) {
      const inColumns = c >= range.c1 && c <= range.c2;
      if (inColumns && r >= range.r1 && r <= range.r2) flags |= SELECTED;
      if (inColumns && fillTo !== null && r > range.r2 && r <= fillTo)
        flags |= FILLING;
      if (!editing && r === range.r2 && c === range.c2) flags |= CORNER;
    }
    if (active?.r === r && active.c === c) flags |= ACTIVE;
    if (editing && editing.rowId === rowId && editing.column === column) {
      flags |= EDITING;
    }
    return flags;
  }

  /** True when any cell of this row is being edited. */
  isEditingRow(rowId: string | undefined): boolean {
    return rowId !== undefined && this.state.editing?.rowId === rowId;
  }
}

/** Re-renders when this cell's flags change, and only then. */
export function useCellFlags(
  selection: GridSelection,
  r: number,
  c: number,
  rowId: string | undefined,
  column: string,
): number {
  return useSyncExternalStore(selection.subscribe, () =>
    selection.flags(r, c, rowId, column),
  );
}

/** The whole selection, for parts that show it all, such as a menu. */
export function useSelectionState(selection: GridSelection): SelectionState {
  return useSyncExternalStore(selection.subscribe, selection.getState);
}

/** The selected range, for what draws it. */
export function useSelectedRange(selection: GridSelection): Range | null {
  return useSyncExternalStore(selection.subscribe, selection.getRange);
}

/**
 * Whether this row holds the cell being edited. Used to raise the row above
 * later virtualized rows so an overflowing panel keeps pointer events.
 */
export function useEditingRow(
  selection: GridSelection,
  rowId: string | undefined,
): boolean {
  return useSyncExternalStore(selection.subscribe, () =>
    selection.isEditingRow(rowId),
  );
}

/** The row being edited, if any: the grid keeps it drawn wherever it goes. */
export function useEditedRowId(selection: GridSelection): string | undefined {
  return useSyncExternalStore(
    selection.subscribe,
    () => selection.getState().editing?.rowId,
  );
}

/** The id of a cell's element, for `aria-activedescendant`. */
export function cellId(grid: string, r: number, c: number): string {
  return `${grid}-r${String(r)}-c${String(c)}`;
}
