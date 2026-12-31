import { isBlankCell, rowError, ownValue } from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";
import { editingOf } from "../fields/field-editing";

/** How a field that is picked, not typed, is given its value. */
const PICKED: ReadonlySet<string> = new Set([
  "options",
  "people",
  "links",
  "date",
  "rating",
  "checkbox",
]);

/**
 * Whether a field may be changed on a card, where it is shown: one whose
 * value is picked. A text is typed in the row's panel, which has the room.
 */
export function pickedOnCard(fieldType: string): boolean {
  return PICKED.has(editingOf(fieldType).by);
}

/**
 * The fields a card draws of a row, each with its value: those that hold
 * something, or whose value is an error to show. A field that holds
 * nothing is left out, name and all: a name over an empty place says
 * nothing of the row. A box not ticked and a zero are values. `held` is the
 * one being changed, which stays while it is emptied.
 */
export function drawnFields<Column extends { name: string }>(
  row: Readonly<Record<string, unknown>>,
  columns: readonly Column[],
  held?: string | null,
): Array<{ column: Column; value: unknown; error: string | null }> {
  return columns.flatMap((column) => {
    const value = ownValue(row, column.name);
    const error = rowError(row, column.name);
    return error === null && isBlankCell(value) && column.name !== held
      ? []
      : [{ column, value, error }];
  });
}

/**
 * The fields a view tells of a row, on its card or where it is pointed at:
 * those it names, in its order, else the first ones. A link of the view tells
 * the same, among those it shows.
 */
export function cardColumns(
  config: { cardFields?: readonly string[] | undefined },
  columns: readonly CatalogColumn[],
  exclude: readonly string[],
): CatalogColumn[] {
  // What the view already says of the card, such as its stack, is not said on
  // it again, though it was picked before: the picker offers it no more.
  const told = columns.filter((column) => !exclude.includes(column.name));
  return config.cardFields
    ? config.cardFields.flatMap(
        (name) => told.find((column) => column.name === name) ?? [],
      )
    : told.filter((column) => !column.isPrimary).slice(0, 4);
}
