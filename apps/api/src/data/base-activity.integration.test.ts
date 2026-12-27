/**
 * A base's activity, read by its members, against a real database: each
 * reads what was done in the tables and fields they see, by name, and
 * nothing of a field hidden from them or of a table whose rows a rule
 * keeps from them.
 */
import { randomBytes } from "node:crypto";
import type { ViewConfig } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { createTestDatabase } from "../test-database.js";
import { setTableAcl } from "./acl.js";
import { narrowOn } from "./rules.test-helpers.js";
import { withAudit } from "./audit-context.js";
import { baseActivity } from "./base-activity.js";
import { loadEngine } from "./engine.js";
import { findLiveTable } from "../services/rows.js";
import { insertRows, updateRows } from "./rows.js";
import {
  addColumn,
  insertBase,
  insertTable,
  updateColumn,
  updateTable,
} from "./schema-ops.js";
import { restoreColumn, trashColumn } from "./trash.js";
import { createView } from "./views.js";

const suffix = randomBytes(6).toString("hex");

describe("a base's activity", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let owner = "";
  let ada = "";
  let bob = "";
  let baseId = "";
  let clients = "";
  let orders = "";

  async function write(tableId: string) {
    const { engine, rows } = await loadEngine(db, tableId, () => true);
    const physical = rows.tables.find((table) => table.id === tableId);
    if (!physical) throw new Error("no table");
    const context = {
      userId: owner,
      tableId,
      physicalName: physical.physicalName,
      baseId,
      reason: null,
      source: "test",
    };
    return {
      insert: (...values: Array<Record<string, string>>) =>
        insertRows(db, engine, context, values),
      update: (rowId: string, values: Record<string, string>) =>
        updateRows(db, engine, context, [{ rowId, values }]),
    };
  }

  async function read(
    userId: string,
    before?: string,
    limit = 50,
    base = baseId,
  ) {
    return baseActivity(
      db,
      { userId, bindings: await loadBindings(db, userId) },
      { baseId: base, limit, ...(before ? { before } : {}) },
    );
  }

  /**
   * Edits as the trail keeps them, a tenth of a second apart from the start of a
   * minute still to come: what is written here never falls on either side of one.
   */
  async function edited(
    tableId: string,
    start: { minute: number; tenth?: number },
    rowIds: readonly string[],
    values: (index: number) => [old: object, now: object],
  ) {
    const edits = rowIds.map((rowId, index) => {
      const [old, now] = values(index);
      return { rowId, old, now, tenth: (start.tenth ?? 0) + index };
    });
    await sql`
      insert into audit_events
        (occurred_at, user_id, action, table_id, record_id, old_value, new_value)
      select date_trunc('minute', now()) + make_interval(
          mins => ${start.minute}, secs => (e.value ->> 'tenth')::float / 10),
        ${owner}::uuid, 'update', ${tableId}::uuid,
        (e.value ->> 'rowId')::uuid, e.value -> 'old', e.value -> 'now'
      from jsonb_array_elements(${JSON.stringify(edits)}::jsonb) as e(value)
    `.execute(db);
  }

  /** A base of its own with a table of seven rows, named "Row 0" and on. */
  async function sevenRows(name: string) {
    const base = (await insertBase(db, owner, { name })).id;
    const { id } = await insertTable(db, owner, {
      baseId: base,
      name,
      columns: [
        { name: "name", label: "Name", fieldType: "text" },
        { name: "cost", label: "Cost", fieldType: "text" },
      ],
    });
    const rows = await (
      await write(id)
    ).insert(
      ...Array.from({ length: 7 }, (_, index) => ({ name: `Row ${index}` })),
    );
    return { base, id, rows };
  }

  /** A table made since, which Ada edits without seeing its cost. */
  async function tableWithCost(name: string): Promise<string> {
    const { id } = await insertTable(db, owner, {
      baseId,
      name,
      columns: [
        { name: "name", label: "Name", fieldType: "text" },
        { name: "cost", label: "Cost", fieldType: "text" },
      ],
    });
    await withAudit(db, { userId: owner }, (tx) =>
      tx
        .insertInto("attributions")
        .values({ userId: ada, role: "editor", scope: "table", scopeId: id })
        .execute(),
    );
    await narrowOn(db, owner, {
      tableId: id,
      userId: ada,
      rowFilter: null,
      columns: [
        { column: "name", access: "write" },
        { column: "cost", access: "hide" },
      ],
    });
    return id;
  }

  beforeAll(async () => {
    const created = await createTestDatabase("base_activity");
    db = created.db;
    close = created.close;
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
    baseId = (await insertBase(db, owner, { name: "Ventes" })).id;
    await withAudit(db, { userId: owner }, (tx) =>
      tx
        .insertInto("attributions")
        .values([
          { userId: ada, role: "editor", scope: "base", scopeId: baseId },
          { userId: bob, role: "viewer", scope: "base", scopeId: baseId },
        ])
        .execute(),
    );
    clients = (
      await insertTable(db, owner, {
        baseId,
        name: "Clients",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "margin", label: "Margin", fieldType: "text" },
        ],
      })
    ).id;
    orders = (
      await insertTable(db, owner, {
        baseId,
        name: "Orders",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    // Ada does not see the margin; Bob sees only some orders.
    await narrowOn(db, owner, {
      tableId: clients,
      userId: ada,
      rowFilter: null,
      columns: [
        { column: "name", access: "write" },
        { column: "margin", access: "hide" },
      ],
    });
    await narrowOn(db, owner, {
      tableId: orders,
      userId: bob,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is", value: "Mine" }],
      },
      columns: [],
    });

    const clientRows = await write(clients);
    const [acme] = await clientRows.insert({ name: "Acme", margin: "12" });
    if (!acme) throw new Error("no row");
    await clientRows.update(acme, { name: "Acme Corp", margin: "15" });
    await clientRows.update(acme, { margin: "20" });
    await addColumn(db, owner, clients, { label: "Notes", fieldType: "text" });
    await updateTable(db, owner, { tableId: orders, name: "Purchases" });
    await (await write(orders)).insert({ title: "Mine" });
  });

  afterAll(async () => {
    await close?.();
  });

  it("tells a manager everything, newest first, by field name and row", async () => {
    const { events, next } = await read(owner);
    expect(next).toBeNull();
    expect(
      events.map((event) => [
        event.kind,
        event.table,
        event.fields,
        event.field,
        event.before,
      ]),
    ).toEqual([
      ["row_added", "Purchases", [], null, null],
      ["table_renamed", "Purchases", [], null, "Orders"],
      ["field_added", "Clients", [], "Notes", null],
      ["row_changed", "Clients", ["Margin"], null, null],
      ["row_changed", "Clients", ["Margin", "Name"], null, null],
      ["row_added", "Clients", [], null, null],
      // Each table's fields came with it: its creation tells them.
      ["table_added", "Purchases", [], null, null],
      ["table_added", "Clients", [], null, null],
    ]);
    // The row by its primary field as it reads now, and who did it.
    expect(events.at(-3)).toMatchObject({
      row: "Acme Corp",
      by: { name: "Owner" },
    });
  });

  it("leaves out of a member's activity the field hidden from them", async () => {
    const { events } = await read(ada);
    const clientsEvents = events.filter((event) => event.table === "Clients");
    // The edit of the margin alone is not told; the other loses it.
    expect(
      clientsEvents.map((event) => [event.kind, event.fields, event.field]),
    ).toEqual([
      ["row_changed", ["Name"], null],
      ["row_added", [], null],
      ["table_added", [], null],
    ]);
    // A field added later is hidden too, while their rules name the others.
    expect(events.some((event) => event.field === "Notes")).toBe(false);
  });

  it("leaves out of an edit a field the member sees on other rows only", async () => {
    const { base, id, rows } = await sevenRows("Shown");
    await withAudit(db, { userId: owner }, (tx) =>
      tx
        .insertInto("attributions")
        .values({ userId: bob, role: "viewer", scope: "base", scopeId: base })
        .execute(),
    );
    await narrowOn(db, owner, {
      tableId: id,
      userId: bob,
      rowFilter: null,
      columns: [
        { column: "name", access: "read" },
        {
          column: "cost",
          access: "read",
          rows: {
            conjunction: "and",
            conditions: [{ column: "name", op: "is", value: "Row 0" }],
          },
        },
      ],
    });
    const table = await write(id);
    await table.update(rows[1] ?? "", { cost: "12" });
    await table.update(rows[2] ?? "", { name: "Row two", cost: "15" });
    // Edited by the many in a minute: the cost of all seven, the name of
    // six. Only those six are told to Bob, and counted.
    await edited(id, { minute: 3 }, rows, () => [{ cost: "0" }, { cost: "1" }]);
    await edited(id, { minute: 3, tenth: 10 }, rows.slice(0, 6), () => [
      { name: "Row" },
      { name: "Same" },
    ]);
    // Read whole, and a line a page: a minute cut by a page is counted.
    const changed = async (userId: string, limit: number) => {
      const lines: unknown[] = [];
      let before: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const { events, next } = await read(userId, before, limit, base);
        for (const event of events) {
          if (event.kind === "row_changed") {
            lines.push([event.count, event.fields]);
          }
        }
        if (!next) break;
        before = next;
      }
      return lines;
    };
    for (const limit of [50, 1]) {
      expect(await changed(owner, limit)).toEqual([
        [7, []],
        [1, ["Cost", "Name"]],
        [1, ["Cost"]],
      ]);
      expect(await changed(bob, limit)).toEqual([
        [6, []],
        [1, ["Name"]],
      ]);
    }
  });

  it("leaves out a table whose rows a rule keeps from the reader", async () => {
    const { events } = await read(bob);
    expect(new Set(events.map((event) => event.table))).toEqual(
      new Set(["Clients"]),
    );
  });

  it("tells a member who opens only some views what those show", async () => {
    const { base, id, rows } = await sevenRows("Seen");
    const table = await write(id);
    await table.update(rows[1] ?? "", { cost: "12" });
    await table.update(rows[2] ?? "", { name: "Row two", cost: "15" });
    const { engine } = await loadEngine(db, id, () => true);
    const view = async (name: string, config: ViewConfig) =>
      (
        await createView(db, engine, owner, {
          tableId: id,
          name,
          viewType: "grid",
          config,
          ownerId: null,
        })
      ).id;
    const noCost = await view("No cost", { hiddenFields: ["cost"] });
    const first = await view("The first", {
      hiddenFields: ["cost"],
      filter: {
        conjunction: "and",
        conditions: [{ column: "name", op: "is", value: "Row 0" }],
      },
    });
    /** What Ada is told of the rows, her role on the table opening those views. */
    const toldThrough = async (...viewIds: string[]) => {
      await setTableAcl(db, owner, {
        tableId: id,
        userId: ada,
        rowFilter: null,
        columns: [],
        viewIds,
      });
      const { events } = await read(ada, undefined, 50, base);
      return events
        .filter((event) => event.kind === "row_changed")
        .map((event) => event.fields);
    };
    await withAudit(db, { userId: owner }, (tx) =>
      tx
        .insertInto("attributions")
        .values({ userId: ada, role: "viewer", scope: "table", scopeId: id })
        .execute(),
    );
    // Every row, less a field: the edit of that field alone is not told.
    expect(await toldThrough(noCost)).toEqual([["Name"]]);
    // Some rows only: nothing, and nothing once that view is gone.
    expect(await toldThrough(first)).toEqual([]);
    expect(await toldThrough(noCost, first)).toEqual([["Name"]]);
    await toldThrough(noCost);
    await withAudit(db, { userId: owner }, (tx) =>
      tx.deleteFrom("views").where("id", "=", noCost).execute(),
    );
    expect((await read(ada, undefined, 50, base)).events).toEqual([]);
  });

  it("reads page after page, none twice and none missed", async () => {
    const all = (await read(owner)).events.map((event) => event.id);
    const pages: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const read2 = await read(owner, before, 2);
      pages.push(...read2.events.map((event) => event.id));
      if (!read2.next) break;
      before = read2.next;
    }
    expect(pages).toEqual(all);
  });

  it("names one row edited many times in a minute, and what changed of it", async () => {
    const { base, id, rows } = await sevenRows("Filled in");
    const [only = ""] = rows;
    await edited(id, { minute: 2 }, Array<string>(7).fill(only), (index) =>
      index % 2
        ? [
            { name: "Row 0", cost: "1" },
            { name: "Row 0", cost: String(index) },
          ]
        : [{ name: "Row 0" }, { name: `Row 0.${index}` }],
    );
    // Counted in the database for a page of one, read whole for the other.
    for (const limit of [1, 100]) {
      const { events } = await read(owner, undefined, limit, base);
      expect(events[0]).toMatchObject({
        kind: "row_changed",
        count: 1,
        rowId: only,
        row: "Row 0",
        fields: ["Name", "Cost"],
      });
    }
  });

  it("tells rows moved by hand apart from rows changed", async () => {
    const { base, id, rows } = await sevenRows("Moved");
    await edited(id, { minute: 2 }, rows, (index) => [
      { name: `Row ${index}`, tableurdb_position: index },
      { name: `Row ${index}`, tableurdb_position: index + 10 },
    ]);
    await edited(id, { minute: 2, tenth: 10 }, rows.slice(0, 1), () => [
      { name: "Row 0" },
      { name: "Row zero" },
    ]);
    for (const limit of [2, 100]) {
      const { events } = await read(owner, undefined, limit, base);
      expect(
        events.slice(0, 2).map((event) => [event.kind, event.count]),
      ).toEqual([
        ["row_changed", 1],
        ["row_moved", 7],
      ]);
    }
  });

  it("loses no edit when a minute turns into a burst between two pages", async () => {
    const { base, id, rows } = await sevenRows("Growing");
    const renamed = (index: number): [object, object] => [
      { name: `Row ${index}` },
      { name: `Line ${index}` },
    ];
    await edited(id, { minute: 2 }, rows.slice(0, 5), renamed);
    const first = await read(owner, undefined, 2, base);
    expect(first.events.map((event) => event.rowId)).toEqual([
      rows[4],
      rows[3],
    ]);
    await edited(id, { minute: 2, tenth: 5 }, rows.slice(5), renamed);
    const second = await read(owner, first.next ?? "", 2, base);
    expect(second.events.map((event) => [event.kind, event.count])).toEqual([
      ["row_changed", 7],
      ["row_added", 7],
    ]);
    // A burst already told is not told again for having grown.
    const told = await read(owner, undefined, 1, base);
    expect(told.events).toMatchObject([{ kind: "row_changed", count: 7 }]);
    await edited(id, { minute: 2, tenth: 7 }, rows, renamed);
    const after = await read(owner, told.next ?? "", 1, base);
    expect(after.events).toMatchObject([{ kind: "row_added", count: 7 }]);
  });

  it("tells a burst on one line, with the number of rows the reader may know of", async () => {
    const bulk = await tableWithCost("Bulk");
    const rows = await write(bulk);
    const made = await rows.insert(
      ...Array.from({ length: 400 }, (_, index) => ({ name: `Row ${index}` })),
    );
    await addColumn(db, owner, bulk, { label: "Last", fieldType: "text" });
    await edited(bulk, { minute: 2 }, made.slice(0, 300), (index) => [
      { name: `Row ${index}`, cost: "0" },
      { name: `Row ${index}`, cost: "1" },
    ]);
    await edited(bulk, { minute: 2, tenth: 300 }, made.slice(0, 7), () => [
      { name: "Row" },
      { name: "Same" },
    ]);
    await edited(bulk, { minute: 2, tenth: 310 }, made.slice(0, 5), () => [
      { name: "Same" },
      { name: "Other" },
    ]);
    const told = async (userId: string, limit: number) => {
      const lines: Array<[string, number]> = [];
      let before: string | undefined;
      for (let page = 0; page < 60; page += 1) {
        const { events, next } = await read(userId, before, limit);
        expect(events.length).toBeLessThanOrEqual(limit);
        for (const event of events) {
          if (event.tableId !== bulk) continue;
          lines.push([event.kind, event.count]);
          // One row has its name and its link; many have neither.
          expect(event.rowId === null).toBe(
            event.count > 1 || !event.kind.startsWith("row_"),
          );
        }
        if (!next) break;
        before = next;
      }
      return lines;
    };
    // A page of 50 counts the minute; one of 200 holds it whole: both say
    // the same, and so do pages of one line each.
    for (const limit of [1, 50, 100]) {
      expect(await told(owner, limit)).toEqual([
        // However many times each was changed.
        ["row_changed", 300],
        ["field_added", 1],
        ["row_added", 400],
        ["table_added", 1],
      ]);
      // The 300 edits of the field kept from Ada are not told, nor counted.
      expect(await told(ada, limit)).toEqual([
        ["row_changed", 7],
        ["row_added", 400],
        ["table_added", 1],
      ]);
    }
  });

  it("goes on past what tells the reader nothing, and ends", async () => {
    const quiet = await tableWithCost("Quiet");
    const rows = await write(quiet);
    const [only] = await rows.insert({ name: "Only" });
    if (!only) throw new Error("no row");
    // Twenty minutes of edits of the field kept from them, one a minute.
    await sql`
      insert into audit_events
        (occurred_at, user_id, action, table_id, record_id, old_value, new_value)
      select now() + make_interval(mins => i), ${owner}::uuid, 'update',
        ${quiet}::uuid, ${only}::uuid,
        jsonb_build_object('name', 'Only', 'cost', i::text),
        jsonb_build_object('name', 'Only', 'cost', (i + 1)::text)
      from generate_series(1, 20) as i`.execute(db);
    const seen: string[] = [];
    let before: string | undefined;
    let pages = 0;
    for (; pages < 60; pages += 1) {
      const { events, next } = await read(ada, before, 1);
      seen.push(...events.map((event) => event.id));
      if (!next) break;
      expect(next).not.toBe(before);
      before = next;
    }
    expect(pages).toBeLessThan(60);
    expect(seen).toEqual(
      (await read(ada, undefined, 100)).events.map((event) => event.id),
    );
  });

  it("tells a field sent to the trash, brought back and renamed, by its name then", async () => {
    const leads = (
      await insertTable(db, owner, {
        baseId,
        name: "Leads",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "phone", label: "Phone", fieldType: "text" },
        ],
      })
    ).id;
    const table = await findLiveTable(db, leads);
    if (!table) throw new Error("no table");
    await trashColumn(db, owner, table, "phone");
    const { id } = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", leads)
      .where("name", "=", "phone")
      .executeTakeFirstOrThrow();
    await restoreColumn(db, owner, id);
    await updateColumn(db, owner, table, { name: "phone", label: "Mobile" });
    const { events } = await read(owner);
    expect(
      events
        .filter((event) => event.table === "Leads")
        .map((event) => [event.kind, event.field, event.before]),
    ).toEqual([
      ["field_changed", "Mobile", "Phone"],
      ["field_added", "Phone", null],
      ["field_deleted", "Phone", null],
      ["table_added", null, null],
    ]);
  });
});
