/**
 * Where a row goes when someone moves it by hand (ADR 0060). The server
 * places it just before or just after another row; these say which.
 */
import type { RowPlace } from "@tableurdb/core";

export type { RowPlace };

/** Where a carried row goes, and where it was, for undo, when that is known. */
export type CarriedPlace = { place: RowPlace; back: RowPlace | null };

/**
 * A row dropped on another of the same list takes that row's slot: after
 * it when it came from above, before it when it came from below. From another
 * list, it goes on the side the pointer is on: past the middle (`lower`),
 * after it.
 */
export function dropPlace(
  from: number | undefined,
  to: number,
  targetId: string,
  lower = false,
): RowPlace {
  return (from === undefined ? lower : from < to)
    ? { after: targetId }
    : { before: targetId };
}

/**
 * Where a row dropped between the cards of a list goes, or under them all:
 * before the first whose middle is under the pointer, else after the last.
 * `cards` are those drawn, in their order, and `from` where the row was when
 * it is of the same list. Null when it would not move, or has no neighbour.
 */
export function placeAmong(
  cards: ReadonlyArray<{ id: string; index: number; middle: number }>,
  pointer: number,
  from?: number,
): RowPlace | null {
  const others = cards.filter((card) => card.index !== from);
  const next = others.find((card) => card.middle > pointer);
  if (next) return next.index - 1 === from ? null : { before: next.id };
  const last = others.at(-1);
  return !last || last.index + 1 === from ? null : { after: last.id };
}

/**
 * The place between two neighbours: after the row above, or before the
 * row below when it was first. Null when it had neither.
 */
export function placeBetween(
  above: string | undefined,
  below: string | undefined,
): RowPlace | null {
  if (above !== undefined) return { after: above };
  if (below !== undefined) return { before: below };
  return null;
}

/**
 * Where a row stood among the rows a view reads, for undo: beside the row
 * above it, or below. Where the view has groups or stacks, `own` says which
 * rows are of the same one: a row of another says nothing of its place.
 */
export function formerPlace<Row extends { id: string }>(
  from: number | undefined,
  rowAt: (index: number) => Row | undefined,
  own: (row: Row) => boolean = () => true,
): RowPlace | null {
  if (from === undefined) return null;
  const neighbour = (index: number) => {
    const row = rowAt(index);
    return row && own(row) ? row.id : undefined;
  };
  return placeBetween(neighbour(from - 1), neighbour(from + 1));
}
