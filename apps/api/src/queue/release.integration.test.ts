/**
 * The jobs a stopped process held: released within a minute or two of
 * its stop, rather than four hours later (ADR 0170).
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { applicationPool, createTestDatabase } from "../test-database.js";
import { TASKS } from "./jobs.js";
import { holdLiveness, LIVENESS_SPACE, type Liveness } from "./liveness.js";
import { PROCESS_STOPPED, releaseStoppedWorkers } from "./release.js";
import { migrateQueue, startQueue } from "./worker.js";

const quiet = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
};

describe("the jobs of a stopped process", () => {
  let db: Database;
  let url = "";
  let pool: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let automationId = "";
  const open: Liveness[] = [];

  /** A job taken by `worker` `ago` before now, as the library takes one. */
  const taken = async (
    worker: string,
    options: { task?: string; payload?: object; once?: boolean; ago?: string },
  ): Promise<string> => {
    const { rows } = await pool.query<{ id: string }>(
      "select id::text as id from graphile_worker.add_job($1, $2::json, max_attempts => $3)",
      [
        options.task ?? TASKS.rowEvents,
        JSON.stringify(options.payload ?? {}),
        options.once ? 1 : 25,
      ],
    );
    const id = rows[0]?.id ?? "";
    await pool.query(
      `update graphile_worker._private_jobs
          set locked_by = $2, locked_at = now() - $3::interval,
              attempts = attempts + 1
        where id = $1`,
      [id, worker, options.ago ?? "2 minutes"],
    );
    return id;
  };

  const job = async (id: string) => {
    const { rows } = await pool.query<{
      locked_by: string | null;
      attempts: number;
      max_attempts: number;
      last_error: string | null;
    }>(
      "select locked_by, attempts, max_attempts, last_error from graphile_worker.jobs where id = $1",
      [id],
    );
    return rows[0];
  };

  /** The locks this database's sessions hold in the workers' space. */
  const heldLocks = async (): Promise<number> => {
    const { rows } = await pool.query<{ held: string }>(
      `select count(*)::text as held from pg_locks
        where locktype = 'advisory' and objsubid = 2 and granted
          and classid = hashtext($1)::oid
          and database = (select oid from pg_database where datname = current_database())`,
      [LIVENESS_SPACE],
    );
    return Number(rows[0]?.held ?? 0);
  };

  const living = async (...workers: string[]): Promise<Liveness> => {
    const liveness = await holdLiveness(url, quiet);
    open.push(liveness);
    for (const worker of workers) liveness.hold(worker);
    return liveness;
  };

  beforeAll(async () => {
    const created = await createTestDatabase("release");
    db = created.db;
    url = created.url;
    close = created.close;
    await migrateQueue(url, quiet);
    pool = applicationPool(url, 4);
    const suffix = randomBytes(6).toString("hex");
    const person = await db
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.com`, displayName: "Owner" })
      .returning("id")
      .executeTakeFirstOrThrow();
    owner = person.id;
    const baseId = (await insertBase(db, owner, { name: "Runs" })).id;
    const tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Tasks",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    automationId = await withAudit(
      db,
      { userId: owner, tableId, source: "web" },
      async (tx) =>
        (
          await tx
            .insertInto("automations")
            .values({
              tableId,
              createdBy: owner,
              name: "Mail",
              trigger: { type: "row_created" },
              actions: [],
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id,
    );
  }, 60_000);

  afterAll(async () => {
    for (const liveness of open) await liveness.close();
    await pool.end();
    await close?.();
  });

  it("runs again what a stopped worker held, and says a run it cannot repeat stopped", async () => {
    const stopped = await living("worker-stopped");
    await living("worker-alive");
    const event = await taken("worker-stopped", {});
    const run = await taken("worker-stopped", {
      task: TASKS.automationRun,
      payload: {
        automationId,
        event: {
          rowId: "aaaaaaaa-0000-4000-8000-000000000001",
          actorId: owner,
        },
      },
      once: true,
    });
    const alive = await taken("worker-alive", { once: true });
    // A worker that has just taken a job may not have taken its lock yet.
    const justTaken = await taken("worker-starting", { ago: "1 second" });
    await expect.poll(heldLocks).toBe(2);
    // Before its process stops, nothing of its is touched.
    expect(await releaseStoppedWorkers(db)).toEqual({ retried: 0, failed: 0 });
    await stopped.close();

    expect(await releaseStoppedWorkers(db)).toEqual({ retried: 1, failed: 1 });
    expect(await job(event)).toMatchObject({ locked_by: null, attempts: 1 });
    expect(await job(run)).toMatchObject({
      locked_by: null,
      attempts: 1,
      max_attempts: 1,
      last_error: PROCESS_STOPPED,
    });
    expect(await job(alive)).toMatchObject({ locked_by: "worker-alive" });
    expect(await job(justTaken)).toMatchObject({
      locked_by: "worker-starting",
    });
    const runs = await db
      .selectFrom("automationRuns")
      .select(["status", "error", "trigger", "triggeredBy", "rowId"])
      .select("notedAt")
      .where("automationId", "=", automationId)
      .execute();
    expect(runs).toEqual([
      {
        // When it was said, which a run taken up on the same row looks for.
        notedAt: expect.any(Date) as Date,
        status: "failed",
        error: PROCESS_STOPPED,
        trigger: "row_created",
        triggeredBy: owner,
        rowId: "aaaaaaaa-0000-4000-8000-000000000001",
      },
    ]);
    // Told once; and a worker that never took its lock is gone too, once
    // its job is a minute old.
    await pool.query(
      "update graphile_worker._private_jobs set locked_at = now() - interval '2 minutes' where id = $1",
      [justTaken],
    );
    expect(await releaseStoppedWorkers(db)).toEqual({ retried: 1, failed: 0 });
    expect(await releaseStoppedWorkers(db)).toEqual({ retried: 0, failed: 0 });
  });

  it("says on its own line of the history that the rest of a run that waited stopped", async () => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into automation_runs (automation_id, trigger, status, steps)
       values ($1, 'row_created', 'waiting', '[{"type":"1.wait","ok":true}]')
       returning id`,
      [automationId],
    );
    const resumed = rows[0]?.id ?? "";
    // Its process stopped before it had taken its wait, or after.
    await pool.query(
      `insert into automation_waits
         (run_id, automation_id, step_id, resume_at, context_ciphertext, context_nonce, queued_at, taken_at)
       values ($1, $2, gen_random_uuid(), now(), '\\x00', '\\x00', now(), '2026-01-02')`,
      [resumed, automationId],
    );
    const count = async () =>
      (
        await pool.query(
          "select 1 from automation_runs where automation_id = $1",
          [automationId],
        )
      ).rowCount;
    const before = await count();
    await pool.query(
      "update automations set last_run_status = 'waiting', last_run_at = '2026-01-01' where id = $1",
      [automationId],
    );
    await taken("worker-resuming", {
      task: TASKS.automationRun,
      payload: { automationId, resumed },
      once: true,
    });
    expect(await releaseStoppedWorkers(db)).toEqual({ retried: 0, failed: 1 });
    expect(await count()).toBe(before);
    const line = await db
      .selectFrom("automationRuns as r")
      .leftJoin("automationWaits as w", "w.runId", "r.id")
      .select(["r.status", "r.error", "r.steps", "w.runId as left"])
      .select(["r.wentOnAt", "r.notedAt"])
      .where("r.id", "=", resumed)
      .executeTakeFirst();
    expect(line).toEqual({
      wentOnAt: new Date("2026-01-02"),
      notedAt: expect.any(Date) as Date,
      status: "failed",
      error: PROCESS_STOPPED,
      steps: [{ type: "1.wait", ok: true }],
      left: null,
    });
    // And the list of automations says so.
    const { rows: listed } = await pool.query(
      "select last_run_status as status, last_run_at > now() - interval '1 minute' as fresh from automations where id = $1",
      [automationId],
    );
    expect(listed).toEqual([{ status: "failed", fresh: true }]);
  });

  it("says a stopped import stopped, as any run", async () => {
    await taken("worker-left", {
      task: TASKS.automationImport,
      payload: { automationId },
      once: true,
    });
    const stopped = () =>
      db
        .selectFrom("automationRuns")
        .select("error")
        .where("automationId", "=", automationId)
        .execute();
    const before = (await stopped()).length;
    expect(await releaseStoppedWorkers(db)).toEqual({ retried: 0, failed: 1 });
    expect(await stopped()).toHaveLength(before + 1);
  });

  it("says a stopped run on a client table's row, named by its key", async () => {
    // No session holds this worker: its process is gone.
    await taken("worker-gone", {
      task: TASKS.automationRun,
      payload: { automationId, event: { rowId: "42", actorId: owner } },
      once: true,
    });
    expect(await releaseStoppedWorkers(db)).toEqual({ retried: 0, failed: 1 });
    expect(
      await db
        .selectFrom("automationRuns")
        .select(["status", "error", "triggeredBy", "rowId"])
        .where("automationId", "=", automationId)
        .where("rowId", "=", "42")
        .execute(),
    ).toEqual([
      {
        status: "failed",
        error: PROCESS_STOPPED,
        triggeredBy: owner,
        rowId: "42",
      },
    ]);
  });

  it("says a stopped run another automation asked for, about its row and as deep", async () => {
    await taken("worker-called", {
      task: TASKS.automationRun,
      payload: {
        automationId,
        called: { rowId: "43", depth: 2, triggeredBy: owner },
      },
      once: true,
    });
    expect(await releaseStoppedWorkers(db)).toEqual({ retried: 0, failed: 1 });
    expect(
      await db
        .selectFrom("automationRuns")
        .select(["status", "error", "triggeredBy", "depth"])
        .where("automationId", "=", automationId)
        .where("rowId", "=", "43")
        .execute(),
    ).toEqual([
      {
        status: "failed",
        error: PROCESS_STOPPED,
        triggeredBy: owner,
        depth: 2,
      },
    ]);
  });

  it("takes its locks again when its connection is lost", async () => {
    await living("worker-cut");
    const cut = await taken("worker-cut", {});
    await expect.poll(heldLocks).toBeGreaterThanOrEqual(1);
    const before = await heldLocks();
    await pool.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'tableurdb-worker-liveness' and datname = current_database()",
    );
    await expect.poll(heldLocks, { timeout: 10_000 }).toBe(before);
    expect(await releaseStoppedWorkers(db)).toEqual({ retried: 0, failed: 0 });
    expect(await job(cut)).toMatchObject({ locked_by: "worker-cut" });
  });

  it("holds a lock for each worker of the queue while it runs", async () => {
    const before = await heldLocks();
    const queue = await startQueue({
      connectionString: url,
      groups: [{ tasks: { nothing: async () => undefined }, concurrency: 3 }],
      log: quiet,
    });
    try {
      await expect.poll(heldLocks).toBe(before + 3);
    } finally {
      await queue.stop();
    }
    await expect.poll(heldLocks).toBe(before);
  });
});
