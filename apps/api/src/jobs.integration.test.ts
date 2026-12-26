/**
 * A failed job put back on the queue by its author, against a real
 * database and the queue's own tables.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  claimJob,
  enqueueJob,
  JobStoppedAfter,
  recoverJobs,
  retryJob,
  runJob,
  type RunDeps,
} from "./jobs.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { writeSettings } from "./settings.js";
import { noFiles } from "./jobs.test-helpers.js";
import { createTestDatabase } from "./test-database.js";

const suffix = randomBytes(6).toString("hex");
const TABLE = "00000000-0000-4000-8000-000000000001";

describe("a job retried by its author", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let deps: RunDeps;
  let author = "";
  let other = "";

  beforeAll(async () => {
    const created = await createTestDatabase("job_retry");
    db = created.db;
    close = created.close;
    deps = {
      db,
      bus: recordingBus().bus,
      files: noFiles,
      log: vi.fn(),
    };
    const people = await db
      .insertInto("users")
      .values([
        { email: `retry-${suffix}@example.com`, displayName: "Author" },
        { email: `retry-other-${suffix}@example.com`, displayName: "Other" },
      ])
      .returning("id")
      .execute();
    author = people[0]?.id ?? "";
    other = people[1]?.id ?? "";
  });

  afterAll(async () => {
    await close?.();
  });

  function startExport(userId = author) {
    return enqueueJob(deps, {
      kind: "export",
      userId,
      input: { tableId: TABLE, format: "csv" },
    });
  }

  /** Claims the job and runs it with a runner that fails. */
  async function fail(jobId: string) {
    const claimed = await claimJob(db, jobId);
    if (!claimed) throw new Error("not claimed");
    return runJob(
      deps,
      claimed,
      () => Promise.reject(new Error("the store is away")),
      new AbortController().signal,
    );
  }

  /** The queue's entries for a job, whatever state they are in. */
  async function queued(jobId: string): Promise<number> {
    const found = await sql<{ count: string }>`
      select count(*) as count from graphile_worker._private_jobs
       where payload->>'jobId' = ${jobId}
    `.execute(db);
    return Number(found.rows[0]?.count ?? 0);
  }

  it("holds five active jobs a person, however many ask at once", async () => {
    const [crowded, neighbour] = (
      await db
        .insertInto("users")
        .values([
          { email: `crowd-${suffix}@example.com`, displayName: "Crowd" },
          { email: `next-${suffix}@example.com`, displayName: "Next" },
        ])
        .returning("id")
        .execute()
    ).map((row) => row.id) as [string, string];
    const answers = await Promise.allSettled(
      Array.from({ length: 30 }, () => startExport(crowded)),
    );
    const refused = answers.flatMap((answer) =>
      answer.status === "rejected" ? [answer.reason as { code?: string }] : [],
    );
    expect(answers.length - refused.length).toBe(5);
    expect(new Set(refused.map((error) => error.code))).toEqual(
      new Set(["too_many_jobs"]),
    );
    await expect(startExport(neighbour)).resolves.toMatchObject({
      status: "queued",
    });
  });

  it("holds the jobs and the file's hours Administration sets", async () => {
    await writeSettings(db, author, {
      limits: { "jobs.active_per_account": 2, "export.file_hours": 2 },
    });
    try {
      const [few] = (
        await db
          .insertInto("users")
          .values({ email: `few-${suffix}@example.com`, displayName: "Few" })
          .returning("id")
          .execute()
      ).map((row) => row.id) as [string];
      const answers = await Promise.allSettled(
        Array.from({ length: 4 }, () => startExport(few)),
      );
      const started = answers.flatMap((answer) =>
        answer.status === "fulfilled" ? [answer.value] : [],
      );
      expect(started).toHaveLength(2);
      const [first] = started;
      if (!first) throw new Error("no job");
      const claimed = await claimJob(db, first.id);
      if (!claimed) throw new Error("not claimed");
      const done = await runJob(
        deps,
        claimed,
        () => Promise.resolve({ result: { rows: 0 }, fileKey: "exports/x" }),
        new AbortController().signal,
      );
      const hours =
        ((done?.fileExpiresAt?.getTime() ?? 0) - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(1.9);
      expect(hours).toBeLessThanOrEqual(2);
    } finally {
      await writeSettings(db, author, { limits: {} });
    }
  });

  it("queues a failed export again, as it was asked, and it can run", async () => {
    const job = await startExport();
    const failed = await fail(job.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.errorCode).toBe("internal_error");

    const again = await retryJob(deps, author, job.id);
    expect(again).toMatchObject({
      id: job.id,
      status: "queued",
      input: job.input,
      error: null,
      errorCode: null,
      progressDone: 0,
      startedAt: null,
      finishedAt: null,
    });
    const claimed = await claimJob(db, job.id);
    expect(claimed?.attempts).toBe(2);
    if (!claimed) throw new Error("not claimed");
    const done = await runJob(
      deps,
      claimed,
      () => Promise.resolve({ result: { rows: 0 } }),
      new AbortController().signal,
    );
    expect(done?.status).toBe("done");
  });

  /** The worker stops without a word: the lease lapses. */
  async function dies(id: string) {
    await claimJob(db, id);
    await db
      .updateTable("jobs")
      .set({ leaseUntil: new Date(Date.now() - 1_000) })
      .where("id", "=", id)
      .execute();
  }

  it("goes on with a new entry when the first run's worker died with its own", async () => {
    const job = await startExport();
    await dies(job.id);
    // The queue's entry for that run stays where it was.
    expect(await recoverJobs(deps)).toBe(1);
    expect(await queued(job.id)).toBe(2);
    const row = await db
      .selectFrom("jobs")
      .selectAll()
      .where("id", "=", job.id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "queued", attempts: 1, error: null });
    // It is on its way already: its author has nothing to ask.
    await expect(retryJob(deps, author, job.id)).rejects.toMatchObject({
      code: "job_not_retryable",
    });
  });

  it("does not go on once its author asked to stop it", async () => {
    const job = await startExport();
    await dies(job.id);
    await db
      .updateTable("jobs")
      .set({ cancelRequested: true })
      .where("id", "=", job.id)
      .execute();
    expect(await recoverJobs(deps)).toBe(1);
    expect(await queued(job.id)).toBe(1);
  });

  it("keeps what a job did before it failed", async () => {
    const job = await startExport();
    const claimed = await claimJob(db, job.id);
    if (!claimed) throw new Error("not claimed");
    const ended = await runJob(
      deps,
      claimed,
      () =>
        Promise.reject(
          new JobStoppedAfter(new Error("the store is away"), {
            inserted: 500,
            updated: 2,
          }),
        ),
      new AbortController().signal,
    );
    expect(ended).toMatchObject({
      status: "failed",
      errorCode: "internal_error",
      result: { inserted: 500, updated: 2 },
    });
  });

  it("refuses a job that did not fail, an import, and someone else's job", async () => {
    const waiting = await startExport();
    await expect(retryJob(deps, author, waiting.id)).rejects.toMatchObject({
      code: "job_not_retryable",
    });

    const theirs = await startExport(other);
    await fail(theirs.id);
    await expect(retryJob(deps, author, theirs.id)).rejects.toMatchObject({
      code: "unknown_job",
    });

    const failedImport = await db
      .insertInto("jobs")
      .values({
        kind: "import",
        userId: author,
        status: "failed",
        input: {},
        attempts: 1,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await expect(retryJob(deps, author, failedImport.id)).rejects.toMatchObject(
      { code: "job_not_retryable" },
    );

    const cancelled = await db
      .insertInto("jobs")
      .values({
        kind: "export",
        userId: author,
        status: "cancelled",
        input: {},
        attempts: 1,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await expect(retryJob(deps, author, cancelled.id)).rejects.toMatchObject({
      code: "job_not_retryable",
    });
  });
});
