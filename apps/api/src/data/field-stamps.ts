/**
 * The last change of chosen fields (ADR 0274): which fields a "Last
 * modified" or a "Last modified by" may follow, and the columns that keep
 * when, and by whom, on one of TableurDB's own tables.
 */
import {
  AppError,
  buildSetStamps,
  type ColumnConfig,
  fieldStampOf,
  type FieldStamp,
  type FieldType,
  isFollowable,
  REMOVED_FIELD,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { type AuditTx, runRows } from "./audit-context.js";
import { columnConfig } from "./engine.js";

/**
 * Refuses to follow a field the table lacks, or one the row does not hold.
 * `later`: the names let through, as those of the links a copy is to take.
 */
export function assertFollowable(
  own: ReadonlyArray<{ name: string; fieldType: FieldType }>,
  watch: ColumnConfig["watch"],
  later: readonly string[] = [],
): void {
  for (const name of watch ?? []) {
    if (later.includes(name)) continue;
    const followed = own.find((column) => column.name === name);
    if (!followed) throw new AppError("unknown_column", name);
    if (!isFollowable(followed.fieldType)) {
      throw new AppError("field_not_followed", name);
    }
  }
}

/**
 * What the table keeps, by its fields. Those in the trash are of them: one
 * that comes back has missed nothing.
 */
export async function stampsOf(
  db: Database | AuditTx,
  tableId: string,
): Promise<FieldStamp[]> {
  const columns = await db
    .selectFrom("dataColumns")
    .select(["name", "fieldType", "config"])
    .where("tableId", "=", tableId)
    .orderBy("position")
    .orderBy("id")
    .execute();
  const held = new Set(
    columns
      .filter((column) => isFollowable(column.fieldType))
      .map((column) => column.name),
  );
  return columns.flatMap((column) => {
    const stamp = fieldStampOf({ ...column, config: columnConfig(column) });
    return stamp
      ? [{ ...stamp, fields: stamp.fields.filter((name) => held.has(name)) }]
      : [];
  });
}

/**
 * Gives the table the columns its fields ask for, and no other. Under the
 * table's lock on its fields (`lockColumnPositions`), taken first: of two
 * changes at once, the second would drop the column the first one made.
 */
export async function settleStamps(
  tx: AuditTx,
  table: { id: string; physicalName: string },
): Promise<void> {
  const stamps = await stampsOf(tx, table.id);
  await runRows(tx, buildSetStamps({ table: table.physicalName, stamps }));
}

/**
 * The fields followed where some of them are not: one deleted for good, or
 * left behind by a copy, is marked where it was, as in any setting that names
 * it. Following none, a field would tell the last change of the whole row.
 */
export function watchWithin(
  watch: readonly string[],
  has: (name: string) => boolean,
): string[] {
  return [...new Set(watch.map((name) => (has(name) ? name : REMOVED_FIELD)))];
}

/**
 * A field deleted for good is followed no more, and marked where it was: one
 * made later under its name is another. What follows it, in the trash or not,
 * goes on with the others, and keeps the dates it has.
 */
export async function forgetFollowed(
  tx: AuditTx,
  table: { id: string; physicalName: string },
  name: string,
): Promise<void> {
  const following = await tx
    .selectFrom("dataColumns")
    .select(["id", "fieldType", "config"])
    .where("tableId", "=", table.id)
    .where(sql<boolean>`config -> 'watch' ? ${name}`)
    .execute();
  for (const column of following) {
    const { watch = [] } = columnConfig(column);
    await tx
      .updateTable("dataColumns")
      .set({
        config: {
          ...column.config,
          watch: watchWithin(watch, (other) => other !== name),
        },
      })
      .where("id", "=", column.id)
      .execute();
  }
  if (following.length > 0) await settleStamps(tx, table);
}

/**
 * Writes what changes how a field's values are said, and is nobody's change
 * of them, or puts back what a row held: when they last changed stays told.
 */
export async function keepingStamps(
  tx: AuditTx,
  write: () => Promise<unknown>,
): Promise<void> {
  const keep = (on: string) =>
    sql`select set_config('tableurdb.keep_stamps', ${on}, true)`.execute(tx);
  await keep("on");
  await write();
  await keep("");
}
