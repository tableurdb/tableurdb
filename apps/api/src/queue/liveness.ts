import { connectSession, KEEP_ALIVE, POOL_WAIT_MS } from "@tableurdb/db";
import pg from "pg";
import type { QueueLog } from "./worker.js";

/**
 * Where a worker's lock is named (ADR 0170): this name's hash is the
 * lock's first key, the worker's id's hash its second.
 */
export const LIVENESS_SPACE = "tableurdb.queue_worker";

/** How long a lost connection waits before it is opened again. */
const RECONNECT_MS = 1_000;

export type Liveness = {
  /** A worker of this process started: its lock is taken. */
  hold: (workerId: string) => void;
  /** The workers stopped with their pool: every lock goes. */
  close: () => Promise<void>;
};

/**
 * Holds a lock named after each of this process's workers, on a
 * connection of its own, for as long as the queue runs. A process that
 * stops, however it stops, lets go of all of them with its connection:
 * a worker whose lock nobody holds is gone, and the jobs it had taken
 * are released (`releaseStoppedWorkers`).
 *
 * Every step runs in turn, so that a lock is never taken twice in one
 * session. A lost connection is opened again, and takes every lock
 * again.
 */
export async function holdLiveness(
  connectionString: string,
  log: QueueLog,
): Promise<Liveness> {
  const held = new Set<string>();
  let client: pg.Client | null = null;
  let locked = new Set<string>();
  let closed = false;
  let retry: NodeJS.Timeout | undefined;
  let queue: Promise<void> = Promise.resolve();
  const inTurn = (step: () => Promise<void>): Promise<void> => {
    const next = queue.then(step);
    queue = next.catch((error: unknown) => {
      log.error({ err: error }, "queue liveness lock failed");
    });
    return next;
  };
  // Never waits: a lock another session holds (two ids of one hash) is
  // left to it.
  const take = (on: pg.Client, id: string) =>
    on.query("select pg_try_advisory_lock(hashtext($1), hashtext($2))", [
      LIVENESS_SPACE,
      id,
    ]);

  const reconnectSoon = () => {
    if (closed || retry) return;
    retry = setTimeout(() => {
      retry = undefined;
      inTurn(connect).catch(reconnectSoon);
    }, RECONNECT_MS);
    retry.unref();
  };
  async function connect(): Promise<void> {
    if (closed) return;
    const opened = new pg.Client({
      connectionString,
      application_name: "tableurdb-worker-liveness",
      connectionTimeoutMillis: POOL_WAIT_MS,
      // It only holds its locks: the system checks that the server still
      // holds them too. One gone without a word has let them go, and the
      // jobs of this process with them.
      ...KEEP_ALIVE,
    });
    opened.on("error", (error) => {
      log.error({ err: error }, "queue liveness connection failed");
      if (client === opened) {
        client = null;
        locked = new Set();
      }
      opened.end().catch(() => undefined);
      reconnectSoon();
    });
    await connectSession(opened);
    const taken = new Set<string>();
    for (const id of held) {
      await take(opened, id);
      taken.add(id);
    }
    client = opened;
    locked = taken;
  }

  await inTurn(connect);
  return {
    hold(id) {
      held.add(id);
      // A failure is logged in turn; the next connection takes it again.
      inTurn(async () => {
        if (!client || locked.has(id)) return;
        await take(client, id);
        locked.add(id);
      }).catch(() => undefined);
    },
    async close() {
      closed = true;
      clearTimeout(retry);
      await inTurn(async () => {
        const open = client;
        client = null;
        locked = new Set();
        await open?.end();
      });
    },
  };
}
