/**
 * What an instance tells its administrators about (ROADMAP #17, #25):
 * the backups an operator's script reports, and the alerts kept in step
 * with what the server finds, by a scheduled task. Each alert is shown
 * in Administration while it is open, and mailed to the administrators
 * when it opens, then once a day at most.
 */
import { isAdminOf } from "./auth/instance-roles.js";
import { statfs } from "node:fs/promises";
import {
  alertMailDue,
  dueAlerts,
  type AlertChoice,
  type AlertFacts,
  type AlertKind,
  type BackupFailure,
  type BackupOrigin,
  type DueAlert,
  unreadCode,
  trimEndRun,
  ceilingOf,
} from "@tableurdb/core";
import { readBackupSettings } from "./backups/state.js";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { ERASED_USER_ID } from "./data/erasure.js";
import { liveTable } from "./data/live.js";
import { DiskStore } from "./files/disk.js";
import type { FileStore } from "./files/index.js";
import { resolveSmtp } from "./integrations/smtp.js";
import { smtpReady } from "./mail.js";
import { alertMailBody, alertMailSubject } from "./mail-i18n.js";
import { queuePersonMail } from "./notify/person-mail.js";
import { readAccountVoices, readSettings } from "./settings.js";

const DAY_MS = 86_400_000;
/** How long a closed alert and a backup's report are kept. */
const CLOSED_ALERT_DAYS = ceilingOf("retention.closed_alerts_days");
const BACKUP_RUN_DAYS = ceilingOf("retention.backup_runs_days");

type BackupRun = {
  id: string;
  startedAt: string;
  finishedAt: string;
  succeeded: boolean;
  bytes: number | null;
  encrypted: boolean;
  name: string;
  /** Who or what started it, and why it failed when the instance knows. */
  origin: BackupOrigin;
  failure: BackupFailure | null;
};

type OpenAlert = {
  id: string;
  kind: AlertKind;
  subject: string;
  detail: Record<string, string | number | null>;
  openedAt: string;
};

/** Writes down a backup its script reports: when, how it ended, its weight. */
export async function recordBackup(
  db: Database,
  input: {
    startedAt: Date;
    succeeded: boolean;
    bytes: number | null;
    encrypted: boolean;
    name: string;
  },
  notify?: { key: import("./auth/key-ring.js").KeyRing },
): Promise<void> {
  const row = await db
    .insertInto("backupRuns")
    .values(input)
    .returning("id")
    .executeTakeFirstOrThrow();
  await tellBackup(db, row.id, notify);
}

/** Tells the channels and the heartbeats how a backup on record ended. */
export async function tellBackup(
  db: Database,
  runId: string,
  notify?: { key: import("./auth/key-ring.js").KeyRing },
): Promise<void> {
  const run = await db
    .selectFrom("backupRuns")
    .select("succeeded")
    .where("id", "=", runId)
    .executeTakeFirst();
  if (!run) return;
  const { emitInstanceEvent } = await import("./notify/dispatch.js");
  await emitInstanceEvent(db, () => undefined, {
    type: run.succeeded ? "backup.succeeded" : "backup.failed",
    subject: runId,
    fields: {},
  });
  if (notify) {
    const { pulse } = await import("./notify/pulse.js");
    await pulse(
      { db, key: notify.key, log: () => undefined },
      "backup",
      run.succeeded ? "success" : "fail",
    );
  }
}

/** The last backups reported, newest first. */
export async function listBackups(
  db: Database,
  limit: number,
): Promise<BackupRun[]> {
  const rows = await db
    .selectFrom("backupRuns")
    .selectAll()
    .orderBy("finishedAt", "desc")
    .orderBy("id", "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt.toISOString(),
    succeeded: row.succeeded,
    bytes: row.bytes === null ? null : Number(row.bytes),
    encrypted: row.encrypted,
    name: row.name,
    origin: row.origin,
    failure: row.failure,
  }));
}

/** The alerts open now, oldest first. */
export async function listOpenAlerts(db: Database): Promise<OpenAlert[]> {
  const rows = await db
    .selectFrom("instanceAlerts")
    .select(["id", "kind", "subject", "detail", "openedAt"])
    .where("closedAt", "is", null)
    .orderBy("openedAt", "asc")
    .orderBy("id", "asc")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as AlertKind,
    subject: row.subject,
    detail: row.detail,
    openedAt: row.openedAt.toISOString(),
  }));
}

export type DiskSpace = {
  usedPercent: number;
  availableBytes: number;
  totalBytes: number;
};

/** The volume a disk store is on; null for any other store, or if it cannot be read. */
export async function diskSpace(files: FileStore): Promise<DiskSpace | null> {
  if (!(files instanceof DiskStore)) return null;
  try {
    const volume = await statfs(files.root);
    if (volume.blocks <= 0 || volume.bsize <= 0) return null;
    const totalBytes = volume.blocks * volume.bsize;
    const availableBytes = volume.bavail * volume.bsize;
    return {
      usedPercent: Math.round(100 - (volume.bavail / volume.blocks) * 100),
      availableBytes,
      totalBytes,
    };
  } catch {
    // The folder is away: the storage check of Health already says so.
    return null;
  }
}

/** Percent used of the volume a disk store is on; null for any other. */
async function storagePercent(files: FileStore): Promise<number | null> {
  return (await diskSpace(files))?.usedPercent ?? null;
}

type AlertProbes = {
  db: Database;
  files: FileStore;
  /** When the certificate people are served expires; null without TLS. */
  certificateExpires: () => string | null;
  /** Sort indexes waiting for the tables' owner (ADR 0195). */
  indexesWaiting: () => Promise<number>;
};

/** What the alerts are decided from, read now. */
async function alertFacts(deps: AlertDeps, now: Date): Promise<AlertFacts> {
  const since = new Date(now.getTime() - DAY_MS);
  const [last, lastGood] = await Promise.all(
    [false, true].map((onlyGood) =>
      deps.db
        .selectFrom("backupRuns")
        .select(["finishedAt", "succeeded"])
        .$if(onlyGood, (query) => query.where("succeeded", "=", true))
        .orderBy("finishedAt", "desc")
        .orderBy("id", "desc")
        .limit(1)
        .executeTakeFirst(),
    ),
  );
  // What the last check of each watched table ran into, by source: one that
  // is away, or that refuses, starts none of the webhooks and automations
  // that wait for it. A check that reads the table again clears this.
  const checked = await deps.db
    .selectFrom("externalWatches as w")
    .innerJoin("dataTables as t", "t.id", "w.tableId")
    .innerJoin("sources as s", "s.id", "t.sourceId")
    .select([
      "s.id",
      "s.name",
      sql<string[]>`array_agg(distinct w.error_code)`.as("codes"),
    ])
    .where("w.errorCode", "is not", null)
    .where(liveTable("t"))
    .groupBy(["s.id", "s.name"])
    .orderBy("s.name", "asc")
    .execute();
  const unreadSources = checked
    .flatMap(({ id, name, codes }) => {
      const code = unreadCode(codes);
      return code ? [{ id, name, code }] : [];
    })
    .slice(0, 100);
  const count = sql<number>`count(*)::int`.as("value");
  const [jobs, deliveries, runs] = await Promise.all([
    deps.db
      .selectFrom("jobs")
      .select(count)
      .where("status", "=", "failed")
      .where("createdAt", ">", since)
      .executeTakeFirst(),
    deps.db
      .selectFrom("deliveries")
      .select(count)
      .where("status", "=", "failed")
      .where("createdAt", ">", since)
      .executeTakeFirst(),
    deps.db
      .selectFrom("automationRuns")
      .select(count)
      .where("status", "=", "failed")
      .where("finishedAt", ">", since)
      .executeTakeFirst(),
  ]);
  const expires = deps.certificateExpires();
  const { schedule, scheduledSince } = await readBackupSettings(deps.db);
  return {
    lastBackup: last ?? null,
    lastGoodBackup: lastGood ?? null,
    backupsScheduled:
      schedule && scheduledSince
        ? { since: scheduledSince, every: schedule.every }
        : null,
    storagePercent: await storagePercent(deps.files),
    certificateExpires: expires ? new Date(expires) : null,
    unreadSources,
    failures:
      (jobs?.value ?? 0) + (deliveries?.value ?? 0) + (runs?.value ?? 0),
    // Not counted is not waiting: the error is in the log, and the other
    // alerts are still decided.
    indexesWaiting: await deps.indexesWaiting().catch((error: unknown) => {
      deps.log(error, "sort indexes waiting not counted");
      return 0;
    }),
  };
}

/**
 * Brings the open alerts in step with the ones due: opens the new ones,
 * refreshes what the others say, closes those no longer due. Answers the
 * alerts whose mail is due, marked as mailed now: two processes running
 * this at once mail each alert once.
 */
async function syncAlerts(
  db: Database,
  due: readonly DueAlert[],
  now: Date,
): Promise<{ toMail: OpenAlert[]; opened: DueAlert[]; closed: OpenAlert[] }> {
  return db.transaction().execute(async (tx) => {
    // One process at a time: the comparison below must see the other's.
    await sql`select pg_advisory_xact_lock(hashtext('instance_alerts'))`.execute(
      tx,
    );
    const open = await tx
      .selectFrom("instanceAlerts")
      .select(["id", "kind", "subject", "notifiedAt"])
      .where("closedAt", "is", null)
      .execute();
    const key = (alert: { kind: string; subject: string }) =>
      `${alert.kind}\n${alert.subject}`;
    const wanted = new Map(due.map((alert) => [key(alert), alert]));
    const gone = open.filter((alert) => !wanted.has(key(alert)));
    if (gone.length > 0) {
      await tx
        .updateTable("instanceAlerts")
        .set({ closedAt: now })
        .where(
          "id",
          "in",
          gone.map((alert) => alert.id),
        )
        .execute();
    }
    const known = new Map(open.map((alert) => [key(alert), alert]));
    const toMail: OpenAlert[] = [];
    const opened: DueAlert[] = [];
    for (const alert of due) {
      const existing = known.get(key(alert));
      if (!existing) opened.push(alert);
      const mail = alertMailDue(existing?.notifiedAt ?? null, now);
      const row = existing
        ? await tx
            .updateTable("instanceAlerts")
            .set({
              detail: alert.detail,
              ...(mail ? { notifiedAt: now } : {}),
            })
            .where("id", "=", existing.id)
            .returning(["id", "openedAt"])
            .executeTakeFirstOrThrow()
        : await tx
            .insertInto("instanceAlerts")
            .values({
              kind: alert.kind,
              subject: alert.subject,
              detail: alert.detail,
              openedAt: now,
              notifiedAt: now,
            })
            .returning(["id", "openedAt"])
            .executeTakeFirstOrThrow();
      if (mail) {
        toMail.push({
          ...alert,
          id: row.id,
          openedAt: row.openedAt.toISOString(),
        });
      }
    }
    return {
      toMail,
      opened,
      closed: gone.map((alert) => ({
        id: alert.id,
        kind: alert.kind as AlertKind,
        subject: alert.subject,
        detail: {},
        openedAt: now.toISOString(),
      })),
    };
  });
}

async function notifyAlertChanges(
  db: Database,
  log: (error: unknown, message: string) => void,
  opened: readonly DueAlert[],
  closed: readonly { kind: string; subject: string }[],
): Promise<void> {
  const { emitInstanceEvent } = await import("./notify/dispatch.js");
  for (const alert of opened) {
    if (alert.kind === "source_unreachable") {
      await emitInstanceEvent(db, log, {
        type: "datasource.unreachable",
        subject: alert.subject || "source",
        fields: { code: String(alert.detail.code) },
      });
    }
    if (alert.kind === "storage_full") {
      const percent = alert.detail.percent;
      await emitInstanceEvent(db, log, {
        type: "disk.low",
        subject: "disk",
        fields: typeof percent === "number" ? { percent } : {},
      });
    }
  }
  for (const alert of closed) {
    if (alert.kind === "source_unreachable" && alert.subject) {
      await emitInstanceEvent(db, log, {
        type: "datasource.recovered",
        subject: alert.subject,
        fields: {},
      });
    }
  }
}

export type AlertDeps = AlertProbes & {
  env: Parameters<typeof resolveSmtp>[1] & { PUBLIC_URL: string };
  log: (error: unknown, message: string) => void;
};

/**
 * The active administrators who are told of this kind of alert: all of
 * them, but those who asked not to be (ROADMAP #48).
 */
/** Every active administrator, but one, as the alerts address them. */
function administrators(db: Database, exceptUserId?: string) {
  return db
    .selectFrom("users as u")
    .select(["u.id", "u.email"])
    .where(isAdminOf("u.id"))
    .where("u.disabledAt", "is", null)
    .where("u.id", "<>", ERASED_USER_ID)
    .$if(exceptUserId !== undefined, (query) =>
      query.where("u.id", "<>", exceptUserId ?? ""),
    );
}

/**
 * The administrators told of an account that locks: every other active
 * one, whose notification preferences then say how (ADR 0123).
 */
export async function lockAlertRecipients(
  db: Database,
  lockedUserId: string,
): Promise<Array<{ id: string; email: string }>> {
  return administrators(db, lockedUserId).orderBy("u.email", "asc").execute();
}

export async function alertRecipients(
  db: Database,
  kind: AlertChoice,
): Promise<Array<{ id: string; email: string }>> {
  return administrators(db)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("alertOptouts as o")
            .select("o.kind")
            .whereRef("o.userId", "=", "u.id")
            .where("o.kind", "=", kind),
        ),
      ),
    )
    .orderBy("u.email", "asc")
    .execute();
}

/** The kinds an administrator asked not to be told about. */
export async function alertOptOuts(
  db: Database,
  userId: string,
): Promise<AlertChoice[]> {
  const rows = await db
    .selectFrom("alertOptouts")
    .select("kind")
    .where("userId", "=", userId)
    .orderBy("kind", "asc")
    .execute();
  return rows.map((row) => row.kind as AlertChoice);
}

/** Tells an administrator of a kind of alert again, or no longer. */
export async function setAlertChoice(
  db: Database,
  userId: string,
  kind: AlertChoice,
  receive: boolean,
): Promise<void> {
  if (receive) {
    await db
      .deleteFrom("alertOptouts")
      .where("userId", "=", userId)
      .where("kind", "=", kind)
      .execute();
    return;
  }
  await db
    .insertInto("alertOptouts")
    .values({ userId, kind })
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

/**
 * One mail to each active administrator, naming the alerts given that
 * they did not ask to be spared; none to someone spared all of them.
 * Queued, and tried again while the relay does not take it.
 */
async function mailAlerts(
  deps: AlertDeps,
  alerts: readonly OpenAlert[],
): Promise<void> {
  const { config: smtp } = await resolveSmtp(deps.db, deps.env);
  if (!smtpReady(smtp)) return;
  const recipients = new Map<string, { theirs: OpenAlert[] }>();
  for (const kind of new Set(alerts.map((alert) => alert.kind))) {
    for (const admin of await alertRecipients(deps.db, kind)) {
      recipients.set(admin.id, {
        theirs: [
          ...(recipients.get(admin.id)?.theirs ?? []),
          ...alerts.filter((alert) => alert.kind === kind),
        ],
      });
    }
  }
  // Each in their own language (ADR 0219).
  const voiceOf = await readAccountVoices(deps.db, [...recipients.keys()]);
  const url = `${trimEndRun(deps.env.PUBLIC_URL, "/")}/admin/instance/health`;
  await queuePersonMail(
    deps.db,
    [...recipients].map(([id, { theirs }]) => {
      const voice = voiceOf(id);
      return {
        userId: id,
        subject: alertMailSubject(voice, theirs),
        text: alertMailBody(voice, theirs, url),
      };
    }),
  );
}

/**
 * The scheduled check: reads the facts, keeps the alerts in step, mails
 * what is due, and forgets what is old. Answers how many alerts are open.
 */
export async function checkAlerts(
  deps: AlertDeps,
  now: Date = new Date(),
): Promise<number> {
  const settings = await readSettings(deps.db);
  const due = dueAlerts(settings, await alertFacts(deps, now), now);
  const synced = await syncAlerts(deps.db, due, now);
  if (synced.toMail.length > 0) await mailAlerts(deps, synced.toMail);
  await notifyAlertChanges(deps.db, deps.log, synced.opened, synced.closed);
  await deps.db
    .deleteFrom("instanceAlerts")
    .where(
      "closedAt",
      "<",
      new Date(now.getTime() - CLOSED_ALERT_DAYS * DAY_MS),
    )
    .execute();
  await deps.db
    .deleteFrom("backupRuns")
    .where(
      "finishedAt",
      "<",
      new Date(now.getTime() - BACKUP_RUN_DAYS * DAY_MS),
    )
    .execute();
  return due.length;
}
