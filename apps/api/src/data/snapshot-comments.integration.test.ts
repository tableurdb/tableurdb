/**
 * The comments of a base's rows in its copies (ADR 0122), against a real
 * database: a restore point and a copy made by the instance bring each
 * thread back on its row, as it was; a file a person downloads carries
 * none, and a file from elsewhere could not bring any.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { madeNames } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { storeAttachment } from "../attachments.js";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import type { JobRow } from "../jobs.js";
import { unnoted } from "../jobs.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import { ERASED_USER_ID, eraseAccount } from "./erasure.js";
import { importBaseSnapshot } from "./base-snapshot.js";
import { addComment, deleteComment } from "./comments.js";
import { duplicateTable } from "./data-ops.js";
import { loadEngine } from "./engine.js";
import { makeRestorePoint, restoreFromPoint } from "./restore-points.js";
import { insertRows } from "./rows.js";
import { insertBase, insertTable } from "./schema-ops.js";
import { trashColumn } from "./trash.js";
import { snapshotOf } from "./snapshot.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

describe("the comments of a base's rows in its copies", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let owner = "";
  let ada = "";
  let bob = "";
  let baseId = "";
  let notes = "";
  const deps = () => ({ db, files, maxRows: 1_000_000 });
  const restoreDeps = () => ({
    ...deps(),
    maxFileBytes: 1024 * 1024,
    names: madeNames(),
  });

  async function tableOf(base: string): Promise<string> {
    const found = await db
      .selectFrom("dataTables")
      .select("id")
      .where("baseId", "=", base)
      .where("name", "=", "Notes")
      .executeTakeFirstOrThrow();
    return found.id;
  }

  /** A table's comments as a reader sees them, by their row's number. */
  async function commentsOf(tableId: string) {
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const at = (column: string) =>
      sql<
        string | null
      >`to_char(${sql.ref(column)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')`;
    const { rows } = await sql<{
      row: string;
      body: string;
      field: string | null;
      author: string;
      answers: string | null;
      createdAt: string;
      updatedAt: string | null;
      deletedAt: string | null;
      resolvedAt: string | null;
      resolvedBy: string | null;
    }>`select t."tableurdb_seq"::text as "row", c.body, f.name as "field", c.author_id::text as "author",
        p.body as "answers", ${at("c.created_at")} as "createdAt",
        ${at("c.updated_at")} as "updatedAt", ${at("c.deleted_at")} as "deletedAt",
        ${at("c.resolved_at")} as "resolvedAt", c.resolved_by::text as "resolvedBy"
      from comments c
      join ${sql.table(physicalName)} t on t.id::text = c.row_id
      left join comments p on p.id = c.parent_id
      left join data_columns f on f.id = c.column_id and f.table_id = c.table_id
      where c.table_id = ${tableId}
      order by t."tableurdb_seq", c.created_at, c.body`.execute(db);
    return rows;
  }

  beforeAll(async () => {
    const created = await createTestDatabase("snapshot_comments");
    db = created.db;
    close = created.close;
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-")));
    [owner, ada, bob] = (
      await db
        .insertInto("users")
        .values([
          { email: `owner-${suffix}@example.com`, displayName: "Owner" },
          { email: `ada-${suffix}@example.com`, displayName: "Ada" },
          { email: `bob-${suffix}@example.com`, displayName: "Bob" },
        ])
        .returning("id")
        .execute()
    ).map((row) => row.id) as [string, string, string];
    baseId = (await insertBase(db, owner, { name: "Ward" })).id;
    notes = (
      await insertTable(db, owner, {
        baseId,
        name: "Notes",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "dose", label: "Dose", fieldType: "text" },
          { name: "former", label: "Former", fieldType: "text" },
        ],
      })
    ).id;
    const { engine } = await loadEngine(db, notes, () => true);
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", notes)
      .executeTakeFirstOrThrow();
    const [first, second] = (await insertRows(
      db,
      engine,
      {
        userId: owner,
        tableId: notes,
        physicalName,
        baseId,
        reason: null,
        source: "test",
      },
      [{ name: "First" }, { name: "Second" }, { name: "Third" }],
    )) as [string, string, string];
    const day = (n: number) => `2026-11-0${String(n)}T10:00:00.000001Z`;
    const question = randomUUID();
    // What is said of a dose is on its cell.
    const { id: columnId } = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", notes)
      .where("name", "=", "dose")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("comments")
      .values([
        {
          id: question,
          tableId: notes,
          rowId: first,
          authorId: ada,
          body: "Is the dose right?",
          columnId,
          createdAt: day(1),
          resolvedAt: day(4),
          resolvedBy: owner,
        },
        {
          tableId: notes,
          rowId: first,
          authorId: owner,
          body: "Checked, it is.",
          parentId: question,
          columnId,
          createdAt: day(2),
          updatedAt: day(3),
        },
        {
          tableId: notes,
          rowId: second,
          authorId: bob,
          body: "Call the family.",
          createdAt: day(5),
        },
        {
          tableId: notes,
          rowId: second,
          authorId: ada,
          body: "Taken back.",
          createdAt: day(6),
          deletedAt: day(7),
        },
      ])
      .execute();
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("brings each thread back on its row from a restore point", async () => {
    const before = await commentsOf(notes);
    expect(before.map((comment) => comment.field)).toEqual([
      "dose",
      "dose",
      null,
      null,
    ]);
    const point = await makeRestorePoint(deps(), { userId: owner, baseId });
    const restored = await restoreFromPoint(restoreDeps(), {
      userId: owner,
      restorePointId: point.id,
      name: "Ward (restored)",
    });
    expect(await commentsOf(await tableOf(restored.baseId))).toEqual(before);
  }, 60_000);

  it("gives a comment by an account erased since the point to its placeholder", async () => {
    const point = await makeRestorePoint(deps(), { userId: owner, baseId });
    await eraseAccount(db, bob, undefined);
    const restored = await restoreFromPoint(restoreDeps(), {
      userId: owner,
      restorePointId: point.id,
      name: "Ward (restored, Bob gone)",
    });
    const after = await commentsOf(await tableOf(restored.baseId));
    expect(
      after.find((comment) => comment.body === "Call the family.")?.author,
    ).toBe(ERASED_USER_ID);
    // The erasure did the same to the base the point was made of.
    expect(await commentsOf(notes)).toEqual(after);
  }, 60_000);

  it("keeps them in a copy of the base", async () => {
    const runners = jobRunners({
      db,
      bus: { publish: async () => undefined } as never,
      files,
      log: () => undefined,
    });
    const outcome = await runners.duplicate_base({
      job: {
        id: randomUUID(),
        userId: owner,
        input: { baseId, name: "Ward (copy)", withData: true },
      } as unknown as JobRow,
      making: unnoted,
      progress: async () => undefined,
    });
    const copy = await tableOf(outcome.result?.baseId as string);
    expect(await commentsOf(copy)).toEqual(await commentsOf(notes));
  }, 60_000);

  it("keeps them in a copy of a table with its rows", async () => {
    const source = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", notes)
      .executeTakeFirstOrThrow();
    const copy = await duplicateTable(db, owner, source, {
      files,
      name: "Notes (copy)",
      withData: true,
    });
    expect(await commentsOf(copy.id)).toEqual(await commentsOf(notes));
    // A copy without its rows has nothing to put them on.
    const empty = await duplicateTable(db, owner, source, {
      files,
      name: "Notes (empty)",
      withData: false,
    });
    expect(await commentsOf(empty.id)).toEqual([]);
  }, 60_000);

  it("leaves one on a field in the trash behind with it, never on its row", async () => {
    const former = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", notes)
      .where("name", "=", "former")
      .executeTakeFirstOrThrow();
    const kept = await commentsOf(notes);
    const { rowId } = await db
      .selectFrom("comments")
      .select("rowId")
      .where("tableId", "=", notes)
      .executeTakeFirstOrThrow();
    await db
      .insertInto("comments")
      .values({
        tableId: notes,
        rowId,
        authorId: ada,
        body: "About what is gone.",
        columnId: former.id,
      })
      .execute();
    const source = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", notes)
      .executeTakeFirstOrThrow();
    await trashColumn(db, owner, source, "former");
    const point = await makeRestorePoint(deps(), { userId: owner, baseId });
    const restored = await restoreFromPoint(restoreDeps(), {
      userId: owner,
      restorePointId: point.id,
      name: "Ward (without the field)",
    });
    expect(await commentsOf(await tableOf(restored.baseId))).toEqual(kept);
    const copy = await duplicateTable(db, owner, source, {
      files,
      name: "Notes (without the field)",
      withData: true,
    });
    expect(await commentsOf(copy.id)).toEqual(kept);
  }, 60_000);

  it("brings the files a comment carries, in a copy of its base and of its table", async () => {
    const send = async (filename: string, words: string) =>
      (
        await storeAttachment(db, files, {
          tableId: notes,
          userId: ada,
          filename,
          bytes: Buffer.from(words),
        })
      ).key;
    const { rowId } = await db
      .selectFrom("comments")
      .select("rowId")
      .where("tableId", "=", notes)
      .executeTakeFirstOrThrow();
    const carried = [
      await send("scan.txt", "what was seen"),
      await send("later.txt", "what came later"),
    ];
    const { id } = await addComment(db, {
      tableId: notes,
      rowId,
      authorId: ada,
      body: "With its files",
      files: carried,
    });
    const taken = await addComment(db, {
      tableId: notes,
      rowId,
      authorId: ada,
      body: "Taken back with its file",
      files: [await send("withdrawn.txt", "what was withdrawn")],
    });
    await deleteComment(db, taken.id, ada, false);
    const carriedIn = async (table: string, body = "With its files") =>
      (
        await db
          .selectFrom("comments")
          .select("files")
          .where("tableId", "=", table)
          .where("body", "=", body)
          .executeTakeFirstOrThrow()
      ).files;
    const point = await makeRestorePoint(deps(), { userId: owner, baseId });
    // Gone from the base since, they are in the point.
    for (const key of carried) await files.delete(key);
    const restored = await restoreFromPoint(restoreDeps(), {
      userId: owner,
      restorePointId: point.id,
      name: "Ward (with files)",
    });
    const table = await tableOf(restored.baseId);
    const read = async (keys: string[]) =>
      Promise.all(
        keys.map(async (key) => {
          const file = await files.open(key);
          const meta = await db
            .selectFrom("attachments")
            .select(["tableId", "filename"])
            .where("key", "=", key)
            .executeTakeFirstOrThrow();
          return [meta.tableId, meta.filename, file && (await text(file.body))];
        }),
      );
    const whole = (tableId: string) => [
      [tableId, "scan.txt", "what was seen"],
      [tableId, "later.txt", "what came later"],
    ];
    expect(await read(await carriedIn(table))).toEqual(whole(table));
    // One deleted had let its file go.
    expect(await carriedIn(table, "Taken back with its file")).toEqual([]);

    const source = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", notes)
      .executeTakeFirstOrThrow();
    const copied = (name: string) =>
      duplicateTable(db, owner, source, { files, name, withData: true });
    // Those the store no longer has are told, and carried by nothing.
    const without = await copied("Notes (without files)");
    expect(without.filesMissing).toBe(2);
    expect(await carriedIn(without.id)).toEqual([]);
    for (const [index, words] of [
      "what was seen",
      "what came later",
    ].entries()) {
      await files.put(carried[index] ?? "", Buffer.from(words), "text/plain");
    }
    const copy = await copied("Notes (with files)");
    expect(copy.filesMissing).toBeUndefined();
    expect(await read(await carriedIn(copy.id))).toEqual(whole(copy.id));
    expect(await carriedIn(copy.id, "Taken back with its file")).toEqual([]);
    await db.deleteFrom("comments").where("id", "in", [id, taken.id]).execute();
  }, 60_000);

  it("leaves them out of a file a person downloads, and of a base made of it", async () => {
    const written = await snapshotOf(db, files, baseId, { withData: true });
    try {
      expect(written.snapshot.tables[0]?.comments).toBeUndefined();
      const imported = await importBaseSnapshot(
        db,
        files,
        owner,
        written.snapshot,
        {
          name: "Ward (imported)",
          readLines: written.readLines,
          maxRows: 1_000_000,
        },
      );
      expect(await commentsOf(await tableOf(imported.baseId))).toEqual([]);
    } finally {
      await written.close();
    }
  }, 60_000);
});
