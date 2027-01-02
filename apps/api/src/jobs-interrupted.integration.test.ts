/**
 * A job whose process died (ADR 0168), against a real database: what it
 * was making goes away, whichever kind it is, and is made once when the
 * job goes on by itself (ADR 0242). A process thought dead that wakes up has
 * lost its job: it ends nothing, renews nothing, and adds no row.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOB_RUNS } from "@tableurdb/core";
import type { Database, JobRow } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { stageImport } from "./data/import-staging.js";
import { loadEngine } from "./data/engine.js";
import { makeRestorePoint } from "./data/restore-points.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import { DiskStore } from "./files/index.js";
import { jobRunners } from "./job-runners.js";
import {
  claimJob,
  enqueueJob,
  recoverJobs,
  retryJob,
  runJob,
  type JobRunner,
} from "./jobs.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { insertNativeBatch } from "./services/rows.js";
import { createTestDatabase } from "./test-database.js";

const suffix = randomBytes(6).toString("hex");
const ROWS = 1_200;

describe("a job whose process died", () => {
  let db: Database;
  /** The database's owner, for what the application may not do. */
  let ownerDb: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let runners: ReturnType<typeof jobRunners>;
  let owner = "";
  let baseId = "";
  let tableId = "";
  const { bus } = recordingBus();
  const log = vi.fn();
  const deps = () => ({ db, bus, log, files });
  const signal = new AbortController().signal;

  const physicalOf = async (id: string) =>
    (
      await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).physicalName;
  const countIn = async (physical: string) =>
    Number(
      (
        await sql<{
          n: string;
        }>`select count(*) as n from ${sql.table(physical)}`.execute(db)
      ).rows[0]?.n,
    );
  const jobOf = (id: string): Promise<JobRow> =>
    db
      .selectFrom("jobs")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  /** Every table of TableurDB's own rows, made or left. */
  const stores = async () =>
    (
      await sql<{ name: string }>`
        select relname as name from pg_class
         where relnamespace = 'public'::regnamespace and relkind = 'r'
           and relname in (select physical_name from data_tables)`.execute(db)
    ).rows.length;
  const called = async (name: string) => ({
    bases: (
      await db
        .selectFrom("bases")
        .select("id")
        .where("name", "=", name)
        .execute()
    ).length,
    tables: (
      await db
        .selectFrom("dataTables")
        .select("id")
        .where("name", "=", name)
        .execute()
    ).length,
  });

  async function claim(id: string): Promise<JobRow> {
    const claimed = await claimJob(db, id);
    if (!claimed) throw new Error("not claimed");
    return claimed;
  }

  /** The next run is the last one the job has by itself. */
  async function onItsLastRun(id: string): Promise<void> {
    await db
      .updateTable("jobs")
      .set({ attempts: JOB_RUNS - 1 })
      .where("id", "=", id)
      .execute();
  }

  /** The instance thinks the process that held the job is gone. */
  async function lapse(id: string): Promise<void> {
    await db
      .updateTable("jobs")
      .set({ leaseUntil: new Date(Date.now() - 1_000) })
      .where("id", "=", id)
      .execute();
  }

  /**
   * The runner, stopped without a word once `at` says so, as a process
   * that dies there; `wake` is that process come back.
   */
  function frozen(runner: JobRunner, at: () => Promise<boolean>) {
    let reached: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let wake: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const stopping: JobRunner = (run) =>
      runner({
        ...run,
        progress: async (done, total) => {
          await run.progress(done, total);
          if (await at()) {
            reached();
            await gate;
          }
        },
      });
    return { runner: stopping, stopped, wake: () => wake() };
  }

  beforeAll(async () => {
    const created = await createTestDatabase("jobs_interrupted");
    db = created.db;
    ownerDb = created.owner.db;
    close = created.close;
    files = new DiskStore(await mkdtemp(join(tmpdir(), "jobs-interrupted-")));
    owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.org`, displayName: "Olive" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Library" })).id;
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Books",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    const { engine } = await loadEngine(db, tableId, () => true);
    const context = {
      userId: owner,
      tableId,
      physicalName: await physicalOf(tableId),
      baseId,
      reason: null,
      source: "web",
    };
    for (let from = 0; from < ROWS; from += 400) {
      await insertNativeBatch(
        db,
        engine,
        context,
        Array.from({ length: 400 }, (_, i) => ({
          title: `B-${String(from + i)}`,
        })),
      );
    }
    runners = jobRunners({ db, bus, files, log });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  describe.each([
    {
      kind: "duplicate_base" as const,
      made: "Copied base",
      input: async () => ({ baseId, name: "Copied base", withData: true }),
    },
    {
      kind: "duplicate_table" as const,
      made: "Copied table",
      input: async () => ({ tableId, name: "Copied table", withData: true }),
    },
    {
      kind: "restore_base" as const,
      made: "Restored base",
      input: async () => ({
        restorePointId: (
          await makeRestorePoint(
            { db, files, maxRows: 1_000_000 },
            { userId: owner, baseId },
          )
        ).id,
        name: "Restored base",
      }),
    },
  ])("$kind", ({ kind, made, input }) => {
    it("goes on by itself, and is made once", async () => {
      const before = await stores();
      // A table's copy is one table; a base's has all of its own.
      const expected =
        kind === "duplicate_table"
          ? 1
          : (
              await db
                .selectFrom("dataTables")
                .select("id")
                .where("baseId", "=", baseId)
                .execute()
            ).length;
      const job = await enqueueJob(deps(), {
        kind,
        userId: owner,
        baseId,
        tableId,
        input: await input(),
      });
      const there = async () => {
        const found = await called(made);
        return found.bases + found.tables > 0;
      };
      const first = frozen(runners[kind], there);
      const firstRun = runJob(
        deps(),
        await claim(job.id),
        first.runner,
        signal,
      );
      await first.stopped;
      expect(await there()).toBe(true);

      await lapse(job.id);
      expect(await recoverJobs(deps())).toBe(1);
      expect(await jobOf(job.id)).toMatchObject({
        status: "queued",
        errorCode: null,
        progressDone: 0,
      });
      const again = await runJob(
        deps(),
        await claim(job.id),
        runners[kind],
        signal,
      );
      expect(again?.status, JSON.stringify(again?.error)).toBe("done");
      const kept = await called(made);
      expect(kept.bases + kept.tables).toBe(1);

      // The first process wakes up: it has lost its job, and what the
      // second one made is not its own to take away.
      first.wake();
      expect(await firstRun).toBeUndefined();
      expect(await called(made)).toEqual(kept);
      expect(await jobOf(job.id)).toMatchObject({
        status: "done",
        attempts: 2,
        result: again?.result,
      });
      // Nor is it the next recovery's.
      expect(await recoverJobs(deps())).toBe(0);
      expect(await called(made)).toEqual(kept);
      expect(await stores()).toBe(before + expected);
    }, 120_000);
  });

  it("takes nothing of what the next run is making", async () => {
    const name = "Made twice";
    const job = await enqueueJob(deps(), {
      kind: "duplicate_base",
      userId: owner,
      baseId,
      input: { baseId, name, withData: true },
    });
    const made = async () =>
      db.selectFrom("bases").select("id").where("name", "=", name).execute();
    const there = async () => (await made()).length > 0;
    const first = frozen(runners.duplicate_base, there);
    const firstRun = runJob(deps(), await claim(job.id), first.runner, signal);
    await first.stopped;
    await lapse(job.id);
    await recoverJobs(deps());
    const second = frozen(runners.duplicate_base, there);
    const secondRun = runJob(
      deps(),
      await claim(job.id),
      second.runner,
      signal,
    );
    await second.stopped;
    const kept = await made();
    expect(kept).toHaveLength(1);

    // Both are in the middle of it when the first one wakes up and fails.
    first.wake();
    expect(await firstRun).toBeUndefined();
    expect(await made()).toEqual(kept);

    second.wake();
    expect(await secondRun).toMatchObject({
      status: "done",
      result: { baseId: kept[0]?.id },
    });
    expect(await made()).toEqual(kept);
  }, 60_000);

  it("waits for its author after a few runs, with nothing half made", async () => {
    const name = "Copied at last";
    const job = await enqueueJob(deps(), {
      kind: "duplicate_table",
      userId: owner,
      tableId,
      input: { tableId, name, withData: true },
    });
    const tables = async () => (await called(name)).tables;
    // Each run dies in its middle, as one that ends its own process would.
    for (let run = 1; run <= JOB_RUNS; run += 1) {
      const dies = frozen(
        runners.duplicate_table,
        async () => (await tables()) > 0,
      );
      void runJob(deps(), await claim(job.id), dies.runner, signal);
      await dies.stopped;
      expect(await tables()).toBe(1);
      await lapse(job.id);
      expect(await recoverJobs(deps())).toBe(1);
      expect(await jobOf(job.id)).toMatchObject(
        run < JOB_RUNS
          ? { status: "queued", attempts: run }
          : { status: "failed", errorCode: "interrupted", attempts: run },
      );
    }
    expect(await tables()).toBe(0);

    await retryJob(deps(), owner, job.id);
    const last = await runJob(
      deps(),
      await claim(job.id),
      runners.duplicate_table,
      signal,
    );
    expect(last?.status).toBe("done");
    expect(await tables()).toBe(1);
  }, 60_000);

  it("takes away at the next recovery what it could not at once", async () => {
    const job = await enqueueJob(deps(), {
      kind: "duplicate_table",
      userId: owner,
      tableId,
      input: { tableId, name: "Held table", withData: true },
    });
    await onItsLastRun(job.id);
    const stuck = frozen(
      runners.duplicate_table,
      async () => (await called("Held table")).tables > 0,
    );
    void runJob(deps(), await claim(job.id), stuck.runner, signal);
    await stuck.stopped;
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("name", "=", "Held table")
      .executeTakeFirstOrThrow();
    // Something else of the database's reads the table for now.
    await sql`create view held_by_report as select title from ${sql.table(physicalName)}`.execute(
      ownerDb,
    );
    await lapse(job.id);
    log.mockClear();
    expect(await recoverJobs(deps())).toBe(1);
    expect((await jobOf(job.id)).status).toBe("failed");
    expect((await called("Held table")).tables).toBe(1);
    expect(log).toHaveBeenCalled();

    await sql`drop view held_by_report`.execute(ownerDb);
    expect(await recoverJobs(deps())).toBe(0);
    expect((await called("Held table")).tables).toBe(0);
    expect((await jobOf(job.id)).checkpoint).not.toHaveProperty("making");
  }, 60_000);

  /** An import of `ROWS` titles into a table of its own, by key or not. */
  async function titlesInto(name: string, keyed: boolean) {
    const table = await insertTable(db, owner, {
      baseId,
      name,
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const path = join(
      await mkdtemp(join(tmpdir(), "jobs-interrupted-file-")),
      "books.csv",
    );
    const text = `Title\n${Array.from({ length: ROWS }, (_, i) => `I-${String(i)}`).join("\n")}\n`;
    await writeFile(path, text);
    const importId = await stageImport(db, files, {
      userId: owner,
      filename: "books.csv",
      path,
      size: Buffer.byteLength(text),
      shape: {
        format: "csv",
        headers: ["Title"],
        delimiter: ",",
        headerLine: 1,
        total: ROWS,
      },
    });
    const job = await enqueueJob(deps(), {
      kind: "import",
      userId: owner,
      tableId: table.id,
      input: {
        importId,
        tableId: table.id,
        mapping: [{ source: 0, column: "title" }],
        addOptions: false,
        ...(keyed ? { upsertSource: 0 } : {}),
      },
    });
    return { job, physical: await physicalOf(table.id) };
  }

  it.each([
    ["adds its rows", false],
    ["finds them by a key", true],
  ])(
    "an import that %s says how many are in once it is given up",
    async (name, keyed) => {
      const { job, physical } = await titlesInto(name, keyed);
      // Cut dead at its first batch, then at its second, on its last run.
      for (const [run, rows] of [
        [1, 500],
        [JOB_RUNS, 1_000],
      ] as const) {
        if (run > 1) await onItsLastRun(job.id);
        const dies = frozen(
          runners.import,
          async () => (await countIn(physical)) === rows,
        );
        const last = runJob(deps(), await claim(job.id), dies.runner, signal);
        await dies.stopped;
        await lapse(job.id);
        expect(await recoverJobs(deps())).toBe(1);
        // Gone, it holds nothing: here, its table's turn.
        dies.wake();
        await last;
      }
      const given = await jobOf(job.id);
      expect(given).toMatchObject({
        status: "failed",
        errorCode: "interrupted",
        result: { inserted: 1_000 },
      });
    },
    60_000,
  );

  it("an import that lost its job adds no row to what the next one adds", async () => {
    const { job, physical } = await titlesInto("Imported", false);
    const first = frozen(
      runners.import,
      async () => (await countIn(physical)) === 500,
    );
    const firstRun = runJob(deps(), await claim(job.id), first.runner, signal);
    await first.stopped;
    await lapse(job.id);
    expect(await recoverJobs(deps())).toBe(1);
    const second = await claim(job.id);

    // Both hold the job's id; only the second holds the job.
    first.wake();
    expect(await firstRun).toBeUndefined();
    expect(await countIn(physical)).toBe(500);
    expect(await jobOf(job.id)).toMatchObject({
      status: "running",
      attempts: 2,
    });

    const done = await runJob(deps(), second, runners.import, signal);
    expect(done).toMatchObject({
      status: "done",
      result: { inserted: ROWS, failed: 0 },
    });
    expect(await countIn(physical)).toBe(ROWS);
  }, 60_000);

  it("a run that lost its job does not renew it for another", async () => {
    const job = await enqueueJob(deps(), {
      kind: "export",
      userId: owner,
      tableId,
      input: { tableId, format: "csv" },
    });
    let report: ((done: number) => Promise<void>) | undefined;
    let end: () => void = () => undefined;
    const first = runJob(
      deps(),
      await claim(job.id),
      ({ progress }) =>
        new Promise((resolve) => {
          report = (done) => progress(done, null);
          end = () => resolve({ result: { rows: 1 } });
        }),
      signal,
    );
    await vi.waitFor(() => expect(report).toBeDefined());
    await lapse(job.id);
    await recoverJobs(deps());
    const second = await claim(job.id);
    const leaseUntil = new Date(Date.now() + 5_000);
    await db
      .updateTable("jobs")
      .set({ leaseUntil })
      .where("id", "=", job.id)
      .execute();

    await expect(report?.(99)).rejects.toMatchObject({ code: "job_cancelled" });
    end();
    expect(await first).toBeUndefined();
    expect(await jobOf(job.id)).toMatchObject({
      status: "running",
      attempts: second.attempts,
      progressDone: 0,
      leaseUntil,
      result: null,
    });
  });

  it("takes the token an import carried out of a job it fails", async () => {
    const { id } = await db
      .insertInto("jobs")
      .values({
        kind: "import_airtable",
        userId: owner,
        status: "running",
        attempts: 1,
        leaseUntil: new Date(Date.now() - 1_000),
        input: { airtableBaseId: "app-made-up", token: "sealed" },
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    expect(await recoverJobs(deps())).toBe(1);
    expect((await jobOf(id)).input).toEqual({
      airtableBaseId: "app-made-up",
    });
  });
});
