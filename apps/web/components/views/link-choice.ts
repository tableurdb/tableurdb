import { holdsSearch } from "../../lib/found-parts";
import type { LinkValue } from "../../lib/format";

/** A row a form's link may take, as its list shows it. */
export type LinkOption = LinkValue & {
  /** What tells it from its namesakes, to who may read it. */
  description?: string;
};

/** The rows chosen, in their order; one that nothing names has no label. */
export function chosenRows(
  ids: readonly string[],
  known: readonly LinkValue[],
): LinkValue[] {
  const names = new Map(known.map((row) => [row.id, row.label]));
  return ids.map((id) => ({ id, label: names.get(id) ?? "" }));
}

/**
 * What the list shows for what is typed: the rows chosen whose name holds
 * it, to be taken back, then the others found. Until the search answers for
 * what is typed, `found` is what it gave for the words before: only its rows
 * that hold these are listed, so that Enter never takes another.
 */
export function rowsListed(input: {
  chosen: readonly LinkValue[];
  found: readonly LinkOption[];
  typed: string;
  answered: boolean;
}): LinkOption[] {
  const typed = input.typed.trim();
  const matches = ({ label }: LinkValue) => holdsSearch(label, typed);
  const chosen = new Set(input.chosen.map(({ id }) => id));
  const known = new Map(input.found.map((row) => [row.id, row]));
  return [
    ...input.chosen.filter(matches).map((row) => known.get(row.id) ?? row),
    ...input.found.filter(
      (row) => !chosen.has(row.id) && (input.answered || matches(row)),
    ),
  ];
}
