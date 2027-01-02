/**
 * Sign-in events to a syslog collector (ADR 0084, 0175), against a real
 * database and queue: the collector reads the trail after the last event
 * it took, over verified TLS; it keeps its place while it is away, and
 * gets what it missed once back. An event rolled back is never sent.
 */
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:tls";
import type { Database } from "@tableurdb/db";
import type { TaskList } from "graphile-worker";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordAuthEvent } from "../auth/auth-events.js";
import { keyRing } from "../auth/key-ring.js";
import type { Env, SyslogCollector } from "../env.js";
import { DiskStore } from "../files/index.js";
import { runJobs } from "../queue/run-once.test-helpers.js";
import { taskGroups } from "../queue/tasks.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { applicationPool, createTestDatabase } from "../test-database.js";
import { issueAuthority, issueServer } from "../tls/certificate.js";
import { withAudit } from "../data/audit-context.js";
import { setRelaxation } from "../relaxations.js";
import { shipTrail } from "./trail-shipping.js";
import { verifyTrail } from "./trail-verify.js";
import { feedSignIns } from "./sign-in-feed.js";
import {
  clearSyslog,
  publicSyslog,
  saveSyslog,
  sendSignInToSyslog,
  sendSyslogLine,
  sendSyslogTest,
  syslogUpdateSchema,
  type SyslogReach,
} from "./syslog.js";

describe("sign-in events to a syslog collector", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let pool: pg.Pool;
  let tasks: TaskList;
  let server: Server;
  let collector: SyslogCollector;
  const received: string[] = [];
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(Buffer.alloc(32, 9)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;

  /** What the collector was sent, each message's JSON. */
  const messages = () =>
    received.map(
      (frame) =>
        JSON.parse(frame.slice(frame.indexOf("{"))) as Record<string, unknown>,
    );
  /** The collectors' run, as the minute's schedule starts it. */
  const feed = () => feedSignIns({ db, key: env.AUTH_ENCRYPTION_KEY, env });
  /**
   * Runs it until `done`: the horizon is the cluster's, which the other
   * tests' transactions hold back too.
   */
  async function feedUntil(done: () => boolean): Promise<void> {
    for (let tries = 0; tries < 100 && !done(); tries += 1) {
      await feed();
      if (!done()) await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  /** Each collector's place, by its name. */
  async function places(): Promise<string[]> {
    const result = await pool.query<{ collector: string }>(
      "select collector from sign_in_feeds order by collector",
    );
    return result.rows.map((row) => row.collector);
  }

  beforeAll(async () => {
    const created = await createTestDatabase("syslog");
    db = created.db;
    close = created.close;
    pool = applicationPool(created.url, 4);

    const commonName = "TableurDB syslog test";
    const authority = issueAuthority({ commonName, names: ["localhost"] });
    const leaf = issueServer({
      names: ["localhost"],
      authority: {
        cert: authority.cert,
        key: createPrivateKey(authority.key),
        publicKey: new X509Certificate(authority.cert).publicKey,
        commonName,
      },
    });
    server = createServer({ key: leaf.key, cert: leaf.cert }, (socket) => {
      const chunks: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      socket.on("end", () => {
        received.push(Buffer.concat(chunks).toString("utf8"));
        socket.end();
      });
      socket.on("error", () => undefined);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    collector = {
      host: "localhost",
      port: (server.address() as AddressInfo).port,
      ca: authority.cert,
    };

    const { bus } = recordingBus();
    const groups = taskGroups({
      db,
      bus,
      env,
      files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-syslog-"))),
      log: () => undefined,
    });
    tasks = Object.assign(
      {},
      ...groups.map((group) => group.tasks),
    ) as TaskList;
  }, 120_000);

  afterAll(async () => {
    server.close();
    await pool.end();
    await close?.();
  });

  it("sends nothing while the process has no collector, and keeps no place", async () => {
    delete env.SYSLOG;
    await recordAuthEvent(db, { action: "login_failure", ip: "192.0.2.10" });
    // The run the event asked for.
    await runJobs(pool, tasks);
    expect(received).toEqual([]);
    expect(await places()).toEqual([]);
  });

  it("sends what it watches from when it is named, over the collector's verified certificate", async () => {
    env.SYSLOG = collector;
    await feed();
    expect(await places()).toEqual(["syslog"]);
    // Named from now: the failure before is not sent.
    await recordAuthEvent(db, {
      action: "login_failure",
      method: "password",
      detail: "invalid_credentials",
      ip: "192.0.2.10",
    });
    const { rows: written } = await pool.query<{ id: string; at: Date }>(
      `select id::text as id, occurred_at as at from auth_events
        where detail = 'invalid_credentials' order by write_order desc limit 1`,
    );
    const failure = written[0];
    // A sign-in that went well is on the trail, and sent nowhere.
    await recordAuthEvent(db, { action: "login_success", method: "password" });
    // An event of a transaction that fails is never sent.
    await expect(
      db.transaction().execute(async (tx) => {
        await recordAuthEvent(tx, { action: "account_locked" });
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    await runJobs(pool, tasks);
    await feedUntil(() => received.length > 0);
    expect(received).toHaveLength(1);
    const [frame = ""] = received;
    const space = frame.indexOf(" ");
    const line = frame.slice(space + 1);
    expect(Number(frame.slice(0, space))).toBe(Buffer.byteLength(line));
    expect(line).toMatch(/^<133>1 \S+ \S+ tableurdb - auth - \{/);
    const [sent] = messages();
    expect(sent).toMatchObject({
      source: "tableurdb",
      id: failure?.id,
      action: "login_failure",
      method: "password",
      detail: "invalid_credentials",
      ip: "192.0.2.10",
      userId: null,
    });
    // The time it was written, not the time it was sent.
    expect(sent?.occurredAt).toBe(failure?.at.toISOString());
  });

  it("keeps its place while the collector is away, and sends what it missed once back", async () => {
    received.length = 0;
    const { createServer: createPlain } = await import("node:net");
    const closed = createPlain();
    await new Promise<void>((resolve) =>
      closed.listen(0, "127.0.0.1", resolve),
    );
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    env.SYSLOG = { ...collector, host: "127.0.0.1", port };
    await recordAuthEvent(db, {
      action: "account_locked",
      detail: "account_locked",
    });
    await recordAuthEvent(db, {
      action: "account_unlocked",
      detail: "admin_unlock",
    });
    let refused: unknown;
    for (let tries = 0; tries < 100 && refused === undefined; tries += 1) {
      refused = await feed().then(
        () => undefined,
        (error: unknown) => error,
      );
      if (refused === undefined) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    expect(refused).toMatchObject({ code: "invalid_delivery" });
    const { rows } = await pool.query<{ failed: boolean }>(
      "select failed_at is not null as failed from sign_in_feeds where collector = 'syslog'",
    );
    expect(rows[0]?.failed).toBe(true);
    // Back: what it missed, in the order it was written, and only once.
    env.SYSLOG = collector;
    await feedUntil(() => received.length >= 2);
    await feed();
    expect(messages().map((message) => message.detail)).toEqual([
      "account_locked",
      "admin_unlock",
    ]);
  });

  it("forgets its place when the environment no longer names it", async () => {
    received.length = 0;
    delete env.SYSLOG;
    await feed();
    expect(await places()).toEqual([]);
    await recordAuthEvent(db, {
      action: "account_locked",
      detail: "maintenance",
    });
    // Named again: it starts from then.
    env.SYSLOG = collector;
    await feed();
    await recordAuthEvent(db, {
      action: "account_locked",
      detail: "admin_unlock",
    });
    await feedUntil(() => received.length > 0);
    expect(messages().map((message) => message.detail)).toEqual([
      "admin_unlock",
    ]);
    delete env.SYSLOG;
    await feed();
  });

  describe("named in Administration", () => {
    let admin = "";
    /** The collector's name stands for the test's own, on the loopback. */
    const reach = (address: string): SyslogReach => ({
      resolve: () => Promise.resolve([{ address, family: 4 }]),
      send: (_named, line) => sendSyslogLine(collector, line),
    });
    const named = syslogUpdateSchema.parse({ host: "logs.example.org" });
    beforeAll(async () => {
      delete env.SYSLOG;
      const person = await db
        .insertInto("users")
        .values({
          email: "syslog-admin@example.com",
          displayName: "Admin",
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      admin = person.id;
      await giveInstanceRole(db, admin);
    });

    it("is refused while the environment names one, and saves nothing", async () => {
      await expect(
        saveSyslog(db, { ...env, SYSLOG: collector }, admin, named, {
          reach: reach("203.0.113.10"),
        }),
      ).rejects.toMatchObject({ code: "set_by_environment" });
      expect(await publicSyslog(db, env)).toEqual({
        configured: false,
        saved: false,
        updatedAt: null,
      });
    });

    /** Private networks, relaxed or not, as Administration does it. */
    const allowPrivate = (on: boolean) =>
      withAudit(db, { userId: admin, source: "test" }, (tx) =>
        setRelaxation(
          tx,
          { id: admin },
          { key: "notify.private_networks" },
          on,
        ),
      );

    it("is refused on a private address until an administrator allows those", async () => {
      await expect(
        saveSyslog(db, env, admin, named, { reach: reach("10.1.2.3") }),
      ).rejects.toMatchObject({ code: "invalid_syslog_target" });
      expect(await publicSyslog(db, env)).toMatchObject({
        configured: false,
      });
      await allowPrivate(true);
      try {
        const saved = await saveSyslog(db, env, admin, named, {
          reach: reach("10.1.2.3"),
        });
        expect(saved).toMatchObject({
          configured: true,
          source: "administration",
          host: "logs.example.org",
          port: 6514,
        });
      } finally {
        await allowPrivate(false);
        await clearSyslog(db, admin);
      }
    });

    it("is not saved when the collector does not take the event", async () => {
      await expect(
        saveSyslog(db, env, admin, named, {
          reach: {
            resolve: () =>
              Promise.resolve([{ address: "203.0.113.10", family: 4 }]),
            send: () => Promise.reject(new Error("no route")),
          },
        }),
      ).rejects.toMatchObject({ code: "syslog_unreachable" });
      expect(await publicSyslog(db, env)).toMatchObject({
        configured: false,
      });
    });

    it("is saved once it took an event, then gets the trail's events", async () => {
      received.length = 0;
      const saved = await saveSyslog(db, env, admin, named, {
        ip: "192.0.2.20",
        reach: reach("203.0.113.10"),
      });
      expect(saved).toEqual({
        configured: true,
        source: "administration",
        host: "logs.example.org",
        port: 6514,
        ownAuthority: false,
        saved: true,
        updatedAt: expect.any(String),
      });
      // The event sent to try it, before anything was saved.
      expect(received).toHaveLength(1);
      expect(received[0]).toContain('"detail":"syslog"');
      // Under the instance's name, not its container's.
      expect(received[0]).toContain("Z grid.example.org tableurdb - auth - ");
      // The trail's events go to the collector saved.
      await sendSignInToSyslog(
        db,
        env,
        {
          id: null,
          action: "account_locked",
          userId: null,
          actorId: null,
          method: null,
          detail: null,
          ip: null,
          occurredAt: new Date().toISOString(),
        },
        reach("203.0.113.10"),
      );
      expect(received).toHaveLength(2);
      await sendSyslogTest(db, env, admin, reach("203.0.113.10"));
      expect(received).toHaveLength(3);
      // Private networks closed again: a collector that now resolves to
      // one is no longer sent to.
      await expect(
        sendSyslogTest(db, env, admin, reach("10.1.2.3")),
      ).rejects.toMatchObject({ code: "invalid_syslog_target" });
    });

    it("gives way to the environment's, and is forgotten when cleared", async () => {
      expect(
        await publicSyslog(db, { ...env, SYSLOG: collector }),
      ).toMatchObject({
        configured: true,
        source: "environment",
        host: collector.host,
        saved: true,
      });
      await clearSyslog(db, admin, "192.0.2.20");
      expect(await publicSyslog(db, env)).toEqual({
        configured: false,
        saved: false,
        updatedAt: null,
      });
      // Nothing named: the trail's events go nowhere.
      expect(
        await sendSignInToSyslog(db, env, {
          id: null,
          action: "account_locked",
          userId: null,
          actorId: null,
          method: null,
          detail: null,
          ip: null,
          occurredAt: new Date().toISOString(),
        }),
      ).toBe(false);
      await expect(sendSyslogTest(db, env, admin)).rejects.toMatchObject({
        code: "not_found",
      });
    });
  });

  it("carries the change trail's batches, which the trail then verifies against", async () => {
    received.length = 0;
    const author = (
      await db
        .insertInto("users")
        .values({ email: "trail-author@example.org", displayName: "Trail" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await pool.query(
      `insert into instance_settings (key, value, updated_by)
       values ('trailToCollector', 'true', $1)`,
      [author],
    );
    const ship = () =>
      shipTrail({
        db,
        key: env.AUTH_ENCRYPTION_KEY,
        env: { ...env, SYSLOG: collector },
      });
    const { rows } = await pool.query<{ id: string }>(
      "insert into audit_events (user_id, action) values ($1, 'update') returning id::text as id",
      [author],
    );
    const written = rows[0]?.id ?? "";
    const lines = () =>
      received.map((frame) => frame.slice(frame.indexOf(" ") + 1));
    // The whole trail goes; this event once no transaction of the cluster
    // open when it looked is still open.
    for (
      let tries = 0;
      tries < 100 && !lines().some((line) => line.includes(written));
      tries += 1
    ) {
      await ship();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(lines().some((line) => line.includes(written))).toBe(true);
    for (const line of lines()) {
      expect(line).toMatch(/^<133>1 \S+ \S+ tableurdb - trail - \{/);
    }
    const report = await verifyTrail(
      db,
      env.AUTH_ENCRYPTION_KEY,
      lines().join("\n"),
    );
    expect(report.findings).toEqual([]);
    expect(report.matched).toBe(report.events);
    expect(report.batches).toBe(received.length);
  });
});
