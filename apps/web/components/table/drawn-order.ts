import { useEffect } from "react";

/** Rows that follow each other in the order read, drawn as one column. */
type Run = {
  /** The place of its first row, and how many it holds. */
  start: number;
  count: number;
  /** Folded to its name: its rows are passed over. */
  folded: boolean;
};

/**
 * The order a view draws its rows in, where it is not the one it reads them
 * in: the runs its columns draw, one after the other, or its rows by id.
 */
export type DrawnOrder = { runs: readonly Run[] } | { rows: readonly string[] };

/**
 * What stands before (`-1`) or after (`1`) a row as its view draws it: a
 * row's id, or a place in the order read. Null past the view's ends, and
 * undefined for a row it does not draw.
 */
export function drawnBeside(
  order: DrawnOrder,
  rowId: string,
  place: number | undefined,
  step: -1 | 1,
): string | number | null | undefined {
  if ("rows" in order) {
    const at = order.rows.indexOf(rowId);
    return at === -1 ? undefined : (order.rows[at + step] ?? null);
  }
  if (place === undefined) return undefined;
  const holds = ({ start, count }: Run, at: number) =>
    at >= start && at < start + count;
  const at = order.runs.findIndex((run) => holds(run, place));
  const own = order.runs[at];
  if (!own) return undefined;
  if (holds(own, place + step)) return place + step;
  for (let index = at + step; ; index += step) {
    const run = order.runs[index];
    if (!run) return null;
    if (run.folded || run.count === 0) continue;
    return step === 1 ? run.start : run.start + run.count - 1;
  }
}

/** Whether two orders say the same, so that a view may tell its own often. */
export function sameOrder(
  left: DrawnOrder | null,
  right: DrawnOrder | null,
): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      JSON.stringify(left) === JSON.stringify(right))
  );
}

/** Tells the table, while a view is drawn, the order it draws its rows in. */
export function useTellOrder(
  tell: ((order: DrawnOrder | null) => void) | undefined,
  order: DrawnOrder | null,
): void {
  useEffect(() => {
    tell?.(order);
  }, [tell, order]);
  useEffect(() => () => tell?.(null), [tell]);
}

/** `useTellOrder`, for a view that knows its order once it may draw it. */
export function TellOrder(props: {
  tell: ((order: DrawnOrder | null) => void) | undefined;
  order: DrawnOrder;
}): null {
  useTellOrder(props.tell, props.order);
  return null;
}
