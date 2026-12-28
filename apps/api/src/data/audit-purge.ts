/**
 * The change trail kept for a time (ADR 0069): once a day, events older
 * than the administrators chose are deleted, a batch at a time, and the
 * purge itself is written on the trail under the name of who chose.
 * Nothing else deletes from the trail. What was said of a row deleted
 * goes once the trail holds the row no more.
 */
import type { InstanceSettings } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";

/** Events one statement deletes: far inside the pool's time for one. */
const BATCH = 5_000;
/** How long one run goes on: a trail of years empties over several days. */
const RUN_MS = 5 * 60_000;

/** What a purge writes on the trail, in its event's `new_value`. */
type PurgeRecord = {
  /** Events deleted by this run. */
  events: number;
  /** Everything from before this moment went. */
  before: string;
  days: number;
};

/** The purge an event keeps, or null for any other event. */
export function purgeRecordOf(value: unknown): PurgeRecord | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<PurgeRecord>;
  return typeof record.events === "number" && typeof record.before === "string"
    ? (record as PurgeRecord)
    : null;
}

/**
 * Deletes the events older than `days`, and says so on the trail when
 * some went. `days` at 0 keeps the trail for ever: nothing is deleted.
 * Answers how many events went.
 */
export async function purgeAuditEvents(
  db: Database,
  days: InstanceSettings["auditRetentionDays"],
  now: Date = new Date(),
): Promise<number> {
  if (days === 0) return 0;
  const until = Date.now() + RUN_MS;
  let events = 0;
  for (;;) {
    // The trail's owner deletes, within the instance's retention, and
    // writes what went on the trail itself (ADR 0119).
    const { rows } = await sql<{ gone: number }>`
      select tableurdb_purge_audit_events(${days}::int, ${now}::timestamptz, ${BATCH}::int) as gone
    `.execute(db);
    const deleted = rows[0]?.gone ?? 0;
    events += deleted;
    if (deleted < BATCH || Date.now() > until) break;
  }
  await forgetRowsGone(db);
  return events;
}

/**
 * Erases the comments on a row, the changes proposed to it and who follows it,
 * once the row is gone for good: a deleted row comes back from the trail alone, with what
 * was said of it, and nobody can read either after that. A comment's
 * notifications go with it. A client's table is left alone: a row of the same
 * key may come back there.
 */
async function forgetRowsGone(db: Database): Promise<void> {
  const tables = await db
    .selectFrom("dataTables")
    .select(["id", "physicalName"])
    .where("storage", "=", "native")
    .where("purgeStartedAt", "is", null)
    .where((eb) =>
      eb.or([
        eb.exists(
          eb
            .selectFrom("comments")
            .select("comments.id")
            .whereRef("comments.tableId", "=", "dataTables.id"),
        ),
        eb.exists(
          eb
            .selectFrom("rowProposals")
            .select("rowProposals.id")
            .whereRef("rowProposals.tableId", "=", "dataTables.id"),
        ),
        eb.exists(
          eb
            .selectFrom("rowFollowers")
            .select("rowFollowers.userId")
            .whereRef("rowFollowers.tableId", "=", "dataTables.id"),
        ),
      ]),
    )
    .execute();
  for (const { id, physicalName } of tables) {
    for (const said of ["comments", "row_proposals", "row_followers"]) {
      await sql`
        delete from ${sql.table(said)} as said
         where said.table_id = ${id}
           and not exists (
             select from ${sql.table(physicalName)} as kept
              where kept.id = said.row_id::uuid
           )
           and not exists (
             select from audit_events as e
              where e.table_id = said.table_id
                and e.record_id = said.row_id::uuid
                and e.action = 'delete'
           )
      `.execute(db);
    }
  }
}
