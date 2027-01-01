/**
 * A client's table whose DBA gives it another primary key, or takes the one
 * it had away (ADR 0312). What TableurDB keeps for its rows is kept under the
 * key they had then: it follows each row to the key it has now, or the table
 * is read without a key, and written by nobody, until it can.
 *
 * In two steps, each kept whole. The table first goes by no key at all, so
 * that nothing more is kept under the former one; then each row is read by
 * both keys at once, and all that names it is renamed together.
 */
import {
  AppError,
  buildFormerKeys,
  type EngineTable,
  isSideFieldType,
  keyValues,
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
import type { SourceTable } from "./types.js";

/** Rows asked for by their key at a time. */
const CHUNK = 500;

type Keyed = {
  id: string;
  externalKey: string[] | null;
  externalFormerKey: FormerKey | null;
  externalSide: string | null;
};

/** The reasons that leave a table without a key, as `carry` throws them. */
class Held extends Error {
  constructor(readonly why: KeyHeld) {
    super(why);
  }
}

const same = (left: readonly string[], right: readonly string[]) =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * Has a table go by the key its client's table has now, where nothing was
 * kept under another; else by none, the one it had kept in mind. Returns the
 * key it goes by. `types` says how the client declared each column so far.
 */
export async function takeKey(
  tx: AuditTx,
  table: Keyed,
  next: readonly string[],
  types: ReadonlyMap<string, string | null>,
): Promise<{ key: readonly string[]; held: KeyHeld | null }> {
  const former =
    table.externalFormerKey ??
    (table.externalKey ?? []).map((name) => ({
      name,
      type: types.get(name) ?? null,
    }));
  const known = former.map(({ name }) => name);
  const keeps =
    known.length > 0 &&
    !same(known, next) &&
    (table.externalSide !== null || (await rowsNamed(tx, table.id)).length > 0);
  const key = keeps ? [] : [...next];
  const held = !keeps ? null : next.length === 0 ? "none" : "waiting";
  if (
    held !== null ||
    table.externalFormerKey !== null ||
    !same(key, table.externalKey ?? [])
  ) {
    await tx
      .updateTable("dataTables")
      .set({
        externalKey: key,
        externalFormerKey: keeps ? former : null,
        externalKeyHeld: held,
      })
      .where("id", "=", table.id)
      .execute();
  }
  if (!same(key, table.externalKey ?? [])) await forgetMarks(tx, table.id);
  return { key, held };
}

/** What a copy and a watch hold of the rows, by a key they no longer have. */
async function forgetMarks(tx: AuditTx, tableId: string): Promise<void> {
  await tx
    .updateTable("externalSyncs")
    .set({ columns: null, watermark: null, refreshCount: 0 })
    .where("tableId", "=", tableId)
    .execute();
  await tx
    .updateTable("externalWatches")
    .set({ cursor: null })
    .where("tableId", "=", tableId)
    .execute();
}

/**
 * Has what is kept under a table's former key follow each row to the one its
 * client's table has now, and the table go by it. Returns why it cannot,
 * where it cannot be told: the table then stays as it is.
 */
export async function carryKept(
  db: Database,
  actorId: string,
  tableId: string,
  client: SourceTable,
): Promise<KeyHeld | null> {
  return withAudit(
    db,
    { userId: actorId, tableId, source: "web" },
    async (tx) => {
      // A change that was under way when the table lost its key ends first.
      const table = await tx
        .selectFrom("dataTables as t")
        .innerJoin("sources as s", "s.id", "t.sourceId")
        .select([
          "t.id",
          "t.physicalName",
          "t.externalFormerKey",
          "t.externalSide",
          "s.id as sourceId",
          "s.engine",
          "s.sideSchema",
        ])
        .where("t.id", "=", tableId)
        .forUpdate("t")
        .executeTakeFirst();
      const former = table?.externalFormerKey;
      if (!table || !former) return null;
      const at = (
        key: readonly string[],
        side: string | null,
      ): EngineTable => ({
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
      });
      const before = at(
        former.map(({ name }) => name),
        table.externalSide,
      );
      const ids = await rowsNamed(tx, tableId);
      let later: ReadonlyMap<string, string> = new Map();
      let side = table.externalSide;
      try {
        later = await keysNow(
          former,
          client,
          before,
          at(client.primaryKey, null),
          ids,
        );
        if (side && table.sideSchema) {
          side = await sideNow(tx, before, at(client.primaryKey, side));
        }
      } catch (error) {
        if (!(error instanceof Held)) throw error;
        // What the trail alone names holds nothing back: it is set aside.
        if (await keepsSomething(tx, tableId, side)) {
          await tx
            .updateTable("dataTables")
            .set({ externalKeyHeld: error.why })
            .where("id", "=", tableId)
            .execute();
          return error.why;
        }
      }
      await followRows(tx, {
        userId: actorId,
        tableId,
        source: "web",
        former: ids,
        later,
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
      return null;
    },
  );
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
  if (former.some(({ name }) => !types.has(name))) throw new Held("gone");
  const retyped = former.some(
    ({ name, type }) => type !== null && types.get(name) !== type,
  );
  const named = ids.filter((id) => names(before, id));
  const wanted = new Set(named);
  const later = new Map<string, string>();
  const shared = new Set<string>();
  try {
    await sourcePools().read(
      before.external?.sourceId ?? "",
      async (run) => {
        for (const chunk of chunks(named, CHUNK)) {
          for (const row of await run(buildFormerKeys(before, now, chunk))) {
            const id = String(row.former);
            if (!wanted.has(id)) continue;
            if (later.has(id)) shared.add(id);
            later.set(id, String(row.row_id));
          }
        }
      },
      { primary: true },
    );
  } catch (error) {
    // A key of another type may not even be compared with what it was.
    if (
      retyped &&
      error instanceof AppError &&
      error.code === "source_query_failed"
    ) {
      throw new Held("type");
    }
    throw error;
  }
  if (shared.size > 0) throw new Held("twice");
  if (retyped && later.size < ids.length) throw new Held("type");
  return later;
}

/** Whether `id` can name a row of the table at all. */
function names(table: EngineTable, id: string): boolean {
  try {
    return keyValues(table, id).length > 0;
  } catch {
    return false;
  }
}

/** The side table made again by the key the rows have now: its name. */
async function sideNow(
  tx: AuditTx,
  before: EngineTable,
  now: EngineTable,
): Promise<string> {
  const fields = await tx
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
