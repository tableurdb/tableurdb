import { describe, expect, it } from "vitest";
import {
  canResize,
  moveWidget,
  packWidgets,
  placeWidget,
  resizeWidget,
  textRows,
  widgetCell,
} from "./widget-layout";

const chart = { id: "chart", kind: "chart", x: 0, y: 0, w: 6, h: 4 };
const metric = { id: "metric", kind: "metric", x: 6, y: 0, w: 3, h: 2 };
const view = { id: "view", kind: "view_embed", x: 0, y: 4, w: 12, h: 4 };

describe("moving a dashboard's widgets", () => {
  it("moves a widget a place earlier, the others packed after it", () => {
    expect(moveWidget([chart, metric, view], "metric", -1)).toEqual([
      { id: "metric", kind: "metric", x: 0, y: 0, w: 3, h: 2 },
      { id: "chart", kind: "chart", x: 3, y: 0, w: 6, h: 4 },
      { id: "view", kind: "view_embed", x: 0, y: 4, w: 12, h: 4 },
    ]);
    expect(moveWidget([chart, metric, view], "metric", 1)).toEqual([
      { id: "chart", kind: "chart", x: 0, y: 0, w: 6, h: 4 },
      { id: "view", kind: "view_embed", x: 0, y: 4, w: 12, h: 4 },
      { id: "metric", kind: "metric", x: 0, y: 8, w: 3, h: 2 },
    ]);
  });

  it("moves nothing past the first or the last, nor an unknown widget", () => {
    expect(moveWidget([chart, metric, view], "chart", -1)).toBeNull();
    expect(moveWidget([chart, metric, view], "view", 1)).toBeNull();
    expect(moveWidget([chart, metric], "gone", 1)).toBeNull();
  });

  it("puts a widget in another's place and packs the rest", () => {
    expect(placeWidget([chart, metric, view], "view", 0)).toEqual([
      { id: "view", kind: "view_embed", x: 0, y: 0, w: 12, h: 4 },
      { id: "chart", kind: "chart", x: 0, y: 4, w: 6, h: 4 },
      { id: "metric", kind: "metric", x: 6, y: 4, w: 3, h: 2 },
    ]);
    expect(placeWidget([chart, metric, view], "metric", 0)).toEqual(
      moveWidget([chart, metric, view], "metric", -1),
    );
  });

  it("refuses an index outside the list, the widget's own place, and an unknown widget", () => {
    expect(placeWidget([chart, metric, view], "metric", -1)).toBeNull();
    expect(placeWidget([chart, metric, view], "metric", 3)).toBeNull();
    expect(placeWidget([chart, metric, view], "metric", 1)).toBeNull();
    expect(placeWidget([chart, metric, view], "gone", 0)).toBeNull();
  });

  it("lays out none over another, a widget too wide kept to the grid", () => {
    const packed = packWidgets([
      { id: "a", x: 0, y: 0, w: 8, h: 2 },
      { id: "b", x: 0, y: 0, w: 8, h: 2 },
      { id: "c", x: 0, y: 0, w: 20, h: 2 },
    ]);
    expect(packed.map((widget) => [widget.x, widget.y, widget.w])).toEqual([
      [0, 0, 8],
      [0, 2, 8],
      [0, 4, 12],
    ]);
  });
});

describe("a widget's size", () => {
  it("grows and shrinks by a step, the others packed around it", () => {
    expect(
      resizeWidget([view, metric, chart], "chart", { side: "w", by: 1 }),
    ).toEqual([
      { id: "chart", kind: "chart", x: 0, y: 0, w: 7, h: 4 },
      { id: "metric", kind: "metric", x: 7, y: 0, w: 3, h: 2 },
      { id: "view", kind: "view_embed", x: 0, y: 4, w: 12, h: 4 },
    ]);
    expect(
      resizeWidget([chart, metric, view], "chart", { side: "h", by: -1 }),
    ).toEqual([
      { id: "chart", kind: "chart", x: 0, y: 0, w: 6, h: 3 },
      { id: "metric", kind: "metric", x: 6, y: 0, w: 3, h: 2 },
      { id: "view", kind: "view_embed", x: 0, y: 3, w: 12, h: 4 },
    ]);
  });

  it("sends what no longer fits beside it to the next row", () => {
    const wide = { ...chart, w: 9 };
    expect(
      resizeWidget([wide, { ...metric, x: 9 }], "chart", { side: "w", by: 1 }),
    ).toEqual([
      { id: "chart", kind: "chart", x: 0, y: 0, w: 10, h: 4 },
      { id: "metric", kind: "metric", x: 0, y: 4, w: 3, h: 2 },
    ]);
  });

  it("stops at the sizes the server takes, and knows no other widget", () => {
    const small = { ...metric, w: 2, h: 2 };
    const large = { ...metric, w: 12, h: 12 };
    for (const side of ["w", "h"] as const) {
      expect(canResize(small, { side, by: -1 })).toBe(false);
      expect(canResize(small, { side, by: 1 })).toBe(true);
      expect(canResize(large, { side, by: 1 })).toBe(false);
      expect(canResize(large, { side, by: -1 })).toBe(true);
      expect(resizeWidget([small], "metric", { side, by: -1 })).toBeNull();
      expect(resizeWidget([large], "metric", { side, by: 1 })).toBeNull();
    }
    expect(resizeWidget([chart], "gone", { side: "w", by: 1 })).toBeNull();
  });
});

describe("a text's size", () => {
  it("goes down to one row, and to no fewer columns than another", () => {
    const title = { ...view, id: "title", kind: "text", h: 2 };
    expect(canResize(title, { side: "h", by: -1 })).toBe(true);
    expect(canResize({ ...title, h: 1 }, { side: "h", by: -1 })).toBe(false);
    expect(canResize({ ...title, w: 2 }, { side: "w", by: -1 })).toBe(false);
  });

  it("begins with the rows that what it says takes", () => {
    expect(textRows("")).toBe(1);
    expect(textRows("Before tax.")).toBe(1);
    expect(textRows("Before tax.\n\n- Orders\n- Returns")).toBe(2);
    expect(textRows("a".repeat(400))).toBe(2);
    expect(textRows("a\n".repeat(400))).toBe(12);
  });
});

describe("widgetCell", () => {
  const widget = { id: "a", x: 3, y: 2, w: 6, h: 4 };

  it("says its place among the twelve columns, and its height without them", () => {
    expect(widgetCell(widget)).toEqual({
      "--widget-column": "4 / span 6",
      "--widget-row": "3 / span 4",
      // Four rows of 4.5rem, and the three gaps of 0.75 between them.
      "--widget-height": "20.25rem",
    });
  });
});
