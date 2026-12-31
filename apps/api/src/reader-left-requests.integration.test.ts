/**
 * What a client that leaves is still owed: nothing it was reading, which
 * its database stops working out, whichever door it came in by; and all it
 * was writing, which goes to its end. The table is held by another session,
 * so that each request waits in the database until told otherwise.
 */
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { request, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type Database, readingUntil } from "@tableurdb/db";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "./auth/access.js";
import { createApiToken } from "./auth/tokens.js";
import { exportTable } from "./data-transfer.js";
import { withAudit } from "./data/audit-context.js";
import { createDashboard, upsertWidget } from "./data/dashboards.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import { readEnv } from "./env.js";
import { createFileStore } from "./files/index.js";
import { folderPrefix, localFolder } from "./files/local-folder.js";
import { processLog } from "./process-log.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { createApp } from "./server.js";
import { createTestDatabase } from "./test-database.js";

describe("a request whose client leaves", () => {
  let db: Database;
  let owner: pg.Pool;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let port = 0;
  let token = "";
  let tableId = "";
  let physicalName = "";
  let editorId = "";
  let dashboardId = "";
  let widgetId = "";
  /** What each request waits for before anything answers it. */
  let before: (response: ServerResponse) => Promise<void> = () =>
    Promise.resolve();

  beforeAll(async () => {
    const created = await createTestDatabase("reader_left_requests");
    db = created.db;
    owner = created.owner.pool;
    close = created.close;
    const person = (name: string) =>
      db
        .insertInto("users")
        .values({ email: `${name}@example.org`, displayName: name })
        .returning("id")
        .executeTakeFirstOrThrow();
    // The first account administers, and a token would need its second factor.
    const maker = await person("maker");
    const base = await insertBase(db, maker.id, { name: "Left" });
    const table = await insertTable(db, maker.id, {
      baseId: base.id,
      name: "Things",
      columns: [{ name: "name", label: "Name", fieldType: "text" }],
    });
    tableId = table.id;
    physicalName = (
      await db
        .selectFrom("dataTables")
        .select("physicalName")
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow()
    ).physicalName;
    dashboardId = (
      await createDashboard(db, maker.id, { baseId: base.id, name: "Board" })
    ).id;
    widgetId = (
      await upsertWidget(db, maker.id, base.id, {
        dashboardId,
        kind: "pivot",
        title: "By name",
        config: { tableId, rowsBy: "name", fn: "count_all" },
      })
    ).id;
    const editor = await person("editor");
    editorId = editor.id;
    await withAudit(db, { userId: maker.id, source: "web" }, (tx) =>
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
    token = (await createApiToken(db, editor.id, "left")).token;
    const env = readEnv({
      DATABASE_URL: created.url,
      AUTH_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
      PUBLIC_URL: "https://grid.example.org",
    });
    app = await createApp({
      env,
      db,
      bus: recordingBus().bus,
      files: createFileStore(env),
    });
    app.addHook("onRequest", (_request, reply) => before(reply.raw));
    port = Number(
      new URL(await app.listen({ host: "127.0.0.1", port: 0 })).port,
    );
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  /**
   * The statements that name the table and wait for it, or those alike. The
   * application's queue runs beside the requests: every ten minutes it asks
   * for the size of each table, whose name it gives as a value.
   */
  const waiting = async (alike = `%"${physicalName}"%`) => {
    const { rows } = await owner.query<{ count: string }>(
      `select count(*) as count from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and query ilike $1`,
      [alike],
    );
    return Number(rows[0]?.count);
  };

  const rowsNamed = async (name: string) =>
    (
      await owner.query(`select 1 from "${physicalName}" where name = $1`, [
        name,
      ])
    ).rowCount;

  /** Holds the table, or another, while `work` runs. */
  const holding = async (work: () => Promise<void>, table = physicalName) => {
    const holder = await owner.connect();
    try {
      await holder.query(
        `begin; lock table "${table}" in access exclusive mode`,
      );
      await work();
    } finally {
      await holder.query("rollback");
      holder.release();
    }
  };

  /** Sends a request, and gives what makes its client leave. */
  const send = (method: string, path: string, body?: unknown) => {
    const sent = request({
      host: "127.0.0.1",
      port,
      method,
      path,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
    });
    sent.on("error", () => undefined);
    sent.end(body === undefined ? undefined : JSON.stringify(body));
    return () => sent.destroy();
  };

  const input = () =>
    encodeURIComponent(JSON.stringify({ tableId, limit: 10 }));

  it.each([
    [
      "the app's own reads",
      () => send("GET", `/trpc/rows.read?input=${input()}`),
    ],
    [
      "a page of the API",
      () => send("GET", `/api/v1/tables/${tableId}/records`),
    ],
    [
      "a summary of the API",
      () =>
        send(
          "GET",
          `/api/v1/tables/${tableId}/summary?${new URLSearchParams({ groupBy: "name" }).toString()}`,
        ),
    ],
    [
      "a page asked in a body",
      () => send("POST", `/api/v1/tables/${tableId}/records/query`, {}),
    ],
    [
      "a summary asked in a body",
      () =>
        send("POST", `/api/v1/tables/${tableId}/summary/query`, {
          groupBy: "name",
        }),
    ],
    [
      "a file asked for",
      () => send("GET", `/api/export/${tableId}?format=csv`),
    ],
    [
      "a dashboard's pivot table",
      () =>
        send(
          "GET",
          `/trpc/dashboards.widgetData?input=${encodeURIComponent(JSON.stringify({ dashboardId, widgetId }))}`,
        ),
    ],
    [
      "a tool that reads",
      () =>
        send("POST", "/mcp", {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_records", arguments: { tableId } },
        }),
    ],
  ])("is stopped in the database: %s", async (_name, ask) => {
    const errors = processLog.list({ level: "error", limit: 1 }).total;
    await holding(async () => {
      const leave = ask();
      await expect.poll(() => waiting(), { timeout: 5_000 }).toBeGreaterThan(0);
      leave();
      await expect.poll(() => waiting(), { timeout: 5_000 }).toBe(0);
    });
    expect(processLog.list({ level: "error", limit: 1 }).total).toBe(errors);
  });

  it.each([
    [
      "the app's own reads",
      () => send("GET", `/trpc/rows.read?input=${input()}`),
    ],
    [
      "a page of the API",
      () => send("GET", `/api/v1/tables/${tableId}/records`),
    ],
    [
      "a file asked for",
      () => send("GET", `/api/export/${tableId}?format=csv`),
    ],
  ])(
    "is not begun for a client gone before it was looked at: %s",
    async (_name, ask) => {
      let leave: () => void = () => undefined;
      const looked = new Promise<void>((resolve) => {
        before = async (response) => {
          const gone = once(response, "close");
          leave();
          await gone;
          resolve();
        };
      });
      try {
        await holding(async () => {
          leave = ask();
          await looked;
          // Long enough for a read to reach the table, were one begun.
          for (let turn = 0; turn < 10; turn += 1) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(await waiting()).toBe(0);
          }
        });
      } finally {
        before = () => Promise.resolve();
      }
    },
  );

  it("is stopped in the database: a file whose rows are counted already", async () => {
    const page = new AbortController();
    const folder = await localFolder("export");
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const actor = {
      userId: editorId,
      bindings: await loadBindings(db, editorId),
    };
    let count: () => void = () => undefined;
    let lock: () => void = () => undefined;
    const counted = new Promise<void>((resolve) => (count = resolve));
    const locked = new Promise<void>((resolve) => (lock = resolve));
    const file = readingUntil(page.signal, () =>
      exportTable(
        { db },
        actor,
        table,
        { format: "csv" },
        {
          path: join(folder.path, "file"),
          maxRows: 100,
          // Told first once the rows are counted, and before one is read.
          onProgress: async () => {
            count();
            await locked;
          },
        },
      ),
    ).then(
      () => "written",
      (error: unknown) => error,
    );
    try {
      await counted;
      await holding(async () => {
        lock();
        await expect.poll(() => waiting(), { timeout: 5_000 }).toBe(1);
        page.abort();
        await expect.poll(() => waiting(), { timeout: 5_000 }).toBe(0);
      });
      expect(await file).toMatchObject({ code: "request_closed" });
    } finally {
      await folder.remove();
    }
  });

  /** A tool called, whose client leaves while its token is being read. */
  const leftAtTheDoor = (name: string, given: Record<string, unknown>) =>
    holding(async () => {
      const leave = send("POST", "/mcp", {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: { tableId, ...given } },
      });
      // PostgreSQL shows a statement's beginning alone: who the token is of.
      await expect
        .poll(() => waiting('select "u"."id"%'), { timeout: 5_000 })
        .toBe(1);
      leave();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }, "delegated_accesses");

  it("is not begun for an assistant gone while its token was read", async () => {
    await holding(async () => {
      await leftAtTheDoor("list_records", {});
      for (let turn = 0; turn < 10; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(await waiting()).toBe(0);
      }
    });
  });

  it("is written for an assistant gone while its token was read", async () => {
    await leftAtTheDoor("create_records", {
      records: [{ fields: { name: "Asked" } }],
    });
    await expect.poll(() => rowsNamed("Asked"), { timeout: 5_000 }).toBe(1);
  });

  it("leaves no file behind for a client gone while it was written", async () => {
    const folders = async () =>
      (await readdir(tmpdir())).filter((name) =>
        name.startsWith(basename(folderPrefix("export"))),
      );
    const before = await folders();
    const errors = processLog.list({ level: "error", limit: 1 }).total;
    // The trail's line is what comes between the file and its sending.
    await holding(async () => {
      const leave = send("GET", `/api/export/${tableId}?format=csv`);
      // The queue may be reading the trail of the row written just before.
      await expect
        .poll(() => waiting("insert into%"), { timeout: 5_000 })
        .toBe(1);
      expect(await folders()).toHaveLength(before.length + 1);
      leave();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }, "audit_events");
    await expect.poll(folders, { timeout: 5_000 }).toEqual(before);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(processLog.list({ level: "error", limit: 1 }).total).toBe(errors);
  });

  it("goes to its end when it writes", async () => {
    await holding(async () => {
      const leave = send("POST", `/api/v1/tables/${tableId}/records`, {
        records: [{ fields: { name: "Kept" } }],
      });
      await expect.poll(() => waiting(), { timeout: 5_000 }).toBe(1);
      leave();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await waiting()).toBe(1);
    });
    await expect.poll(() => rowsNamed("Kept"), { timeout: 5_000 }).toBe(1);
  });
});
