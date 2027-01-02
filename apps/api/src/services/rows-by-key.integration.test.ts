/**
 * Records written on the row that holds their key, or added when none does
 * (`saveRowsByKey`), against a real database: which rows are found, what
 * is written of them, what refuses the whole batch, and two calls at once.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { AppError } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { keyRing } from "../auth/key-ring.js";
import { setTableAcl } from "../data/acl.js";
import { withAudit } from "../data/audit-context.js";
import { addRelation } from "../data/relations.js";
import { setRowStatus } from "../data/rows.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import {
  createRecords,
  deleteRecords,
  listRecords,
  saveRecords,
  updateRecords,
} from "../public-api/index.js";
import type { Actor, PublicApiDeps } from "../public-api/index.js";
import { addLocalGroupMember, createLocalGroup } from "../scim/groups.js";
import { createTestDatabase } from "../test-database.js";
import { findLiveTable } from "./rows.js";

type Published = { op: string; rowIds?: readonly string[] };

describe("records written by a key field", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let deps: PublicApiDeps;
  let owner: Actor;
  let editor: Actor;
  let reader: Actor;
  let both: Actor;
  let baseId = "";
  let stock = "";
  let shelves = "";
  let physical = "";
  const published: Published[] = [];

  async function actor(userId: string): Promise<Actor> {
    return {
      user: {
        id: userId,
        email: `${userId}@example.org`,
        displayName: "Someone",
        isAdmin: false,
        isSupport: false,
        isAuditor: false,
        instanceRoles: [],
      },
      bindings: await loadBindings(db, userId),
    };
  }

  /** What the table holds, by its code. */
  async function held() {
    const { records } = await listRecords(deps, owner, stock, { limit: 100 });
    return Object.fromEntries(
      records.map((record) => [
        String(record.fields.code),
        { id: record.id, ...record.fields },
      ]),
    );
  }

  const save = (
    records: ReadonlyArray<Record<string, unknown>>,
    more: Record<string, unknown> = {},
    who = owner,
  ) =>
    saveRecords(deps, who, stock, {
      key: "code",
      records: records.map((fields) => ({ fields })),
      ...more,
    });

  const audit = () => ({
    userId: owner.user.id,
    tableId: stock,
    source: "web",
  });

  /** What a call is refused as: its code, what it names, which record. */
  async function refused(call: Promise<unknown>) {
    try {
      await call;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return [error.code, error.detail, error.record];
    }
    return "ok";
  }

  beforeAll(async () => {
    const created = await createTestDatabase("rows_by_key");
    db = created.db;
    close = created.close;
    deps = {
      db,
      bus: {
        publish: (_channel: string, message: string) => {
          published.push(JSON.parse(message) as Published);
          return Promise.resolve();
        },
      } as never,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
    const suffix = randomBytes(6).toString("hex");
    const people = await db
      .insertInto("users")
      .values([
        { email: `owner-${suffix}@example.org`, displayName: "Owner" },
        { email: `editor-${suffix}@example.org`, displayName: "Editor" },
        { email: `reader-${suffix}@example.org`, displayName: "Reader" },
        { email: `both-${suffix}@example.org`, displayName: "Both" },
      ])
      .returning("id")
      .execute();
    const ownerId = people[0]?.id ?? "";
    const editorId = people[1]?.id ?? "";
    const readerId = people[2]?.id ?? "";
    const bothId = people[3]?.id ?? "";
    baseId = (await insertBase(db, ownerId, { name: "Shop" })).id;
    shelves = (
      await insertTable(db, ownerId, {
        baseId,
        name: "Shelves",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    stock = (
      await insertTable(db, ownerId, {
        baseId,
        name: "Stock",
        columns: [
          { name: "code", label: "Code", fieldType: "text", unique: true },
          { name: "size", label: "Size", fieldType: "number", unique: true },
          { name: "day", label: "Day", fieldType: "date", unique: true },
          { name: "title", label: "Title", fieldType: "text" },
          { name: "team", label: "Team", fieldType: "text" },
        ],
      })
    ).id;
    await addRelation(db, ownerId, {
      tableId: stock,
      name: "shelf",
      label: "Shelf",
      kind: "one_to_many",
      targetTableId: shelves,
    });
    const groupId = (
      await createLocalGroup(db, ownerId, {
        displayName: `North ${suffix}`,
        description: null,
      })
    ).id;
    await addLocalGroupMember(db, ownerId, { groupId, userId: bothId });
    const table = { role: "editor", scope: "table", scopeId: stock } as const;
    await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values([
          { userId: editorId, ...table },
          { userId: readerId, ...table },
          { userId: bothId, ...table },
          { groupId, ...table },
        ])
        .execute(),
    );
    const north = {
      conjunction: "and" as const,
      conditions: [{ column: "team", op: "is" as const, value: "north" }],
    };
    // The editor sees their team's rows only, and writes them.
    await setTableAcl(db, ownerId, {
      tableId: stock,
      userId: editorId,
      rowFilter: north,
      columns: [],
    });
    // One reads the codes and does not write them.
    await setTableAcl(db, ownerId, {
      tableId: stock,
      userId: readerId,
      rowFilter: null,
      columns: [
        { column: "code", access: "read" },
        { column: "title", access: "write" },
        { column: "team", access: "write" },
      ],
    });
    // One writes every row, and is given the codes of the north's alone.
    await setTableAcl(db, ownerId, {
      tableId: stock,
      userId: bothId,
      rowFilter: null,
      columns: [
        { column: "code", access: "hide" },
        { column: "title", access: "write" },
        { column: "team", access: "write" },
      ],
    });
    await setTableAcl(db, ownerId, {
      tableId: stock,
      groupId,
      rowFilter: north,
      columns: [],
    });
    owner = await actor(ownerId);
    editor = await actor(editorId);
    reader = await actor(readerId);
    both = await actor(bothId);
    physical = (await findLiveTable(db, stock))?.physicalName ?? "";
  }, 120_000);

  beforeEach(async () => {
    await withAudit(db, audit(), (tx) =>
      sql`delete from ${sql.table(physical)}`.execute(tx),
    );
    published.length = 0;
  });

  afterAll(async () => {
    await close?.();
  });

  it("creates what no row holds, changes the row that does, and answers in the order sent", async () => {
    const [first] = (
      await createRecords(deps, owner, stock, {
        records: [{ fields: { code: "B", title: "Bolt", team: "north" } }],
      })
    ).records;
    published.length = 0;
    const { records } = await save([
      { code: "A", title: "Axle" },
      { code: "B", title: "Bolt, long" },
      { code: "C" },
    ]);
    expect(records.map((record) => record.created)).toEqual([
      true,
      false,
      true,
    ]);
    expect(records[1]?.id).toBe(first?.id);
    const now = await held();
    expect(now.A).toEqual({ id: records[0]?.id, code: "A", title: "Axle" });
    // A field the record does not name keeps its value.
    expect(now.B).toEqual({
      id: first?.id,
      code: "B",
      title: "Bolt, long",
      team: "north",
    });
    expect(now.C).toEqual({ id: records[2]?.id, code: "C" });
    expect(
      published.filter((message) => message.rowIds?.length).map((m) => m.op),
    ).toEqual(["update", "insert"]);
  });

  it("sent again, finds the rows it made and writes nothing new", async () => {
    const batch = [{ code: "A", title: "Axle" }, { code: "B" }];
    const made = await save(batch);
    const again = await save(batch);
    expect(again.records).toEqual(
      made.records.map(({ id }) => ({ id, created: false })),
    );
    expect(Object.keys(await held())).toHaveLength(2);
  });

  it("compares a number as a number, a day as a day and a text to the letter", async () => {
    const { records } = await save([
      { code: "A", size: 1.5, day: "2026-12-01" },
    ]);
    const id = records[0]?.id;
    const by = async (key: string, fields: Record<string, unknown>) =>
      (await save([fields], { key })).records[0];
    expect(await by("size", { size: "1.50" })).toEqual({ id, created: false });
    expect(await by("day", { day: "2026-12-01" })).toEqual({
      id,
      created: false,
    });
    expect(await by("code", { code: "a" })).toMatchObject({ created: true });
  });

  it("reads the key loosely with typecast, and by its label with fieldKey", async () => {
    const { records } = await save([{ code: "A", size: 1200 }]);
    const again = await saveRecords(deps, owner, stock, {
      key: "Size",
      fieldKey: "label",
      typecast: true,
      records: [{ fields: { Size: " 1200 ", Title: "Wide" } }],
    });
    expect(again.records).toEqual([{ id: records[0]?.id, created: false }]);
    expect((await held()).A).toMatchObject({ title: "Wide" });
  });

  it("refuses a field that does not keep each value once, a missing key and one given twice, naming the record", async () => {
    expect(await refused(save([{ title: "x" }], { key: "title" }))).toEqual([
      "key_not_unique",
      "Title",
      undefined,
    ]);
    expect(await refused(save([{ code: "A" }], { key: "nothing" }))).toEqual([
      "unknown_column",
      "nothing",
      undefined,
    ]);
    for (const fields of [{ title: "x" }, { code: null }, { code: "" }]) {
      expect(await refused(save([{ code: "A" }, fields]))).toEqual([
        "value_required",
        "Code",
        1,
      ]);
    }
    expect(
      await refused(
        save([{ size: 1 }, { size: 2 }, { size: "1.0" }], { key: "size" }),
      ),
    ).toEqual(["duplicate_values", "Size", 2]);
    expect(await held()).toEqual({});
  });

  it("writes every record or none", async () => {
    await save([
      { code: "A", title: "Axle", size: 1 },
      { code: "B", size: 2 },
    ]);
    // The new row's size is another row's: the change before it is undone.
    expect(
      await refused(
        save([
          { code: "A", title: "Changed" },
          { code: "C", size: 2 },
        ]),
      ),
    ).toEqual(["value_duplicate", "Size", 1]);
    // A link to a row that is not there is met once the rows are written.
    expect(
      await refused(
        save([
          { code: "A", title: "Changed" },
          { code: "C", shelf: [randomUUID()] },
        ]),
      ),
    ).toEqual(["unknown_row", undefined, 1]);
    const now = await held();
    expect(Object.keys(now).sort()).toEqual(["A", "B"]);
    expect(now.A).toMatchObject({ title: "Axle" });
  });

  it("names the record refused by its place in the batch, found or not", async () => {
    await save([{ code: "B" }]);
    expect(
      await refused(save([{ code: "A" }, { code: "B", size: "wide" }])),
    ).toEqual(["invalid_cell", "size", 1]);
    expect(
      await refused(
        save([{ code: "B" }, { code: "A" }, { code: "C", size: "wide" }]),
      ),
    ).toEqual(["invalid_cell", "size", 2]);
  });

  it("writes links on both kinds of row, in the same transaction", async () => {
    const made = await createRecords(deps, owner, shelves, {
      records: [{ fields: { name: "Top" } }, { fields: { name: "Low" } }],
    });
    const [top, low] = made.records.map((record) => record.id);
    await save([{ code: "A", shelf: [top] }]);
    await save([
      { code: "A", shelf: [low] },
      { code: "B", shelf: [top] },
    ]);
    const now = await held();
    expect(now.A).toMatchObject({ shelf: [{ id: low }] });
    expect(now.B).toMatchObject({ shelf: [{ id: top }] });
    const events = await db
      .selectFrom("auditEvents")
      .select((eb) => eb.fn.countAll<string>().as("total"))
      .where("tableId", "=", stock)
      .where("action", "=", "insert")
      .where("recordId", "=", String(now.B?.id))
      .executeTakeFirstOrThrow();
    expect(Number(events.total)).toBe(1);
  });

  it("holds the writer's row rule: a hidden row is a value taken, and none leaves the rule", async () => {
    await save([
      { code: "N", team: "north", title: "Ours" },
      { code: "S", team: "south", title: "Theirs" },
    ]);
    expect(
      (await save([{ code: "N", title: "Mine" }], {}, editor)).records,
    ).toMatchObject([{ created: false }]);
    const taken = await refused(
      save([{ code: "N" }, { code: "S", title: "Mine" }], {}, editor),
    );
    expect(taken).toEqual(["value_duplicate", "Code", 1]);
    expect(
      await refused(save([{ code: "X", team: "south" }], {}, editor)),
    ).toEqual(["row_outside_rule", undefined, undefined]);
    expect(
      await refused(save([{ code: "N", team: "south" }], {}, editor)),
    ).toEqual(["row_outside_rule", undefined, undefined]);
    const now = await held();
    expect(now.N).toMatchObject({ title: "Mine", team: "north" });
    expect(now.S).toMatchObject({ title: "Theirs" });
    expect(now.X).toBeUndefined();
  });

  it("matches on a key its caller writes, on the rows where they read it", async () => {
    const made = await save([
      { code: "N", team: "north", title: "Ours" },
      { code: "S", team: "south", title: "Theirs" },
    ]);
    expect(
      await refused(save([{ code: "N", title: "Mine" }], {}, reader)),
    ).toEqual(["access_denied", undefined, undefined]);
    // They read the southern row, and not its code: they are not told that
    // this row holds it, nor write it by it.
    expect(
      await refused(
        save([{ code: "N", title: "Mine" }, { code: "S" }], {}, both),
      ),
    ).toEqual(["value_duplicate", "Code", 1]);
    expect(
      (await save([{ code: "N", title: "Mine" }], {}, both)).records,
    ).toEqual([{ id: made.records[0]?.id, created: false }]);
    expect(await held()).toMatchObject({
      N: { title: "Mine" },
      S: { title: "Theirs" },
    });
  });

  it("makes one row of a new value that several calls send at once", async () => {
    const calls = Array.from({ length: 8 }, (_, call) =>
      save([
        { code: "K1", title: `call ${call}` },
        { code: "K2" },
        { code: "K3" },
      ]),
    );
    const answers = await Promise.all(calls);
    expect(Object.keys(await held()).sort()).toEqual(["K1", "K2", "K3"]);
    for (const place of [0, 1, 2]) {
      const saved = answers.map((answer) => answer.records[place]);
      expect(new Set(saved.map((record) => record?.id)).size).toBe(1);
      expect(saved.filter((record) => record?.created)).toHaveLength(1);
    }
  }, 60_000);

  it("finds the row again when its key moved between the look and the write", async () => {
    const { records } = await save([{ code: "A", title: "Axle" }]);
    const id = String(records[0]?.id);
    // Another writer holds the row, its key changed and not committed yet.
    let release = () => {};
    const kept = new Promise<void>((resolve) => {
      release = resolve;
    });
    let moved = () => {};
    const changed = new Promise<void>((resolve) => {
      moved = resolve;
    });
    const other = withAudit(db, audit(), async (tx) => {
      await sql`update ${sql.table(physical)} set code = 'Z' where id = ${id}`.execute(
        tx,
      );
      moved();
      await kept;
    });
    await changed;
    const call = save([{ code: "A", title: "New" }]);
    await waitingOnLock();
    release();
    await other;
    const [saved] = (await call).records;
    expect(saved).toMatchObject({ created: true });
    expect(saved?.id).not.toBe(id);
    const now = await held();
    expect(now.Z).toMatchObject({ id, title: "Axle" });
    expect(now.A).toMatchObject({ title: "New" });
  });

  // The last one: its row is sealed, and is not taken out before another.
  it("changes nothing of a sealed row, nor of the others sent with it", async () => {
    const { records } = await save([{ code: "A", title: "Axle" }]);
    const table = await findLiveTable(db, stock);
    if (!table) throw new Error("No table");
    for (const status of ["submitted", "locked"] as const) {
      await setRowStatus(db, {
        userId: owner.user.id,
        role: "owner",
        table,
        rowId: String(records[0]?.id),
        status,
      });
    }
    const id = String(records[0]?.id);
    // The record refused is named, as in an update by the rows' ids.
    const other = (await save([{ code: "B" }])).records[0]?.id;
    expect(
      await refused(
        updateRecords(deps, owner, stock, {
          records: [
            { id: other, fields: {} },
            { id: other, fields: { title: "Bolt" } },
            { id, fields: { title: "Changed" } },
          ],
        }),
      ),
    ).toEqual(["row_locked", undefined, 2]);
    expect(
      await refused(
        save([
          { code: "C" },
          { code: "B", title: "Bolt" },
          { code: "A", title: "Changed" },
        ]),
      ),
    ).toEqual(["row_locked", undefined, 2]);
    // A deletion names it too, and one that is there no more.
    const gone = (await save([{ code: "G" }])).records[0]?.id ?? "";
    await deleteRecords(deps, owner, stock, [gone]);
    for (const [last, code] of [
      [id, "row_locked"],
      [gone, "no_row"],
    ] as const) {
      expect(
        await refused(deleteRecords(deps, owner, stock, [String(other), last])),
      ).toEqual([code, undefined, 1]);
    }
    // Found, and nothing to write of it: it is left as it is.
    expect((await save([{ code: "A" }])).records).toEqual([
      { id, created: false },
    ]);
    expect(Object.keys(await held()).sort()).toEqual(["A", "B"]);
    expect((await held()).B).toEqual({ id: other, code: "B" });
  });

  /** Until a statement of this database waits for a lock. */
  async function waitingOnLock() {
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      const { rows } = await sql<{ n: number }>`
        select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
      `.execute(db);
      if ((rows[0]?.n ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Nothing waited");
  }
});
