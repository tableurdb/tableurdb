/**
 * What the backup service and Administration say to each other through the
 * database (ADR 0197): the service, that it is up and what it does; an
 * administrator, that a backup is wanted now.
 */
import {
  AppError,
  backupServiceIsUp,
  nextBackup,
  parseInstanceSettings,
  type BackupFailure,
  type BackupOrigin,
  type BackupSchedule,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { addJob, TASKS } from "../queue/jobs.js";

/** Why the service could make no backup now, before it tries. */
type BackupTrouble = "folder" | "sign_in";

/** What the service finds around it each time it looks. */
export type ServiceFindings = {
  freeBytes: number | null;
  trouble: BackupTrouble | null;
  filesElsewhere: boolean;
  fixedRecipient: string | null;
  fixedKeepDays: number | null;
};

export type BackupSettings = {
  /** Null: none but those asked for. */
  schedule: BackupSchedule | null;
  /** Since when it is set so: it owes nothing for the nights before. */
  scheduledSince: Date | null;
  keepDays: number;
  recipient: string | null;
};

/** What Administration says of the backups the instance makes. */
export async function readBackupSettings(
  db: Database,
): Promise<BackupSettings> {
  const rows = await db
    .selectFrom("instanceSettings")
    .select(["key", "value", "updatedAt"])
    .where("key", "in", ["backupSchedule", "backupKeepDays", "backupRecipient"])
    .execute();
  const settings = parseInstanceSettings(
    Object.fromEntries(rows.map((row) => [row.key, row.value])),
  );
  const set = rows.find((row) => row.key === "backupSchedule")?.updatedAt;
  return {
    schedule: settings.backupSchedule,
    scheduledSince: settings.backupSchedule && set ? set : null,
    keepDays: settings.backupKeepDays,
    recipient: settings.backupRecipient,
  };
}

/** When the next scheduled backup is due; null without a schedule. */
export async function nextScheduled(
  db: Database,
  { schedule, scheduledSince }: BackupSettings,
): Promise<Date | null> {
  if (!schedule || !scheduledSince) return null;
  return nextBackup(schedule, {
    setAt: scheduledSince,
    lastStartedAt: await lastStarted(db),
  });
}

/**
 * The service is up, and makes no backup at this moment. Answers who asked
 * for one, if somebody did.
 */
export async function reportIn(
  db: Database,
  findings: ServiceFindings,
  now: Date,
): Promise<{ by: string | null } | null> {
  const row = await db
    .updateTable("backupService")
    .set({ ...findings, seenAt: now, runningSince: null })
    .returning(["askedAt", "askedBy"])
    .executeTakeFirstOrThrow();
  return row.askedAt ? { by: row.askedBy } : null;
}

/** A sign of life, while a backup takes longer than the service's silence. */
export async function stillThere(db: Database, now: Date): Promise<void> {
  await db.updateTable("backupService").set({ seenAt: now }).execute();
}

/** A backup begins; the request it answers, if one waited, is taken. */
export async function beginBackup(db: Database, at: Date): Promise<void> {
  await db
    .updateTable("backupService")
    .set({ runningSince: at, askedAt: null })
    .execute();
}

/** The backup that had begun when the service was last heard, and for whom. */
export async function underWay(
  db: Database,
): Promise<{ startedAt: Date; askedBy: string | null } | null> {
  const row = await db
    .selectFrom("backupService")
    .select(["runningSince", "askedBy"])
    .executeTakeFirst();
  return row?.runningSince
    ? { startedAt: row.runningSince, askedBy: row.askedBy }
    : null;
}

/** When the last backup the service made was started; null when none was. */
async function lastStarted(db: Database): Promise<Date | null> {
  const row = await db
    .selectFrom("backupRuns")
    .select("startedAt")
    .where("origin", "in", ["schedule", "person"])
    .orderBy("startedAt", "desc")
    .limit(1)
    .executeTakeFirst();
  return row?.startedAt ?? null;
}

/** What the last backup the service made well took; null when none was. */
export async function lastSize(db: Database): Promise<number | null> {
  const row = await db
    .selectFrom("backupRuns")
    .select("bytes")
    .where("origin", "in", ["schedule", "person"])
    .where("succeeded", "=", true)
    .orderBy("startedAt", "desc")
    .limit(1)
    .executeTakeFirst();
  return row?.bytes == null ? null : Number(row.bytes);
}

export type EndedBackup = {
  name: string;
  startedAt: Date;
  origin: Exclude<BackupOrigin, "script">;
  askedBy: string | null;
  bytes: number | null;
  encrypted: boolean;
  /** Null when it succeeded. */
  failure: BackupFailure | null;
};

/**
 * Writes down how a backup ended, and leaves to the application, which
 * holds the instance's key, to tell whoever asked to be told.
 */
export async function endBackup(
  db: Database,
  ended: EndedBackup,
): Promise<void> {
  await db.transaction().execute(async (tx) => {
    const { id } = await tx
      .insertInto("backupRuns")
      .values({ ...ended, succeeded: ended.failure === null })
      .returning("id")
      .executeTakeFirstOrThrow();
    await addJob(tx, TASKS.backupEnded, { runId: id });
    await tx
      .updateTable("backupService")
      .set({ runningSince: null, askedBy: null })
      .execute();
  });
}

export type BackupServiceState = {
  /** Whether a backup service runs beside this instance, and answers. */
  up: boolean;
  /** Whether one was ever heard of. */
  known: boolean;
  seenAt: string | null;
  runningSince: string | null;
  asked: boolean;
  trouble: BackupTrouble | null;
  freeBytes: number | null;
  filesElsewhere: boolean;
  fixedRecipient: string | null;
  fixedKeepDays: number | null;
  nextAt: string | null;
};

/** What Administration shows of the service. */
export async function backupServiceState(
  db: Database,
  now: Date,
): Promise<BackupServiceState> {
  const row = await db
    .selectFrom("backupService")
    .selectAll()
    .executeTakeFirst();
  const up = backupServiceIsUp(row?.seenAt ?? null, now);
  const next = await nextScheduled(db, await readBackupSettings(db));
  return {
    up,
    known: row?.seenAt != null,
    seenAt: row?.seenAt?.toISOString() ?? null,
    runningSince: up ? (row?.runningSince?.toISOString() ?? null) : null,
    asked: row?.askedAt != null,
    trouble: up ? (row?.trouble ?? null) : null,
    freeBytes: row?.freeBytes == null ? null : Number(row.freeBytes),
    filesElsewhere: row?.filesElsewhere ?? false,
    fixedRecipient: row?.fixedRecipient ?? null,
    fixedKeepDays: row?.fixedKeepDays ?? null,
    nextAt: next?.toISOString() ?? null,
  };
}

/**
 * An administrator wants a backup now. One already asked for, or under
 * way, is theirs too: two in a row would hold the same rows.
 */
export async function askBackup(
  db: Database,
  userId: string,
  now: Date,
): Promise<void> {
  const row = await db
    .selectFrom("backupService")
    .select("seenAt")
    .executeTakeFirst();
  if (!backupServiceIsUp(row?.seenAt ?? null, now)) {
    throw new AppError("backup_service_away");
  }
  await db
    .updateTable("backupService")
    .set({ askedAt: now, askedBy: userId })
    .where("runningSince", "is", null)
    .where("askedAt", "is", null)
    .execute();
}
