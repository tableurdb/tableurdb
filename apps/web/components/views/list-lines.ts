import { isLinkArray } from "../../lib/format";
import type { Folded } from "../../lib/kept-folds";
import type { CatalogColumn, RowItem, ViewConfig } from "../../lib/types";
import { ceilingOf } from "@tableurdb/core";

/** A list nests the rows it has read, this many at most, and says so past it. */
export const LIST_CEILING = ceilingOf("display.list_rows");

/**
 * The fields a list can nest its rows by: a link to one row of the same
 * table, which each row holds itself. The other side of such a link, the
 * rows under a row, is the same nesting read backwards, and is left out.
 */
export function parentColumns(
  columns: readonly CatalogColumn[],
  tableId: string,
): CatalogColumn[] {
  return columns.filter(
    (column) =>
      column.fieldType === "relation_one_to_many" &&
      column.relation?.targetTableId === tableId &&
      column.relation.direction === "forward",
  );
}

/**
 * The link a list nests by: the one its view chose, or the table's first
 * where it never chose. Empty, or gone since, it nests by none.
 */
export function parentColumn(
  config: Pick<ViewConfig, "parentColumn">,
  parents: readonly CatalogColumn[],
): string | undefined {
  const chosen = config.parentColumn ?? parents[0]?.name;
  return parents.find((column) => column.name === chosen)?.name;
}

/** A row as a list draws it: how deep, and what it has under it. */
export type ListLine = {
  row: RowItem;
  /** 1 for a row under no other. */
  level: number;
  /** The rows straight under it, among those read. */
  children: number;
  folded: boolean;
};

/** The row that one names in the link a list nests by, but for itself. */
export function rowAbove(
  row: RowItem,
  parent: string | undefined,
): { id: string; label: string } | undefined {
  const value = parent && row[parent as keyof RowItem];
  const above = isLinkArray(value) ? value[0] : undefined;
  return above?.id === row.id ? undefined : above;
}

export const linkAbove = (row: RowItem, parent: string | undefined) =>
  rowAbove(row, parent)?.id;

/** The row each names there, among those read. */
function linksAbove(
  rows: readonly RowItem[],
  parent: string | undefined,
): ReadonlyMap<string, string> {
  const known = new Set(rows.map((row) => row.id));
  const linked = new Map<string, string>();
  for (const row of rows) {
    const id = linkAbove(row, parent);
    if (id !== undefined && known.has(id)) linked.set(row.id, id);
  }
  return linked;
}

/**
 * The rows in the order a list draws them: each under the row its link
 * names, in the view's own order among the rows of one parent. A row whose
 * parent is not among the rows read (filtered out, past the ceiling,
 * deleted) is drawn under no other, so that nothing is hidden; so are the
 * rows of a loop, which have no top. What is under a folded row is left
 * out.
 */
export function listLines(
  rows: readonly RowItem[],
  parent: string | undefined,
  folded: Folded,
): ListLine[] {
  const linked = linksAbove(rows, parent);
  // A row that is its own ancestor has no top: it goes under no other.
  const looped = (start: string): boolean => {
    const seen = new Set<string>();
    for (
      let at = linked.get(start);
      at !== undefined && !seen.has(at);
      at = linked.get(at)
    ) {
      if (at === start) return true;
      seen.add(at);
    }
    return false;
  };
  const under = new Map<string | undefined, RowItem[]>();
  for (const row of rows) {
    const above = looped(row.id) ? undefined : linked.get(row.id);
    const siblings = under.get(above);
    if (siblings) siblings.push(row);
    else under.set(above, [row]);
  }
  const lines: ListLine[] = [];
  // Depth first, without recursion: a chain of rows may be thousands deep.
  const pending: Array<{ row: RowItem; level: number }> = (
    under.get(undefined) ?? []
  )
    .map((row) => ({ row, level: 1 }))
    .reverse();
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { row, level } = next;
    const below = under.get(row.id) ?? [];
    const isFolded = folded.has(row.id) && below.length > 0;
    lines.push({ row, level, children: below.length, folded: isFolded });
    if (isFolded) continue;
    for (let index = below.length - 1; index >= 0; index -= 1) {
      const child = below[index];
      if (child) pending.push({ row: child, level: level + 1 });
    }
  }
  return lines;
}

/**
 * Where a row added under another is drawn: after all that is under that
 * one, a level below it. Under none, last. Nowhere once that row has gone.
 */
export function placeUnder(
  lines: readonly ListLine[],
  under: string | undefined,
): { at: number; level: number } | undefined {
  if (under === undefined) return { at: lines.length, level: 1 };
  const above = lines.findIndex(({ row }) => row.id === under);
  const level = lines[above]?.level;
  if (level === undefined) return undefined;
  let at = above + 1;
  while ((lines[at]?.level ?? 0) > level) at += 1;
  return { at, level: level + 1 };
}

/** One place of a list as it is drawn: a line of its rows, or one being added. */
export type DrawnLine<Added> =
  { line: number } | { added: Added; level: number };

/**
 * What a list draws, from top to bottom: the lines of its rows and, after all
 * that is under the row each goes under, those being added. One whose row
 * above is folded away, or gone, is not drawn.
 */
export function withAdded<Added extends { under?: string | undefined }>(
  lines: readonly ListLine[],
  adding: readonly Added[],
): {
  drawn: ReadonlyArray<DrawnLine<Added>>;
  /** The place a line is drawn at. */
  placeOf: (line: number) => number;
} {
  const before = new Map<number, Array<{ added: Added; level: number }>>();
  for (const added of adding) {
    const place = placeUnder(lines, added.under);
    if (!place) continue;
    const there = before.get(place.at) ?? [];
    there.push({ added, level: place.level });
    before.set(place.at, there);
  }
  // Under several rows that end together, the deepest one's come first.
  for (const there of before.values()) there.sort((a, b) => b.level - a.level);
  const drawn: Array<DrawnLine<Added>> = [];
  const places: number[] = [];
  for (let line = 0; line <= lines.length; line += 1) {
    drawn.push(...(before.get(line) ?? []));
    if (line === lines.length) break;
    places.push(drawn.length);
    drawn.push({ line });
  }
  return { drawn, placeOf: (line) => places[line] ?? line };
}

/**
 * Where a list draws a row, of the place its reads have it at: nowhere past
 * those it reads.
 */
export function placeInList(
  place: number | null | undefined,
): number | null | undefined {
  return place != null && place >= LIST_CEILING ? null : place;
}
