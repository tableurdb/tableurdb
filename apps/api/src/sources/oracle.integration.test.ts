/**
 * Oracle Free as an external source (ADRs 0024, 0047): thin-mode sign-in,
 * a dedicated account's view of another schema, verified TLS, and a bound
 * page read through the product path. The formulas, writes, and the rest
 * are in the conformance suite.
 *
 * The Free image has no TLS listener: a TLS front, as a proxy or a load
 * balancer would be, carries the link to it, with a certificate from a
 * test authority.
 */
import { indexAdvice } from "./index-advice.js";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { connect, type AddressInfo } from "node:net";
import {
  createServer,
  getCACertificates,
  setDefaultCACertificates,
  type Server,
} from "node:tls";
import {
  AppError,
  buildReadRows,
  type EngineAccess,
  type FilterGroup,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import oracledb from "oracledb";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { loadEngine } from "../data/engine.js";
import { readPage } from "../data/rows.js";
import { addColumn, insertBase } from "../data/schema-ops.js";
import { deleteRows, loadRowScope, updateRows } from "../services/rows.js";
import { createTestDatabase } from "../test-database.js";
import { issueAuthority, issueServer } from "../tls/certificate.js";
import { exposeTables, setTableWrites } from "./expose.js";
import { leaveMidRead } from "./left-reader.test-helpers.js";
import {
  setSourcePools,
  SourcePools,
  toOracle,
  wasRolledBack,
  type Run,
} from "./pools.js";
import { settledWithin, startRelay } from "./relay.test-helpers.js";
import { checkConnection, createSource } from "./sources.js";
import { oracleSkewedDefaults } from "./source-defaults.test-helpers.js";
import { introspectOracle } from "./oracle-schema.js";
import type { SourceConnection, SourceSettings } from "./types.js";

const LOCAL = ["localhost", "127.0.0.1"];
const settings: SourceSettings = {
  allows: (host) => LOCAL.includes(host),
  allowedHosts: LOCAL,
  allowPlaintext: true,
};
const verified: SourceSettings = { ...settings, allowPlaintext: false };

const SYSTEM_PASSWORD = "Tableurdb_Oracle_19";

/** A TLS front on 127.0.0.1 for the Oracle listener on `upstream`. */
async function tlsFront(
  upstream: number,
  identity: { key: string; cert: string },
): Promise<{ server: Server; port: number }> {
  const server = createServer(identity, (socket) => {
    const link = connect(upstream, "127.0.0.1");
    socket.pipe(link).pipe(socket);
    socket.on("error", () => link.destroy());
    link.on("error", () => socket.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, port: (server.address() as AddressInfo).port };
}

describe("Oracle sources", () => {
  let oracle: StartedTestContainer | undefined;
  let port = 0;
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin = "";
  let pools: SourcePools | undefined;
  const fronts: Server[] = [];
  const key = keyRing(randomBytes(32));

  beforeAll(async () => {
    oracle = await new GenericContainer("gvenzl/oracle-free:23-slim-faststart")
      .withEnvironment({
        ORACLE_PASSWORD: SYSTEM_PASSWORD,
        APP_USER: "sales",
        APP_USER_PASSWORD: "Sales_Owner_19",
      })
      .withExposedPorts(1521)
      .withWaitStrategy(Wait.forLogMessage(/DATABASE IS READY TO USE/i))
      .withStartupTimeout(600_000)
      .start();
    port = oracle.getMappedPort(1521);
    const connectString = `localhost:${String(port)}/FREEPDB1`;
    // The owner's tables, named as Oracle names them: in capitals.
    const owner = await oracledb.getConnection({
      user: "sales",
      password: "Sales_Owner_19",
      connectString,
    });
    for (const statement of [
      "create table customers (id number(10) primary key, name varchar2(120) not null, amount number(14,2), active number(1) default 1 not null check (active in (0, 1)), notes blob, shipped date)",
      "insert into customers (id, name, amount, active, shipped) values (1, 'Ada', 120.50, 1, timestamp '2026-11-07 15:30:00')",
      "insert into customers (id, name, amount, active, shipped) values (2, 'Bob', 10, 0, timestamp '2026-11-08 00:00:00')",
      "create table secrets (id number(10) primary key, code varchar2(20))",
      // One row an hour, from New Year's Day: 24 a day, by an index.
      "create table shipments (id number(10) primary key, shipped date not null)",
      "insert into shipments select level, date '2026-01-01' + (level - 1) / 24 from dual connect by level <= 20000",
      "create index shipments_shipped on shipments (shipped)",
      "begin dbms_stats.gather_table_stats('SALES', 'SHIPMENTS'); end;",
      // Keys whose values are close: a minute's seconds, a microsecond,
      // a seventh digit, and a day and time beside a number.
      "create table visits (at date primary key, note varchar2(20))",
      "insert into visits select timestamp '2026-01-10 08:00:00', 'first' from dual union all select timestamp '2026-01-10 08:00:30', 'second' from dual union all select timestamp '2026-01-10 08:59:59', 'third' from dual",
      "create table stamps (at timestamp(6) primary key, note varchar2(20))",
      "insert into stamps select timestamp '2026-01-10 08:00:00.000003', 'first' from dual union all select timestamp '2026-01-10 08:00:00.000004', 'second' from dual union all select timestamp '2026-01-10 08:00:01', 'third' from dual",
      "create table ratios (ratio binary_double primary key, note varchar2(20))",
      "insert into ratios select 1234567.25, 'first' from dual union all select 1234567.5, 'second' from dual union all select 1234567.75, 'third' from dual",
      "create table moments (id number(10), at date, note varchar2(20), primary key (id, at))",
      "insert into moments select 1, timestamp '2026-01-10 08:00:00', 'first' from dual union all select 1, timestamp '2026-01-10 08:00:30', 'second' from dual union all select 1, timestamp '2026-01-10 08:59:59', 'third' from dual",
      "create table papers (id number(10) primary key, title varchar2(20), doc json)",
      `insert into papers values (1, 'first', '{"b":1,"a":[true,null,"x"]}')`,
      "insert into papers values (2, 'second', null)",
      // A key asked for as the transaction commits, and not before.
      "create table orders (id number(10) primary key, customer number(10), constraint orders_customer foreign key (customer) references customers deferrable initially deferred)",
      "insert into orders values (1, 1)",
      // Rows named by a large text, and those that lead to them.
      "create table subjects (id number(10) primary key, title clob not null)",
      "insert into subjects values (1, 'Le Société des eaux')",
      "insert into subjects values (2, 'Bridges')",
      "create table letters (id number(10) primary key, code varchar2(20), subject number(10) references subjects)",
      "insert into letters values (1, 'L-1', 1)",
      "insert into letters values (2, 'L-2', 2)",
    ]) {
      await owner.execute(statement);
    }
    await owner.commit();
    await owner.close();
    // The dedicated account docs/sources.md asks for: what it may read
    // and change, granted column by column.
    const system = await oracledb.getConnection({
      user: "system",
      password: SYSTEM_PASSWORD,
      connectString,
    });
    for (const statement of [
      "create user grid identified by Grid_Reader_19",
      "grant create session to grid",
      "create user closed identified by Grid_Reader_19",
      // A server whose defaults are not the dialect's (sources/oracle.ts).
      oracleSkewedDefaults("grid"),
      "grant select on sales.customers to grid",
      "grant update (name, active) on sales.customers to grid",
      "grant select on sales.shipments to grid",
      "grant select, update, delete on sales.papers to grid",
      "grant select, update on sales.orders to grid",
      "grant select on sales.subjects to grid",
      "grant select on sales.letters to grid",
      ...["visits", "stamps", "ratios", "moments"].flatMap((name) => [
        `grant select on sales.${name} to grid`,
        `grant update (note) on sales.${name} to grid`,
      ]),
    ]) {
      await system.execute(statement);
    }
    await system.close();

    const control = await createTestDatabase("source_oracle");
    db = control.db;
    close = control.close;
    admin = (
      await db
        .insertInto("users")
        .values({
          email: "admin@example.com",
          displayName: "Admin",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await giveInstanceRole(db, admin, "administrator");
  }, 660_000);

  afterAll(async () => {
    for (const front of fronts) front.close();
    setSourcePools(undefined);
    await pools?.close();
    await close?.();
    await oracle?.stop();
  });

  const connection = (
    patch: Partial<SourceConnection> = {},
  ): SourceConnection => ({
    engine: "oracle",
    host: "localhost",
    port,
    database: "FREEPDB1",
    username: "grid",
    password: "Grid_Reader_19",
    tlsCa: null,
    allowPlaintext: false,
    queryTimeoutMs: 15_000,
    ...patch,
  });

  const outcome = (promise: Promise<unknown>) =>
    promise.then(
      () => "connected",
      (error: unknown) =>
        error instanceof AppError ? error.code : String(error),
    );

  it("signs in a dedicated account in thin mode, never an administrator", async () => {
    const checked = await checkConnection(settings, connection());
    expect(checked.serverVersion).toMatch(/^2\d\./);
    expect(
      await outcome(
        checkConnection(settings, connection({ password: "wrong" })),
      ),
    ).toBe("source_auth_failed");
    expect(
      await outcome(
        checkConnection(
          settings,
          connection({ username: "system", password: SYSTEM_PASSWORD }),
        ),
      ),
    ).toBe("source_admin_account");
    // SYS signs in as SYSDBA alone; an account the DBA lets open no session.
    expect(
      await outcome(
        checkConnection(
          settings,
          connection({ username: "sys", password: SYSTEM_PASSWORD }),
        ),
      ),
    ).toBe("source_admin_account");
    expect(
      await outcome(
        checkConnection(settings, connection({ username: "closed" })),
      ),
    ).toBe("source_auth_failed");
    expect(
      await outcome(
        checkConnection(settings, connection({ database: "FREEPDB1)(X=" })),
      ),
    ).toBe("source_unknown_database");
    // A closed port: the driver says neither this nor a name unknown.
    await expect(
      checkConnection(settings, connection({ port: 1 })),
    ).rejects.toMatchObject({
      code: "source_unreachable",
      detail: "ECONNREFUSED",
    });
    // A service its listener does not know.
    expect(
      await outcome(
        checkConnection(settings, connection({ database: "NOWHERE" })),
      ),
    ).toBe("source_unknown_database");
  });

  it("connects over verified TLS only, to the name its certificate gives", async () => {
    const authority = issueAuthority({
      commonName: "Test authority",
      names: ["127.0.0.1"],
    });
    const other = issueAuthority({
      commonName: "Another authority",
      names: ["127.0.0.1"],
    });
    const server = issueServer({
      names: ["127.0.0.1"],
      authority: {
        cert: authority.cert,
        key: createPrivateKey(authority.key),
        publicKey: new X509Certificate(authority.cert).publicKey,
        commonName: "Test authority",
      },
    });
    const identity = { key: server.key, cert: server.cert + authority.cert };
    const front = await tlsFront(port, identity);
    fronts.push(front.server);
    const through = (host: string, at: number, tlsCa: string | null) =>
      checkConnection(verified, connection({ host, port: at, tlsCa })).then(
        () => "connected",
        (error: unknown) =>
          error instanceof AppError
            ? [error.code, error.detail].filter(Boolean).join(" ")
            : String(error),
      );
    expect(await through("127.0.0.1", front.port, authority.cert)).toBe(
      "connected",
    );
    expect(await through("127.0.0.1", front.port, other.cert)).toMatch(
      /^source_tls_failed (SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_\w+)$/,
    );
    // The same front by a name its certificate does not give.
    expect(await through("localhost", front.port, authority.cert)).toBe(
      "source_tls_failed ERR_TLS_CERT_ALTNAME_INVALID",
    );
    // Without a pasted authority, the system's decide: they do not know
    // this one, then they do, and the name is checked all the same.
    expect(await through("127.0.0.1", front.port, null)).toMatch(
      /^source_tls_failed (SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_\w+)$/,
    );
    const system = getCACertificates("default");
    setDefaultCACertificates([...system, authority.cert]);
    try {
      expect(await through("127.0.0.1", front.port, null)).toBe("connected");
      expect(await through("localhost", front.port, null)).toBe(
        "source_tls_failed ERR_TLS_CERT_ALTNAME_INVALID",
      );
    } finally {
      setDefaultCACertificates(system);
    }
    // A listener in clear, with an authority or without: no plaintext.
    for (const tlsCa of [null, authority.cert]) {
      expect(await through("127.0.0.1", port, tlsCa)).toBe(
        "source_tls_unavailable",
      );
    }
  });

  it("lists what the account may read, and what it may change", async () => {
    const { tables } = await introspectOracle(connection(), {
      allowPlaintext: true,
    });
    expect(tables.map((table) => `${table.schema}.${table.name}`)).toEqual([
      "SALES.CUSTOMERS",
      "SALES.LETTERS",
      "SALES.MOMENTS",
      "SALES.ORDERS",
      "SALES.PAPERS",
      "SALES.RATIOS",
      "SALES.SHIPMENTS",
      "SALES.STAMPS",
      "SALES.SUBJECTS",
      "SALES.VISITS",
    ]);
    const [customers] = tables;
    expect(customers).toMatchObject({
      kind: "table",
      primaryKey: ["ID"],
      privileges: { insert: false, update: true, delete: false },
    });
    const columns = Object.fromEntries(
      (customers?.columns ?? []).map((column) => [column.name, column]),
    );
    expect(columns.AMOUNT?.field.fieldType).toBe("number");
    expect(columns.ACTIVE?.field.fieldType).toBe("boolean");
    expect(columns.SHIPPED?.field.fieldType).toBe("date");
    expect(columns.NOTES?.field).toEqual({ fieldType: "text", readOnly: true });
    expect(
      Object.values(columns)
        .filter((column) => column.canUpdate)
        .map((column) => column.name),
    ).toEqual(["NAME", "ACTIVE"]);
  }, 120_000);

  it("says of a column the database computes that it is read alone", async () => {
    const owner = await oracledb.getConnection({
      user: "sales",
      password: "Sales_Owner_19",
      connectString: `localhost:${String(port)}/FREEPDB1`,
    });
    try {
      await owner.execute(
        "create table priced (id number(10) primary key, net number(10,2), gross number(12,2) generated always as (net * 1.2) virtual)",
      );
      await owner.execute("grant select, insert, update on priced to grid");
      const { tables } = await introspectOracle(
        connection(),
        { allowPlaintext: true },
        { only: [{ schema: "SALES", name: "PRICED" }] },
      );
      const said = (tables[0]?.columns ?? []).map(
        ({ name, field, canInsert, canUpdate }) =>
          [name, field.readOnly, canInsert, canUpdate] as const,
      );
      expect(said).toContainEqual(["NET", false, true, true]);
      expect(said).toContainEqual(["GROSS", true, false, false]);
    } finally {
      await owner.execute("drop table if exists priced purge");
      await owner.close();
    }
  }, 120_000);

  it("reads the indexes that find a row by its key, and takes the one advised", async () => {
    const owner = await oracledb.getConnection({
      user: "sales",
      password: "Sales_Owner_19",
      connectString: `localhost:${String(port)}/FREEPDB1`,
    });
    const read = async () => {
      const { tables } = await introspectOracle(
        connection(),
        { allowPlaintext: true },
        { only: [{ schema: "SALES", name: "HOLDS" }] },
      );
      const [table] = tables;
      if (!table) throw new Error("no table");
      return {
        indexes: table.indexes.map((index) => index.join()).sort(),
        advice: indexAdvice(
          "oracle",
          { ...table, estimatedRows: null },
          { linked: () => true },
        ),
      };
    };
    try {
      for (const statement of [
        "create table holds (id number(10) primary key, a number(10) references customers (id), b number(10), c number(10), d varchar2(20), e number(10))",
        "create index holds_one on holds (b, lower(d))",
        "create index holds_unseen on holds (c) invisible",
        "create index holds_off on holds (e) unusable",
        "grant select on holds to grid",
      ]) {
        await owner.execute(statement);
      }
      const before = await read();
      expect(before.indexes).toEqual([
        expect.stringMatching(/^B,SYS_NC\d+\$$/),
        "ID",
      ]);
      expect(before.advice.map((one) => one.columns)).toEqual([["A"]]);
      const dba = await oracledb.getConnection({
        user: "system",
        password: SYSTEM_PASSWORD,
        connectString: `localhost:${String(port)}/FREEPDB1`,
      });
      try {
        // The driver takes a statement without its semicolon.
        await dba.execute(
          (before.advice[0]?.statement ?? "").replace(/;$/, ""),
        );
      } finally {
        await dba.close();
      }
      // Beside its table, whoever makes it.
      const made = await owner.execute(
        "select owner from all_indexes where index_name = 'IX_HOLDS_A'",
      );
      expect(made.rows).toEqual([["SALES"]]);
      const after = await read();
      expect(after.indexes).toContain("A");
      expect(after.advice).toEqual([]);
    } finally {
      await owner.execute("drop table if exists holds purge");
      await owner.close();
    }
  }, 120_000);

  it("names each row by its whole key, whatever its type, and writes the row it names", async () => {
    const deps = { db, key, settings };
    pools ??= new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: "Keys",
      ...connection(),
      connectionLimit: 3,
      timeZone: "UTC",
    });
    const base = await insertBase(db, admin, { name: "Keys" });
    const names = ["MOMENTS", "VISITS", "STAMPS", "RATIOS"];
    const { tableIds } = await exposeTables(deps, admin, {
      sourceId: source.id,
      baseId: base.id,
      tables: names.map((name) => ({ schema: "SALES", name })),
    });
    for (const [index, tableId] of tableIds.entries()) {
      const name = names[index] ?? "";
      await setTableWrites(deps, admin, {
        tableId,
        update: true,
        insert: false,
        delete: false,
      });
      const scope = await loadRowScope(
        db,
        {
          userId: admin,
          bindings: [{ role: "owner", scope: "base", scopeId: base.id }],
        },
        await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", tableId)
          .executeTakeFirstOrThrow(),
      );
      const note =
        scope.engine.table.columns.find(
          (column) => column.physical?.name === "NOTE",
        )?.name ?? "";
      const notes = async (spec: { rowIds?: string[]; after?: string }) =>
        (
          await readPage(
            db,
            scope.engine,
            { ...spec, limit: 10, timeZone: "UTC" },
            { total: false },
          )
        ).rows.map((row) => row[note]);
      const rows = (
        await readPage(
          db,
          scope.engine,
          { limit: 10, timeZone: "UTC" },
          { total: false },
        )
      ).rows;
      const ids = rows.map((row) => row.id);
      expect(
        rows.map((row) => row[note]),
        name,
      ).toEqual(["first", "second", "third"]);
      expect(new Set(ids).size, `${name}: ${ids.join(" | ")}`).toBe(3);
      for (const [at, id] of ids.entries()) {
        // Each id finds its own row, and a page after it the rows past it.
        expect(await notes({ rowIds: [id] }), name).toEqual([rows[at]?.[note]]);
        expect(await notes({ after: id }), name).toEqual(
          rows.slice(at + 1).map((row) => row[note]),
        );
      }
      await updateRows(
        {
          db,
          bus: { publish: () => Promise.resolve() } as never,
          log: () => undefined,
        },
        scope,
        [{ rowId: ids[1] ?? "", values: { [note]: "changed" } }],
        { source: "web" },
      );
      expect(await notes({}), name).toEqual(["first", "changed", "third"]);
    }
  });

  it("exposes a client's table and reads a bound page", async () => {
    const deps = { db, key, settings };
    pools = new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: "Sales",
      ...connection(),
      connectionLimit: 3,
      timeZone: "UTC",
    });
    const base = await insertBase(db, admin, { name: "Sales" });
    const {
      tableIds: [tableId = ""],
    } = await exposeTables(deps, admin, {
      sourceId: source.id,
      baseId: base.id,
      tables: [{ schema: "SALES", name: "CUSTOMERS" }],
    });
    const { engine } = await loadEngine(db, tableId, () => true);
    expect(engine.table.external).toMatchObject({ dialect: "oracle" });
    const field = (name: string) =>
      engine.table.columns.find((column) => column.physical?.name === name)
        ?.name ?? "";
    const page = await readPage(
      db,
      engine,
      {
        sort: [{ column: field("AMOUNT"), direction: "desc" }],
        limit: 10,
        timeZone: "UTC",
      },
      { total: true },
    );
    expect(page.total).toBe(2);
    expect(
      page.rows.map((row) => [
        row.id,
        row[field("NAME")],
        row[field("AMOUNT")],
        row[field("ACTIVE")],
      ]),
    ).toEqual([
      ["1", "Ada", "120.5", true],
      ["2", "Bob", "10", false],
    ]);
  }, 180_000);

  // Oracle found every row in the rule's own, once a formula read the value in
  // a row made of it.
  it("shows no formula what a rule hides of its field", async () => {
    const deps = { db, key, settings };
    const source = await createSource(deps, admin, {
      name: "Rules",
      ...connection(),
      connectionLimit: 3,
      timeZone: "UTC",
    });
    const base = await insertBase(db, admin, { name: "Rules" });
    const {
      tableIds: [tableId = ""],
    } = await exposeTables(deps, admin, {
      sourceId: source.id,
      baseId: base.id,
      tables: [{ schema: "SALES", name: "CUSTOMERS" }],
    });
    const made: Record<string, string> = {
      again: "{NAME}",
      split: 'ARRAY_JOIN(TEXT_SPLIT({NAME}, ","), ";")',
      unique: 'ARRAY_JOIN(ARRAY_UNIQUE(TEXT_SPLIT({NAME}, ",")), ";")',
      document: `JSON_EXTRACT(CONCAT('{"a":"', {NAME}, '"}'), "$.a")`,
    };
    const named = new Map<string, string>();
    for (const [label, formulaSource] of Object.entries(made)) {
      const { name } = await addColumn(db, admin, tableId, {
        label,
        fieldType: "formula",
        formulaSource,
      });
      named.set(label, name);
    }
    const { engine } = await loadEngine(db, tableId, () => true);
    const physical = (name: string) =>
      engine.table.columns.find((column) => column.physical?.name === name)
        ?.name ?? "";
    const [name, amount] = [physical("NAME"), physical("AMOUNT")];
    const read = (access: Partial<EngineAccess>, filter?: FilterGroup) =>
      readPage(
        db,
        {
          ...engine,
          access: {
            hidden: () => false,
            readOnly: () => false,
            rowFilter: () => undefined,
            ...access,
          },
        },
        {
          sort: [{ column: physical("ID"), direction: "asc" }],
          limit: 10,
          timeZone: "UTC",
          ...(filter ? { filter } : {}),
        },
        { total: true },
      );
    const told = ({ rows }: Awaited<ReturnType<typeof read>>) =>
      rows.map((row) =>
        [name, ...named.values()].map((column) => row[column] ?? null),
      );
    const all = (value: string | null) =>
      Array.from({ length: 1 + named.size }, () => value);
    expect(told(await read({}))).toEqual([all("Ada"), all("Bob")]);
    const shownOn: EngineAccess["shownOn"] = (_, column) =>
      column === name
        ? {
            conjunction: "and",
            conditions: [{ column: amount, op: "gt", value: "50" }],
          }
        : undefined;
    expect(told(await read({ shownOn }))).toEqual([all("Ada"), all(null)]);
    for (const column of named.values()) {
      const bob: FilterGroup = {
        conjunction: "and",
        conditions: [{ column, op: "is", value: "Bob" }],
      };
      expect((await read({}, bob)).total).toBe(1);
      expect((await read({ shownOn }, bob)).total).toBe(0);
    }
  }, 180_000);

  it("says a write undone that the database refused as it committed", async () => {
    const deps = { db, key, settings };
    const local = new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(local);
    try {
      const source = await createSource(deps, admin, {
        name: "Orders",
        ...connection(),
        connectionLimit: 2,
        timeZone: "UTC",
      });
      const refused = await local
        .write(source.id, (_, change) =>
          change({
            text: "update sales.orders set customer = 99 where id = 1",
            values: [],
          }),
        )
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: "source_value_reference" });
      expect(wasRolledBack(refused)).toBe(true);
      const kept = await local.write(source.id, (run) =>
        run({ text: "select customer from sales.orders", values: [] }),
      );
      expect(kept).toHaveLength(1);
      expect(Object.values(kept[0] ?? {}).map(Number)).toEqual([1]);
    } finally {
      await local.close();
      setSourcePools(pools);
    }
  }, 180_000);

  it("ends a read whose reader has left on the client's server", async () => {
    const local = new SourcePools({ db, key, settings, log: () => undefined });
    try {
      const { id } = await createSource({ db, key, settings }, admin, {
        name: "Left oracle",
        ...connection(),
        connectionLimit: 1,
        timeZone: "UTC",
      });
      // Asked in the connection itself, which a session asleep does not
      // read: a query at work does.
      const many = "(select level as n from dual connect by level <= 20000)";
      await leaveMidRead(
        local,
        id,
        `select count(*) as one from ${many} a, ${many} b, ${many} c where mod(a.n + b.n + c.n, 7) = 3`,
        { text: "select 1 as one from dual", values: [] },
      );
    } finally {
      await local.close();
    }
  }, 60_000);

  it("frees a read and a write whose server stops answering, at the source's limit", async () => {
    const relay = await startRelay({ host: "localhost", port });
    const local = new SourcePools({ db, key, settings, log: () => undefined });
    try {
      const { id } = await createSource({ db, key, settings }, admin, {
        name: "Frozen oracle",
        ...connection(),
        host: "127.0.0.1",
        port: relay.port,
        connectionLimit: 2,
        queryTimeoutMs: 1_000,
        timeZone: "UTC",
      });
      const one = { text: "select 1 as one from dual", values: [] };
      // Both connections open, each held until the other is, then nothing
      // comes back on them.
      let open = 0;
      const both = async (run: Run) => {
        await run(one);
        open += 1;
        await vi.waitFor(() => {
          expect(open).toBe(2);
        });
      };
      await Promise.all([local.read(id, both), local.read(id, both)]);
      expect(relay.reached()).toBe(2);
      relay.freeze();
      const frozenAt = Date.now();
      const ended = (work: Promise<unknown>) =>
        settledWithin(outcome(work), 20_000);
      expect(
        await Promise.all([
          ended(local.read(id, (run) => run(one))),
          ended(local.write(id, (run) => run(one))),
        ]),
      ).toEqual(["source_timeout", "source_timeout"]);
      expect(Date.now() - frozenAt).toBeLessThan(10_000);
      // Closed at once, with no goodbye that nobody would answer.
      await vi.waitFor(() => {
        expect(relay.reached()).toBe(0);
      });
      relay.thaw();
      expect(
        await settledWithin(
          local.read(id, (run) => run(one)),
          20_000,
        ),
      ).toEqual([{ ONE: "1" }]);
      // One left idle when the server goes silent holds no one who closes.
      relay.freeze();
      expect(await settledWithin(local.close(), 10_000)).not.toBe("hung");
    } finally {
      await relay.close();
      await local.close();
    }
  }, 90_000);

  it("searches rows whose link leads to one named by a large text", async () => {
    const deps = { db, key, settings };
    const local = new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(local);
    try {
      const source = await createSource(deps, admin, {
        name: "Letters",
        ...connection(),
        connectionLimit: 2,
        timeZone: "UTC",
      });
      const base = await insertBase(db, admin, { name: "Letters" });
      const { tableIds } = await exposeTables(deps, admin, {
        sourceId: source.id,
        baseId: base.id,
        tables: ["SUBJECTS", "LETTERS"].map((name) => ({
          schema: "SALES",
          name,
        })),
      });
      const { engine } = await loadEngine(db, tableIds[1] ?? "", () => true);
      const link = engine.table.columns.find(({ relation }) => relation);
      expect(engine.tables.get(tableIds[0] ?? "")?.primaryColumn).toBeTruthy();
      const read = async (search?: string) =>
        (
          await readPage(
            db,
            engine,
            { limit: 10, timeZone: "UTC", ...(search ? { search } : {}) },
            { total: false },
          )
        ).rows.map((row) => [row.id, row[link?.name ?? ""]]);
      expect(await read()).toEqual([
        ["1", [{ id: "1", label: "Le Société des eaux" }]],
        ["2", [{ id: "2", label: "Bridges" }]],
      ]);
      expect((await read("BRIDGES")).map(([id]) => id)).toEqual(["2"]);
      expect((await read("l-1")).map(([id]) => id)).toEqual(["1"]);
    } finally {
      setSourcePools(pools);
      await local.close();
    }
  }, 180_000);
  it("reads a document as its text, and says a right the DBA took back", async () => {
    const deps = { db, key, settings };
    const local = new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(local);
    try {
      const source = await createSource(deps, admin, {
        name: "Papers",
        ...connection(),
        connectionLimit: 2,
        timeZone: "UTC",
      });
      const base = await insertBase(db, admin, { name: "Papers" });
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, admin, {
        sourceId: source.id,
        baseId: base.id,
        tables: [{ schema: "SALES", name: "PAPERS" }],
      });
      await setTableWrites(deps, admin, {
        tableId,
        update: true,
        insert: false,
        delete: true,
      });
      const scope = await loadRowScope(
        db,
        {
          userId: admin,
          bindings: [{ role: "owner", scope: "base", scopeId: base.id }],
        },
        await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", tableId)
          .executeTakeFirstOrThrow(),
      );
      const named = (name: string) =>
        scope.engine.table.columns.find(
          (column) => column.physical?.name === name,
        )?.name ?? "";
      const read = async (filter?: FilterGroup) =>
        (
          await readPage(
            db,
            scope.engine,
            { limit: 10, timeZone: "UTC", ...(filter ? { filter } : {}) },
            { total: false },
          )
        ).rows.map((row) => row[named("DOC")] ?? null);
      const text = '{"b":1,"a":[true,null,"x"]}';
      expect(await read()).toEqual([text, null]);
      expect(
        await read({
          conjunction: "and",
          conditions: [{ column: named("DOC"), op: "contains", value: "NULL" }],
        }),
      ).toEqual([text]);

      const services = {
        db,
        bus: { publish: () => Promise.resolve() } as never,
        log: () => undefined,
      };
      const rename = () =>
        outcome(
          updateRows(
            services,
            scope,
            [{ rowId: "1", values: { [named("TITLE")]: "changed" } }],
            { source: "web" },
          ),
        );
      const remove = () =>
        outcome(deleteRows(services, scope, ["1"], { source: "web" }));
      const system = await oracledb.getConnection({
        user: "system",
        password: SYSTEM_PASSWORD,
        connectString: `localhost:${String(port)}/FREEPDB1`,
      });
      try {
        expect(await rename()).toBe("connected");
        await system.execute("revoke update, delete on sales.papers from grid");
        expect(await rename()).toBe("source_write_denied");
        expect(await remove()).toBe("source_write_denied");
        await system.execute("grant update on sales.papers to grid");
        await system.execute("revoke select on sales.papers from grid");
        expect(await outcome(read())).toBe("source_table_missing");
      } finally {
        await system.close();
      }
    } finally {
      await local.close();
      setSourcePools(pools);
    }
  }, 180_000);

  it("filters a DATE by its day, on the column's index", async () => {
    const deps = { db, key, settings };
    const local = new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(local);
    try {
      const source = await createSource(deps, admin, {
        name: "Shipping",
        ...connection(),
        connectionLimit: 2,
        timeZone: "UTC",
      });
      const base = await insertBase(db, admin, { name: "Shipping" });
      const {
        tableIds: [customersId = "", shipmentsId = ""],
      } = await exposeTables(deps, admin, {
        sourceId: source.id,
        baseId: base.id,
        tables: [
          { schema: "SALES", name: "CUSTOMERS" },
          { schema: "SALES", name: "SHIPMENTS" },
        ],
      });
      const { engine } = await loadEngine(db, customersId, () => true);
      const shipped =
        engine.table.columns.find(
          (column) => column.physical?.name === "SHIPPED",
        )?.name ?? "";
      const ids = async (
        op: "is" | "is_between" | "is_before" | "is_after",
        value: string | [string, string],
      ) =>
        (
          await readPage(
            db,
            engine,
            {
              filter: {
                conjunction: "and",
                conditions: [{ column: shipped, op, value }],
              },
              sort: [{ column: shipped, direction: "asc" }],
              limit: 10,
              timeZone: "UTC",
            },
            { total: false },
          )
        ).rows.map((row) => [row.id, row[shipped]]);
      // Ada shipped at 15:30 on the 7th, Bob at midnight on the 8th.
      expect(await ids("is", "2026-11-07")).toEqual([["1", "2026-11-07"]]);
      expect(await ids("is_between", ["2026-11-01", "2026-11-07"])).toEqual([
        ["1", "2026-11-07"],
      ]);
      expect(await ids("is_between", ["2026-11-08", "2026-11-08"])).toEqual([
        ["2", "2026-11-08"],
      ]);
      expect(await ids("is_before", "2026-11-08")).toEqual([
        ["1", "2026-11-07"],
      ]);
      expect(await ids("is_after", "2026-11-07")).toEqual([
        ["2", "2026-11-08"],
      ]);

      // The plan Oracle makes for a day of the 20,000 shipments.
      const shipments = (await loadEngine(db, shipmentsId, () => true)).engine;
      const day =
        shipments.table.columns.find(
          (column) => column.physical?.name === "SHIPPED",
        )?.name ?? "";
      const { text, values } = toOracle(
        buildReadRows(shipments, {
          filter: {
            conjunction: "and",
            conditions: [{ column: day, op: "is", value: "2026-06-01" }],
          },
          limit: 50,
          timeZone: "UTC",
        }),
      );
      const grid = await oracledb.getConnection({
        user: "grid",
        password: "Grid_Reader_19",
        connectString: `localhost:${String(port)}/FREEPDB1`,
      });
      try {
        await grid.execute(`explain plan for ${text}`, [...values]);
        const plan = await grid.execute<[string]>(
          "select plan_table_output from table(dbms_xplan.display())",
          [],
          { outFormat: oracledb.OUT_FORMAT_ARRAY },
        );
        const lines = (plan.rows ?? []).map(([line]) => line).join("\n");
        expect(lines).toContain("INDEX RANGE SCAN");
        expect(lines).toContain("SHIPMENTS_SHIPPED");
      } finally {
        await grid.close();
      }
    } finally {
      setSourcePools(pools);
      await local.close();
    }
  }, 180_000);
});
