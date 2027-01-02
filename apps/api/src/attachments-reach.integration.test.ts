/**
 * Which file a key opens, on a migrated database: the file of a cell the
 * reader may see, and no other. A cell that holds another table's key says
 * nothing of that file, and a file that left its cell is no longer served.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import { type FileKind, indexName } from "@tableurdb/core";
import { type Database, runStatement } from "@tableurdb/db";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  enrichAttachments,
  registerAttachmentRoutes,
  visibleToReader,
} from "./attachments.js";
import { loadBindings } from "./auth/access.js";
import { keyRing } from "./auth/key-ring.js";
import { createApiToken } from "./auth/tokens.js";
import { withAudit } from "./data/audit-context.js";
import {
  buildFileIndexes,
  fileFieldsIndexed,
  fileIndexesMissing,
} from "./data/file-indexes.js";
import { readerEngine } from "./data/acl.js";
import { importIntoTable } from "./data/import-commit.js";
import { rowsSource } from "./data/import-request.js";
import {
  addColumn,
  insertBase,
  insertTable,
  updateColumn,
} from "./data/schema-ops.js";
import type { Env } from "./env.js";
import { DiskStore } from "./files/index.js";
import { writeSettings } from "./settings.js";
import { createTestDatabase } from "./test-database.js";
import { browserFactory, errorCode } from "./trpc/caller.test-helpers.js";
import { uploadSlots } from "./upload-slots.js";
import { setMemberRole } from "./data/members.js";
import { narrowOn } from "./data/rules.test-helpers.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import {
  createRows,
  findLiveTable,
  loadRowScope,
  updateRows,
} from "./services/rows.js";
import { revertRow } from "./services/revert-row.js";

const suffix = randomBytes(6).toString("hex");

describe("which file a key opens", () => {
  let db: Database;
  let ownerDb: Database;
  let url = "";
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: vi.fn(() => 0),
    closeAllBut: vi.fn(() => 0),
    closeSession: vi.fn(() => 0),
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const page = browser();
  let owner = "";
  let viewer = "";
  let ownerToken = "";
  let baseId = "";
  let tableId = "";
  let otherTable = "";
  let foreignTable = "";

  const as = (token: string) => page.call({ authorization: `Bearer ${token}` });
  const key = (name: string) =>
    `att${suffix}${name}`.padEnd(30, "0").slice(0, 30);
  const addFile = (name: string, table: string) =>
    withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attachments")
        .values({
          key: key(name),
          tableId: table,
          filename: `${name}.txt`,
          mime: "text/plain",
          size: 7,
          createdBy: owner,
        })
        .execute(),
    );
  const canRead = async (name: string) =>
    visibleToReader(
      {
        db,
        files: new DiskStore("/tmp"),
        uploads: uploadSlots(1),
      } as never,
      { userId: viewer, bindings: await loadBindings(db, viewer) },
      tableId,
      key(name),
    );
  const physical = async (id: string) =>
    (
      await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
    ).physicalName;

  beforeAll(async () => {
    const created = await createTestDatabase("attachments_reach");
    db = created.db;
    ownerDb = created.owner.db;
    close = created.close;
    url = created.owner.url;
    [owner, viewer] = (
      await db
        .insertInto("users")
        .values([
          { email: `owner-${suffix}@example.org`, displayName: "Owner" },
          { email: `viewer-${suffix}@example.org`, displayName: "Viewer" },
        ])
        .returning("id")
        .execute()
    ).map((row) => row.id) as [string, string];
    await writeSettings(db, owner, { mfaScope: "admins" });
    baseId = (await insertBase(db, owner, { name: "Files" })).id;
    await withAudit(db, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: viewer,
          role: "viewer",
          scope: "base",
          scopeId: baseId,
        })
        .execute(),
    );
    const columns = [
      { name: "title", label: "Title", fieldType: "text" as const },
      { name: "doc", label: "Doc", fieldType: "attachment" as const },
      {
        name: "tags",
        label: "Tags",
        fieldType: "multi_select" as const,
        config: { options: [{ name: "a", color: "red" as const }] },
      },
    ];
    tableId = (await insertTable(db, owner, { baseId, name: "T", columns })).id;
    otherTable = (await insertTable(db, owner, { baseId, name: "U", columns }))
      .id;
    const elsewhere = (await insertBase(db, owner, { name: "Other" })).id;
    foreignTable = (
      await insertTable(db, owner, { baseId: elsewhere, name: "V", columns })
    ).id;
    ownerToken = (await createApiToken(db, owner, "owner", { days: 1 })).token;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("names a file of the table, and nothing of another's", async () => {
    await addFile("mine", tableId);
    await addFile("neighbour", otherTable);
    await addFile("foreign", foreignTable);
    const rows: Array<Record<string, unknown>> = [
      { doc: [key("mine"), key("neighbour"), key("foreign")] },
    ];
    await enrichAttachments(db, new Map([["doc", tableId]]), rows);
    const files = rows[0]?.doc as Array<{
      key: string;
      filename: string;
      size: number;
    }>;
    expect(files[0]?.filename).toBe("mine.txt");
    expect(files[0]?.size).toBe(7);
    for (const file of files.slice(1)) {
      expect(file.filename).toBe(file.key);
      expect(file.size).toBe(0);
    }
  });

  it("refuses a change of a list into a file field", async () => {
    expect(
      await errorCode(
        as(ownerToken).catalog.updateColumn({
          tableId,
          name: "tags",
          fieldType: "attachment",
        }),
      ),
    ).toBe("invalid_conversion");
  });

  it("gives a file field its index, on a new table and a new field", async () => {
    const { engine } = await readerEngine(db, tableId, {
      userId: owner,
      bindings: await loadBindings(db, owner),
    });
    expect(await fileFieldsIndexed(db, engine)).toBe(true);
    await as(ownerToken).catalog.addColumn({
      tableId: otherTable,
      name: "more",
      label: "More",
      fieldType: "attachment",
    });
    const added = await readerEngine(db, otherTable, {
      userId: owner,
      bindings: await loadBindings(db, owner),
    });
    expect(await fileFieldsIndexed(db, added.engine)).toBe(true);
  });

  it("builds a missing index, and one left unfinished, beside the writes", async () => {
    const table = await physical(foreignTable);
    const name = indexName(table, "doc", "gin");
    await runStatement(ownerDb, { text: `drop index "${name}"`, values: [] });
    const { engine } = await readerEngine(db, foreignTable, {
      userId: owner,
      bindings: await loadBindings(db, owner),
    });
    expect(await fileFieldsIndexed(db, engine)).toBe(false);
    expect(await fileIndexesMissing(db)).toBe(1);
    await buildFileIndexes(db, url, { error: vi.fn(), info: vi.fn() });
    expect(await fileFieldsIndexed(db, engine)).toBe(true);
    expect(await fileIndexesMissing(db)).toBe(0);

    // An index a failed build left behind does not count, and is rebuilt.
    await runStatement(ownerDb, {
      text: `update pg_index set indisvalid = false where indexrelid = '"${name}"'::regclass`,
      values: [],
    });
    expect(await fileFieldsIndexed(db, engine)).toBe(false);
    await buildFileIndexes(db, url, { error: vi.fn(), info: vi.fn() });
    expect(await fileFieldsIndexed(db, engine)).toBe(true);
  });

  it("serves a file while a cell holds it, and not once it left", async () => {
    await addFile("kept", tableId);
    await addFile("dropped", tableId);
    const owners = as(ownerToken);
    const row = await owners.rows.insert({
      tableId,
      values: {
        title: "a",
        doc: [key("kept"), key("dropped")],
      },
    });
    expect(await canRead("kept")).toBe(true);
    expect(await canRead("dropped")).toBe(true);
    await owners.rows.updateMany({
      tableId,
      updates: [{ rowId: row.id, values: { doc: [key("kept")] } }],
    });
    expect(await canRead("kept")).toBe(true);
    expect(await canRead("dropped")).toBe(false);
    await owners.rows.updateMany({
      tableId,
      updates: [
        { rowId: row.id, values: { doc: [key("kept"), key("dropped")] } },
      ],
    });
    expect(await canRead("dropped")).toBe(true);
  });

  it("stops serving it with its row in the trash, until the row is back", async () => {
    await addFile("trashed", tableId);
    const owners = as(ownerToken);
    const row = await owners.rows.insert({
      tableId,
      values: { title: "b", doc: [key("trashed")] },
    });
    expect(await canRead("trashed")).toBe(true);
    await owners.rows.deleteMany({ tableId, rowIds: [row.id] });
    expect(await canRead("trashed")).toBe(false);
    await owners.rows.restore({ tableId, rowIds: [row.id] });
    expect(await canRead("trashed")).toBe(true);
  });

  it("stops serving it with its field in the trash", async () => {
    await addFile("column", tableId);
    const owners = as(ownerToken);
    await owners.catalog.addColumn({
      tableId,
      name: "scans",
      label: "Scans",
      fieldType: "attachment",
    });
    await owners.rows.insert({
      tableId,
      values: { title: "c", scans: [key("column")] },
    });
    expect(await canRead("column")).toBe(true);
    await owners.catalog.deleteColumn({ tableId, name: "scans" });
    expect(await canRead("column")).toBe(false);
  });

  it("does not read a table cell by cell before its index is built", async () => {
    await addFile("waiting", tableId);
    const owners = as(ownerToken);
    await owners.rows.insert({
      tableId,
      values: { title: "d", doc: [key("waiting")] },
    });
    const table = await physical(tableId);
    const name = indexName(table, "doc", "gin");
    await runStatement(ownerDb, { text: `drop index "${name}"`, values: [] });
    // Until it is there, a reader without rules keeps the answer they had.
    expect(await canRead("no-such-cell")).toBe(true);
    await buildFileIndexes(db, url, { error: vi.fn(), info: vi.fn() });
    expect(await canRead("no-such-cell")).toBe(false);
    expect(await canRead("waiting")).toBe(true);
  });
});

describe("which files a write may name", () => {
  const ruleSuffix = randomBytes(6).toString("hex");
  const META = { source: "test" };
  const { bus } = recordingBus();
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let editor = "";
  let baseId = "";
  let cases = "";
  let visible = "";
  let hidden = "";

  const ruleKey = (name: string) =>
    `att${ruleSuffix}${name}`.padEnd(30, "0").slice(0, 30);
  const deps = () => ({ db, bus, log: () => undefined });
  const scopeOf = async (userId: string) => {
    const table = await findLiveTable(db, cases);
    if (!table) throw new Error("no table");
    return loadRowScope(
      db,
      { userId, bindings: await loadBindings(db, userId) },
      table,
    );
  };
  const addRuleFile = (name: string, by: string) =>
    withAudit(db, { userId: by, source: "web" }, (tx) =>
      tx
        .insertInto("attachments")
        .values({
          key: ruleKey(name),
          tableId: cases,
          filename: `${name}.txt`,
          mime: "text/plain",
          size: 7,
          createdBy: by,
        })
        .execute(),
    );
  const answer = (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      (error: unknown) => (error as { code?: string }).code ?? String(error),
    );

  beforeAll(async () => {
    const created = await createTestDatabase("attachments_rule");
    db = created.db;
    close = created.close;
    [owner, editor] = (
      await db
        .insertInto("users")
        .values([
          { email: `owner3-${ruleSuffix}@example.org`, displayName: "Owner" },
          { email: `editor3-${ruleSuffix}@example.org`, displayName: "Editor" },
        ])
        .returning("id")
        .execute()
    ).map((row) => row.id) as [string, string];
    baseId = (await insertBase(db, owner, { name: "Cases" })).id;
    await setMemberRole(db, owner, { baseId, userId: editor, role: "editor" });
    cases = (
      await insertTable(db, owner, {
        baseId,
        name: "Cases",
        columns: [
          { name: "title", label: "Title", fieldType: "text" as const },
          { name: "ward", label: "Ward", fieldType: "text" as const },
          { name: "doc", label: "Doc", fieldType: "attachment" as const },
        ],
      })
    ).id;
    [visible] = (await createRows(
      deps(),
      await scopeOf(owner),
      [{ values: { title: "A", ward: "a" } }],
      META,
    )) as [string];
    [hidden] = (await createRows(
      deps(),
      await scopeOf(owner),
      [{ values: { title: "B", ward: "b" } }],
      META,
    )) as [string];
    // The editor writes ward a of the cases, and sees no other.
    await narrowOn(db, owner, {
      tableId: cases,
      userId: editor,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "ward", op: "is", value: "a" }],
      },
      columns: [
        { column: "title", access: "write" },
        { column: "ward", access: "write" },
        { column: "doc", access: "write" },
      ],
    });
    // A file the owner puts on the hidden row.
    await addRuleFile("onhidden", owner);
    await updateRows(
      deps(),
      await scopeOf(owner),
      [{ rowId: hidden, values: { doc: [ruleKey("onhidden")] } }],
      META,
    );
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("refuses a file a rule keeps from its writer", async () => {
    // Whoever sees a row opens its files: a file is named there only by
    // someone who may open it already.
    expect(
      await answer(
        updateRows(
          deps(),
          await scopeOf(editor),
          [{ rowId: visible, values: { doc: [ruleKey("onhidden")] } }],
          META,
        ),
      ),
    ).toBe("invalid_attachment");
  });

  it("allows a key the writer uploaded, or one already shown to them", async () => {
    await addRuleFile("mine", editor);
    expect(
      await answer(
        updateRows(
          deps(),
          await scopeOf(editor),
          [{ rowId: visible, values: { doc: [ruleKey("mine")] } }],
          META,
        ),
      ),
    ).toBe("ok");
    // The owner puts a file on the editor's own visible row; the editor,
    // who now sees it there, may keep it when they write that row again.
    await addRuleFile("shared", owner);
    await updateRows(
      deps(),
      await scopeOf(owner),
      [
        {
          rowId: visible,
          values: { doc: [ruleKey("mine"), ruleKey("shared")] },
        },
      ],
      META,
    );
    expect(
      await answer(
        updateRows(
          deps(),
          await scopeOf(editor),
          [
            {
              rowId: visible,
              values: { doc: [ruleKey("mine"), ruleKey("shared")] },
            },
          ],
          META,
        ),
      ),
    ).toBe("ok");
  });

  /** Writes one row's files as `userId`: `ok`, or the refusal's code. */
  const putFiles = async (
    userId: string,
    rowId: string,
    names: readonly string[],
  ) =>
    answer(
      updateRows(
        deps(),
        await scopeOf(userId),
        [{ rowId, values: { doc: names.map(ruleKey) } }],
        META,
      ),
    );

  it("refuses it on a new row too", async () => {
    expect(
      await answer(
        createRows(
          deps(),
          await scopeOf(editor),
          [{ values: { title: "C", ward: "a", doc: [ruleKey("onhidden")] } }],
          META,
        ),
      ),
    ).toBe("invalid_attachment");
  });

  it("refuses it on the line of an import", async () => {
    const scope = await scopeOf(editor);
    await addRuleFile("imported", editor);
    const result = await importIntoTable(db, {
      userId: editor,
      table: scope.table,
      source: rowsSource(
        ["title", "ward", "doc"],
        [
          ["own file", "a", ruleKey("imported")],
          ["another's", "a", ruleKey("onhidden")],
          ["no file", "a", ""],
        ],
      ),
      mapping: [
        { source: 0, column: "title" },
        { source: 1, column: "ward" },
        { source: 2, column: "doc" },
      ],
      addOptions: false,
      canManage: false,
      eventKey: `test:${randomBytes(4).toString("hex")}`,
      rowScope: () => Promise.resolve(scope.engine),
    });
    expect(result).toMatchObject({ inserted: 2, failed: 1 });
    expect(result.errors).toEqual([
      expect.objectContaining({ line: 3, code: "invalid_attachment" }),
    ]);
    const reader = {
      userId: editor,
      bindings: await loadBindings(db, editor),
    };
    expect(
      await visibleToReader({ db }, reader, cases, ruleKey("onhidden")),
    ).toBe(false);
  });

  it("puts back a file just taken off its row, whoever sent it", async () => {
    await addRuleFile("undone", owner);
    expect(await putFiles(owner, visible, ["undone"])).toBe("ok");
    // An undo writes again what the cell held: the file is on no row by
    // then, and the row's own history is where the writer saw it.
    expect(await putFiles(editor, visible, [])).toBe("ok");
    expect(await putFiles(editor, visible, ["undone"])).toBe("ok");
    // Someone no rule narrows reads every row's history.
    await addRuleFile("freely", editor);
    expect(await putFiles(owner, visible, ["freely"])).toBe("ok");
    expect(await putFiles(owner, visible, [])).toBe("ok");
    expect(await putFiles(owner, visible, ["freely"])).toBe("ok");
  });

  it("puts a row back to an earlier write that held a file", async () => {
    await addRuleFile("earlier", owner);
    expect(await putFiles(owner, visible, ["earlier"])).toBe("ok");
    expect(await putFiles(editor, visible, [])).toBe("ok");
    const event = await db
      .selectFrom("auditEvents")
      .select("id")
      .where("tableId", "=", cases)
      .where("recordId", "=", visible)
      .where("userId", "=", editor)
      .orderBy("occurredAt", "desc")
      .executeTakeFirstOrThrow();
    expect(
      await answer(
        revertRow(deps(), await scopeOf(editor), {
          recordId: visible,
          eventId: event.id,
          field: "doc",
          seen: { doc: [] },
        }),
      ),
    ).toBe("ok");
  });

  it("does not take another row's history for this one's", async () => {
    // The file left the hidden row: that row's history is as hidden.
    await addRuleFile("left", owner);
    expect(await putFiles(owner, hidden, ["onhidden", "left"])).toBe("ok");
    expect(await putFiles(owner, hidden, ["onhidden"])).toBe("ok");
    expect(await putFiles(editor, visible, ["left"])).toBe(
      "invalid_attachment",
    );
  });

  describe("in a field that says which it takes", () => {
    const accept = async (accepts?: FileKind[]) =>
      updateColumn(db, owner, (await scopeOf(owner)).table, {
        name: "doc",
        config: accepts ? { accepts } : {},
      });
    const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

    beforeAll(async () => {
      for (const name of ["before", "gone", "still", "never", "drawn"]) {
        await addRuleFile(name, owner);
      }
      await db
        .updateTable("attachments")
        .set({ mime: "image/png", filename: "drawn" })
        .where("key", "=", ruleKey("drawn"))
        .execute();
      expect(await putFiles(owner, visible, ["before", "gone"])).toBe("ok");
      // Put last, "still" is in the cell and not yet in its history.
      expect(await putFiles(owner, visible, ["before", "still"])).toBe("ok");
      await accept(["image", "pdf"]);
    });
    afterAll(() => accept());

    it("takes the kinds it names, and refuses another by the field's name", async () => {
      expect(await putFiles(owner, visible, ["before", "still", "never"])).toBe(
        "file_not_taken",
      );
      await expect(
        createRows(
          deps(),
          await scopeOf(owner),
          [
            { values: { title: "D", doc: [ruleKey("drawn")] } },
            { values: { title: "E", doc: [ruleKey("never")] } },
          ],
          META,
        ),
      ).rejects.toMatchObject({
        code: "file_not_taken",
        record: 1,
        field: "doc",
      });
    });

    it("keeps the files the cell holds, and takes back those it held", async () => {
      expect(await putFiles(owner, visible, ["before", "still", "drawn"])).toBe(
        "ok",
      );
      expect(await putFiles(owner, visible, ["before"])).toBe("ok");
      expect(await putFiles(owner, visible, ["before", "gone"])).toBe("ok");
      // One the field holds goes on another of its rows; once it left them
      // all, it goes back to those that held it, and to no other.
      expect(await putFiles(owner, visible, ["before"])).toBe("ok");
      expect(await putFiles(owner, hidden, ["gone"])).toBe("file_not_taken");
      expect(await putFiles(owner, visible, ["before", "gone"])).toBe("ok");
      expect(await putFiles(owner, hidden, ["gone"])).toBe("ok");
    });

    it("gives a row's copy the files it holds, whatever their kind", async () => {
      const copy = async (keys: string[], field = "doc") =>
        errorCode(
          createRows(
            deps(),
            await scopeOf(owner),
            [{ values: { title: "Copy", [field]: keys.map(ruleKey) } }],
            META,
          ),
        );
      expect(await putFiles(owner, visible, ["before", "still"])).toBe("ok");
      expect(await copy(["before", "still"])).toBe("ok");
      // One no row holds now, and one that only another field holds.
      expect(await copy(["before", "never"])).toBe("file_not_taken");
      await addColumn(db, owner, cases, {
        name: "annex",
        label: "Annex",
        fieldType: "attachment",
      });
      expect(await copy(["never"], "annex")).toBe("ok");
      expect(await copy(["never"])).toBe("file_not_taken");
    });

    it("says it of an import's line", async () => {
      const scope = await scopeOf(owner);
      const result = await importIntoTable(db, {
        userId: owner,
        table: scope.table,
        source: rowsSource(
          ["title", "doc"],
          [
            ["an image", ruleKey("drawn")],
            ["a text", ruleKey("never")],
          ],
        ),
        mapping: [
          { source: 0, column: "title" },
          { source: 1, column: "doc" },
        ],
        addOptions: false,
        canManage: false,
        eventKey: `test:${randomBytes(4).toString("hex")}`,
        rowScope: () => Promise.resolve(scope.engine),
      });
      expect(result).toMatchObject({ inserted: 1, failed: 1 });
      expect(result.errors).toEqual([
        expect.objectContaining({ line: 3, code: "file_not_taken" }),
      ]);
    });

    it("refuses one as it is sent for that field, and says nothing of a hidden one", async () => {
      const app = Fastify();
      try {
        await app.register(cookie);
        await registerAttachmentRoutes(app, {
          db,
          files: new DiskStore(
            await mkdtemp(join(tmpdir(), "tableurdb-field-files-")),
          ),
          encryptionKey: keyRing(randomBytes(32)),
          uploads: uploadSlots(2),
        });
        const { token } = await createApiToken(db, editor, "files");
        const sent = (field: string | null, file: Buffer, before = "") =>
          app.inject({
            method: "POST",
            url: `/api/attachments?tableId=${cases}${field === null ? "" : `&field=${field}`}`,
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "multipart/form-data; boundary=b",
            },
            payload: Buffer.concat([
              Buffer.from(
                `${before}--b\r\nContent-Disposition: form-data; name="file"; filename="a %22scan%22.png"\r\n\r\n`,
              ),
              file,
              Buffer.from("\r\n--b--\r\n"),
            ]),
          });
        const send = async (field: string | null, file: Buffer) => {
          const response = await sent(field, file);
          return response.statusCode === 200
            ? "ok"
            : response.json<{ code?: string }>().code;
        };
        const text = Buffer.from("only words");
        expect(await send("doc", PNG)).toBe("ok");
        // A browser writes a quote as `%22`: a page says the name apart, and
        // it is kept without the signs a folder refuses.
        const named = async (before?: string) =>
          (await sent("doc", PNG, before)).json<{ filename: string }>()
            .filename;
        expect(await named()).toBe("a %22scan%22.png");
        expect(
          await named(
            '--b\r\nContent-Disposition: form-data; name="filename"\r\n\r\n../a "scan".png\r\n',
          ),
        ).toBe("a scan.png");
        expect(await send("doc", text)).toBe("file_not_taken");
        // Sent for no field in particular: the write that names one asks.
        expect(await send(null, text)).toBe("ok");
        for (const field of ["title", "nothing"]) {
          expect(await send(field, PNG)).toBe("unknown_column");
        }
        const rules = (access: "write" | "hide") =>
          narrowOn(db, owner, {
            tableId: cases,
            userId: editor,
            rowFilter: null,
            columns: [{ column: "doc", access }],
          });
        await rules("hide");
        expect(await send("doc", PNG)).toBe("unknown_column");
        await rules("write");
        expect(await send("doc", PNG)).toBe("ok");
      } finally {
        await app.close();
      }
    });
  });
});
