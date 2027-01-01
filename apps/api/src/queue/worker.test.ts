import { ANSWER_MS, POOL_WAIT_MS } from "@tableurdb/db";
import { createServer, type AddressInfo, type Socket } from "node:net";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { postgresStandIn } from "../data/postgres-stand-in.test-helpers.js";
import { quietError } from "../logged-error.js";
import { registry } from "../observability.js";
import { openQueuePool, queueLogger } from "./worker.js";

/** The lines the queue's logger writes, as `[level, fields, message]`. */
function recorded() {
  const lines: Array<[string, Record<string, unknown>, string]> = [];
  const write =
    (level: string) => (fields: Record<string, unknown>, message: string) => {
      lines.push([level, fields, message]);
    };
  const logger = queueLogger({
    error: write("error"),
    warn: write("warn"),
    info: write("info"),
    debug: write("debug"),
  });
  return { lines, logger };
}

/** How many connections were given up for their silence, or not given. */
const unreachable = async () =>
  (
    await registry
      .getSingleMetric("tableurdb_database_unreachable_total")
      ?.get()
  )?.values[0]?.value ?? 0;

describe("the queue's pool", () => {
  it("waits for a connection at most as long as a request does", async () => {
    const pool = openQueuePool("postgres://grid:grid@127.0.0.1:1/grid", {
      max: 1,
      connectionTimeoutMillis: 0,
    });
    expect(pool.options.connectionTimeoutMillis).toBe(POOL_WAIT_MS);
    await pool.end();
  });

  it("gives up on a database that accepts the connection and never signs in", async () => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    const pool = openQueuePool(
      `postgres://grid:grid@127.0.0.1:${String(port)}/grid`,
      { max: 1 },
      undefined,
      200,
    );
    pool.on("error", () => undefined);
    const started = Date.now();
    await expect(pool.query("select 1")).rejects.toThrow(/timeout/i);
    expect(Date.now() - started).toBeLessThan(5_000);
    await pool.end();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  });

  describe("a statement the server leaves unanswered", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** The queue's pool on a server that never answers `select 1`. */
    const onSilentServer = async () => {
      const server = await postgresStandIn((statement) =>
        statement === "select 1" ? { silent: true } : undefined,
      );
      const pool = openQueuePool(server.url, {
        max: 1,
        idleTimeoutMillis: 120_000,
      });
      pool.on("error", () => undefined);
      const close = async () => {
        await pool.end();
        await server.close();
      };
      return { server, pool, close };
    };

    // The driver answers a statement by one or the other: graphile-worker
    // takes a job by the first, the pool's own `query` uses the second.
    it.each([
      [
        "a promise",
        (client: pg.PoolClient) =>
          client.query("select 1").then(
            () => null,
            (error: unknown) => error,
          ),
      ],
      [
        "a callback",
        (client: pg.PoolClient) =>
          new Promise<unknown>((resolve) => {
            client.query("select 1", (error) => {
              resolve(error);
            });
          }),
      ],
    ])(
      "is given up at the wait of a request, asked with %s",
      async (_way, ask) => {
        const { server, pool, close } = await onSilentServer();
        try {
          const before = await unreachable();
          const client = await pool.connect();
          const asked = ask(client);
          // By turns of the loop: `vi.waitFor` would move the clock too.
          while (!server.statements.includes("select 1")) {
            await new Promise<void>((next) => {
              setImmediate(next);
            });
          }
          await vi.advanceTimersByTimeAsync(ANSWER_MS - 1);
          expect(await Promise.race([asked, Promise.resolve("waiting")])).toBe(
            "waiting",
          );
          await vi.advanceTimersByTimeAsync(1);
          // The code graphile-worker sends a statement again for.
          expect(await asked).toMatchObject({ code: "ETIMEDOUT" });
          expect(await unreachable()).toBe(before + 1);
          client.release();
          await pool.query("select 2");
          expect(server.opened()).toBe(2);
        } finally {
          await close();
        }
      },
    );

    it("is not given up once answered, however long its connection lives", async () => {
      const { server, pool, close } = await onSilentServer();
      try {
        const before = await unreachable();
        await pool.query("select 2");
        const client = await pool.connect();
        await client.query("select 3");
        client.release();
        await vi.advanceTimersByTimeAsync(ANSWER_MS);
        await pool.query("select 4");
        expect(server.opened()).toBe(1);
        expect(await unreachable()).toBe(before);
      } finally {
        await close();
      }
    });
  });
});

describe("a line of the queue", () => {
  it("does not quote the failure it speaks of", () => {
    const { lines, logger } = recorded();
    const error = Object.assign(
      new Error("connect ECONNREFUSED 192.0.2.5:5432"),
      { code: "ECONNREFUSED" },
    );
    logger.error(`Worker exited with error: ${String(error)}`, { error });
    logger.error(`Error occurred releasing client: ${error.stack ?? ""}`, {
      error,
    });
    expect(lines.map(([level, , message]) => [level, message])).toEqual([
      ["error", "Worker exited with error: Error: Error ECONNREFUSED"],
      ["error", "Error occurred releasing client: Error: Error ECONNREFUSED"],
    ]);
    expect(lines[0]?.[1].err).toMatchObject({ code: "ECONNREFUSED" });
    expect(JSON.stringify(lines)).not.toContain("192.0.2.5");
  });

  it("names the task that failed, and leaves what it was given", () => {
    const { lines, logger } = recorded();
    const error = quietError(new TypeError("ada@example.org is no row"));
    logger.error(
      `Failed task 7 (purge, 3.1ms) with error '${error.message}':\n${error.stack ?? ""}`,
      {
        error,
        job: { task_identifier: "purge", payload: { to: "ada@example.org" } },
      },
    );
    const [, fields, message] = lines[0] ?? [];
    expect(message).toBe("Failed task 7 (purge, 3.1ms) with error 'TypeError'");
    expect(fields).toMatchObject({ task: "purge", err: { type: "TypeError" } });
    expect(JSON.stringify(lines)).not.toContain("ada@example.org");
  });

  it("is left as it is when it speaks of no failure", () => {
    const { lines, logger } = recorded();
    logger.info("Worker connected and looking for jobs...");
    logger.warn("Your job batch size is small");
    logger.debug("Found task purge");
    expect(lines.map(([level, , message]) => [level, message])).toEqual([
      ["info", "Worker connected and looking for jobs..."],
      ["warn", "Your job batch size is small"],
      ["debug", "Found task purge"],
    ]);
    expect(lines[0]?.[1]).not.toHaveProperty("task");
  });
});
