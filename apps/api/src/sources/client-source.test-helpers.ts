/**
 * A client's PostgreSQL database on the suites' server, declared as the
 * source of a base of its own, with one table exposed: what a test of a
 * client's table starts from.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import pg from "pg";
import { inject } from "vitest";
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { keyRing } from "../auth/key-ring.js";
import { addColumn, insertBase } from "../data/schema-ops.js";
import {
  loadRowScope,
  type RowScope,
  type RowServiceDeps,
} from "../services/rows.js";
import { createTestDatabase } from "../test-database.js";
import { exposeTables, setTableWrites } from "./expose.js";
import { setSourcePools, SourcePools } from "./pools.js";
import { createSource, type SourceDeps } from "./sources.js";

export type ClientSource = {
  db: Database;
  /** Where that database is, for a queue of its own. */
  url: string;
  actor: string;
  /** The base the table is exposed in, and the source it is read from. */
  baseId: string;
  sourceId: string;
  /** What the sources' own functions ask for. */
  deps: SourceDeps;
  tableId: string;
  /** The administrator's, as an owner of the base. */
  scope: RowScope;
  /** The client's database, as its own administrator sees it. */
  client: pg.Client;
  /** The account the source signs in with. */
  role: string;
  /** The replica's, when the source has one. */
  replica: pg.Client | undefined;
  /** A field of the exposed table, by its column's name in the client's. */
  field: (physical: string) => string;
  /** The text fields kept in TableurDB's database, as `kept` named them. */
  kept: readonly string[];
  services: () => RowServiceDeps;
  /** The steps on the trail of the last write of a row, in order. */
  steps: (rowId: string) => Promise<string[]>;
  close: () => Promise<void>;
};

export async function clientSource(options: {
  name: string;
  /** What makes the client's table; `role` is the source's account. */
  tables: (role: string) => readonly string[];
  table: string;
  /** The writes the table takes; none when left out. */
  writes?: { update: boolean; insert: boolean; delete: boolean };
  /** What makes a replica's table, when the source has one. */
  replica?: (role: string) => readonly string[];
  /** Labels of text fields kept in TableurDB's database (ADR 0046). */
  kept?: readonly string[];
  /** What the client's database writes its texts in; UTF8 by default. */
  encoding?: string;
}): Promise<ClientSource> {
  const settings = {
    allows: () => true,
    allowedHosts: [],
    allowPlaintext: true,
  };
  const key = keyRing(randomBytes(32));
  const url = new URL(inject("adminUrl"));
  const suffix = randomBytes(4).toString("hex");
  const name = `${options.name}_${suffix}`;
  const role = `${options.name}_writer_${suffix}`;
  const databases = options.replica ? [name, `${name}_replica`] : [name];
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  await admin.query(`create role ${role} login password 'writerpass'`);
  const clients: pg.Client[] = [];
  for (const [index, database] of databases.entries()) {
    await admin.query(
      options.encoding
        ? `create database ${database} encoding '${options.encoding}' locale 'C' template template0`
        : `create database ${database}`,
    );
    const client = new pg.Client({
      connectionString: Object.assign(new URL(url), {
        pathname: `/${database}`,
      }).href,
    });
    await client.connect();
    clients.push(client);
    const make = index === 0 ? options.tables : options.replica;
    await client.query((make?.(role) ?? []).join("; "));
  }
  const control = await createTestDatabase(options.name);
  const db = control.db;
  const actor = (
    await db
      .insertInto("users")
      .values({ email: "admin@example.com", displayName: "Admin" })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
  await giveInstanceRole(db, actor, "administrator");
  const deps = { db, key, settings };
  const source = await createSource(deps, actor, {
    name: options.name,
    engine: "postgres",
    host: url.hostname,
    port: Number(url.port),
    database: name,
    username: role,
    password: "writerpass",
    tlsCa: null,
    allowPlaintext: true,
    connectionLimit: 4,
    queryTimeoutMs: 15_000,
    timeZone: "UTC",
    ...(options.replica
      ? {
          replicaHost: url.hostname,
          replicaPort: Number(url.port),
          replicaDatabase: `${name}_replica`,
        }
      : {}),
  });
  const pools = new SourcePools({ db, key, settings, log: () => undefined });
  setSourcePools(pools);
  const base = await insertBase(db, actor, { name: options.name });
  const {
    tableIds: [tableId = ""],
  } = await exposeTables(deps, actor, {
    sourceId: source.id,
    baseId: base.id,
    tables: [{ schema: "public", name: options.table }],
  });
  if (options.writes) {
    await setTableWrites(deps, actor, { tableId, ...options.writes });
  }
  const kept: string[] = [];
  for (const label of options.kept ?? []) {
    kept.push(
      (await addColumn(db, actor, tableId, { label, fieldType: "text" })).name,
    );
  }
  const scope = await loadRowScope(
    db,
    {
      userId: actor,
      bindings: [{ role: "owner", scope: "base", scopeId: base.id }],
    },
    await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow(),
  );
  const [client, replica] = clients;
  if (!client) throw new Error("no client database");
  return {
    db,
    url: control.url,
    actor,
    baseId: base.id,
    sourceId: source.id,
    deps,
    tableId,
    scope,
    client,
    role,
    replica,
    kept,
    field: (physical) =>
      scope.engine.table.columns.find(
        (column) => column.physical?.name === physical,
      )?.name ?? physical,
    services: () => ({
      db,
      bus: { publish: () => Promise.resolve() } as never,
      log: () => undefined,
    }),
    steps: async (rowId) => {
      const last = await db
        .selectFrom("externalWrites")
        .select("id")
        .where("tableId", "=", tableId)
        .where("rowId", "=", rowId)
        .orderBy("requestedAt", "desc")
        .executeTakeFirstOrThrow();
      const steps = await db
        .selectFrom("externalWriteSteps")
        .select("step")
        .where("writeId", "=", last.id)
        .orderBy("at")
        .execute();
      return steps.map((row) => row.step);
    },
    close: async () => {
      setSourcePools(undefined);
      await pools.close();
      await control.close();
      for (const each of clients) await each.end();
      for (const database of databases) {
        await admin.query(`drop database if exists ${database} with (force)`);
      }
      await admin.query(`drop role if exists ${role}`);
      await admin.end();
    },
  };
}
