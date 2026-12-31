/**
 * The lines of a timeline that groups its rows: which group each belongs to,
 * for a bar carried from one to another.
 */
import type { GridItem } from "../grid/group-layout";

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
