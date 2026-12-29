/**
 * The files a table's cells hold, as a release keeps them and a removal
 * deletes them: read page by page, every page in one snapshot.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database, DB } from "@tableurdb/db";
import {
  Kysely,
  PostgresDialect,
  type PostgresPool,
  type PostgresPoolClient,
  sql,
} from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeAttachment } from "../attachments.js";
import { DiskStore } from "../files/index.js";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { loadEngine } from "./engine.js";
import { insertRows } from "./rows.js";
import { insertBase, insertTable } from "./schema-ops.js";
import { columnAttachmentKeys } from "./column-files.js";

const suffix = randomBytes(6).toString("hex");

/**
 * A database whose first read of a field's values is followed, before its
 * next statement, by `meanwhile`, written on another connection.
 */
function readingWhile(url: string, meanwhile: () => Promise<void>) {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  const own: PostgresPool = pool;
  let done = false;
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({
      pool: {
        Client: own.Client,
        options: own.options,
        connect: async () => {
          const client = await pool.connect();
          const query = async (text: string, values: readonly unknown[]) => {
            const result = await client.query(text, [...values]);
            if (!done && text.includes(" is not null")) {
              done = true;
              await meanwhile();
            }
            return result;
          };
          return {
            query,
            release: () => {
              client.release();
            },
          } as unknown as PostgresPoolClient;
        },
        end: () => pool.end(),
      },
    }),
  });
  return db;
}

describe("the files a table's cells hold", () => {
  let db: Database;
  let url = "";
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let tableId = "";
  let physical = "";
  const key = { one: "", two: "", three: "" };

  beforeAll(async () => {
    const created = await createTestDatabase("table_files");
    db = created.db;
    url = created.url;
    close = created.close;
    const files = new DiskStore(
      await mkdtemp(join(tmpdir(), "tableurdb-table-files-")),
    );
    owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.com`, displayName: "Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const baseId = (await insertBase(db, owner, { name: "Dossiers" })).id;
    tableId = (
      await insertTable(db, owner, {
        baseId,
        name: "Docs",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "files", label: "Files", fieldType: "attachment" },
        ],
      })
    ).id;
    for (const name of ["one", "two", "three"] as const) {
      key[name] = (
        await storeAttachment(db, files, {
          tableId,
          userId: owner,
          filename: `${name}.txt`,
          bytes: Buffer.alloc(16, 1),
        })
      ).key;
    }
    const { engine, rows } = await loadEngine(db, tableId, () => true);
    physical =
      rows.tables.find((item) => item.id === tableId)?.physicalName ?? "";
    const meta = {
      userId: owner,
      tableId,
      physicalName: physical,
      baseId,
      reason: null,
      source: "test",
    };
    // One row at a time: each a later id than the one before.
    await insertRows(db, engine, meta, [{ name: "A", files: [key.one] }]);
    await insertRows(db, engine, meta, [{ name: "B", files: [key.two] }]);
    await insertRows(db, engine, meta, [{ name: "C", files: [key.three] }]);
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("finds each file once, a page a row, when one moves to a row already read", async () => {
    const reader = readingWhile(url, async () => {
      // After the first page, row A: C's file moves to A, and A's row
      // changes place in the table. Read again page by page, C no longer
      // holds it and A was read already; by place, B would be skipped.
      await withAudit(db, { userId: owner, tableId, source: "test" }, (tx) =>
        sql`update ${sql.table(physical)} set files = case name when 'A' then array[${key.one}, ${key.three}]::text[] end where name in ('A', 'C')`.execute(
          tx,
        ),
      );
    });
    try {
      const keys = await columnAttachmentKeys(reader, physical, ["files"], 1);
      expect([...keys].sort()).toEqual([key.one, key.two, key.three].sort());
    } finally {
      await reader.destroy();
    }
    // The move happened: read alone now, the keys are where it put them.
    expect(
      [...(await columnAttachmentKeys(db, physical, ["files"], 1))].sort(),
    ).toEqual([key.one, key.three, key.two].sort());
  });

  it("reads every page of each field it is given, a single value as a list of one", async () => {
    expect(await columnAttachmentKeys(db, physical, [], 1)).toEqual([]);
    const twice = await columnAttachmentKeys(
      db,
      physical,
      ["files", "files"],
      1,
    );
    expect(twice).toHaveLength(6);
    await expect(
      columnAttachmentKeys(db, physical, ["name"], 1),
    ).resolves.toEqual(["A", "B", "C"]);
  });
});
