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
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type AuditTx, runRows } from "./audit-context.js";
import { columnConfig } from "./engine.js";

/**
 * Refuses to follow a field the table lacks, or one the row does not hold.
 * `later`: the links about to be made, on a table that is a copy.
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

/** Gives the table the columns its fields ask for, and no other. */
export async function settleStamps(
  tx: AuditTx,
  table: { id: string; physicalName: string },
): Promise<void> {
  const stamps = await stampsOf(tx, table.id);
  await runRows(tx, buildSetStamps({ table: table.physicalName, stamps }));
}
