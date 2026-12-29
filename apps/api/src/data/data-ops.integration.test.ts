/**
 * A table copied with its rows in SQL (ADR 0065): past one chunk, in its
 * order and with its numbers, its links to other tables as they were, and
 * its links to itself pointing at the copied rows.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { runRows, withAudit } from "./audit-context.js";
import { duplicateTable, readAll } from "./data-ops.js";
import { createFolder, moveTableToFolder } from "./folders.js";
import { loadEngine } from "./engine.js";
import { addRelation, setLinks } from "./relations.js";
import {
  insertRows,
  readPage,
  setRowStatus,
  signRow,
  updateRows,
} from "./rows.js";
import { emptyStore } from "../files/store.test-helpers.js";
import { insertBase, insertTable } from "./schema-ops.js";

const suffix = randomBytes(6).toString("hex");
const ROWS = 6_001;

describe("a table copied with its rows", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let teamsId = "";
  let tasksId = "";
  let folderId = "";

  async function tableRow(id: string) {
    return db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  }

  async function engineOf(id: string) {
    return (await loadEngine(db, id, () => true)).engine;
  }

  /** The rows of a table whose title is one of `titles`, by title. */
  async function byTitle(tableId: string, titles: readonly string[]) {
    const page = await readPage(
      db,
      await engineOf(tableId),
      {
        limit: titles.length,
        filter: {
          conjunction: "or",
          conditions: titles.map((title) => ({
            column: "title",
            op: "is",
            value: title,
          })),
        },
      },
      { total: false },
    );
    return new Map(page.rows.map((row) => [String(row.title), row]));
  }

  function ids(value: unknown): string[] {
    return Array.isArray(value)
      ? value.map((link) => String((link as { id: unknown }).id)).sort()
      : [];
  }

  beforeAll(async () => {
    const created = await createTestDatabase("duplicate");
    db = created.db;
    close = created.close;
    owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.com`, displayName: "Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const baseId = (await insertBase(db, owner, { name: "Work" })).id;
    teamsId = (
      await insertTable(db, owner, {
        baseId,
        name: "Teams",
        columns: [{ label: "Title", fieldType: "text" }],
      })
    ).id;
    tasksId = (
      await insertTable(db, owner, {
        baseId,
        name: "Tasks",
        columns: [
          { label: "Title", fieldType: "text" },
          { label: "Qty", fieldType: "number" },
        ],
      })
    ).id;
    for (const [tableId, name, kind, targetTableId] of [
      [tasksId, "team", "one_to_many", teamsId],
      [tasksId, "parent", "one_to_many", tasksId],
      [tasksId, "related", "many_to_many", tasksId],
      [tasksId, "helpers", "many_to_many", teamsId],
    ] as const) {
      await addRelation(db, owner, {
        tableId,
        name,
        label: name,
        kind,
        targetTableId,
      });
    }
    folderId = (await createFolder(db, owner, { baseId, name: "Planning" })).id;
    await moveTableToFolder(db, owner, { tableId: tasksId, folderId });
    const teams = await tableRow(teamsId);
    const tasks = await tableRow(tasksId);
    await withAudit(db, { userId: owner, tableId: teamsId }, (tx) =>
      runRows(tx, {
        text: `insert into "${teams.physicalName}" ("title") values ('Red'), ('Blue')`,
        values: [],
      }),
    );
    await withAudit(db, { userId: owner, tableId: tasksId }, async (tx) => {
      await runRows(tx, {
        text: `insert into "${tasks.physicalName}" ("title", "qty") select 'T' || g, g from generate_series(1, $1::int) g`,
        values: [ROWS],
      });
      // T3 is moved above T1: the copy keeps the order people gave.
      await runRows(tx, {
        text: `update "${tasks.physicalName}" set "tableurdb_position" = -1 where "title" = 'T3'`,
        values: [],
      });
    });
    const teamRows = await byTitle(teamsId, ["Red", "Blue"]);
    const taskRows = await byTitle(tasksId, ["T1", "T2", "T6000", "T6001"]);
    const engine = await engineOf(tasksId);
    const link = (
      row: string,
      field: string,
      targets: Array<string | undefined>,
    ) => {
      const column = engine.table.columns.find((item) => item.name === field);
      if (!column) throw new Error(field);
      return setLinks(db, engine, {
        userId: owner,
        tableId: tasksId,
        physicalName: tasks.physicalName,
        column,
        rowId: String(taskRows.get(row)?.id),
        targetIds: targets.map(String),
        reason: null,
      });
    };
    await link("T1", "team", [String(teamRows.get("Red")?.id)]);
    await link("T1", "parent", [String(taskRows.get("T6001")?.id)]);
    await link("T6001", "parent", [String(taskRows.get("T1")?.id)]);
    await link("T1", "related", [
      String(taskRows.get("T2")?.id),
      String(taskRows.get("T6000")?.id),
    ]);
    await link("T1", "helpers", [String(teamRows.get("Blue")?.id)]);
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  it("keeps each row's dates, authors, and status, a signed row coming back locked", async () => {
    const reviewed = await insertTable(db, owner, {
      baseId: (await tableRow(tasksId)).baseId,
      name: "Reviewed",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const source = await tableRow(reviewed.id);
    const engine = await engineOf(reviewed.id);
    const context = (id: string, physicalName: string) => ({
      userId: owner,
      tableId: id,
      physicalName,
      baseId: source.baseId,
      reason: null,
      source: "test",
    });
    const [draft, submitted, locked, signed] = await insertRows(
      db,
      engine,
      context(source.id, source.physicalName),
      [
        { title: "draft" },
        { title: "submitted" },
        { title: "locked" },
        { title: "signed" },
      ],
    );
    const table = { id: source.id, physicalName: source.physicalName };
    const move = (rowId: string | undefined, status: "submitted" | "locked") =>
      setRowStatus(db, {
        userId: owner,
        role: "owner",
        table,
        rowId: rowId ?? "",
        status,
      });
    await move(submitted, "submitted");
    for (const rowId of [locked, signed]) {
      await move(rowId, "submitted");
      await move(rowId, "locked");
    }
    await signRow(db, {
      userId: owner,
      table,
      rowId: signed ?? "",
      meaning: "Reviewed",
    });
    const state = async (physicalName: string) =>
      (
        await runRows(db as never, {
          text: `select "title", "tableurdb_status" as "status", "tableurdb_created_at"::text as "created", "tableurdb_updated_at"::text as "updated", "tableurdb_created_by"::text as "by", "tableurdb_updated_by"::text as "editor" from "${physicalName}" order by "tableurdb_seq"`,
          values: [],
        })
      ).map((row) => ({ ...row }));
    const before = await state(source.physicalName);

    const made = await duplicateTable(db, owner, source, {
      files: emptyStore,
      name: "Reviewed (copy)",
      withData: true,
    });
    const copy = await tableRow(made.id);
    expect(await state(copy.physicalName)).toEqual(
      before.map((row) =>
        row.status === "signed" ? { ...row, status: "locked" } : row,
      ),
    );
    expect(made.signaturesLeft).toBe(1);
    const signatures = await db
      .selectFrom("rowSignatures")
      .select("id")
      .where("tableId", "=", copy.id)
      .execute();
    expect(signatures).toEqual([]);

    const copied = await byTitle(copy.id, ["draft", "locked"]);
    const write = async (title: string) =>
      updateRows(
        db,
        await engineOf(copy.id),
        context(copy.id, copy.physicalName),
        [
          {
            rowId: String(copied.get(title)?.id),
            values: { title: `${title} written` },
          },
        ],
      );
    await expect(write("draft")).resolves.toBeDefined();
    await expect(write("locked")).rejects.toMatchObject({ code: "row_locked" });
    expect(draft).toBeDefined();

    const trail = await db
      .selectFrom("auditEvents")
      .select("action")
      .where("tableId", "=", copy.id)
      .where("recordId", "=", String(copied.get("locked")?.id))
      .where("source", "=", "duplicate")
      .orderBy("occurredAt")
      .orderBy("id")
      .execute();
    // One event says where the row was put: no step is said taken (ADR 0167).
    expect(trail.map((event) => event.action)).toEqual([
      "insert",
      "transition",
    ]);
  }, 60_000);

  it("copies every row in chunks, with its links, its order, and its number", async () => {
    const steps: Array<[number, number | null]> = [];
    const copy = await duplicateTable(db, owner, await tableRow(tasksId), {
      files: emptyStore,
      name: "Tasks (copy)",
      withData: true,
      onProgress: async (done, total) => {
        steps.push([done, total]);
      },
    });
    expect(steps).toEqual([
      [0, ROWS],
      [5_000, ROWS],
      [ROWS, ROWS],
    ]);
    // Beside its source, in the same folder.
    expect((await tableRow(copy.id)).folderId).toBe(folderId);
    const engine = await engineOf(copy.id);
    const first = await readPage(db, engine, { limit: 2 }, { total: true });
    expect(first.total).toBe(ROWS);
    expect(first.rows.map((row) => row.title)).toEqual(["T3", "T1"]);

    const source = await byTitle(tasksId, ["T1", "T6001"]);
    const copied = await byTitle(copy.id, ["T1", "T2", "T6000", "T6001"]);
    const t1 = copied.get("T1");
    const teams = await byTitle(teamsId, ["Red", "Blue"]);
    // The same number, a new id.
    expect(t1?.tableurdb_seq).toBe(source.get("T1")?.tableurdb_seq);
    expect(t1?.id).not.toBe(source.get("T1")?.id);
    // Other tables' rows stay the ones linked; the table's own, their copies.
    expect(ids(t1?.team)).toEqual([String(teams.get("Red")?.id)]);
    expect(ids(t1?.helpers)).toEqual([String(teams.get("Blue")?.id)]);
    expect(ids(t1?.parent)).toEqual([String(copied.get("T6001")?.id)]);
    expect(ids(copied.get("T6001")?.parent)).toEqual([String(t1?.id)]);
    expect(ids(t1?.related)).toEqual(
      [String(copied.get("T2")?.id), String(copied.get("T6000")?.id)].sort(),
    );

    // A row added to the copy takes a number none of its rows has.
    const table = await tableRow(copy.id);
    const [added] = await withAudit(
      db,
      { userId: owner, tableId: copy.id },
      (tx) =>
        runRows(tx, {
          text: `insert into "${table.physicalName}" ("title") values ('New') returning "tableurdb_seq"`,
          values: [],
        }),
    );
    expect(Number(added?.tableurdb_seq)).toBeGreaterThan(ROWS);

    // The trail has each row written, and the links set after it.
    const trail = await db
      .selectFrom("auditEvents")
      .select(["action", "recordId", "newValue"])
      .where("tableId", "=", copy.id)
      .where("source", "=", "duplicate")
      .execute();
    expect(trail.filter((event) => event.action === "insert")).toHaveLength(
      ROWS,
    );
    const linked = trail.filter(
      (event) => event.action === "update" && event.recordId === String(t1?.id),
    );
    expect(
      linked
        .map((event) => Object.keys(event.newValue as object))
        .flat()
        .sort(),
    ).toEqual(expect.arrayContaining(["helpers", "related"]));
  });

  it("reads a table whole as it was, though rows go between its pages", async () => {
    const baseId = (await insertBase(db, owner, { name: "Ledger" })).id;
    const { id } = await insertTable(db, owner, {
      baseId,
      name: "Lines",
      columns: [{ label: "Code", fieldType: "text" }],
    });
    const engine = await engineOf(id);
    const physical = (await tableRow(id)).physicalName;
    const codes = [
      "X-0",
      ...Array.from({ length: 1_500 }, (_, index) => `K-${String(index + 1)}`),
    ];
    await insertRows(
      db,
      engine,
      {
        userId: owner,
        tableId: id,
        physicalName: physical,
        baseId,
        reason: null,
        source: "test",
      },
      codes.map((code) => ({ code })),
    );
    const read: string[] = [];
    let pages = 0;
    await readAll(db, engine, ["code"], async (page) => {
      pages += 1;
      read.push(...page.map((row) => String(row.code)));
      // Someone deletes the first row once the first page is read.
      if (pages === 1) {
        await withAudit(
          db,
          { userId: owner, tableId: id, source: "test" },
          (tx) =>
            sql`delete from ${sql.table(physical)} where code = 'X-0'`.execute(
              tx,
            ),
        );
      }
    });
    // Every row once, as the table was when the read began: none is
    // skipped for the one that went.
    expect(pages).toBe(2);
    expect(read).toEqual(codes);
  });

  it("reads a table whole in the order people gave its rows, a page after the last", async () => {
    const baseId = (await insertBase(db, owner, { name: "Shelves" })).id;
    const { id } = await insertTable(db, owner, {
      baseId,
      name: "Books",
      columns: [{ label: "Code", fieldType: "text" }],
    });
    const engine = await engineOf(id);
    const physical = (await tableRow(id)).physicalName;
    await insertRows(
      db,
      engine,
      {
        userId: owner,
        tableId: id,
        physicalName: physical,
        baseId,
        reason: null,
        source: "test",
      },
      Array.from({ length: 2_500 }, (_, index) => ({
        code: `B-${String(index + 1)}`,
      })),
    );
    // Rows moved to the top: half to one place, which their numbers order,
    // half to places of more digits than a float holds, which a page must
    // start after exactly, or it reads a row again.
    await withAudit(db, { userId: owner, tableId: id, source: "test" }, (tx) =>
      sql`update ${sql.table(physical)} set tableurdb_position = case when tableurdb_seq % 2 = 0 then -5 else -1 + tableurdb_seq * 0.000000000000000001 + 0.000000000000000000001 end where code > 'B-2'`.execute(
        tx,
      ),
    );
    const order = await sql<{ code: string }>`select code from ${sql.table(
      physical,
    )} order by tableurdb_position, tableurdb_seq`.execute(db);
    const read: string[] = [];
    let pages = 0;
    await readAll(db, engine, ["code"], (page) => {
      pages += 1;
      expect(page.some((row) => "tableurdb_place" in row)).toBe(false);
      read.push(...page.map((row) => String(row.code)));
    });
    expect(pages).toBe(3);
    expect(read).toEqual(order.rows.map((row) => row.code));
  });
});
