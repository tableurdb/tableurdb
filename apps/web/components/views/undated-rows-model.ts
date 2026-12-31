import { ownValue } from "@tableurdb/core";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { fieldTakesChanges } from "../table/cell-lets";
import { writtenDate } from "../table/field-roles";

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

/** Whether a row may do without a date: one its reader writes, not asked of it. */
const mayGo = (date: CatalogColumn) =>
  !date.required && writtenDate(date) !== undefined && fieldTakesChanges(date);

/**
 * Whether any row may leave the days, as a list that takes them back says.
 * Where one date must stay, only a row that holds none in it does (`datesOff`).
 */
export function datesMayGo(
  dates: ReadonlyArray<CatalogColumn | undefined>,
): boolean {
  return dates.every((date) => !date || mayGo(date));
}

/**
 * What takes a row off the days: every date it holds of those that place it,
 * emptied. Null when one of them must stay, worked out by the table, asked of
 * every row or closed to the reader: the row would still be on its day.
 */
export function datesOff(
  row: RowItem,
  dates: ReadonlyArray<CatalogColumn | undefined>,
  lets: (date: CatalogColumn) => boolean,
): Record<string, null> | null {
  const held = dates.flatMap((date) =>
    date && (ownValue(row, date.name) ?? "") !== "" ? [date] : [],
  );
  return held.length > 0 && held.every((date) => mayGo(date) && lets(date))
    ? Object.fromEntries(held.map(({ name }) => [name, null]))
    : null;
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
