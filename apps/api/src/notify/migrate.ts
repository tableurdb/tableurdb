import { randomUUID } from "node:crypto";
import { MigrationFailed, UpgradeRefused, type Database } from "@tableurdb/db";
import { loggedError } from "../logged-error.js";
import {
  deliverNow,
  emitInstanceEvent,
  type NotifyRuntime,
} from "./dispatch.js";

/** PostgreSQL's refusal of what a role was not granted. */
const INSUFFICIENT_PRIVILEGE = "42501";

/**
 * What the start prints of a migration that did not run. An upgrade
 * refused before it changed anything is no fault to look into: its
 * message is what the migration's check wrote for the operator, said as
 * it is, alone (ADR 0106). A migration that failed as it ran is named,
 * with what the upgrade kept before it; what PostgreSQL said stays in
 * PostgreSQL's log, since it may quote a value. A role that may not change
 * the tables is told whose address to give. Any other failure is logged as
 * an error is.
 */
export function migrationFailureLine(error: unknown): unknown[] {
  if (error instanceof UpgradeRefused) return [error.message];
  if (error instanceof MigrationFailed) {
    return [failedSentence(error), loggedError(error.cause)];
  }
  if (loggedError(error).code === INSUFFICIENT_PRIVILEGE) {
    return [
      "PostgreSQL does not let this role change the tables: run it again with the address of the role that owns them.",
    ];
  }
  return ["database migration failed", loggedError(error)];
}

function failedSentence(error: MigrationFailed): string {
  const { code } = loggedError(error.cause);
  const failed = `Migration ${error.migration} failed${code ? ` (${code})` : ""}, and nothing of it was kept: PostgreSQL's log says what it refused.`;
  const again = "Correct the cause, then start this version again.";
  const last = error.kept.at(-1);
  // An earlier start of this version may have kept some: what ran before
  // is said only of what this start kept.
  if (last === undefined) {
    return `${failed} This start changed nothing else. ${again}`;
  }
  const kept =
    error.kept.length === 1
      ? `The migration before it was kept (${last})`
      : `The ${String(error.kept.length)} migrations before it were kept (through ${last})`;
  return `${failed} ${kept}, so the version that ran before will not start on this database. ${again}`;
}

/**
 * A migration that fails after these tables exist can still tell the
 * channels. If the database itself is down, or the tables are not there
 * yet, there is nothing to tell and the process exits either way. A
 * process that holds the key to the channels' secrets and may reach them
 * (the application migrating as the tables' owner) sends them the event
 * before it ends: no worker runs after it. The bundled composition's
 * `prepare` holds neither, and leaves the event queued for the
 * application's next start.
 */
export async function notifyMigrationFailure(
  db: Database,
  error: unknown,
  runtime?: Omit<NotifyRuntime, "db">,
): Promise<void> {
  console.error(...migrationFailureLine(error));
  const id = randomUUID();
  await emitInstanceEvent(db, () => undefined, {
    id,
    type: "migration.failed",
    subject: "startup",
    fields: {
      code: "migration_failed",
      ...(error instanceof MigrationFailed
        ? { migration: error.migration }
        : {}),
    },
  });
  // Never in place of the failure itself, which is what the operator reads.
  if (runtime) {
    await deliverNow({ db, ...runtime }, id).catch((failure: unknown) => {
      runtime.log(failure, "the channels could not be told");
    });
  }
}
