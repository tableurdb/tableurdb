import { isLinkArray, linksOneRow, type Locale } from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";
import { editableText, editingOf, type Editing } from "../fields/field-editing";
import { isComputedField, isLinkField } from "../fields/field-meta";
import type { FormAnswer } from "../views/form-answers";

/**
 * What the dialog asks: what is typed, picked on a calendar, among stars
 * or options, or ticked, a person, or a file, which a field may require.
 */
const INPUTS: ReadonlySet<Editing["by"]> = new Set([
  "typing",
  "date",
  "rating",
  "options",
  "checkbox",
  "people",
  "files",
]);

/** A link the new row holds itself: a client's own foreign key. */
export function isForwardLink(column: CatalogColumn): boolean {
  return isLinkField(column.fieldType) && linksOneRow(column);
}

/**
 * The fields a new row may fill, in grid order. A link is one of them in a
 * client's table only, where it is a key the row itself holds. In a table
 * of TableurDB's own a link is set on a row that exists: offered here, it
 * was sent as a value, and the row was refused for a field it does not
 * have.
 */
export function newRowFields(
  columns: readonly CatalogColumn[],
  external: boolean,
) {
  return columns.filter(
    (column) =>
      column.insertable &&
      !column.error &&
      !isComputedField(column.fieldType) &&
      (INPUTS.has(editingOf(column.fieldType).by) ||
        (external && isForwardLink(column))),
  );
}

/**
 * Values a row already has, as the inputs that ask them hold them: what is
 * typed is written in the reader's language, as it is read back.
 */
export function answersHolding(
  columns: readonly CatalogColumn[],
  values: Readonly<Record<string, unknown>>,
  locale: Locale,
): Record<string, FormAnswer> {
  const types = new Map(
    columns.map((column) => [column.name, column.fieldType]),
  );
  const answers: Record<string, FormAnswer> = {};
  for (const [name, value] of Object.entries(values)) {
    const fieldType = types.get(name);
    if (fieldType === undefined) continue;
    const [link] = isLinkArray(value) ? value : [];
    if (link) {
      // A link to one row, answered by that row.
      answers[name] = link.id;
    } else if (
      typeof value === "boolean" ||
      (Array.isArray(value) && value.every((item) => typeof item === "string"))
    ) {
      answers[name] = value;
    } else if (typeof value === "string" || typeof value === "number") {
      answers[name] = editableText(value, fieldType, locale);
    }
  }
  return answers;
}
