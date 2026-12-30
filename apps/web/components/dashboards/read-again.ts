import { answersLater, serverAway } from "../../lib/failed-reads";

/**
 * When the figures of a page left open are read again. A change made in
 * TableurDB is heard of at once; a client's own database says nothing of
 * its own, nor does midnight of what a filter calls today.
 */
const EVERY_MS = 5 * 60_000;
/** Somebody who comes back to the page reads figures of this minute. */
const FRESH_MS = 60_000;

/** Marks a query as the read of a figure, whose time its page tells. */
const FIGURE = { figure: true };

export const READ_AGAIN = {
  refetchInterval: EVERY_MS,
  refetchOnWindowFocus: (query: { state: { dataUpdatedAt: number } }) =>
    Date.now() - query.state.dataUpdatedAt > FRESH_MS
      ? ("always" as const)
      : false,
};

/** The same, for what a widget draws: its dashboard says when it was read. */
export const READ_FIGURE = { ...READ_AGAIN, meta: FIGURE };

/** What is kept of a query, as far as the time of a page's figures asks. */
type FigureRead = {
  meta: Record<string, unknown> | undefined;
  state: {
    data: unknown;
    dataUpdatedAt: number;
    error: unknown;
    fetchStatus: "fetching" | "paused" | "idle";
  };
};

export const isFigure = (query: Pick<FigureRead, "meta">): boolean =>
  query.meta?.figure === true;

/** Whether what is kept of a figure could not be read again since. */
const isLate = ({ error, fetchStatus }: FigureRead["state"]): boolean =>
  error !== null || fetchStatus === "paused";

export type FiguresStand = {
  /** The oldest of those it tells of; null when none has been read yet. */
  at: number | null;
  /**
   * Which could not be read again since: none, some of them, all, or all for
   * want of a server.
   */
  late: "none" | "some" | "all" | "away";
};

/**
 * Since when the figures of a page stand: the moment the oldest was read, or
 * the oldest of those that could not be read again. One refused for a reason
 * of its own is not on the page, which says why in its place (`unreadable`).
 * Null while none is there, nor awaited for want of a network.
 */
export function figuresRead(
  queries: readonly FigureRead[],
): FiguresStand | null {
  const shown = queries.flatMap(({ meta, state }) => {
    const refused = state.error !== null && !answersLater(state.error);
    // Another choice, made out of reach: what it asks was never read.
    const awaited = state.data === undefined && state.fetchStatus === "paused";
    return isFigure({ meta }) &&
      !refused &&
      (state.data !== undefined || awaited)
      ? [state]
      : [];
  });
  const late = shown.filter(isLate);
  const oldest = (of: typeof shown) => {
    const read = of.filter((state) => state.data !== undefined);
    return read.length === 0
      ? null
      : Math.min(...read.map((state) => state.dataUpdatedAt));
  };
  if (shown.length === 0) return null;
  if (late.length === 0) return { at: oldest(shown), late: "none" };
  const away = late.every(({ error }) => error === null || serverAway(error));
  return {
    at: oldest(late),
    late: late.length < shown.length ? "some" : away ? "away" : "all",
  };
}
