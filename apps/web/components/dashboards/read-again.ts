/**
 * When the figures of a page left open are read again. A change made in
 * TableurDB is heard of at once; a client's own database says nothing of
 * its own, nor does midnight of what a filter calls today.
 */
const EVERY_MS = 5 * 60_000;
/** Somebody who comes back to the page reads figures of this minute. */
const FRESH_MS = 60_000;

export const READ_AGAIN = {
  refetchInterval: EVERY_MS,
  refetchOnWindowFocus: (query: { state: { dataUpdatedAt: number } }) =>
    Date.now() - query.state.dataUpdatedAt > FRESH_MS
      ? ("always" as const)
      : false,
};
