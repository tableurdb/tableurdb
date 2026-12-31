/**
 * The lines of a timeline that groups its rows: which group each belongs to,
 * for a bar carried from one to another.
 */
import type { GridItem } from "../grid/group-layout";
import type { BarSpan } from "./timeline-links";

export type GroupLine = Extract<GridItem, { type: "group" }>;

/** The lines of a group, from its header to the last one under it. */
export type Lane = { group: GroupLine; first: number; last: number };

/**
 * The innermost group a line is in, and the lines it takes; none before the
 * first or past the last. A header is of its own group, whatever it holds.
 */
export function laneAt(items: readonly GridItem[], line: number): Lane | null {
  if (line < 0 || line >= items.length) return null;
  for (let first = line; first >= 0; first -= 1) {
    const group = items[first];
    if (group?.type !== "group") continue;
    const next = items.findIndex(
      (item, at) =>
        at > first && item.type === "group" && item.depth <= group.depth,
    );
    const end = next < 0 ? items.length : next;
    // The word that says groups are left out is of none.
    const last = items
      .slice(first, end)
      .findLastIndex((item) => item.type !== "limit" && item.type !== "add");
    return line > first + last ? null : { group, first, last: first + last };
  }
  return null;
}

/**
 * Rows a folded group is read for, to draw the days they take. One of more
 * says so instead: days left out would look free.
 */
export const FOLDED_ROWS = 200;

/** The places of a folded group's rows; none of one too large to be drawn. */
export function foldedPlaces(group: GroupLine): number[] {
  return group.count > FOLDED_ROWS
    ? []
    : Array.from({ length: group.count }, (_, at) => group.first + at);
}

/** Days taken, and by how many rows at once. */
export type TakenDays = BarSpan & { rows: number };

/**
 * The days that rows take together, in order: a stretch for as long as the
 * same number of them do, so that what is free shows, and what is taken
 * twice.
 */
export function takenDays(spans: readonly BarSpan[]): TakenDays[] {
  const changes = new Map<number, number>();
  for (const { from, until } of spans) {
    changes.set(from, (changes.get(from) ?? 0) + 1);
    changes.set(until, (changes.get(until) ?? 0) - 1);
  }
  const taken: TakenDays[] = [];
  let rows = 0;
  let since = 0;
  for (const [at, change] of [...changes].sort(([a], [b]) => a - b)) {
    if (change === 0) continue;
    if (rows > 0) taken.push({ from: since, until: at, rows });
    rows += change;
    since = at;
  }
  return taken;
}

/**
 * The lines a page of the first `read` rows draws, when it reads no others:
 * those rows, and every group, whose header says what it holds though none of
 * its rows was read.
 */
export function linesRead(
  items: readonly GridItem[],
  read: number,
): readonly GridItem[] {
  return items.filter((item) => item.type !== "row" || item.index < read);
}
