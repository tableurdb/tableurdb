/**
 * A row of a client's table is named by its key, and by that key alone: its
 * id names another row, or none, once the table goes by another (ADR 0312).
 * What is kept under an id is kept in a transaction that holds the table to
 * the key the id was read by: the rows take no other until it ends.
 */
import { AppError } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";

/** Whether a table still goes by this key, and does until `tx` ends. */
export async function keyStands(
  tx: Database,
  tableId: string,
  key: readonly string[],
): Promise<boolean> {
  const table = tx
    .selectFrom("dataTables")
    .select("externalKey")
    .where("id", "=", tableId);
  const stands = async (read: typeof table) =>
    JSON.stringify((await read.executeTakeFirst())?.externalKey) ===
    JSON.stringify(key);
  // Read first without a lock: once the table has left that key, its rows are
  // renamed under one, which may wait for what this transaction holds.
  return (await stands(table)) && (await stands(table.forShare()));
}

/**
 * Refuses what is to be kept for a row read by a key that its table no longer
 * goes by. Without a key, the table is TableurDB's own: its rows keep their
 * ids for good.
 */
export async function holdKey(
  tx: Database,
  tableId: string,
  key: readonly string[] | null | undefined,
): Promise<void> {
  if (!key) return;
  if (key.length === 0) throw new AppError("external_table_no_key");
  if (!(await keyStands(tx, tableId, key))) {
    throw new AppError("source_rows_rekeyed");
  }
}
