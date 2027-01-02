import { ownValue } from "../own-value";

/**
 * What the instance can tell a channel (ADR 0092). A caller emits one of
 * these and does not know which channels are configured. The payload
 * carries ids and codes, never an address, a row, or a secret.
 */
export const INSTANCE_EVENT_TYPES = [
  "job.failed",
  "job.succeeded",
  "backup.failed",
  "backup.succeeded",
  "import.failed",
  "datasource.unreachable",
  "datasource.recovered",
  "migration.failed",
  "disk.low",
  "auth.login_failed_burst",
  "user.created",
  "user.deleted",
  "integration.failing",
] as const;

export type InstanceEventType = (typeof INSTANCE_EVENT_TYPES)[number];

/** What a delivery carried: an event, a schedule's beat, or a test. */
export type DeliveredEvent =
  | InstanceEventType
  | "heartbeat.start"
  | "heartbeat.success"
  | "heartbeat.fail"
  | "test";

/** Checked when a channel is created. Success and account events stay off. */
export const DEFAULT_CHANNEL_EVENTS: readonly InstanceEventType[] = [
  "job.failed",
  "backup.failed",
  "datasource.unreachable",
  "migration.failed",
  "disk.low",
  "auth.login_failed_burst",
  "integration.failing",
];

const IMPORT_KINDS = new Set([
  "import",
  "import_snapshot",
  "import_airtable",
  "import_workbook",
]);

/**
 * A failed import is `import.failed` and not also `job.failed`, so a
 * channel subscribed to both does not get two messages for one job.
 */
export function jobEventType(
  kind: string,
  status: "failed" | "done",
): InstanceEventType | null {
  if (status === "done") return "job.succeeded";
  if (IMPORT_KINDS.has(kind)) return "import.failed";
  return "job.failed";
}

/** What an event puts an end to, for a channel that keeps an alert up. */
const ENDS: Readonly<Record<string, InstanceEventType>> = {
  "datasource.recovered": "datasource.unreachable",
  "backup.succeeded": "backup.failed",
};

/** The failure this event ends; undefined for an event that ends none. */
export function failureEndedBy(type: string): InstanceEventType | undefined {
  return ownValue(ENDS, type);
}

/** The event that says this failure is over; undefined when none does. */
export function failureEndOf(type: string): InstanceEventType | undefined {
  return INSTANCE_EVENT_TYPES.find((end) => failureEndedBy(end) === type);
}

/**
 * What a failure that lasts is about: the source it names, or nothing for a
 * backup, whose subject is a run of its own. The good one is another run.
 */
export function failureSubject(event: {
  type: string;
  subject: string;
}): string | null {
  return event.type.startsWith("backup.") ? null : event.subject;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * The page of Administration where an event is looked into, or null. An
 * event names its subject by an id alone: the page says which it is.
 */
export function instanceEventPage(event: {
  type: string;
  subject: string;
}): string | null {
  const one = UUID.test(event.subject) ? `/${event.subject}` : "";
  switch (event.type) {
    case "job.failed":
    case "import.failed":
      return "/admin/instance/logs";
    case "backup.failed":
    case "backup.succeeded":
    case "disk.low":
      return "/admin/instance/health";
    case "datasource.unreachable":
    case "datasource.recovered":
      return `/admin/sources${one}`;
    case "auth.login_failed_burst":
    case "user.created":
      return `/admin/people/accounts${one}`;
    case "user.deleted":
      return "/admin/trails/sign-ins";
    case "integration.failing":
    case "test":
      return "/admin/connections/notifications";
    // A failed migration left nothing running to open.
    default:
      return null;
  }
}

/** What an event says beyond its subject: ids, codes, counts, never a row. */
type InstanceEventFields = Readonly<Record<string, string | number | boolean>>;

type ToldEvent = {
  type: string;
  subject: string;
  fields: InstanceEventFields;
};

/**
 * A short English message. Channels that show a sentence use this, with the
 * address of the page to open under it when there is one.
 */
export function instanceEventText(event: ToldEvent & { page?: string }): {
  title: string;
  body: string;
} {
  const { title, body } = eventSentence(event);
  return { title, body: event.page ? `${body}\n${event.page}` : body };
}

function eventSentence(event: ToldEvent): { title: string; body: string } {
  const code = typeof event.fields.code === "string" ? event.fields.code : "";
  const kind = typeof event.fields.kind === "string" ? event.fields.kind : "";
  const provider =
    typeof event.fields.provider === "string" ? event.fields.provider : "";
  switch (event.type) {
    case "test":
      return {
        title: "TableurDB test",
        body: "This is a test from Administration. No action is needed.",
      };
    case "job.failed":
      return {
        title: "A background job failed",
        body: `Job ${event.subject} (${kind || "job"}) failed${code ? `: ${code}` : ""}.`,
      };
    case "job.succeeded":
      return {
        title: "A background job finished",
        body: `Job ${event.subject} (${kind || "job"}) finished.`,
      };
    case "backup.failed":
      return {
        title: "A backup failed",
        body: `Backup ${event.subject} failed${code ? `: ${code}` : ""}.`,
      };
    case "backup.succeeded":
      return {
        title: "A backup finished",
        body: `Backup ${event.subject} finished.`,
      };
    case "import.failed":
      return {
        title: "An import failed",
        body: `Import ${event.subject} (${kind || "import"}) failed${code ? `: ${code}` : ""}.`,
      };
    case "datasource.unreachable":
      return {
        title: "A source cannot be read",
        body: `The watched tables of source ${event.subject} could not be read${code ? `: ${code}` : ""}.`,
      };
    case "datasource.recovered":
      return {
        title: "A source is read again",
        body: `The watched tables of source ${event.subject} are read again.`,
      };
    case "migration.failed": {
      // The subject is the start; the migration, when one failed as it
      // ran, is a field of its own.
      const migration = event.fields.migration;
      return {
        title: "A database migration failed",
        body:
          typeof migration === "string"
            ? `Migration ${migration} failed: correct the cause, which PostgreSQL's log names, then start again.`
            : "The database's migrations failed at startup: the start's log says why.",
      };
    }
    case "disk.low": {
      const percent = event.fields.percent;
      const full =
        typeof percent === "number" ? ` (${String(percent)}% full)` : "";
      return {
        title: "Disk space is low",
        body: `The file volume is low on space${full}.`,
      };
    }
    case "auth.login_failed_burst":
      return {
        title: "An account was locked",
        body: `Account ${event.subject} was locked after repeated sign-in failures.`,
      };
    case "user.created":
      return {
        title: "An account was created",
        body: `Account ${event.subject} was created.`,
      };
    case "user.deleted":
      return {
        title: "An account was deleted",
        body: `Account ${event.subject} was deleted.`,
      };
    case "integration.failing":
      return {
        title: "An integration is failing",
        body: `Integration ${event.subject}${provider ? ` (${provider})` : ""} has failed repeatedly and was paused.`,
      };
    default:
      return { title: "TableurDB", body: "An event was recorded." };
  }
}
