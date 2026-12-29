/**
 * The files of a table in its copy (ADR 0280), against a real database and a
 * store of files on disk: each into a file of the copy's own, those there is
 * room for, and none named that did not come.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DUPLICATE_CHUNK } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { storeAttachment } from "../attachments.js";
import { DiskStore } from "../files/index.js";
import { baseStorage } from "../files/release.js";
import { readFile, type FileStore } from "../files/store.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { withAudit } from "./audit-context.js";
import { addComment, deleteComment } from "./comments.js";
import { duplicateTable } from "./data-ops.js";
import { loadEngine } from "./engine.js";
import { deleteRows, insertRows, restoreRows } from "./rows.js";
import { insertBase, insertTable } from "./schema-ops.js";
import { trashColumn } from "./trash.js";

describe("the files of a table in its copy", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let owner = "";
  let ada = "";
  let baseId = "";
  let shelf = "";
  /** What was sent: two files on several rows, one the store then lost. */
  const sent = { scan: "", bill: "", lost: "" };

  const tableRow = (id: string) =>
    db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  const send = async (filename: string, bytes: Buffer | string) =>
    (
      await storeAttachment(db, files, {
        tableId: shelf,
        userId: ada,
        filename,
        bytes: Buffer.from(bytes),
      })
    ).key;
  /** A table's cells of files, each file by what the store has of it. */
  const cells = async (id: string) => {
    const { physicalName } = await tableRow(id);
    const { rows } = await sql<{
      title: string;
      files: string[] | null;
      more: string[] | null;
    }>`select "title", "files", "more" from ${sql.table(physicalName)}
       order by "tableurdb_seq"`.execute(db);
    return Promise.all(
      rows.map(async (row) => [
        row.title,
        ...(await Promise.all([row.files, row.more].map(wordsOf))),
      ]),
    );
  };
  const wordsOf = async (keys: string[] | null) =>
    keys &&
    Promise.all(
      keys.map(async (key) =>
        (await readFile(files, key, 1024))?.bytes.toString(),
      ),
    );
  const sizes = (id: string) =>
    db
      .selectFrom("attachments")
      .select(["filename", "mime", "size", "createdBy", "thumbKey"])
      .where("tableId", "=", id)
      .orderBy("filename")
      .execute();
  /** Writes the files of the row that has none. */
  const setFiles = async (value: string[] | null) => {
    const { physicalName } = await tableRow(shelf);
    await withAudit(db, { userId: ada, tableId: shelf, source: "web" }, (tx) =>
      sql`update ${sql.table(physicalName)} set "files" = ${value}::text[]
          where "title" = 'none'`.execute(tx),
    );
  };
  /** A comment on the table's first row, with these files. */
  const say = async (body: string, keys: string[]) => {
    const { rows } = await sql<{ id: string }>`select id::text from ${sql.table(
      (await tableRow(shelf)).physicalName,
    )} order by "tableurdb_seq" limit 1`.execute(db);
    return addComment(db, {
      tableId: shelf,
      rowId: rows[0]?.id ?? "",
      authorId: ada,
      body,
      files: keys,
    });
  };
  const saidOf = (id: string) =>
    db
      .selectFrom("comments")
      .select(["body", "files"])
      .where("tableId", "=", id)
      .where("deletedAt", "is", null)
      .execute();
  const stored = async () => {
    const keys: string[] = [];
    for await (const entry of files.list()) keys.push(entry.key);
    return keys.sort((a, b) => (a < b ? -1 : 1));
  };
  const copy = async (
    input: {
      store?: FileStore;
      onProgress?: () => Promise<void>;
    } = {},
  ) =>
    duplicateTable(db, owner, await tableRow(shelf), {
      files: input.store ?? files,
      name: `Shelf ${randomBytes(4).toString("hex")}`,
      withData: true,
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    });

  beforeAll(async () => {
    const created = await createTestDatabase("copied_files");
    db = created.db;
    close = created.close;
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-copied-")));
    [owner = "", ada = ""] = (
      await db
        .insertInto("users")
        .values([
          { email: "owner@example.org", displayName: "Owner" },
          { email: "ada@example.org", displayName: "Ada" },
        ])
        .returning("id")
        .execute()
    ).map((row) => row.id);
    baseId = (await insertBase(db, owner, { name: "Shop" })).id;
    shelf = (
      await insertTable(db, owner, {
        baseId,
        name: "Shelf",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "files", label: "Files", fieldType: "attachment" },
          { name: "more", label: "More", fieldType: "attachment" },
        ],
      })
    ).id;
    sent.scan = await send("scan.txt", "what was seen");
    sent.bill = await send("bill.txt", "what is owed");
    sent.lost = await send("lost.txt", "what was lost");
    await files.delete(sent.lost);
    const source = await tableRow(shelf);
    const { engine } = await loadEngine(db, shelf, () => true);
    await insertRows(
      db,
      engine,
      {
        userId: ada,
        tableId: shelf,
        physicalName: source.physicalName,
        baseId,
        reason: null,
        source: "test",
      },
      [
        { title: "both", files: [sent.scan, sent.bill], more: null },
        { title: "turned", files: [sent.bill, sent.scan], more: [sent.scan] },
        { title: "none", files: null, more: null },
        { title: "lost", files: [sent.lost], more: [sent.lost, sent.bill] },
      ],
    );
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  const WORDS = [
    ["both", ["what was seen", "what is owed"], null],
    ["turned", ["what is owed", "what was seen"], ["what was seen"]],
    ["none", null, null],
    ["lost", null, ["what is owed"]],
  ];

  it("go with the rows, each into a file of the copy's own, in the order of its cell", async () => {
    const made = await copy();
    expect(made).toMatchObject({ rows: 4, filesMissing: 1 });
    expect(made.filesNoRoom).toBeUndefined();
    // One the store lost is told, and named by no cell.
    expect(await cells(made.id)).toEqual(WORDS);
    // A file two rows hold is one, of whoever made the copy.
    const file = { mime: "text/plain", createdBy: owner, thumbKey: null };
    expect(await sizes(made.id)).toEqual([
      { ...file, filename: "bill.txt", size: "12" },
      { ...file, filename: "scan.txt", size: "13" },
    ]);
    // It keeps them when the table lets one go.
    await files.delete(sent.scan);
    expect((await cells(made.id))[0]).toEqual(WORDS[0]);
    await files.put(sent.scan, Buffer.from("what was seen"), "text/plain");
  });

  it("are the table's own: a key of another table's file brings nothing", async () => {
    const other = await insertTable(db, owner, {
      baseId,
      name: "Private",
      columns: [{ name: "files", label: "Files", fieldType: "attachment" }],
    });
    const { key } = await storeAttachment(db, files, {
      tableId: other.id,
      userId: owner,
      filename: "private.txt",
      bytes: Buffer.from("what is private"),
    });
    await setFiles([key]);
    const made = await copy();
    await setFiles(null);
    expect(made).toMatchObject({ rows: 4, filesMissing: 2 });
    expect(await cells(made.id)).toEqual(WORDS);
    expect((await sizes(made.id)).map((file) => file.filename)).toEqual([
      "bill.txt",
      "scan.txt",
    ]);
  });

  it("are copied once each, whether a cell or a comment holds them", async () => {
    const comment = await say("See the bill again", [sent.bill]);
    const made = await copy();
    await db.deleteFrom("comments").where("id", "=", comment.id).execute();
    const [said] = await saidOf(made.id);
    const bill = (await sizes(made.id)).find(
      (file) => file.filename === "bill.txt",
    );
    expect(await wordsOf(said?.files ?? null)).toEqual(["what is owed"]);
    expect(bill).toBeDefined();
    expect(await cells(made.id)).toEqual(WORDS);
  });

  it("go into another base, and count there", async () => {
    const elsewhere = (await insertBase(db, owner, { name: "Elsewhere" })).id;
    const here = await baseStorage(db, baseId);
    const made = await duplicateTable(db, owner, await tableRow(shelf), {
      files,
      name: "Shelf",
      withData: true,
      into: {
        baseId: elsewhere,
        reader: {
          userId: owner,
          bindings: await loadBindings(db, owner),
        },
      },
    });
    expect(await cells(made.id)).toEqual(WORDS);
    expect(await baseStorage(db, elsewhere)).toBe(25);
    expect(await baseStorage(db, baseId)).toBe(here);
  });

  it("bring an image's thumbnail", async () => {
    // A PNG of one point.
    const point = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    const key = await send("point.png", point);
    await setFiles([key]);
    const made = await copy();
    await setFiles(null);
    const image = (await sizes(made.id)).find(
      (file) => file.filename === "point.png",
    );
    expect(image?.thumbKey).toMatch(/^att/);
    const thumb = await readFile(files, image?.thumbKey ?? "", 4096);
    expect(thumb?.contentType).toBe("image/webp");
  });

  it("stay behind, all of them, when a quota has no room, and the copy says so", async () => {
    const said = await say("See the bill", [
      await send("said.txt", "what was said"),
    ]);
    // One taken back asks for no room.
    const gone = await say("Never mind", [
      await send("gone.txt", "what was taken back"),
    ]);
    await deleteComment(db, gone.id, ada, false);
    const before = await stored();
    await writeSettings(db, owner, { limits: { "storage.base_mib": 1 } });
    // What the base holds already leaves less than the copy asks.
    const heavy = await db
      .insertInto("attachments")
      .values({
        key: `att${"h".repeat(32)}`,
        tableId: shelf,
        filename: "heavy.bin",
        mime: "application/octet-stream",
        size: 1024 * 1024 - (await baseStorage(db, baseId)) - 40,
        createdBy: ada,
      })
      .returning("key")
      .executeTakeFirstOrThrow();
    try {
      const made = await copy();
      // The scan, the bill, the one lost and the comment's.
      expect(made).toMatchObject({ rows: 4, filesNoRoom: 4 });
      expect(made.filesMissing).toBeUndefined();
      expect(await cells(made.id)).toEqual(
        WORDS.map(([title]) => [title, null, null]),
      );
      expect(await saidOf(made.id)).toEqual([
        { body: "See the bill", files: [] },
      ]);
      expect(await sizes(made.id)).toEqual([]);
      expect(await stored()).toEqual(before);
    } finally {
      await writeSettings(db, owner, { limits: {} });
      await db.deleteFrom("attachments").where("key", "=", heavy.key).execute();
      await db
        .deleteFrom("comments")
        .where("id", "in", [said.id, gone.id])
        .execute();
    }
  });

  it("are named by no row when the room goes while they are copied", async () => {
    const before = await stored();
    await writeSettings(db, owner, { limits: { "storage.base_mib": 1 } });
    const heavy = `att${"i".repeat(32)}`;
    const room = 1024 * 1024 - (await baseStorage(db, baseId));
    // Someone else sends a file once the copy asked whether its own fit.
    class Overtaken extends DiskStore {
      override async copy(from: string, to: string) {
        await db
          .insertInto("attachments")
          .values({
            key: heavy,
            tableId: shelf,
            filename: "heavy.bin",
            mime: "application/octet-stream",
            size: room,
            createdBy: ada,
          })
          .onConflict((conflict) => conflict.doNothing())
          .execute();
        return super.copy(from, to);
      }
    }
    try {
      const made = await copy({ store: new Overtaken(files.root) });
      // The one the store lost is missing all the same.
      expect(made).toMatchObject({ rows: 4, filesMissing: 1, filesNoRoom: 2 });
      expect(await cells(made.id)).toEqual(
        WORDS.map(([title]) => [title, null, null]),
      );
      // What was copied for nothing is gone.
      expect(await stored()).toEqual(before);
    } finally {
      await writeSettings(db, owner, { limits: {} });
      await db.deleteFrom("attachments").where("key", "=", heavy).execute();
    }
  });

  /** A table of one row more than a statement copies, a file on its first. */
  const longTable = async (name: string) => {
    const { id } = await insertTable(db, owner, {
      baseId,
      name,
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "files", label: "Files", fieldType: "attachment" },
      ],
    });
    const sendTo = async (filename: string) =>
      (
        await storeAttachment(db, files, {
          tableId: id,
          userId: owner,
          filename,
          bytes: Buffer.from(filename),
        })
      ).key;
    const first = await sendTo("first.txt");
    const table = await tableRow(id);
    const rowsOf = sql.table(table.physicalName);
    const write = (statement: ReturnType<typeof sql>) =>
      withAudit(db, { userId: owner, tableId: id, source: "web" }, (tx) =>
        statement.execute(tx),
      );
    await write(sql`insert into ${rowsOf} ("title", "files")
      select s.n::text, case when s.n = 1 then array[${first}] end
      from generate_series(1, ${DUPLICATE_CHUNK + 1}::int) as s(n) order by s.n`);
    /** Copies it, `meanwhile` played once, as the store copies a file. */
    const copyWhile = async (meanwhile: () => Promise<unknown>) => {
      let played = false;
      class Slow extends DiskStore {
        override async copy(from: string, to: string) {
          if (!played) {
            played = true;
            await meanwhile();
          }
          return super.copy(from, to);
        }
      }
      const made = await duplicateTable(db, owner, table, {
        files: new Slow(files.root),
        name: `${name} (copy)`,
        withData: true,
      });
      const { rows } = await sql<{
        title: string;
        files: string[] | null;
      }>`select "title", "files" from ${sql.table((await tableRow(made.id)).physicalName)}
         order by "tableurdb_seq"`.execute(db);
      return { made, rows };
    };
    return { id, table, first, rowsOf, write, sendTo, copyWhile };
  };

  it("take nothing from the rows after those deleted while they are copied", async () => {
    const { rowsOf, write, copyWhile } = await longTable("Long");
    const { made, rows } = await copyWhile(() =>
      write(
        sql`delete from ${rowsOf} where "title"::int <= ${DUPLICATE_CHUNK}`,
      ),
    );
    expect(made.rows).toBe(1);
    expect(rows).toEqual([{ title: String(DUPLICATE_CHUNK + 1), files: null }]);
  });

  it("take no row's place from one put back while they are copied", async () => {
    const { id, table, rowsOf, copyWhile } = await longTable("Put back");
    const { engine } = await loadEngine(db, id, () => true);
    const context = {
      userId: owner,
      tableId: id,
      physicalName: table.physicalName,
      baseId,
      reason: null,
      source: "test",
    };
    const second = await sql<{
      id: string;
    }>`select id::text from ${rowsOf} where "title" = '2'`.execute(db);
    const ids = second.rows.map((row) => row.id);
    await deleteRows(db, context, ids);
    const { made, rows } = await copyWhile(() =>
      restoreRows(db, engine, context, ids),
    );
    expect(made.rows).toBe(DUPLICATE_CHUNK + 1);
    expect(rows.map((row) => row.title)).toEqual(
      Array.from({ length: DUPLICATE_CHUNK + 1 }, (_, at) => String(at + 1)),
    );
  });

  it("bring one given to a row or said in a comment while the others are copied", async () => {
    const { id, rowsOf, write, sendTo, copyWhile } = await longTable("Given");
    const given = await sendTo("given.txt");
    const { made, rows } = await copyWhile(() =>
      write(
        sql`update ${rowsOf} set "files" = array[${given}] where "title" = '2'`,
      ),
    );
    expect(made.filesMissing).toBeUndefined();
    expect(await wordsOf(rows[1]?.files ?? null)).toEqual(["given.txt"]);

    // A comment's file is copied once the rows are there.
    const [asked, answered] = [
      await sendTo("asked.txt"),
      await sendTo("answered.txt"),
    ];
    const row = await sql<{
      id: string;
    }>`select id::text from ${rowsOf} where "title" = '1'`.execute(db);
    const comment = (body: string, key: string) =>
      addComment(db, {
        tableId: id,
        rowId: row.rows[0]?.id ?? "",
        authorId: owner,
        body,
        files: [key],
      });
    await comment("Which one?", asked);
    class Answered extends DiskStore {
      override async copy(from: string, to: string) {
        if (from === asked) await comment("This one", answered);
        return super.copy(from, to);
      }
    }
    const again = await duplicateTable(db, owner, await tableRow(id), {
      files: new Answered(files.root),
      name: "Given (again)",
      withData: true,
    });
    expect(again.filesMissing).toBeUndefined();
    const said = await saidOf(again.id);
    expect(
      new Map(
        await Promise.all(
          said.map(
            async (one) => [one.body, await wordsOf(one.files)] as const,
          ),
        ),
      ),
    ).toEqual(
      new Map([
        ["Which one?", ["asked.txt"]],
        ["This one", ["answered.txt"]],
      ]),
    );
  });

  it("are told once: one there is nothing of is missing, whatever room is left after", async () => {
    const { table, first, rowsOf, write, sendTo } = await longTable("Twice");
    const kept = await sendTo("kept.txt");
    await write(
      sql`update ${rowsOf} set "files" = array[${first}, ${sent.scan}, ${kept}] where "title" = ${String(DUPLICATE_CHUNK + 1)}`,
    );
    await files.delete(first);
    await writeSettings(db, owner, { limits: { "storage.base_mib": 1 } });
    const heavy = `att${"j".repeat(32)}`;
    const room = 1024 * 1024 - (await baseStorage(db, baseId));
    // The room goes with the second file, once the first is known to be lost.
    class Overtaken extends DiskStore {
      override async copy(from: string, to: string) {
        if (from === kept) {
          await db
            .insertInto("attachments")
            .values({
              key: heavy,
              tableId: shelf,
              filename: "heavy.bin",
              mime: "application/octet-stream",
              size: room,
              createdBy: ada,
            })
            .execute();
        }
        return super.copy(from, to);
      }
    }
    try {
      const made = await duplicateTable(db, owner, table, {
        files: new Overtaken(files.root),
        name: "Twice (copy)",
        withData: true,
      });
      // Lost by the store, and another table's.
      expect(made).toMatchObject({ filesMissing: 2, filesNoRoom: 1 });
    } finally {
      await writeSettings(db, owner, { limits: {} });
      await db.deleteFrom("attachments").where("key", "=", heavy).execute();
    }
  });

  it("ask no room for a comment that stays behind with its field", async () => {
    const { id } = await insertTable(db, owner, {
      baseId,
      name: "Left behind",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "files", label: "Files", fieldType: "attachment" },
        { name: "more", label: "More", fieldType: "text" },
      ],
    });
    const sendTo = async (filename: string, bytes: string) =>
      (
        await storeAttachment(db, files, {
          tableId: id,
          userId: owner,
          filename,
          bytes: Buffer.from(bytes),
        })
      ).key;
    const small = await sendTo("small.txt", "small");
    const big = await sendTo("big.txt", "x".repeat(600 * 1024));
    const { physicalName } = await tableRow(id);
    const { engine } = await loadEngine(db, id, () => true);
    const context = {
      userId: owner,
      tableId: id,
      physicalName,
      baseId,
      reason: null,
      source: "test",
    };
    await insertRows(db, engine, context, [
      { title: "a", files: [small], more: null },
    ]);
    const { rows } = await sql<{
      id: string;
    }>`select id::text from ${sql.table(physicalName)}`.execute(db);
    const said = await addComment(db, {
      tableId: id,
      rowId: rows[0]?.id ?? "",
      authorId: owner,
      body: "On a field put away",
      files: [big],
    });
    const more = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", id)
      .where("name", "=", "more")
      .executeTakeFirstOrThrow();
    await db
      .updateTable("comments")
      .set({ columnId: more.id })
      .where("id", "=", said.id)
      .execute();
    await trashColumn(db, owner, await tableRow(id), "more");
    // Room for the row's file, not for the comment's.
    await writeSettings(db, owner, { limits: { "storage.base_mib": 1 } });
    try {
      const made = await duplicateTable(db, owner, await tableRow(id), {
        files,
        name: "Left behind (copy)",
        withData: true,
      });
      expect(made.filesNoRoom).toBeUndefined();
      expect((await sizes(made.id)).map((file) => file.filename)).toEqual([
        "small.txt",
      ]);
      expect(await saidOf(made.id)).toEqual([]);
    } finally {
      await writeSettings(db, owner, { limits: {} });
    }
  });

  /** The folder's store, told as one of objects: it copies several at once. */
  const ofObjects = (store: DiskStore) =>
    new Proxy<FileStore>(store, {
      get: (of, name) =>
        name === "driver" ? "s3" : (Reflect.get(of, name) as unknown),
    });

  it("go one at a time in a folder, whose threads serve everyone, and four in a store of objects", async () => {
    const keys: string[] = [];
    for (let at = 0; at < 8; at += 1) {
      keys.push(await send(`g${String(at)}.txt`, `file ${String(at)}`));
    }
    await setFiles(keys);
    let now = 0;
    let most = 0;
    class Counted extends DiskStore {
      override async copy(from: string, to: string) {
        now += 1;
        most = Math.max(most, now);
        try {
          return await super.copy(from, to);
        } finally {
          now -= 1;
        }
      }
    }
    try {
      await copy({ store: new Counted(files.root) });
      expect(most).toBe(1);
      await copy({ store: ofObjects(new Counted(files.root)) });
      expect(most).toBe(4);
    } finally {
      await setFiles(null);
    }
  });

  it("stop at the first the store fails on, and leave nothing in it", async () => {
    const keys: string[] = [];
    for (let at = 0; at < 12; at += 1) {
      keys.push(await send(`f${String(at)}.txt`, `file ${String(at)}`));
    }
    await setFiles(keys);
    const before = await stored();
    let asked = 0;
    class Failing extends DiskStore {
      override async copy(from: string, to: string) {
        asked += 1;
        const turn = asked;
        await new Promise((resolve) => setImmediate(resolve));
        if (turn === 6) throw new Error("the store failed");
        return super.copy(from, to);
      }
    }
    try {
      await expect(
        copy({ store: ofObjects(new Failing(files.root)) }),
      ).rejects.toThrow("the store failed");
      // The three others end the one they were at.
      expect(asked).toBeLessThan(keys.length);
      expect(await stored()).toEqual(before);
    } finally {
      await setFiles(null);
    }
  });

  it("stop with the copy: a cancellation is heard before each few of them", async () => {
    const copied: string[] = [];
    class Counted extends DiskStore {
      override async copy(from: string, to: string) {
        copied.push(from);
        return super.copy(from, to);
      }
    }
    let asked = 0;
    await expect(
      copy({
        store: new Counted(files.root),
        onProgress: async () => {
          asked += 1;
          // The first call comes before anything is read.
          if (asked > 1) throw new Error("cancelled");
        },
      }),
    ).rejects.toThrow("cancelled");
    expect(copied).toEqual([]);
  });
});
