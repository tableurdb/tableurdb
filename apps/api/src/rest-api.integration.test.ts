/**
 * What the REST API answers to a request its caller got wrong, against a
 * real database: a refusal of the caller's own, with a code that tells
 * which, and never a fault of the server.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { keyRing } from "./auth/key-ring.js";
import cookie from "@fastify/cookie";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiToken } from "./auth/tokens.js";
import { withAudit } from "./data/audit-context.js";
import { loadEngine } from "./data/engine.js";
import { addRelation } from "./data/relations.js";
import { readTransaction } from "./data/rows.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { registerRestApi } from "./rest-api.js";
import { createTestDatabase } from "./test-database.js";

const suffix = randomBytes(6).toString("hex");

describe("a request its caller got wrong", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let token = "";
  let baseId = "";
  let tableId = "";
  /** A table with two links to the first, and labels that hold signs. */
  let salesId = "";

  const call = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    more: { body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    app.inject({
      method,
      url: `/api/v1${path}`,
      headers: {
        authorization: `Bearer ${token}`,
        ...(more.body === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...more.headers,
      },
      ...(more.body === undefined
        ? {}
        : { payload: JSON.stringify(more.body) }),
    });

  /** The status and the code of an answer, as a caller reads them. */
  const refusal = async (answer: ReturnType<typeof call>) => {
    const got = await answer;
    return [got.statusCode, got.json<{ code?: string }>().code];
  };

  const create = async (name: string, headers?: Record<string, string>) => {
    const made = await call("POST", `/tables/${tableId}/records`, {
      body: { records: [{ fields: { name } }] },
      headers: headers ?? { "x-reason": "made" },
    });
    expect(made.statusCode, made.body).toBe(200);
    return made.json<{ records: Array<{ id: string }> }>().records[0]?.id ?? "";
  };

  beforeAll(async () => {
    const created = await createTestDatabase("rest-refusals");
    db = created.db;
    close = created.close;
    const owner = await db
      .insertInto("users")
      .values({ email: `owner-${suffix}@example.org`, displayName: "Owner" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const base = await insertBase(db, owner.id, { name: "Refusals" });
    baseId = base.id;
    tableId = (
      await insertTable(db, owner.id, {
        baseId: base.id,
        name: "Things",
        // A write to it gives its reason, which the trail keeps.
        columns: [
          {
            name: "name",
            label: "Name",
            fieldType: "text",
            requireReason: true,
          },
          { name: "code", label: "Code", fieldType: "text", unique: true },
        ],
      })
    ).id;
    salesId = (
      await insertTable(db, owner.id, {
        baseId: base.id,
        name: "Sales",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "net", label: "Amount, net", fieldType: "number" },
          { name: "floor", label: "-5 floor", fieldType: "number" },
        ],
      })
    ).id;
    for (const name of ["seller", "buyer"]) {
      await addRelation(db, owner.id, {
        tableId: salesId,
        name,
        label: name,
        kind: "one_to_many",
        targetTableId: tableId,
      });
    }
    // The first account is an administrator, and a token needs its second
    // factor: the API is called by an editor of the base.
    const editor = await db
      .insertInto("users")
      .values({ email: `editor-${suffix}@example.org`, displayName: "Editor" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await withAudit(db, { userId: owner.id, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: editor.id,
          role: "editor",
          scope: "base",
          scopeId: base.id,
        })
        .execute(),
    );
    token = (await createApiToken(db, editor.id, "refusals")).token;
    // A path takes an id as long as the server's own does.
    app = Fastify({ routerOptions: { maxParamLength: 6_000 } });
    await app.register(cookie);
    registerRestApi(app, {
      db,
      bus: recordingBus().bus,
      publicUrl: "http://localhost",
      keys: keyRing(randomBytes(32)),
      notify: () => Promise.resolve(),
    });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  it("refuses a table, a base, or a record its path cannot name", async () => {
    expect(await refusal(call("GET", "/tables/not-a-uuid/records"))).toEqual([
      400,
      "invalid_input",
    ]);
    expect(await refusal(call("GET", "/bases/not-a-uuid/tables"))).toEqual([
      400,
      "invalid_input",
    ]);
    expect(
      await refusal(call("GET", "/bases/not-a-uuid/openapi.json")),
    ).toEqual([400, "invalid_input"]);
    expect(
      await refusal(call("DELETE", "/tables/not-a-uuid/records?records=x")),
    ).toEqual([400, "invalid_input"]);
    expect(
      await refusal(call("POST", "/tables/not-a-uuid/records", { body: {} })),
    ).toEqual([400, "invalid_input"]);
    expect(
      await refusal(call("PATCH", "/tables/not-a-uuid/records", { body: {} })),
    ).toEqual([400, "invalid_input"]);
    // The character no key's text has, and more than an id holds.
    expect(
      await refusal(call("GET", `/tables/${tableId}/records/a%00b`)),
    ).toEqual([400, "invalid_record_id"]);
    expect(
      await refusal(
        call("GET", `/tables/${tableId}/records/${"a".repeat(2000)}`),
      ),
    ).toEqual([400, "invalid_record_id"]);
  });

  it("refuses a query it cannot read, a parameter given twice among them", async () => {
    const id = await create("queried");
    const record = `/tables/${tableId}/records/${id}`;
    expect(await refusal(call("GET", `${record}?fieldKey=bogus`))).toEqual([
      400,
      "invalid_query",
    ]);
    expect(await refusal(call("GET", `${record}?fieldKey=`))).toEqual([
      400,
      "invalid_query",
    ]);
    expect(
      await refusal(call("GET", `${record}?fieldKey=name&fieldKey=label`)),
    ).toEqual([400, "invalid_query"]);
    expect(
      await refusal(
        call("DELETE", `/tables/${tableId}/records?records=${id}&records=x`),
      ),
    ).toEqual([400, "invalid_record_id"]);
    // A whole number is written in digits: `Number` read these three.
    for (const limit of ["0x10", "1e3", "%201"]) {
      expect(
        await refusal(call("GET", `/tables/${tableId}/records?limit=${limit}`)),
      ).toEqual([400, "invalid_query"]);
    }
    expect(
      await refusal(call("GET", `/tables/${tableId}/records?sort=`)),
    ).toEqual([400, "invalid_query"]);
    expect(
      (await call("GET", `/tables/${tableId}/records?limit=10&offset=0`))
        .statusCode,
    ).toBe(200);
    // A parameter it does not take: left aside, a filter misspelt would
    // answer every record, and a delete would go on without a word.
    for (const url of [
      `/tables/${tableId}/records?filters=%7B%7D`,
      `/tables/${tableId}/records?limit=5&Limit=1`,
      `${record}?fields=name`,
    ]) {
      const refused = await call("GET", url);
      expect(await refusal(Promise.resolve(refused))).toEqual([
        400,
        "invalid_query",
      ]);
      const { detail } = refused.json<{ detail: string }>();
      expect(detail).toMatch(/^the parameters are .*fieldKey/);
      expect(detail).not.toContain("filters");
    }
    expect(
      await refusal(
        call("DELETE", `/tables/${tableId}/records?records=${id}&dryRun=true`),
      ),
    ).toEqual([400, "invalid_query"]);
    expect((await call("GET", record)).statusCode).toBe(200);
    // Those that take none say so, and a write that is refused wrote nothing.
    const rows = async () =>
      (await call("GET", `/tables/${tableId}/records`)).json<{
        total: number;
      }>().total;
    const before = await rows();
    const written = { records: [{ id, fields: {} }] };
    for (const [method, url, body] of [
      ["GET", "/bases"],
      ["GET", `/bases/${baseId}/tables`],
      ["GET", `/bases/${baseId}/openapi.json`],
      ["POST", `/tables/${tableId}/records`, { records: [{ fields: {} }] }],
      ["PATCH", `/tables/${tableId}/records`, written],
      ["POST", `/tables/${tableId}/records/by-key`, { key: "x", ...written }],
      ["POST", `${record}/transition`, {}],
    ] as const) {
      const refused = await call(method, `${url}?dryRun=true`, { body });
      expect(refused.statusCode, url).toBe(400);
      expect(refused.json()).toMatchObject({
        code: "invalid_query",
        detail: "it takes no parameter",
      });
    }
    expect(await rows()).toBe(before);
    // What it can read, it answers.
    const read = await call("GET", `${record}?fieldKey=label`);
    expect(read.statusCode, read.body).toBe(200);
    expect((await call("GET", `/tables/${tableId}/records`)).statusCode).toBe(
      200,
    );
  });

  it("answers a read asked in a body as the same one in a query", async () => {
    await create("asked for");
    const filter = {
      conjunction: "and",
      conditions: [{ column: "name", op: "is", value: "asked for" }],
    };
    const text = JSON.stringify(filter);
    const list = `/tables/${tableId}/records`;
    const listed = await call(
      "GET",
      `${list}?limit=5&sort=-name&filter=${encodeURIComponent(text)}`,
    );
    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json<{ total: number }>().total).toBe(1);
    // The group itself, or the text a query carries.
    for (const asked of [filter, text]) {
      const answer = await call("POST", `${list}/query`, {
        body: { limit: 5, sort: "-name", filter: asked },
      });
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.json()).toEqual(listed.json());
    }
    const summed = await call("POST", `/tables/${tableId}/summary/query`, {
      body: { groupBy: "name", filter },
    });
    expect(summed.json()).toMatchObject({
      groups: [{ by: { name: "asked for" }, measures: { count_all: 1 } }],
      total: 1,
    });
    // Longer than an address may be, and still within what a filter holds.
    const long = {
      ...filter,
      conditions: Array.from({ length: 20 }, (_, index) => ({
        column: "name",
        op: "is_not",
        value: `${String(index)} ${"é".repeat(800)}`,
      })),
    };
    const kept = await call("POST", `${list}/query`, {
      body: { filter: long },
    });
    expect(kept.statusCode, kept.body).toBe(200);
  });

  it("refuses in a body what it refuses in a query, and a body that asks nothing", async () => {
    const list = `/tables/${tableId}/records/query`;
    const summary = `/tables/${tableId}/summary/query`;
    const wrong: Array<[string, unknown, string]> = [
      [list, { filters: {} }, "invalid_query"],
      [list, { limit: 0 }, "invalid_query"],
      [list, { limit: "1e3" }, "invalid_query"],
      [list, { filter: 3 }, "invalid_query"],
      [list, { filter: "not a filter" }, "invalid_filter"],
      [list, { filter: { conjunction: "and" } }, "invalid_filter"],
      [list, { filter: "x".repeat(20_001) }, "invalid_query"],
      [list, [], "invalid_body"],
      [list, null, "invalid_body"],
      [summary, { measure: "count_all" }, "invalid_query"],
    ];
    for (const [url, body, code] of wrong) {
      expect(
        await refusal(call("POST", url, { body })),
        JSON.stringify(body).slice(0, 60),
      ).toEqual([400, code]);
    }
    expect(
      await refusal(call("POST", `${list}?limit=5`, { body: {} })),
    ).toEqual([400, "invalid_query"]);
    expect((await call("POST", list, { body: {} })).statusCode).toBe(200);
  });

  it("names the part of a body that is at fault, and a key as it was sent", async () => {
    const list = `/tables/${tableId}/records`;
    const named = async (path: string, body: unknown) => {
      const got = await call("POST", path, { body });
      return [
        got.statusCode,
        ...Object.values(got.json<Record<string, string>>()).slice(1),
      ];
    };
    expect(await named(`${list}/query`, { filter: 3 })).toEqual([
      400,
      "invalid_query",
      "filter",
    ]);
    expect(
      await named(`/tables/${tableId}/summary/query`, { filter: 3 }),
    ).toEqual([400, "invalid_query", "filter"]);
    expect(
      await named(`${list}/matching/delete`, { filter: 3, expected: 0 }),
    ).toEqual([400, "invalid_body", "filter"]);
    expect(await named(list, { Records: [] })).toEqual([
      400,
      "invalid_body",
      "Records",
    ]);
  });

  it("names the link it refuses, as any other value", async () => {
    const [one, two] = [await create("one"), await create("two")];
    const refused = async (fields: Record<string, unknown>, id?: string) => {
      const answer = await call(
        id ? "PATCH" : "POST",
        `/tables/${salesId}/records`,
        {
          body: {
            records: [
              { ...(id ? { id } : {}), fields: { title: "fine" } },
              { ...(id ? { id } : {}), fields },
            ],
          },
        },
      );
      const { code, field, record } = answer.json<{
        code?: string;
        field?: string;
        record?: number;
      }>();
      return [answer.statusCode, code, record, field];
    };
    const gone = randomUUID();
    const sale = (
      await call("POST", `/tables/${salesId}/records`, {
        body: { records: [{ fields: { title: "sale", seller: [one] } }] },
      })
    ).json<{ records: Array<{ id: string }> }>().records[0]?.id;
    for (const id of [undefined, sale]) {
      expect(await refused({ seller: [one], buyer: [gone] }, id)).toEqual([
        400,
        "unknown_row",
        1,
        "buyer",
      ]);
      expect(await refused({ seller: ["Ada"], buyer: [one] }, id)).toEqual([
        400,
        "invalid_row_id",
        1,
        "seller",
      ]);
      expect(await refused({ seller: [one], buyer: [one, two] }, id)).toEqual([
        400,
        "invalid_link_count",
        1,
        "buyer",
      ]);
    }
  });

  it("takes a label back as it gave it, a comma or a sign in it included", async () => {
    const made = await call("POST", `/tables/${salesId}/records`, {
      body: {
        fieldKey: "label",
        records: [
          { fields: { Title: "low", "Amount, net": 1, "-5 floor": 9 } },
          { fields: { Title: "high", "Amount, net": 2, "-5 floor": 3 } },
        ],
      },
    });
    expect(made.statusCode, made.body).toBe(200);
    const ordered = async (sort: string) => {
      const filter = JSON.stringify({
        conjunction: "and",
        conditions: [{ column: "net", op: "gt", value: 0 }],
      });
      const answer = await call(
        "GET",
        `/tables/${salesId}/records?${new URLSearchParams({
          fieldKey: "label",
          fields: 'Title,"Amount, net"',
          sort,
          filter,
        }).toString()}`,
      );
      expect(answer.statusCode, answer.body).toBe(200);
      return answer
        .json<{ records: Array<{ fields: object }> }>()
        .records.map(({ fields }) => fields);
    };
    const [low, high] = [
      { Title: "low", "Amount, net": "1" },
      { Title: "high", "Amount, net": "2" },
    ];
    expect(await ordered('"Amount, net"')).toEqual([low, high]);
    expect(await ordered('"-Amount, net:empty_first",Title')).toEqual([
      high,
      low,
    ]);
    expect(await ordered("-5 floor")).toEqual([high, low]);
    expect(await ordered("--5 floor")).toEqual([low, high]);
    const summary = (query: Record<string, string>) =>
      call(
        "GET",
        `/tables/${salesId}/summary?${new URLSearchParams({ fieldKey: "label", ...query }).toString()}`,
      );
    const told = await summary({
      groupBy: '"Amount, net"',
      measures: '"max:Amount, net"',
      sort: '"-max:Amount, net"',
      limit: "1",
    });
    expect(told.statusCode, told.body).toBe(200);
    expect(told.json<{ groups: unknown[] }>().groups).toEqual([
      { by: { "Amount, net": "2" }, measures: { "max:Amount, net": "2" } },
    ]);
    const wrong = await summary({ measures: '"sum:Amount, net"', sort: "x" });
    expect(wrong.json<{ detail: string }>().detail).toContain(
      'one of "sum:Amount, net"',
    );
  });

  it("keeps a reason as it was sent when it does not decode", async () => {
    const reasonOf = async (id: string) =>
      (
        await db
          .selectFrom("auditEvents")
          .select("reason")
          .where("recordId", "=", id)
          .where("action", "=", "insert")
          .executeTakeFirst()
      )?.reason;
    // A percent sign alone is no encoding: it was a fault of the server.
    for (const reason of ["remise de 100%", "%zz", "%E0%A4%A"]) {
      const id = await create("reasoned", { "x-reason": reason });
      expect(await reasonOf(id)).toBe(reason);
    }
    // Encoded, it is read: a header carries any letter that way.
    const encoded = await create("encoded", {
      "x-reason": "remise%20de%20100%25%20%C3%A9t%C3%A9",
    });
    expect(await reasonOf(encoded)).toBe("remise de 100% été");
  });

  it("keeps a reason where the field changed asks for none", async () => {
    const id = await create("explained");
    const patched = await call("PATCH", `/tables/${tableId}/records`, {
      body: { records: [{ id, fields: { code: "E-1" } }] },
      headers: { "x-reason": "read%20again" },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(
      await db
        .selectFrom("auditEvents")
        .select("reason")
        .where("recordId", "=", id)
        .where("action", "=", "update")
        .execute(),
    ).toEqual([{ reason: "read again" }]);
  });

  it("refuses to say updated a row that is not there, with no field to write", async () => {
    const REASON = { "x-reason": "corrected" };
    const patch = (
      id: string,
      fields: Record<string, unknown>,
      headers?: Record<string, string>,
    ) =>
      call("PATCH", `/tables/${tableId}/records`, {
        body: { records: [{ id, fields }] },
        ...(headers ? { headers } : {}),
      });
    // As with a field to write: the same two refusals.
    expect(await refusal(patch(randomUUID(), {}))).toEqual([400, "no_row"]);
    expect(await refusal(patch(randomUUID(), { name: "x" }, REASON))).toEqual([
      400,
      "no_row",
    ]);
    expect(await refusal(patch("zzz", {}))).toEqual([400, "invalid_row_id"]);
    expect(await refusal(patch("zzz", { name: "x" }, REASON))).toEqual([
      400,
      "invalid_row_id",
    ]);
    // One of them missing refuses them all.
    const id = await create("kept");
    const mixed = await call("PATCH", `/tables/${tableId}/records`, {
      body: {
        records: [
          { id, fields: {} },
          { id: randomUUID(), fields: {} },
        ],
      },
    });
    expect(mixed.statusCode, mixed.body).toBe(400);
    // A row that is there, and nothing to write: answered, and unchanged.
    const unchanged = await patch(id, {});
    expect(unchanged.statusCode, unchanged.body).toBe(200);
    expect(unchanged.json()).toMatchObject({ records: [{ id }] });
    const read = await call("GET", `/tables/${tableId}/records/${id}`);
    expect(read.json<{ fields: { name: string } }>().fields.name).toBe("kept");
  });

  it("says which record of a batch it refuses", async () => {
    const kept = await create("batch");
    const about = async (
      method: "POST" | "PATCH",
      records: ReadonlyArray<Record<string, unknown>>,
      rest: Record<string, unknown> = {},
    ) => {
      const answer = await call(method, `/tables/${tableId}/records`, {
        body: { records, ...rest },
      });
      const { code, detail, record } = answer.json<{
        code?: string;
        detail?: string;
        record?: number;
      }>();
      return [answer.statusCode, code, detail, record];
    };
    const good = { fields: { name: "good" } };
    // A value its field does not take, an unknown field, a list for a text.
    expect(await about("POST", [good, good, { fields: { name: 12 } }])).toEqual(
      [400, "invalid_cell", "name", 2],
    );
    expect(await about("POST", [good, { fields: { nope: "x" } }])).toEqual([
      400,
      "unknown_column",
      "nope",
      1,
    ]);
    expect(
      await about("PATCH", [
        { id: kept, fields: { name: "fine" } },
        { id: kept, fields: { name: ["a"] } },
      ]),
    ).toEqual([400, "invalid_cell", "name", 1]);
    // What is about no record in particular names none.
    expect(await about("POST", [])).toEqual([
      400,
      "invalid_body",
      "records",
      undefined,
    ]);
    // Refused whole: the good ones were not written, nor the first change.
    const read = await call("GET", `/tables/${tableId}/records/${kept}`);
    expect(read.json<{ fields: { name: string } }>().fields.name).toBe("batch");
  });

  it("refuses a deletion sent again, which leaves nothing to delete", async () => {
    const id = await create("deleted once");
    const remove = () =>
      call("DELETE", `/tables/${tableId}/records?records=${id}`, {
        headers: { "x-reason": "gone" },
      });
    expect((await remove()).statusCode).toBe(200);
    expect((await remove()).statusCode).toBeGreaterThanOrEqual(400);
  });

  it("answers a creation sent again under its key, and says so", async () => {
    const send = (name: string, key: string) =>
      call("POST", `/tables/${tableId}/records`, {
        body: { records: [{ fields: { name } }] },
        headers: { "x-reason": "sent", "idempotency-key": key },
      });
    const first = await send("once", "9f1c");
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers["idempotency-replayed"]).toBeUndefined();
    expect(first.json()).toMatchObject({ change: expect.any(String) });
    const again = await send("once", "9f1c");
    expect(again.statusCode).toBe(200);
    expect(again.headers["idempotency-replayed"]).toBe("true");
    expect(again.json()).toEqual(first.json());
    expect(await refusal(send("twice", "9f1c"))).toEqual([
      422,
      "idempotency_key_reused",
    ]);
    expect(await refusal(send("once", "k".repeat(256)))).toEqual([
      400,
      "invalid_idempotency_key",
    ]);
  });

  it("creates or updates by a key field, and says which record it refuses", async () => {
    const byKey = async (
      records: ReadonlyArray<Record<string, unknown>>,
      headers: Record<string, string> = { "x-reason": "synced" },
      key = "code",
    ) => {
      const answer = await call("POST", `/tables/${tableId}/records/by-key`, {
        body: { key, records: records.map((fields) => ({ fields })) },
        headers,
      });
      return { status: answer.statusCode, ...answer.json<object>() };
    };
    const made = await byKey([{ code: "k-1", name: "first" }, { code: "k-2" }]);
    expect(made).toEqual({
      status: 200,
      change: expect.stringMatching(/^\d+$/) as string,
      records: [
        { id: expect.any(String) as string, created: true },
        { id: expect.any(String) as string, created: true },
      ],
    });
    const again = await byKey([{ code: "k-3" }, { code: "k-1", name: "new" }]);
    expect(again).toMatchObject({
      status: 200,
      records: [{ created: true }, { created: false }],
    });
    // A field that asks for a reason asks it of this write as of any other.
    expect(await byKey([{ code: "k-1", name: "bare" }], {})).toMatchObject({
      status: 400,
      code: "reason_required",
    });
    expect(await byKey([{ code: "k-1" }, { name: "x" }])).toMatchObject({
      status: 400,
      code: "value_required",
      detail: "Code",
      record: 1,
    });
    expect(await byKey([{ name: "x" }], {}, "name")).toMatchObject({
      status: 400,
      code: "key_not_unique",
      detail: "Name",
    });
    const bare = await call("POST", `/tables/${tableId}/records/by-key`, {
      body: { records: [{ fields: { code: "k-1" } }] },
    });
    expect(bare.json()).toMatchObject({ code: "invalid_body", detail: "key" });
  });

  it("says that a read ran past its time, and not that the server failed", async () => {
    const { engine } = await loadEngine(db, tableId, () => true);
    const stopped = readTransaction(db, engine, async (run) => {
      // The read's own limit is fifteen seconds: brought down for the test.
      await run({ text: "set local statement_timeout = '20ms'", values: [] });
      return run({ text: "select pg_sleep(2)", values: [] });
    });
    await expect(stopped).rejects.toMatchObject({
      code: "read_timeout",
      status: 503,
    });
    // Any other failure stays what it was.
    await expect(
      readTransaction(db, engine, (run) =>
        run({ text: "select 1 / 0", values: [] }),
      ),
    ).rejects.not.toMatchObject({ code: "read_timeout" });
  });
});
