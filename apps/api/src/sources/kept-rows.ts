/**
 * What TableurDB keeps for the rows of a client's table names them by their
 * key: another program may delete a row, and a new one may then take its key.
 */
import type { Database } from "@tableurdb/db";
import { sql, type RawBuilder } from "kysely";
import { withAudit, type AuditTx } from "../data/audit-context.js";
import { REKEYED, REPLACED } from "./row-key.js";

/** How a line that names a row says which table the row is of. */
type Within = "table" | "automations" | "views" | "webhooks";

/**
 * Every column that names a row by its key, in whatever table.
 *
 * What it becomes once another row takes that key: it `ends`, its trail
 * aside, or it `stays`, for it tells what happened to the row that was there
 * then. And, where the client's table takes another key, how it follows its
 * row there: by the table its line is `within`; on the `trail`, which its
 * owner alone rewrites; among the rows of an answer kept for a program
 * (`answers`); or not, where it names no client's row (`never`). A test holds
 * the list to the schema.
 */
export const ROW_COLUMNS: Readonly<
  Record<
    string,
    readonly ["ends" | "stays", Within | "trail" | "answers" | "never"]
  >
> = {
  "automation_matches.row_id": ["ends", "automations"],
  // The rows of a run that failed, which it reads again as it goes on.
  "automation_runs.row_id": ["stays", "automations"],
  "automation_runs_begun.row_id": ["stays", "automations"],
  "automation_waits.row_id": ["ends", "automations"],
  // What a program is answered when it sends the same request again.
  "api_creations.row_ids": ["stays", "answers"],
  "audit_events.record_id": ["stays", "never"],
  "comments.row_id": ["ends", "table"],
  "delegated_accesses.record_id": ["ends", "views"],
  // One sent again reads its row again.
  "deliveries.row_id": ["stays", "webhooks"],
  "external_enrichment_values.row_id": ["ends", "table"],
  "external_status_events.row_id": ["stays", "trail"],
  "external_statuses.row_id": ["ends", "table"],
  "external_writes.row_id": ["stays", "trail"],
  "form_answers.row_id": ["ends", "views"],
  "notification_digest_items.row_id": ["stays", "table"],
  "notifications.row_id": ["stays", "table"],
  "row_followers.row_id": ["ends", "table"],
  "row_proposals.row_id": ["ends", "table"],
  "row_signatures.record_id": ["stays", "trail"],
};

/** What is kept only for the rows of a table that has a key. */
const BY_KEY: ReadonlySet<string> = new Set([
  "comments.row_id",
  "external_enrichment_values.row_id",
  "external_status_events.row_id",
  "external_statuses.row_id",
  "external_writes.row_id",
  "row_proposals.row_id",
  "row_signatures.record_id",
]);

/** The lines of a column that are about rows of one table. */
function linesOf(tableId: string, within: Within): RawBuilder<unknown> {
  switch (within) {
    case "table":
      return sql`table_id = ${tableId}`;
    case "automations":
      return sql`automation_id in (select id from automations where table_id = ${tableId})`;
    case "views":
      return sql`view_id in (select id from views where table_id = ${tableId})`;
    case "webhooks":
      return sql`webhook_id in (select id from webhooks where table_id = ${tableId})`;
  }
}

/**
 * The rows of a table that a run which failed in a loop over them has left:
 * it is found by its automation, of the same base.
 */
const leftInLoops = (tableId: string) => sql`(
  select row_left ->> 'id' as row_id, kept.kept_at
    from (select automation_id, place, kept_at from automation_rests
          union all
          select automation_id, place, kept_at from automation_waits
           where place is not null) kept
    join automations a on a.id = kept.automation_id
   cross join lateral jsonb_array_elements(
           case jsonb_typeof(kept.place -> 'rows')
             when 'array' then kept.place -> 'rows' else '[]' end) row_left
   where a.actions -> (kept.place ->> 'at')::integer ->> 'tableId' = ${tableId}
     and a.table_id in (
       select beside.id from data_tables own
         join data_tables beside on beside.base_id = own.base_id
        where own.id = ${tableId}))`;

/** Whether the row that `signature`, a signature, names gave its key to another. */
export const replacedSince = (signature: string) => sql<boolean>`exists (
  select from external_status_events e
   where e.table_id = ${sql.ref(`${signature}.table_id`)}
     and e.row_id = ${sql.ref(`${signature}.record_id`)}
     and e.action = ${REPLACED}
     and e.at >= ${sql.ref(`${signature}.signed_at`)})`;

/**
 * A row that takes a key. One put back takes up its own: what was kept under
 * that key until it was deleted, `since` when it was another's.
 */
export type Arriving = { rowId: string; since?: Date | undefined };

type Anew = {
  userId: string;
  tableId: string;
  source: string;
  rows: readonly Arriving[];
};

/**
 * Has rows just added to a client's table start with nothing of those that
 * had their keys: no status nor seal, no value of a field kept here, no
 * comment, no proposal, nobody following, no link that completes them, no run
 * waiting on them. The trail says so, which a run that had them left in a loop
 * reads, and what was said of the former row is kept under that entry, where
 * its history reads it.
 */
export async function beginAnew(db: Database, input: Anew): Promise<void> {
  if (input.rows.length === 0) return;
  const { userId, tableId, source } = input;
  await withAudit(db, { userId, tableId, source }, (tx) => endRows(tx, input));
}

/** The same, in a transaction of its caller's. */
async function endRows(tx: AuditTx, input: Anew): Promise<void> {
  const { userId, tableId, source, rows } = input;
  const ids = sql<
    string[]
  >`${[...new Set(rows.map(({ rowId }) => rowId))]}::text[]`;
  const back = rows.filter(({ since }) => since !== undefined);
  const added = sql<
    string[]
  >`${rows.flatMap(({ rowId, since }) => (since ? [] : [rowId]))}::text[]`;
  /** What was kept for the row before, and not for one put back as it was. */
  const before = (column: string, at: string) =>
    sql`${sql.ref(column)} = any(${ids}) and not exists (
      select from back where back.row_id = ${sql.ref(column)}
         and ${sql.ref(at)} <= back.since)`;
  const own = sql`table_id = ${tableId}`;
  const automations = sql`(select id from automations where table_id = ${tableId})`;
  const views = sql`(select id from views where table_id = ${tableId})`;
  await sql`
    with back as (
      select * from unnest(
        ${back.map(({ rowId }) => rowId)}::text[],
        ${back.map(({ since }) => since?.toISOString())}::timestamptz[]
      ) as back(row_id, since)
    ), statuses as (
      delete from external_statuses
       where ${own} and ${before("row_id", "updated_at")}
      returning row_id, status
    ), kept as (
      delete from external_enrichment_values
       where ${own} and ${before("row_id", "updated_at")}
      returning row_id
    ), followed as (
      delete from row_followers
       where ${own} and ${before("row_id", "created_at")}
    ), matched as (
      delete from automation_matches
       where row_id = any(${added}) and automation_id in ${automations}
    ), answered as (
      delete from form_answers
       where ${before("row_id", "answered_at")} and view_id in ${views}
    ), let_out as (
      update delegated_accesses set revoked_at = now()
       where ${before("record_id", "created_at")} and revoked_at is null
         and view_id in ${views}
    ), waited as (
      delete from automation_waits w using automation_runs r
       where r.id = w.run_id and ${before("w.row_id", "r.started_at")}
         and w.taken_at is null and w.automation_id in ${automations}
      returning w.run_id, w.place
    ), ended as (
      update automation_runs r
         set status = case when waited.place is null then 'skipped' else 'failed' end::automation_run_status,
             error = 'No row', finished_at = now()
        from waited
       where r.id = waited.run_id
    ), rested as (
      delete from automation_rests k using automation_runs r
       where r.id = k.run_id and ${before("r.row_id", "r.started_at")}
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
                      where c.table_id = ${tableId} and c.row_id = former.row_id
                        and ${before("c.row_id", "c.created_at")})
          or exists (select from row_proposals p
                      where p.table_id = ${tableId} and p.row_id = former.row_id
                        and ${before("p.row_id", "p.created_at")})
          or exists (select from ${leftInLoops(tableId)} looped
                      where looped.row_id = former.row_id
                        and ${before("looped.row_id", "looped.kept_at")})
          or (select e.action from external_status_events e
               where e.table_id = ${tableId} and e.row_id = former.row_id
                 and ${before("e.row_id", "e.at")}
               order by e.at desc, e.id desc limit 1) <> ${REPLACED}
      returning id, row_id
    ), said as (
      update comments c set row_id = told.id::text
        from told where c.table_id = ${tableId} and c.row_id = told.row_id
                    and ${before("c.row_id", "c.created_at")}
    )
    update row_proposals p set row_id = told.id::text
      from told where p.table_id = ${tableId} and p.row_id = told.row_id
                  and ${before("p.row_id", "p.created_at")}
  `.execute(tx);
}

/** The key a table's rows had, and how the client declared each column then. */
export type FormerKey = Array<{ name: string; type: string | null }>;

/**
 * Why a table goes by no key while TableurDB still keeps things under the one
 * it had: it has none now (`none`); the rows have yet to be read by both
 * (`waiting`); a column of the former key is gone (`gone`), no longer tells
 * two rows apart (`twice`), or changed type and finds them no more (`type`);
 * the side table could not be made again for the new one (`side`); nothing
 * says any more which key that was (`unknown`).
 */
export type KeyHeld =
  "none" | "waiting" | "gone" | "twice" | "type" | "side" | "unknown";

/** What the screens say of a table held without a key: why, and the one it had. */
export function keyHeldOf(table: {
  externalFormerKey: FormerKey | null;
  externalKeyHeld: KeyHeld | null;
}): { why: KeyHeld; former: string[] } | null {
  const { externalFormerKey: former, externalKeyHeld: why } = table;
  return former && why ? { why, former: former.map(({ name }) => name) } : null;
}

/** The entries that tell, in this transaction, which key each row takes. */
const following = (tableId: string) => sql`(
  select e.id::text as aside, e.detail ->> 'from' as former, e.row_id as later
    from external_status_events e
   where e.table_id = ${tableId} and e.action = ${REKEYED}
     and e.xmin = pg_current_xact_id()::xid)`;

/**
 * Every row of a table that something names by its key. One that is set
 * aside already, its key taken by another or its row gone when the table took
 * this key, is named by the entry that says so: it is not among them. With
 * `keyed`, those alone that something only a key allows is kept for.
 */
export async function rowsNamed(
  db: Database,
  tableId: string,
  { keyed = false } = {},
): Promise<string[]> {
  const named = Object.entries(ROW_COLUMNS).flatMap(([name, [, how]]) => {
    const [table = "", column = ""] = name.split(".");
    if (how === "never" || how === "answers") return [];
    if (keyed && !BY_KEY.has(name)) return [];
    const lines = linesOf(tableId, how === "trail" ? "table" : how);
    return [
      sql`select ${sql.ref(column)} as id from ${sql.table(table)} where ${lines}`,
    ];
  });
  const { rows } = await sql<{ id: string }>`
    select id from (
      ${sql.join(named, sql` union `)}
      union
      select s.detail ->> 'rowId' from external_write_steps s
        join external_writes w on w.id = s.write_id
       where w.table_id = ${tableId}
      union
      select row_id from ${leftInLoops(tableId)} looped
    ) named
     where id is not null and not exists (
       select from external_status_events e
        where e.table_id = ${tableId} and e.id::text = named.id)
  `.execute(db);
  return rows.map(({ id }) => id);
}

/**
 * Has all that names a row of a client's table follow it to the key it has
 * now: `later` by the key before, for each row that `rowsNamed` gave. What
 * was kept for one that has none ends, its row being gone, and its trail is
 * set aside under the entry that says so. An entry says when it was written,
 * not when its transaction began: what was kept while that one waited for the
 * table came before it.
 */
export async function followRows(
  tx: AuditTx,
  input: {
    userId: string;
    tableId: string;
    source: string;
    former: readonly string[];
    later: ReadonlyMap<string, string>;
    /** The columns of the two keys, which the trail keeps. */
    keys: { former: readonly string[]; later: readonly string[] };
  },
): Promise<void> {
  const { userId, tableId, source, former, later, keys } = input;
  if (former.length === 0) return;
  const gone = former.flatMap((rowId) => (later.has(rowId) ? [] : [{ rowId }]));
  if (gone.length > 0)
    await endRows(tx, { userId, tableId, source, rows: gone });
  const latest = former.map((id) => later.get(id) ?? null);
  await sql`
    insert into external_status_events
      (id, at, user_id, table_id, row_id, action, detail, source)
    select entry.id, clock_timestamp(), ${userId}, ${tableId},
           coalesce(entry.later, entry.id::text), ${REKEYED},
           jsonb_build_object('from', entry.former,
                              'key', ${JSON.stringify(keys.former)}::jsonb,
                              'now', ${JSON.stringify(keys.later)}::jsonb),
           ${source.slice(0, 100)}
      from (select tableurdb_uuidv7() as id, k.former, k.later
              from unnest(${former}::text[], ${latest}::text[])
                as k(former, later)) entry
  `.execute(tx);
  // By way of the entry's own id: two rows may take each other's key.
  for (const [name, [, how]] of Object.entries(ROW_COLUMNS)) {
    if (how === "never" || how === "answers" || how === "trail") continue;
    const [table = "", column = ""] = name.split(".");
    const line = sql.ref(`line.${column}`);
    for (const [from, to] of [
      ["former", "aside"],
      ["aside", "later"],
    ] as const) {
      await sql`
        update ${sql.table(table)} line set ${sql.ref(column)} = k.${sql.ref(to)}
          from ${following(tableId)} k
         where ${linesOf(tableId, how)} and ${line} = k.${sql.ref(from)}
      `.execute(tx);
    }
  }
  await sql`
    update api_creations c
       set row_ids = (
         select array_agg(coalesce(k.later, made.id) order by made.place)
           from unnest(c.row_ids) with ordinality as made(id, place)
           left join ${following(tableId)} k on k.former = made.id)
     where exists (
       select from external_writes w
        where w.id = any(c.write_ids) and w.table_id = ${tableId})
  `.execute(tx);
  await sql`select tableurdb_rename_client_rows(${tableId}::uuid)`.execute(tx);
}
