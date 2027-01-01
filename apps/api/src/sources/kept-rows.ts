/**
 * What TableurDB keeps for the rows of a client's table names them by their
 * key: another program may delete a row, and a new one may then take its key.
 */
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { sqlArray } from "../auth/delegated.js";
import { withAudit } from "../data/audit-context.js";

/**
 * Every column that names a row by its key, in whatever table, and what it
 * becomes once another row takes that key: it `ends`, its trail aside, or it
 * `stays`, for it tells what happened to the row that was there then. A test
 * holds the list to the schema.
 */
export const ROW_COLUMNS: Readonly<Record<string, "ends" | "stays">> = {
  "automation_matches.row_id": "ends",
  // The rows of a run that failed, which it reads again as it goes on.
  "automation_runs.row_id": "stays",
  "automation_runs_begun.row_id": "stays",
  "automation_waits.row_id": "ends",
  // What a program is answered when it sends the same request again.
  "api_creations.row_ids": "stays",
  "audit_events.record_id": "stays",
  "comments.row_id": "ends",
  "delegated_accesses.record_id": "ends",
  "deliveries.row_id": "stays",
  "external_enrichment_values.row_id": "ends",
  "external_status_events.row_id": "stays",
  "external_statuses.row_id": "ends",
  "external_writes.row_id": "stays",
  "form_answers.row_id": "ends",
  "notification_digest_items.row_id": "stays",
  "notifications.row_id": "stays",
  "row_followers.row_id": "ends",
  "row_proposals.row_id": "ends",
  "row_signatures.record_id": "stays",
};

/** What the trail says of a key that another row took. */
export const REPLACED = "replaced";

/** Whether the row that `signature`, a signature, names gave its key to another. */
export const replacedSince = (signature: string) => sql<boolean>`exists (
  select from external_status_events e
   where e.table_id = ${sql.ref(`${signature}.table_id`)}
     and e.row_id = ${sql.ref(`${signature}.record_id`)}
     and e.action = ${REPLACED}
     and e.at >= ${sql.ref(`${signature}.signed_at`)})`;

/**
 * Has rows just added to a client's table start with nothing of those that
 * had their keys: no status nor seal, no value of a field kept here, no
 * comment, no proposal, nobody following, no link that completes them, no run
 * waiting on them. The trail says so, and what was said of the former row is
 * kept under that entry, where its history reads it.
 */
export async function beginAnew(
  db: Database,
  input: {
    userId: string;
    tableId: string;
    source: string;
    rowIds: readonly string[];
  },
): Promise<void> {
  const { userId, tableId, source } = input;
  if (input.rowIds.length === 0) return;
  const ids = sqlArray([...new Set(input.rowIds)], "text");
  const own = (column: string) =>
    sql`table_id = ${tableId} and ${sql.ref(column)} = any(${ids})`;
  const automations = sql`(select id from automations where table_id = ${tableId})`;
  const views = sql`(select id from views where table_id = ${tableId})`;
  await withAudit(db, { userId, tableId, source }, async (tx) => {
    await sql`
      with statuses as (
        delete from external_statuses where ${own("row_id")}
        returning row_id, status
      ), kept as (
        delete from external_enrichment_values where ${own("row_id")}
        returning row_id
      ), followed as (
        delete from row_followers where ${own("row_id")}
      ), matched as (
        delete from automation_matches
         where row_id = any(${ids}) and automation_id in ${automations}
      ), answered as (
        delete from form_answers
         where row_id = any(${ids}) and view_id in ${views}
      ), let_out as (
        update delegated_accesses set revoked_at = now()
         where record_id = any(${ids}) and revoked_at is null
           and view_id in ${views}
      ), waited as (
        delete from automation_waits
         where row_id = any(${ids}) and taken_at is null
           and automation_id in ${automations}
        returning run_id, place
      ), ended as (
        update automation_runs r
           set status = case when waited.place is null then 'skipped' else 'failed' end::automation_run_status,
               error = 'No row', finished_at = now()
          from waited
         where r.id = waited.run_id
      ), rested as (
        delete from automation_rests k using automation_runs r
         where r.id = k.run_id and r.row_id = any(${ids})
           and r.automation_id in ${automations}
      ), told as (
        insert into external_status_events
          (user_id, table_id, row_id, action, detail, source)
        select ${userId}, ${tableId}, former.row_id, ${REPLACED},
               jsonb_strip_nulls(jsonb_build_object('status', statuses.status)),
               ${source.slice(0, 100)}
          from unnest(${ids}) as former(row_id)
          left join statuses on statuses.row_id = former.row_id
         where statuses.row_id is not null
            or exists (select from kept where kept.row_id = former.row_id)
            or exists (select from comments c
                        where c.table_id = ${tableId} and c.row_id = former.row_id)
            or exists (select from row_proposals p
                        where p.table_id = ${tableId} and p.row_id = former.row_id)
            or (select e.action from external_status_events e
                 where e.table_id = ${tableId} and e.row_id = former.row_id
                 order by e.at desc, e.id desc limit 1) <> ${REPLACED}
        returning id, row_id
      ), said as (
        update comments c set row_id = told.id::text
          from told where c.table_id = ${tableId} and c.row_id = told.row_id
      )
      update row_proposals p set row_id = told.id::text
        from told where p.table_id = ${tableId} and p.row_id = told.row_id
    `.execute(tx);
  });
}
