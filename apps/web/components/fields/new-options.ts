import {
  holdsUnwritableText,
  isListType,
  listItems,
  MAX_FIELD_OPTIONS,
  OPTION_NAME_CHARS,
} from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";

/** Options a list does not have, to be made by their names. */
export type NewOptions = { column: CatalogColumn; names: string[] };

/**
 * The names a list lacks, each once whatever its case. None when the field
 * takes no new option, when one of the names cannot be an option, or when
 * the list has no room for them all.
 */
export function lackingOptions(
  column: CatalogColumn,
  names: readonly string[],
): string[] {
  if (!isListType(column.fieldType) || column.config.preventNewOptions) {
    return [];
  }
  const options = column.config.options ?? [];
  const known = new Set(options.map(({ name }) => name.toLowerCase()));
  const lacking: string[] = [];
  for (const given of names) {
    const name = given.trim();
    if (name === "" || known.has(name.toLowerCase())) continue;
    if (name.length > OPTION_NAME_CHARS || holdsUnwritableText(name)) return [];
    known.add(name.toLowerCase());
    lacking.push(name);
  }
  return options.length + lacking.length > MAX_FIELD_OPTIONS ? [] : lacking;
}

/** The names a text gives a list, as its cell reads them. */
export function optionsTyped(column: CatalogColumn, text: string): string[] {
  return column.fieldType === "multi_select" ? listItems(text) : [text];
}
