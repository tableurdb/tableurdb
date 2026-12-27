/**
 * What a request waits of PostgreSQL before its own work: its count, the
 * limits it is held to, what a page's policy names. A database that says
 * nothing is waited for once, not by each of these reads nor by each
 * request: the app's own pages, which need it to say that something is
 * wrong, come at once meanwhile.
 */

/** How long such a read is waited for. */
const WAIT_MS = 2_000;

/** How long none is sent, once one was waited for in vain. */
const REST_MS = 5_000;

/** The database said nothing in time, or was not asked because of it. */
export class Unheard extends Error {
  constructor() {
    super("the database did not answer in time");
    this.name = "Unheard";
  }
}

export type Patience = {
  waitMs: number;
  /** What `read` gives, or `Unheard` once waited for, or while resting. */
  hear: <T>(read: () => Promise<T>) => Promise<T>;
};

export function patience(waitMs = WAIT_MS, restMs = REST_MS): Patience {
  let restingUntil = 0;
  return {
    waitMs,
    async hear(read) {
      if (performance.now() < restingUntil) throw new Unheard();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          restingUntil = performance.now() + restMs;
          reject(new Unheard());
        }, waitMs);
      });
      return Promise.race([read(), late]).finally(() => clearTimeout(timer));
    },
  };
}
