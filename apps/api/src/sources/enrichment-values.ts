/**
 * Control-plane enrichment values (ADR 0046): fields TableurDB adds when
 * the source has no side schema. One JSON bag per client row.
 */
import type { EngineColumn } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";

/** Values keyed by field id for the given row ids. */
export async function loadEnrichmentValues(
  db: Database,
  tableId: string,
  rowIds: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  if (rowIds.length === 0) return out;
  const rows = await db
    .selectFrom("externalEnrichmentValues")
    .select(["rowId", "values"])
    .where("tableId", "=", tableId)
    .where("rowId", "in", [...rowIds])
    .execute();
  for (const row of rows) {
    out.set(row.rowId, row.values);
  }
  return out;
}

/**
 * Locks the rows' values until the transaction ends, making an empty bag
 * for a row that has none, so a write compares and changes them alone.
 */
export async function lockEnrichmentValues(
  db: Database,
  tableId: string,
  rowIds: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
  if (rowIds.length === 0) return new Map();
  const ids = [...new Set(rowIds)];
  await db
    .insertInto("externalEnrichmentValues")
    .values(ids.map((rowId) => ({ tableId, rowId })))
    .onConflict((oc) => oc.columns(["tableId", "rowId"]).doNothing())
    .execute();
  const rows = await db
    .selectFrom("externalEnrichmentValues")
    .select(["rowId", "values"])
    .where("tableId", "=", tableId)
    .where("rowId", "in", ids)
    .orderBy("rowId")
    .forUpdate()
    .execute();
  return new Map(rows.map((row) => [row.rowId, row.values]));
}

/** A bag's values under the names of the fields asked for. */
export function enrichmentRow(
  bag: Record<string, unknown> | undefined,
  columns: readonly EngineColumn[],
  names: ReadonlySet<string>,
): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const column of columns) {
    if (column.physical?.controlPlane && names.has(column.name)) {
      row[column.name] = bag?.[column.id] ?? null;
    }
  }
  return row;
}

/** Upsert field values for one row (null clears a field). */
export async function upsertEnrichmentValues(
  db: Database,
  input: {
    tableId: string;
    rowId: string;
    userId: string | null;
    patch: Record<string, unknown>;
  },
): Promise<void> {
  const keys = Object.keys(input.patch);
  if (keys.length === 0) return;
  await db
    .insertInto("externalEnrichmentValues")
    .values({
      tableId: input.tableId,
      rowId: input.rowId,
      values: input.patch,
      updatedBy: input.userId,
    })
    .onConflict((oc) =>
      oc.columns(["tableId", "rowId"]).doUpdateSet({
        values: sql`coalesce("external_enrichment_values"."values", '{}'::jsonb) || excluded.values`,
        updatedAt: sql`now()`,
        updatedBy: input.userId,
      }),
    )
    .execute();
}

/** Takes away what is kept for these rows, which are gone. */
export async function forgetEnrichmentValues(
  db: Database,
  tableId: string,
  rowIds: readonly string[],
): Promise<void> {
  if (rowIds.length === 0) return;
  await db
    .deleteFrom("externalEnrichmentValues")
    .where("tableId", "=", tableId)
    .where("rowId", "in", [...new Set(rowIds)])
    .execute();
}
