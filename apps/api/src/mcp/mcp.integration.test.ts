import { randomBytes } from "node:crypto";
import { keyRing } from "../auth/key-ring.js";
import cookie from "@fastify/cookie";
import { filterNote, MCP_TOOLS } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiToken } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { addRelation } from "../data/relations.js";
import { setRowStatus, signRow } from "../data/rows.js";
import { insertBase, insertTable } from "../data/schema-ops.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "../test-database.js";
import { registerMcp } from "./http.js";

const suffix = randomBytes(6).toString("hex");
const PUBLIC_URL = "https://grid.example.org";

type RpcReply = {
  status: number;
  headers: Headers;
  body: {
    result?: {
      tools?: Array<{ name: string; annotations?: Record<string, unknown> }>;
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
      content?: Array<{ text: string }>;
    };
    error?: unknown;
    code?: string;
  };
};

describe("the MCP server", () => {
  let database: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let url = "";
  let writer = "";
  let reader = "";
  let noDelete = "";
  let baseId = "";
  let tableId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("mcp");
    database = created.db;
    close = created.close;
    const owner = (
      await database
        .insertInto("users")
        .values({ email: `mcp-${suffix}@example.com`, displayName: "Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(database, owner, { name: "Ventes" })).id;
    tableId = (
      await insertTable(database, owner, {
        baseId,
        name: "Clients",
        columns: [{ name: "name", label: "Nom", fieldType: "text" }],
      })
    ).id;
    // An editor's tokens: an owner would need a second factor first.
    const editor = (
      await database
        .insertInto("users")
        .values({ email: `mcp-ed-${suffix}@example.com`, displayName: "Ed" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await withAudit(database, { userId: owner, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: editor,
          role: "editor",
          scope: "base",
          scopeId: baseId,
        })
        .execute(),
    );
    writer = (await createApiToken(database, editor, "agent")).token;
    reader = (
      await createApiToken(database, editor, "lecture", { readOnly: true })
    ).token;
    noDelete = (
      await createApiToken(database, editor, "agent-safe", {
        allowDelete: false,
      })
    ).token;
    app = Fastify();
    await app.register(cookie);
    // What the rate limit leaves on a reply before the route runs.
    app.addHook("onRequest", async (_request, reply) => {
      reply.header("x-ratelimit-remaining", "41");
    });
    registerMcp(app, {
      db: database,
      bus: recordingBus().bus,
      publicUrl: PUBLIC_URL,
      keys: keyRing(randomBytes(32)),
      notify: () => Promise.resolve(),
    });
    url = `${await app.listen({ host: "127.0.0.1", port: 0 })}/mcp`;
  });

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  async function rpc(
    token: string | null,
    method: string,
    params: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ): Promise<RpcReply> {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return {
      status: response.status,
      headers: response.headers,
      body: (await response.json()) as RpcReply["body"],
    };
  }

  it("starts a session and lists the record tools, reads marked as reads", async () => {
    const init = await rpc(writer, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.status).toBe(200);
    expect(init.body.result).toMatchObject({
      serverInfo: { name: "tableurdb" },
    });
    const listed = await rpc(writer, "tools/list");
    const tools = listed.body.result?.tools ?? [];
    // The application's page about MCP tells these, and no other.
    expect(tools.map((tool) => tool.name)).toEqual([...MCP_TOOLS]);
    // What a client goes by to ask its person first: a write that
    // replaces or removes says so, and none reaches past the instance.
    const reads = { readOnlyHint: true, openWorldHint: false };
    expect(
      Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations])),
    ).toEqual({
      list_bases: reads,
      list_tables: reads,
      get_openapi: reads,
      list_records: reads,
      get_record: reads,
      summarize_records: reads,
      list_changes: reads,
      list_comments: reads,
      create_records: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      update_records: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      update_matching_records: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      save_records: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      transition_record: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      undo_change: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      add_comment: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      resolve_comment: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      delete_records: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      delete_matching_records: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    });
  });

  it("gives a base's OpenAPI document, its tables' paths in it", async () => {
    const answer = await rpc(reader, "tools/call", {
      name: "get_openapi",
      arguments: { baseId },
    });
    expect(answer.body.result?.isError).toBeFalsy();
    const document = answer.body.result?.structuredContent as {
      openapi?: string;
      paths?: Record<string, unknown>;
    };
    expect(document.openapi).toMatch(/^3\.1\./);
    expect(Object.keys(document.paths ?? {})).toContain(
      `/tables/${tableId}/records`,
    );
  });

  it("deletes several records at once, and no more than a hundred", async () => {
    const made = await rpc(writer, "tools/call", {
      name: "create_records",
      arguments: {
        tableId,
        records: [
          { fields: { name: "Gone 1" } },
          { fields: { name: "Gone 2" } },
        ],
      },
    });
    const ids = (
      made.body.result?.structuredContent?.records as Array<{ id: string }>
    ).map((record) => record.id);
    const code = (reply: RpcReply) =>
      (
        JSON.parse(reply.body.result?.content?.[0]?.text ?? "{}") as {
          code?: string;
        }
      ).code;
    const many = await rpc(writer, "tools/call", {
      name: "delete_records",
      arguments: {
        tableId,
        recordIds: Array.from({ length: 101 }, (_, i) => String(900_001 + i)),
      },
    });
    const none = await rpc(writer, "tools/call", {
      name: "delete_records",
      arguments: { tableId, recordIds: [] },
    });
    // A reason longer than any field's trail would keep is refused.
    const long = await rpc(writer, "tools/call", {
      name: "delete_records",
      arguments: { tableId, recordIds: ids, reason: "x".repeat(501) },
    });
    expect([code(many), code(none), code(long)]).toEqual([
      "invalid_input",
      "invalid_input",
      "invalid_input",
    ]);
    const deleted = await rpc(writer, "tools/call", {
      name: "delete_records",
      arguments: { tableId, recordIds: ids, reason: "x".repeat(500) },
    });
    expect(deleted.body.result?.structuredContent).toEqual({
      records: ids.map((id) => ({ id, deleted: true })),
      change: expect.stringMatching(/^\d+$/) as string,
    });
  });

  it("writes and reads rows under the token's rights", async () => {
    const created = await rpc(writer, "tools/call", {
      name: "create_records",
      arguments: { tableId, records: [{ fields: { name: "Acme" } }] },
    });
    expect(created.body.result?.isError).toBeFalsy();
    const listed = await rpc(writer, "tools/call", {
      name: "list_records",
      arguments: { tableId },
    });
    const records = listed.body.result?.structuredContent?.records as Array<{
      fields: Record<string, unknown>;
    }>;
    expect(records.map((record) => record.fields.name)).toEqual(["Acme"]);
    const bases = await rpc(writer, "tools/call", {
      name: "list_bases",
      arguments: {},
    });
    expect(JSON.stringify(bases.body.result?.structuredContent)).toContain(
      baseId,
    );
  });

  it("refuses arguments a tool does not take in the shape of its other refusals", async () => {
    const body = (reply: RpcReply) =>
      JSON.parse(reply.body.result?.content?.[0]?.text ?? "{}") as {
        code?: string;
        detail?: string;
        error?: string;
      };
    // Refused by the tool's schema, before the tool runs.
    const ill = await rpc(reader, "tools/call", {
      name: "list_tables",
      arguments: { baseId: "not-a-uuid" },
    });
    expect(ill.body.result?.isError).toBe(true);
    expect(body(ill)).toMatchObject({
      code: "invalid_input",
      error: expect.stringContaining("Invalid input") as string,
    });
    expect(body(ill).detail).toContain("baseId");
    // Refused by the tool itself: the same shape, another code.
    const unknown = await rpc(reader, "tools/call", {
      name: "list_tables",
      arguments: { baseId: "00000000-0000-4000-8000-00000000dead" },
    });
    expect(unknown.body.result?.isError).toBe(true);
    expect(body(unknown).code).toBe("not_found");
    expect(Object.keys(body(ill)).sort()).toEqual(
      [...Object.keys(body(unknown)), "detail"].sort(),
    );
  });

  it("says in a refusal what goes in its place", async () => {
    const refused = async (name: string, args: Record<string, unknown>) => {
      const reply = await rpc(writer, "tools/call", {
        name,
        arguments: { tableId, ...args },
      });
      const said = JSON.parse(
        reply.body.result?.content?.[0]?.text ?? "{}",
      ) as {
        code?: string;
        detail?: string;
      };
      return `${String(said.code)} ${String(said.detail)}`;
    };
    const filtered = (filter: unknown) =>
      refused("list_records", {
        filter: typeof filter === "string" ? filter : JSON.stringify(filter),
      });
    const where = (column: string, op: string, value?: unknown) =>
      filtered({ conjunction: "and", conditions: [{ column, op, value }] });

    expect(await filtered("name is Acme")).toBe("invalid_filter not JSON");
    expect(await filtered({ name: "Acme" })).toContain(
      'a group is {"conjunction"',
    );
    expect(await where("name", "equals", "Acme")).toContain(
      "invalid_filter conditions.0.op: one of is, is_not",
    );
    // A label, where the field's name goes.
    expect(await where("Le nom", "is", "Acme")).toContain("never its label");
    expect(await where("name", "gt", "A")).toContain(
      "invalid_filter name: a field of kind text takes is, is_not, contains",
    );
    expect(await where("name", "is", true)).toContain("with a text");
    expect(await where("price", "is", "1")).toBe("unknown_column price");
    // An argument no tool takes is told, not passed over: a filter under
    // another name would have answered every record.
    expect(await refused("list_records", { where: "name = 'Acme'" })).toContain(
      "invalid_input",
    );
    expect(
      await refused("create_records", { records: [{ fields: { name: 12 } }] }),
    ).toBe("invalid_cell name");
    const made = await rpc(writer, "tools/call", {
      name: "create_records",
      arguments: { tableId, records: [{ fields: { name: "Step" } }] },
    });
    const [record] = made.body.result?.structuredContent?.records as Array<{
      id: string;
    }>;
    expect(
      await refused("transition_record", {
        recordId: record?.id,
        transition: "approve",
      }),
    ).toBe("invalid_status from draft, the steps open to you are submit");
    await rpc(writer, "tools/call", {
      name: "delete_records",
      arguments: { tableId, recordIds: [record?.id] },
    });
  });

  it("writes what a filter matches once its number is right, and answers how many", async () => {
    const call = async (name: string, args: Record<string, unknown>) =>
      (
        await rpc(writer, "tools/call", {
          name,
          arguments: { tableId, ...args },
        })
      ).body.result;
    await call("create_records", {
      records: ["Mo", "Mo", "Ma"].map((name) => ({ fields: { name } })),
    });
    const named = (name: string) => ({
      filter: {
        conjunction: "and",
        conditions: [{ column: "name", op: "is", value: name }],
      },
    });
    const change = expect.stringMatching(/^\d+$/) as string;
    const refused = await call("delete_matching_records", {
      ...named("Mo"),
      expected: 3,
    });
    expect(refused?.isError).toBe(true);
    expect(JSON.parse(refused?.content?.[0]?.text ?? "")).toMatchObject({
      code: "matches_differ",
      detail: "2",
    });
    const written = await call("update_matching_records", {
      ...named("Mo"),
      expected: 2,
      fields: { name: "Ma" },
    });
    expect(written?.structuredContent).toEqual({ count: 2, change });
    const deleted = await call("delete_matching_records", {
      ...named("Ma"),
      expected: 3,
    });
    expect(deleted?.structuredContent).toEqual({ count: 3, change });
  });

  it("takes a filter as a text or as it is, for a list and for figures", async () => {
    const call = (name: string, args: Record<string, unknown>) =>
      rpc(writer, "tools/call", { name, arguments: { tableId, ...args } });
    const made = await call("create_records", {
      records: ["Ada", "Ada", "Bob"].map((name) => ({ fields: { name } })),
    });
    const ids = (
      made.body.result?.structuredContent?.records as Array<{ id: string }>
    ).map(({ id }) => id);
    const filter = {
      conjunction: "and",
      conditions: [{ column: "name", op: "is_any_of", value: ["Ada", "Bob"] }],
    };
    for (const written of [filter, JSON.stringify(filter)]) {
      const listed = await call("list_records", { filter: written });
      expect(listed.body.result?.structuredContent).toMatchObject({ total: 3 });
      const told = await call("summarize_records", {
        groupBy: "name",
        sort: "-count_all",
        filter: written,
      });
      expect(told.body.result?.structuredContent).toEqual({
        groups: [
          { by: { name: "Ada" }, measures: { count_all: 2 } },
          { by: { name: "Bob" }, measures: { count_all: 1 } },
        ],
        total: 2,
      });
    }
    const said = (reply: RpcReply) =>
      reply.body.result?.content?.[0]?.text ?? "";
    expect(
      said(await call("list_records", { filter: { conditions: [] } })),
    ).toContain("invalid_filter");
    // Held to the length of a text, however deep it goes.
    const nested = `${"[".repeat(20_000)}${"]".repeat(20_000)}`;
    const answer = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        authorization: `Bearer ${writer}`,
      },
      body: `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_records","arguments":{"tableId":"${tableId}","filter":{"conditions":${nested}}}}}`,
    });
    expect(await answer.text()).toContain("Invalid query: filter");
    await call("delete_records", { recordIds: ids });
  });

  it("tells a client where to begin, and how a filter is written", async () => {
    const hello = await rpc(reader, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(
      (hello.body.result as { instructions?: string }).instructions,
    ).toContain("list_bases");
    const listed = await rpc(reader, "tools/list");
    const schema = (
      listed.body.result?.tools as Array<{
        name: string;
        inputSchema?: {
          properties?: Record<string, { description?: string; type?: string }>;
        };
      }>
    ).find((tool) => tool.name === "list_records")?.inputSchema?.properties;
    expect(schema?.filter?.description).toContain(filterNote());
    expect(schema?.limit).toMatchObject({ type: "integer", maximum: 1000 });
    expect(schema?.sort?.description).toContain("descending");
  });

  it("offers a read-only token no tool that writes, and refuses its writes", async () => {
    const listed = await rpc(reader, "tools/list");
    const names = (listed.body.result?.tools ?? []).map((tool) => tool.name);
    expect(names).toContain("list_records");
    expect(names).not.toContain("create_records");
    const refused = await rpc(reader, "tools/call", {
      name: "create_records",
      arguments: { tableId, records: [{ fields: { name: "Globex" } }] },
    });
    expect(refused.body.result?.isError ?? refused.body.error).toBeTruthy();
  });

  it("offers a no-delete write token create and update, not delete", async () => {
    const listed = await rpc(noDelete, "tools/list");
    const names = (listed.body.result?.tools ?? []).map((tool) => tool.name);
    expect(names).toContain("create_records");
    expect(names).toContain("update_records");
    expect(names).toContain("update_matching_records");
    expect(names).not.toContain("delete_records");
    expect(names).not.toContain("delete_matching_records");
    const created = await rpc(noDelete, "tools/call", {
      name: "create_records",
      arguments: { tableId, records: [{ fields: { name: "Keep" } }] },
    });
    expect(created.body.result?.isError).toBeFalsy();
    const refused = await rpc(noDelete, "tools/call", {
      name: "delete_records",
      arguments: { tableId, recordIds: ["1"] },
    });
    expect(refused.body.result?.isError ?? refused.body.error).toBeTruthy();
  });

  it("undoes a write by the change it answered, and says why it does not", async () => {
    const call = async (name: string, args: Record<string, unknown>) =>
      (
        await rpc(writer, "tools/call", {
          name,
          arguments: { tableId, ...args },
        })
      ).body.result;
    const written = async (name: string, record: Record<string, unknown>) =>
      (await call(name, { records: [record] }))?.structuredContent as {
        records: Array<{ id: string }>;
        change: string;
      };
    const made = await written("create_records", { fields: { name: "Was" } });
    const id = made.records[0]?.id ?? "";
    const changed = await written("update_records", {
      id,
      fields: { name: "Is" },
    });
    // Written since: the creation is no longer undone.
    const stale = await call("undo_change", { change: made.change });
    expect(stale?.isError).toBe(true);
    expect(stale?.content?.[0]?.text).toContain("revert_stale");
    const undone = await call("undo_change", { change: changed.change });
    expect(undone?.structuredContent).toEqual({
      records: [{ id, result: "changed_back" }],
      linksNotRestored: 0,
      valuesCleared: 0,
    });
    const now = await call("get_record", { recordId: id });
    expect(now?.structuredContent).toMatchObject({ fields: { name: "Was" } });
    const unknown = await call("undo_change", { change: "9".repeat(18) });
    expect(unknown?.content?.[0]?.text).toContain("not_found");
    await call("delete_records", { recordIds: [id] });
  });

  it("refuses an edit of a link that would change a signed row", async () => {
    const owner = (
      await database
        .selectFrom("users")
        .select("id")
        .where("email", "=", `mcp-${suffix}@example.com`)
        .executeTakeFirstOrThrow()
    ).id;
    const make = async (name: string) =>
      insertTable(database, owner, {
        baseId,
        name,
        columns: [{ name: "name", label: "Nom", fieldType: "text" }],
      });
    const targets = (await make("Cibles")).id;
    const sources = (await make("Porteurs")).id;
    const relation = await addRelation(database, owner, {
      tableId: sources,
      name: "liens",
      kind: "many_to_many",
      targetTableId: targets,
      twoWay: true,
    });
    const inverse = (
      await database
        .selectFrom("dataColumns")
        .select("name")
        .where("id", "=", relation.inverseId ?? "")
        .executeTakeFirstOrThrow()
    ).name;
    const create = async (table: string, fields: Record<string, unknown>) => {
      const made = await rpc(writer, "tools/call", {
        name: "create_records",
        arguments: { tableId: table, records: [{ fields }] },
      });
      const records = made.body.result?.structuredContent?.records as Array<{
        id: string;
      }>;
      return records[0]?.id ?? "";
    };
    const target = await create(targets, { name: "cible" });
    const signed = await create(sources, { name: "signe", liens: [target] });
    const draft = await create(sources, { name: "brouillon" });
    const physical = await database
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", sources)
      .executeTakeFirstOrThrow();
    for (const status of ["submitted", "locked"] as const) {
      await setRowStatus(database, {
        userId: owner,
        role: "owner",
        table: physical,
        rowId: signed,
        status,
      });
    }
    await signRow(database, {
      userId: owner,
      table: physical,
      rowId: signed,
      meaning: "Approved",
    });
    const refused = await rpc(writer, "tools/call", {
      name: "update_records",
      arguments: {
        tableId: targets,
        records: [{ id: target, fields: { [inverse]: [draft] } }],
      },
    });
    expect(refused.body.result?.isError).toBe(true);
    expect(JSON.stringify(refused.body)).toContain("Row locked");
    const read = await rpc(writer, "tools/call", {
      name: "get_record",
      arguments: { tableId: sources, recordId: signed },
    });
    expect(JSON.stringify(read.body)).toContain(target);
    // Once nothing sealed is on the other side, the same edit goes through.
    const kept = await rpc(writer, "tools/call", {
      name: "update_records",
      arguments: {
        tableId: targets,
        records: [{ id: target, fields: { [inverse]: [signed, draft] } }],
      },
    });
    expect(kept.body.result?.isError ?? false).toBe(false);
  });

  it("refuses a batch, and runs none of its calls", async () => {
    const call = (id: number) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "create_records",
        arguments: { tableId, records: [{ fields: { name: "from a batch" } }] },
      },
    });
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        authorization: `Bearer ${writer}`,
      },
      body: JSON.stringify([call(1), call(2)]),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "invalid_input" });
    const listed = await rpc(reader, "tools/call", {
      name: "list_records",
      arguments: { tableId, limit: 100 },
    });
    expect(JSON.stringify(listed.body)).not.toContain("from a batch");
  });

  it("keeps the rate limit's headers on its answer", async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        authorization: `Bearer ${reader}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-ratelimit-remaining")).toBe("41");
  });

  it("answers GET and DELETE at once: each call stands alone", async () => {
    for (const method of ["GET", "DELETE"] as const) {
      const response = await app.inject({
        method,
        url: "/mcp",
        headers: {
          authorization: `Bearer ${writer}`,
          accept: "application/json, text/event-stream",
        },
      });
      expect(response.statusCode).toBe(405);
      expect(response.headers.allow).toBe("POST");
    }
  });

  it("refuses a call without a token, with a session cookie, or from another origin", async () => {
    const anonymous = await rpc(null, "tools/list");
    expect([
      anonymous.status,
      anonymous.headers.get("www-authenticate"),
      anonymous.body.code,
    ]).toEqual([
      401,
      `Bearer realm="tableurdb", resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp"`,
      "unauthenticated",
    ]);
    expect(
      (
        await rpc(
          null,
          "tools/list",
          {},
          { cookie: "__Host-tableurdb_session=x" },
        )
      ).status,
    ).toBe(401);
    // A token that no longer works says so: the client renews it, or asks.
    const unknown = await rpc("tdb_unknown", "tools/list");
    expect(unknown.status).toBe(401);
    expect(unknown.headers.get("www-authenticate")).toContain(
      'error="invalid_token"',
    );
    const foreign = await rpc(
      writer,
      "tools/list",
      {},
      { origin: "https://evil.example.com" },
    );
    expect([foreign.status, foreign.body.code]).toEqual([403, "access_denied"]);
    const ours = await rpc(writer, "tools/list", {}, { origin: PUBLIC_URL });
    expect(ours.status).toBe(200);
  });
});
