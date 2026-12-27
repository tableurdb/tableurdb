/**
 * The backups an instance makes by itself (ADR 0197): when the next one is
 * due, what it is called, which of the older ones have had their time, and
 * the key they are encrypted to. Nothing here reads a clock, a disk or a
 * database: the backup service does, and Administration shows it.
 */
import { z } from "zod";
import { nextScheduleRun } from "./automation";
import { isTimeZone } from "./field-config";
import { ceilingOf } from "./limits";

/** When backups are made: a time of the day, in a place's own clock. */
export const backupScheduleSchema = z
  .object({
    every: z.enum(["day", "week"]),
    at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    /** 0 is Sunday, for weekly backups. */
    weekday: z.int().min(0).max(6).default(0),
    timeZone: z.string().max(64).refine(isTimeZone),
  })
  .strict();

export type BackupSchedule = z.output<typeof backupScheduleSchema>;

/** The letters of Bech32, which an age key is written in, in their order. */
const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_STEPS = [
  0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3,
];

/** Whether the sum that ends a Bech32 text is the one of what precedes it. */
function bech32Holds(prefix: string, data: string): boolean {
  const values = [
    ...Array.from(prefix, (char) => char.charCodeAt(0) >> 5),
    0,
    ...Array.from(prefix, (char) => char.charCodeAt(0) & 31),
    ...Array.from(data, (char) => BECH32.indexOf(char)),
  ];
  let sum = 1;
  for (const value of values) {
    const top = sum >>> 25;
    sum = ((sum & 0x1ffffff) << 5) ^ value;
    BECH32_STEPS.forEach((step, bit) => {
      if ((top >>> bit) & 1) sum ^= step;
    });
  }
  return sum === 1;
}

/**
 * An age public key (`age1…`), its sum checked: one letter typed wrong
 * would encrypt every backup to a key nobody holds. `age-keygen` makes
 * `age1pq1…` since age 1.4, against a quantum computer, and made the short
 * one before.
 */
export function isAgeRecipient(value: string): boolean {
  const [, prefix, data] =
    /^(age)1([02-9ac-hj-np-z]{58})$/.exec(value) ??
    /^(age1pq)1([02-9ac-hj-np-z]{1952})$/.exec(value) ??
    [];
  return (
    prefix !== undefined && data !== undefined && bech32Holds(prefix, data)
  );
}

export const ageRecipientSchema = z.string().trim().refine(isAgeRecipient);

/**
 * Why a backup did not go through, as the service found it. What the
 * command said is in the service's log, never here: it may name a table.
 */
export const BACKUP_FAILURES = [
  /** The folder backups go to cannot be written. */
  "folder",
  /** Less room is left there than the last backup took. */
  "room",
  /** pg_dump ended with an error. */
  "database",
  /** A volume could not be read to its end. */
  "files",
  /** The service stopped while it was making one. */
  "interrupted",
  "other",
] as const;
export type BackupFailure = (typeof BACKUP_FAILURES)[number];

/** Who or what started a backup: an operator's script, the hour, a person. */
export const BACKUP_ORIGINS = ["script", "schedule", "person"] as const;
export type BackupOrigin = (typeof BACKUP_ORIGINS)[number];

/**
 * The instant the next scheduled backup is due: the first hour of the
 * schedule after the last one it started, or after it was set when it has
 * started none. One already past is due now: a machine that was off at
 * that hour makes it when it is back, once.
 */
export function nextBackup(
  schedule: BackupSchedule,
  since: { setAt: Date; lastStartedAt: Date | null },
): Date {
  const after =
    since.lastStartedAt && since.lastStartedAt > since.setAt
      ? since.lastStartedAt
      : since.setAt;
  return nextScheduleRun({ type: "schedule", ...schedule }, after);
}

/** `20261212T021500Z`: the instant a backup's folder is named by, in UTC. */
function backupStamp(at: Date): string {
  return `${at.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

/** The folder of a backup: the stack's name, then when it was started. */
export function backupName(stack: string, at: Date): string {
  return `${stack}-${backupStamp(at)}`;
}

const DAY_MS = 86_400_000;
const STAMP = /^\d{8}T\d{6}Z$/;

/**
 * The folders whose time has passed, of those this stack's backups are
 * in: never one of another stack, nor a folder somebody put there, nor
 * the backup just made. `keepDays` 0 keeps them all.
 */
export function expiredBackups(
  folders: readonly string[],
  options: { stack: string; keepDays: number; made: string; now: Date },
): string[] {
  if (options.keepDays === 0) return [];
  const cutoff = backupStamp(
    new Date(options.now.getTime() - options.keepDays * DAY_MS),
  );
  const prefix = `${options.stack}-`;
  return folders.filter((folder) => {
    if (folder === options.made || !folder.startsWith(prefix)) return false;
    const stamp = folder.slice(prefix.length);
    return STAMP.test(stamp) && stamp < cutoff;
  });
}

/**
 * Whether what is left of the folder's disk takes another backup: a fifth
 * more than the last one took. Filled, that disk is often the database's
 * too. Unknown on either side, it is tried.
 */
export function hasRoom(
  freeBytes: number | null,
  lastBytes: number | null,
): boolean {
  if (freeBytes === null || lastBytes === null) return true;
  return freeBytes > lastBytes * 1.2;
}

const SERVICE_SILENCE_MS = ceilingOf("backup.service_silence_ms");

/** Whether the backup service has been heard of lately. */
export function backupServiceIsUp(seenAt: Date | null, now: Date): boolean {
  return (
    seenAt !== null && now.getTime() - seenAt.getTime() < SERVICE_SILENCE_MS
  );
}
