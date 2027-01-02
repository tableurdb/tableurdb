/** Two changes at once: what a test of a lock holds open, and waits for. */
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { expect, vi } from "vitest";
import { type AuditTx, withAudit } from "./audit-context.js";

/**
 * A write kept under way: its work done, its transaction open until
 * `release` is called; `done` ends with it.
 */
export async function openStep(
  db: Database,
  context: Parameters<typeof withAudit>[1],
  work: (tx: AuditTx) => Promise<unknown>,
) {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let begun: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    begun = resolve;
  });
  const done = withAudit(db, context, async (tx) => {
    await work(tx);
    begun();
    await held;
  });
  await Promise.race([started, done]);
  return { release, done };
}

/**
 * Waits until `answer` has come, or until a statement of this database
 * waits on a lock (`waits` of them): a change that waits for the one under
 * way, or one that answered without waiting.
 */
export async function settledOrWaiting(
  db: Database,
  answer: Promise<unknown>,
  waits = 1,
): Promise<void> {
  let settled = false;
  const ended = () => {
    settled = true;
  };
  void answer.then(ended, ended);
  await vi.waitFor(
    async () => {
      if (settled) return;
      const { rows } = await sql<{ n: number }>`
        select count(*)::int as n from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock'
      `.execute(db);
      expect(rows[0]?.n).toBeGreaterThanOrEqual(waits);
    },
    { timeout: 10_000, interval: 50 },
  );
}
