import { describe, expect, it } from "vitest";
import {
  figureInset,
  groupTitleRoom,
  SCROLL_ROOM,
  sheetGeometry,
} from "./grid-geometry";
import { ADD_FIELD_WIDTH, gutterWidth } from "./margin-column";

const GUTTER = 72;

describe("sheetGeometry", () => {
  it("places each column after the gutter and the columns before it", () => {
    const geometry = sheetGeometry(GUTTER, [100, 200, 50], 1, ADD_FIELD_WIDTH);
    expect(geometry.offsets).toEqual([GUTTER, GUTTER + 100, GUTTER + 300]);
    expect(geometry.sheetWidth).toBe(GUTTER + 350 + ADD_FIELD_WIDTH);
    expect(geometry.totalWidth).toBe(GUTTER + 350 + 120);
    expect(geometry.frozenCount).toBe(1);
    expect(geometry.frozenWidth).toBe(100);
  });

  it("freezes no more columns than there are, and none on an empty sheet", () => {
    const all = sheetGeometry(GUTTER, [100, 200], 5, 0);
    expect(all.frozenCount).toBe(2);
    expect(all.frozenWidth).toBe(300);
    const none = sheetGeometry(GUTTER, [], 1, 0);
    expect(none.offsets).toEqual([]);
    expect(none.frozenCount).toBe(0);
    expect(none.frozenWidth).toBe(0);
    expect(none.sheetWidth).toBe(GUTTER);
  });

  it("keeps in place only the frozen columns that leave the others room to scroll", () => {
    const widths = [200, 200, 200, 200, 200];
    // A window wide enough for the five and the room: all stay.
    const wide = sheetGeometry(
      GUTTER,
      widths,
      5,
      0,
      GUTTER + 1000 + SCROLL_ROOM,
    );
    expect(wide.frozenCount).toBe(5);
    expect(wide.frozenWidth).toBe(1000);
    // One pixel less, and the last frozen column scrolls with the rest.
    const less = sheetGeometry(
      GUTTER,
      widths,
      5,
      0,
      GUTTER + 1000 + SCROLL_ROOM - 1,
    );
    expect(less.frozenCount).toBe(4);
    expect(less.frozenWidth).toBe(800);
    // A window that has no room beside the first column keeps none.
    const narrow = sheetGeometry(GUTTER, widths, 5, 0, GUTTER + 200);
    expect(narrow.frozenCount).toBe(0);
    expect(narrow.frozenWidth).toBe(0);
    // Where the columns stand does not change: only which ones stay.
    expect(narrow.offsets).toEqual(wide.offsets);
    expect(narrow.totalWidth).toBe(wide.totalWidth);
  });

  it("keeps what the view freezes until the window is measured", () => {
    expect(sheetGeometry(GUTTER, [200, 200, 200], 3, 0).frozenCount).toBe(3);
    expect(
      sheetGeometry(GUTTER, [200, 200, 200], 3, 0, undefined).frozenCount,
    ).toBe(3);
  });
});

describe("gutterWidth", () => {
  it("leaves the last row's number its room, and an empty table one digit's", () => {
    expect(gutterWidth(0)).toBe(GUTTER);
    expect(gutterWidth(9)).toBe(GUTTER);
    expect(gutterWidth(10)).toBe(GUTTER + 8);
    expect(gutterWidth(1_000_000)).toBe(GUTTER + 48);
  });
});

describe("groupTitleRoom", () => {
  const offsets = [80, 280, 400];
  const widths = [200, 120, 120];

  it("stops the title at the first figure", () => {
    expect(groupTitleRoom(offsets, widths, 1, 0, "8")).toBe(280);
    expect(groupTitleRoom(offsets, widths, 2, 3, "8")).toBe(400);
    expect(groupTitleRoom(offsets, widths, -1, 0, undefined)).toBeUndefined();
  });

  it("shares the first field with its figure, and keeps the title some room", () => {
    expect(groupTitleRoom(offsets, widths, 0, 0, undefined)).toBe(184);
    expect(groupTitleRoom([80], [40], 0, 0, undefined)).toBe(96);
    // A level further in begins further in, and keeps as much.
    expect(groupTitleRoom([80], [40], 0, 2, undefined)).toBe(136);
  });

  it("leaves a figure what it takes, and the title the rest", () => {
    expect(groupTitleRoom(offsets, widths, 0, 2, "8")).toBe(248);
    expect(groupTitleRoom(offsets, widths, 0, 2, "12,345")).toBe(208);
    // A long one leaves the title its least room, and is cut.
    expect(groupTitleRoom(offsets, widths, 0, 2, "1,234,567,890.12")).toBe(136);
  });

  it("begins the figure past the title, in what its cell has left", () => {
    /** What the figure is drawn in, its cell's padding on the right aside. */
    const left = (figure: string, depth: number, width: number) => {
      const room = groupTitleRoom([72], [width], 0, depth, figure) ?? 0;
      const inset = figureInset(room, 72, width);
      expect(72 + inset).toBeGreaterThanOrEqual(room);
      return width - inset - 8;
    };
    // The room of its digits, whatever the level, in a wide field.
    for (const depth of [0, 1, 2])
      expect(left("12,345,678", depth, 400)).toBeGreaterThanOrEqual(10 * 8);
    // In a narrow one, less than they take at the third level.
    expect(left("12,345,678", 2, 120)).toBe(48);
    // None at all rather than a cell wider than its field.
    expect(figureInset(136, 72, 40)).toBe(32);
    // A title that ends before the cell takes nothing of it.
    expect(figureInset(60, 72, 120)).toBe(8);
  });
});
