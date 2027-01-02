/**
 * Client databases as Administration declares them, against a real
 * database and a client's on the suites' server: what a source is tried
 * and checked with, what the operator's list leaves of it, where its
 * tables show and how they are watched, refreshed and copied, and when it
 * may go. And what Administration answers about a source that is not
 * there.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { SourceInput } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { TRPCError } from "@trpc/server";
import type { FastifyReply, FastifyRequest } from "fastify";
import { sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import type { Env } from "../env.js";
import type { FileStore } from "../files/index.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { queueSync } from "../sources/sync.js";
import type { SourceSettings } from "../sources/types.js";
import { holdReading } from "../sources/watch.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode as code,
  signUpProved,
  TEST_IP,
  type TestBrowser,
} from "./caller.test-helpers.js";
import { describeTRPCError } from "./map-error.js";
import { appRouter } from "./router.js";

const suffix = randomBytes(6).toString("hex");

describe("a source that is not there", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const admin = browserFactory({ db: () => db, env, hub })();

  beforeAll(async () => {
    const created = await createTestDatabase("unknown_source");
    db = created.db;
    close = created.close;
    await admin.signUpFirst({
      email: `admin-${suffix}@example.org`,
      displayName: "Ada Admin",
      password: "correct horse battery staple",
    });
    await enrollTotp(admin);
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("is said unknown every time its tables are asked", async () => {
    // Three reads ran side by side and two of them failed on it: the first
    // to fail chose between a refusal and a fault of the server.
    const answers = new Set<string>();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const id = randomUUID();
      answers.add(await code(admin.call().admin.sources.tableListing({ id })));
    }
    expect([...answers]).toEqual(["unknown_source"]);
  });
});

describe("a client database, as Administration declares it", () => {
  const PASSWORD = "correct horse battery staple";
  const server = new URL(inject("adminUrl"));
  const host = server.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const database = `erp_${suffix}`;
  const reader = `erp_reader_${suffix}`;
  const allowed: SourceSettings = {
    allows: (asked) => asked === host,
    allowedHosts: [host],
    allowPlaintext: false,
  };
  const closed: SourceSettings = {
    allows: () => false,
    allowedHosts: [],
    allowPlaintext: false,
  };
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  /** The server's superuser, who makes the client's database. */
  let dba: pg.Client | undefined;
  /** The client's database, as its own administrator sees it. */
  let client: pg.Client | undefined;
  const browser = browserFactory({ db: () => db, env, hub });
  const admin = browser();
  /** An administrator who has not given the proof in this session. */
  const unproved = browser();
  const manager = browser();
  const auditor = browser();
  const person = browser();
  let managerId = "";
  let sourceId = "";
  let baseId = "";
  let orders = "";
  let notes = "";
  let native = "";

  /** Calls as `page` would, on an instance whose operator allows `sources`. */
  const callIn = (
    page: TestBrowser,
    sources: SourceSettings = allowed,
    bus = recordingBus().bus,
  ) =>
    appRouter.createCaller({
      db,
      bus,
      req: {
        cookies: page.jar,
        headers: {},
        ip: TEST_IP,
        log: page.log,
      } as unknown as FastifyRequest,
      res: {
        setCookie: (name: string, value: string) => {
          page.jar[name] = value;
        },
      } as unknown as FastifyReply,
      env,
      files: { driver: "disk" } as unknown as FileStore,
      hub,
      sources,
      tls: () => null,
    });
  const connection = (patch: Partial<SourceInput> = {}) => ({
    name: "ERP",
    engine: "postgres" as const,
    host,
    port: Number(server.port),
    database,
    username: reader,
    password: "readerpass",
    // The suites' server speaks no TLS.
    allowPlaintext: true,
    connectionLimit: 2,
    queryTimeoutMs: 15_000,
    timeZone: "UTC",
    ...patch,
  });
  const exposures = () =>
    callIn(admin).admin.sources.exposures({ id: sourceId });
  const prove = () => admin.call().admin.stepUp({ password: PASSWORD });
  const tableOf = (name: string) =>
    db
      .selectFrom("dataTables")
      .select("id")
      .where("sourceId", "=", sourceId)
      .where("externalName", "=", name)
      .executeTakeFirstOrThrow()
      .then((row) => row.id);
  /** When the queue runs a job next, by its key; undefined without one. */
  const runAt = async (key: string) =>
    (
      await sql<{ runAt: Date }>`
        select run_at from graphile_worker._private_jobs where key = ${key}
      `.execute(db)
    ).rows[0]?.runAt;
  const account = (who: string) => ({
    email: `${who}-${suffix}@example.org`,
    displayName: who,
    password: PASSWORD,
  });

  beforeAll(async () => {
    dba = new pg.Client({ connectionString: server.href });
    await dba.connect();
    await dba.query(`create role ${reader} login password 'readerpass'`);
    await dba.query(`create database ${database}`);
    client = new pg.Client({
      connectionString: Object.assign(new URL(server), {
        pathname: `/${database}`,
      }).href,
    });
    await client.connect();
    await client.query(
      [
        "create table orders (id int primary key, name text not null, updated_at timestamptz not null default now())",
        "create table notes (id int primary key, body text)",
        "create table payroll (id int primary key, amount numeric)",
        `grant select on orders, notes to ${reader}`,
      ].join("; "),
    );

    const created = await createTestDatabase("admin_sources");
    db = created.db;
    close = created.close;
    await admin.signUpFirst(account("admin"));
    await enrollTotp(admin);
    await prove();
    const unprovedId = await signUpProved(unproved, db, account("second"));
    await giveInstanceRole(db, unprovedId, "administrator");
    await enrollTotp(unproved);
    managerId = await signUpProved(manager, db, account("manager"));
    await giveInstanceRole(db, managerId, "source_manager");
    await enrollTotp(manager);
    const auditorId = await signUpProved(auditor, db, account("auditor"));
    await enrollTotp(auditor);
    await admin.call().admin.setAuditor({ userId: auditorId, auditor: true });
    await signUpProved(person, db, account("person"));

    sourceId = (await callIn(admin).admin.sources.create(connection())).id;
    baseId = (await admin.call().catalog.createBase({ name: "Sales" })).id;
    await callIn(admin).admin.sources.expose({
      sourceId,
      baseId,
      tables: [
        { schema: "public", name: "orders" },
        { schema: "public", name: "notes" },
      ],
    });
    orders = await tableOf("orders");
    notes = await tableOf("notes");
    native = (
      await admin.call().catalog.createTable({
        baseId,
        name: "Plans",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
    await client?.end();
    await dba?.query(`drop database if exists ${database} with (force)`);
    await dba?.query(`drop role if exists ${reader}`);
    await dba?.end();
  });

  it("says which hosts the operator allows, and what a narrower list would leave out of reach", async () => {
    expect(await callIn(admin).admin.sources.settings()).toEqual({
      allowedHosts: [host],
      allowPlaintext: false,
      impact: {
        sources: 1,
        blockedSources: 0,
        liveTables: 2,
        syncedTables: 0,
        hostedBases: 0,
        unreachableTables: 0,
        frozenTables: 0,
        unreachableBases: 0,
      },
    });
    expect(await callIn(admin, closed).admin.sources.settings()).toMatchObject({
      allowedHosts: [],
      impact: { sources: 1, blockedSources: 1, unreachableTables: 2 },
    });
  });

  it("tells where each exposed table shows, and how it is read", async () => {
    const shown = {
      "public.orders": [
        {
          baseId,
          tableId: orders,
          writes: { update: false, insert: false, delete: false },
          watch: null,
          sync: null,
          keyHeld: null,
        },
      ],
      "public.notes": [
        {
          baseId,
          tableId: notes,
          writes: { update: false, insert: false, delete: false },
          watch: null,
          sync: null,
          keyHeld: null,
        },
      ],
    };
    expect(await exposures()).toEqual(shown);
    // From TableurDB's own database: an auditor reads it as well.
    expect(
      await callIn(auditor).admin.sources.exposures({ id: sourceId }),
    ).toEqual(shown);
    expect(
      await callIn(admin).admin.sources.exposures({ id: randomUUID() }),
    ).toEqual({});
  });

  it("signs in as a source would and says the server's version, keeping nothing", async () => {
    const before = await callIn(admin).admin.sources.list();
    const trial = connection({ name: "Trial" });
    expect(await callIn(admin).admin.sources.test(trial)).toEqual({
      serverVersion: expect.stringMatching(/^18\./),
    });
    // Without TLS, for whoever may save it so; with it, for both.
    expect(await code(callIn(manager).admin.sources.test(trial))).toBe(
      "access_denied",
    );
    expect(
      await code(
        callIn(manager).admin.sources.test({ ...trial, allowPlaintext: false }),
      ),
    ).toBe("source_tls_unavailable");
    expect(await callIn(admin).admin.sources.list()).toEqual(before);
  });

  it("says why a connection is refused", async () => {
    const tried = (
      patch: Partial<SourceInput>,
      sources: SourceSettings = allowed,
    ) => code(callIn(admin, sources).admin.sources.test(connection(patch)));
    expect(await tried({ password: "wrong" })).toBe("source_auth_failed");
    expect(await tried({ database: `missing_${suffix}` })).toBe(
      "source_unknown_database",
    );
    expect(await tried({ allowPlaintext: false })).toBe(
      "source_tls_unavailable",
    );
    expect(
      await tried({
        username: decodeURIComponent(server.username),
        password: decodeURIComponent(server.password),
      }),
    ).toBe("source_admin_account");
    expect(await tried({}, closed)).toBe("source_host_not_allowed");
    expect(await tried({ port: 0 })).toBe("BAD_REQUEST");
    // A text that is no certificate, then one cut on its way.
    const pem = (body: string) =>
      `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;
    for (const tlsCa of ["not a certificate", pem("MIIB")]) {
      const refused: unknown = await callIn(admin, allowed)
        .admin.sources.test(connection({ allowPlaintext: false, tlsCa }))
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(TRPCError);
      expect(describeTRPCError(refused as TRPCError).code).toBe(
        "invalid_certificate",
      );
    }
  });

  it("connects to a declared source again and notes when", async () => {
    const checkedAt = async () =>
      (await callIn(admin).admin.sources.list()).find(
        (source) => source.id === sourceId,
      )?.checkedAt;
    const before = await checkedAt();
    expect(await callIn(manager).admin.sources.check({ id: sourceId })).toEqual(
      {
        serverVersion: expect.stringMatching(/^18\./),
        replicaServerVersion: null,
      },
    );
    expect((await checkedAt())?.getTime()).toBeGreaterThan(
      before?.getTime() ?? Number.POSITIVE_INFINITY,
    );
  });

  it("tries a change to a declared source before it is saved, with the password kept", async () => {
    const before = await callIn(admin).admin.sources.list();
    const tried = (change: Partial<SourceInput>, page = admin) =>
      code(callIn(page).admin.sources.testChange({ id: sourceId, ...change }));
    expect(
      await callIn(admin).admin.sources.testChange({
        id: sourceId,
        timeZone: "Europe/Paris",
      }),
    ).toEqual({ serverVersion: expect.stringMatching(/^18\./) });
    expect(await tried({ database: `missing_${suffix}` })).toBe(
      "source_unknown_database",
    );
    expect(await tried({ password: "wrong" })).toBe("source_auth_failed");
    // The password kept goes only where it was given for.
    expect(await tried({ port: 1 })).toBe("source_password_required");
    expect(await tried({}, unproved)).toBe("step_up_required");
    // One saved without TLS is tried so by whoever manages sources.
    await manager.call().admin.stepUp({ password: PASSWORD });
    expect(await tried({ allowPlaintext: true }, manager)).toBe("ok");
    expect(await callIn(admin).admin.sources.list()).toEqual(before);
  });

  it("tells at once a password changed at the client, or a host taken off the list", async () => {
    await dba?.query(`alter role ${reader} password 'changed'`);
    try {
      expect(
        await code(callIn(admin).admin.sources.check({ id: sourceId })),
      ).toBe("source_auth_failed");
    } finally {
      await dba?.query(`alter role ${reader} password 'readerpass'`);
    }
    expect(
      await code(callIn(admin, closed).admin.sources.check({ id: sourceId })),
    ).toBe("source_host_not_allowed");
    expect(
      await code(callIn(admin).admin.sources.check({ id: randomUUID() })),
    ).toBe("unknown_source");
  });

  it("watches a table by a column that tells its changes, and stops", async () => {
    await prove();
    expect(
      await callIn(admin).admin.sources.setWatch({
        tableId: orders,
        method: "column",
        column: "updated_at",
        intervalSeconds: 60,
      }),
    ).toEqual({ ok: true });
    expect((await exposures())["public.orders"]?.[0]?.watch).toMatchObject({
      method: "column",
      column: "updated_at",
      intervalSeconds: 60,
      errorCode: null,
    });
    expect(await runAt(`external_watch:${orders}`)).toBeInstanceOf(Date);
    await callIn(admin).admin.sources.setWatch({
      tableId: orders,
      method: null,
      intervalSeconds: 60,
    });
    expect((await exposures())["public.orders"]?.[0]?.watch).toBeNull();
  });

  it("keeps what two administrators set of a table's watch and copy at once", async () => {
    await prove();
    const { setSync, setWatch } = callIn(admin).admin.sources;
    const shown = async () => (await exposures())["public.orders"]?.[0];

    // One changes how often while the other changes what tells.
    await setWatch({
      tableId: orders,
      method: "column",
      column: "updated_at",
      intervalSeconds: 60,
    });
    await setWatch({ tableId: orders, intervalSeconds: 120 });
    await setWatch({ tableId: orders, method: "column", column: "updated_at" });
    expect((await shown())?.watch).toMatchObject({
      method: "column",
      column: "updated_at",
      intervalSeconds: 120,
    });
    // Stopped meanwhile, it is not watched again by a new pace.
    await setWatch({ tableId: orders, method: null });
    expect(await code(setWatch({ tableId: orders, intervalSeconds: 30 }))).toBe(
      "saved_meanwhile",
    );
    expect((await shown())?.watch).toBeNull();

    await setSync({ tableId: orders, opened: "live" });
    expect((await shown())?.sync).toMatchObject({
      intervalMinutes: 15,
      syncMode: "full",
      fullEvery: 24,
    });
    const change = (part: object) =>
      setSync({ tableId: orders, opened: "copy", ...part });
    await change({ syncMode: "incremental", changeColumn: "updated_at" });
    // The second waits for the first, and goes on from what it left.
    let second: Promise<unknown> | undefined;
    await withAudit(db, { userId: managerId, source: "web" }, async (tx) => {
      await holdReading(tx, orders);
      await tx
        .updateTable("externalSyncs")
        .set({ intervalMinutes: 45 })
        .where("tableId", "=", orders)
        .execute();
      second = change({ fullEvery: 6 });
      await vi.waitFor(async () => {
        const { rows } = await sql`
          select 1 from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
        `.execute(db);
        expect(rows).toHaveLength(1);
      });
    });
    await second;
    // Asked for where there is one already, a copy stays as it is set.
    await setSync({ tableId: orders, opened: "live" });
    expect((await shown())?.sync).toMatchObject({
      intervalMinutes: 45,
      syncMode: "incremental",
      changeColumn: "updated_at",
      fullEvery: 6,
    });
    expect(await code(change({ changeColumn: "name" }))).toBe(
      "source_watch_column",
    );
    await change({ syncMode: "full" });
    expect((await shown())?.sync).toMatchObject({
      intervalMinutes: 45,
      syncMode: "full",
      changeColumn: null,
    });
    // Put back live meanwhile, it is not copied again by a new pace.
    await change({ intervalMinutes: null });
    expect(await code(change({ intervalMinutes: 30 }))).toBe("saved_meanwhile");
    expect((await shown())?.sync).toBeNull();
  });

  it("refuses a column that tells no change, a way the engine lacks, and a table that is not a client's", async () => {
    await prove();
    const watch = (
      tableId: string,
      method: "column" | "change_tracking",
      column?: string,
    ) =>
      code(
        callIn(admin).admin.sources.setWatch({
          tableId,
          method,
          ...(column === undefined ? {} : { column }),
          intervalSeconds: 60,
        }),
      );
    expect(await watch(orders, "column", "name")).toBe("source_watch_column");
    expect(await watch(orders, "column", "missing")).toBe(
      "source_watch_column",
    );
    expect(await watch(orders, "change_tracking")).toBe(
      "source_watch_unavailable",
    );
    expect(await watch(native, "column", "title")).toBe("unknown_table");
    expect(
      await code(
        callIn(admin).admin.sources.setWatch({
          tableId: orders,
          method: "column",
          column: "updated_at",
          intervalSeconds: 1,
        }),
      ),
    ).toBe("BAD_REQUEST");
    expect((await exposures())["public.orders"]?.[0]?.watch).toBeNull();
  });

  it("brings an exposed table in line with what its DBA added and dropped", async () => {
    const field = () =>
      db
        .selectFrom("dataColumns")
        .select(["label", "deletedAt"])
        .where("tableId", "=", orders)
        .where("physicalName", "=", "due")
        .executeTakeFirst();
    await client?.query("alter table orders add column due date");
    expect(
      await callIn(admin).admin.sources.refreshTable({ tableId: orders }),
    ).toMatchObject({ baseId, added: ["due"], changed: [], removed: [] });
    const added = await field();
    expect(added?.deletedAt).toBeNull();
    await client?.query("alter table orders drop column due");
    expect(
      await callIn(admin).admin.sources.refreshTable({ tableId: orders }),
    ).toMatchObject({
      baseId,
      added: [],
      changed: [],
      removed: [added?.label],
    });
    expect((await field())?.deletedAt).toBeInstanceOf(Date);
    expect(
      await callIn(admin).admin.sources.refreshTable({ tableId: orders }),
    ).toEqual({
      baseId,
      added: [],
      changed: [],
      removed: [],
      unlinked: [],
      key: null,
    });
  });

  it("has the open pages read their rows again once their table takes another key", async () => {
    const { bus, published } = recordingBus();
    const refreshed = async () => {
      published.length = 0;
      await callIn(admin, allowed, bus).admin.sources.refreshTable({
        tableId: orders,
      });
      return published.flatMap(({ channel, message }) =>
        channel.includes(orders) ? [message] : [],
      );
    };
    expect(await refreshed()).toEqual([]);
    await client?.query(
      `alter table orders add column ref int generated always as identity;
       alter table orders drop constraint orders_pkey cascade;
       alter table orders add primary key (ref)`,
    );
    expect(await refreshed()).toEqual([
      { type: "rows", channel: orders, op: "refresh", rowIds: [] },
    ]);
  });

  it("refuses a table the source's account no longer reads, and one that is not a client's", async () => {
    await client?.query(`revoke select on notes from ${reader}`);
    try {
      expect(
        await code(
          callIn(admin).admin.sources.refreshTable({ tableId: notes }),
        ),
      ).toBe("source_table_missing");
    } finally {
      await client?.query(`grant select on notes to ${reader}`);
    }
    for (const tableId of [native, randomUUID()]) {
      expect(
        await code(callIn(admin).admin.sources.refreshTable({ tableId })),
      ).toBe("unknown_table");
    }
  });

  it("names the index a link lacks, once both its tables are read live", async () => {
    await client?.query(
      [
        "create table teams (id int primary key, name text unique, unique (id, name))",
        // Two keys that are no links: to a column that is not the team's
        // primary key, and of two columns.
        "create table members (id int primary key, team_id int references teams (id), team_name text references teams (name), foreign key (team_id, team_name) references teams (id, name))",
        "insert into teams select g, 'Team ' || g from generate_series(1, 10) g",
        "insert into members select g, 1 + g % 10 from generate_series(1, 2000) g",
        "analyze teams, members",
        `grant select on teams, members to ${reader}`,
      ].join("; "),
    );
    const { id: teamsBase } = await admin
      .call()
      .catalog.createBase({ name: "Teams" });
    const expose = (...names: string[]) =>
      callIn(admin).admin.sources.expose({
        sourceId,
        baseId: teamsBase,
        tables: names.map((name) => ({ schema: "public", name })),
      });
    const advice = async () =>
      (
        await callIn(admin).admin.sources.tableListing({
          id: sourceId,
          search: "members",
        })
      ).tables.map((table) => table.indexAdvice);

    expect(await advice()).toEqual([[]]);
    await expose("members");
    // Its key leads to a table that is not shown: it is no link yet.
    expect(await advice()).toEqual([[]]);
    await expose("teams");
    const [asked] = await advice();
    expect(asked).toMatchObject([{ columns: ["team_id"] }]);

    // A copy is read in TableurDB, by its own indexes.
    const members = await tableOf("members");
    await callIn(admin).admin.sources.setSync({
      tableId: members,
      intervalMinutes: 60,
    });
    expect(await advice()).toEqual([[]]);
    await callIn(admin).admin.sources.setSync({
      tableId: members,
      intervalMinutes: null,
    });
    expect(await advice()).toEqual([asked]);

    await client?.query(asked?.[0]?.statement ?? "");
    expect(await advice()).toEqual([[]]);
  });

  it("names the indexes the views of a table read live sort without", async () => {
    await client?.query(
      [
        "create table parcels (id int primary key, sent date not null, weight int not null, seen date)",
        "insert into parcels select g, date '2026-01-01' + g % 300, g % 50, null from generate_series(1, 12000) g",
        "analyze parcels",
        `grant select on parcels to ${reader}`,
      ].join("; "),
    );
    const { id: parcelsBase } = await admin
      .call()
      .catalog.createBase({ name: "Parcels" });
    await callIn(admin).admin.sources.expose({
      sourceId,
      baseId: parcelsBase,
      tables: [{ schema: "public", name: "parcels" }],
    });
    const parcels = await tableOf("parcels");
    const fields = await db
      .selectFrom("dataColumns")
      .select(["name", "physicalName"])
      .where("tableId", "=", parcels)
      .execute();
    const view = async (name: string, ...sorts: string[]) =>
      (
        await admin.call().catalog.createView({
          tableId: parcels,
          name,
          viewType: "grid",
          config: {
            sort: sorts.map((stored) => ({
              column:
                fields.find((field) => field.physicalName === stored)?.name ??
                "",
              direction: "desc",
            })),
          },
        })
      ).id;
    const advice = async () =>
      (
        await callIn(admin).admin.sources.tableListing({
          id: sourceId,
          search: "parcels",
        })
      ).tables.flatMap((table) =>
        table.indexAdvice.map(({ serves, columns }) => [serves, ...columns]),
      );
    expect(await advice()).toEqual([]);

    // One by a field that may be empty: no index gives that order.
    await view("Seen", "seen");
    expect(await advice()).toEqual([]);
    const heavy = await view("Heavy", "weight");
    await view("Last", "sent");
    await view("Last ones", "sent");
    // What most views sort by comes first.
    expect(await advice()).toEqual([
      ["sort", "sent"],
      ["sort", "weight"],
    ]);
    await admin.call().catalog.deleteView({ viewId: heavy });
    expect(await advice()).toEqual([["sort", "sent"]]);

    await callIn(admin).admin.sources.setSync({
      tableId: parcels,
      intervalMinutes: 60,
    });
    expect(await advice()).toEqual([]);
  });

  it("brings a copied table's next refresh to now", async () => {
    await prove();
    await callIn(admin).admin.sources.setSync({
      tableId: orders,
      intervalMinutes: 60,
    });
    // As a refresh that ran plans the next one.
    await queueSync(db, orders, 3_600);
    const key = `external_sync:${orders}`;
    expect((await runAt(key))?.getTime()).toBeGreaterThan(
      Date.now() + 50 * 60_000,
    );
    expect(
      await callIn(admin).admin.sources.syncNow({ tableId: orders }),
    ).toEqual({ ok: true });
    expect((await runAt(key))?.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await exposures())["public.orders"]?.[0]?.sync).toMatchObject({
      intervalMinutes: 60,
      syncMode: "full",
    });
  });

  it("has no refresh to bring forward for a table read live, and watches none read from a copy", async () => {
    for (const tableId of [notes, native, randomUUID()]) {
      expect(await code(callIn(admin).admin.sources.syncNow({ tableId }))).toBe(
        "unknown_table",
      );
    }
    await prove();
    expect(
      await code(
        callIn(admin).admin.sources.setWatch({
          tableId: orders,
          method: "column",
          column: "updated_at",
          intervalSeconds: 60,
        }),
      ),
    ).toBe("external_table_synced");
  });

  it("takes a source that nothing uses off the list", async () => {
    await prove();
    const spare = await callIn(admin).admin.sources.create(
      connection({ name: "Spare" }),
    );
    expect(await callIn(admin).admin.sources.delete({ id: spare.id })).toEqual({
      ok: true,
    });
    expect(
      (await callIn(admin).admin.sources.list()).map((source) => source.name),
    ).toEqual(["ERP"]);
  });

  it("keeps a source whose tables are exposed, and one that is not there is said so", async () => {
    await prove();
    expect(
      await code(callIn(admin).admin.sources.delete({ id: sourceId })),
    ).toBe("source_in_use");
    expect(
      await code(callIn(admin).admin.sources.delete({ id: randomUUID() })),
    ).toBe("unknown_source");
    expect(
      (await callIn(admin).admin.sources.list()).map((source) => source.id),
    ).toEqual([sourceId]);
  });

  it("asks an administrator for the proof before a source goes or a table is watched", async () => {
    expect(
      await code(callIn(unproved).admin.sources.delete({ id: sourceId })),
    ).toBe("step_up_required");
    expect(
      await code(
        callIn(unproved).admin.sources.setWatch({
          tableId: notes,
          method: "column",
          column: "id",
          intervalSeconds: 60,
        }),
      ),
    ).toBe("step_up_required");
  });

  it("is refused to whoever does not manage sources", async () => {
    const reads = (page: TestBrowser) => [
      () => callIn(page).admin.sources.settings(),
      () => callIn(page).admin.sources.exposures({ id: sourceId }),
    ];
    const changes = (page: TestBrowser) => [
      () => callIn(page).admin.sources.test(connection({ name: "Trial" })),
      () => callIn(page).admin.sources.check({ id: sourceId }),
      () => callIn(page).admin.sources.testChange({ id: sourceId }),
      () => callIn(page).admin.sources.refreshTable({ tableId: orders }),
      () =>
        callIn(page).admin.sources.setWatch({
          tableId: notes,
          method: null,
          intervalSeconds: 60,
        }),
      () => callIn(page).admin.sources.syncNow({ tableId: orders }),
      () => callIn(page).admin.sources.delete({ id: sourceId }),
    ];
    for (const call of [...reads(person), ...changes(person)]) {
      expect(await code(call())).toBe("access_denied");
    }
    // An auditor reads; whatever reaches the client's database, or changes
    // what is declared, is not theirs.
    for (const call of reads(auditor)) {
      expect(await code(call())).toBe("ok");
    }
    for (const call of changes(auditor)) {
      expect(await code(call())).toBe("access_denied");
    }
    expect(
      (await callIn(admin).admin.sources.list()).map((source) => source.id),
    ).toEqual([sourceId]);
  });
});
