import {
  isLinkArray,
  liveDefaults,
  type Locale,
  ownValue,
  type RowMaker,
  storedDefault,
} from "@tableurdb/core";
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

/**
 * A link the row holds itself, which a row being added may be given: one
 * that shows from its other side would take a row from the one that has it.
 */
export function isOwnLink(column: CatalogColumn): boolean {
  return (
    isLinkField(column.fieldType) && column.relation?.direction === "forward"
  );
}

/** The fields a new row may fill, in grid order. */
export function newRowFields(columns: readonly CatalogColumn[]) {
  return columns.filter(
    (column) =>
      column.insertable &&
      !column.error &&
      !isComputedField(column.fieldType) &&
      (INPUTS.has(editingOf(column.fieldType).by) || isOwnLink(column)),
  );
}

/**
 * What a new row's fields take when nobody says anything: the values their
 * columns give, the day and who adds the row (ADR 0254). An instant is not
 * shown before it is known: the row takes the one it is added at.
 */
export function newRowDefaults(
  columns: readonly CatalogColumn[],
  maker: RowMaker,
): { shown: Record<string, unknown>; later: ReadonlySet<string> } {
  const shown: Record<string, unknown> = {};
  const later = new Set<string>();
  const live = liveDefaults(columns, maker);
  for (const { name, fieldType, config } of columns) {
    const value = Object.hasOwn(live, name)
      ? live[name]
      : storedDefault(fieldType, config);
    if (value === undefined) continue;
    if (fieldType === "datetime") later.add(name);
    else shown[name] = value;
  }
  return { shown, later };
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
    if (isLinkField(fieldType)) {
      if (isLinkArray(value)) answers[name] = value.map((row) => row.id);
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

/**
 * The row a filled dialog adds. What its place or a template says of a field
 * it does not ask is kept: a link, in a table of TableurDB's own. A field
 * left empty is said to be, where a default would otherwise fill it: emptied
 * by hand, or empty where the row is added, a kanban's column without a value.
 */
export function filledRow(
  asked: ReadonlyArray<{ column: { name: string } }>,
  answered: Readonly<Record<string, unknown>>,
  opened: {
    initial: Readonly<Record<string, unknown>>;
    emptied: (name: string) => boolean;
  },
): Record<string, unknown> {
  const names = new Set(asked.map(({ column }) => column.name));
  const row: Record<string, unknown> = {
    ...Object.fromEntries(
      Object.entries(opened.initial).filter(([name]) => !names.has(name)),
    ),
    ...answered,
  };
  for (const name of names) {
    if (
      opened.emptied(name) ||
      (!Object.hasOwn(answered, name) &&
        ownValue(opened.initial, name) === null)
    ) {
      row[name] = null;
    }
  }
  return row;
}
