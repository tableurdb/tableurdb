import { useEffect } from "react";

/**
 * The places of the rows a view draws, in order, as runs of rows that follow
 * each other. A group folded between two others leaves its own out.
 */
export function rowRuns(
  places: readonly number[],
): Array<{ first: number; last: number }> {
  const runs: Array<{ first: number; last: number }> = [];
  for (const place of places) {
    const run = runs.at(-1);
    if (run && place === run.last + 1) run.last = place;
    else runs.push({ first: place, last: place });
  }
  return runs;
}

/**
 * Reads the rows a view draws as they come into view. `next` is the row to
 * read on from, where a view lays its groups out as their rows are read.
 */
export function useRowsInView(
  ensure: (first: number, last: number) => void,
  places: readonly number[],
  next: number | undefined,
): void {
  const runs = rowRuns(places);
  useEffect(() => {
    for (const { first, last } of runs) ensure(first, last);
    if (next !== undefined) ensure(next, next);
  }, [ensure, runs, next]);
}
