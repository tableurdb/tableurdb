/**
 * Tasks that failed for good keep their payload: kept as long as a
 * delivery, and gone at once when they name an account being erased.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eraseAccount } from "../data/erasure.js";
import { applicationPool, createTestDatabase } from "../test-database.js";
import { purgeFailedTasks, TASKS } from "./jobs.js";
import { migrateQueue } from "./worker.js";

const quiet = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
};

describe("tasks that failed for good", () => {
  let db: Database;
  let pool: pg.Pool;
  let close: (() => Promise<void>) | undefined;

  /** A task queued with `payload`, failed for good `ago` or still to run. */
  const task = async (
    payload: object,
    state: { failed: boolean; ago: string },
  ): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      "select id::text as id from graphile_worker.add_job($1, $2::json, max_attempts => 3)",
      [TASKS.operatorMail, JSON.stringify(payload)],
    );
    const id = rows[0]?.id ?? "";
    await pool.query(
      `update graphile_worker._private_jobs
          set attempts = case when $2 then max_attempts else 0 end,
              run_at = now() - $3::interval
        where id = $1`,
      [id, state.failed, state.ago],
    );
    return id;
  };

  const left = async (ids: string[]): Promise<string[]> => {
    const { rows } = await pool.query<{ id: string }>(
      "select id::text as id from graphile_worker._private_jobs where id = any($1::bigint[]) order by id",
      [ids],
    );
    return rows.map((row) => row.id);
  };

  beforeAll(async () => {
    const created = await createTestDatabase("failed_tasks");
    db = created.db;
    close = created.close;
    await migrateQueue(created.url, quiet);
    pool = applicationPool(created.url, 2);
  }, 120_000);

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  it("are kept as long as a delivery, then go", async () => {
    const old = await task({ to: "old" }, { failed: true, ago: "31 days" });
    const recent = await task(
      { to: "recent" },
      { failed: true, ago: "29 days" },
    );
    // Late, not failed: a queue stopped for a month still runs it.
    const waiting = await task(
      { to: "waiting" },
      { failed: false, ago: "40 days" },
    );
    expect(await purgeFailedTasks(db)).toBe(1);
    expect(await left([old, recent, waiting])).toEqual([recent, waiting]);
  });

  it("go at once when they name an account being erased", async () => {
    const suffix = randomBytes(4).toString("hex");
    const email = `leaving-${suffix}@example.org`;
    const person = await db
      .insertInto("users")
      .values({ email, displayName: "Leaving" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const byId = await task(
      { userId: person.id },
      { failed: true, ago: "1 hour" },
    );
    const byAddress = await task(
      { to: email.toUpperCase() },
      { failed: true, ago: "1 hour" },
    );
    const other = await task(
      { to: `staying-${suffix}@example.org` },
      { failed: true, ago: "1 hour" },
    );
    const toRun = await task(
      { userId: person.id },
      { failed: false, ago: "1 minute" },
    );
    await eraseAccount(db, person.id, undefined);
    expect(await left([byId, byAddress, other, toRun])).toEqual([other, toRun]);
  });
});
