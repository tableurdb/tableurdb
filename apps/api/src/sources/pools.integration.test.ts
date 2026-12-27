/**
 * A client's database may end TableurDB's connections at any moment: it
 * restarts, a DBA terminates them, the database is dropped. The read or
 * write in flight fails; the process goes on.
 */
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { AppError } from "@tableurdb/core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import { createTestDatabase } from "../test-database.js";
import { SourcePools } from "./pools.js";
import { leaveMidRead } from "./left-reader.test-helpers.js";
import { settledWithin, startRelay } from "./relay.test-helpers.js";
import { createSource } from "./sources.js";

const settings = { allows: () => true, allowedHosts: [], allowPlaintext: true };

describe("source pools", () => {
  const key = keyRing(randomBytes(32));
  const admin = new pg.Client({ connectionString: inject("adminUrl") });
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let pools: SourcePools | undefined;
  let sourceId = "";
  let actor = "";
  const name = `erp_${randomBytes(4).toString("hex")}`;

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`create database ${name}`);
    await admin
      .query("create role pools_reader login password 'readerpass'")
      .catch(() => undefined);
    // A role that asks for machine code: every read turns it off.
    await admin.query(
      `alter role pools_reader in database ${name} set jit = on`,
    );
    const control = await createTestDatabase("pools");
    db = control.db;
    close = control.close;
    actor = (
      await db
        .insertInto("users")
        .values({
          email: "admin@example.com",
          displayName: "Admin",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await giveInstanceRole(db, actor, "administrator");
    const url = new URL(inject("adminUrl"));
    sourceId = (
      await createSource({ db, key, settings }, actor, {
        name: "ERP",
        engine: "postgres",
        host: url.hostname,
        port: Number(url.port),
        database: name,
        username: "pools_reader",
        password: "readerpass",
        tlsCa: null,
        allowPlaintext: true,
        connectionLimit: 2,
        queryTimeoutMs: 15_000,
        timeZone: "UTC",
      })
    ).id;
    pools = new SourcePools({ db, key, settings, log: () => undefined });
  });

  afterAll(async () => {
    await pools?.close();
    await close?.();
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.end();
  });

  it("refuses a host the instance no longer allows, without naming it", async () => {
    const url = new URL(inject("adminUrl"));
    const refusal = (allows: (host: string) => boolean) => {
      const closed = new SourcePools({
        db,
        key,
        settings: { ...settings, allows },
        log: () => undefined,
      });
      return closed
        .read(sourceId, (run) => run({ text: "select 1", values: [] }))
        .then(
          () => "read",
          (error: unknown) =>
            error instanceof AppError
              ? { code: error.code, detail: error.detail }
              : String(error),
        )
        .finally(() => closed.close());
    };
    expect(await refusal(() => false)).toEqual({
      code: "source_host_not_allowed",
      detail: undefined,
    });
    await withAudit(db, { userId: actor }, (tx) =>
      tx
        .updateTable("sources")
        .set({ replicaHost: "replica.example.test", replicaPort: 5432 })
        .where("id", "=", sourceId)
        .execute(),
    );
    try {
      expect(await refusal((host) => host === url.hostname)).toEqual({
        code: "source_host_not_allowed",
        detail: undefined,
      });
    } finally {
      await withAudit(db, { userId: actor }, (tx) =>
        tx
          .updateTable("sources")
          .set({ replicaHost: null, replicaPort: null })
          .where("id", "=", sourceId)
          .execute(),
      );
    }
    expect(await refusal((host) => host === url.hostname)).toBe("read");
  });

  it("compiles no read to machine code, whatever the role asks", async () => {
    const read = await pools?.read(sourceId, (run) =>
      run({ text: "select current_setting('jit') as jit", values: [] }),
    );
    expect(read).toEqual([{ jit: "off" }]);
    // The role's own session, outside a read, asks for it.
    const url = new URL(inject("adminUrl"));
    url.pathname = `/${name}`;
    url.username = "pools_reader";
    url.password = "readerpass";
    const reader = new pg.Client({ connectionString: url.toString() });
    await reader.connect();
    try {
      const { rows } = await reader.query(
        "select current_setting('jit') as jit",
      );
      expect(rows).toEqual([{ jit: "on" }]);
    } finally {
      await reader.end();
    }
  });

  it("survives the client's database ending a connection mid-transaction", async () => {
    const failures: unknown[] = [];
    const uncaught = (error: unknown) => failures.push(error);
    process.on("uncaughtException", uncaught);
    try {
      const outcome = await pools
        ?.read(sourceId, async (run) => {
          const [row] = await run({
            text: "select pg_backend_pid() as pid",
            values: [],
          });
          await admin.query("select pg_terminate_backend($1)", [row?.pid]);
          // Between two queries, the connection has no query to fail.
          await new Promise((resolve) => setTimeout(resolve, 300));
          return run({ text: "select 1", values: [] });
        })
        .then(
          () => "read",
          () => "failed",
        );
      expect(outcome).toBe("failed");
      expect(failures).toEqual([]);
      // The pool replaced the connection: the next read works.
      const next = await pools?.read(sourceId, (run) =>
        run({ text: "select 1 as one", values: [] }),
      );
      expect(next).toEqual([{ one: 1 }]);
    } finally {
      process.off("uncaughtException", uncaught);
    }
  });

  it("frees a read and a write whose server stops answering, at the source's limit", async () => {
    const url = new URL(inject("adminUrl"));
    const relay = await startRelay({
      host: url.hostname,
      port: Number(url.port),
    });
    const limited = new SourcePools({
      db,
      key,
      settings,
      log: () => undefined,
    });
    const codeOf = (outcome: Promise<unknown>) =>
      settledWithin(
        outcome.then(
          () => "ok",
          (error: unknown) =>
            error instanceof AppError ? error.code : String(error),
        ),
        20_000,
      );
    try {
      const { id } = await createSource({ db, key, settings }, actor, {
        name: "Frozen ERP",
        engine: "postgres",
        host: "127.0.0.1",
        port: relay.port,
        database: name,
        username: "pools_reader",
        password: "readerpass",
        tlsCa: null,
        allowPlaintext: true,
        connectionLimit: 2,
        queryTimeoutMs: 1_000,
        timeZone: "UTC",
      });
      const one = { text: "select 1 as one", values: [] };
      // Both connections open, then nothing comes back on them.
      const pause = { text: "select pg_sleep(0.3), 1 as one", values: [] };
      await Promise.all([
        limited.read(id, (run) => run(pause)),
        limited.read(id, (run) => run(pause)),
      ]);
      relay.freeze();
      const frozenAt = Date.now();
      const lost = await Promise.all([
        codeOf(limited.read(id, (run) => run(one))),
        codeOf(limited.write(id, (run) => run(one))),
      ]);
      expect(lost).toEqual(["source_timeout", "source_timeout"]);
      expect(Date.now() - frozenAt).toBeLessThan(10_000);
      relay.thaw();
      // The connections lost were closed, not given back.
      expect(
        await settledWithin(
          limited.read(id, (run) => run(one)),
          20_000,
        ),
      ).toEqual([{ one: 1 }]);
    } finally {
      await relay.close();
      await limited.close();
    }
  }, 60_000);

  it("ends a read whose reader has left on the client's server", async () => {
    if (!pools) throw new Error("No pools");
    await leaveMidRead(pools, sourceId, "select pg_sleep(12)", {
      text: "select 1 as one",
      values: [],
    });
  });

  it("leaves a replica that stops answering alone, and reads it again once it does", async () => {
    const url = new URL(inject("adminUrl"));
    const relay = await startRelay({
      host: url.hostname,
      port: Number(url.port),
    });
    const standby = `${name}_standby`;
    await admin.query(`create database ${standby}`);
    const { id } = await createSource({ db, key, settings }, actor, {
      name: "ERP with a replica",
      engine: "postgres",
      host: url.hostname,
      port: Number(url.port),
      database: name,
      username: "pools_reader",
      password: "readerpass",
      tlsCa: null,
      allowPlaintext: true,
      connectionLimit: 2,
      queryTimeoutMs: 1_000,
      timeZone: "UTC",
      replicaHost: "127.0.0.1",
      replicaPort: relay.port,
      replicaDatabase: standby,
    });
    const readFrom = async () => {
      const rows = await pools?.read(id, (run) =>
        run({ text: "select current_database() as name", values: [] }),
      );
      return rows?.[0]?.name;
    };
    try {
      expect(await readFrom()).toBe(standby);
      relay.freeze();
      // Waited for once, at the source's limit; then no read waits for it.
      expect(await readFrom()).toBe(name);
      expect(
        await settledWithin(
          Promise.all([readFrom(), readFrom(), readFrom()]),
          1_000,
        ),
      ).toEqual([name, name, name]);
      relay.thaw();
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 30_000 });
      await vi.waitFor(async () => {
        expect(await readFrom()).toBe(standby);
      }, 10_000);
      // A server that is gone says so at once.
      await relay.close();
      expect(await readFrom()).toBe(name);
    } finally {
      vi.useRealTimers();
      await pools?.forget(id);
      await relay.close().catch(() => undefined);
      await admin.query(`drop database if exists ${standby} with (force)`);
    }
  }, 30_000);
});
