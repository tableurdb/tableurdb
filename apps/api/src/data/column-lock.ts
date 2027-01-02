import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { type AuditContext, type AuditTx, withAudit } from "./audit-context.js";

/**
 * A table's line for the changes of its fields: one at a time, from here to
 * its commit. Taken first in the transaction, before any row it locks and
 * before what the change is planned on is read: of two at once, each would
 * miss what the other left.
 */
export async function lockColumnPositions(
  tx: AuditTx,
  tableId: string,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtext(${`columns:${tableId}`}))`.execute(
    tx,
  );
}

/**
 * Where a change of a table's fields begins: `change` reads what it is
 * planned on, checks it and writes it, in one transaction that holds the
 * table's line, and those of the tables whose fields it changes `too`.
 */
export async function changeFields<T>(
  db: Database,
  {
    too = [],
    ...context
  }: AuditContext & { tableId: string; too?: readonly string[] },
  change: (tx: AuditTx) => Promise<T>,
): Promise<T> {
  // In one order, whoever asks: two that hold each other's never end.
  const tables = [...new Set([context.tableId, ...too])].sort((a, b) =>
    a < b ? -1 : 1,
  );
  return withAudit(db, context, async (tx) => {
    for (const id of tables) await lockColumnPositions(tx, id);
    return change(tx);
  });
}

/** The tables with a link to this one: their fields may name this one's. */
export async function tablesLinkedTo(
  db: Database,
  tableId: string,
): Promise<string[]> {
  const links = await db
    .selectFrom("relations as r")
    .innerJoin("dataColumns as c", "c.id", "r.fromColumnId")
    .select("c.tableId")
    .distinct()
    .where("r.toTableId", "=", tableId)
    .execute();
  return links.map((link) => link.tableId);
}
