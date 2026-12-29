import { buildNonNullValues, MAX_READ_LIMIT } from "@tableurdb/core";
import { runStatement, type Database } from "@tableurdb/db";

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
