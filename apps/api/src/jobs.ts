import { actingUserId } from "./data/acting-context.js";
import { publicFailure } from "./data/pg-error.js";
import { abandonConversion } from "./data/conversion-job.js";
import { listOrder, sortText } from "./data/list-order.js";
import { removeBase, removeTable } from "./data/tables.js";
import { readerRulesPrint } from "./data/acl.js";
import { importKeyed } from "./data/import-request.js";
import { keyedImportQueue } from "./data/import-turn.js";
import {
  accountExportJobInputSchema,
  AppError,
  ERRORS,
  type Binding,
  effectiveTableRole,
  importJobInputSchema,
  JOB_HEARTBEAT_MS,
  JOB_LEASE_MS,
  JOB_RUNS,
  jobInputSchemas,
  type JobKind,
  type AdminListSort,
  type JobStatus,
  limitIn,
  progressDue,
  type PublicError,
  publicError,
  roleFor,
  takingOut,
} from "@tableurdb/core";
import { granted, runDeclared } from "./access/declaration.js";
import { JOB_ASKS } from "./job-runners.js";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { Database, JobRow, Tx } from "@tableurdb/db";
import type { KeyRing } from "./auth/key-ring.js";
import type { TokenScope } from "./auth/tokens.js";
import { sql as sqlTag } from "kysely";
import type { Bus } from "./realtime/bus.js";
import { gridChannel, publishCatalog } from "./realtime/channels.js";
import { deleteFiles, type FileStore } from "./files/index.js";
import { notifyJobOutcome } from "./notify/dispatch.js";
import { addJob, TASKS, type SqlExecutor } from "./queue/jobs.js";
import { readGateSettings } from "./settings.js";

export type { JobRow };

type Publisher = {
  publish: (channel: string, message: string) => Promise<unknown>;
};

type Log = (error: unknown, message: string) => void;

/** Thrown by `progress` once the author cancelled, or the worker is stopping. */
export class JobCancelled extends AppError {
  constructor() {
    super("job_cancelled");
  }
}

export type JobProgress = (
  done: number,
  total?: number | null,
) => Promise<void>;

/**
 * What a job makes whole or not at all: a base, or a table. It is noted on
 * the job until it ends, with the run that made it.
 */
const madeSchema = z.object({
  kind: z.enum(["base", "table"]),
  id: z.uuid(),
  run: z.int().min(1),
});
type Made = z.infer<typeof madeSchema>;

/** Notes what was just made, in the transaction that makes it. */
export type NoteMade = (tx: Tx, id: string) => Promise<void>;

type JobRun = {
  job: JobRow;
  /** Records progress; throws `JobCancelled` when the job should stop. */
  progress: JobProgress;
  /** For a job that makes a base or a table: goes with it unless it ends. */
  making: (kind: Made["kind"]) => NoteMade;
};

export type JobOutcome = {
  result?: Record<string, unknown>;
  fileKey?: string;
};

export type JobRunner = (run: JobRun) => Promise<JobOutcome>;

const lease = () => new Date(Date.now() + JOB_LEASE_MS);

/** Tells the author's open tabs where a job stands. No data travels here. */
export async function publishJob(
  bus: Publisher,
  job: Pick<
    JobRow,
    "id" | "userId" | "kind" | "status" | "progressDone" | "progressTotal"
  >,
  log: Log,
): Promise<void> {
  if (!job.userId) return;
  try {
    await bus.publish(
      gridChannel(job.userId),
      JSON.stringify({
        type: "job",
        channel: job.userId,
        jobId: job.id,
        kind: job.kind,
        status: job.status,
        done: job.progressDone,
        total: job.progressTotal,
      }),
    );
  } catch (error) {
    log(error, "job publish failed");
  }
}

/* ------------------------------------------------------------------ */
/* Queue                                                               */
/* ------------------------------------------------------------------ */

export type QueueDeps = {
  db: Database;
  bus: Bus;
  log: Log;
  key?: KeyRing;
  /** The API token the request came by: the job acts by it when it runs. */
  tokenId?: string;
};

/** What running a job takes: what one was making is removed, files too. */
export type RunDeps = QueueDeps & { files: FileStore };

/**
 * Queued or running jobs one person may have at once, as Administration
 * sets it (ADR 0132).
 */
async function jobsAllowed(db: Database): Promise<number> {
  return limitIn(
    "jobs.active_per_account",
    (await readGateSettings(db)).limits,
  );
}

/** What names the file a job was given, in its input. */
const FILE_GIVEN: Partial<Record<JobKind, string>> = {
  import: "importId",
  import_workbook: "importId",
  import_snapshot: "snapshotId",
};

function fileGiven(
  kind: JobKind,
  input: Readonly<Record<string, unknown>>,
): string | undefined {
  const id = input[FILE_GIVEN[kind] ?? ""];
  return typeof id === "string" ? id : undefined;
}

/**
 * The job that was given a staged file. A file is one job's: asked for again,
 * because its answer was lost on the way, it is that job, under way or
 * ended, and its rows come in once. One its author cancelled gives it back,
 * and so does one that failed where asking for it again is the only way to
 * start it again (`STARTED_AGAIN`): it left nothing of what it was making.
 */
export async function jobOfFile(
  db: Database,
  { kind, userId, fileId }: { kind: JobKind; userId: string; fileId: string },
): Promise<JobRow | undefined> {
  const gaveItBack: JobStatus[] =
    STARTED_AGAIN[kind] === "never" ? ["cancelled", "failed"] : ["cancelled"];
  return db
    .selectFrom("jobs")
    .selectAll()
    .where("userId", "=", userId)
    .where("kind", "=", kind)
    .where("status", "not in", gaveItBack)
    .where(
      sqlTag<string>`input ->> ${FILE_GIVEN[kind] ?? ""}::text`,
      "=",
      fileId,
    )
    .orderBy("createdAt")
    .limit(1)
    .executeTakeFirst();
}

/** Refuses a job past those a person may have queued or running. */
async function countJobs(
  db: Database,
  userId: string,
  allowed: number,
): Promise<void> {
  const active = await db
    .selectFrom("jobs")
    .select(sqlTag<number>`count(*)::int`.as("value"))
    .where("userId", "=", userId)
    .where("status", "in", ["queued", "running"])
    .executeTakeFirst();
  if ((active?.value ?? 0) >= allowed) {
    throw new AppError("too_many_jobs");
  }
}

/** Refuses a job past those a person may have queued or running. */
export async function assertJobCapacity(
  db: Database,
  userId: string,
): Promise<void> {
  await countJobs(db, userId, await jobsAllowed(db));
}

/**
 * Adds a person's jobs one at a time: two requests at once would both count
 * them, or look for the one that has their file, before either has written.
 */
async function holdJobsOf(tx: Database, userId: string): Promise<void> {
  await sqlTag`select pg_advisory_xact_lock(hashtext(${`jobs:${userId}`}))`.execute(
    tx,
  );
}

/**
 * Queues a job for its author, or answers the one that has its file already
 * (`jobOfFile`). The input is checked against the kind's schema here, and the
 * runner checks the author's rights again when it starts, since they may
 * change in between.
 */
export async function enqueueJob(
  deps: QueueDeps,
  input: {
    kind: JobKind;
    userId: string;
    baseId?: string;
    tableId?: string;
    input: unknown;
  },
): Promise<JobRow> {
  // A job runs later, with its author's rights: those of the administrator,
  // not of the person they act as (ADR 0109).
  if (actingUserId()) throw new AppError("acting_no_job");
  const parsed = jobInputSchemas[input.kind].safeParse(input.input);
  if (!parsed.success) {
    throw new AppError("invalid_job");
  }
  const allowed = await jobsAllowed(deps.db);
  const fileId = fileGiven(input.kind, parsed.data);
  const { job, begun } = await deps.db.transaction().execute(async (tx) => {
    await holdJobsOf(tx, input.userId);
    const has = fileId && (await jobOfFile(tx, { ...input, fileId }));
    if (has) return { job: has, begun: true };
    await countJobs(tx, input.userId, allowed);
    const row = await tx
      .insertInto("jobs")
      .values({
        kind: input.kind,
        userId: input.userId,
        baseId: input.baseId ?? null,
        tableId: input.tableId ?? null,
        input: parsed.data,
        tokenId: deps.tokenId ?? null,
      })
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new AppError("no_row");
    await queueProductJob(tx, row);
    return { job: row, begun: false };
  });
  if (!begun) await publishJob(deps.bus, job, deps.log);
  return job;
}

/**
 * Queues a job that runs without an author, such as the trash purge,
 * unless one of the same kind was queued within `everyMs`.
 */
export async function enqueueSystemJob(
  deps: QueueDeps,
  kind: JobKind,
  input: unknown,
  everyMs: number,
): Promise<JobRow | undefined> {
  const recent = await deps.db
    .selectFrom("jobs")
    .select("id")
    .where("kind", "=", kind)
    .where("userId", "is", null)
    .where("createdAt", ">", new Date(Date.now() - everyMs))
    .executeTakeFirst();
  if (recent) return undefined;
  return deps.db
    .transaction()
    .execute((tx) => queueSystemJob(tx, { kind, input }));
}

/** Queues a job without an author in the transaction that decides on it. */
export async function queueSystemJob(
  tx: Tx,
  asked: { kind: JobKind; baseId?: string; input: unknown },
): Promise<JobRow> {
  const parsed = jobInputSchemas[asked.kind].safeParse(asked.input);
  if (!parsed.success) throw new AppError("invalid_job");
  const job = await tx
    .insertInto("jobs")
    .values({
      kind: asked.kind,
      userId: null,
      baseId: asked.baseId ?? null,
      input: parsed.data,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await queueProductJob(tx, job);
  return job;
}

/**
 * Runs a product job in graphile-worker, at most once: its runner writes
 * rows and files, and what may begin again is said by its kind
 * (`STARTED_AGAIN`), not by the queue. Each run takes a key of its own: the
 * queue keeps the entry of a run whose worker died, and would take a second
 * one under that key for the first. One nobody asked for waits for those
 * people did: the bases' restore points are due together, on the hour.
 */
function queueProductJob(
  executor: SqlExecutor,
  job: Pick<JobRow, "id" | "userId" | "kind" | "input">,
  run = 0,
) {
  const { id: jobId, userId } = job;
  const queueName = keyedInto(job);
  return addJob(
    executor,
    TASKS.productJob,
    { jobId },
    {
      jobKey: run === 0 ? `job:${jobId}` : `job:${jobId}:${String(run)}`,
      jobKeyMode: "unsafe_dedupe",
      afterItsLane: userId === null,
      ...(queueName ? { queueName } : {}),
    },
  );
}

/**
 * The queue an import by key waits in, one at a time for its table: there,
 * it keeps no worker from the others.
 */
function keyedInto(job: Pick<JobRow, "kind" | "input">): string | undefined {
  if (job.kind !== "import") return undefined;
  const input = importJobInputSchema.safeParse(job.input).data;
  return input && importKeyed(input.mapping, input.upsertSource)
    ? keyedImportQueue(input.tableId)
    : undefined;
}

/** Starts a queued job and its lease; undefined once it was cancelled. */
export async function claimJob(
  db: Database,
  jobId: string,
): Promise<JobRow | undefined> {
  return db
    .updateTable("jobs")
    .set((eb) => ({
      status: "running",
      attempts: eb("attempts", "+", 1),
      startedAt: new Date(),
      leaseUntil: lease(),
    }))
    .where("id", "=", jobId)
    .where("status", "=", "queued")
    .returningAll()
    .executeTakeFirst();
}

/** The task behind every product job: claims it, then runs it to its end. */
export async function runQueuedJob(
  deps: RunDeps,
  jobId: string,
  runners: Partial<Record<JobKind, JobRunner>>,
  stopping: AbortSignal,
): Promise<void> {
  const job = await claimJob(deps.db, jobId);
  if (!job) return;
  await runDeclared(
    `job.${job.kind}`,
    JOB_ASKS[job.kind],
    () => runJob(deps, job, runners[job.kind], stopping),
    (message) => deps.log(new Error(message), "undeclared permission"),
  );
}

/** How long an export file can be downloaded, as Administration sets it. */
async function fileHours(db: Database): Promise<number> {
  return limitIn("export.file_hours", (await readGateSettings(db)).limits);
}

/** One run of a job: another, later, has the job's id and not its number. */
type Run = Pick<JobRow, "id" | "attempts">;

/**
 * Notes where a run stands, in the transaction whose work it tells. A run
 * that lost its job (its lease lapsed, and it was failed or run again)
 * notes nothing, and that work goes back with it.
 */
export async function noteRun(
  executor: Database | Tx,
  run: Run,
  checkpoint: Record<string, unknown>,
): Promise<void> {
  const noted = await executor
    .updateTable("jobs")
    .set({ checkpoint })
    .where("id", "=", run.id)
    .where("status", "=", "running")
    .where("attempts", "=", run.attempts)
    .returning("id")
    .executeTakeFirst();
  if (!noted) throw new JobCancelled();
}

/**
 * Takes away what a job was making, up to this run of it: one that ended
 * without finishing it, however it ended. What a later run makes is not
 * its own to take. The note goes once the thing has gone, so that what
 * cannot go now is taken by the next recovery.
 */
async function discardMade(
  deps: RunDeps,
  job: Run & Pick<JobRow, "userId">,
): Promise<void> {
  const row = await deps.db
    .selectFrom("jobs")
    .select("checkpoint")
    .where("id", "=", job.id)
    .executeTakeFirst();
  const made = madeSchema.safeParse(row?.checkpoint?.making);
  if (!made.success || made.data.run > job.attempts || !job.userId) return;
  const { kind, id } = made.data;
  const onFile = (error: unknown) =>
    deps.log(error, "attachment delete failed");
  let baseId: string | undefined = id;
  if (kind === "base") {
    await removeBase(deps.db, deps.files, job.userId, id, onFile);
  } else {
    const table = await deps.db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "=", id)
      .executeTakeFirst();
    baseId = table?.baseId;
    if (table) {
      await removeTable(deps.db, deps.files, job.userId, id, onFile);
    }
  }
  if (baseId) {
    await publishCatalog(deps.bus, baseId, (error) =>
      deps.log(error, "realtime publish failed"),
    );
  }
  await deps.db
    .updateTable("jobs")
    .set({ checkpoint: sqlTag`checkpoint - 'making'` })
    .where("id", "=", job.id)
    .where(sqlTag<boolean>`checkpoint -> 'making' ->> 'id' = ${id}`)
    .execute();
}

/** The same, where a failure is logged: what it ends with matters more. */
async function tryDiscardMade(
  deps: RunDeps,
  job: Run & Pick<JobRow, "userId">,
): Promise<void> {
  await discardMade(deps, job).catch((error: unknown) =>
    deps.log(error, "unfinished work not removed"),
  );
}

async function finishJob(
  db: Database,
  run: Run,
  patch: {
    status: Extract<JobStatus, "done" | "failed" | "cancelled">;
    result?: Record<string, unknown> | null;
    error?: PublicError | null;
    fileKey?: string | null;
    progressDone?: number;
  },
): Promise<JobRow | undefined> {
  return db
    .updateTable("jobs")
    .set({
      status: patch.status,
      result: patch.result ?? null,
      error: patch.error?.message ?? null,
      errorCode: patch.error?.code ?? null,
      errorDetail: patch.error?.detail ?? null,
      fileKey: patch.fileKey ?? null,
      fileExpiresAt: patch.fileKey
        ? new Date(Date.now() + (await fileHours(db)) * 3_600_000)
        : null,
      finishedAt: new Date(),
      leaseUntil: null,
      ...(patch.progressDone === undefined
        ? {}
        : { progressDone: patch.progressDone }),
      // Done, what it made is its author's.
      ...(patch.status === "done"
        ? { checkpoint: sqlTag`checkpoint - 'making'` }
        : {}),
    })
    .where("id", "=", run.id)
    .where("status", "=", "running")
    .where("attempts", "=", run.attempts)
    .returningAll()
    .executeTakeFirst();
}

/**
 * Waits in a job, where a cancel or a stop ends it as at any progress. That
 * its progress could not be kept meanwhile ends nothing: what the job waits
 * for may have gone with its database, and come back with it.
 */
export const jobPause =
  (
    progress: () => Promise<void>,
    log: (error: unknown, message: string) => void,
    wait: (ms: number) => Promise<unknown> = sleep,
  ) =>
  async (ms: number): Promise<void> => {
    await wait(ms);
    await progress().catch((error: unknown) => {
      if (error instanceof JobCancelled) throw error;
      log(error, "job progress not kept");
    });
  };

/**
 * A job that failed with part of its work already kept: the failure, and
 * what its author is told was done.
 */
export class JobStoppedAfter extends Error {
  constructor(
    readonly failure: unknown,
    readonly result: Record<string, unknown>,
  ) {
    super("Job stopped");
  }
}

/**
 * A failure as its author may read it: a stable code, never internals.
 * What TableurDB's database did to the run is said as a request says it.
 */
export function jobError(error: unknown): PublicError {
  return publicError(publicFailure(error));
}

const INTERRUPTED = publicError(new AppError("interrupted"));

/** What a job loses of its last run when it goes back on the queue. */
const QUEUED_AGAIN = {
  status: "queued",
  error: null,
  errorCode: null,
  errorDetail: null,
  result: null,
  startedAt: null,
  finishedAt: null,
  leaseUntil: null,
  cancelRequested: false,
  progressDone: 0,
  progressTotal: null,
} as const;

/**
 * Whether a job its process left goes on by itself (ADR 0242): one its
 * author could start again with the same end, a few times. A conversion
 * waits for them: they agreed to what it would lose of the values there
 * were then.
 */
export function goesOnByItself(
  job: Pick<JobRow, "kind" | "attempts" | "cancelRequested" | "checkpoint">,
): boolean {
  return (
    job.kind !== "convert_column" &&
    !job.cancelRequested &&
    job.attempts < JOB_RUNS &&
    beginsAgain(job)
  );
}

/**
 * Puts a job whose run was interrupted back on the queue, where it may go
 * on by itself; undefined where it may not, or where another run has it.
 * What the run had begun to make goes as the next one starts.
 */
async function goOn(
  db: Database,
  run: Run,
  from: "stopping" | "lapsed",
): Promise<JobRow | undefined> {
  return db.transaction().execute(async (tx) => {
    let held = tx
      .selectFrom("jobs")
      .selectAll()
      .where("id", "=", run.id)
      .where("status", "=", "running")
      .where("attempts", "=", run.attempts);
    if (from === "lapsed") held = held.where("leaseUntil", "<", new Date());
    const job = await held.forUpdate().executeTakeFirst();
    if (!job || !goesOnByItself(job)) return undefined;
    const queued = await tx
      .updateTable("jobs")
      .set(QUEUED_AGAIN)
      .where("id", "=", job.id)
      .returningAll()
      .executeTakeFirst();
    if (queued) await queueProductJob(tx, job, job.attempts);
    return queued;
  });
}

/**
 * Runs one claimed job to its end. The lease is renewed on a timer and
 * with every progress write, which also reads the cancel flag. A run that
 * has lost its job stops at its next progress, and ends nothing. What an
 * earlier run left goes before this one starts, and what this one made
 * goes before it is said to have failed.
 */
export async function runJob(
  deps: RunDeps,
  job: JobRow,
  runner: JobRunner | undefined,
  stopping: AbortSignal,
): Promise<JobRow | undefined> {
  let last: number | undefined;
  let done = job.progressDone;
  let total = job.progressTotal;
  let cancelled = false;
  let lost = false;
  // Read through a call: the heartbeat sets these while the job awaits.
  const isCancelled = (): boolean => cancelled;
  const isLost = (): boolean => lost;
  const renew = async () => {
    const row = await deps.db
      .updateTable("jobs")
      .set({ leaseUntil: lease(), progressDone: done, progressTotal: total })
      .where("id", "=", job.id)
      .where("status", "=", "running")
      .where("attempts", "=", job.attempts)
      .returning("cancelRequested as cancel")
      .executeTakeFirst();
    if (!row) lost = true;
    if (row?.cancel) cancelled = true;
  };
  const heartbeat = setInterval(() => {
    renew().catch((error: unknown) => deps.log(error, "job heartbeat failed"));
  }, JOB_HEARTBEAT_MS);
  heartbeat.unref();
  const progress: JobProgress = async (nextDone, nextTotal) => {
    done = nextDone;
    if (nextTotal !== undefined) total = nextTotal;
    if (isCancelled() || isLost() || stopping.aborted) throw new JobCancelled();
    const now = Date.now();
    if (!progressDue(last, now, done, total)) return;
    last = now;
    await renew();
    if (isLost()) throw new JobCancelled();
    await publishJob(
      deps.bus,
      { ...job, progressDone: done, progressTotal: total },
      deps.log,
    );
    if (isCancelled()) throw new JobCancelled();
  };
  const making =
    (kind: Made["kind"]): NoteMade =>
    (tx, id) =>
      noteRun(tx, job, {
        making: { kind, id, run: job.attempts } satisfies Made,
      });
  let finished: JobRow | undefined;
  try {
    if (!runner) throw new AppError("invalid_job");
    await discardMade(deps, job);
    const outcome = await runner({ job, progress, making });
    finished = await finishJob(deps.db, job, {
      status: "done",
      result: outcome.result ?? null,
      fileKey: outcome.fileKey ?? null,
      progressDone: total ?? done,
    });
  } catch (error) {
    // What a job kept before it stopped, cancelled or interrupted too.
    const stopped = error instanceof JobStoppedAfter ? error : undefined;
    const cause = stopped ? stopped.failure : error;
    await tryDiscardMade(deps, job);
    if (cause instanceof JobCancelled) {
      if (!isCancelled()) finished = await goOn(deps.db, job, "stopping");
      finished ??= await finishJob(deps.db, job, {
        status: isCancelled() ? "cancelled" : "failed",
        error: isCancelled() ? null : INTERRUPTED,
        result: stopped?.result ?? null,
        progressDone: done,
      });
    } else {
      const failure = jobError(cause);
      // A fault, or the database's: never one its author made.
      if (ERRORS[failure.code][0] >= 500) deps.log(cause, "job failed");
      finished = await finishJob(deps.db, job, {
        status: "failed",
        error: failure,
        result: stopped?.result ?? null,
        progressDone: done,
      });
    }
  } finally {
    clearInterval(heartbeat);
  }
  if (finished) {
    await publishJob(deps.bus, finished, deps.log);
    if (finished.status === "failed" || finished.status === "done") {
      await notifyJobOutcome(deps.db, deps.log, {
        id: finished.id,
        kind: finished.kind,
        status: finished.status,
        errorCode: finished.errorCode,
      });
    }
  }
  return finished;
}

/** Jobs whose leftovers one recovery takes away. */
const LEFTOVERS_AT_ONCE = 20;

/**
 * What an import had written, as its note says it: its process is no longer
 * there to. One by key counts its rows, another the lines it did.
 */
const WRITTEN = sqlTag<Record<string, unknown> | null>`
  case
    when kind <> 'import' then null
    when checkpoint -> 'lines' is not null then
      jsonb_build_object('inserted', checkpoint -> 'lines' -> 'inserted')
    else checkpoint -> 'written'
  end`;

/**
 * Takes up the running jobs whose worker stopped renewing their lease: those
 * that go on by themselves are put back on the queue, the others fail, and
 * what they were making goes away, with what earlier ones left: something
 * may have kept it then. A token one carried (Airtable) goes with it, as
 * when it ends by itself.
 */
export async function recoverJobs(deps: RunDeps): Promise<number> {
  const stopped = await deps.db
    .selectFrom("jobs")
    .select(["id", "attempts"])
    .where("status", "=", "running")
    .where("leaseUntil", "<", new Date())
    .execute();
  let goingOn = 0;
  for (const run of stopped) {
    const queued = await goOn(deps.db, run, "lapsed");
    if (!queued) continue;
    goingOn += 1;
    await publishJob(deps.bus, queued, deps.log);
  }
  const lapsed = await deps.db
    .updateTable("jobs")
    .set({
      status: "failed",
      error: INTERRUPTED.message,
      errorCode: INTERRUPTED.code,
      result: WRITTEN,
      finishedAt: new Date(),
      leaseUntil: null,
      input: sqlTag`input - 'token'`,
    })
    .where("status", "=", "running")
    .where("leaseUntil", "<", new Date())
    .returningAll()
    .execute();
  const left = await deps.db
    .selectFrom("jobs")
    .select(["id", "attempts", "userId"])
    .where("status", "in", ["failed", "cancelled"])
    .where(sqlTag<boolean>`checkpoint -> 'making' is not null`)
    .orderBy("finishedAt", "desc")
    .limit(LEFTOVERS_AT_ONCE)
    .execute();
  for (const job of left) await tryDiscardMade(deps, job);
  for (const job of lapsed) {
    // Its table is read-only for no one now: what it had begun goes away.
    if (job.kind === "convert_column") {
      await abandonConversion(deps.db, job).catch((error: unknown) =>
        deps.log(error, "conversion cleanup failed"),
      );
    }
    await publishJob(deps.bus, job, deps.log);
    await notifyJobOutcome(deps.db, deps.log, {
      id: job.id,
      kind: job.kind,
      status: "failed",
      errorCode: job.errorCode,
    });
  }
  return goingOn + lapsed.length;
}

/** Deletes expired export files, then jobs finished over a week ago. */
export async function purgeJobs(deps: {
  db: Database;
  files: FileStore;
  log: Log;
}): Promise<void> {
  const onError = (error: unknown) =>
    deps.log(error, "export file delete failed");
  const expired = await deps.db
    .selectFrom("jobs")
    .select(["id", "fileKey as key"])
    .where("fileKey", "is not", null)
    .where("fileExpiresAt", "<", new Date())
    .limit(500)
    .execute();
  if (expired.length > 0) {
    await deleteFiles(
      deps.files,
      expired.flatMap((row) => (row.key ? [row.key] : [])),
      onError,
    );
    await deps.db
      .updateTable("jobs")
      .set({ fileKey: null })
      .where(
        "id",
        "in",
        expired.map((row) => row.id),
      )
      .execute();
  }
  const days = limitIn(
    "jobs.retention_days",
    (await readGateSettings(deps.db)).limits,
  );
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const old = await deps.db
    .deleteFrom("jobs")
    .where("createdAt", "<", cutoff)
    .where("status", "in", ["done", "failed", "cancelled"])
    .returning("fileKey as key")
    .execute();
  await deleteFiles(
    deps.files,
    old.flatMap((row) => (row.key ? [row.key] : [])),
    onError,
  );
}

/* ------------------------------------------------------------------ */
/* Reading and cancelling                                              */
/* ------------------------------------------------------------------ */

/** A job's result as its author reads it: the print of their rules stays here. */
function shownResult(result: JobRow["result"]): JobRow["result"] {
  if (!result || !("rulesPrint" in result)) return result ?? null;
  return Object.fromEntries(
    Object.entries(result).filter(([key]) => key !== "rulesPrint"),
  );
}

/** A finished job whose file is still kept. */
function fileInDate(job: JobRow): boolean {
  return Boolean(
    job.status === "done" &&
    job.fileKey &&
    job.fileExpiresAt &&
    job.fileExpiresAt.getTime() > Date.now(),
  );
}

/** Why a job failed, for the app to translate; null for one from before codes, or none. */
function jobReason(job: Pick<JobRow, "errorCode" | "errorDetail">) {
  return job.errorCode
    ? { code: job.errorCode, detail: job.errorDetail ?? undefined }
    : null;
}

/**
 * A job as its author reads it. `fileReadable` is whether they may still
 * have the file today (the same check as `GET /api/jobs/:id/file`): a
 * finished export still in date is not offered once their rights no longer
 * match what wrote it.
 */
export function publicJob(
  job: JobRow & { tableName?: string | null },
  options?: { fileReadable?: boolean },
) {
  const download = fileInDate(job) && Boolean(options?.fileReadable);
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    done: job.progressDone,
    total: job.progressTotal,
    error: job.error,
    reason: jobReason(job),
    result: shownResult(job.result),
    baseId: job.baseId,
    tableId: job.tableId,
    tableName: job.tableName ?? null,
    download,
    /** When its file goes, while it can be had. */
    fileUntil: download ? (job.fileExpiresAt?.toISOString() ?? null) : null,
    retryable: jobCanRetry(job),
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
  };
}

type PublicJob = ReturnType<typeof publicJob>;

type JobReader = {
  user: { id: string; isAdmin: boolean };
  bindings: readonly Binding[];
};

/** A job with its download flag set from the reader's rights today. */
export async function presentJob(
  db: Database,
  job: JobRow & { tableName?: string | null },
  reader: JobReader,
): Promise<PublicJob> {
  if (!fileInDate(job)) return publicJob(job);
  return publicJob(job, {
    fileReadable: await jobFileReadableBy(db, job, reader),
  });
}

/** A person's jobs, with the name of the table each one is about. */
function jobsWithTable(db: Database) {
  return db
    .selectFrom("jobs")
    .leftJoin("dataTables", "dataTables.id", "jobs.tableId")
    .selectAll("jobs")
    .select("dataTables.name as tableName");
}

export async function listJobs(
  db: Database,
  reader: JobReader,
  limit: number,
  scope?: TokenScope,
): Promise<PublicJob[]> {
  if (scope?.baseIds?.length === 0) return [];
  const rows = await jobsWithTable(db)
    .where("jobs.userId", "=", reader.user.id)
    .$if(scope !== undefined, (query) =>
      query.where("jobs.baseId", "is not", null),
    )
    .$if(Boolean(scope?.baseIds), (query) =>
      query.where("jobs.baseId", "in", scope?.baseIds ?? []),
    )
    .orderBy("jobs.createdAt", "desc")
    .limit(limit)
    .execute();
  return Promise.all(rows.map((row) => presentJob(db, row, reader)));
}

/**
 * Whether a token reaches a job. A job of no base is an account's export,
 * which an administrator may have asked for someone else: no token does.
 */
function jobInScope(job: Pick<JobRow, "baseId">, scope: TokenScope): boolean {
  if (job.baseId === null) return false;
  return scope.baseIds === null || scope.baseIds.includes(job.baseId);
}

/**
 * One of the caller's jobs; someone else's reads as unknown, and so does
 * one the token it is asked with does not reach.
 */
export async function loadOwnJob(
  db: Database,
  userId: string,
  jobId: string,
  scope?: TokenScope,
): Promise<JobRow & { tableName: string | null }> {
  const row = await jobsWithTable(db)
    .where("jobs.id", "=", jobId)
    .where("jobs.userId", "=", userId)
    .executeTakeFirst();
  if (!row || (scope && !jobInScope(row, scope))) {
    throw new AppError("unknown_job");
  }
  return row;
}

/**
 * Whether its author may still have a job's file: the right that made it,
 * as it stands today. A person removed from a base does not keep what an
 * export of it wrote, and an administrator who no longer is does not keep
 * someone else's account. A base since deleted leaves no right to read.
 */
export function jobReadableBy(
  job: Pick<JobRow, "kind" | "baseId" | "tableId" | "input">,
  reader: { id: string; isAdmin: boolean },
  bindings: readonly Binding[],
): boolean {
  if (job.kind === "account_export") {
    return (
      reader.isAdmin ||
      accountExportJobInputSchema.safeParse(job.input).data?.userId ===
        reader.id
    );
  }
  if (job.baseId === null) return false;
  if (job.kind === "export_snapshot") {
    const role = roleFor(bindings, "base", job.baseId);
    return granted(role, "base.manage") && granted(role, "data.export");
  }
  return granted(
    job.tableId
      ? effectiveTableRole(bindings, job.tableId, job.baseId)
      : roleFor(bindings, "base", job.baseId),
    // An import's file holds lines of the file its author gave.
    job.kind === "import" ? "data.import" : "data.export",
  );
}

/**
 * The same, and a table's export is served only under the field and row
 * rules it was written under: a file cannot be filtered again once written.
 * A file from before the print was kept counts as written under no rule.
 */
export async function jobFileReadableBy(
  db: Database,
  job: Pick<JobRow, "kind" | "baseId" | "tableId" | "input" | "result">,
  actor: {
    user: { id: string; isAdmin: boolean };
    bindings: readonly Binding[];
  },
): Promise<boolean> {
  if (!jobReadableBy(job, actor.user, actor.bindings)) return false;
  if (job.kind !== "export") return true;
  const written = job.result?.rulesPrint;
  const today = job.tableId
    ? await readerRulesPrint(
        db,
        { userId: actor.user.id, bindings: takingOut(actor.bindings) },
        job.tableId,
      )
    : null;
  return (typeof written === "string" ? written : null) === today;
}

/**
 * Whether a failed job of each kind may be started again. `from_nothing`:
 * an export rewrites its file, a restore point keeps its file only once its
 * line is written, a copy or a restore removes the table or base it had
 * begun when it fails or is stopped, and a conversion leaves its field as it
 * was until its last step. `makes_base`: so too, and it makes a new base.
 * `where_it_says`: only where its runner noted it can be. `never`: its
 * author asks for it again.
 */
const STARTED_AGAIN: Record<
  JobKind,
  "from_nothing" | "makes_base" | "where_it_says" | "never"
> = {
  import: "where_it_says",
  export: "from_nothing",
  duplicate_table: "from_nothing",
  trash_purge: "never",
  export_snapshot: "from_nothing",
  import_snapshot: "never",
  import_airtable: "never",
  duplicate_base: "makes_base",
  restore_point: "from_nothing",
  restore_base: "makes_base",
  import_workbook: "never",
  account_export: "never",
  convert_column: "from_nothing",
};

export function jobMakesBase(job: Pick<JobRow, "kind">): boolean {
  return STARTED_AGAIN[job.kind] === "makes_base";
}

/**
 * Whether its author may put this job back on the queue. An import may,
 * once its runner noted that it can be taken up again (ADR 0149): one by
 * key from its start, one that only adds rows after the lines it had
 * kept. One that stopped as a client's database committed (ADR 0236), or
 * one from before, may have written rows it cannot tell.
 */
export function jobCanRetry(
  job: Pick<JobRow, "kind" | "status"> & Partial<Pick<JobRow, "checkpoint">>,
): boolean {
  return job.status === "failed" && beginsAgain(job);
}

function beginsAgain(
  job: Pick<JobRow, "kind"> & Partial<Pick<JobRow, "checkpoint">>,
): boolean {
  const again = STARTED_AGAIN[job.kind];
  return again === "where_it_says"
    ? job.checkpoint?.resumable === true
    : again !== "never";
}

/**
 * Puts a failed or interrupted job back on the queue, as it was asked.
 * The runner checks its author's rights again when it starts. A
 * cancelled job is not retried: its author chose to stop it.
 */
export async function retryJob(
  deps: QueueDeps,
  userId: string,
  jobId: string,
): Promise<JobRow> {
  const job = await loadOwnJob(deps.db, userId, jobId);
  if (!jobCanRetry(job)) {
    throw new AppError("job_not_retryable");
  }
  const allowed = await jobsAllowed(deps.db);
  const queued = await deps.db.transaction().execute(async (tx) => {
    await holdJobsOf(tx, userId);
    await countJobs(tx, userId, allowed);
    const row = await tx
      .updateTable("jobs")
      .set(QUEUED_AGAIN)
      .where("id", "=", job.id)
      .where("status", "=", "failed")
      .returningAll()
      .executeTakeFirst();
    // Asked twice at once: the first one queued it.
    if (!row) throw new AppError("job_not_retryable");
    await queueProductJob(tx, row, row.attempts);
    return row;
  });
  await publishJob(deps.bus, queued, deps.log);
  return queued;
}

/** A queued job stops at once; a running one at its next progress report. */
export async function cancelJob(
  deps: QueueDeps,
  userId: string,
  jobId: string,
): Promise<void> {
  await cancelJobWhere(deps, jobId, userId);
}

/** The same, for an administrator: any person's job (ADR 0042). */
export async function cancelAnyJob(
  deps: QueueDeps,
  jobId: string,
): Promise<void> {
  await cancelJobWhere(deps, jobId, null);
}

async function cancelJobWhere(
  deps: QueueDeps,
  jobId: string,
  ownerId: string | null,
): Promise<void> {
  const queued = await deps.db
    .updateTable("jobs")
    // A sealed token a job carries (Airtable) goes with the job that will
    // not run.
    .set({
      status: "cancelled",
      finishedAt: new Date(),
      input: sqlTag`input - 'token'`,
    })
    .where("id", "=", jobId)
    .$if(ownerId !== null, (query) => query.where("userId", "=", ownerId ?? ""))
    .where("status", "=", "queued")
    .returningAll()
    .executeTakeFirst();
  if (queued) {
    await publishJob(deps.bus, queued, deps.log);
    return;
  }
  const running = await deps.db
    .updateTable("jobs")
    .set({ cancelRequested: true })
    .where("id", "=", jobId)
    .$if(ownerId !== null, (query) => query.where("userId", "=", ownerId ?? ""))
    .where("status", "=", "running")
    .returning("id")
    .executeTakeFirst();
  if (!running) throw new AppError("unknown_job");
}

/**
 * A job as who operates the instance follows it: whose it is, what it does and
 * how far it got. What it read, wrote or refused is its base's, and is not
 * read here: a column of `jobs` is given by its name or not at all.
 */
type OperatedJob = {
  id: string;
  kind: JobRow["kind"];
  status: JobRow["status"];
  done: number;
  total: number | null;
  error: string | null;
  reason: ReturnType<typeof jobReason>;
  tableName: string | null;
  userName: string | null;
  createdAt: string;
};

/** Every person's jobs, newest first, for the administration. */
export async function listAllJobs(
  db: Database,
  input: {
    status?: JobRow["status"];
    limit: number;
    offset?: number;
    sort?: AdminListSort<"jobs"> | undefined;
  },
): Promise<{
  jobs: OperatedJob[];
  total: number;
}> {
  const { offset = 0, sort } = input;
  const counted = await db
    .selectFrom("jobs")
    .select((eb) => eb.fn.countAll<string>().as("value"))
    .$if(input.status !== undefined, (query) =>
      query.where("status", "=", input.status ?? "queued"),
    )
    .executeTakeFirst();
  const total = Number(counted?.value ?? 0);
  const rows = await db
    .selectFrom("jobs")
    .leftJoin("dataTables", "dataTables.id", "jobs.tableId")
    .leftJoin("users", "users.id", "jobs.userId")
    .select([
      "jobs.id",
      "jobs.kind",
      "jobs.status",
      "jobs.progressDone as done",
      "jobs.progressTotal as total",
      "jobs.error",
      "jobs.errorCode",
      "jobs.errorDetail",
      "dataTables.name as tableName",
      "users.displayName as userName",
      "jobs.createdAt",
    ])
    .$if(input.status !== undefined, (query) =>
      query.where("jobs.status", "=", input.status ?? "queued"),
    )
    .orderBy(
      listOrder(
        sort,
        {
          started: sqlTag`jobs.created_at`,
          person: sortText("users.display_name"),
          kind: sqlTag`jobs.kind::text`,
          table: sortText("data_tables.name"),
          status: sqlTag`jobs.status::text`,
        },
        sqlTag`jobs.created_at desc, jobs.id desc`,
      ),
    )
    .offset(offset)
    .limit(input.limit)
    .execute();
  return {
    total,
    jobs: rows.map(({ errorCode, errorDetail, createdAt, ...job }) => ({
      ...job,
      reason: jobReason({ errorCode, errorDetail }),
      createdAt: createdAt.toISOString(),
    })),
  };
}
