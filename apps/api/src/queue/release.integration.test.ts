/**
 * The jobs a stopped process held: released within a minute or two of
 * its stop, rather than four hours later (ADR 0170).
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import { revokeMember, setMemberRole } from "../data/members.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { fakeSmtp } from "../mail.test-helpers.js";
import { savePreference } from "../notify/person-preferences.js";
import { applicationPool, createTestDatabase } from "../test-database.js";
import { TASKS } from "./jobs.js";
import { holdLiveness, LIVENESS_SPACE, type Liveness } from "./liveness.js";
import { queueBench } from "./queue-bench.test-helpers.js";
import { PROCESS_STOPPED, releaseStoppedWorkers } from "./release.js";
import { migrateQueue, startQueue } from "./worker.js";

/** Has every notice fail, as when the database refuses it. */
const telling = vi.hoisted(() => ({ fails: false }));
vi.mock("../notifications.js", async (original) => {
  const actual = await original<typeof import("../notifications.js")>();
  return {
    ...actual,
    notify: (...asked: Parameters<typeof actual.notify>) =>
      telling.fails
        ? Promise.reject(new Error("nobody can be told"))
        : actual.notify(...asked),
  };
});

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
  let baseId = "";
  let tableId = "";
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

  const automation = (name: string, createdBy = owner): Promise<string> =>
    withAudit(
      db,
      { userId: owner, tableId, source: "web" },
      async (tx) =>
        (
          await tx
            .insertInto("automations")
            .values({
              tableId,
              createdBy,
              name,
              trigger: { type: "row_created" },
              actions: [],
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id,
    );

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
    baseId = (await insertBase(db, owner, { name: "Runs" })).id;
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Tasks",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    automationId = await automation("Mail");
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
    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 0,
      failed: 0,
    });
    await stopped.close();

    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 1,
      failed: 1,
    });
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
    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 1,
      failed: 0,
    });
    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 0,
      failed: 0,
    });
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
    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 0,
      failed: 1,
    });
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
    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 0,
      failed: 1,
    });
    expect(await stopped()).toHaveLength(before + 1);
  });

  it("says a stopped run on a client table's row, named by its key", async () => {
    // No session holds this worker: its process is gone.
    await taken("worker-gone", {
      task: TASKS.automationRun,
      payload: { automationId, event: { rowId: "42", actorId: owner } },
      once: true,
    });
    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 0,
      failed: 1,
    });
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
    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 0,
      failed: 1,
    });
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
    expect(await releaseStoppedWorkers(db)).toMatchObject({
      retried: 0,
      failed: 0,
    });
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

  describe("whose automation's run failed with it", () => {
    let relay: Awaited<ReturnType<typeof fakeSmtp>>;
    let bench: Awaited<ReturnType<typeof queueBench>>;
    const logged: string[] = [];

    beforeAll(async () => {
      // Those that the workers of the tests before hold still.
      await pool.query("delete from graphile_worker._private_jobs");
      relay = await fakeSmtp();
      bench = await queueBench({
        db,
        url,
        key: keyRing(randomBytes(32)),
        mail: {
          SMTP_HOST: "127.0.0.1",
          SMTP_PORT: relay.port,
          SMTP_FROM: "no-reply@example.org",
        },
        log: (_error, message) => logged.push(message),
      });
    });

    afterAll(async () => {
      await bench.pool.end();
      await relay.close();
    });

    beforeEach(async () => {
      // The mails of the test before.
      await bench.work();
      logged.length = 0;
      relay.received.length = 0;
    });

    /** What the scheduler has the queue do each minute. */
    const release = async () => {
      await bench.tasks[TASKS.queueRelease]?.({}, {} as never);
    };
    /** Someone who reads the table, with an account of their own. */
    const person = async (name: string) => {
      const address = `${name}-${randomBytes(6).toString("hex")}@example.com`;
      const { id } = await db
        .insertInto("users")
        .values({ email: address, displayName: name })
        .returning("id")
        .executeTakeFirstOrThrow();
      await setMemberRole(db, owner, { baseId, userId: id, role: "editor" });
      return { id, address };
    };
    /** A run of an automation, whose process is gone. */
    const cut = (automationId: string, more: object = {}) =>
      taken(`worker-${randomUUID()}`, {
        task: TASKS.automationRun,
        payload: { automationId, ...more },
        once: true,
      });
    /** A run that had waited and gone on: its line of the history. */
    const wentOn = async (
      automationId: string,
      trigger: string,
      triggeredBy: string | null,
      takenAt: string | null = "2026-01-02",
    ) => {
      const { rows } = await pool.query<{ id: string }>(
        `insert into automation_runs (automation_id, trigger, triggered_by, status, steps)
         values ($1, $2, $3, 'waiting', '[]') returning id`,
        [automationId, trigger, triggeredBy],
      );
      const resumed = rows[0]?.id ?? "";
      await pool.query(
        `insert into automation_waits
           (run_id, automation_id, step_id, resume_at, context_ciphertext, context_nonce, queued_at, taken_at)
         values ($1, $2, gen_random_uuid(), now(), '\\x00', '\\x00', now(), $3)`,
        [resumed, automationId, takenAt],
      );
      return resumed;
    };
    const told = (automationId: string) =>
      db
        .selectFrom("notifications")
        .select(["userId", "tableId", "data"])
        .where("kind", "=", "automation_failed")
        .where(sql<boolean>`data ->> 'automationId' = ${automationId}`)
        .execute();
    const failedRuns = async (automationId: string) =>
      (
        await db
          .selectFrom("automationRuns")
          .select("status")
          .where("automationId", "=", automationId)
          .where("status", "=", "failed")
          .execute()
      ).length;

    it("tells its author, in the application and by mail, once a day", async () => {
      const author = await person("Ada");
      const id = await automation("Orders", author.id);
      // Two cut by one stop, which two instances look at together.
      await cut(id, { event: { rowId: "1", actorId: owner } });
      await cut(id, { called: { rowId: "2", depth: 1 } });
      await Promise.all([release(), release()]);
      await cut(id);
      await release();
      expect(await failedRuns(id)).toBe(3);
      expect(await told(id)).toEqual([
        {
          userId: author.id,
          tableId,
          data: {
            automationId: id,
            name: "Orders",
            table: "Tasks",
            code: "failed",
            error: PROCESS_STOPPED,
          },
        },
      ]);
      await bench.work();
      expect(relay.received.map(({ to }) => to)).toEqual([[author.address]]);
      expect(relay.received[0]?.data).toContain("Orders");

      // A day later, it says so again.
      await db
        .updateTable("automations")
        .set({ failureToldAt: new Date(Date.now() - 25 * 3_600_000) })
        .where("id", "=", id)
        .execute();
      await cut(id);
      await release();
      expect(await told(id)).toHaveLength(2);
      expect(logged).toEqual([]);
    });

    it("tells whoever started by hand one that had gone on, each time", async () => {
      const author = await person("Ada");
      const starter = await person("Sol");
      const id = await automation("By hand", author.id);
      for (let run = 0; run < 2; run += 1) {
        const resumed = await wentOn(id, "manual", starter.id);
        await cut(id, { resumed });
        await release();
      }
      expect((await told(id)).map(({ userId }) => userId)).toEqual([
        starter.id,
        starter.id,
      ]);
      // And its author, of one that a row had started.
      await cut(id, { resumed: await wentOn(id, "row_created", starter.id) });
      await release();
      expect((await told(id)).map(({ userId }) => userId).slice(2)).toEqual([
        author.id,
      ]);
      expect(await failedRuns(id)).toBe(3);
    });

    it("tells nobody of one that goes on later, or has no history left", async () => {
      const author = await person("Ada");
      const id = await automation("Later", author.id);
      const resumed = await wentOn(id, "row_created", null, null);
      await cut(id, { resumed });
      await release();
      expect(await told(id)).toEqual([]);
      const gone = randomUUID();
      await cut(gone);
      await release();
      expect(await told(gone)).toEqual([]);
      expect(logged).toEqual([]);
    });

    it("leaves in peace whom another failure would", async () => {
      const muted = await person("Mute");
      await savePreference(db, muted.id, "automation_failed", []);
      const off = await person("Off");
      await db
        .updateTable("users")
        .set({ disabledAt: new Date(), disabledReason: "admin" })
        .where("id", "=", off.id)
        .execute();
      const left = await person("Left");
      const ids = await Promise.all(
        [muted, off, left].map(({ id }, place) =>
          automation(`Quiet ${String(place)}`, id),
        ),
      );
      await revokeMember(db, owner, { baseId, userId: left.id });
      for (const id of ids) await cut(id);
      await release();
      for (const id of ids) {
        expect(await failedRuns(id)).toBe(1);
        expect(await told(id)).toEqual([]);
      }
      await bench.work();
      expect(relay.received).toEqual([]);
    });

    it("releases its jobs though nobody can be told", async () => {
      const author = await person("Ada");
      const id = await automation("Untold", author.id);
      const run = await cut(id);
      telling.fails = true;
      try {
        await release();
      } finally {
        telling.fails = false;
      }
      expect(await failedRuns(id)).toBe(1);
      expect(await job(run)).toMatchObject({
        locked_by: null,
        last_error: PROCESS_STOPPED,
      });
      expect(logged).toEqual(["failed automation notice failed"]);
    });
  });
});
