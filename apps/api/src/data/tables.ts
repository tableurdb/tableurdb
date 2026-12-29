import {
  AppError,
  buildDropColumn,
  buildDropTable,
  buildNonNullValues,
  MAX_READ_LIMIT,
} from "@tableurdb/core";
import { runStatement, type Database } from "@tableurdb/db";
import { deleteFiles, type FileStore } from "../files/index.js";
import { runRows, withAudit } from "./audit-context.js";
import { lockColumnPositions } from "./column-lock.js";
import { forgetFollowed } from "./field-stamps.js";

/**
 * Attachment keys held by some columns of a table: those a release keeps,
 * those a field's purge deletes. Read page by page along the rows' ids, every
 * page in one snapshot: a key a change moves from one row to another while
 * the pages are read is still found once.
 */
export async function columnAttachmentKeys(
  db: Database,
  physicalName: string,
  columnNames: readonly string[],
  page: number = MAX_READ_LIMIT,
): Promise<string[]> {
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .setAccessMode("read only")
    .execute(async (tx) => {
      const keys: string[] = [];
      for (const name of columnNames) {
        let after: string | undefined;
        for (;;) {
          const statement = buildNonNullValues({
            table: physicalName,
            column: name,
            limit: page,
            ...(after === undefined ? {} : { after }),
          });
          const result = await runStatement(tx, statement);
          for (const row of result) {
            const value: unknown = row.value;
            for (const key of Array.isArray(value) ? value : [value]) {
              if (typeof key === "string") keys.push(key);
            }
          }
          const last = result.at(-1);
          if (!last || result.length < page) break;
          after = String(last.id);
        }
      }
      return keys;
    });
}

export async function removeTable(
  db: Database,
  files: FileStore,
  userId: string,
  tableId: string,
  onAttachmentError: (error: unknown) => void,
): Promise<void> {
  const table = await db
    .selectFrom("dataTables")
    .selectAll()
    .where("id", "=", tableId)
    .executeTakeFirst();
  if (!table) {
    throw new AppError("no_row");
  }
  // Its files, in its cells or in what is said of its rows.
  const sent = await db
    .selectFrom("attachments")
    .select(["key", "thumbKey"])
    .where("tableId", "=", table.id)
    .execute();
  const keys = sent.flatMap((file) =>
    file.thumbKey ? [file.key, file.thumbKey] : [file.key],
  );

  const incoming = await db
    .selectFrom("relations as r")
    .innerJoin("dataColumns as c", "c.id", "r.fromColumnId")
    .innerJoin("dataTables as t", "t.id", "c.tableId")
    .select([
      "r.kind",
      "r.junctionName",
      "c.id as columnId",
      "c.name as columnName",
      "c.tableId as sourceTableId",
      "t.physicalName as sourcePhysical",
      "t.storage as sourceStorage",
    ])
    .where("r.toTableId", "=", table.id)
    .execute();
  const outgoing = await db
    .selectFrom("relations as r")
    .innerJoin("dataColumns as c", "c.id", "r.fromColumnId")
    .select("r.junctionName")
    .where("c.tableId", "=", table.id)
    .execute();

  const others = new Map(
    incoming
      .filter((link) => link.sourceTableId !== table.id)
      .filter((link) => link.sourceStorage === "native")
      .map((link) => [link.sourceTableId, link.sourcePhysical]),
  );
  await withAudit(db, { userId, tableId: table.id }, async (tx) => {
    for (const id of [...others.keys()].sort((a, b) => (a < b ? -1 : 1))) {
      await lockColumnPositions(tx, id);
    }
    for (const link of incoming) {
      if (link.junctionName) {
        await runRows(tx, buildDropTable(link.junctionName));
      }
      if (link.sourceTableId === table.id) {
        continue;
      }
      // A client's table has no column of TableurDB's to drop.
      if (link.kind === "one_to_many" && link.sourceStorage === "native") {
        await runRows(
          tx,
          buildDropColumn({
            table: link.sourcePhysical,
            column: link.columnName,
          }),
        );
      }
      await tx
        .deleteFrom("dataColumns")
        .where("id", "=", link.columnId)
        .execute();
      const physicalName = others.get(link.sourceTableId);
      if (physicalName) {
        const source = { id: link.sourceTableId, physicalName };
        await forgetFollowed(tx, source, link.columnName);
      }
    }

    for (const link of outgoing) {
      if (!link.junctionName) {
        continue;
      }
      await runRows(tx, buildDropTable(link.junctionName));
    }

    // A client's table stays in the client's database: only the catalog
    // forgets it.
    if (table.storage === "native") {
      await runRows(tx, buildDropTable(table.physicalName));
    }
    await tx
      .deleteFrom("attributions")
      .where("scope", "=", "table")
      .where("scopeId", "=", table.id)
      .execute();
    await tx.deleteFrom("dataTables").where("id", "=", table.id).execute();
  });
  await deleteFiles(files, keys, onAttachmentError);
}

export async function removeBase(
  db: Database,
  files: FileStore,
  userId: string,
  baseId: string,
  onAttachmentError: (error: unknown) => void,
): Promise<void> {
  const tableRows = await db
    .selectFrom("dataTables")
    .select("id")
    .where("baseId", "=", baseId)
    .execute();
  for (const table of tableRows) {
    await removeTable(db, files, userId, table.id, onAttachmentError);
  }
  // Its restore points' lines go with the base, then their files: one the
  // store fails to delete is the orphan sweep's.
  const points = await db
    .selectFrom("restorePoints")
    .select("fileKey")
    .where("baseId", "=", baseId)
    .execute();
  await withAudit(db, { userId }, async (tx) => {
    await tx
      .deleteFrom("attributions")
      .where("scope", "=", "base")
      .where("scopeId", "=", baseId)
      .execute();
    await tx.deleteFrom("bases").where("id", "=", baseId).execute();
  });
  await deleteFiles(
    files,
    points.map((point) => point.fileKey),
    onAttachmentError,
  );
}
