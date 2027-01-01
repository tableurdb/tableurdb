import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { createDb, grantRuntimeRole, migrateDb } from "@tableurdb/db";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { migrateQueue } from "./queue/worker.js";

const TEMPLATE_DATABASE = "tableurdb_template";
const RUNTIME_ROLE = "tableurdb_app";

async function waitForNoSessions(databaseUrl: string): Promise<void> {
  const target = new URL(databaseUrl);
  const name = target.pathname.slice(1);
  const admin = new URL(databaseUrl);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const { rows } = await client.query<{ count: number }>(
        "select count(*)::int as count from pg_stat_activity where datname = $1",
        [name],
      );
      if ((rows[0]?.count ?? 0) === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Sessions still open on ${name}`);
  } finally {
    await client.end();
  }
}

export default async function setup(
  project: TestProject,
): Promise<() => Promise<void>> {
  const container = await new PostgreSqlContainer("postgres:18")
    .withDatabase("tableurdb")
    .withUsername("tableurdb")
    .withPassword("tableurdb")
    .start();
  // A server whose defaults are not TableurDB's, as an operator's own may
  // be (postgresql.conf): a zone with summer time and an offset 45 minutes
  // past the hour, day-first dates, intervals and bytes written
  // otherwise, backslashes as escapes, short floats, serializable
  // transactions, a schema before public. Every test runs on it: what a
  // connection reads and writes must not depend on them (`sessionPool`).
  const server = new pg.Client({
    connectionString: container.getConnectionUri(),
  });
  await server.connect();
  try {
    for (const setting of [
      "timezone = 'Pacific/Chatham'",
      "datestyle = 'SQL, DMY'",
      "intervalstyle = 'sql_standard'",
      "bytea_output = 'escape'",
      "standard_conforming_strings = off",
      "extra_float_digits = 0",
      "default_transaction_isolation = 'serializable'",
      "transform_null_equals = on",
    ]) {
      await server.query(`alter system set ${setting}`);
    }
    await server.query("select pg_reload_conf()");
    // A schema of the owner's name, as PostgreSQL advises for a role's own
    // objects: first on the default path, it would take every table a
    // migration makes.
    await server.query(`create schema "${container.getUsername()}"`);
  } finally {
    await server.end();
  }

  const { pool, close } = createDb(container.getConnectionUri());
  try {
    await migrateDb(pool);
  } finally {
    await close();
  }
  const quiet = () => undefined;
  await migrateQueue(container.getConnectionUri(), {
    error: quiet,
    warn: quiet,
    info: quiet,
    debug: quiet,
  });
  // The role the tests sign in as, which owns no table (ADR 0119).
  const owner = new pg.Client({
    connectionString: container.getConnectionUri(),
  });
  await owner.connect();
  try {
    await owner.query(
      `create role ${RUNTIME_ROLE} login password '${RUNTIME_ROLE}'`,
    );
    await grantRuntimeRole(owner, RUNTIME_ROLE);
  } finally {
    await owner.end();
  }
  // A closed pool returns before the server ends its sessions; a template
  // must have none.
  await waitForNoSessions(container.getConnectionUri());
  await container.snapshot(TEMPLATE_DATABASE);

  const admin = new URL(container.getConnectionUri());
  admin.pathname = "/postgres";
  project.provide("adminUrl", admin.toString());
  project.provide("templateDatabase", TEMPLATE_DATABASE);

  return async () => {
    await container.stop();
  };
}
