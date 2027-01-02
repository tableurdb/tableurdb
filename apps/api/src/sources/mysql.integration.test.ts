/**
 * Declaring MySQL and MariaDB sources over verified TLS, against servers
 * with a self-signed certificate that the test pastes as an administrator
 * would, and reading what their dedicated account may see.
 */
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { createHash, randomBytes } from "node:crypto";
import dns from "node:dns";
import mysql from "mysql2/promise";
import { AppError, describeColumns, sealRow, sealText } from "@tableurdb/core";
import { type Database, readingUntil } from "@tableurdb/db";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import { loadEngine } from "../data/engine.js";
import { aggregateRows, readByIds, readPage } from "../data/rows.js";
import { addColumn, insertBase } from "../data/schema-ops.js";
import { trashColumn } from "../data/trash.js";
import { createTestDatabase } from "../test-database.js";
import { loadRowScope, updateRows } from "../services/rows.js";
import { exposeTables, refreshExposedTable, setTableWrites } from "./expose.js";
import { checkSeals } from "./statuses.js";
import { exerciseHostedBase } from "./host-table.test-helpers.js";
import { startStandIn } from "./mysql-stand-in.test-helpers.js";
import { isAdministrator, mysqlTls } from "./mysql.js";
import { introspectMysql } from "./mysql-schema.js";
import { setSourcePools, SourcePools, toPositional } from "./pools.js";
import { leaveMidRead } from "./left-reader.test-helpers.js";
import { settledWithin, startRelay } from "./relay.test-helpers.js";
import { checkConnection, createSource, listSourceTables } from "./sources.js";
import type { SourceConnection, SourceSettings } from "./types.js";

const NAMED_HOST = "db.example.test";

const settings: SourceSettings = {
  allows: (host) => ["localhost", "127.0.0.1", NAMED_HOST].includes(host),
  allowedHosts: ["localhost", "127.0.0.1", NAMED_HOST],
  allowPlaintext: false,
};

const SETUP = [
  "create user 'reader'@'%' identified by 'readerpass'",
  "create table customers (id int auto_increment primary key, name varchar(120) not null, active tinyint(1) not null default 1, meta json)",
  "create table invoices (id bigint primary key, customer_id int, amount decimal(14,2), status enum('draft','sent','it''s paid') not null default 'draft', issued date, sent_at datetime(3), note text, foreign key (customer_id) references customers(id)) comment 'Invoices sent to customers'",
  "create view unpaid as select id, amount from invoices where status <> 'it''s paid'",
  "create table salaries (id int primary key, amount decimal(10,2))",
  // Dates and times in New York, some outside the range of TIMESTAMP.
  "create table visits (id int primary key, at datetime(6), day date, said_offset varchar(40), said_local varchar(40))",
  "insert into visits values (1, '1955-03-10 00:00:00', '1955-03-11', '1955-03-10T20:00:00-05:00', '1955-03-11'), (2, '1955-03-10 18:30:00', '1955-03-11', '1955-03-10T20:00:00-05:00', '1955-03-11'), (3, '2050-07-01 12:00:00', '1955-03-11', '1955-03-10T20:00:00-05:00', '1955-03-11'), (4, '2026-01-10 09:30:00', '1955-03-11', '1955-03-10T20:00:00-05:00', '1955-03-11')",
  "create table sealed_visits (id int primary key, at datetime(6))",
  "insert into sealed_visits values (1, '1955-03-10 18:30:00'), (2, '2026-01-10 09:30:00')",
  "insert into customers (name) values ('Ada'), ('Bob')",
  "insert into invoices values (1001, 1, 120.50, 'it''s paid', '2026-01-10', null, null), (1002, 1, 999999999999.99, 'sent', '2026-02-01', '2026-01-10 09:30:00.250', 'Long text')",
  "grant select on erp.customers to 'reader'@'%'",
  "grant select on erp.invoices to 'reader'@'%'",
  "grant select on erp.unpaid to 'reader'@'%'",
  "grant update (status) on erp.invoices to 'reader'@'%'",
  "grant select, update (at) on erp.visits to 'reader'@'%'",
  "grant select on erp.sealed_visits to 'reader'@'%'",
].join("; ");

const FLAVORS: Array<{
  engine: "mysql" | "mariadb";
  image: string;
  server: string;
  client: string;
  reloadTls: string;
  env: Record<string, string>;
  version: RegExp;
}> = [
  {
    engine: "mysql",
    image: "mysql:8.4",
    server: "mysqld",
    client: "mysql",
    reloadTls:
      "set global ssl_ca = '/tmp/trust.crt'; alter instance reload tls",
    env: { MYSQL_ROOT_PASSWORD: "rootpass", MYSQL_DATABASE: "erp" },
    version: /^8\.4\./,
  },
  {
    engine: "mariadb",
    image: "mariadb:11.4",
    server: "mariadbd",
    client: "mariadb",
    reloadTls: "flush ssl",
    env: { MARIADB_ROOT_PASSWORD: "rootpass", MARIADB_DATABASE: "erp" },
    version: /^11\.4\..*MariaDB/,
  },
];

describe.each(FLAVORS)("$engine sources", (flavor) => {
  let server: StartedTestContainer | undefined;
  let certificate = "";
  let port = 0;
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let admin = "";
  let pools: SourcePools | undefined;
  const key = keyRing(randomBytes(32));

  beforeAll(async () => {
    server = await new GenericContainer(flavor.image)
      .withEnvironment(flavor.env)
      .withExposedPorts(3306)
      .withEntrypoint(["bash", "-c"])
      .withCommand([
        [
          "openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost",
          "-addext subjectAltName=DNS:localhost,IP:127.0.0.1",
          "-keyout /tmp/server.key -out /tmp/server.crt 2>/dev/null",
          "&& chown mysql /tmp/server.key /tmp/server.crt && chmod 600 /tmp/server.key",
          `&& exec docker-entrypoint.sh ${flavor.server}`,
          "--ssl-cert=/tmp/server.crt --ssl-key=/tmp/server.key",
          "--require-secure-transport=ON",
        ].join(" "),
      ])
      .withWaitStrategy(Wait.forLogMessage(/port: 3306/))
      .withStartupTimeout(180_000)
      .start();
    port = server.getMappedPort(3306);
    certificate = (await server.exec(["cat", "/tmp/server.crt"])).output;
    const created = await server.exec([
      flavor.client,
      "-uroot",
      "-prootpass",
      "erp",
      "-e",
      SETUP,
    ]);
    expect(created.exitCode, created.output).toBe(0);
    const control = await createTestDatabase(`source_${flavor.engine}`);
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
  });

  afterAll(async () => {
    setSourcePools(undefined);
    await pools?.close();
    await close?.();
    await server?.stop();
  });

  const connection = (patch: Partial<SourceConnection> = {}) => ({
    engine: flavor.engine,
    host: "localhost",
    port,
    database: "erp",
    username: "reader",
    password: "readerpass",
    tlsCa: certificate,
    allowPlaintext: false,
    queryTimeoutMs: 15_000,
    ...patch,
  });

  it("signs in a dedicated account over verified TLS", async () => {
    const checked = await checkConnection(settings, connection());
    expect(checked.serverVersion).toMatch(flavor.version);
    await expect(
      checkConnection(settings, connection({ host: "127.0.0.1" })),
    ).resolves.toMatchObject({ serverVersion: checked.serverVersion });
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
    expect(await refused({ username: "root", password: "rootpass" })).toBe(
      "source_admin_account",
    );
    // Rows of every database are the server's too: its accounts' table.
    const wide = await server?.exec([
      flavor.client,
      "-uroot",
      "-prootpass",
      "-e",
      "create user 'wide'@'%' identified by 'widepass'; grant select, insert, update, delete on *.* to 'wide'@'%'",
    ]);
    expect(wide?.exitCode, wide?.output).toBe(0);
    expect(await refused({ username: "wide", password: "widepass" })).toBe(
      "source_admin_account",
    );
    expect(await refused({ password: "wrong" })).toBe("source_auth_failed");
    expect(await refused({ database: "missing" })).toBe(
      "source_unknown_database",
    );
    // MySQL and MariaDB differ: the server must be the engine chosen.
    expect(
      await refused({
        engine: flavor.engine === "mysql" ? "mariadb" : "mysql",
      }),
    ).toBe("source_engine_mismatch");
  });

  it("says of a connection in clear that the server, or the account, may want TLS", async () => {
    const asRoot = async (sql: string) => {
      const ran = await server?.exec([
        flavor.client,
        "-uroot",
        "-prootpass",
        "-e",
        sql,
      ]);
      expect(ran?.exitCode, ran?.output).toBe(0);
    };
    const inClear = (username: string, password: string) =>
      checkConnection(
        settings,
        connection({ username, password, tlsCa: null, allowPlaintext: true }),
      ).then(
        () => "connected",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    expect(await inClear("reader", "readerpass")).toBe("source_tls_required");
    await asRoot(
      "create user 'held'@'%' identified by 'heldpass' require ssl; set global require_secure_transport = off",
    );
    try {
      expect(await inClear("reader", "readerpass")).toBe("connected");
      // The server says the same of an account held to TLS and of a wrong
      // password: both are named.
      expect(await inClear("held", "heldpass")).toBe(
        "source_auth_failed_in_clear",
      );
      expect(await inClear("reader", "wrong")).toBe(
        "source_auth_failed_in_clear",
      );
    } finally {
      await asRoot(
        "drop user 'held'@'%'; set global require_secure_transport = on",
      );
    }
  });

  it("tells a host no account is for from a wrong password", async () => {
    const asRoot = async (query: string) => {
      const done = await server?.exec([
        flavor.client,
        "-uroot",
        "-prootpass",
        "-N",
        "-e",
        query,
      ]);
      expect(done?.exitCode, done?.output).toBe(0);
      return done?.stdout ?? "";
    };
    // One account open to any host is enough for a server to ask for a
    // password, and to say nothing of the host.
    const open = (await asRoot("select user from mysql.user where host = '%'"))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    expect(open).toContain("reader");
    const move = (from: string, to: string) =>
      asRoot(
        open
          .map((user) => `rename user '${user}'@'${from}' to '${user}'@'${to}'`)
          // A server remembers that it was open to any host until it reads
          // its accounts again.
          .concat("flush privileges")
          .join("; "),
      );
    await move("%", "192.0.2.9");
    try {
      await expect(
        checkConnection(settings, connection()),
      ).rejects.toMatchObject({
        code: "source_address_refused",
        detail: expect.stringMatching(/^[0-9a-f.:]+$/),
      });
    } finally {
      await move("192.0.2.9", "%");
    }
    await checkConnection(settings, connection());
  });

  describe("the name on the server's certificate", () => {
    let authority = "";

    const shell = async (script: string) => {
      const done = await server?.exec(["bash", "-c", script]);
      expect(done?.exitCode, done?.output).toBe(0);
      return done?.stdout ?? "";
    };
    const reload = async () => {
      const done = await server?.exec([
        flavor.client,
        "-uroot",
        "-prootpass",
        "-e",
        flavor.reloadTls,
      ]);
      expect(done?.exitCode, done?.output).toBe(0);
    };
    const issue = async (names: string) => {
      await shell(
        [
          "cd /tmp",
          "openssl req -newkey rsa:2048 -nodes -subj /CN=source -keyout leaf.key -out leaf.csr 2>/dev/null",
          `printf 'subjectAltName=${names}' > leaf.ext`,
          "openssl x509 -req -in leaf.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 1 -extfile leaf.ext -out leaf.crt 2>/dev/null",
        ].join(" && "),
      );
      return {
        cert: await shell("cat /tmp/leaf.crt"),
        key: await shell("cat /tmp/leaf.key"),
      };
    };
    const serve = async (names: string) => {
      await issue(names);
      await shell(
        "cd /tmp && cp leaf.crt server.crt && cp leaf.key server.key && chown mysql server.crt server.key && chmod 600 server.key",
      );
      await reload();
    };
    const outcome = (patch: Partial<SourceConnection>) =>
      checkConnection(
        settings,
        connection({ tlsCa: authority, ...patch }),
      ).then(
        () => "connected",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );

    beforeAll(async () => {
      await shell(
        [
          "cd /tmp",
          "cp server.crt first.crt",
          "cp server.key first.key",
          "openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=Test-Authority -keyout ca.key -out ca.crt 2>/dev/null",
          "cp ca.crt trust.crt",
          "chmod 644 trust.crt",
        ].join(" && "),
      );
      authority = await shell("cat /tmp/ca.crt");
      const resolve = dns.lookup.bind(dns) as (...args: unknown[]) => void;
      vi.spyOn(dns, "lookup").mockImplementation(
        (host: string, ...rest: unknown[]) =>
          resolve(host === NAMED_HOST ? "127.0.0.1" : host, ...rest),
      );
    });

    afterAll(async () => {
      vi.restoreAllMocks();
      await shell(
        "cd /tmp && cp first.crt trust.crt && cp first.crt server.crt && cp first.key server.key && chown mysql server.crt server.key && chmod 600 server.key",
      );
      await reload();
    });

    it.each([
      ["its exact name", `DNS:${NAMED_HOST}`, NAMED_HOST],
      ["a wildcard of its domain", "DNS:*.example.test", NAMED_HOST],
      ["the address it is declared by", "IP:127.0.0.1", "127.0.0.1"],
    ])("accepts a certificate for %s", async (_label, names, host) => {
      await serve(names);
      expect(await outcome({ host })).toBe("connected");
    });

    it.each([
      ["another name", "DNS:other.example.test", NAMED_HOST],
      ["a wildcard of another domain", "DNS:*.example.invalid", NAMED_HOST],
      ["a name, when it is declared by address", "DNS:localhost", "127.0.0.1"],
      ["another address", "IP:127.0.0.2", "127.0.0.1"],
    ])("refuses a certificate for %s", async (_label, names, host) => {
      await serve(names);
      expect(await outcome({ host })).toBe("source_tls_failed");
    });

    it("gives its password only to a server whose certificate names it", async () => {
      const right = await startStandIn(await issue(`DNS:${NAMED_HOST}`));
      const wrong = await startStandIn(await issue("DNS:other.example.test"));
      try {
        expect(await outcome({ host: NAMED_HOST, port: right.port })).toBe(
          "source_auth_failed",
        );
        expect(right.received().includes("readerpass\0")).toBe(true);
        expect(await outcome({ host: NAMED_HOST, port: wrong.port })).toBe(
          "source_tls_failed",
        );
        expect(wrong.received().length).toBe(0);
      } finally {
        await right.close();
        await wrong.close();
      }
    });

    it("holds the pool to the same name", async () => {
      await serve(`DNS:${NAMED_HOST}`);
      const deps = { db, key, settings };
      const source = await createSource(deps, admin, {
        name: `Named ${flavor.engine}`,
        ...connection({ host: NAMED_HOST, tlsCa: authority }),
        connectionLimit: 1,
        timeZone: "UTC",
      });
      const named = new SourcePools({
        db,
        key,
        settings,
        log: () => undefined,
      });
      const wrong = await startStandIn(await issue("DNS:other.example.test"));
      try {
        await expect(
          named.read(source.id, async (run) =>
            run({ text: "select 1 as one", values: [] }),
          ),
        ).resolves.toBeDefined();
        await named.forget(source.id);
        await withAudit(db, { userId: admin, source: "web" }, (tx) =>
          tx
            .updateTable("sources")
            .set({ port: wrong.port, updatedAt: new Date() })
            .where("id", "=", source.id)
            .execute(),
        );
        await expect(
          named.read(source.id, async (run) =>
            run({ text: "select 1 as one", values: [] }),
          ),
        ).rejects.toMatchObject({ code: "source_tls_failed" });
        expect(wrong.received().length).toBe(0);
      } finally {
        await named.close();
        await wrong.close();
      }
    });
  });

  it("reads the tables the account may read, with their keys and rights", async () => {
    const { tables } = await introspectMysql(connection(), {
      allowPlaintext: false,
    });
    // `salaries` was never granted: the account does not see it.
    expect(tables.map((table) => `${table.schema}.${table.name}`)).toEqual([
      "erp.customers",
      "erp.invoices",
      "erp.sealed_visits",
      "erp.unpaid",
      "erp.visits",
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
          target: { schema: "erp", name: "customers" },
          targetColumns: ["id"],
        },
      ],
    });
    const column = (name: string) =>
      invoices?.columns.find((item) => item.name === name);
    expect(column("amount")?.field).toEqual({
      fieldType: "number",
      readOnly: false,
    });
    expect(column("status")).toMatchObject({
      canUpdate: true,
      field: {
        fieldType: "single_select",
        options: ["draft", "sent", "it's paid"],
      },
    });
    expect(column("amount")?.canUpdate).toBe(false);
    expect(column("sent_at")?.field.fieldType).toBe("datetime");
    expect(column("note")?.field.fieldType).toBe("long_text");
    const customers = tables.find((table) => table.name === "customers");
    expect(
      customers?.columns.find((item) => item.name === "active")?.field,
    ).toEqual({ fieldType: "boolean", readOnly: false });
    // MariaDB's JSON is a LONGTEXT whose check a reader cannot see.
    expect(
      customers?.columns.find((item) => item.name === "meta")?.field,
    ).toEqual({
      fieldType: "long_text",
      readOnly: flavor.engine === "mysql",
    });
    expect(tables.find((table) => table.name === "unpaid")).toMatchObject({
      kind: "view",
      primaryKey: [],
      privileges: { insert: false, update: false, delete: false },
    });
  });

  it("exposes a client's tables in a base and reads them where they live", async () => {
    const deps = { db, key, settings };
    pools = new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: `Sales ${flavor.engine}`,
      ...connection(),
      connectionLimit: 3,
      timeZone: "Europe/Paris",
    });
    const base = await insertBase(db, admin, { name: "Sales" });
    const { tableIds } = await exposeTables(deps, admin, {
      sourceId: source.id,
      baseId: base.id,
      tables: [
        { schema: "erp", name: "customers" },
        { schema: "erp", name: "invoices" },
      ],
    });
    const [customersId = "", invoicesId = ""] = tableIds;
    const { engine } = await loadEngine(db, invoicesId, () => true);
    expect(engine.table.external).toMatchObject({
      dialect: flavor.engine,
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
    // A DATETIME has no zone: it is in the source's, 9:30 in Paris.
    expect(new Date(String(largest?.sent_at)).toISOString()).toBe(
      "2026-01-10T08:30:00.250Z",
    );
    expect(largest?.tableurdb_seq).toBeNull();

    const ids = async (
      spec: Omit<Parameters<typeof readPage>[2], "limit" | "timeZone">,
    ) =>
      (await read({ ...spec, limit: 10, timeZone: "UTC" })).rows.map(
        (row) => row.id,
      );
    // Search, filters, and sorts run in the client's database.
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
    expect(
      await ids({
        filter: {
          conjunction: "and",
          conditions: [{ column: "customer_id", op: "contains", value: "ad" }],
        },
        sort: [{ column: "status", direction: "asc" }],
      }),
    ).toEqual(["1002", "1001"]);
    expect(
      await ids({
        filter: {
          conjunction: "and",
          conditions: [
            { column: "status", op: "is_any_of", value: ["it's paid"] },
          ],
        },
      }),
    ).toEqual(["1001"]);

    // Groups and footers.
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
        ["it's paid", 1, 1],
      ]),
    );
    const totals = await aggregateRows(db, engine, { timeZone: "UTC" }, [
      { column: "amount", fn: "sum" },
      { column: "sent_at", fn: "count_empty" },
      { column: "issued", fn: "earliest" },
    ]);
    expect(totals).toEqual(["1000000000120.49", 1, "2026-01-10"]);

    // The customer lists the invoices that point to it.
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

    // A formula computes in the client's database, as on PostgreSQL; one
    // MySQL computes in floating point runs, and its field says so.
    await addColumn(db, admin, invoicesId, {
      label: "Double",
      fieldType: "formula",
      formulaSource: "{amount} * 2",
    });
    const doubled = await readPage(
      db,
      (await loadEngine(db, invoicesId, () => true)).engine,
      { rowIds: ["1002"], limit: 1, timeZone: "UTC" },
      { total: false },
    );
    expect(doubled.rows[0]?.double).toBe("1999999999999.98");
    const root = await addColumn(db, admin, invoicesId, {
      label: "Root",
      fieldType: "formula",
      formulaSource: "SQRT({amount})",
    });
    const rooted = (await loadEngine(db, invoicesId, () => true)).engine;
    expect(
      describeColumns(rooted).find((column) => column.name === root.name)
        ?.limits,
    ).toEqual([{ code: "approximate", engine: flavor.engine, fn: "SQRT" }]);
    const roots = await readPage(
      db,
      rooted,
      { rowIds: ["1002"], limit: 1, timeZone: "UTC" },
      { total: false },
    );
    // To 15 significant digits, what a double holds.
    expect(roots.rows[0]?.[root.name]).toBe("999999.999999995");
  });
  it("keeps the fields of a view the server no longer opens", async () => {
    const deps = { db, key, settings };
    pools ??= new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const asRoot = async (statements: string) => {
      const done = await server?.exec([
        flavor.client,
        "-uroot",
        "-prootpass",
        "erp",
        "-e",
        statements,
      ]);
      expect(done?.exitCode, done?.output).toBe(0);
    };
    await asRoot(
      [
        "create table drafts (id int primary key, label varchar(40))",
        "insert into drafts values (1, 'first'), (2, 'second')",
        "create view open_drafts as select id, label from drafts",
        "grant select on erp.open_drafts to 'reader'@'%'",
      ].join("; "),
    );
    const source = await createSource(deps, admin, {
      name: `Drafts ${flavor.engine}`,
      ...connection(),
      connectionLimit: 3,
      timeZone: "UTC",
    });
    const base = await insertBase(db, admin, { name: "Drafts" });
    const tables = [{ schema: "erp", name: "open_drafts" }];
    const expose = (baseId: string) =>
      exposeTables(deps, admin, { sourceId: source.id, baseId, tables });
    const [tableId = ""] = (await expose(base.id)).tableIds;
    const fields = async () =>
      describeColumns((await loadEngine(db, tableId, () => true)).engine).map(
        (column) => column.name,
      );
    expect(await fields()).toEqual(["f_id", "label"]);

    await asRoot("rename table drafts to drafts_kept");
    // The server lists the view still, and none of its columns.
    await expect(
      refreshExposedTable(deps, admin, tableId),
    ).rejects.toMatchObject({ code: "source_table_missing" });
    expect(await fields()).toEqual(["f_id", "label"]);
    const other = await insertBase(db, admin, { name: "Other drafts" });
    await expect(expose(other.id)).rejects.toMatchObject({
      code: "unknown_table",
    });
    const names = (await listSourceTables(deps, source.id)).tables.map(
      (table) => table.name,
    );
    expect(names).toContain("unpaid");
    expect(names).not.toContain("open_drafts");

    await asRoot("rename table drafts_kept to drafts");
    expect(await refreshExposedTable(deps, admin, tableId)).toMatchObject({
      added: [],
      changed: [],
      removed: [],
    });

    // Every field in the trash: the view is read, and shows none.
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    for (const name of await fields()) {
      await trashColumn(db, admin, table, name);
    }
    expect(await fields()).toEqual([]);
    const page = await readPage(
      db,
      (await loadEngine(db, tableId, () => true)).engine,
      { limit: 10, timeZone: "UTC" },
      { total: true },
    );
    expect(page.total).toBe(2);
  });
  it("reads and writes a date and time of any year in the source's zone", async () => {
    // CONVERT_TZ leaves a value as it is once it falls outside TIMESTAMP's
    // range: before 1970 on both engines, after 2038 on MariaDB 11.4.
    const deps = { db, key, settings };
    pools ??= new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: `Visits ${flavor.engine}`,
      ...connection(),
      connectionLimit: 3,
      timeZone: "America/New_York",
    });
    const base = await insertBase(db, admin, { name: "Visits" });
    const { tableIds } = await exposeTables(deps, admin, {
      sourceId: source.id,
      baseId: base.id,
      tables: [{ schema: "erp", name: "visits" }],
    });
    const [tableId = ""] = tableIds;
    const scopeOf = async () =>
      loadRowScope(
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
    const instants = async () =>
      Object.fromEntries(
        (
          await readPage(
            db,
            (await scopeOf()).engine,
            {
              sort: [{ column: "f_id", direction: "asc" }],
              limit: 10,
              timeZone: "UTC",
            },
            { total: false },
          )
        ).rows.map((row) => [row.id, new Date(String(row.at)).toISOString()]),
      );
    expect(await instants()).toEqual({
      "1": "1955-03-10T05:00:00.000Z",
      "2": "1955-03-10T23:30:00.000Z",
      "3": "2050-07-01T16:00:00.000Z",
      "4": "2026-01-10T14:30:00.000Z",
    });
    // A day is the reader's: 18:30 in New York is past midnight in Paris.
    const onDay = async (
      op: "is" | "is_before",
      timeZone = "Europe/Paris",
      date = "1955-03-11",
    ) =>
      (
        await readPage(
          db,
          (await scopeOf()).engine,
          {
            filter: {
              conjunction: "and",
              conditions: [
                {
                  column: "at",
                  op,
                  value: { mode: "exact", date },
                },
              ],
            },
            sort: [{ column: "f_id", direction: "asc" }],
            limit: 10,
            timeZone,
          },
          { total: false },
        )
      ).rows.map((row) => row.id);
    expect(await onDay("is")).toEqual(["2"]);
    expect(await onDay("is_before")).toEqual(["1"]);
    // A zone by the name a browser still has for it: 22:00 in Kolkata, and
    // 21:30 in Kyiv, whose new name a server's own tables may not know.
    for (const zone of ["Asia/Calcutta", "Europe/Kiev", "Europe/Kyiv"]) {
      expect(await onDay("is", zone, "2050-07-01"), zone).toEqual(["3"]);
      expect(await onDay("is", zone, "2026-01-10"), zone).toEqual(["4"]);
    }

    // Formulas read in the reader's zone: an hour, a format, a text with
    // its offset, a text without, and a day as its midnight; a text in a
    // formula is read here, a text in a field by the engine.
    const formulas = [
      "HOUR({at})",
      "DATETIME_FORMAT({at}, 'YYYY-MM-DD HH:mm')",
      'IS_BEFORE({at}, "1955-03-10T20:00:00-05:00")',
      'IS_BEFORE({at}, "1955-03-11")',
      "IS_BEFORE({at}, {day})",
      "IS_BEFORE({at}, {said_offset})",
      "IS_BEFORE({at}, {said_local})",
    ];
    const names: string[] = [];
    for (const [index, formulaSource] of formulas.entries()) {
      const column = await addColumn(db, admin, tableId, {
        label: `f${String(index)}`,
        fieldType: "formula",
        formulaSource,
      });
      names.push(column.name);
    }
    const computed = (
      await readPage(
        db,
        (await scopeOf()).engine,
        {
          sort: [{ column: "f_id", direction: "asc" }],
          limit: 10,
          timeZone: "Europe/Paris",
        },
        { total: false },
      )
    ).rows.map((row) => names.map((name) => row[name]));
    expect(computed).toEqual([
      ["6", "1955-03-10 06:00", true, true, true, true, true],
      ["0", "1955-03-11 00:30", true, false, false, true, false],
      ["18", "2050-07-01 18:00", false, false, false, false, false],
      ["15", "2026-01-10 15:30", false, false, false, false, false],
    ]);

    // Written back in New York's wall clock, summer and winter.
    await setTableWrites(deps, admin, {
      tableId,
      update: true,
      insert: false,
      delete: false,
    });
    await updateRows(
      {
        db,
        bus: { publish: () => Promise.resolve() } as never,
        log: () => undefined,
      },
      await scopeOf(),
      [
        { rowId: "1", values: { at: "1960-07-04T16:00:00.000Z" } },
        { rowId: "3", values: { at: "2060-01-15T17:00:00.000Z" } },
      ],
      { source: "web" },
    );
    const stored = await server?.exec([
      flavor.client,
      "-uroot",
      "-prootpass",
      "-N",
      "-B",
      "erp",
      "-e",
      "select id, at from visits where id in (1, 3) order by id",
    ]);
    // The client's own warning aside, the rows as stored.
    const lines = (stored?.output ?? "")
      .split("\n")
      .filter((line) => /^\d+\t/.test(line));
    expect(lines).toEqual([
      "1\t1960-07-04 12:00:00.000000",
      "3\t2060-01-15 12:00:00.000000",
    ]);
    expect(await instants()).toMatchObject({
      "1": "1960-07-04T16:00:00.000Z",
      "3": "2060-01-15T17:00:00.000Z",
    });
    // Each statement prepared was closed once it answered: the server
    // keeps one whole until then, hundreds of megabytes for a page of
    // formulas on MariaDB.
    const prepared = await server?.exec([
      flavor.client,
      "-uroot",
      "-prootpass",
      "-N",
      "-B",
      "-e",
      "show global status like 'Prepared_stmt_count'",
    ]);
    expect(
      (prepared?.output ?? "")
        .split("\n")
        .filter((line) => line.startsWith("Prepared_stmt_count")),
    ).toEqual(["Prepared_stmt_count\t0"]);
  });

  it("compares a seal made before by its reading, then seals it in the source's zone", async () => {
    const deps = { db, key, settings };
    pools ??= new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: `Sealed visits ${flavor.engine}`,
      ...connection(),
      connectionLimit: 3,
      timeZone: "America/New_York",
    });
    const base = await insertBase(db, admin, { name: "Sealed visits" });
    const {
      tableIds: [tableId = ""],
    } = await exposeTables(deps, admin, {
      sourceId: source.id,
      baseId: base.id,
      tables: [{ schema: "erp", name: "sealed_visits" }],
    });
    const { engine } = await loadEngine(db, tableId, () => true);
    const instant = (value: unknown) => new Date(String(value)).toISOString();
    // The version before read 18:30 in New York as 18:30 in UTC.
    const before = await readByIds(
      db,
      { ...engine, secondSealReading: true },
      ["1", "2"],
      "UTC",
    );
    expect(before.map((row) => instant(row.at))).toEqual([
      "1955-03-10T18:30:00.000Z",
      "2026-01-10T14:30:00.000Z",
    ]);
    for (const row of before) {
      const sealed = sealRow(engine.table, row, 2);
      await db
        .insertInto("externalStatuses")
        .values({
          tableId,
          rowId: row.id,
          status: "locked",
          sealed,
          fingerprint: createHash("sha256")
            .update(`tableurdb-seal-2\n${sealText(sealed)}`)
            .digest("hex"),
          sealedAt: new Date(),
          sealFormat: 2,
          version: 1,
        })
        .execute();
    }
    const entry = (rowId: string) =>
      db
        .selectFrom("externalStatuses")
        .select(["sealFormat", "sealed", "drift"])
        .where("tableId", "=", tableId)
        .where("rowId", "=", rowId)
        .executeTakeFirstOrThrow();
    const sealDeps = {
      db,
      log: () => undefined,
      notify: () => Promise.resolve(),
    };
    // Found as sealed, by the reading that sealed it, then sealed again.
    await checkSeals(sealDeps, { tableId, rowIds: ["1", "2"] });
    const renewed = await entry("1");
    expect(renewed.drift).toBeNull();
    expect(renewed.sealFormat).toBe(3);
    expect(instant((renewed.sealed as Record<string, unknown>).at)).toBe(
      "1955-03-10T23:30:00.000Z",
    );
    expect((await entry("2")).drift).toBeNull();

    // Another application moves the hour: the renewed seal sees it.
    const moved = await server?.exec([
      flavor.client,
      "-uroot",
      "-prootpass",
      "erp",
      "-e",
      "update sealed_visits set at = '1955-03-10 19:30:00' where id = 1",
    ]);
    expect(moved?.exitCode, moved?.output).toBe(0);
    await checkSeals(sealDeps, { tableId, rowIds: ["1", "2"] });
    expect((await entry("1")).drift).toMatchObject({ fields: ["at"] });
    expect((await entry("2")).drift).toBeNull();
  });

  it("holds a base's tables in a database of its own, then drops what it made", async () => {
    // The account reads the client's database, and may create its own
    // beside it: a global CREATE would be refused as an administrator's.
    // The grant the guide gives: "ag" and 26 characters, a base's own
    // database, and not the client's others that start with "ag".
    const own = `tableurdb_${"_".repeat(26)}`;
    const granted = await server?.exec([
      flavor.client,
      "-uroot",
      "-prootpass",
      "-e",
      `create user 'holder'@'%' identified by 'holderpass'; grant select on erp.customers to 'holder'@'%'; grant all on \`${own}\`.* to 'holder'@'%'`,
    ]);
    expect(granted?.exitCode, granted?.output).toBe(0);
    const agenda = await server?.exec([
      flavor.client,
      "-uholder",
      "-pholderpass",
      "-e",
      "create database agenda",
    ]);
    expect(agenda?.exitCode).not.toBe(0);
    const deps = { db, key, settings };
    pools ??= new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const source = await createSource(deps, admin, {
      name: "Home",
      ...connection({ username: "holder", password: "holderpass" }),
      connectionLimit: 2,
      timeZone: "UTC",
    });
    await exerciseHostedBase({
      deps,
      admin,
      sourceId: source.id,
      dialect: flavor.engine,
      scalar: async (query) => {
        const answer = await server?.exec([
          flavor.client,
          "-uroot",
          "-prootpass",
          "-N",
          "-B",
          "-e",
          query,
        ]);
        // Its own output: the client warns about the password on the
        // other stream, which may arrive before or after.
        return answer?.stdout.trim() ?? "";
      },
    });
  });

  it("ends a read whose reader has left on the client's server", async () => {
    const local = new SourcePools({ db, key, settings, log: () => undefined });
    try {
      const { id } = await createSource({ db, key, settings }, admin, {
        name: `Left ${flavor.engine}`,
        ...connection(),
        connectionLimit: 1,
        timeZone: "UTC",
      });
      await leaveMidRead(local, id, "select sleep(12) as one", {
        text: "select 1 as one",
        values: [],
      });
    } finally {
      await local.close();
    }
  });

  it("ends no statement but the one its reader has left", async () => {
    const open = { ...settings, allowPlaintext: true };
    const local = new SourcePools({
      db,
      key,
      settings: open,
      log: () => undefined,
    });
    const relay = await startRelay({ host: "localhost", port });
    const dba = await mysql.createConnection({
      host: "localhost",
      port,
      user: "root",
      password: "rootpass",
      ssl: mysqlTls(certificate),
    });
    const other = await mysql.createConnection({
      host: "localhost",
      port,
      user: "reader",
      password: "readerpass",
      ssl: mysqlTls(certificate),
    });
    const proxy = await startRelay({ host: "localhost", port }, (said) => {
      // Past the packet's header, the protocol and the version's end.
      said.writeUInt32LE(other.threadId, said.indexOf(0, 5) + 1);
    });
    const running = async (text: string) => {
      const [rows] = await dba.query<mysql.RowDataPacket[]>(
        "select id from information_schema.processlist where user = 'reader' and info = ?",
        [text],
      );
      return rows;
    };
    const [[was]] = await dba.query<mysql.RowDataPacket[]>(
      "select @@global.server_id as id",
    );
    try {
      // In the clear, for the relay to know the order it keeps back.
      await dba.query("set global require_secure_transport = off");
      const readerOf = async (name: string, through: number) => {
        const { id } = await createSource({ db, key, settings: open }, admin, {
          name: `${name} ${flavor.engine}`,
          ...connection({
            host: "127.0.0.1",
            port: through,
            tlsCa: null,
            allowPlaintext: true,
          }),
          connectionLimit: 1,
          timeZone: "UTC",
        });
        return (text: string, left: AbortSignal) =>
          readingUntil(left, () =>
            local.read(id, (run) => run({ text, values: [] })),
          ).then(
            ([row]) => Number(row?.one),
            (error: unknown) =>
              error instanceof AppError ? error.code : String(error),
          );
      };
      const read = await readerOf("Told", relay.port);

      // The address leads to another server by then: it is told nothing,
      // and the statement goes to its end.
      const elsewhere = new AbortController();
      const third = "select sleep(3) as one";
      const started = Date.now();
      const goesOn = read(third, elsewhere.signal);
      await expect.poll(() => running(third)).toHaveLength(1);
      await dba.query("set global server_id = 4242");
      elsewhere.abort();
      expect(await goesOn).toBe("request_closed");
      expect(Date.now() - started).toBeGreaterThan(2_900);
      await dba.query("set global server_id = ?", [Number(was?.id)]);

      // A server slow to be told: its order comes once the next statement
      // runs, which another connection has.
      const page = new AbortController();
      const slow = "select sleep(7) as one";
      const late = read(slow, page.signal);
      await expect.poll(() => running(slow)).toHaveLength(1);
      relay.keepBack("kill query");
      page.abort();
      expect(await settledWithin(late, 12_000)).toBe("request_closed");
      const next = "select sleep(1) as one";
      const after = read(next, new AbortController().signal);
      await expect.poll(() => running(next)).toHaveLength(1);
      relay.tellAtLast();
      // One cut short says 1, and no error.
      expect(await after).toBe(0);

      // A proxy numbers its sessions itself: this one has the number of
      // another session, which goes on.
      const proxied = await readerOf("Proxied", proxy.port);
      const leaving = new AbortController();
      const reading = proxied(third, leaving.signal);
      await expect.poll(() => running(third)).toHaveLength(1);
      const others = other.query<mysql.RowDataPacket[]>(next);
      await expect.poll(() => running(next)).toHaveLength(1);
      leaving.abort();
      expect((await others)[0]).toEqual([{ one: 0 }]);
      expect(await reading).toBe("request_closed");
    } finally {
      await other.end();
      await proxy.close();
      await dba.query("set global server_id = ?", [Number(was?.id)]);
      await dba.query("set global require_secure_transport = on");
      await dba.end();
      await local.close();
      await relay.close();
    }
  }, 90_000);

  it("stops at the source's limit what a lock holds, and what its server leaves unanswered", async () => {
    const deps = { db, key, settings };
    const relay = await startRelay({ host: "localhost", port });
    const limited = new SourcePools({
      db,
      key,
      settings,
      log: () => undefined,
    });
    // A DBA's session that holds the table, as an ALTER TABLE does.
    const dba = await mysql.createConnection({
      host: "localhost",
      port,
      user: "root",
      password: "rootpass",
      database: "erp",
      ssl: mysqlTls(certificate),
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
      const sourceOf = async (name: string, patch: Partial<SourceConnection>) =>
        (
          await createSource(deps, admin, {
            name: `${name} ${flavor.engine}`,
            ...connection({ queryTimeoutMs: 1_000, ...patch }),
            connectionLimit: 2,
            timeZone: "UTC",
          })
        ).id;
      const locked = await sourceOf("Locked", {});
      const one = { text: "select 'yes' as answer", values: [] };
      await dba.query("lock tables invoices write");
      const lockedAt = Date.now();
      const read = await codeOf(
        limited.read(locked, (run) =>
          run({ text: "select id from invoices", values: [] }),
        ),
      );
      const write = await codeOf(
        limited.write(locked, (run) =>
          run({
            text: "update invoices set status = 'sent' where id = 1001",
            values: [],
          }),
        ),
      );
      expect(read).toBe("source_timeout");
      // MariaDB's time limit and its lock wait end in the same second:
      // either says the write could not wait.
      expect(["source_row_busy", "source_timeout"]).toContain(write);
      // Each at the lock's own limit, well before an answer is given up.
      expect(Date.now() - lockedAt).toBeLessThan(5_000);
      await dba.query("unlock tables");
      expect(await limited.read(locked, (run) => run(one))).toEqual([
        { answer: "yes" },
      ]);

      // A server that stops answering, its connections left open: both
      // connections are open, then nothing comes back.
      const frozen = await sourceOf("Frozen", {
        host: "127.0.0.1",
        port: relay.port,
      });
      const pause = { text: "select sleep(0.3) as one", values: [] };
      await Promise.all([
        limited.read(frozen, (run) => run(pause)),
        limited.read(frozen, (run) => run(pause)),
      ]);
      relay.freeze();
      const frozenAt = Date.now();
      const lost = await Promise.all([
        codeOf(limited.read(frozen, (run) => run(one))),
        codeOf(limited.write(frozen, (run) => run(one))),
      ]);
      expect(lost).toEqual(["source_timeout", "source_timeout"]);
      expect(Date.now() - frozenAt).toBeLessThan(10_000);
      relay.thaw();
      // The connections lost were closed, not given back.
      expect(
        await settledWithin(
          limited.read(frozen, (run) => run(one)),
          20_000,
        ),
      ).toEqual([{ answer: "yes" }]);
    } finally {
      await dba.query("unlock tables").catch(() => undefined);
      await dba.end();
      await relay.close();
      await limited.close();
    }
  }, 120_000);
});

describe("placeholders for MySQL", () => {
  it("become positional, quoted text left alone", () => {
    expect(
      toPositional({
        text: `select json_extract(x, '$[0]'), "a$1", $2, $1, $2 from t where y = 'it''s $1'`,
        values: ["one", "two"],
      }),
    ).toEqual({
      text: `select json_extract(x, '$[0]'), "a$1", ?, ?, ? from t where y = 'it''s $1'`,
      values: ["two", "one", "two"],
    });
  });
});

describe("MySQL administrator accounts", () => {
  it("are told apart from dedicated ones by their global grants", () => {
    expect(
      isAdministrator([
        "GRANT USAGE ON *.* TO `reader`@`%`",
        "GRANT SELECT, UPDATE (`status`) ON `erp`.`invoices` TO `reader`@`%`",
      ]),
    ).toBe(false);
    for (const grant of [
      "GRANT SELECT ON *.* TO `reader`@`%`",
      "GRANT SELECT, INSERT, UPDATE, DELETE ON *.* TO `app`@`%`",
      "GRANT SHOW DATABASES ON *.* TO `app`@`%`",
      "GRANT ALL PRIVILEGES ON *.* TO `root`@`%` WITH GRANT OPTION",
      "GRANT SELECT ON *.* TO `r`@`%` WITH GRANT OPTION",
      "GRANT SUPER ON *.* TO `ops`@`%`",
      "GRANT CREATE USER ON *.* TO `ops`@`%`",
      "GRANT SELECT, CREATE, DROP ON *.* TO `ops`@`%`",
      "GRANT SYSTEM_VARIABLES_ADMIN ON *.* TO `ops`@`%`",
    ]) {
      expect(isAdministrator([grant]), grant).toBe(true);
    }
  });
});
