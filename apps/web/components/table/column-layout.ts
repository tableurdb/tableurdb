import { inViewOrder } from "@tableurdb/core";

/** Columns in the view's field order, the primary first (`inViewOrder`). */
export function orderColumns<T extends { name: string; isPrimary?: boolean }>(
  columns: readonly T[],
  fieldOrder: readonly string[] | undefined,
): T[] {
  const primary = columns.find((column) => column.isPrimary);
  return inViewOrder(columns, fieldOrder, primary?.name);
}

/**
 * The field a field changes places with when moved one step: none past
 * either end, and none for or past the primary, which stays first.
 */
export function fieldBeside<T extends { name: string; isPrimary?: boolean }>(
  columns: readonly T[],
  index: number,
  step: -1 | 1,
): T | undefined {
  const field = columns[index];
  const other = columns[index + step];
  return field && other && !field.isPrimary && !other.isPrimary
    ? other
    : undefined;
}

/**
 * Where a field stands once dropped on another: at that field's place, or
 * just after the primary, which stays first and does not move itself.
 */
export function placeAfterMove(
  columns: ReadonlyArray<{ name: string; isPrimary?: boolean }>,
  from: string,
  to: string,
): number {
  const start = columns.findIndex((column) => column.name === from);
  const target = columns.findIndex((column) => column.name === to);
  if (start < 0 || target < 0 || columns[start]?.isPrimary) return start;
  return columns[target]?.isPrimary ? target + 1 : target;
}

/**
 * The side of the field it is dropped on where a field falls, for the line
 * that shows it; none where it would stay at its place.
 */
export function sideOfMove(
  columns: ReadonlyArray<{ name: string; isPrimary?: boolean }>,
  from: string,
  to: string,
): "before" | "after" | null {
  const start = columns.findIndex((column) => column.name === from);
  const target = columns.findIndex((column) => column.name === to);
  const place = placeAfterMove(columns, from, to);
  if (place === start) return null;
  // Taken from before, it lets the field it is dropped on slide to its left.
  return place > target || start < target ? "after" : "before";
}

/** Columns not listed in the view's hidden fields; the primary never hides. */
export function visibleColumns<T extends { name: string; isPrimary?: boolean }>(
  columns: readonly T[],
  hiddenFields: readonly string[] | undefined,
): T[] {
  const hidden = new Set(hiddenFields ?? []);
  return columns.filter(
    (column) => column.isPrimary || !hidden.has(column.name),
  );
}

/** Columns frozen when the view sets none: the primary field. */
export const DEFAULT_FROZEN = 1;
