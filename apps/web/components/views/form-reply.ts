/**
 * What a form answers with: its message and the address it leads to, with
 * what was just given in them (`{{name}}`). The page fills them from what was
 * answered; the instance gives it the row's identifier and its numbers.
 */
import {
  ANSWER_ID_KEY,
  cellDisplay,
  cellText,
  filledReply,
  type Locale,
  replyKeys,
  type ReplyTexts,
  yesOrNo,
} from "@tableurdb/core";
import { NO_PEOPLE } from "../../lib/people";
import type { CatalogColumn } from "../../lib/types";
import { editingOf, type Editing } from "../fields/field-editing";

/** What an answer says as a text. A row, a file and a person do not. */
const SAID: ReadonlySet<Editing["by"]> = new Set([
  "typing",
  "date",
  "rating",
  "options",
  "checkbox",
]);

const isSaid = (column: CatalogColumn) =>
  !column.relation && SAID.has(editingOf(column.fieldType).by);

const isNumbered = (column: CatalogColumn) => column.fieldType === "autonumber";

/** What a form's texts may put in, by its keys: the row's, then the fields asked. */
export function keysOffered(
  columns: readonly CatalogColumn[],
  asked: readonly CatalogColumn[],
): string[] {
  return [
    ANSWER_ID_KEY,
    ...[...columns.filter(isNumbered), ...asked.filter(isSaid)].map(
      ({ name }) => name,
    ),
  ];
}

/** The table's own numbers that a form's texts put in. */
export function numbersNamed(
  texts: ReplyTexts,
  columns: readonly CatalogColumn[],
): string[] {
  const named = replyKeys(texts);
  return columns.flatMap((column) =>
    isNumbered(column) && named.includes(column.name) ? [column.name] : [],
  );
}

/**
 * The message and address said for one answer, the form's own or an
 * ending's: `values` by field, as they were sent, and `given`, what the
 * instance says of the row it wrote.
 */
export function replyFor(
  texts: ReplyTexts,
  asked: readonly CatalogColumn[],
  values: Readonly<Record<string, unknown>>,
  given: Readonly<Record<string, string>>,
  locale: Locale,
): ReturnType<typeof filledReply> {
  const said = asked.filter(isSaid);
  const written = (
    write: (value: unknown, column: CatalogColumn) => string,
  ) => ({
    ...Object.fromEntries(
      said.map((column) => [column.name, write(values[column.name], column)]),
    ),
    ...given,
  });
  return filledReply(texts, {
    shown: written((value, column) =>
      typeof value === "boolean"
        ? yesOrNo(value, locale)
        : cellDisplay(value, column, locale, NO_PEOPLE),
    ),
    stored: written((value) => cellText(value)),
  });
}
