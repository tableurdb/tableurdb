import { randomBytes, randomInt } from "node:crypto";
import { keyRing } from "../auth/key-ring.js";
import cookie from "@fastify/cookie";
import { indexName, type Given } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { insertComputed } from "../data/computed.js";
import { addRelation } from "../data/relations.js";
import { importIntoTable } from "../data/import-commit.js";
import { rowsSource } from "../data/import-request.js";
import { insertBase, insertTable, updateColumn } from "../data/schema-ops.js";
import { gridChannel } from "../realtime/channels.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { registerRestApi } from "../rest-api.js";
import { createTestDatabase } from "../test-database.js";
import { loadBindings } from "../auth/access.js";
import {
  createRows,
  deleteRows,
  findLiveTable,
  loadRowScope,
  moveRows,
  replaceLinks,
  restoreRows,
  updateRows,
} from "./rows.js";

const suffix = randomBytes(6).toString("hex");

describe("row writes through the REST API", () => {
  let database: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  const recorder = recordingBus();
  let token = "";
  let clientsId = "";
  let ordersId = "";
  let tasksId = "";
  let ownerId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("rows");
    database = created.db;
    close = created.close;

    const people = await database
      .insertInto("users")
      .values([
        { email: `owner-${suffix}@example.com`, displayName: "Owner" },
        { email: `editor-${suffix}@example.com`, displayName: "Editor" },
      ])
      .returning("id")
      .execute();
    const owner = people[0]?.id ?? "";
    ownerId = owner;
    const editor = people[1]?.id ?? "";
    const baseId = (await insertBase(database, owner, { name: "Rows" })).id;
    clientsId = (
      await insertTable(database, owner, {
        baseId,
        name: "Clients",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "city", label: "City", fieldType: "text" },
          { name: "balance", label: "Balance", fieldType: "number" },
        ],
      })
    ).id;
    ordersId = (
      await insertTable(database, owner, {
        baseId,
        name: "Orders",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    tasksId = (
      await insertTable(database, owner, {
        baseId,
        name: "Tasks",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "notes", label: "Notes", fieldType: "text" },
          { name: "due", label: "Due", fieldType: "date", required: true },
        ],
      })
    ).id;
    await addRelation(database, owner, {
      tableId: ordersId,
      name: "client",
      label: "Client",
      kind: "one_to_many",
      targetTableId: clientsId,
      twoWay: true,
      inverseLabel: "Orders",
      inverseName: "orders",
    });
    // Orders shows each client's city: its values move when Clients changes.
    await insertComputed(
      database,
      owner,
      {
        tableId: ordersId,
        name: "client_city",
        label: "Client city",
        relation: "client",
        target: "city",
      },
      () => true,
    );
    await withAudit(database, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values([
          // The editor may read orders, not change them: roles add up, so
          // they hold theirs table by table, and none on the base.
          {
            userId: editor,
            role: "editor",
            scope: "table",
            scopeId: clientsId,
          },
          { userId: editor, role: "editor", scope: "table", scopeId: tasksId },
          { userId: editor, role: "viewer", scope: "table", scopeId: ordersId },
        ])
        .execute(),
    );
    token = (await createApiToken(database, editor, "test")).token;

    app = Fastify();
    await app.register(cookie);
    registerRestApi(app, {
      db: database,
      bus: recorder.bus,
      publicUrl: "http://localhost",
      keys: keyRing(randomBytes(32)),
      notify: () => Promise.resolve(),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  async function call(
    method: "POST" | "PATCH",
    tableId: string,
    payload: unknown,
  ) {
    return app.inject({
      method,
      url: `/api/v1/tables/${tableId}/records`,
      headers: { authorization: `Bearer ${token}` },
      payload: payload as Record<string, unknown>,
    });
  }

  it("tells the tables that read a changed table that their values moved", async () => {
    const created = await call("POST", clientsId, {
      records: [{ fields: { name: "Acme", city: "Lyon" } }],
    });
    expect(created.statusCode).toBe(200);
    const id = created.json<{ records: Array<{ id: string }> }>().records[0]
      ?.id;
    expect(id).toBeTruthy();

    recorder.published.length = 0;
    const updated = await call("PATCH", clientsId, {
      records: [{ id, fields: { city: "Nantes" } }],
    });
    expect(updated.statusCode).toBe(200);
    expect(recorder.published).toContainEqual({
      channel: gridChannel(clientsId),
      message: {
        type: "rows",
        channel: clientsId,
        op: "update",
        rowIds: [id],
      },
    });
    expect(recorder.published).toContainEqual({
      channel: gridChannel(ordersId),
      message: { type: "stale", channel: ordersId },
    });
  });

  it("keeps every digit of an exact number, in and out", async () => {
    // 2^53 + 1, with cents: a float would round both ends.
    const exact = "9007199254740993.25";
    const created = await call("POST", clientsId, {
      records: [{ fields: { name: "Exact", balance: exact } }],
    });
    expect(created.statusCode).toBe(200);
    const id = created.json<{ records: Array<{ id: string }> }>().records[0]
      ?.id;
    const read = await app.inject({
      method: "GET",
      url: `/api/v1/tables/${clientsId}/records/${id ?? ""}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(read.json<{ fields: { balance: unknown } }>().fields.balance).toBe(
      exact,
    );
    // A JSON number is still accepted, as the decimal it prints as.
    const typed = await call("PATCH", clientsId, {
      records: [{ id, fields: { balance: 12.5 } }],
    });
    expect(typed.statusCode).toBe(200);
  });

  it("refuses a link that writes a table the caller may only read", async () => {
    // Linking orders from the client side writes each order's foreign key.
    const created = await call("POST", clientsId, {
      records: [{ fields: { name: "Initech" } }],
    });
    const clientId = created.json<{ records: Array<{ id: string }> }>()
      .records[0]?.id;
    const refused = await call("PATCH", clientsId, {
      records: [{ id: clientId, fields: { orders: [] } }],
    });
    expect(refused.statusCode).toBe(403);
  });

  it("refuses a relation given as a plain value", async () => {
    const table = await findLiveTable(database, clientsId);
    if (!table) throw new Error("no table");
    const scope = await loadRowScope(
      database,
      { userId: ownerId, bindings: await loadBindings(database, ownerId) },
      table,
    );
    await expect(
      createRows(
        { db: database, bus: recorder.bus, log: () => undefined },
        scope,
        [{ values: { orders: "x" } }],
        { source: "web" },
      ),
    ).rejects.toMatchObject({ code: "invalid_relation" });
  });

  it("asks each write the right it needs of whoever writes, whatever way in forgot to", async () => {
    const table = await findLiveTable(database, clientsId);
    const orders = await findLiveTable(database, ordersId);
    if (!table || !orders) throw new Error("no table");
    const deps = { db: database, bus: recorder.bus, log: () => undefined };
    const meta = { source: "web" } as const;
    // Given on the base: each role reads both tables, so that a link's
    // check of the other side refuses nothing by itself.
    const as = (role: Given | null, on = table) =>
      loadRowScope(
        database,
        {
          userId: ownerId,
          bindings: role ? [{ role, scope: "base", scopeId: on.baseId }] : [],
        },
        on,
      );
    const contributor = await as("contributor");
    const [kept, thrown] = await createRows(
      deps,
      contributor,
      [{ values: { name: "Kept" } }, { values: { name: "Thrown" } }],
      meta,
    );
    const [order] = await createRows(
      deps,
      await as("contributor", orders),
      [{ values: { title: "An order" } }],
      meta,
    );
    if (!kept || !thrown || !order) throw new Error("no rows");
    await deleteRows(deps, contributor, [thrown], meta);

    // A validator reads rows and takes their steps; it writes none.
    const validator = await as("validator");
    const validatorOfOrders = await as("validator", orders);
    const refusals: Array<() => Promise<unknown>> = [
      () => createRows(deps, validator, [{ values: { name: "No" } }], meta),
      () =>
        updateRows(
          deps,
          validator,
          [{ rowId: kept, values: { name: "No" } }],
          meta,
        ),
      () => moveRows(deps, validator, [kept], { after: kept }, meta),
      () =>
        replaceLinks(
          deps,
          validatorOfOrders,
          order,
          { column: "client", targetIds: [kept] },
          meta,
        ),
      () => restoreRows(deps, validator, [thrown], meta),
    ];
    // A role that writes and does not delete puts nothing back.
    const writer = await as({
      id: "00000000-0000-4000-8000-0000000000a1",
      name: "Writes",
      permissions: ["rows.read", "rows.write"],
    });
    refusals.push(() => restoreRows(deps, writer, [thrown], meta));
    // No role at all writes nothing, unless it is a public form's answer.
    const nobody = await as(null);
    refusals.push(() =>
      createRows(deps, nobody, [{ values: { name: "No" } }], meta),
    );
    for (const refused of refusals) {
      await expect(refused()).rejects.toMatchObject({ code: "access_denied" });
    }

    // Each right given, the same writes pass.
    await replaceLinks(
      deps,
      await as("contributor", orders),
      order,
      { column: "client", targetIds: [kept] },
      meta,
    );
    expect(
      await updateRows(
        deps,
        writer,
        [{ rowId: kept, values: { name: "Kept, renamed" } }],
        meta,
      ),
    ).toEqual([kept]);
    expect((await restoreRows(deps, contributor, [thrown], meta)).ids).toEqual([
      thrown,
    ]);
    expect(
      await createRows(
        deps,
        {
          ...nobody,
          form: {
            by: "anyone",
            maker: { userId: nobody.actorId, bindings: [] },
          },
        },
        [{ values: { name: "An answer" } }],
        { source: "form", fixedReason: null },
      ),
    ).toHaveLength(1);
  });

  it("writes many rows in few statements, and names each one's id in order", async () => {
    const table = await findLiveTable(database, clientsId);
    if (!table) throw new Error("no table");
    const scope = await loadRowScope(
      database,
      { userId: ownerId, bindings: await loadBindings(database, ownerId) },
      table,
    );
    // Runs of the same fields, a row of other fields between them, an
    // empty value, and a row that sets nothing.
    const rows = Array.from({ length: 120 }, (_, index) => {
      const values: Record<string, string | null> =
        index === 60
          ? {}
          : index % 25 === 7
            ? { name: `Bulk ${String(index)}`, city: "Lyon", balance: null }
            : { name: `Bulk ${String(index)}` };
      return { values };
    });
    const ids = await createRows(
      { db: database, bus: recorder.bus, log: () => undefined },
      scope,
      rows,
      { source: "web" },
    );
    expect(ids).toHaveLength(120);
    const stored = await sql<{
      id: string;
      name: string | null;
      city: string | null;
      seq: string;
    }>`
      select "id", "name", "city", "tableurdb_seq"::text as seq
      from ${sql.table(table.physicalName)}
      where "id" = any(${ids}::uuid[])
    `.execute(database);
    const byId = new Map(stored.rows.map((row) => [row.id, row]));
    expect(ids.map((id) => byId.get(id)?.name ?? null)).toEqual(
      rows.map((row) => row.values.name ?? null),
    );
    expect(byId.get(ids[7] ?? "")?.city).toBe("Lyon");
    // Created in the order given: the sequence follows it.
    const sequence = ids.map((id) => BigInt(byId.get(id)?.seq ?? "0"));
    expect(
      sequence.every(
        (value, index) => index === 0 || value > (sequence[index - 1] ?? 0n),
      ),
    ).toBe(true);
    // Each row is in the audit trail, as when written one at a time.
    const audited = await database
      .selectFrom("auditEvents")
      .select("recordId")
      .where("tableId", "=", clientsId)
      .where("action", "=", "insert")
      .where("recordId", "in", ids)
      .execute();
    expect(audited).toHaveLength(120);
  });

  it("refuses an update whose caller read another value than the row holds", async () => {
    const created = await call("POST", clientsId, {
      records: [{ fields: { name: "Seen", city: "Lyon" } }],
    });
    const id = created.json<{ records: Array<{ id: string }> }>().records[0]
      ?.id;
    // The caller read "Lyon"; someone wrote "Nantes" since.
    await call("PATCH", clientsId, {
      records: [{ id, fields: { city: "Nantes" } }],
    });
    const refused = await call("PATCH", clientsId, {
      records: [{ id, fields: { city: "Paris" }, expected: { city: "Lyon" } }],
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ code: string; detail: string }>()).toMatchObject({
      code: "row_conflict",
      detail: "City",
    });
    const taken = await call("PATCH", clientsId, {
      records: [
        { id, fields: { city: "Paris" }, expected: { city: "Nantes" } },
      ],
    });
    expect(taken.statusCode).toBe(200);
  });

  it("says which field already holds a value, when it keeps each value once", async () => {
    const table = await findLiveTable(database, clientsId);
    if (!table) throw new Error("no table");
    const created = await call("POST", clientsId, {
      records: [
        { fields: { name: "Unique one", city: "Brest" } },
        { fields: { name: "Unique two", city: "Reims" } },
      ],
    });
    const [, second] = created
      .json<{ records: Array<{ id: string }> }>()
      .records.map((record) => record.id);
    // Every other test's rows have a name of their own or none.
    await updateColumn(database, ownerId, table, {
      name: "name",
      unique: true,
    });
    try {
      const changed = await call("PATCH", clientsId, {
        records: [{ id: second, fields: { name: "Unique one" } }],
      });
      expect(changed.statusCode).toBe(409);
      expect(changed.json<{ code: string; detail: string }>()).toMatchObject({
        code: "value_duplicate",
        detail: "Name",
      });
      const added = await call("POST", clientsId, {
        records: [{ fields: { name: "Unique two" } }],
      });
      expect(added.statusCode).toBe(409);
      expect(added.json<{ code: string; detail: string }>()).toMatchObject({
        code: "value_duplicate",
        detail: "Name",
      });
      // A value nobody holds is taken as before.
      const free = await call("PATCH", clientsId, {
        records: [{ id: second, fields: { name: "Unique three" } }],
      });
      expect(free.statusCode).toBe(200);
      // One its index cannot hold is refused as that, never as a fault.
      for (const length of [1_500, 4_000]) {
        const name = Array.from({ length }, () =>
          String.fromCodePoint(0x4e00 + randomInt(20_000)),
        ).join("");
        for (const [method, record] of [
          ["PATCH", { id: second, fields: { name } }],
          ["POST", { fields: { name } }],
        ] as const) {
          const long = await call(method, clientsId, { records: [record] });
          expect(long.statusCode).toBe(400);
          expect(long.json()).toMatchObject({
            code: "unique_value_too_long",
            field: "name",
          });
        }
      }
    } finally {
      await updateColumn(database, ownerId, table, {
        name: "name",
        unique: false,
      });
    }
  });

  it("names the field whose value is taken, of several that keep each value once", async () => {
    const clients = await findLiveTable(database, clientsId);
    if (!clients) throw new Error("no table");
    const { id: badgesId } = await insertTable(database, ownerId, {
      baseId: clients.baseId,
      name: "Badges",
      columns: [
        { name: "holder", label: "Holder", fieldType: "text", unique: true },
        { name: "badge", label: "Badge", fieldType: "text", unique: true },
      ],
    });
    const badges = await findLiveTable(database, badgesId);
    if (!badges) throw new Error("no table");
    const scope = await loadRowScope(
      database,
      { userId: ownerId, bindings: await loadBindings(database, ownerId) },
      badges,
    );
    const write = (values: Record<string, string>) =>
      createRows(
        { db: database, bus: recorder.bus, log: () => undefined },
        scope,
        [{ values }],
        { source: "web" },
      );
    expect(await write({ holder: "Ada", badge: "B-1" })).toHaveLength(1);
    for (const [values, detail] of [
      [{ holder: "Grace", badge: "B-1" }, "Badge"],
      [{ holder: "Ada", badge: "B-2" }, "Holder"],
    ] as const) {
      await expect(write(values)).rejects.toMatchObject({
        code: "value_duplicate",
        detail,
      });
    }
    // Past a second limit PostgreSQL names no index: the field is the one
    // given such a text, and none is named where two were.
    const long = () =>
      Array.from({ length: 4_000 }, () =>
        String.fromCodePoint(0x4e00 + randomInt(20_000)),
      ).join("");
    await expect(write({ holder: "Lin", badge: long() })).rejects.toMatchObject(
      { code: "unique_value_too_long", detail: "Badge", field: "badge" },
    );
    await expect(
      write({ holder: long(), badge: long() }),
    ).rejects.toMatchObject({
      code: "unique_value_too_long",
      detail: undefined,
      field: undefined,
    });
  });

  it("refuses a whole update when one of its rows is missing", async () => {
    const created = await call("POST", clientsId, {
      records: [
        { fields: { name: "Kept one" } },
        { fields: { name: "Kept two" } },
      ],
    });
    const [first, second] = created
      .json<{ records: Array<{ id: string }> }>()
      .records.map((record) => record.id);
    const refused = await call("PATCH", clientsId, {
      records: [
        { id: first, fields: { name: "Changed one" } },
        {
          id: "00000000-0000-4000-8000-00000000dead",
          fields: { name: "Nobody" },
        },
        { id: second, fields: { name: "Changed two" } },
      ],
    });
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    const names = async () => {
      const read = await Promise.all(
        [first, second].map((id) =>
          app.inject({
            method: "GET",
            url: `/api/v1/tables/${clientsId}/records/${id ?? ""}`,
            headers: { authorization: `Bearer ${token}` },
          }),
        ),
      );
      return read.map(
        (answer) => answer.json<{ fields: { name: unknown } }>().fields.name,
      );
    };
    expect(await names()).toEqual(["Kept one", "Kept two"]);
    // The same update without the missing row goes through, both rows.
    const accepted = await call("PATCH", clientsId, {
      records: [
        { id: second, fields: { name: "Changed two" } },
        { id: first, fields: { name: "Changed one" } },
      ],
    });
    expect(accepted.statusCode).toBe(200);
    expect(await names()).toEqual(["Changed one", "Changed two"]);
  });

  it("asks a required field for a value on every write", async () => {
    // A row written before the title was required keeps its empty title.
    const before = await call("POST", tasksId, {
      records: [{ fields: { due: "2026-11-20" } }],
    });
    expect(before.statusCode).toBe(200);
    const earlier = before.json<{ records: Array<{ id: string }> }>().records[0]
      ?.id;
    const table = await findLiveTable(database, tasksId);
    if (!table) throw new Error("no table");
    await updateColumn(database, ownerId, table, {
      name: "title",
      required: true,
    });

    const missing = await call("POST", tasksId, {
      records: [{ fields: { due: "2026-11-20" } }],
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json<{ code: string; detail: string }>()).toMatchObject({
      code: "value_required",
      detail: "Title",
    });
    const blank = await call("POST", tasksId, {
      records: [{ fields: { title: "  ", due: "2026-11-20" } }],
    });
    expect(blank.statusCode).toBe(400);
    const filled = await call("POST", tasksId, {
      records: [{ fields: { title: "Pay rent", due: "2026-11-20" } }],
    });
    expect(filled.statusCode).toBe(200);
    const id = filled.json<{ records: Array<{ id: string }> }>().records[0]?.id;

    // A change that leaves the title alone goes through, on the old row too.
    for (const row of [id, earlier]) {
      const noted = await call("PATCH", tasksId, {
        records: [{ id: row, fields: { notes: "Monthly" } }],
      });
      expect(noted.statusCode).toBe(200);
    }
    const emptied = await call("PATCH", tasksId, {
      records: [{ id, fields: { title: null } }],
    });
    expect(emptied.statusCode).toBe(400);

    // An import writes the lines that fill both, and names the others.
    const result = await importIntoTable(database, {
      userId: ownerId,
      table,
      source: rowsSource(
        ["Title", "Due"],
        [
          ["Call the bank", "2026-11-21"],
          ["", "2026-11-22"],
          ["File taxes", ""],
        ],
      ),
      mapping: [
        { source: 0, column: "title" },
        { source: 1, column: "due" },
      ],
      addOptions: false,
      canManage: true,
      eventKey: `import:required-${suffix}`,
    });
    expect(result).toMatchObject({ inserted: 1, failed: 2 });
    expect(result.errors).toEqual([
      {
        line: 3,
        column: "Title",
        value: "",
        message: "Refused",
        code: "value_required",
        detail: "Title",
      },
      {
        line: 4,
        column: "Due",
        value: "",
        message: "Refused",
        code: "value_required",
        detail: "Due",
      },
    ]);
  });

  it("asks a required person for one, and refuses taking the last away", async () => {
    const tasks = await findLiveTable(database, tasksId);
    if (!tasks) throw new Error("no table");
    const crewId = (
      await insertTable(database, ownerId, {
        baseId: tasks.baseId,
        name: "Crew",
        columns: [
          { name: "job", label: "Job", fieldType: "text" },
          { name: "lead", label: "Lead", fieldType: "user", required: true },
        ],
      })
    ).id;
    const editor = await database
      .selectFrom("users")
      .select("id")
      .where("email", "=", `editor-${suffix}@example.com`)
      .executeTakeFirstOrThrow();
    await withAudit(database, { userId: ownerId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: editor.id,
          role: "editor",
          scope: "table",
          scopeId: crewId,
        })
        .execute(),
    );

    for (const fields of [{ job: "Paint" }, { job: "Paint", lead: [] }]) {
      const missing = await call("POST", crewId, { records: [{ fields }] });
      expect(missing.statusCode).toBe(400);
      expect(missing.json<{ code: string; detail: string }>()).toMatchObject({
        code: "value_required",
        detail: "Lead",
      });
    }
    const led = await call("POST", crewId, {
      records: [{ fields: { job: "Paint", lead: [ownerId] } }],
    });
    expect(led.statusCode).toBe(200);
    const id = led.json<{ records: Array<{ id: string }> }>().records[0]?.id;

    const emptied = await call("PATCH", crewId, {
      records: [{ id, fields: { lead: [] } }],
    });
    expect(emptied.statusCode).toBe(400);
    expect(emptied.json<{ code: string }>().code).toBe("value_required");
    for (const fields of [{ lead: [editor.id] }, { job: "Sand" }]) {
      const changed = await call("PATCH", crewId, {
        records: [{ id, fields }],
      });
      expect(changed.statusCode).toBe(200);
    }
  });

  it("indexes a link's foreign key", async () => {
    const orders = await database
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", ordersId)
      .executeTakeFirstOrThrow();
    const name = indexName(orders.physicalName, "client", "ix");
    const found = async () =>
      (
        await sql<{ indexdef: string }>`
          select indexdef from pg_indexes
          where tablename = ${orders.physicalName} and indexname = ${name}
        `.execute(database)
      ).rows.map((row) => row.indexdef);
    expect(await found()).toEqual([
      expect.stringContaining("(client)") as string,
    ]);
    // The other side of the link stores nothing, and gets no index.
    const clients = await database
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", clientsId)
      .executeTakeFirstOrThrow();
    const others = await sql<{ indexname: string }>`
      select indexname from pg_indexes
      where tablename = ${clients.physicalName} and indexname like 'ix_%'
    `.execute(database);
    // Only the sequence's and the order's.
    expect(others.rows.map((row) => row.indexname).sort()).toEqual(
      [
        indexName(clients.physicalName, "tableurdb_seq", "ix"),
        indexName(clients.physicalName, "tableurdb_position", "ix"),
      ].sort(),
    );
  });
});
