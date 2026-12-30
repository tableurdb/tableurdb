import { WIDGET_SIDE, widgetRowsMin } from "@tableurdb/core";
import type { CSSProperties } from "react";

/** A widget's place on a dashboard's grid of 12 columns. */
export type PlacedWidget = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

/** One that may be made larger or smaller, as far as its kind goes. */
type SizedWidget = PlacedWidget & { kind: string };

const COLUMNS = 12;

function overlaps(a: PlacedWidget, b: PlacedWidget): boolean {
  return (
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  );
}

/**
 * The widgets laid out again in `order`, each at the first place where it
 * fits after the one before it, reading by row then by column: their
 * sizes kept, none over another, and read in the order given.
 */
export function packWidgets<T extends PlacedWidget>(order: readonly T[]): T[] {
  const placed: T[] = [];
  let from = { x: 0, y: 0 };
  for (const widget of order) {
    const w = Math.min(Math.max(widget.w, 1), COLUMNS);
    let spot: T | undefined;
    for (let y = from.y; !spot; y += 1) {
      for (let x = y === from.y ? from.x : 0; x + w <= COLUMNS; x += 1) {
        const candidate = { ...widget, x, y, w };
        if (!placed.some((other) => overlaps(candidate, other))) {
          spot = candidate;
          break;
        }
      }
    }
    placed.push(spot);
    from = { x: spot.x + spot.w, y: spot.y };
  }
  return placed;
}

/**
 * Where a widget stands on the page's grid: at its place among the twelve
 * columns, or, where the page is too narrow for them, across its whole
 * width, under the widget read before it and as tall as it is. The page's
 * own width decides, not the window's: beside the navigation, a window of
 * 768 pixels leaves it 480, and a widget three columns wide had 110.
 */
const PLACE =
  "col-span-full @2xl:col-(--widget-column) @2xl:row-(--widget-row)";
export const WIDGET_PLACE = `${PLACE} h-(--widget-height) @2xl:h-auto`;
/** The same for a text, which is read whole where the page is narrow. */
export const TEXT_PLACE = PLACE;
/** The grid itself, whose rows are of one height once it has its columns. */
export const WIDGET_GRID = "grid grid-cols-12 gap-3 @2xl:auto-rows-[4.5rem]";

/** What `WIDGET_PLACE` reads: this widget's place, and how tall it is. */
export function widgetCell(
  widget: PlacedWidget,
): CSSProperties & Record<`--widget-${"column" | "row" | "height"}`, string> {
  return {
    "--widget-column": `${String(widget.x + 1)} / span ${String(widget.w)}`,
    "--widget-row": `${String(widget.y + 1)} / span ${String(widget.h)}`,
    // As tall as so many rows of the grid and the gaps between them.
    "--widget-height": `${String(widget.h * 4.5 + (widget.h - 1) * 0.75)}rem`,
  };
}

/** The widgets in reading order: by row, then by column. */
export function readingOrder<T extends PlacedWidget>(
  widgets: readonly T[],
): T[] {
  return [...widgets].sort((a, b) => a.y - b.y || a.x - b.x);
}

/**
 * The layout with one widget a place earlier or later in reading order,
 * the others packed around it; null when it is already first or last.
 */
export function moveWidget<T extends PlacedWidget>(
  widgets: readonly T[],
  id: string,
  by: -1 | 1,
): T[] | null {
  const order = readingOrder(widgets);
  const at = order.findIndex((widget) => widget.id === id);
  if (at < 0) return null;
  return placeWidget(widgets, id, at + by);
}

/**
 * The layout with one widget moved to `index` in reading order, the
 * place it takes, the others packed around it. Null when the index is
 * outside the list, the widget is already there, or it is unknown.
 */
export function placeWidget<T extends PlacedWidget>(
  widgets: readonly T[],
  id: string,
  index: number,
): T[] | null {
  const order = readingOrder(widgets);
  const from = order.findIndex((widget) => widget.id === id);
  const moved = order[from];
  if (
    from < 0 ||
    !moved ||
    index < 0 ||
    index >= order.length ||
    from === index
  ) {
    return null;
  }
  const rest = order.filter((widget) => widget.id !== id);
  rest.splice(index, 0, moved);
  return packWidgets(rest);
}

/** One step wider or narrower, taller or shorter. */
export type WidgetStep = { side: "w" | "h"; by: -1 | 1 };

/** Whether a widget may take that step: the server keeps the same bounds. */
export function canResize(
  widget: SizedWidget,
  { side, by }: WidgetStep,
): boolean {
  const next = widget[side] + by;
  const least = side === "h" ? widgetRowsMin(widget.kind) : WIDGET_SIDE.min;
  return next >= least && next <= WIDGET_SIDE.max;
}

/** The characters of a line across the whole page, or about. */
const LINE_CHARS = 140;

/** The rows a new text takes on the grid, its title included. */
export function textRows(text: string): number {
  const lines =
    text === ""
      ? 0
      : text
          .split("\n")
          .reduce(
            (sum, line) =>
              sum + Math.max(1, Math.ceil(line.length / LINE_CHARS)),
            0,
          );
  // In rem: its title, lines of 1.25, and the grid's rows with their gap.
  const rows = Math.ceil((1.5 + lines * 1.25 + 0.75) / 5.25);
  return Math.min(rows, WIDGET_SIDE.max);
}

/**
 * The layout with one widget a step larger or smaller, the others packed
 * around it in the order they are read; null when it is unknown or already
 * as large, or as small, as a widget may be.
 */
export function resizeWidget<T extends SizedWidget>(
  widgets: readonly T[],
  id: string,
  step: WidgetStep,
): T[] | null {
  const widget = widgets.find((item) => item.id === id);
  if (!widget || !canResize(widget, step)) return null;
  return packWidgets(
    readingOrder(widgets).map((item) =>
      item === widget
        ? { ...item, [step.side]: item[step.side] + step.by }
        : item,
    ),
  );
}
