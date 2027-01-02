/**
 * Imports that find rows by a field, into one table. Each looks for the rows
 * its lines name before it writes them: two at once would both add those that
 * neither had found. They go one after the other, a person's and those of the
 * automations that follow a file; an import that only adds rows waits for
 * none.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { Database } from "@tableurdb/db";
import { whileHeld } from "./held-lock.js";

/** How often one that waits looks whether its turn has come. */
const LOOK_MS = 1_000;

/** The queue a person's imports by key into one table wait in. */
export const keyedImportQueue = (tableId: string) => `import:${tableId}`;

/**
 * Does `work` once no other import by key writes into the table. It keeps no
 * connection between two looks, and calls `waiting`, which throws to give up.
 */
export async function inTurn<Result>(
  db: Database,
  tableId: string,
  work: () => Promise<Result>,
  waiting: () => Promise<void>,
): Promise<Result> {
  for (;;) {
    const done = await whileHeld(db, `tableurdb_import:${tableId}`, work);
    if (done) return done.result;
    await waiting();
    await sleep(LOOK_MS);
  }
}
