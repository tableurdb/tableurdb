/**
 * Background work runs on graphile-worker, in TableurDB's PostgreSQL
 * (ADR 0008). A job is added with SQL, so it can join the transaction of
 * the write that causes it: the job exists if and only if the write
 * committed.
 */
import {
  ceilingOf,
  rowEventSchema,
  rowIdSchema,
  type RowEvent,
  zonedInstantSchema,
} from "@tableurdb/core";
import type { Executor } from "@tableurdb/db";
import { sql } from "kysely";
import { z } from "zod";

/** Every task the workers run, by identifier. */
export const TASKS = {
  /** The row events of one committed transaction. */
  rowEvents: "row_events",
  /** One row event for the webhooks of its table. */
  webhooksEvent: "webhooks_event",
  /** One attempt of one delivery of the journal (ADR 0125). */
  deliveryAttempt: "delivery_attempt",
  /** What stands in the line of one webhook, one after the other (ADR 0283). */
  webhookLine: "webhook_line",
  /** One row event for people newly put in a user field. */
  assignmentsEvent: "assignments_event",
  /** One row event for the automations of its table. */
  automationsEvent: "automations_event",
  /** One run of one automation, at most once. */
  automationRun: "automation_run",
  /** A run that imports a file: among the imports, not the webhooks. */
  automationImport: "automation_import",
  /** One import, export, copy, or snapshot that a person follows. */
  productJob: "product_job",
  /** Periodic work, from the crontab. */
  automationSchedules: "automation_schedules",
  /** The conditions that runs wait for, read again (ADR 0285). */
  automationWaits: "automation_waits",
  /** The figures automations watch, read again (ADR 0305). */
  automationFigures: "automation_figures",
  /** Whose author is gone, told to whoever may take it over (ADR 0290). */
  authorsGone: "authors_gone",
  /** The restore points bases make by themselves (ADR 0263). */
  restoreSchedules: "restore_schedules",
  jobsRecover: "jobs_recover",
  /** The jobs of workers whose process stopped, released (ADR 0170). */
  queueRelease: "queue_release",
  deliverySweep: "delivery_sweep",
  purge: "purge",
  /** The alerts kept in step with what the instance finds. */
  alerts: "alerts",
  /** A backup the instance made has ended: whoever asked is told (ADR 0197). */
  backupEnded: "backup_ended",
  /** The change trail's events older than it is kept for. */
  auditPurge: "audit_purge",
  trashPurge: "trash_purge",
  fileSweep: "file_sweep",
  /** Files no cell names, released; those released long ago, deleted (ADR 0136). */
  fileRelease: "file_release",
  /** Reads rows of writes to client tables again, to settle them. */
  externalSettle: "external_settle",
  /** One check of one client table for changes made elsewhere. */
  externalWatch: "external_watch",
  /** Every watched client table has a check queued. */
  externalWatches: "external_watches",
  /** Compares sealed client rows with their fingerprint (ADR 0033). */
  externalSeals: "external_seals",
  /** One refresh of one synced client table (ADR 0034). */
  externalSync: "external_sync",
  /** Every synced client table has a refresh queued. */
  externalSyncs: "external_syncs",
  /** Drops the copy of a table read live again, once reads on it ended. */
  externalSyncDrop: "external_sync_drop",
  /** Opt-in check for a newer GitHub Release (ADR 0048). */
  releaseCheck: "release_check",
  /** One administrator notice to a frozen list of accounts (ADR 0052). */
  operatorMail: "operator_mail",
  /** The sign-in trail's events not sent yet, to each collector (ADR 0175). */
  signInFeed: "sign_in_feed",
  /** The change trail's fingerprints not sent yet, to the collectors (ADR 0120). */
  trailShip: "trail_ship",
  /** The first link of one account a file of people added, mailed. */
  accountWelcome: "account_welcome",
  /** One mail to one account that nobody waits for at a screen (ADR 0220). */
  personMail: "person_mail",
  /** The indexes the views' sorts are read by, in step with them (ADR 0195). */
  sortIndexes: "sort_indexes",
  /** Daily usage snapshot and load-bucket purge (ROADMAP #40, #41). */
  usageSnapshot: "usage_snapshot",
  /** Daily person-notification digests (ADR 0123). */
  notificationDigestDaily: "notification_digest_daily",
  /** Weekly person-notification digests (ADR 0123). */
  notificationDigestWeekly: "notification_digest_weekly",
} as const;

export type TaskName = (typeof TASKS)[keyof typeof TASKS];

/**
 * How many times each task a request queues is tried, in one place: a task
 * that is not here cannot be queued (the queue would try it 25 times over
 * four days). The crontab's own runs are tried once, the next run being
 * the retry (`often`, `daily`, `weekly` in `tasks.ts`).
 */
export const TASK_ATTEMPTS = {
  // Once: what it did may have left the instance already (a mail sent, an
  // address called), or a person follows it and starts it again.
  [TASKS.automationRun]: 1,
  [TASKS.automationImport]: 1,
  [TASKS.productJob]: 1,
  // Once: the next run, from the crontab, does what this one did not.
  [TASKS.signInFeed]: 1,
  [TASKS.externalWatch]: 1,
  [TASKS.externalSync]: 1,
  [TASKS.externalSettle]: 1,
  // A few times: a mail, a call, or work done again whole.
  [TASKS.deliveryAttempt]: 3,
  [TASKS.webhookLine]: 3,
  [TASKS.operatorMail]: 3,
  [TASKS.accountWelcome]: 3,
  [TASKS.backupEnded]: 3,
  [TASKS.externalSeals]: 3,
  [TASKS.externalSyncDrop]: 3,
  [TASKS.fileRelease]: 3,
  [TASKS.sortIndexes]: 3,
  // Until the relay takes it, for some three and a half hours: each wait
  // is longer than the last (3 s, 7 s, 20 s … 50 min, 2 h 15).
  [TASKS.personMail]: 10,
  // An event handed to one kind of the table's consumers.
  [TASKS.webhooksEvent]: 5,
  [TASKS.assignmentsEvent]: 5,
  [TASKS.automationsEvent]: 5,
  // A transaction's events: lost, every consumer misses them.
  [TASKS.rowEvents]: 10,
} as const satisfies Partial<Record<TaskName, number>>;

/** A task a request may queue: one whose attempts are set above. */
export type QueuedTask = keyof typeof TASK_ATTEMPTS;

/**
 * Tasks that take a worker only when nothing else of their lane waits. A
 * relay that answers nothing holds each mail ten seconds, and a thousand
 * of them would keep the instance's alerts and purges waiting for hours.
 * The files automations follow are due together, on the hour, and would
 * keep someone's import or export waiting until the last of them is read.
 */
const AFTER_ITS_LANE: ReadonlySet<QueuedTask> = new Set([
  TASKS.personMail,
  TASKS.automationImport,
]);

/** The database, or an open transaction the job joins. */
export type SqlExecutor = Executor;

/**
 * The queue the collectors' runs take, asked by an event or every minute:
 * one at a time, so that two runs never send the same event together.
 */
export const SIGN_IN_FEED_QUEUE = "sign_in_feed";

type AddJobOptions = {
  runAt?: Date;
  /** Replaces a queued job with the same key instead of adding a second. */
  jobKey?: string;
  jobKeyMode?: "replace" | "preserve_run_at" | "unsafe_dedupe";
  /** The jobs of one named queue run one at a time. */
  queueName?: string;
  /** Takes a worker only when nothing else of its lane waits. */
  afterItsLane?: boolean;
};

export async function addJob(
  executor: SqlExecutor,
  task: QueuedTask,
  payload: unknown,
  options: AddJobOptions = {},
): Promise<void> {
  await sql`
    select graphile_worker.add_job(
      identifier => ${task}::text,
      payload => ${JSON.stringify(payload)}::json,
      run_at => ${options.runAt?.toISOString() ?? null}::timestamptz,
      max_attempts => ${TASK_ATTEMPTS[task]}::integer,
      job_key => ${options.jobKey ?? null}::text,
      job_key_mode => ${options.jobKeyMode ?? "replace"}::text,
      queue_name => ${options.queueName ?? null}::text,
      priority => ${options.afterItsLane || AFTER_ITS_LANE.has(task) ? 1 : null}::integer
    )
  `.execute(executor);
}

/**
 * Adds many jobs in one statement: they exist together, or not at all.
 * Nothing is added, and nothing is asked of the database, for an empty list.
 */
export async function addJobs(
  executor: SqlExecutor,
  jobs: ReadonlyArray<{
    task: QueuedTask;
    payload: unknown;
    runAt?: Date;
    /** Takes the place of the one that has this key, if it has not begun. */
    jobKey?: string;
  }>,
): Promise<void> {
  if (jobs.length === 0) return;
  const specs = JSON.stringify(
    jobs.map((job) => ({
      identifier: job.task,
      payload: job.payload,
      max_attempts: TASK_ATTEMPTS[job.task],
      ...(job.runAt ? { run_at: job.runAt.toISOString() } : {}),
      ...(job.jobKey ? { job_key: job.jobKey } : {}),
      ...(AFTER_ITS_LANE.has(job.task) ? { priority: 1 } : {}),
    })),
  );
  await sql`
    select count(*) from graphile_worker.add_jobs(
      array(
        select json_populate_record(null::graphile_worker.job_spec, spec)
        from json_array_elements(${specs}::json) as spec
      )
    )
  `.execute(executor);
}

/** A run another automation asked for: about which row, and how deep. */
export const calledSchema = z.object({
  rowId: rowIdSchema,
  key: rowEventSchema.shape.key,
  depth: z.int().min(0),
  triggeredBy: z.uuid().optional(),
});

/**
 * The row events of a transaction come from its audit entries; an import
 * or another bulk write sends one event of its own instead.
 */
export const rowEventsPayloadSchema = z.union([
  z.object({
    xact: z.string().regex(/^\d{1,20}$/),
    // When it began. A job queued by a version before this has none.
    at: zonedInstantSchema.optional(),
    depth: z.int().min(0).max(10).default(0),
  }),
  z.object({ event: rowEventSchema }),
  // The rows one write changed on a client's table, which has no
  // transaction of the instance's to read them from.
  z.object({ events: z.array(rowEventSchema).min(1) }),
]);

/**
 * Queues the row events of the current transaction. Call it inside the
 * write's transaction, after the writes; the task reads them once the
 * transaction committed. A transaction is named by its number and by when
 * it began, as its audit entries are: a cluster a database is restored
 * into counts its transactions again, over the numbers the entries and
 * the jobs it was given already have.
 */
export async function queueTransactionEvents(
  executor: SqlExecutor,
  depth: number,
): Promise<void> {
  // One job per transaction, however many rows it wrote.
  await sql`
    select graphile_worker.add_job(
      identifier => ${TASKS.rowEvents}::text,
      payload => json_build_object(
        'xact', pg_current_xact_id()::text,
        'at', now(),
        'depth', ${depth}::integer
      ),
      max_attempts => ${TASK_ATTEMPTS[TASKS.rowEvents]}::integer,
      job_key => 'row_events:' || pg_current_xact_id()::text
        || ':' || extract(epoch from now())::text,
      job_key_mode => 'unsafe_dedupe'
    )
  `.execute(executor);
}

/** When the crontab meant a run, one caught up included. */
export const tickSchema = z
  .object({ _cron: z.object({ ts: z.coerce.date() }) })
  .transform(({ _cron }) => _cron.ts);

export const backupEndedPayloadSchema = z.object({ runId: z.uuid() });

export const eventPayloadSchema = z.object({ event: rowEventSchema });

/**
 * What one write did to the rows of one table, for whoever is told once of
 * all of it. A job queued by a version before this holds one event.
 */
export const eventsPayloadSchema = z.union([
  z.object({ events: z.array(rowEventSchema).min(1) }),
  eventPayloadSchema.transform(({ event }) => ({ events: [event] })),
]);

/**
 * One event that stands for many writes, such as an import. Each batch
 * replaces the queued event with its running total, in the batch's own
 * transaction, and the delay lets the next batch replace it again: the
 * event goes out once, with what committed.
 */
export type SummaryEvent = {
  event: RowEvent;
  /** Shared by every batch of the same operation. */
  key: string;
  delayMs: number;
};

export async function queueSummaryEvent(
  executor: SqlExecutor,
  summary: SummaryEvent,
): Promise<void> {
  await addJob(
    executor,
    TASKS.rowEvents,
    { event: { ...summary.event, at: new Date().toISOString() } },
    {
      runAt: new Date(Date.now() + summary.delayMs),
      jobKey: `summary:${summary.key}`,
      jobKeyMode: "replace",
    },
  );
}

const FAILED_TASK_DAYS = ceilingOf("retention.failed_tasks_days");

/**
 * A task that failed for good stays in the queue's table with its payload,
 * which may name a person: a welcome's address, a sign-in on its way to a
 * collector, a row's values. It is kept as long as a delivery is, then
 * goes. The library moves a task's next run past each failed attempt: for
 * one that failed for good, that is when it last failed, a few hours at
 * most after.
 */
export async function purgeFailedTasks(db: Executor): Promise<number> {
  const { rows } = await sql<{ gone: number }>`
    with gone as (
      delete from graphile_worker._private_jobs
       where attempts >= max_attempts and locked_at is null
         and run_at < now() - make_interval(days => ${FAILED_TASK_DAYS})
      returning 1
    )
    select count(*)::int as gone from gone
  `.execute(db);
  return rows[0]?.gone ?? 0;
}

/**
 * At an account's erasure: the tasks that failed for good and name it, by
 * its id or its address, go at once. One still to run is left to run.
 */
export async function dropFailedTasksOf(
  db: Executor,
  account: { id: string; email: string },
): Promise<void> {
  await sql`
    delete from graphile_worker._private_jobs
     where attempts >= max_attempts and locked_at is null
       and (strpos(lower(payload::text), lower(${account.id})) > 0
         or strpos(lower(payload::text), lower(${account.email})) > 0)
  `.execute(db);
}
