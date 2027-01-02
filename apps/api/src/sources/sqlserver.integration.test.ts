/**
 * Declaring a SQL Server source over verified TLS, against a server that
 * forces encryption with a self-signed certificate the test pastes as an
 * administrator would, and reading what its dedicated account may see.
 */
import { indexAdvice } from "./index-advice.js";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { randomBytes } from "node:crypto";
import { AppError, type CellValue, type FilterGroup } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import { keyRing } from "../auth/key-ring.js";
import { readerEngine } from "../data/acl.js";
import { loadEngine } from "../data/engine.js";
import { aggregateRows, readPage } from "../data/rows.js";
import { addColumn, insertBase } from "../data/schema-ops.js";
import { loadBindings } from "../auth/access.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import {
  createRows,
  deleteRows,
  loadRowScope,
  updateRows,
} from "../services/rows.js";
import { createTestDatabase } from "../test-database.js";
import { exposeTables, setTableWrites } from "./expose.js";
import { attachHome } from "./host-table.js";
import { exerciseHostedBase } from "./host-table.test-helpers.js";
import { leaveMidRead } from "./left-reader.test-helpers.js";
import { setSourcePools, SourcePools } from "./pools.js";
import { checkConnection, createSource } from "./sources.js";
import { introspectSqlServer } from "./sqlserver-schema.js";
import type { SourceConnection, SourceSettings } from "./types.js";

const settings: SourceSettings = {
  allows: (host) => host === "localhost" || host === "127.0.0.1",
  allowedHosts: ["localhost", "127.0.0.1"],
  allowPlaintext: false,
};

const SA_PASSWORD = "Admin!Passw0rd-2026";
const READER_PASSWORD = "Reader!Passw0rd-2026";

const SETUP = [
  "create database erp",
  "go",
  "use erp",
  `create login reader with password = '${READER_PASSWORD}', check_policy = off`,
  "create user reader for login reader",
  "create table customers (id int identity primary key, name nvarchar(120) not null, active bit not null default 1, guid uniqueidentifier default newid())",
  "create table invoices (id bigint primary key, customer_id int references customers(id), amount decimal(14,2), status nvarchar(20) not null default 'draft', issued date, sent_at datetime2(3), note nvarchar(max))",
  "exec sp_addextendedproperty 'MS_Description', 'Invoices sent to customers', 'SCHEMA', 'dbo', 'TABLE', 'invoices'",
  "go",
  "create view unpaid as select id, amount from invoices where status <> 'paid'",
  "go",
  "create table salaries (id int primary key, amount decimal(10,2))",
  "create table lines (invoice_id bigint, line_no int, label nvarchar(50), primary key (invoice_id, line_no))",
  "insert into lines values (1001, 1, N'Design'), (1001, 2, N'Build')",
  "grant select on lines to reader",
  "insert into customers (name) values ('Ada'), ('Bob')",
  "insert into invoices values (1001, 1, 120.50, 'paid', '2026-01-10', null, null), (1002, 1, 999999999999.99, 'sent', '2026-02-01', '2026-01-10 09:30:00.250', N'Long text')",
  "grant select on customers to reader",
  "grant select on invoices to reader",
  "grant select on unpaid to reader",
  "grant update (status) on invoices to reader",
  // Keys whose values are close: a minute's seconds, a fourth decimal, a
  // seventh digit.
  "create table visits (at datetime primary key, note nvarchar(20))",
  "insert into visits values ('2026-01-10T08:00:00.000', N'first'), ('2026-01-10T08:00:30.003', N'second'), ('2026-01-10T08:59:59.997', N'third')",
  "create table prices (price money primary key, note nvarchar(20))",
  "insert into prices values (1.2345, N'first'), (1.2346, N'second'), (1.2347, N'third')",
  "create table ratios (ratio float primary key, note nvarchar(20))",
  "insert into ratios values (1234567.25, N'first'), (1234567.5, N'second'), (1234567.75, N'third')",
  "create table moments (id int, at datetime, note nvarchar(20), primary key (id, at))",
  "insert into moments values (1, '2026-01-10T08:00:00.000', N'first'), (1, '2026-01-10T08:00:30.003', N'second'), (1, '2026-01-10T08:59:59.997', N'third')",
  "grant select, update (note) on visits to reader",
  "grant select, update (note) on moments to reader",
  // Two people's rows, half a minute apart.
  "create table slots (at datetime primary key, holder nvarchar(20), note nvarchar(20))",
  "insert into slots values ('2026-01-10T08:00:00.000', N'them', N'theirs'), ('2026-01-10T08:00:30.003', N'me', N'mine')",
  "grant select, update (note) on slots to reader",
  "grant select, update (note) on prices to reader",
  "grant select, update (note) on ratios to reader",
  // Floats a rule shows on some rows only.
  "create table pays (id int primary key, holder nvarchar(20), pay float, bonus real)",
  "insert into pays values (1, N'me', 41000.5, 1.5), (2, N'them', 123456.75, 9.5)",
  "grant select on pays to reader",
  // Labels a rule takes by their start, one with a bracket.
  "create table codes (id int primary key, label nvarchar(40))",
  "insert into codes values (1, N'[PUB] report'), (2, N'PUB notes'), (3, N'Budget'), (4, N'Unit')",
  "grant select on codes to reader",
  // Names SQL Server reads as identifiers when they are not quoted: a
  // quote, a bracket, and a name in brackets beside the bare one, which
  // alone may be changed.
  'create table marks (id int primary key, [q"uote] nvarchar(20), [b]]racket] nvarchar(20), [[sq]]] nvarchar(20), sq nvarchar(20))',
  "insert into marks values (1, N'quoted', N'bracketed', N'in brackets', N'bare')",
  "grant select on marks to reader",
  "grant update ([b]]racket], sq) on marks to reader",
].join("\n");

describe("SQL Server sources", () => {
  let server: StartedTestContainer | undefined;
  let certificate = "";
  let port = 0;
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin = "";
  let pools: SourcePools | undefined;
  const key = keyRing(randomBytes(32));

  beforeAll(async () => {
    server = await new GenericContainer(
      "mcr.microsoft.com/mssql/server:2022-latest",
    )
      .withEnvironment({ ACCEPT_EULA: "Y", MSSQL_SA_PASSWORD: SA_PASSWORD })
      .withExposedPorts(1433)
      .withEntrypoint(["bash", "-c"])
      .withCommand([
        [
          "openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost",
          "-addext subjectAltName=DNS:localhost,IP:127.0.0.1",
          "-keyout /var/opt/mssql/server.key -out /var/opt/mssql/server.crt 2>/dev/null",
          "&& chmod 600 /var/opt/mssql/server.key",
          "&& printf '[network]\\ntlscert = /var/opt/mssql/server.crt\\ntlskey = /var/opt/mssql/server.key\\ntlsprotocols = 1.2\\nforceencryption = 1\\n' > /var/opt/mssql/mssql.conf",
          "&& exec /opt/mssql/bin/sqlservr",
        ].join(" "),
      ])
      .withWaitStrategy(
        Wait.forLogMessage(/SQL Server is now ready for client connections/),
      )
      .withStartupTimeout(240_000)
      .start();
    port = server.getMappedPort(1433);
    certificate = (await server.exec(["cat", "/var/opt/mssql/server.crt"]))
      .output;
    await server.exec([
      "bash",
      "-c",
      `cat > /tmp/setup.sql <<'SQL'\n${SETUP}\nSQL`,
    ]);
    const sqlcmd = (...args: string[]) =>
      server?.exec([
        "/opt/mssql-tools18/bin/sqlcmd",
        "-S",
        "localhost",
        "-U",
        "sa",
        "-P",
        SA_PASSWORD,
        "-C",
        "-b",
        ...args,
      ]);
    // "Ready" comes before the server finishes its own scripts: sa may be
    // refused for a few seconds more.
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if ((await sqlcmd("-Q", "select 1"))?.exitCode === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    const created = await sqlcmd("-i", "/tmp/setup.sql");
    expect(created?.exitCode, created?.output).toBe(0);
    const control = await createTestDatabase("source_sqlserver");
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
  }, 300_000);

  afterAll(async () => {
    setSourcePools(undefined);
    await pools?.close();
    await close?.();
    await server?.stop();
  });

  const connection = (patch: Partial<SourceConnection> = {}) => ({
    engine: "sqlserver" as const,
    host: "localhost",
    port,
    database: "erp",
    username: "reader",
    password: READER_PASSWORD,
    tlsCa: certificate,
    allowPlaintext: false,
    queryTimeoutMs: 15_000,
    ...patch,
  });

  /**
   * The server's `dbo.<table>` exposed in a base of its own, and a person
   * given `role` on it alone: the one a rule of the table then narrows.
   */
  async function exposedTo(
    table: string,
    role: "editor" | "reader",
  ): Promise<{ tableId: string; baseId: string; userId: string }> {
    const deps = { db, key, settings };
    pools ??= new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: `${table} sqlserver`,
      ...connection(),
      connectionLimit: 3,
      timeZone: "UTC",
    });
    const base = await insertBase(db, admin, { name: table });
    const {
      tableIds: [tableId = ""],
    } = await exposeTables(deps, admin, {
      sourceId: source.id,
      baseId: base.id,
      tables: [{ schema: "dbo", name: table }],
    });
    const userId = (
      await db
        .insertInto("users")
        .values({ email: `${table}@example.com`, displayName: table })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await giveOnTableOnly(db, admin, tableId, userId, role);
    return { tableId, baseId: base.id, userId };
  }

  it("signs in a dedicated account over verified TLS", async () => {
    const checked = await checkConnection(settings, connection());
    expect(checked.serverVersion).toMatch(/^16\./);
  });

  it("refuses what ADR 0026 refuses", async () => {
    const refused = (patch: Partial<SourceConnection>) =>
      checkConnection(settings, connection(patch)).then(
        () => "connected",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    // A certificate nobody pasted is not trusted.
    expect(await refused({ tlsCa: null })).toBe("source_tls_failed");
    expect(await refused({ tlsCa: null, allowPlaintext: true })).toBe(
      "source_tls_required",
    );
    expect(await refused({ username: "sa", password: SA_PASSWORD })).toBe(
      "source_admin_account",
    );
    // The database's own administrators are too: its owners' role, and
    // whoever was granted CONTROL of it.
    const owner = await server?.exec([
      "/opt/mssql-tools18/bin/sqlcmd",
      "-S",
      "localhost",
      "-U",
      "sa",
      "-P",
      SA_PASSWORD,
      "-C",
      "-b",
      "-d",
      "erp",
      "-Q",
      `create login keeper with password = '${READER_PASSWORD}', check_policy = off; create user keeper for login keeper; alter role db_owner add member keeper; create login master with password = '${READER_PASSWORD}', check_policy = off; create user master for login master; grant control on database::erp to master`,
    ]);
    expect(owner?.exitCode, owner?.output).toBe(0);
    for (const username of ["keeper", "master"]) {
      expect(await refused({ username, password: READER_PASSWORD })).toBe(
        "source_admin_account",
      );
    }
    expect(await refused({ password: "wrong" })).toBe("source_auth_failed");
    expect(await refused({ database: "missing" })).toBe(
      "source_unknown_database",
    );
  });

  it("reads the tables the account may read, with their keys and rights", async () => {
    const { tables } = await introspectSqlServer(connection(), {
      allowPlaintext: false,
    });
    // `salaries` was never granted: the account does not see it.
    expect(tables.map((table) => `${table.schema}.${table.name}`)).toEqual([
      "dbo.codes",
      "dbo.customers",
      "dbo.invoices",
      "dbo.lines",
      "dbo.marks",
      "dbo.moments",
      "dbo.pays",
      "dbo.prices",
      "dbo.ratios",
      "dbo.slots",
      "dbo.unpaid",
      "dbo.visits",
    ]);
    const invoices = tables.find((table) => table.name === "invoices");
    expect(invoices).toMatchObject({
      kind: "table",
      comment: "Invoices sent to customers",
      primaryKey: ["id"],
      privileges: { insert: false, update: true, delete: false },
      foreignKeys: [
        {
          columns: ["customer_id"],
          target: { schema: "dbo", name: "customers" },
          targetColumns: ["id"],
        },
      ],
    });
    const column = (name: string) =>
      invoices?.columns.find((item) => item.name === name);
    expect(column("amount")).toMatchObject({
      type: "decimal(14,2)",
      field: { fieldType: "number", readOnly: false },
      canUpdate: false,
    });
    expect(column("status")).toMatchObject({
      type: "nvarchar(20)",
      canUpdate: true,
      field: { fieldType: "text" },
    });
    expect(column("sent_at")?.field.fieldType).toBe("datetime");
    expect(column("note")?.field.fieldType).toBe("long_text");
    const customers = tables.find((table) => table.name === "customers");
    expect(
      customers?.columns.find((item) => item.name === "active")?.field,
    ).toEqual({ fieldType: "boolean", readOnly: false });
    expect(
      customers?.columns.find((item) => item.name === "guid")?.field,
    ).toEqual({ fieldType: "text", readOnly: true });
    expect(tables.find((table) => table.name === "unpaid")).toMatchObject({
      kind: "view",
      primaryKey: [],
      privileges: { insert: false, update: false, delete: false },
    });
  });

  it("reads the indexes that find a row by its key, and takes the one advised", async () => {
    const run = async (statement: string) => {
      const done = await server?.exec([
        "/opt/mssql-tools18/bin/sqlcmd",
        ...["-S", "localhost", "-U", "sa", "-P", SA_PASSWORD, "-C", "-b"],
        // `-I`: an index with a condition asks for quoted names.
        ...["-I", "-d", "erp", "-Q", statement],
      ]);
      expect(done?.exitCode, done?.output).toBe(0);
    };
    const read = async () => {
      const { tables } = await introspectSqlServer(
        connection(),
        { allowPlaintext: false },
        { only: [{ schema: "dbo", name: "ho]lds" }] },
      );
      const [table] = tables;
      if (!table) throw new Error("no table");
      return {
        indexes: table.indexes.map((index) => index.join()).sort(),
        advice: indexAdvice(
          "sqlserver",
          { ...table, estimatedRows: null },
          { linked: () => true },
        ),
      };
    };
    try {
      await run(
        [
          "create table [ho]]lds] (id int primary key, a int references customers (id), b int, c int, d int, e int)",
          "create index one on [ho]]lds] (b, c desc) include (d)",
          "create index whole on [ho]]lds] (c, b) where c is not null",
          "create index part on [ho]]lds] (d) where d > 3",
          "create index idle on [ho]]lds] (e)",
          "alter index idle on [ho]]lds] disable",
          "grant select on [ho]]lds] to reader",
        ].join("; "),
      );
      // What an index leaves out is kept from an account that only reads:
      // it is then taken to serve, rather than asked for again.
      expect((await read()).indexes).toEqual(["b,c", "c", "d", "id"]);
      await run("grant view definition on [ho]]lds] to reader");
      const before = await read();
      expect(before.indexes).toEqual(["b,c", "c", "id"]);
      expect(before.advice.map((one) => one.columns)).toEqual([["a"]]);
      await run(before.advice[0]?.statement ?? "");
      const after = await read();
      expect(after.indexes).toEqual(["a", "b,c", "c", "id"]);
      expect(after.advice).toEqual([]);
    } finally {
      await run("drop table if exists [ho]]lds]");
    }
  });

  it("reads and writes a column whatever its name holds, by the rights on that column", async () => {
    const { tables } = await introspectSqlServer(connection(), {
      allowPlaintext: false,
    });
    // A column's rights are asked for by its quoted name: bare, `q"uote`
    // and `b]racket` answered nothing and were left out, and `[sq]` was
    // answered for `sq`, a change SQL Server would then refuse.
    expect(
      tables
        .find((table) => table.name === "marks")
        ?.columns.map((column) => [column.name, column.canUpdate]),
    ).toEqual([
      ["id", false],
      ['q"uote', false],
      ["b]racket", true],
      ["[sq]", false],
      ["sq", true],
    ]);

    const { tableId, baseId } = await exposedTo("marks", "reader");
    const deps = { db, key, settings };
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
        bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
      },
      await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow(),
    );
    const field = (physical: string) => {
      const column = scope.engine.table.columns.find(
        (item) => item.physical?.name === physical,
      );
      if (!column) throw new Error(`no field for ${physical}`);
      return column.name;
    };
    const read = async () =>
      (
        await readPage(
          db,
          scope.engine,
          { limit: 10, timeZone: "UTC" },
          { total: false },
        )
      ).rows;
    const [row] = await read();
    expect(row).toMatchObject({
      [field('q"uote')]: "quoted",
      [field("b]racket")]: "bracketed",
      [field("[sq]")]: "in brackets",
      [field("sq")]: "bare",
    });
    await updateRows(
      {
        db,
        bus: { publish: () => Promise.resolve() } as never,
        log: () => undefined,
      },
      scope,
      [{ rowId: row?.id ?? "", values: { [field("b]racket")]: "changed ]" } }],
      { source: "web" },
    );
    expect((await read())[0]?.[field("b]racket")]).toBe("changed ]");
  });

  it("names each row by its whole key, whatever its type, and writes the row it names", async () => {
    const deps = { db, key, settings };
    pools ??= new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: "Keys sqlserver",
      ...connection(),
      connectionLimit: 3,
      timeZone: "UTC",
    });
    const base = await insertBase(db, admin, { name: "Keys" });
    const names = ["moments", "visits", "prices", "ratios"];
    const { tableIds } = await exposeTables(deps, admin, {
      sourceId: source.id,
      baseId: base.id,
      tables: names.map((name) => ({ schema: "dbo", name })),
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
      const notes = async (spec: { rowIds?: string[]; after?: string }) =>
        (
          await readPage(
            db,
            scope.engine,
            { ...spec, limit: 10, timeZone: "UTC" },
            { total: false },
          )
        ).rows.map((row) => row.note);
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
        rows.map((row) => row.note),
        name,
      ).toEqual(["first", "second", "third"]);
      expect(new Set(ids).size, `${name}: ${ids.join(" | ")}`).toBe(3);
      for (const [at, id] of ids.entries()) {
        // Each id finds its own row, and a page after it the rows past it.
        expect(await notes({ rowIds: [id] }), name).toEqual([rows[at]?.note]);
        expect(await notes({ after: id }), name).toEqual(
          rows.slice(at + 1).map((row) => row.note),
        );
      }
      await updateRows(
        {
          db,
          bus: { publish: () => Promise.resolve() } as never,
          log: () => undefined,
        },
        scope,
        [{ rowId: ids[1] ?? "", values: { note: "changed" } }],
        { source: "web" },
      );
      expect(await notes({}), name).toEqual(["first", "changed", "third"]);
    }
  });

  it("reads a float shown on some rows empty on the others, in the page and its filters", async () => {
    const { tableId, userId: ruled } = await exposedTo("pays", "reader");
    const mine = {
      conjunction: "and" as const,
      conditions: [{ column: "holder", op: "is" as const, value: "me" }],
    };
    await narrowOn(db, admin, {
      tableId,
      userId: ruled,
      rowFilter: null,
      columns: [
        { column: "f_id", access: "read" },
        { column: "holder", access: "read" },
        { column: "pay", access: "read", rows: mine },
        { column: "bonus", access: "read", rows: mine },
      ],
    });
    const { engine } = await readerEngine(db, tableId, {
      userId: ruled,
      bindings: await loadBindings(db, ruled),
    });
    const read = (filter?: FilterGroup) =>
      readPage(
        db,
        engine,
        {
          limit: 10,
          timeZone: "UTC",
          sort: [{ column: "pay", direction: "desc" }],
          ...(filter ? { filter } : {}),
        },
        { total: false },
      );
    const page = await read();
    expect(
      Object.fromEntries(
        page.rows.map((row) => [row.holder, [row.pay, row.bonus]]),
      ),
    ).toEqual({ me: ["41000.5", "1.5"], them: [null, null] });
    // Their pay does not answer a filter either.
    const above = await read({
      conjunction: "and",
      conditions: [{ column: "pay", op: "gt", value: 100000 }],
    });
    expect(above.rows).toEqual([]);
  });

  it("takes a bracket in a row rule as itself, not as a set of characters", async () => {
    const { tableId, userId: ruled } = await exposedTo("codes", "reader");
    await narrowOn(db, admin, {
      tableId,
      userId: ruled,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "label", op: "starts_with", value: "[PUB]" }],
      },
      columns: [],
    });
    const { engine } = await readerEngine(db, tableId, {
      userId: ruled,
      bindings: await loadBindings(db, ruled),
    });
    const read = (filter?: FilterGroup) =>
      readPage(
        db,
        engine,
        { limit: 10, timeZone: "UTC", ...(filter ? { filter } : {}) },
        { total: false },
      );
    // SQL Server's LIKE reads "[PUB]" as one of P, U or B.
    expect((await read()).rows.map((row) => row.label)).toEqual([
      "[PUB] report",
    ]);
    const near = await read({
      conjunction: "and",
      conditions: [{ column: "label", op: "contains", value: "[PUB" }],
    });
    expect(near.rows.map((row) => row.label)).toEqual(["[PUB] report"]);
  });

  it("writes, for a person under a row rule, only a row inside it", async () => {
    const { tableId, userId: ruled } = await exposedTo("slots", "editor");
    await setTableWrites({ db, key, settings }, admin, {
      tableId,
      update: true,
      insert: false,
      delete: false,
    });
    await narrowOn(db, admin, {
      tableId,
      userId: ruled,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "holder", op: "is", value: "me" }],
      },
      columns: [],
    });
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const scopeOf = async (userId: string) =>
      loadRowScope(
        db,
        { userId, bindings: await loadBindings(db, userId) },
        table,
      );
    const seen = await readPage(
      db,
      (await scopeOf(ruled)).engine,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    expect(seen.rows.map((row) => row.note)).toEqual(["mine"]);
    const [mine] = seen.rows;
    await updateRows(
      {
        db,
        bus: { publish: () => Promise.resolve() } as never,
        log: () => undefined,
      },
      await scopeOf(ruled),
      [{ rowId: mine?.id ?? "", values: { note: "changed" } }],
      { source: "web" },
    ).catch(() => undefined);
    // Whatever the write answered, the other person's row is as it was.
    const all = await readPage(
      db,
      (await scopeOf(admin)).engine,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    expect(
      Object.fromEntries(all.rows.map((row) => [row.holder, row.note])),
    ).toEqual({ them: "theirs", me: "changed" });
  });

  it("exposes a client's tables in a base and reads them where they live", async () => {
    const deps = { db, key, settings };
    pools = new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: "Sales sqlserver",
      ...connection(),
      connectionLimit: 3,
      timeZone: "Europe/Paris",
    });
    const base = await insertBase(db, admin, { name: "Sales" });
    const { tableIds } = await exposeTables(deps, admin, {
      sourceId: source.id,
      baseId: base.id,
      tables: [
        { schema: "dbo", name: "customers" },
        { schema: "dbo", name: "invoices" },
        { schema: "dbo", name: "lines" },
      ],
    });
    const [customersId = "", invoicesId = "", linesId = ""] = tableIds;
    // A key of two columns names a row by both, and finds it again.
    const lines = (await loadEngine(db, linesId, () => true)).engine;
    const listed = await readPage(
      db,
      lines,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    const second = listed.rows.find((row) => row.label === "Build");
    expect(second?.id).toBe('{"k0":1001,"k1":2}');
    const found = await readPage(
      db,
      lines,
      { rowIds: [String(second?.id)], limit: 1, timeZone: "UTC" },
      { total: false },
    );
    expect(found.rows.map((row) => row.label)).toEqual(["Build"]);
    const { engine } = await loadEngine(db, invoicesId, () => true);
    expect(engine.table.external).toMatchObject({
      dialect: "sqlserver",
      name: "invoices",
      key: ["id"],
    });
    const read = (spec: Parameters<typeof readPage>[2]) =>
      readPage(db, engine, spec, { total: true });

    const page = await read({
      sort: [{ column: "amount", direction: "desc" }],
      limit: 10,
      timeZone: "UTC",
    });
    expect(page.total).toBe(2);
    expect(page.rows.map((row) => row.id)).toEqual(["1002", "1001"]);
    const [largest] = page.rows;
    // Exact numbers, as the client holds them (ADR 0023).
    expect(largest?.amount).toBe("999999999999.99");
    expect(largest?.status).toBe("sent");
    expect(largest?.note).toBe("Long text");
    expect(largest?.issued).toBe("2026-02-01");
    // The foreign key reads as a link to the customer, by its name.
    expect(largest?.customer_id).toEqual([{ id: "1", label: "Ada" }]);
    // A datetime2 has no zone: it is in the source's, 9:30 in Paris.
    expect(largest?.sent_at).toBe("2026-01-10T08:30:00.25+00:00");
    expect(largest?.tableurdb_seq).toBeNull();

    const ids = async (
      spec: Omit<Parameters<typeof readPage>[2], "limit" | "timeZone">,
    ) =>
      (await read({ ...spec, limit: 10, timeZone: "Europe/Paris" })).rows.map(
        (row) => row.id,
      );
    expect(await ids({ search: "sent" })).toEqual(["1002"]);
    expect(await ids({ rowIds: ["1001"] })).toEqual(["1001"]);
    expect(
      await ids({
        filter: {
          conjunction: "and",
          conditions: [{ column: "amount", op: "gt", value: "1000" }],
        },
      }),
    ).toEqual(["1002"]);
    expect(
      await ids({
        filter: {
          conjunction: "and",
          conditions: [
            {
              column: "issued",
              op: "is_before",
              value: { mode: "exact", date: "2026-01-15" },
            },
          ],
        },
      }),
    ).toEqual(["1001"]);
    // A day in the reader's zone: 08:30 UTC is January 10th in Paris.
    expect(
      await ids({
        filter: {
          conjunction: "and",
          conditions: [
            {
              column: "sent_at",
              op: "is",
              value: { mode: "exact", date: "2026-01-10" },
            },
          ],
        },
      }),
    ).toEqual(["1002"]);
    expect(
      await ids({
        filter: {
          conjunction: "and",
          conditions: [{ column: "customer_id", op: "contains", value: "ad" }],
        },
        sort: [{ column: "status", direction: "asc" }],
      }),
    ).toEqual(["1001", "1002"]);
    expect(
      await ids({
        filter: {
          conjunction: "and",
          conditions: [{ column: "status", op: "is_any_of", value: ["paid"] }],
        },
      }),
    ).toEqual(["1001"]);

    const grouped = await read({
      groupBy: [{ column: "status", direction: "asc" }],
      limit: 10,
      timeZone: "UTC",
    });
    expect(
      grouped.groups.map((group) => [group.keys[0], group.depth, group.count]),
    ).toEqual(
      expect.arrayContaining([
        ["sent", 1, 1],
        ["paid", 1, 1],
      ]),
    );
    const totals = await aggregateRows(db, engine, { timeZone: "UTC" }, [
      { column: "amount", fn: "sum" },
      { column: "sent_at", fn: "count_empty" },
      { column: "issued", fn: "earliest" },
    ]);
    expect(totals).toEqual(["1000000000120.49", 1, "2026-01-10"]);

    const customers = await loadEngine(db, customersId, () => true);
    const people = await readPage(
      db,
      customers.engine,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    expect(people.rows.map((row) => row.name)).toEqual(["Ada", "Bob"]);
    expect(people.rows[0]?.active).toBe(true);
    expect(
      (people.rows[0]?.invoices as Array<{ id: string }>).map(
        (link) => link.id,
      ),
    ).toEqual(["1001", "1002"]);

    // Formulas compute in the client's database, exact where T-SQL's
    // decimals hold the result (the conformance suite runs the rest).
    const doubled = await addColumn(db, admin, invoicesId, {
      label: "Double",
      fieldType: "formula",
      formulaSource: "{amount} * 2",
    });
    const third = await addColumn(db, admin, invoicesId, {
      label: "Third",
      fieldType: "formula",
      formulaSource: "{amount} / 3",
    });
    const computed = await readPage(
      db,
      (await loadEngine(db, invoicesId, () => true)).engine,
      { rowIds: ["1002"], limit: 1, timeZone: "UTC" },
      { total: false },
    );
    expect(computed.rows[0]?.[doubled.name]).toBe("1999999999999.98");
    expect(computed.rows[0]?.[third.name]).toBe("333333333333.33");
  });

  it("gives the read waiting for the only connection a new one when that one is killed", async () => {
    const local = new SourcePools({ db, key, settings, log: () => undefined });
    try {
      const source = await createSource({ db, key, settings }, admin, {
        name: "One connection sqlserver",
        ...connection(),
        connectionLimit: 1,
        timeZone: "UTC",
      });
      let holding: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (holding = resolve));
      const first = local
        .read(source.id, async (run) => {
          const [row] = await run({
            text: "select @@spid as spid",
            values: [],
          });
          holding();
          // The second read is queued behind this one by now.
          await new Promise((resolve) => setTimeout(resolve, 300));
          await server?.exec([
            "/opt/mssql-tools18/bin/sqlcmd",
            "-S",
            "localhost",
            "-U",
            "sa",
            "-P",
            SA_PASSWORD,
            "-C",
            "-Q",
            `kill ${String(row?.spid)}`,
          ]);
          await new Promise((resolve) => setTimeout(resolve, 300));
          return run({ text: "select 1 as one", values: [] });
        })
        .then(
          () => "read",
          () => "failed",
        );
      await held;
      const second = local.read(source.id, (run) =>
        run({ text: "select 2 as two", values: [] }),
      );
      const waited = await Promise.race([
        second,
        new Promise((resolve) =>
          setTimeout(() => resolve("still waiting"), 20_000),
        ),
      ]);
      expect(await first).toBe("failed");
      expect(waited).toEqual([{ two: 2 }]);
    } finally {
      await local.close();
    }
  });

  it("ends a read whose reader has left on the client's server", async () => {
    const local = new SourcePools({ db, key, settings, log: () => undefined });
    try {
      const { id } = await createSource({ db, key, settings }, admin, {
        name: "Left sqlserver",
        ...connection(),
        connectionLimit: 1,
        timeZone: "UTC",
      });
      await leaveMidRead(
        local,
        id,
        "waitfor delay '00:00:12'; select 1 as one",
        { text: "select 1 as one", values: [] },
      );
    } finally {
      await local.close();
    }
  });

  it("refuses a write a trigger set aside, whatever its sessions count", async () => {
    const query = async (text: string) => {
      const done = await server?.exec([
        "/opt/mssql-tools18/bin/sqlcmd",
        ...["-S", "localhost", "-U", "sa", "-P", SA_PASSWORD, "-C", "-b"],
        ...["-d", "erp", "-h", "-1", "-W", "-Q", text],
      ]);
      expect(done?.exitCode, done?.output).toBe(0);
      return done?.output.trim().split(/\r?\n/) ?? [];
    };
    for (const text of [
      "create table kept (id int primary key, label nvarchar(40), qty int)",
      "insert into kept values (1, N'Kept', 1), (2, N'Free', 2), (3, N'Gone', 3)",
      "create trigger kept_update on kept instead of update as update k set label = i.label, qty = i.qty from kept k join inserted i on i.id = k.id where k.id <> 1",
      "create trigger kept_insert on kept instead of insert as insert into kept select * from inserted where label <> N'Ignored'",
      "create trigger kept_delete on kept instead of delete as delete k from kept k join deleted d on d.id = k.id where k.id <> 1",
      "grant select, insert, update, delete on kept to reader",
      // One that runs after the write sets none aside: this column keeps
      // the minute alone.
      "create table noted (id int primary key, at smalldatetime)",
      "insert into noted values (1, '2026-01-10T08:30:00')",
      "create trigger noted_update on noted after update as return",
      "grant select, update on noted to reader",
      // A server whose sessions count no row unless they ask to.
      "exec sp_configure 'user options', 512; reconfigure",
    ]) {
      await query(text);
    }
    const services = {
      db,
      bus: { publish: () => Promise.resolve() } as never,
      log: () => undefined,
    };
    const web = { source: "web" } as const;
    const code = (work: Promise<unknown>) =>
      work.then(
        () => "written",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    /** The writes of a table, each field named as its column is. */
    const writing = async (name: string, all: boolean) => {
      const { tableId, baseId } = await exposedTo(name, "editor");
      const writes = { tableId, update: true, insert: all, delete: all };
      await setTableWrites({ db, key, settings }, admin, writes);
      const table = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow();
      const owner = { role: "owner", scope: "base", scopeId: baseId } as const;
      const scope = await loadRowScope(
        db,
        { userId: admin, bindings: [owner] },
        table,
      );
      const named = (values: Record<string, CellValue>) =>
        Object.fromEntries(
          scope.engine.table.columns.flatMap((column) => {
            const physical = column.physical?.name ?? "";
            return Object.hasOwn(values, physical)
              ? [[column.name, values[physical] ?? null]]
              : [];
          }),
        );
      return {
        sourceId: table.sourceId ?? "",
        update: (rowId: string, values: Record<string, CellValue>) =>
          code(
            updateRows(
              services,
              scope,
              [{ rowId, values: named(values) }],
              web,
            ),
          ),
        add: (values: Record<string, CellValue>) =>
          code(createRows(services, scope, [{ values: named(values) }], web)),
        remove: (rowId: string) =>
          code(deleteRows(services, scope, [rowId], web)),
      };
    };
    try {
      const kept = await writing("kept", true);
      const set = (id: string, label: string) => kept.update(id, { label });
      expect(await set("1", "Changed")).toBe("source_write_ignored");
      expect(await set("1", "Kept")).toBe("written");
      expect(await set("2", "Changed")).toBe("written");
      const ignored = { id: "4", label: "Ignored" };
      expect(await kept.add(ignored)).toBe("source_write_ignored");
      expect(await kept.add({ id: "5", label: "Added" })).toBe("written");
      expect(await kept.remove("1")).toBe("source_write_ignored");
      expect(await kept.remove("3")).toBe("written");
      expect(
        await query(
          "set nocount on; select id, label, qty from kept order by id",
        ),
      ).toEqual(["1 Kept 1", "2 Changed 2", "5 Added NULL"]);

      const noted = await writing("noted", false);
      expect(await noted.update("1", { at: "2026-01-10T08:30:20Z" })).toBe(
        "written",
      );

      // A write waits ten seconds for a row held, a read as long as it may.
      const session = {
        text: `select (select @@lock_timeout as "wait", @@options & 512 as "silent" for json path, without_array_wrapper) as "tableurdb_row"`,
        values: [],
      };
      expect(await pools?.write(kept.sourceId, (run) => run(session))).toEqual([
        { wait: 10_000, silent: 0 },
      ]);
      expect(await pools?.read(kept.sourceId, (run) => run(session))).toEqual([
        { wait: -1, silent: 0 },
      ]);
    } finally {
      await query("exec sp_configure 'user options', 0; reconfigure");
    }
  }, 120_000);

  it("holds a base's tables in a schema it owns, then drops what it made", async () => {
    const sqlcmd = async (query: string) =>
      server?.exec([
        "/opt/mssql-tools18/bin/sqlcmd",
        "-S",
        "localhost",
        "-U",
        "sa",
        "-P",
        SA_PASSWORD,
        "-C",
        "-b",
        "-d",
        "erp",
        "-h",
        "-1",
        "-W",
        "-Q",
        `set nocount on; ${query}`,
      ]);
    const granted = await sqlcmd(
      `create login holder with password = '${READER_PASSWORD}'; create user holder for login holder`,
    );
    expect(granted?.exitCode, granted?.output).toBe(0);
    const deps = { db, key, settings };
    pools ??= new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: "Home",
      ...connection({ username: "holder" }),
      connectionLimit: 2,
      timeZone: "UTC",
    });
    // Without the rights the guide asks for, it says that they lack.
    const base = await insertBase(db, admin, { name: "Too soon" });
    await expect(
      attachHome(db, admin, base.id, source.id),
    ).rejects.toMatchObject({ code: "source_write_denied" });
    const rights = await sqlcmd("grant create schema, create table to holder");
    expect(rights?.exitCode, rights?.output).toBe(0);
    await exerciseHostedBase({
      deps,
      admin,
      sourceId: source.id,
      dialect: "sqlserver",
      scalar: async (query) => (await sqlcmd(query))?.output.trim() ?? "",
    });
  });
});
