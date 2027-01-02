/**
 * A row of a client's table is named by its key, and by that key alone: its
 * id names another row, or none, once the table goes by another (ADR 0312).
 * What is kept under an id is kept in a transaction that holds the table to
 * the key the id was read by: the rows take no other until it ends. What is
 * told later of a row names that key too, and the trail says what the row is
 * called since.
 */
import { AppError, type RowEvent } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";

type Key = readonly string[];

const same = (left: Key | null | undefined, right: Key | null | undefined) =>
  JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

/** What the trail says of a row whose table took another key: the one before. */
export const REKEYED = "rekeyed";

/** What the trail says of a key that another row took. */
export const REPLACED = "replaced";

/** The key a table goes by, and the one its rows have yet to leave. */
async function keysOf(
  db: Database,
  tableId: string,
  lock = false,
): Promise<{ key: Key | null; former: Key | null }> {
  const query = db
    .selectFrom("dataTables")
    .select(["externalKey", "externalFormerKey"])
    .where("id", "=", tableId);
  const table = await (lock ? query.forShare() : query).executeTakeFirst();
  return {
    key: table?.externalKey ?? null,
    former: table?.externalFormerKey?.map(({ name }) => name) ?? null,
  };
}

/** Whether a table still goes by this key, and does until `tx` ends. */
export async function keyStands(
  tx: Database,
  tableId: string,
  key: Key,
): Promise<boolean> {
  // Read first without a lock: once the table has left that key, its rows are
  // renamed under one, which may wait for what this transaction holds.
  return (
    same((await keysOf(tx, tableId)).key, key) &&
    same((await keysOf(tx, tableId, true)).key, key)
  );
}

/**
 * Refuses what is to be kept for a row read by a key that its table no longer
 * goes by. Without a key, the table is TableurDB's own: its rows keep their
 * ids for good.
 */
export async function holdKey(
  tx: Database,
  tableId: string,
  key: Key | null | undefined,
): Promise<void> {
  if (!key) return;
  if (key.length === 0) throw new AppError("external_table_no_key");
  if (!(await keyStands(tx, tableId, key))) {
    throw new AppError("source_rows_rekeyed");
  }
}

/** What a row called so under `key` is called now; null where nothing says it. */
async function calledSince(
  db: Database,
  tableId: string,
  key: Key,
  rowId: string,
): Promise<string | null> {
  const { rows } = await sql<{ later: string | null }>`
    select case when row_id = id::text then null else row_id end as later
      from external_status_events
     where table_id = ${tableId} and action = ${REKEYED}
       and detail ->> 'from' = ${rowId}
       and detail -> 'key' = ${JSON.stringify(key)}::jsonb
     order by at desc, id desc limit 1
  `.execute(db);
  return rows[0]?.later ?? null;
}

/**
 * What a row is called by `key`, which its table goes by, whatever key it was
 * read by; null where it is gone, or nothing says which it is.
 */
export async function calledBy(
  db: Database,
  tableId: string,
  key: Key,
  row: { rowId: string; key?: Key | undefined },
): Promise<string | null> {
  return !row.key || same(row.key, key)
    ? row.rowId
    : calledSince(db, tableId, row.key, row.rowId);
}

/**
 * Whether rows read by this key are still called so, until `tx` ends: their
 * table goes by it, or has left it and not them, who take what is kept for
 * them along.
 */
export async function nameHolds(
  tx: Database,
  tableId: string,
  key: Key,
): Promise<boolean> {
  const holds = async (lock: boolean) => {
    const now = await keysOf(tx, tableId, lock);
    return same(now.key, key) || (now.former !== null && same(now.former, key));
  };
  // Without a lock first, as `keyStands`.
  return (await holds(false)) && (await holds(true));
}

/**
 * What a row is called until `tx` ends, for what ends after it began: as it
 * was under `key`, or as it is since; null where it is gone, or nothing says
 * which it is.
 */
export async function calledNow(
  tx: Database,
  tableId: string,
  key: Key | null | undefined,
  rowId: string,
): Promise<string | null> {
  return !key || (await nameHolds(tx, tableId, key))
    ? rowId
    : calledSince(tx, tableId, key, rowId);
}

/**
 * What the rows that a run had left are called now, by what they were `since`:
 * none for one that is gone, or whose key another row has taken.
 */
export async function calledAfter(
  db: Database,
  tableId: string,
  rowIds: readonly string[],
  since: Date,
): Promise<Map<string, string>> {
  const { rows } = await sql<{ before: string; now: string }>`
    with entries as (
      select * from external_status_events
       where table_id = ${tableId} and at >= ${since}::timestamptz
         and action in (${REKEYED}, ${REPLACED})
    ), rekeyed as (
      select distinct on (detail ->> 'from')
             detail ->> 'from' as former, row_id as later, row_id = id::text as gone
        from entries where action = ${REKEYED}
       order by detail ->> 'from', at, id
    )
    select named.before, named.now
      from (select asked.id as before, coalesce(k.later, asked.id) as now
              from unnest(${[...rowIds]}::text[]) as asked(id)
              left join rekeyed k on k.former = asked.id
             where k.gone is not true) named
     where not exists (select from entries e
                        where e.action = ${REPLACED} and e.row_id = named.now)
  `.execute(db);
  return new Map(rows.map(({ before, now }) => [before, now]));
}

/**
 * An event as its row is called now; null where nothing says which row it is
 * of. While its table's rows have yet to follow it to another key, it is
 * refused: its job tries again.
 */
export async function eventNow(
  db: Database,
  event: RowEvent,
): Promise<RowEvent | null> {
  const { key, rowId, tableId } = event;
  if (!key || rowId === undefined) return event;
  const now = await keysOf(db, tableId);
  // Read while its table went by no key, it was named by none.
  if (key.length === 0 || !now.key) return null;
  if (now.former) throw new AppError("external_table_no_key");
  const later = await calledBy(db, tableId, now.key, { rowId, key });
  return later === null ? null : { ...event, rowId: later, key: now.key };
}

/** Whether a client's table goes by no key, until its rows follow it to one. */
export async function keyHeld(db: Database, tableId: string): Promise<boolean> {
  return (await keysOf(db, tableId)).former !== null;
}
