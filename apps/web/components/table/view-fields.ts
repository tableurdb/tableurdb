import { holdsWords } from "../../lib/words-typed";

/** A list of more fields than this is searched rather than read. */
export const FIELDS_READ_AT_ONCE = 10;

type Listed = { name: string; label: string; isPrimary: boolean };

/** The fields whose name holds every word typed. */
export function fieldsFound<Field extends Listed>(
  fields: readonly Field[],
  typed: string,
): Field[] {
  const holds = holdsWords(typed);
  return fields.filter((field) => holds(field.label));
}

/**
 * What a view hides once these fields are hidden, or shown: the others stay as
 * they are, and the primary field, which names the row, always shows.
 */
export function hiddenAfter(
  hidden: ReadonlySet<string>,
  fields: readonly Listed[],
  shown: boolean,
): string[] {
  const next = new Set(hidden);
  for (const { name, isPrimary } of fields) {
    if (shown || isPrimary) next.delete(name);
    else next.add(name);
  }
  return [...next];
}
