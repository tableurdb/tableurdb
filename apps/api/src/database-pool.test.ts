import { connectSession, createDb, POOL_WAIT_MS } from "@tableurdb/db";
import { createServer, type AddressInfo, type Socket } from "node:net";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { postgresStandIn } from "./data/postgres-stand-in.test-helpers.js";
import { opensSession } from "./sent-statements.test-helpers.js";

describe("the database pool", () => {
  it("waits for a connection at most its time limit by default", async () => {
    const { pool, close } = createDb("postgres://grid:grid@127.0.0.1:1/grid");
    expect(pool.options.connectionTimeoutMillis).toBe(POOL_WAIT_MS);
    await close();
  });

  // The stand-in refuses, as a pooler does, a setting asked at the start.
  it("sets what every session has once it is open, before its first statement and once", async () => {
    const server = await postgresStandIn(() => undefined);
    const { pool, close } = createDb(server.url, { max: 1 });
    try {
      await pool.query("select 1");
      await pool.query("select 2");
      expect(server.statements).toEqual(["select 1", "select 2"]);
      expect(server.openings).toHaveLength(1);
      expect(server.openings[0]?.split("; ")).toEqual([
        "set timezone = 'UTC'",
        "set datestyle = 'ISO, MDY'",
        "set standard_conforming_strings = on",
        "set default_transaction_isolation = 'read committed'",
        "set search_path = public, pg_temp",
        // A page of computed fields must not spend seconds in PostgreSQL's
        // JIT for milliseconds of work.
        "set jit = off",
        "set idle_session_timeout = 0",
        "set statement_timeout = 60000",
        "set lock_timeout = 15000",
        "set idle_in_transaction_session_timeout = 60000",
      ]);
    } finally {
      await close();
      await server.close();
    }
  });

  it.each([
    ["is refused", { error: "57P03" }, { code: "57P03" }],
    ["is never answered", { silent: true }, { message: /timeout/i }],
    ["is cut", { end: "reset" }, { message: /ECONNRESET|terminated/i }],
  ] as const)(
    "gives nobody a connection whose session %s",
    async (_how, said, refused) => {
      const server = await postgresStandIn((statement) =>
        opensSession(statement) ? said : undefined,
      );
      const { pool, close } = createDb(server.url, { max: 1, waitMs: 200 });
      try {
        const failure: unknown = await pool.query("select 1").then(
          () => null,
          (error: unknown) => error,
        );
        expect(failure).toMatchObject(
          "code" in refused
            ? refused
            : { message: expect.stringMatching(refused.message) },
        );
        expect(server.statements).toEqual([]);
        await vi.waitFor(() => {
          expect(server.open()).toBe(0);
        });
      } finally {
        await close();
        await server.close();
      }
    },
  );

  it("gives a connection opened beside it the same session, and the limits of its work alone", async () => {
    const server = await postgresStandIn(() => undefined);
    const client = new pg.Client({ connectionString: server.url });
    client.on("error", () => undefined);
    try {
      await connectSession(client, { statementMs: 1_800_000 });
      expect(server.openings[0]).toContain("set search_path = public, pg_temp");
      expect(server.openings[0]).toMatch(
        /; set idle_session_timeout = 0; set statement_timeout = 1800000$/,
      );
    } finally {
      await client.end();
      await server.close();
    }
  });

  it("gives up on a database that accepts the connection and never answers", async () => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    const { pool, close } = createDb(
      `postgres://grid:grid@127.0.0.1:${String(port)}/grid`,
      { waitMs: 200 },
    );
    const started = Date.now();
    await expect(pool.query("select 1")).rejects.toThrow(/timeout/i);
    expect(Date.now() - started).toBeLessThan(5_000);
    await close();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });
});
