import type { RowItem } from "../../lib/types";

/** A read of the list: the rows it gives, and how many there are if counted. */
type ListRead = { rows: readonly RowItem[]; total: number | null };

/**
 * Whether a row left the list between two reads of it: it was given a date,
 * or deleted, and the days shown may hold it now. A list longer than its
 * read says so by its total alone.
 */
export function someLeft(before: ListRead, after: ListRead): boolean {
  const total = after.total ?? after.rows.length;
  if (total < (before.total ?? before.rows.length)) return true;
  // A row added to a list longer than its read pushes another past its end.
  if (total > after.rows.length) return false;
  const still = new Set(after.rows.map((row) => row.id));
  return before.rows.some((row) => !still.has(row.id));
}

/**
 * What a view draws while a row it was given is on its way: the rows it
 * read, and those just placed that it has not read yet.
 */
export function withPlaced(
  rows: readonly RowItem[],
  placing: readonly RowItem[],
): readonly RowItem[] {
  if (placing.length === 0) return rows;
  const read = new Set(rows.map((row) => row.id));
  return [...rows, ...placing.filter((row) => !read.has(row.id))];
}
