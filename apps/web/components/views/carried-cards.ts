import type { RowPlace } from "../../lib/row-place";
import type { RowItem } from "../../lib/types";
import type { StackPlace } from "./kanban-stacks";

/**
 * A card on its way to a stack: drawn there while it is saved and read
 * again, not back where it was until then. `place` is where in the stack: an
 * end, or beside another card; without one, the view's own order says it
 * once read.
 */
export type CarriedCard = {
  rowId: string;
  to: string;
  place: RowPlace | "top" | "bottom" | undefined;
};

/** The rows of a kanban in one order, and where each stack's are in it. */
type StackOrder = {
  /** Those read so far: the order is worked out again as they change. */
  rows: readonly RowItem[];
  places: ReadonlyMap<string, StackPlace>;
  rowAt: (index: number) => RowItem | undefined;
  indexOfRow: (rowId: string) => number | undefined;
};

/** The stack that holds a place of the order. */
function stackAt(
  places: StackOrder["places"],
  index: number,
): string | undefined {
  for (const [id, { start, count }] of places) {
    if (index >= start && index < start + count) return id;
  }
  return undefined;
}

/** Between which rows a card goes in its stack: before the one at the place. */
function gapFor(
  { places, indexOfRow }: StackOrder,
  { to, place }: CarriedCard,
): number {
  const run = places.get(to);
  // A stack that holds no row has no place yet: past every other's.
  if (!run) {
    return Math.max(
      0,
      ...[...places.values()].map(({ start, count }) => start + count),
    );
  }
  const end = run.start + run.count;
  if (place === "top") return run.start;
  if (place === undefined || place === "bottom") return end;
  const [beside, past] =
    "before" in place ? [place.before, 0] : [place.after, 1];
  const at = indexOfRow(beside);
  return at !== undefined && stackAt(places, at) === to ? at + past : end;
}

/** The same order, with one card where it goes. */
function carry(order: StackOrder, card: CarriedCard): StackOrder {
  const { rows, places, rowAt, indexOfRow } = order;
  const from = indexOfRow(card.rowId);
  const row = from === undefined ? undefined : rowAt(from);
  const own = from === undefined ? undefined : stackAt(places, from);
  if (from === undefined || !row || own === undefined) return order;
  // Read again since, it is where the view's order puts it.
  if (own === card.to && card.place === undefined) return order;
  const gap = gapFor(order, card);
  const at = gap > from ? gap - 1 : gap;
  if (own === card.to && at === from) return order;

  const next = new Map<string, StackPlace>();
  for (const [id, run] of places) {
    const count = run.count - (id === own ? 1 : 0) + (id === card.to ? 1 : 0);
    // A stack its last card leaves has no place, as when it is read.
    if (count === 0) continue;
    const start =
      run.start -
      (run.start > from ? 1 : 0) +
      (id !== card.to && run.start >= gap ? 1 : 0);
    next.set(id, { ...run, start, count });
  }
  if (!places.has(card.to)) {
    next.set(card.to, { start: at, count: 1, value: null });
  }
  return {
    rows,
    places: next,
    rowAt: (index) => {
      if (index === at) return row;
      if (index >= from && index < at) return rowAt(index + 1);
      if (index <= from && index > at) return rowAt(index - 1);
      return rowAt(index);
    },
    indexOfRow: (rowId) => {
      if (rowId === card.rowId) return at;
      const index = indexOfRow(rowId);
      if (index === undefined) return undefined;
      if (index > from && index <= at) return index - 1;
      if (index < from && index >= at) return index + 1;
      return index;
    },
  };
}

/**
 * The order a kanban draws while cards are on their way. Said once more of a
 * card that has arrived, it changes nothing: the board does not move when the
 * rows are read again.
 */
export function withCarried(
  read: StackOrder,
  carried: readonly CarriedCard[],
): StackOrder {
  return carried.reduce((order, card) => carry(order, card), read);
}
