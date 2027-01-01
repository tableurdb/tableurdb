/** The key of a row read twice, at the place it is not told by. */
const again = (place: number) => `again-${String(place)}`;

/** Whether the line at this place is the other one of a row read twice. */
export const isAgain = (key: string, place: number) => key === again(place);

/**
 * What tells the rows a view draws apart, for React and for the heights kept
 * of them: each by itself, so that what is open on one goes with it. Two pages
 * read one after the other may both hold a row, until they are read again: it
 * is told by one of its places, `placeOf`, and the other by its number. Of two
 * lines of one key React loses one, and leaves it on the page.
 */
export function rowKeys(
  rows: Iterable<{ id: string }>,
  placeOf: ((rowId: string) => number | undefined) | undefined,
): (row: { id: string }, place: number) => string {
  const held = new Set<string>();
  const twice = new Set<string>();
  for (const { id } of rows) (held.has(id) ? twice : held).add(id);
  return ({ id }, place) =>
    twice.has(id) && placeOf?.(id) !== place ? again(place) : `row-${id}`;
}
