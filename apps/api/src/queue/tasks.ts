/**
 * What each task does, and when the periodic ones run. A row event fans
 * out into one job per consumer, so each consumer retries on its own and
 * a slow webhook never delays an automation.
 */
import { tellAuthorsGone } from "../authors-gone-told.js";
import { purgeAuditEvents } from "../data/audit-purge.js";
import { shipTrail } from "../integrations/trail-shipping.js";
import { checkAlerts, tellBackup } from "../alerts.js";
import { purgeSourceLoad } from "../source-load.js";
import { purgeUsageDaily, snapshotUsage } from "../usage-stats.js";
import { queueJobsReleased } from "../observability.js";
import { releaseStoppedWorkers } from "./release.js";
import {
  queueDueRestorePoints,
  settleRestorePoints,
} from "../data/restore-schedules.js";
import { runSortIndexes, sortIndexesWaiting } from "../data/sort-indexes.js";
import {
  AppError,
  automationTriggerSchema,
  type RowEvent,
  rowIdSchema,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { CronItem, Task, TaskList } from "graphile-worker";
import { type Declaration, runDeclared } from "../access/declaration.js";
import type { Bus } from "../realtime/bus.js";
import { z } from "zod";
import {
  handleAutomationEvent,
  lookAtFigures,
  purgeRuns,
  lookAtWaits,
  queueOverWaits,
  runDueSchedules,
  runQueuedAutomation,
  tellStopped,
  type AutomationDeps,
} from "../automations.js";
import type { Env } from "../env.js";
import type { FileStore } from "../files/index.js";
import { releaseAllFiles, releaseFilesOf } from "../files/release.js";
import { jobRunners } from "../job-runners.js";
import {
  enqueueSystemJob,
  purgeJobs,
  recoverJobs,
  runQueuedJob,
  type RunDeps,
} from "../jobs.js";
import {
  assignmentNotifies,
  handleAssignments,
  notify,
  purgeNotifications,
  type NotificationInput,
  type NotifyDeps,
} from "../notifications.js";
import {
  handleWebhookEvent,
  webhookDestination,
  type HookDeps,
} from "../webhooks.js";
import { purgeFormerSecrets } from "../webhook-secrets.js";
import {
  purgeDeliveries,
  runDelivery,
  runLine,
  sweepDeliveries,
  type Destinations,
} from "../outbound/deliveries.js";
import {
  addJobs,
  backupEndedPayloadSchema,
  calledSchema,
  eventPayloadSchema,
  eventsPayloadSchema,
  purgeFailedTasks,
  rowEventsPayloadSchema,
  SIGN_IN_FEED_QUEUE,
  TASKS,
  tickSchema,
  type QueuedTask,
  type TaskName,
} from "./jobs.js";
import { purgeAuthEvents } from "../auth/auth-events.js";
import { purgeExpiredSignIns } from "../auth/expired.js";
import { purgeCreationKeys } from "../public-api/creation-key.js";
import { purgeSignInFailures } from "../auth/lockout.js";
import { purgeOauthGrants } from "../oauth/flow.js";
import { sweepInactiveAccounts } from "../auth/inactivity.js";
import { purgeResetLinks } from "../auth/password-reset.js";
import { purgeSignupRequests } from "../auth/signup-requests.js";
import { purgeInvitations, purgeRowLinks } from "../data/sharing.js";
import { readGateSettings, readSettings } from "../settings.js";
import { purgeStagedUploads } from "../data/staged-uploads.js";
import { purgeStagedAttachments } from "../data/staged-attachments.js";
import { purgeLocks } from "../realtime/locks.js";
import { withPulse } from "../notify/pulse.js";
import { endRoles } from "../data/role-ends.js";
import { tellRoleEnds } from "../data/role-end-notices.js";
import {
  remindReviews,
  startReviewsAgain,
} from "../data/access-review-notices.js";
import { sweepOrphanFiles } from "../files/sweep.js";
import {
  accountWelcomePayloadSchema,
  deliverWelcome,
} from "../accounts-bulk.js";
import { eventNow } from "../sources/row-key.js";
import { settleExternalWrites } from "../sources/writes.js";
import { checkSeals, type SealDeps } from "../sources/statuses.js";
import { ensureWatches, queueWatch, runWatch } from "../sources/watch.js";
import {
  dropUnusedCopy,
  ensureSyncs,
  queueSync,
  runSync,
} from "../sources/sync.js";
import { announceRows } from "../data/announce.js";
import { liveColumn } from "../data/live.js";
import { resolveSmtp } from "../integrations/smtp.js";
import { channelDestination } from "../notify/dispatch.js";
import { digestLeaves, sendDigests } from "../notify/digest.js";
import { personMailTask } from "../notify/person-mail.js";
import {
  deliverOperatorMail,
  operatorMailPayloadSchema,
} from "../operator-mail.js";
import { feedSignIns } from "../integrations/sign-in-feed.js";
import { runScheduledReleaseCheck } from "../release-status.js";
import { transactionEvents } from "./row-events.js";
import type { WorkerGroup } from "./worker.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

type TaskDeps = {
  db: Database;
  bus: Bus;
  env: Env;
  files: FileStore;
  log: (error: unknown, message: string) => void;
  /** What a task did that the operator may want to read: an index built. */
  info?: (fields: object, message: string) => void;
  /** When the certificate people are served expires; none without TLS. */
  certificateExpires?: () => string | null;
};

/** Who takes the row events of a table: only those with work to do. */
type Consumers = {
  webhooks: boolean;
  assignments: boolean;
  automations: boolean;
};

/**
 * Which consumers the tables of some events have: an active webhook, a
 * user field that notifies, an automation switched on. Most tables have
 * none, and their writes then queue nothing more.
 */
async function consumersOf(
  db: Database,
  tableIds: readonly string[],
): Promise<Map<string, Consumers>> {
  const [hooks, people, automations] = await Promise.all([
    db
      .selectFrom("webhooks")
      .select("tableId")
      .distinct()
      .where("tableId", "in", tableIds)
      .where("active", "=", true)
      .execute(),
    db
      .selectFrom("dataColumns")
      .select(["tableId", "config"])
      .where("tableId", "in", tableIds)
      .where("fieldType", "=", "user")
      .where(liveColumn())
      .execute(),
    db
      .selectFrom("automations")
      .select("tableId")
      .distinct()
      .where("tableId", "in", tableIds)
      .where("enabled", "=", true)
      .execute(),
  ]);
  const withHooks = new Set(hooks.map((row) => row.tableId));
  const withPeople = new Set(
    people
      .filter((column) => assignmentNotifies(column.config))
      .map((column) => column.tableId),
  );
  const withAutomations = new Set(automations.map((row) => row.tableId));
  return new Map(
    tableIds.map((id) => [
      id,
      {
        webhooks: withHooks.has(id),
        assignments: withPeople.has(id),
        automations: withAutomations.has(id),
      },
    ]),
  );
}

/** The consumer jobs one event becomes, given who listens to its table. */
export function consumerTasks(
  event: RowEvent,
  consumers: Consumers | undefined,
): QueuedTask[] {
  if (!consumers) return [];
  const tasks: QueuedTask[] = [];
  if (consumers.webhooks) tasks.push(TASKS.webhooksEvent);
  // People are told of a row they were put on; automations run on a row.
  if (
    consumers.assignments &&
    event.rowId !== undefined &&
    (event.event === "insert" || event.event === "update")
  ) {
    tasks.push(TASKS.assignmentsEvent);
  }
  // An import names no row: what it wrote may end a wait all the same.
  if (
    consumers.automations &&
    (event.rowId !== undefined || event.event === "import")
  ) {
    tasks.push(TASKS.automationsEvent);
  }
  return tasks;
}

const deliveryPayloadSchema = z.object({
  deliveryId: z.uuid(),
  attempts: z.int().min(0).optional(),
});
const linePayloadSchema = z.object({ webhookId: z.uuid() });
// A webhook call carries its body's values, and no row event.
const automationRunPayloadSchema = eventPayloadSchema.partial().extend({
  automationId: z.uuid(),
  values: z.record(z.string().max(63), z.string().max(10_000)).optional(),
  // Whose reading of which figure starts it.
  watched: z
    .object({ by: z.uuid().nullable(), trigger: automationTriggerSchema })
    .optional(),
  // That figure has not been read for long.
  unread: z.literal(true).optional(),
  // Another automation's call carries its row, and no event either.
  called: calledSchema.optional(),
  // The run it goes on with, once its automation has waited.
  resumed: z.uuid().optional(),
  // Set on a run that has had to wait for a minute of its own.
  queuedAt: z.iso.datetime().optional(),
});
const productJobPayloadSchema = z.object({ jobId: z.uuid() });
const watchPayloadSchema = z.object({ tableId: z.uuid() });
/** One table's sort indexes, or every table's from the crontab. */
const sortIndexesPayloadSchema = z.object({ tableId: z.uuid().optional() });
const sealsPayloadSchema = z.object({
  tableId: z.uuid().optional(),
  rowIds: z.array(rowIdSchema).max(1_000).optional(),
});

/**
 * Hands each event of a transaction to the consumers of its table, in one
 * statement: every job exists, or none does.
 */
async function fanOut(db: Database, events: readonly RowEvent[]) {
  if (events.length === 0) return;
  const consumers = await consumersOf(db, [
    ...new Set(events.map((event) => event.tableId)),
  ]);
  const jobs: Array<{ task: QueuedTask; payload: object }> = [];
  // People are told once of the rows one write put them on.
  const assigned = new Map<string, RowEvent[]>();
  for (const event of events) {
    for (const task of consumerTasks(event, consumers.get(event.tableId))) {
      if (task === TASKS.assignmentsEvent) {
        const together = assigned.get(event.tableId);
        if (together) together.push(event);
        else assigned.set(event.tableId, [event]);
      } else {
        jobs.push({ task, payload: { event } });
      }
    }
  }
  for (const together of assigned.values()) {
    jobs.push({
      task: TASKS.assignmentsEvent,
      payload: { events: together },
    });
  }
  await addJobs(db, jobs);
}

/**
 * Runs each step in turn, whatever became of the ones before it. A step
 * that fails is logged under its name, and the task fails once every one
 * has run: what it keeps from being done is its own work alone.
 */
export async function eachStep(
  steps: Readonly<Record<string, () => Promise<unknown>>>,
  log: (error: unknown, message: string) => void,
): Promise<void> {
  const failed: string[] = [];
  for (const [name, step] of Object.entries(steps)) {
    try {
      await step();
    } catch (error) {
      log(error, `${name} failed`);
      failed.push(name);
    }
  }
  if (failed.length > 0) throw new Error(`Failed: ${failed.join(", ")}`);
}

/**
 * What the instance does for itself rather than for a base: its alerts,
 * the copy of its trails to collectors, its purges, and the mail it sends
 * of its own. A base's automations, webhooks and copies can take every
 * worker of theirs for as long as they run; these wait for none of them.
 */
export const INSTANCE_TASKS: ReadonlySet<string> = new Set<string>([
  TASKS.alerts,
  TASKS.backupEnded,
  TASKS.trailShip,
  TASKS.signInFeed,
  TASKS.jobsRecover,
  TASKS.authorsGone,
  TASKS.restoreSchedules,
  TASKS.queueRelease,
  TASKS.deliverySweep,
  TASKS.purge,
  TASKS.auditPurge,
  TASKS.trashPurge,
  TASKS.fileSweep,
  TASKS.operatorMail,
  TASKS.accountWelcome,
  TASKS.personMail,
  TASKS.notificationDigestDaily,
  TASKS.notificationDigestWeekly,
  TASKS.releaseCheck,
  TASKS.usageSnapshot,
  TASKS.sortIndexes,
]);

/** Two at once: an alert waits for no purge. */
const INSTANCE_CONCURRENCY = 2;

export function taskGroups(deps: TaskDeps): WorkerGroup[] {
  async function mailSmtp() {
    return (await resolveSmtp(deps.db, deps.env)).config;
  }
  async function notifyDeps(): Promise<NotifyDeps> {
    return {
      db: deps.db,
      bus: deps.bus,
      smtp: await mailSmtp(),
      webOrigin: deps.env.PUBLIC_URL,
      log: deps.log,
      keys: deps.env.AUTH_ENCRYPTION_KEY,
    };
  }
  async function hookDeps(): Promise<HookDeps> {
    const smtp = await mailSmtp();
    return {
      db: deps.db,
      key: deps.env.AUTH_ENCRYPTION_KEY,
      smtp,
      log: deps.log,
      notify: async (items: NotificationInput[]) =>
        notify(await notifyDeps(), items),
    };
  }
  async function destinations(): Promise<Destinations> {
    return {
      webhook: webhookDestination(await hookDeps()),
      integration: channelDestination({
        db: deps.db,
        key: deps.env.AUTH_ENCRYPTION_KEY,
        log: deps.log,
        env: deps.env,
      }),
    };
  }
  const deliveryAttempt: Task = async (payload) => {
    const { deliveryId, attempts } = deliveryPayloadSchema.parse(payload);
    await runDelivery(deps.db, await destinations(), deliveryId, attempts);
  };
  const webhookLine: Task = async (payload) => {
    const { webhookId } = linePayloadSchema.parse(payload);
    await runLine(deps.db, webhookDestination(await hookDeps()), webhookId);
  };
  const automationRun: Task = async (payload) => {
    const input = automationRunPayloadSchema.parse(payload);
    await runQueuedAutomation(await automationDeps(), input);
  };
  /** Asked each hour: a digest leaves on the one that is its own. */
  async function digest(
    period: "daily" | "weekly",
    payload: unknown,
  ): Promise<void> {
    const { defaultTimeZone } = await readGateSettings(deps.db);
    if (!digestLeaves(period, tickSchema.parse(payload), defaultTimeZone)) {
      return;
    }
    await sendDigests({ db: deps.db, env: deps.env, log: deps.log }, period);
  }
  async function automationDeps(): Promise<AutomationDeps> {
    return {
      db: deps.db,
      bus: deps.bus,
      smtp: await mailSmtp(),
      files: deps.files,
      webOrigin: deps.env.PUBLIC_URL,
      log: deps.log,
      key: deps.env.AUTH_ENCRYPTION_KEY,
      rowsFixed: deps.env,
    };
  }
  const pulseDeps = {
    db: deps.db,
    key: deps.env.AUTH_ENCRYPTION_KEY,
    log: deps.log,
  };
  const sealDeps: SealDeps = {
    db: deps.db,
    log: deps.log,
    notify: async (items) => notify(await notifyDeps(), items),
    announce: (tableId, rowIds) =>
      announceRows(
        { db: deps.db, bus: deps.bus, log: deps.log },
        tableId,
        "update",
        rowIds,
      ),
  };
  const queueDeps: RunDeps = {
    db: deps.db,
    bus: deps.bus,
    files: deps.files,
    log: deps.log,
    key: deps.env.AUTH_ENCRYPTION_KEY,
  };
  const runners = jobRunners({
    db: deps.db,
    bus: deps.bus,
    files: deps.files,
    log: deps.log,
    key: deps.env.AUTH_ENCRYPTION_KEY,
    envAttachmentMaxBytes: deps.env.ATTACHMENT_MAX_BYTES,
    rowsFixed: deps.env,
  });

  const rowEvents: Task = async (payload) => {
    const parsed = rowEventsPayloadSchema.parse(payload);
    const events =
      "events" in parsed
        ? parsed.events
        : "event" in parsed
          ? [parsed.event]
          : await transactionEvents(deps.db, parsed, parsed.depth);
    await fanOut(deps.db, events);
  };
  const consumer =
    (handle: (event: RowEvent) => Promise<void>): Task =>
    async (payload) => {
      const { event } = eventPayloadSchema.parse(payload);
      const now = await eventNow(deps.db, event);
      if (now) await handle(now);
      else {
        const gone = new AppError("source_rows_rekeyed");
        deps.log(gone, "row event not told: its table took another key");
      }
    };

  const events: TaskList = {
    [TASKS.rowEvents]: rowEvents,
    [TASKS.webhooksEvent]: consumer(async (event) =>
      handleWebhookEvent(await hookDeps(), event),
    ),
    [TASKS.deliveryAttempt]: deliveryAttempt,
    [TASKS.webhookLine]: webhookLine,
    [TASKS.assignmentsEvent]: async (payload) => {
      const { events: together } = eventsPayloadSchema.parse(payload);
      await handleAssignments(await notifyDeps(), together);
    },
    [TASKS.automationsEvent]: consumer(async (event) =>
      handleAutomationEvent(await automationDeps(), event),
    ),
    [TASKS.automationRun]: automationRun,
    [TASKS.automationSchedules]: async () => {
      const automations = await automationDeps();
      await runDueSchedules(automations);
      await queueOverWaits(automations);
    },
    [TASKS.automationWaits]: async () => {
      await lookAtWaits(await automationDeps());
    },
    [TASKS.automationFigures]: async () => {
      await lookAtFigures(await automationDeps());
    },
    [TASKS.authorsGone]: async () => {
      await tellAuthorsGone(await notifyDeps());
    },
    [TASKS.restoreSchedules]: async () => {
      await settleRestorePoints(await notifyDeps());
      await queueDueRestorePoints(deps.db);
    },
    [TASKS.jobsRecover]: async () => {
      await recoverJobs(queueDeps);
    },
    [TASKS.queueRelease]: async () => {
      const released = await releaseStoppedWorkers(deps.db);
      queueJobsReleased(released);
      if (released.stopped.length === 0) return;
      await tellStopped(await automationDeps(), released.stopped);
    },
    [TASKS.deliverySweep]: async () => {
      await sweepDeliveries(deps.db);
    },
    [TASKS.alerts]: async () => {
      await checkAlerts({
        db: deps.db,
        files: deps.files,
        env: deps.env,
        log: deps.log,
        certificateExpires: deps.certificateExpires ?? (() => null),
        indexesWaiting: () => sortIndexesWaiting(deps.db),
      });
    },
    [TASKS.backupEnded]: async (payload) => {
      const { runId } = backupEndedPayloadSchema.parse(payload);
      await tellBackup(deps.db, runId, { key: deps.env.AUTH_ENCRYPTION_KEY });
    },
    [TASKS.notificationDigestDaily]: (payload) => digest("daily", payload),
    [TASKS.notificationDigestWeekly]: (payload) => digest("weekly", payload),
    [TASKS.trailShip]: async () => {
      await shipTrail({
        db: deps.db,
        key: deps.env.AUTH_ENCRYPTION_KEY,
        env: deps.env,
      });
    },
    [TASKS.signInFeed]: async () => {
      await feedSignIns({
        db: deps.db,
        key: deps.env.AUTH_ENCRYPTION_KEY,
        env: deps.env,
      });
    },
    [TASKS.auditPurge]: () =>
      withPulse(pulseDeps, "audit_purge", async () => {
        const { auditRetentionDays } = await readSettings(deps.db);
        await purgeAuditEvents(deps.db, auditRetentionDays);
      }),
    [TASKS.purge]: () =>
      withPulse(pulseDeps, "purge", async () => {
        const settings = await readSettings(deps.db);
        await eachStep(
          {
            "purge of deliveries": () => purgeDeliveries(deps.db),
            "purge of former signing secrets": () =>
              purgeFormerSecrets(deps.db),
            "purge of the sign-in trail": () =>
              purgeAuthEvents(deps.db, settings.authRetentionDays),
            "purge of reset links": () => purgeResetLinks(deps.db),
            "purge of sign-ups": () => purgeSignupRequests(deps.db),
            "purge of invitations": () => purgeInvitations(deps.db),
            "purge of row links": () => purgeRowLinks(deps.db),
            "purge of expired sign-ins": () => purgeExpiredSignIns(deps.db),
            "purge of creation keys": () => purgeCreationKeys(deps.db),
            "purge of sign-in failures": () =>
              purgeSignInFailures(deps.db, settings),
            "purge of application grants": () => purgeOauthGrants(deps.db),
            "sweep of inactive accounts": () =>
              sweepInactiveAccounts({
                db: deps.db,
                env: deps.env,
                log: { error: (object, message) => deps.log(object, message) },
              }),
            // Roles whose end has come (ADR 0146): the database tells open
            // pages to ask again. Then those whose end comes within the
            // week (ADR 0148), told once.
            "end of roles": () => endRoles(deps.db),
            "notice of roles that end": async () =>
              tellRoleEnds(await notifyDeps()),
            // Reviews of who has access that start again by themselves
            // (ADR 0235), before the reminders: one that starts so near its
            // last day is told once.
            "access reviews that start again": async () =>
              startReviewsAgain(await notifyDeps()),
            // Reviews of who has access whose last day comes within three
            // days (ADR 0150), told again once.
            "reminder of access reviews": async () =>
              remindReviews(await notifyDeps()),
            "purge of notifications": () => purgeNotifications(deps.db),
            "purge of automation runs": () => purgeRuns(deps.db),
            "purge of jobs": () =>
              purgeJobs({ db: deps.db, files: deps.files, log: deps.log }),
            "purge of failed tasks": () => purgeFailedTasks(deps.db),
            "purge of locks": () => purgeLocks(deps.db),
            "purge of staged uploads": () =>
              purgeStagedUploads(deps.db, deps.files, (error) => {
                deps.log(error, "staged upload delete failed");
              }),
            "purge of staged attachments": () =>
              purgeStagedAttachments(deps.db, deps.files, (error) => {
                deps.log(error, "staged attachment delete failed");
              }),
          },
          deps.log,
        );
      }),
    [TASKS.fileRelease]: async (payload) => {
      const tableId =
        typeof payload === "object" && payload !== null && "tableId" in payload
          ? String(payload.tableId)
          : null;
      if (tableId) await releaseFilesOf(deps.db, tableId);
      else await releaseAllFiles(deps.db, deps.log);
    },
    [TASKS.fileSweep]: () =>
      withPulse(pulseDeps, "file_sweep", async () => {
        const { kept } = await sweepOrphanFiles(deps, {
          onError: (_key, error) => {
            deps.log(error, "orphan file delete failed");
          },
        });
        if (kept?.shared) {
          deps.log(
            new Error("Another database signed the file store"),
            "the file store is shared: no orphan file is deleted",
          );
        }
      }),
    [TASKS.externalSettle]: async () => {
      await settleExternalWrites(deps.db, deps.log);
    },
    [TASKS.externalWatch]: async (payload) => {
      const { tableId } = watchPayloadSchema.parse(payload);
      const next = await runWatch({ ...deps, seals: sealDeps }, tableId);
      // Each check queues the next one; the table's key keeps one queued.
      if (next !== null) await queueWatch(deps.db, tableId, next);
    },
    [TASKS.externalWatches]: async () => {
      await ensureWatches(deps.db);
    },
    [TASKS.externalSync]: async (payload) => {
      const { tableId } = watchPayloadSchema.parse(payload);
      const next = await runSync({ ...deps, seals: sealDeps }, tableId);
      if (next !== null) await queueSync(deps.db, tableId, next);
    },
    [TASKS.externalSyncs]: async () => {
      await ensureSyncs(deps.db);
    },
    [TASKS.externalSyncDrop]: async (payload) => {
      const { tableId } = watchPayloadSchema.parse(payload);
      await dropUnusedCopy(deps.db, tableId);
    },
    [TASKS.externalSeals]: async (payload) => {
      const { tableId, rowIds } = sealsPayloadSchema.parse(payload ?? {});
      await checkSeals(
        sealDeps,
        tableId && rowIds ? { tableId, rowIds } : undefined,
      );
    },
    [TASKS.trashPurge]: async () => {
      // The purge itself is a product job: it is logged like the others,
      // and its monitor hears how it ended, not that it was queued.
      await enqueueSystemJob(queueDeps, "trash_purge", { due: true }, HOUR_MS);
    },
    [TASKS.sortIndexes]: async (payload) => {
      const { tableId } = sortIndexesPayloadSchema.parse(payload ?? {});
      await runSortIndexes(deps.db, tableId, deps.log, deps.info);
    },
    [TASKS.releaseCheck]: async () => {
      await runScheduledReleaseCheck(deps.db, { log: deps.log });
    },
    [TASKS.usageSnapshot]: async () => {
      await snapshotUsage(deps.db);
      await purgeUsageDaily(deps.db);
      await purgeSourceLoad(deps.db);
    },
    [TASKS.operatorMail]: async (payload) => {
      const parsed = operatorMailPayloadSchema.parse(payload);
      await deliverOperatorMail(
        { db: deps.db, smtp: await mailSmtp() },
        parsed,
      );
    },
    [TASKS.accountWelcome]: async (payload) => {
      await deliverWelcome(
        {
          db: deps.db,
          env: deps.env,
          log: { error: (object, message) => deps.log(object, message) },
        },
        accountWelcomePayloadSchema.parse(payload),
      );
    },
    [TASKS.personMail]: personMailTask(async () => ({
      db: deps.db,
      smtp: await mailSmtp(),
      log: deps.log,
    })),
  };
  const jobs: TaskList = {
    [TASKS.productJob]: async (payload, helpers) => {
      const { jobId } = productJobPayloadSchema.parse(payload);
      await runQueuedJob(queueDeps, jobId, runners, helpers.abortSignal);
    },
    // As long as an import made by hand: the same few workers take both.
    [TASKS.automationImport]: automationRun,
  };

  // Run often: one missed is the next one's.
  const often = { maxAttempts: 1, backfillPeriod: 0 };
  // Run once a day or a week: one missed while the instance was down, as
  // each is on a machine turned off at that hour, runs once it starts.
  const daily = { maxAttempts: 1, backfillPeriod: DAY_MS };
  const weekly = { maxAttempts: 1, backfillPeriod: 6 * DAY_MS };
  const schedules: CronItem[] = [
    {
      task: TASKS.automationSchedules,
      match: "* * * * *",
      options: often,
      identifier: "automation_schedules",
    },
    {
      // One at a time: a client's database slow to answer holds one worker.
      task: TASKS.automationWaits,
      match: "* * * * *",
      options: { ...often, queueName: TASKS.automationWaits },
      identifier: "automation_waits",
    },
    {
      task: TASKS.automationFigures,
      match: "* * * * *",
      options: { ...often, queueName: TASKS.automationFigures },
      identifier: "automation_figures",
    },
    {
      task: TASKS.authorsGone,
      match: "41 * * * *",
      options: { ...often, queueName: TASKS.authorsGone },
      identifier: "authors_gone",
    },
    {
      task: TASKS.restoreSchedules,
      match: "* * * * *",
      options: often,
      identifier: "restore_schedules",
    },
    {
      task: TASKS.jobsRecover,
      match: "* * * * *",
      options: often,
      identifier: "jobs_recover",
    },
    {
      task: TASKS.queueRelease,
      match: "* * * * *",
      options: often,
      identifier: "queue_release",
    },
    {
      task: TASKS.deliverySweep,
      match: "*/10 * * * *",
      options: often,
      identifier: "delivery_sweep",
    },
    {
      task: TASKS.purge,
      match: "17 * * * *",
      options: often,
      identifier: "purge",
    },
    {
      // The change trail, once it is kept for a time (ADR 0069): at
      // night, once a day, so the trail says so once a day at most.
      task: TASKS.auditPurge,
      match: "23 3 * * *",
      options: daily,
      identifier: "audit_purge",
    },
    {
      // What administrators are told about: late backups, storage,
      // the certificate, sources, failures (ROADMAP #25).
      task: TASKS.alerts,
      match: "*/10 * * * *",
      options: often,
      identifier: "alerts",
    },
    {
      // Writes to client tables a crash or a lost connection left open.
      task: TASKS.externalSettle,
      match: "* * * * *",
      options: often,
      identifier: "external_settle",
    },
    {
      // Changes made elsewhere in client tables: a check per table,
      // after a restart or a check that failed.
      task: TASKS.externalWatches,
      match: "* * * * *",
      options: often,
      identifier: "external_watches",
    },
    {
      // Synced client tables (ADR 0034): a refresh queued per table,
      // after a restart or a failure; orphaned copies dropped.
      task: TASKS.externalSyncs,
      match: "* * * * *",
      options: often,
      identifier: "external_syncs",
    },
    {
      // Sealed client rows compared with their fingerprint (ADR 0033).
      task: TASKS.externalSeals,
      match: "*/5 * * * *",
      options: often,
      identifier: "external_seals",
    },
    {
      task: TASKS.fileRelease,
      match: "15 4 * * *",
      options: daily,
      identifier: "file_release",
    },
    {
      task: TASKS.fileSweep,
      match: "45 4 * * *",
      options: daily,
      identifier: "file_sweep",
    },
    {
      task: TASKS.trashPurge,
      match: "30 3 * * *",
      options: daily,
      identifier: "trash_purge",
    },
    {
      // Every table's sort indexes, once an hour: those of views a copy,
      // a restore or a field's conversion changed without a word (ADR 0195).
      task: TASKS.sortIndexes,
      match: "40 * * * *",
      options: often,
      identifier: "sort_indexes",
    },
    {
      // The change trail's copy at the collectors (ADR 0120): a
      // minute behind at most, and nothing while it is off.
      task: TASKS.trailShip,
      match: "* * * * *",
      options: often,
      identifier: "trail_ship",
    },
    {
      // The sign-in trail's events at each collector (ADR 0175): asked by
      // each event as well, a minute behind at most when that ask is lost.
      task: TASKS.signInFeed,
      match: "* * * * *",
      options: { ...often, queueName: SIGN_IN_FEED_QUEUE },
      identifier: "sign_in_feed",
    },
    {
      // Opt-in GitHub release check (ADR 0048); no-op while off.
      task: TASKS.releaseCheck,
      match: "12 5 * * *",
      options: daily,
      identifier: "release_check",
    },
    {
      // Usage trend and source-load retention (ROADMAP #40, #41).
      task: TASKS.usageSnapshot,
      match: "5 4 * * *",
      options: daily,
      identifier: "usage_snapshot",
    },
    {
      // Person notification digests (ADR 0123): asked each hour, and sent
      // on the one that is the morning where the instance is (ADR 0273).
      task: TASKS.notificationDigestDaily,
      match: "10 * * * *",
      options: daily,
      identifier: "notification_digest_daily",
    },
    {
      task: TASKS.notificationDigestWeekly,
      // Monday begins on Sunday east of UTC.
      match: "15 * * * 0-1",
      options: weekly,
      identifier: "notification_digest_weekly",
    },
  ];
  // The instance's own work runs in a lane of its own: no base's
  // automations, webhooks or copies can fill it.
  const inLane = (instance: boolean) => ({
    tasks: declaredTasks(
      Object.fromEntries(
        Object.entries(events).filter(
          ([name]) => INSTANCE_TASKS.has(name) === instance,
        ),
      ),
      deps.log,
    ),
    cron: schedules.filter(
      (item) => INSTANCE_TASKS.has(item.task) === instance,
    ),
  });
  return [
    { ...inLane(false), concurrency: deps.env.WORKER_CONCURRENCY },
    { ...inLane(true), concurrency: INSTANCE_CONCURRENCY },
    {
      tasks: declaredTasks(jobs, deps.log),
      concurrency: deps.env.JOB_CONCURRENCY,
    },
  ];
}

/** An automation's run, whichever workers take it. */
export const AUTOMATION_RUN_ASKS = {
  asks: ["rows.write"],
  also: [
    "rows.read",
    "rows.delete",
    "data.import",
    "data.export",
    // It calls another (ADR 0249).
    "automations.manage",
  ],
} as const satisfies Declaration;

/**
 * What each task asks, of whose name it works in: a webhook's or an
 * automation's author, the readers a notification goes to. A task the
 * instance does for itself names that exception.
 */
export const TASK_ASKS: Record<TaskName, Declaration> = {
  row_events: { exception: "instance" },
  webhooks_event: { asks: ["rows.read", "data.export"] },
  // A webhook's is held to what its maker may read as it leaves.
  delivery_attempt: {
    exception: "instance",
    also: ["rows.read", "data.export"],
  },
  webhook_line: { asks: ["rows.read", "data.export"] },
  assignments_event: { filters: ["rows.read"] },
  // What one that takes values out waits for is read as its author exports.
  automations_event: {
    exception: "instance",
    also: ["rows.write", "data.export"],
  },
  automation_run: AUTOMATION_RUN_ASKS,
  automation_import: AUTOMATION_RUN_ASKS,
  product_job: { exception: "instance" },
  automation_schedules: { exception: "instance" },
  // The conditions runs wait for are read as those they act as.
  automation_waits: {
    exception: "instance",
    also: ["rows.write", "data.export"],
  },
  // A figure is read as its automation's author reads the rows.
  automation_figures: {
    exception: "instance",
    also: ["rows.write", "data.export"],
  },
  authors_gone: { exception: "instance" },
  restore_schedules: { exception: "instance" },
  jobs_recover: { exception: "instance" },
  queue_release: { exception: "instance" },
  delivery_sweep: { exception: "instance" },
  purge: { exception: "instance" },
  alerts: { exception: "instance" },
  backup_ended: { exception: "instance" },
  audit_purge: { exception: "instance" },
  trash_purge: { exception: "instance" },
  file_sweep: { exception: "instance" },
  file_release: { exception: "instance" },
  external_settle: { exception: "instance" },
  external_watch: { exception: "instance" },
  external_watches: { exception: "instance" },
  external_seals: { exception: "instance" },
  external_sync: { exception: "instance" },
  external_syncs: { exception: "instance" },
  external_sync_drop: { exception: "instance" },
  release_check: { exception: "instance" },
  operator_mail: { exception: "instance" },
  trail_ship: { exception: "instance" },
  sign_in_feed: { exception: "instance" },
  account_welcome: { exception: "instance" },
  person_mail: { exception: "instance" },
  usage_snapshot: { exception: "instance" },
  sort_indexes: { exception: "instance" },
  notification_digest_daily: { filters: ["rows.read"] },
  notification_digest_weekly: { filters: ["rows.read"] },
};

/** Each task run under what it declares (`access/declaration.ts`). */
function declaredTasks(
  tasks: TaskList,
  log: (error: unknown, message: string) => void,
): TaskList {
  return Object.fromEntries(
    Object.entries(tasks).flatMap(([name, task]) =>
      task === undefined
        ? []
        : [
            [
              name,
              ((payload, helpers) =>
                runDeclared(
                  `task.${name}`,
                  TASK_ASKS[name as TaskName],
                  () => task(payload, helpers),
                  (message) => log(new Error(message), "undeclared permission"),
                )) satisfies Task,
            ],
          ],
    ),
  );
}
