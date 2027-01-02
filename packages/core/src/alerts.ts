/**
 * What an instance tells its administrators about (ROADMAP #17, #25): a
 * backup that is late or failed, storage nearly full, a certificate close
 * to its end, a source that cannot be read, failures piling up, indexes waiting
 * for the tables' owner. Which alerts are
 * due is decided here, from facts the server gathers and the thresholds
 * the administrators chose: nothing here reads a clock or a database.
 */
import type { BackupSchedule } from "./backups";
import { ceilingOf } from "./limits";
import type { InstanceSettings } from "./instance";

const ALERT_KINDS = [
  "backup_late",
  "backup_failed",
  "storage_full",
  "certificate_expiring",
  "source_unreachable",
  "failures",
  "indexes_waiting",
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

/**
 * What an administrator may ask not to be told about (ROADMAP #48): each
 * alert above. An account that locks is an event of their notification
 * preferences (ADR 0123), with its channels.
 */
export const ALERT_CHOICES = ALERT_KINDS;
export type AlertChoice = (typeof ALERT_CHOICES)[number];

/** Hours between two mails about an alert that stays open. */
const ALERT_REMINDER_HOURS = ceilingOf("alerts.reminder_hours");

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * What keeps the watched tables of a source from being read, the widest
 * first: it does not answer, its host is not one the instance allows, no
 * secure connection is made with it, it refuses the sign-in, it has no such
 * database, or some tables are not read, each for the reason its page says.
 */
const SOURCE_TROUBLES = [
  "silent",
  "host",
  "encryption",
  "sign_in",
  "database",
  "tables",
] as const;
type SourceTrouble = (typeof SOURCE_TROUBLES)[number];

/**
 * The trouble behind the code a check left. An alert opened before its code
 * was kept was of a source that did not answer.
 */
export function sourceTrouble(
  code: string | number | null | undefined,
): SourceTrouble {
  switch (code) {
    case undefined:
    case "source_unreachable":
    case "source_timeout":
      return "silent";
    case "source_host_not_allowed":
      return "host";
    case "source_tls_failed":
    case "source_tls_unavailable":
    case "source_tls_too_old":
    case "source_tls_required":
      return "encryption";
    case "source_auth_failed":
    case "source_auth_failed_in_clear":
    case "source_address_refused":
      return "sign_in";
    case "source_unknown_database":
      return "database";
    default:
      return "tables";
  }
}

/** What a check says of a table it has read all the same. */
const WATCH_NOTES = new Set(["source_changes_expired", "source_watch_future"]);

/**
 * The code an alert names of those the checks of one source's tables left:
 * the widest trouble's, or null when all of them were read.
 */
export function unreadCode(codes: readonly string[]): string | null {
  const wide = (code: string) => SOURCE_TROUBLES.indexOf(sourceTrouble(code));
  return (
    codes
      .filter((code) => !WATCH_NOTES.has(code))
      .sort((one, other) => wide(one) - wide(other))[0] ?? null
  );
}

/** What the server found when it last looked. */
export type AlertFacts = {
  /** The last backup reported, and the last that succeeded; null if none. */
  lastBackup: { finishedAt: Date; succeeded: boolean } | null;
  lastGoodBackup: { finishedAt: Date } | null;
  /** When the instance was told to make its own, and how often; null: not. */
  backupsScheduled: { since: Date; every: BackupSchedule["every"] } | null;
  /** Percent used of the volume the files are on; null when not a disk. */
  storagePercent: number | null;
  /** When the certificate people are served expires; null without TLS. */
  certificateExpires: Date | null;
  /** Sources with a watched table that could not be read, and why. */
  unreadSources: ReadonlyArray<{ id: string; name: string; code: string }>;
  /** Failed jobs, webhook deliveries, and automation runs in 24 hours. */
  failures: number;
  /**
   * Indexes the views of large tables are sorted by that only the tables'
   * owner can build beside the writes (ADR 0195).
   */
  indexesWaiting: number;
};

/** An alert that should be open: its kind, what it is about, and why. */
export type DueAlert = {
  kind: AlertKind;
  /** What it is about within its kind: a source's id, or nothing. */
  subject: string;
  detail: Record<string, string | number | null>;
};

type AlertSettings = Pick<
  InstanceSettings,
  | "alertBackupHours"
  | "alertStoragePercent"
  | "alertCertificateDays"
  | "alertSources"
  | "alertFailures"
>;

/**
 * Since when no backup is known good, or null when nothing says that one
 * was to be made: an instance backed up by other means, which reports none
 * and schedules none, is not told every day that it is not.
 */
function backupAwaitedSince(facts: AlertFacts): Date | "ever" | null {
  if (facts.lastGoodBackup) return facts.lastGoodBackup.finishedAt;
  if (facts.lastBackup) return "ever";
  return facts.backupsScheduled?.since ?? null;
}

/**
 * The alerts that should be open now. A kind turned off is never due.
 */
export function dueAlerts(
  settings: AlertSettings,
  facts: AlertFacts,
  now: Date,
): DueAlert[] {
  const due: DueAlert[] = [];
  if (settings.alertBackupHours > 0) {
    const lastGoodAt = facts.lastGoodBackup?.finishedAt.toISOString() ?? null;
    if (facts.lastBackup && !facts.lastBackup.succeeded) {
      due.push({
        kind: "backup_failed",
        subject: "",
        detail: {
          failedAt: facts.lastBackup.finishedAt.toISOString(),
          lastGoodAt,
        },
      });
    }
    // The hours are those past a day's backup: one made every week is
    // not late on the second day.
    const weekly = facts.backupsScheduled?.every === "week";
    const hours = settings.alertBackupHours + (weekly ? 6 * 24 : 0);
    const since = backupAwaitedSince(facts);
    if (
      since === "ever" ||
      (since && now.getTime() - since.getTime() > hours * HOUR_MS)
    ) {
      due.push({
        kind: "backup_late",
        subject: "",
        detail: { hours, lastGoodAt },
      });
    }
  }
  if (
    settings.alertStoragePercent > 0 &&
    facts.storagePercent !== null &&
    facts.storagePercent >= settings.alertStoragePercent
  ) {
    due.push({
      kind: "storage_full",
      subject: "",
      detail: {
        percent: facts.storagePercent,
        threshold: settings.alertStoragePercent,
      },
    });
  }
  if (settings.alertCertificateDays > 0 && facts.certificateExpires) {
    const left = facts.certificateExpires.getTime() - now.getTime();
    if (left <= settings.alertCertificateDays * DAY_MS) {
      due.push({
        kind: "certificate_expiring",
        subject: "",
        detail: {
          expiresAt: facts.certificateExpires.toISOString(),
          days: Math.max(0, Math.floor(left / DAY_MS)),
        },
      });
    }
  }
  if (settings.alertSources) {
    for (const source of facts.unreadSources) {
      due.push({
        kind: "source_unreachable",
        subject: source.id,
        detail: { name: source.name, code: source.code },
      });
    }
  }
  if (settings.alertFailures > 0 && facts.failures >= settings.alertFailures) {
    due.push({
      kind: "failures",
      subject: "",
      detail: { count: facts.failures, threshold: settings.alertFailures },
    });
  }
  // No threshold: a view is read without its index until the operator
  // acts. Each administrator may still choose not to be told.
  if (facts.indexesWaiting > 0) {
    due.push({
      kind: "indexes_waiting",
      subject: "",
      detail: { count: facts.indexesWaiting },
    });
  }
  return due;
}

/**
 * Whether administrators are mailed about an open alert now: when it
 * opens, then at most once a day while it stays open.
 */
export function alertMailDue(notifiedAt: Date | null, now: Date): boolean {
  return (
    notifiedAt === null ||
    now.getTime() - notifiedAt.getTime() >= ALERT_REMINDER_HOURS * HOUR_MS
  );
}
