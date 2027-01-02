import { describe, expect, it, vi } from "vitest";
import { cellAfterEdit } from "./grid-keys";
import {
  ACTIVE,
  CORNER,
  EDITING,
  FILLING,
  GridSelection,
  SELECTED,
  cellId,
  holdsCell,
  type Sheet,
} from "./selection";

/** A grid that shows these rows, those not read being undefined. */
function sheet(
  ids: ReadonlyArray<string | undefined>,
  columns: readonly string[] = ["a", "b", "c", "d"],
  count: number | undefined = ids.length,
): Sheet {
  return {
    count,
    rowIdAt: (r) => ids[r],
    placesOf: (rowIds) =>
      new Map(
        ids.flatMap((id, place) =>
          id !== undefined && rowIds.has(id) ? [[id, place] as const] : [],
        ),
      ),
    columns,
  };
}

/** A selection over a grid that shows these rows. */
function over(...shown: Parameters<typeof sheet>) {
  const selection = new GridSelection();
  selection.follow(sheet(...shown));
  return selection;
}

describe("grid selection", () => {
  it("flags the range, the active cell, and the fill handle's corner", () => {
    const selection = new GridSelection();
    selection.update({ anchor: { r: 1, c: 1 }, active: { r: 3, c: 2 } });
    expect(selection.getRange()).toEqual({ r1: 1, c1: 1, r2: 3, c2: 2 });
    expect(selection.flags(0, 0)).toBe(0);
    expect(selection.flags(2, 1)).toBe(SELECTED);
    expect(selection.flags(3, 2)).toBe(SELECTED | ACTIVE | CORNER);
    selection.update({ fillTo: 5 });
    expect(selection.flags(4, 1)).toBe(FILLING);
    expect(selection.flags(4, 3)).toBe(0);
    selection.update({
      editing: { rowId: "r3", column: "b" },
    });
    expect(selection.flags(3, 2, "r3", "b") & EDITING).toBe(EDITING);
    expect(selection.isEditingRow("r3")).toBe(true);
    expect(selection.isEditingRow("r2")).toBe(false);
  });

  it("says which cells a range holds, by its lines and its columns", () => {
    const range = { r1: 1, c1: 1, r2: 3, c2: 2 };
    expect(holdsCell(range, { r: 1, c: 1 })).toBe(true);
    expect(holdsCell(range, { r: 3, c: 2 })).toBe(true);
    expect(holdsCell(range, { r: 2, c: 0 })).toBe(false);
    expect(holdsCell(range, { r: 2, c: 3 })).toBe(false);
    expect(holdsCell(range, { r: 0, c: 1 })).toBe(false);
    expect(holdsCell(range, { r: 4, c: 1 })).toBe(false);
    expect(holdsCell(null, { r: 0, c: 0 })).toBe(false);
  });

  it("gives another range once it moves, for whoever draws it", () => {
    const selection = new GridSelection();
    selection.update({ anchor: { r: 1, c: 1 }, active: { r: 3, c: 1 } });
    const { getRange } = selection;
    const before = getRange();
    expect(getRange()).toBe(before);
    // Escape: the active cell alone, the state's cells being the same.
    selection.update({ anchor: null });
    expect(getRange()).toEqual({ r1: 3, c1: 1, r2: 3, c2: 1 });
  });

  it("keeps the edit on its row when the rows shift under it", () => {
    const selection = over(["r0", "r1", "r2", "r3"]);
    const cell = { r: 3, c: 2 };
    selection.update({
      active: cell,
      editing: { rowId: "r3", column: "c" },
    });
    // Another row came to that place: it is not the one edited.
    expect(selection.flags(3, 2, "r9", "c") & EDITING).toBe(0);
    // The edited row, wherever it now stands, still is.
    expect(selection.flags(2, 2, "r3", "c") & EDITING).toBe(EDITING);
    selection.follow(sheet(["r0", "r2", "r3"]));
    expect(selection.getState().active).toEqual({ r: 2, c: 2 });
    expect(selection.getState().editing?.rowId).toBe("r3");
  });

  it("tells nobody of rows read anew that stand where they stood", () => {
    const selection = over(["r0", "r1", "r2"]);
    const cell = { r: 2, c: 0 };
    selection.update({
      active: cell,
      editing: { rowId: "r2", column: "a" },
    });
    const listener = vi.fn();
    selection.subscribe(listener);
    const before = selection.getState();
    selection.follow(sheet(["r0", "r1", "r2"]));
    selection.follow(sheet(["r9", "r1", "r2", "r3"]));
    expect(listener).not.toHaveBeenCalled();
    expect(selection.getState()).toBe(before);
  });

  it("gives back what an editor held, once, even after it is gone", () => {
    const selection = new GridSelection();
    expect(selection.takeDraft()).toBe("");
    selection.holdDraft(() => "typed");
    expect(selection.takeDraft()).toBe("typed");
    expect(selection.takeDraft()).toBe("");
  });

  it("does not hand one editor's text to the next", () => {
    const selection = over(["r1", "r2"]);
    const cell = { r: 0, c: 0 };
    selection.update({
      active: cell,
      editing: { rowId: "r1", column: "a" },
    });
    selection.holdDraft(() => "for r1");
    // Moved with its row, it is the same edit.
    selection.follow(sheet(["r0", "r1", "r2"]));
    expect(selection.getState().active).toEqual({ r: 1, c: 0 });
    selection.update({ editing: { rowId: "r2", column: "a" } });
    expect(selection.takeDraft()).toBe("");
  });

  it("carries an edit over to the next editor, with what was typed", () => {
    const selection = new GridSelection();
    selection.carryEdit("no edit to carry");
    expect(selection.getState().editing).toBeNull();
    selection.update({ editing: { rowId: "r1", column: "a" } });
    selection.holdDraft(() => "half");
    selection.carryEdit(selection.takeDraft());
    expect(selection.getState().editing?.text).toBe("half");
    // Until that editor opens, the text is not lost with the grid.
    expect(selection.takeDraft()).toBe("half");
    selection.holdDraft(() => "half a word");
    expect(selection.takeDraft()).toBe("half a word");
  });

  it("tells subscribers only about real changes", () => {
    const selection = new GridSelection();
    const listener = vi.fn();
    selection.subscribe(listener);
    const cell = { r: 0, c: 0 };
    selection.update({ active: cell });
    selection.update({ active: cell });
    expect(listener).toHaveBeenCalledOnce();
    // The range runs from the active cell alone without an anchor.
    expect(selection.getRange()).toEqual({ r1: 0, c1: 0, r2: 0, c2: 0 });
  });

  it("leaves alone what was chosen while a save lasted", () => {
    const selection = over(["r0", "r1", "r2", "r3", "r4", "r5"]);
    selection.update({ active: { r: 0, c: 0 } });
    // Nothing moved since the save began: what it selects is taken.
    const untouched = selection.getState();
    const written = selection.rowsAt(0, 2);
    selection.updateIfStill(untouched, written, {
      anchor: { r: 0, c: 0 },
      active: { r: 2, c: 0 },
    });
    expect(selection.getRange()).toEqual({ r1: 0, c1: 0, r2: 2, c2: 0 });
    // Another cell was chosen meanwhile: it stays.
    const before = selection.getState();
    selection.update({ anchor: null, active: { r: 5, c: 1 } });
    selection.updateIfStill(before, written, { active: { r: 9, c: 9 } });
    expect(selection.getState().active).toEqual({ r: 5, c: 1 });
    // The rows it wrote moved meanwhile: those now there are not chosen.
    const still = selection.getState();
    selection.follow(sheet(["r0", "r9", "r1", "r3", "r4", "r5"]));
    expect(selection.getState()).toBe(still);
    selection.updateIfStill(still, written, {
      anchor: { r: 0, c: 0 },
      active: { r: 2, c: 0 },
    });
    expect(selection.getState()).toBe(still);
  });

  it("flags each edge of a range and nothing one cell past it", () => {
    const selection = new GridSelection();
    selection.update({ anchor: { r: 1, c: 1 }, active: { r: 3, c: 2 } });
    // Its first row and column are in it, those before and after are not.
    expect(selection.flags(1, 1)).toBe(SELECTED);
    expect(selection.flags(0, 1)).toBe(0);
    expect(selection.flags(4, 1)).toBe(0);
    expect(selection.flags(2, 0)).toBe(0);
    expect(selection.flags(2, 3)).toBe(0);
    // The active cell's row and column alone make neither active nor corner.
    expect(selection.flags(3, 1)).toBe(SELECTED);
    expect(selection.flags(1, 2)).toBe(SELECTED);
  });

  it("flags as filled the rows after the range down to the fill's last, in its columns", () => {
    const selection = new GridSelection();
    selection.update({
      anchor: { r: 1, c: 1 },
      active: { r: 3, c: 2 },
      fillTo: 5,
    });
    expect(selection.flags(3, 1)).toBe(SELECTED);
    expect(selection.flags(4, 2)).toBe(FILLING);
    expect(selection.flags(5, 1)).toBe(FILLING);
    expect(selection.flags(6, 1)).toBe(0);
    expect(selection.flags(5, 0)).toBe(0);
  });

  it("flags only the field of the row edited, and nothing where nothing is chosen", () => {
    const selection = new GridSelection();
    expect(selection.flags(0, 0)).toBe(0);
    expect(selection.isEditingRow(undefined)).toBe(false);
    expect(selection.isEditingRow("r3")).toBe(false);
    // An edit open with no cell active: the edited cell alone is flagged.
    selection.update({
      editing: { rowId: "r3", column: "b" },
    });
    expect(selection.flags(3, 2, "r3", "b")).toBe(EDITING);
    expect(selection.flags(3, 1, "r3", "a")).toBe(0);
    expect(selection.flags(3, 2, "r4", "b")).toBe(0);
    expect(selection.isEditingRow(undefined)).toBe(false);
  });

  it("tells of an anchor moved alone, and no more once unsubscribed", () => {
    const selection = new GridSelection();
    selection.update({ active: { r: 2, c: 2 } });
    const listener = vi.fn();
    const stop = selection.subscribe(listener);
    selection.update({ anchor: { r: 0, c: 0 } });
    expect(listener).toHaveBeenCalledOnce();
    expect(selection.getRange()).toEqual({ r1: 0, c1: 0, r2: 2, c2: 2 });
    stop();
    selection.update({ anchor: null });
    expect(listener).toHaveBeenCalledOnce();
    expect(selection.getRange()).toEqual({ r1: 2, c1: 2, r2: 2, c2: 2 });
  });

  it("keeps an editor's text while its cell stays edited, and drops it for another field", () => {
    const selection = new GridSelection();
    selection.update({ editing: { rowId: "r1", column: "a" } });
    selection.holdDraft(() => "typed");
    // The selection moves, the edit does not.
    selection.update({ active: { r: 4, c: 4 } });
    expect(selection.takeDraft()).toBe("typed");
    selection.holdDraft(() => "typed");
    selection.update({ editing: { rowId: "r1", column: "b" } });
    expect(selection.takeDraft()).toBe("");
  });

  it("follows an edit whose field moves", () => {
    const selection = over(["r0", "r1", "r2"]);
    const cell = { r: 2, c: 0 };
    selection.update({
      active: cell,
      editing: { rowId: "r2", column: "a" },
    });
    selection.follow(sheet(["r0", "r1", "r2"], ["b", "c", "d", "a"]));
    expect(selection.getState().active).toEqual({ r: 2, c: 3 });
    expect(selection.flags(2, 3, "r2", "a") & EDITING).toBe(EDITING);
  });

  it("holds the fill handle at the range's corner whichever way it is drawn", () => {
    const selection = new GridSelection();
    for (const [anchor, active] of [
      [
        { r: 1, c: 1 },
        { r: 3, c: 2 },
      ],
      [
        { r: 3, c: 2 },
        { r: 1, c: 1 },
      ],
      [
        { r: 3, c: 1 },
        { r: 1, c: 2 },
      ],
    ]) {
      selection.update({ anchor: anchor ?? null, active: active ?? null });
      const held = [];
      for (let r = 0; r < 5; r += 1)
        for (let c = 0; c < 4; c += 1)
          if (selection.flags(r, c) & CORNER) held.push([r, c]);
      expect(held).toEqual([[3, 2]]);
    }
    // An editor open over it takes its place.
    selection.update({
      editing: { rowId: "r1", column: "c" },
    });
    expect(selection.flags(3, 2) & CORNER).toBe(0);
  });

  it("names a cell's element by its grid, row and column", () => {
    expect(cellId("grid-1", 2, 13)).toBe("grid-1-r2-c13");
  });
});

describe("what is chosen, as the rows and the fields change", () => {
  const ROWS = ["r0", "r1", "r2", "r3", "r4"];
  /** From r1 to r3, in a and b. */
  const ranged = () => {
    const selection = over(ROWS);
    selection.update({ anchor: { r: 1, c: 0 }, active: { r: 3, c: 1 } });
    return selection;
  };

  it("goes with its row and its field", () => {
    const selection = over(ROWS);
    selection.update({ active: { r: 3, c: 1 } });
    selection.follow(sheet(["r1", "r2", "r3", "r4"]));
    expect(selection.getState().active).toEqual({ r: 2, c: 1 });
    selection.follow(sheet(["r9", "r8", "r1", "r2", "r3"], ["b", "a"]));
    expect(selection.getState().active).toEqual({ r: 4, c: 0 });
    expect(selection.getState().lost).toBeNull();
  });

  it("is nothing once its row or its field is no longer shown", () => {
    for (const gone of [sheet(["r0", "r1", "r2", "r4"]), sheet(ROWS, ["a"])]) {
      const selection = over(ROWS);
      const listener = vi.fn();
      selection.update({ active: { r: 3, c: 1 } });
      selection.subscribe(listener);
      selection.follow(gone);
      const { active, lost } = selection.getState();
      expect(active).toBeNull();
      expect(selection.getRange()).toBeNull();
      expect(selection.flags(3, 1, "r4", "b")).toBe(0);
      expect(lost).toEqual({ what: "cell", at: { r: 3, c: 1 } });
      expect(listener).toHaveBeenCalledOnce();
      // Back, it is chosen again: a page may have come after another.
      selection.follow(sheet(["r3", "r0", "r1"]));
      expect(selection.getState().active).toEqual({ r: 0, c: 1 });
      expect(selection.getState().lost).toBeNull();
    }
  });

  it("is nothing as an edit ends whose row the view leaves out", () => {
    const selection = over(ROWS);
    selection.update({ active: { r: 3, c: 1 } });
    selection.update({ editing: { rowId: "r3", column: "b" } });
    const next = () => cellAfterEdit(selection.getState().active, "right");
    selection.follow(sheet(["r9", ...ROWS]));
    expect(next()).toEqual({ r: 4, c: 2 });
    // Another row stands where it was; the edit is still of its own.
    selection.follow(sheet(["r9", "r0", "r1", "r2", "r4"]));
    expect(selection.isEditingRow("r3")).toBe(true);
    selection.update({ editing: null });
    expect(next()).toBeNull();
    // The next arrow goes on from there.
    expect(selection.getState().lost).toEqual({
      what: "cell",
      at: { r: 4, c: 1 },
    });
  });

  it("is what was chosen since, and not the row that comes back", () => {
    const selection = over(ROWS);
    selection.update({ active: { r: 3, c: 1 } });
    selection.follow(sheet(["r0", "r1", "r2", "r4"]));
    selection.update({ active: { r: 0, c: 0 } });
    expect(selection.getState().lost).toBeNull();
    selection.follow(sheet(ROWS));
    expect(selection.getState().active).toEqual({ r: 0, c: 0 });
  });

  it("is a range still, moved, sorted the other way, or short of a row", () => {
    for (const [ids, r1, r2] of [
      [["r1", "r2", "r3"], 0, 2],
      [["r4", "r3", "r2", "r1", "r0"], 1, 3],
      [["r0", "r1", "r3", "r4"], 1, 2],
      // Its first row gone, and its rows in another order but the last.
      [["r0", "r2", "r3"], 1, 2],
      [["r2", "r1", "r3", "r0"], 0, 2],
    ] as const) {
      const selection = ranged();
      selection.follow(sheet(ids));
      expect(selection.getRange()).toEqual({ r1, c1: 0, r2, c2: 1 });
      expect(selection.getState().lost).toBeNull();
    }
  });

  it("is a range of the fields left of it", () => {
    for (const [columns, c1, c2] of [
      [["b", "a", "c"], 0, 1],
      [["c", "b", "d"], 1, 1],
    ] as const) {
      const selection = ranged();
      selection.follow(sheet(ROWS, columns));
      expect(selection.getRange()).toEqual({ r1: 1, c1, r2: 3, c2 });
      expect(selection.getState().lost).toBeNull();
    }
  });

  it("is the active cell alone where a row or a field nobody chose comes in", () => {
    for (const other of [
      sheet(["r0", "r1", "r9", "r2", "r3", "r4"]),
      // One of them took its place: as many rows, and not the same.
      sheet(["r0", "r1", "r9", "r3", "r4"]),
      sheet(["r0", "r1", undefined, "r3", "r4"]),
      sheet(ROWS, ["a", "c", "b"]),
      // Its active cell, in the middle of it, is no end of a range.
      sheet(["r0", "r1", "r3", "r2"]),
    ]) {
      const selection = ranged();
      selection.follow(other);
      const { active, anchor, lost } = selection.getState();
      expect(anchor).toBeNull();
      expect(active).toEqual({
        r: other.placesOf(new Set(["r3"])).get("r3"),
        c: other.columns.indexOf("b"),
      });
      expect(lost).toEqual({ what: "range", at: { r: 3, c: 1 } });
      // And all of it again when they are side by side.
      selection.follow(sheet(ROWS));
      expect(selection.getRange()).toEqual({ r1: 1, c1: 0, r2: 3, c2: 1 });
    }
  });

  it("is a range still with the row or the field it ended on gone", () => {
    for (const [left, active, other] of [
      [sheet(["r0", "r1", "r2", "r4"]), { r: 2, c: 1 }, { r: 1, c: 0 }],
      [sheet(["r4", "r2", "r1", "r0"]), { r: 1, c: 1 }, { r: 2, c: 0 }],
      [sheet(["r0", "r1"]), { r: 1, c: 1 }, { r: 1, c: 0 }],
      [sheet(ROWS, ["c", "a"]), { r: 3, c: 1 }, { r: 1, c: 1 }],
      // A row nobody chose came among those left.
      [sheet(["r0", "r1", "r9", "r2"]), { r: 3, c: 1 }, null],
    ] as const) {
      const selection = ranged();
      selection.follow(left);
      expect(selection.getState()).toMatchObject({ active, anchor: other });
      // Back, as by an undo: all of it again, from the cell one was on.
      selection.follow(sheet(ROWS));
      expect(selection.getState()).toMatchObject({
        active: { r: 3, c: 1 },
        anchor: { r: 1, c: 0 },
        lost: null,
      });
    }
    // Drawn from its last row up, it goes on from its first one left.
    const up = over(ROWS);
    up.update({ anchor: { r: 3, c: 1 }, active: { r: 1, c: 0 } });
    up.follow(sheet(["r0", "r2", "r3", "r4"]));
    expect(up.getState()).toMatchObject({
      active: { r: 1, c: 0 },
      anchor: { r: 2, c: 1 },
    });
    up.follow(sheet(["r0", "r4"]));
    expect(up.getState()).toMatchObject({ active: null, anchor: null });
  });

  it("is no other cell of its range while the one that goes is edited", () => {
    const selection = ranged();
    selection.update({ editing: { rowId: "r3", column: "b" } });
    selection.follow(sheet(["r0", "r1", "r2"]));
    expect(selection.getState().active).toBeNull();
    selection.update({ editing: null });
    selection.follow(sheet(["r0", "r1", "r2", "r4"]));
    expect(selection.getState().active).toBeNull();
    selection.follow(sheet(ROWS));
    expect(selection.getRange()).toEqual({ r1: 3, c1: 1, r2: 3, c2: 1 });
  });

  it("holds the rows not read by their places, until rows move", () => {
    const rows = [...ROWS.slice(0, 2), undefined, undefined, undefined];
    const selection = over(rows);
    selection.update({ anchor: { r: 0, c: 0 }, active: { r: 4, c: 3 } });
    // Read since, at the same places: they are known from now on.
    selection.follow(sheet(["r0", "r1", "r2", undefined, "r4"]));
    expect(selection.getRange()).toEqual({ r1: 0, c1: 0, r2: 4, c2: 3 });
    // One row fewer, and nobody knows which: the active cell alone is left.
    selection.follow(sheet(["r0", "r1", undefined, "r4"]));
    expect(selection.getRange()).toEqual({ r1: 3, c1: 3, r2: 3, c2: 3 });
    // For good: the same number of rows is not the same rows.
    selection.follow(sheet(["r0", "r1", "r2", "r3", "r4"]));
    expect(selection.getRange()).toEqual({ r1: 4, c1: 3, r2: 4, c2: 3 });
  });

  it("is not cut to the rows read, which are not all it held", () => {
    const selection = over(["r0", "r1", undefined, undefined]);
    selection.update({ anchor: { r: 3, c: 0 }, active: { r: 0, c: 0 } });
    selection.follow(sheet(["r9", "r0", "r1", undefined, undefined]));
    expect(selection.getRange()).toEqual({ r1: 1, c1: 0, r2: 1, c2: 0 });
    // Nor does one of them stand in for the cell one was on.
    const gone = over(["r0", "r1", undefined, undefined]);
    gone.update({ anchor: { r: 3, c: 0 }, active: { r: 0, c: 0 } });
    gone.follow(sheet(["r1", undefined, undefined]));
    expect(gone.getState()).toMatchObject({ active: null, anchor: null });
  });

  it("is nothing where its one row was not read and rows moved", () => {
    const selection = over(["r0", undefined, undefined]);
    selection.update({ active: { r: 2, c: 0 } });
    selection.follow(sheet(["r0", undefined, undefined], undefined, undefined));
    expect(selection.getState().active).toEqual({ r: 2, c: 0 });
    const counted = over(["r0", undefined, undefined]);
    counted.update({ active: { r: 2, c: 0 } });
    counted.follow(sheet(["r0", undefined, undefined, undefined]));
    expect(counted.getState().active).toBeNull();
    // Nor is the row that later comes to its place.
    counted.follow(sheet(["r0", "r1", "r2"]));
    expect(counted.getState().active).toBeNull();
  });

  it("gives a fill up when its rows move, and goes on when others do", () => {
    const selection = over(ROWS);
    selection.update({ active: { r: 1, c: 0 } });
    selection.update({ fillTo: 3 });
    selection.follow(sheet(["r0", "r1", "r2", "r3", "r9"]));
    expect(selection.getState().fillTo).toBe(3);
    // The range stands still, and a row it would write is another.
    selection.follow(sheet(["r0", "r1", "r2", "r8", "r9"]));
    expect(selection.getState().fillTo).toBeNull();
    expect(selection.getState().active).toEqual({ r: 1, c: 0 });
    selection.update({ fillTo: 3 });
    selection.follow(sheet(["r1", "r2", "r8", "r9"]));
    expect(selection.getState().fillTo).toBeNull();
    expect(selection.getState().active).toEqual({ r: 0, c: 0 });
  });

  it("says whether rows read meanwhile are those asked for", () => {
    const selection = over(["r0", undefined, undefined]);
    const asked = selection.rowsAt(0, 2);
    selection.follow(sheet(["r0", "r1", "r2"]));
    expect(selection.stillAt(asked)).toBe(true);
    selection.follow(sheet(["r1", "r2", "r3"]));
    expect(selection.stillAt(asked)).toBe(false);
    selection.follow(sheet(["r0", "r1", "r2", "r3"]));
    expect(selection.stillAt(asked)).toBe(false);
  });

  it("says whether all that was chosen still is, in its order", () => {
    const whole = (...shown: Parameters<typeof sheet>) => {
      const selection = ranged();
      const asked = selection.held();
      selection.follow(sheet(...shown));
      return asked !== null && selection.stillHeld(asked);
    };
    expect(whole(ROWS)).toBe(true);
    // Elsewhere, and side by side.
    expect(whole(["r9", "r8", "r1", "r2", "r3"], ["c", "a", "b"])).toBe(true);
    for (const ids of [
      ["r0", "r1", "r9", "r2", "r3"],
      ["r0", "r1", "r3", "r4"],
      ["r0", "r1", "r2", "r4"],
      ["r3", "r2", "r1"],
    ]) {
      expect(whole(ids), ids.join()).toBe(false);
    }
    for (const columns of [
      ["a", "c", "b"],
      ["b", "a", "c"],
      ["b", "c"],
    ]) {
      expect(whole(ROWS, columns), columns.join()).toBe(false);
    }
    // Those not read are the same while there are as many.
    const unread = over(["r0", undefined, undefined]);
    unread.update({ anchor: { r: 0, c: 0 }, active: { r: 2, c: 0 } });
    const asked = unread.held();
    if (!asked) throw new Error("nothing is chosen");
    unread.follow(sheet(["r0", "r1", undefined]));
    expect(unread.stillHeld(asked)).toBe(true);
    unread.follow(sheet(["r9", "r0", "r1", undefined]));
    expect(unread.stillHeld(asked)).toBe(false);
  });

  it("knows a choice of the person's from a row that moved", () => {
    const selection = over(ROWS);
    selection.update({ active: { r: 3, c: 1 } });
    const choice = selection.getChoice();
    selection.follow(sheet(["r1", "r2", "r3", "r4"]));
    expect(selection.getChoice()).toBe(choice);
    selection.update({ active: { r: 3, c: 1 } });
    expect(selection.getChoice()).not.toBe(choice);
  });
});
