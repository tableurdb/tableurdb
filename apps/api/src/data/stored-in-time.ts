import { AppError } from "@tableurdb/core";

/** What a store that does not serve is given to come back, try after try, */
const PAUSES_MS = [1_000, 5_000, 15_000, 30_000];
/** and for how long in all: a store that never answers takes a try's time. */
const AWAY_MS = 60_000;

/**
 * Stores a file kept on this machine, again when the store did not serve: in
 * an import of hours, one answer missed would cost the base and every file
 * before it. `pause` waits, and rejects when the import is to stop.
 */
export async function storedInTime<Stored>(
  store: () => Promise<Stored>,
  pause: (ms: number) => Promise<void>,
): Promise<Stored> {
  let since: number | undefined;
  for (const wait of PAUSES_MS) {
    try {
      return await store();
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "storage_unavailable")
        throw error;
      since ??= Date.now();
      if (Date.now() - since >= AWAY_MS) throw error;
      await pause(wait);
    }
  }
  return store();
}
