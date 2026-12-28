/**
 * What ends a read nobody waits for ends no other statement: not one of
 * another server the same address leads to, nor the next one of its own
 * connection, when the server is slow to be told.
 */
import { randomBytes } from "node:crypto";
import { type Database, readingUntil } from "@tableurdb/db";
import { AppError } from "@tableurdb/core";
import pg from "pg";
import { GenericContainer, Wait } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { keyRing } from "../auth/key-ring.js";
import { createTestDatabase } from "../test-database.js";
import { SourcePools } from "./pools.js";
import { settledWithin, startRelay } from "./relay.test-helpers.js";
import { createSource } from "./sources.js";

const settings = { allows: () => true, allowedHosts: [], allowPlaintext: true };

/** A client's server, its administrator, and the source's account on it. */
async function clientServer() {
  // Only who connects takes a process number: no health check, no vacuum.
  const container = await new GenericContainer("postgres:18")
    .withEnvironment({ POSTGRES_PASSWORD: "adminpass" })
    .withCommand(["postgres", "-c", "autovacuum=off"])
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forLogMessage(/ready to accept connections/, 2))
    .start();
  const at = {
    host: container.getHost(),
    port: container.getMappedPort(5432),
    database: "postgres",
  };
  const dba = new pg.Client({
    ...at,
    user: "postgres",
    password: "adminpass",
  });
  await dba.connect();
  await dba.query("create role reader login password 'readerpass'");
  const reader = async () => {
    const client = new pg.Client({
      ...at,
      user: "reader",
      password: "readerpass",
    });
    await client.connect();
    const { rows } = await client.query<{ pid: number }>(
      "select pg_backend_pid() as pid",
    );
    return { client, pid: rows[0]?.pid ?? 0 };
  };
  return {
    at,
    reader,
    /** The sessions of the source's account that run this statement. */
    running: async (text: string) => {
      const { rows } = await dba.query<{ pid: number }>(
        "select pid from pg_stat_activity where usename = 'reader' and state = 'active' and query = $1",
        [text],
      );
      return rows.map(({ pid }) => pid);
    },
    stop: async () => {
      await dba.end();
      await container.stop();
    },
  };
}

type ClientServer = Awaited<ReturnType<typeof clientServer>>;

describe("a read stopped on a client's server", () => {
  const key = keyRing(randomBytes(32));
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let actor = "";
  let first: ClientServer;
  let second: ClientServer;

  beforeAll(async () => {
    [first, second] = await Promise.all([clientServer(), clientServer()]);
    const control = await createTestDatabase("stopped_read");
    db = control.db;
    close = control.close;
    actor = (
      await db
        .insertInto("users")
        .values({ email: "admin@example.com", displayName: "Admin" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await giveInstanceRole(db, actor, "administrator");
  }, 120_000);

  afterAll(async () => {
    await close?.();
    await first.stop();
    await second.stop();
  });

  /** A source of one connection, read through a relay to the first server. */
  const relayed = async (name: string) => {
    const relay = await startRelay(first.at);
    const pools = new SourcePools({ db, key, settings, log: () => undefined });
    const { id } = await createSource({ db, key, settings }, actor, {
      name,
      engine: "postgres",
      host: "127.0.0.1",
      port: relay.port,
      database: first.at.database,
      username: "reader",
      password: "readerpass",
      tlsCa: null,
      allowPlaintext: true,
      connectionLimit: 1,
      queryTimeoutMs: 15_000,
      timeZone: "UTC",
    });
    const read = (text: string, left: AbortSignal) =>
      readingUntil(left, () =>
        pools.read(id, (run) => run({ text, values: [] })),
      ).then(
        () => "read",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    return {
      relay,
      read,
      close: async () => {
        await pools.close();
        await relay.close();
      },
    };
  };

  it("ends nothing on another server its address leads to", async () => {
    // The first server's numbers go ahead, for the second's to meet them.
    const reached = await second.reader();
    await reached.client.end();
    for (let pid = 0; pid <= reached.pid;) {
      const session = await first.reader();
      pid = session.pid;
      await session.client.end();
    }
    const source = await relayed("Two servers");
    const page = new AbortController();
    const slow = "select pg_sleep(4)";
    const read = source.read(slow, page.signal);
    await expect.poll(() => first.running(slow)).toHaveLength(1);
    const [pid = 0] = await first.running(slow);
    let other = await second.reader();
    while (other.pid < pid) {
      await other.client.end();
      other = await second.reader();
    }
    expect(other.pid).toBe(pid);
    const bystander = other.client.query("select pg_sleep(2)").then(
      () => "ended",
      (error: unknown) => String(error),
    );
    source.relay.leadTo(second.at);
    page.abort();
    expect(await bystander).toBe("ended");
    expect(await settledWithin(read, 10_000)).toBe("request_closed");
    await other.client.end();
    await source.close();
  }, 60_000);

  it("ends no later statement when its server is told late", async () => {
    const source = await relayed("Told late");
    const page = new AbortController();
    const slow = "select pg_sleep(7)";
    const read = source.read(slow, page.signal);
    await expect.poll(() => first.running(slow)).toHaveLength(1);
    source.relay.keepBack("pg_cancel_backend");
    page.abort();
    expect(await settledWithin(read, 12_000)).toBe("request_closed");
    const next = "select pg_sleep(1)";
    const after = source.read(next, new AbortController().signal);
    await expect.poll(() => first.running(next)).toHaveLength(1);
    source.relay.tellAtLast();
    expect(await after).toBe("read");
    await source.close();
  }, 60_000);
});
