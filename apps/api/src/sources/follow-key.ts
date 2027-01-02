/**
 * A client's table whose DBA gives it another primary key, or takes the one
 * it had away (ADR 0312). What TableurDB keeps for its rows is kept under the
 * key they had then: it follows each row to the key it has now, or the table
 * is read without a key, and written by nobody, until it can.
 *
 * In two steps, each kept whole. The table first goes by no key at all, so
 * that nothing more is kept under the former one; then each row is read by
 * both keys at once, and all that names it is renamed together. Each step
 * starts from what it reads of the table under a lock of its line: two
 * refreshes at once carry its rows once. No lock waits on the client's
 * database (ADR 0182).
 */
import {
  AppError,
  buildFormerKeys,
  type EngineTable,
  isSideFieldType,
  keyValues,
  neverHeld,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { withAudit, type AuditTx } from "../data/audit-context.js";
import { sourceDialect } from "../data/engine.js";
import { chunks } from "../chunks.js";
import { copySideTable, sideError } from "./enrich.js";
import {
  followRows,
  rowsNamed,
  type FormerKey,
  type KeyHeld,
} from "./kept-rows.js";
import { sourcePools } from "./pools.js";
import { drainTable } from "./statuses.js";
import type { SourceTable } from "./types.js";

/** Rows asked for by their key at a time. */
const CHUNK = 500;

/** How often the rows are read again, where the table changed meanwhile. */
const ATTEMPTS = 3;

/** What the client's database says of a value that a column cannot hold. */
const REFUSED: ReadonlySet<string> = new Set([
  "source_query_failed",
  "source_number_overflow",
]);

/** The reasons that leave a table without a key, as `keysNow` throws them. */
class Held extends Error {
  constructor(readonly why: KeyHeld) {
    super(why);
  }
}

const same = (left: readonly string[], right: readonly string[]) =>
  JSON.stringify(left) === JSON.stringify(right);

const namesOf = (key: FormerKey) => key.map(({ name }) => name);

/** The side table a table has, and the key it is made by. */
export type SideKey = { table: string; key: readonly string[] };

/**
 * The key that what is kept for a table's rows goes by; null where nothing is
 * kept under any, and empty where nobody can say which.
 *
 * It is the one the table goes by, but for a table that an earlier version
 * had take another: its side table was left by the key before, and says it;
 * and one left without a key has it on the change trail.
 */
async function keyKeptBy(
  tx: AuditTx,
  table: {
    id: string;
    externalKey: string[] | null;
    externalFormerKey: FormerKey | null;
    externalSide: string | null;
  },
  side: SideKey | null,
): Promise<FormerKey | null> {
  const fields = await tx
    .selectFrom("dataColumns")
    .select(["physicalName", "externalType"])
    .where("tableId", "=", table.id)
    .where("externalType", "is not", null)
    .where("externalSide", "=", false)
    .execute();
  const types = new Map(
    fields.map((field) => [field.physicalName, field.externalType]),
  );
  const typed = (names: readonly string[]): FormerKey =>
    names.map((name) => ({ name, type: types.get(name) ?? null }));
  const known = table.externalFormerKey ?? typed(table.externalKey ?? []);
  if (side && side.table === table.externalSide && side.key.length > 0) {
    return same(namesOf(known), side.key) ? known : typed(side.key);
  }
  if (known.length > 0) return known;
  if ((await rowsNamed(tx, table.id, { keyed: true })).length === 0) {
    return null;
  }
  const { rows } = await sql<{ key: string[] }>`
    select old_value -> 'external_key' as key from audit_events
     where action = 'catalog' and catalog_table = 'data_tables'
       and coalesce(new_value ->> 'id', old_value ->> 'id') = ${table.id}::text
       and jsonb_typeof(old_value -> 'external_key') = 'array'
       and old_value -> 'external_key' <> '[]'::jsonb
     order by occurred_at desc limit 1
  `.execute(tx);
  return typed(rows[0]?.key ?? []);
}

/** What became of a table's key as its fields were refreshed. */
export type Followed = {
  /** The key that what is kept for its rows went by. */
  former: readonly string[];
  held: KeyHeld | null;
  /** Whether its rows go by another key than before. */
  moved: boolean;
};

/**
 * Has a table, and all that is kept for its rows, go by the key that its
 * client's table has now; or by none, for a reason that `held` gives.
 */
export async function followKey(
  db: Database,
  actorId: string,
  tableId: string,
  client: SourceTable,
  side: SideKey | null,
): Promise<Followed> {
  const taken = await withAudit(
    db,
    { userId: actorId, tableId, source: "web" },
    (tx) => takeKey(tx, tableId, client, side),
  );
  if (taken.held !== "waiting") return taken;
  const held = await carryKept(db, actorId, tableId, client);
  return { ...taken, held, moved: taken.moved || held === null };
}

/**
 * Has a table go by the key its client's table has now, where nothing was
 * kept under another; else by none, the one it had kept in mind. Says which
 * it went by, whether it goes by another, and what holds it.
 */
async function takeKey(
  tx: AuditTx,
  tableId: string,
  client: SourceTable,
  side: SideKey | null,
): Promise<Followed> {
  const table = await tx
    .selectFrom("dataTables")
    .select([
      "id",
      "externalKey",
      "externalFormerKey",
      "externalKeyHeld",
      "externalSide",
    ])
    .where("id", "=", tableId)
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow();
  const next = client.primaryKey;
  const stored = table.externalKey ?? [];
  const former = await keyKeptBy(tx, table, side);
  const keeps =
    former !== null &&
    !same(namesOf(former), next) &&
    (table.externalSide !== null || (await rowsNamed(tx, tableId)).length > 0);
  const key = keeps ? [] : [...next];
  const held = !keeps ? null : next.length === 0 ? "none" : "waiting";
  const moved = !same(key, stored);
  if (
    moved ||
    held !== table.externalKeyHeld ||
    !same(namesOf(former ?? []), namesOf(table.externalFormerKey ?? []))
  ) {
    await tx
      .updateTable("dataTables")
      .set({
        externalKey: key,
        externalFormerKey: keeps ? former : null,
        externalKeyHeld: held,
      })
      .where("id", "=", tableId)
      .execute();
  }
  if (moved) await forgetMarks(tx, tableId);
  return { former: former ? namesOf(former) : stored, held, moved };
}

/**
 * What a copy and a watch hold of the rows, by a key they no longer have; a
 * pass of either that read them by it ends without a word.
 */
async function forgetMarks(tx: AuditTx, tableId: string): Promise<void> {
  await tx
    .updateTable("externalSyncs")
    .set((eb) => ({
      columns: null,
      watermark: null,
      refreshCount: 0,
      version: eb("version", "+", 1),
    }))
    .where("tableId", "=", tableId)
    .execute();
  await tx
    .updateTable("externalWatches")
    .set((eb) => ({ cursor: null, version: eb("version", "+", 1) }))
    .where("tableId", "=", tableId)
    .execute();
}

/** A table as it is held; `version` changes with any change of its line. */
function heldTable(db: Database, tableId: string) {
  return db
    .selectFrom("dataTables as t")
    .innerJoin("sources as s", "s.id", "t.sourceId")
    .select([
      "t.id",
      "t.physicalName",
      "t.externalFormerKey",
      "t.externalKeyHeld",
      "t.externalSide",
      "s.id as sourceId",
      "s.engine",
      "s.sideSchema",
      sql<string>`t.xmin::text`.as("version"),
    ])
    .where("t.id", "=", tableId);
}

/** The table as its rows are read by one of its two keys. */
function keyedBy(
  table: {
    id: string;
    physicalName: string;
    sourceId: string;
    engine: Parameters<typeof sourceDialect>[0];
    sideSchema: string | null;
  },
  client: SourceTable,
  key: readonly string[],
  side: string | null,
): EngineTable {
  return {
    id: table.id,
    storage: "external",
    physicalName: table.physicalName,
    external: {
      sourceId: table.sourceId,
      dialect: sourceDialect(table.engine),
      schema: client.schema,
      name: client.name,
      key,
      ...(side && table.sideSchema
        ? { side: { schema: table.sideSchema, name: side } }
        : {}),
    },
    columns: client.columns.map(({ name, type }) => ({
      id: name,
      name,
      label: name,
      fieldType: "text",
      config: {},
      physical: { name, type, zone: "UTC" },
    })),
  };
}

/**
 * Has what is kept under a table's former key follow each row to the one its
 * client's table has now, and the table go by it. Returns why it cannot,
 * where it cannot be told: the table then stays as it is.
 *
 * What was begun under the former key ends first, and is carried with the
 * rest. The rows are read with no lock held, and nothing is renamed unless
 * the table is still, under one, what they were read for.
 */
async function carryKept(
  db: Database,
  actorId: string,
  tableId: string,
  client: SourceTable,
): Promise<KeyHeld | null> {
  if (!(await drainTable(db, tableId))) return "waiting";
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const table = await heldTable(db, tableId).executeTakeFirst();
    const former = table?.externalFormerKey;
    // Another refresh carried its rows meanwhile.
    if (!table || !former) return null;
    const before = keyedBy(table, client, namesOf(former), table.externalSide);
    const now = (side: string | null) =>
      keyedBy(table, client, client.primaryKey, side);
    const ids = await rowsNamed(db, tableId);
    let later: ReadonlyMap<string, string> = new Map();
    let side = table.externalSide;
    let why: KeyHeld | null = null;
    try {
      later = await keysNow(former, client, before, now(null), ids);
      if (side && table.sideSchema) {
        side = await sideNow(db, before, now(side));
      }
    } catch (error) {
      if (!(error instanceof Held)) throw error;
      why = error.why;
    }
    const asked = new Set(ids);
    const outcome = await withAudit(
      db,
      { userId: actorId, tableId, source: "web" },
      async (tx): Promise<{ held: KeyHeld | null } | null> => {
        const still = await heldTable(tx, tableId)
          .forNoKeyUpdate("t")
          .executeTakeFirst();
        if (!still?.externalFormerKey) return { held: null };
        if (
          still.version !== table.version ||
          (await rowsNamed(tx, tableId)).some((id) => !asked.has(id))
        ) {
          return null;
        }
        // What the trail alone names holds nothing back: it is set aside.
        if (why && (await keepsSomething(tx, tableId, side))) {
          await tx
            .updateTable("dataTables")
            .set({ externalKeyHeld: why })
            .where("id", "=", tableId)
            .where("externalKeyHeld", "<>", why)
            .execute();
          return { held: why };
        }
        await followRows(tx, {
          userId: actorId,
          tableId,
          source: "web",
          former: ids,
          later: why ? new Map() : later,
          keys: { former: namesOf(former), later: client.primaryKey },
        });
        await tx
          .updateTable("dataTables")
          .set({
            externalKey: client.primaryKey,
            externalFormerKey: null,
            externalKeyHeld: null,
            externalSide: side,
          })
          .where("id", "=", tableId)
          .execute();
        await forgetMarks(tx, tableId);
        return { held: null };
      },
    );
    if (outcome) return outcome.held;
  }
  return "waiting";
}

/** The key each of these rows has now, by the one it had; none for one gone. */
async function keysNow(
  former: FormerKey,
  client: SourceTable,
  before: EngineTable,
  now: EngineTable,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const types = new Map(client.columns.map(({ name, type }) => [name, type]));
  if (former.length === 0) throw new Held("unknown");
  if (former.some(({ name }) => !types.has(name))) throw new Held("gone");
  const retyped = former.some(
    ({ name, type }) => type !== null && types.get(name) !== type,
  );
  // One that no row ever had, as a run asked for a row that is not there
  // leaves, holds no other back.
  const named = ids.filter((id) => names(before, former, id));
  const wanted = new Set(named);
  const later = new Map<string, string>();
  for (const chunk of chunks(named, CHUNK)) {
    for (const row of await bothKeys(before, now, chunk, retyped)) {
      const id = String(row.former);
      if (!wanted.has(id)) continue;
      if (later.has(id)) throw new Held("twice");
      later.set(id, String(row.row_id));
    }
  }
  if (retyped && later.size < named.length) throw new Held("type");
  return later;
}

/** The rows these ids name by the key of `before`, each by both its keys. */
async function bothKeys(
  before: EngineTable,
  now: EngineTable,
  ids: readonly string[],
  retyped: boolean,
): Promise<Record<string, unknown>[]> {
  const ask = (asText: boolean) =>
    sourcePools().read(
      before.external?.sourceId ?? "",
      (run) => run(buildFormerKeys(before, now, ids, asText)),
      { primary: true },
    );
  try {
    return await ask(false);
  } catch (error) {
    if (!(error instanceof AppError && REFUSED.has(error.code))) throw error;
    // A key of another type may not even be compared with what it was.
    if (retyped) throw new Held("type");
    // One of them is nothing the columns can hold: their text is asked alone.
    return ask(true);
  }
}

/** Whether `id` may have named a row of the table by the key it had. */
function names(table: EngineTable, former: FormerKey, id: string): boolean {
  try {
    const values = keyValues(table, id);
    return (
      values.length > 0 &&
      !former.some(({ type }, index) => neverHeld(type, values[index] ?? ""))
    );
  } catch {
    return false;
  }
}

/** The side table made again by the key the rows have now: its name. */
async function sideNow(
  db: Database,
  before: EngineTable,
  now: EngineTable,
): Promise<string> {
  const fields = await db
    .selectFrom("dataColumns")
    .select(["physicalName as name", "fieldType"])
    .where("tableId", "=", before.id)
    .where("externalSide", "=", true)
    .where("externalControlPlane", "=", false)
    .execute();
  try {
    return await copySideTable(
      before,
      now,
      fields.flatMap(({ name, fieldType }) =>
        isSideFieldType(fieldType) ? [{ name, fieldType }] : [],
      ),
    );
  } catch (error) {
    const said = sideError(error, now.external?.side?.schema ?? "");
    if (
      said instanceof AppError &&
      [
        "source_side_missing",
        "source_side_denied",
        "source_write_denied",
        "source_query_failed",
        "source_row_key_unknown",
      ].includes(said.code)
    ) {
      throw new Held("side");
    }
    throw error;
  }
}

/** Whether more than its trail is kept for a row of the table. */
async function keepsSomething(
  tx: AuditTx,
  tableId: string,
  side: string | null,
): Promise<boolean> {
  if (side !== null) return true;
  const own = sql`table_id = ${tableId}`;
  const asides = sql`(select id::text from external_status_events where ${own})`;
  const { rows } = await sql<{ keeps: boolean }>`
    select exists (select from external_statuses where ${own})
        or exists (select from external_enrichment_values where ${own})
        or exists (select from row_followers where ${own})
        or exists (select from comments
                    where ${own} and deleted_at is null
                      and row_id not in ${asides})
        or exists (select from row_proposals
                    where ${own} and decided_at is null
                      and row_id not in ${asides})
        or exists (select from automation_waits w
                     join automations a on a.id = w.automation_id
                    where a.table_id = ${tableId} and w.taken_at is null
                      and w.row_id is not null)
        or exists (select from delegated_accesses d
                     join views v on v.id = d.view_id
                    where v.table_id = ${tableId} and d.record_id is not null
                      and d.revoked_at is null) as keeps
  `.execute(tx);
  return rows[0]?.keeps === true;
}
