import { answeredWithin, type Database } from "@tableurdb/db";
import { sql } from "kysely";
import type { Patience } from "./patience.js";

/** What a rate limit's store answers: the count so far, and when it ends. */
type Count = { current: number; ttl: number };
type Answer = (error: Error | null, count?: Count) => void;

/** How long a window's row is kept after it ends: two of them. */
const KEPT_WINDOWS = 2;

/** How many addresses, each by kind of request, a process counts itself. */
const COUNTED_HERE = 10_000;

/** A failure to count is said at most once a minute: an outage says it once. */
const SAID_EVERY_MS = 60_000;

/**
 * Counts requests in this process alone, a window at a time (ADR 0161).
 * Past `keys` of them the first one counted leaves its place: what is
 * held stays bounded, and no address is refused for the others' sake.
 */
function countsHere(keys: number) {
  let window = 0;
  let hits = new Map<string, number>();
  return (key: string, timeWindow: number, add: boolean): Count => {
    const now = Date.now();
    const start = now - (now % timeWindow);
    if (start !== window) {
      window = start;
      hits = new Map();
    }
    const current = (hits.get(key) ?? 0) + (add ? 1 : 0);
    if (add) {
      const [first] = hits.keys();
      if (first !== undefined && !hits.has(key) && hits.size >= keys) {
        hits.delete(first);
      }
      hits.set(key, current);
    }
    return { current, ttl: start + timeWindow - now };
  };
}

/**
 * Counts requests in PostgreSQL (ADR 0132), one window of `timeWindow` a
 * key, shared by every process of the instance: a limit is the limit,
 * however many processes serve it. The window is the database's, so that
 * processes whose clocks differ count in the same one. A count that fails
 * or does not come in time is taken by this process alone, under the same
 * limits, and is said to `warn` once a minute at most: no request goes
 * uncounted, and none is refused for want of a count (ADR 0161). A pool
 * busy with long reads must not hold every request behind it, the app's
 * own pages included. A count the server has and leaves unanswered that
 * long is given up with its connection: nobody waits for it any more, and
 * it would hold the connection the request itself is about to ask for.
 */
export function rateStoreIn(
  db: Database,
  options: {
    warn: (error: unknown) => void;
    patience: Patience;
    countedHere?: number;
  },
) {
  const said = { at: Number.NEGATIVE_INFINITY };
  const here = countsHere(options.countedHere ?? COUNTED_HERE);
  const count = (key: string, timeWindow: number, add: boolean) => {
    const stride = sql.lit(`${String(timeWindow)} milliseconds`);
    const start = sql`date_bin(${stride}::interval, now(), timestamptz 'epoch')`;
    const ttl = sql`ceil(extract(epoch from w.window_start + ${stride}::interval - now()) * 1000)::int`;
    return add
      ? sql<{ hits: number; ttl: number }>`
          insert into rate_windows as w ("key", window_start, hits)
          values (${key}, ${start}, 1)
          on conflict ("key", window_start) do update set hits = w.hits + 1
          returning w.hits, ${ttl} as ttl
        `.execute(db)
      : sql<{ hits: number; ttl: number }>`
          select w.hits, ${ttl} as ttl
            from rate_windows w
           where w."key" = ${key} and w.window_start = ${start}
        `.execute(db);
  };
  const answer = (
    key: string,
    timeWindow: number,
    add: boolean,
    callback: Answer,
  ): void => {
    const { hear, waitMs } = options.patience;
    hear(() => answeredWithin(waitMs, () => count(key, timeWindow, add))).then(
      ({ rows }) => {
        const [row] = rows;
        callback(null, { current: row?.hits ?? 0, ttl: row?.ttl ?? 0 });
      },
      (error: unknown) => {
        const now = Date.now();
        if (now - said.at >= SAID_EVERY_MS) {
          said.at = now;
          options.warn(error);
        }
        callback(null, here(key, timeWindow, add));
      },
    );
  };
  return class PostgresRateStore {
    incr(key: string, callback: Answer, timeWindow: number): void {
      answer(key, timeWindow, true, callback);
    }

    read(key: string, callback: Answer, timeWindow: number): void {
      answer(key, timeWindow, false, callback);
    }

    child(): this {
      return this;
    }
  };
}

/** Removes the windows that ended, from every key at once. */
export async function pruneRateWindows(
  db: Database,
  timeWindow: number,
): Promise<void> {
  const kept = sql.lit(`${String(timeWindow * KEPT_WINDOWS)} milliseconds`);
  await sql`delete from rate_windows where window_start < now() - ${kept}::interval`.execute(
    db,
  );
}
