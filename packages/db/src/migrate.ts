/**
 * Applies the plain SQL migrations in `migrations/` (ADR 0004). The SQL is
 * the only source of truth: no schema is diffed from TypeScript.
 *
 * - A server older than the migrations can run on is refused first, with
 *   nothing written.
 * - Files run in name order, each in one transaction.
 * - An advisory lock keeps two starting instances from migrating at once.
 * - Each applied file is recorded with its SHA-256; a file that changed
 *   after it was applied stops the start, and so does a database that
 *   knows a migration this code does not.
 * - A migration that may refuse a database says so in a file beside it,
 *   `NNNN_name.check.sql`, asked of every pending migration before the
 *   first of them runs: an upgrade that is refused changes nothing, and
 *   the version before starts again on the same data (ADR 0106). An
 *   operator who has read what a check refuses accepts it by naming the
 *   migration (`accept`, from TABLEURDB_ACCEPT_UPGRADE): the checks read
 *   the names as the setting `tableurdb.accept_upgrade` (ADR 0131).
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type pg from "pg";

/**
 * Set by the API's production build, which copies the migrations next to
 * the bundle. From sources (tsx, Vitest) the constant does not exist.
 */
declare const __TABLEURDB_MIGRATIONS__: string | undefined;

const LOCK = "tableurdb.migrations";
const FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
const CHECK = ".check.sql";
/** The oldest server every migration runs on, as `server_version_num`. */
const OLDEST_POSTGRES = 160_000;

function migrationsFolder(): string {
  const bundled =
    typeof __TABLEURDB_MIGRATIONS__ === "string"
      ? __TABLEURDB_MIGRATIONS__
      : undefined;
  return fileURLToPath(new URL(bundled ?? "../migrations", import.meta.url));
}

type Migration = {
  name: string;
  sql: string;
  checksum: string;
  /** What it asks of the database before any pending migration runs. */
  check: string | null;
};

async function readMigrations(folder: string): Promise<Migration[]> {
  const present = await readdir(folder);
  const files = present.filter((name) => FILE.test(name));
  files.sort();
  return Promise.all(
    files.map(async (file) => {
      const name = file.slice(0, -".sql".length);
      const sql = await readFile(`${folder}/${file}`, "utf8");
      return {
        name,
        sql,
        checksum: createHash("sha256").update(sql).digest("hex"),
        check: present.includes(`${name}${CHECK}`)
          ? await readFile(`${folder}/${name}${CHECK}`, "utf8")
          : null,
      };
    }),
  );
}

/**
 * An upgrade a pending migration's check refused, before any of them
 * ran. Its message ends with what the check raised: what to do first,
 * with the version before.
 */
export class UpgradeRefused extends Error {
  constructor(
    readonly migration: string,
    cause: unknown,
  ) {
    const reason = cause instanceof Error ? cause.message : "its check failed";
    super(
      `Upgrade refused by ${migration}, before anything was changed: ${reason}`,
      { cause },
    );
    this.name = "UpgradeRefused";
  }
}

/**
 * A migration that failed as it ran: nothing of it was kept, and the
 * migrations of this upgrade before it were (`kept`), each in its own
 * transaction. Its message names it, never what PostgreSQL said: that
 * may quote a value.
 */
export class MigrationFailed extends Error {
  constructor(
    readonly migration: string,
    readonly kept: readonly string[],
    cause: unknown,
  ) {
    super(`Migration ${migration} failed`, { cause });
    this.name = "MigrationFailed";
  }
}

/** A server the migrations cannot run on: nothing was asked of it. */
export class PostgresTooOld extends Error {
  constructor(version: string) {
    const number = Number(version);
    const found = /^\d+$/.test(version)
      ? `PostgreSQL ${String(Math.floor(number / 10_000))}.${String(number % 10_000)}`
      : "a PostgreSQL of unknown version";
    super(
      `This server is ${found}, and TableurDB needs PostgreSQL 16 or later. Nothing was changed: upgrade the server, then start again.`,
    );
    this.name = "PostgresTooOld";
  }
}

/** A database a newer version brought further than this one goes. */
export class DatabaseNewer extends Error {
  constructor(readonly unknown: readonly string[]) {
    super(
      `The database has migrations this version does not know: ${unknown.join(", ")}. A newer version of TableurDB was started on it, and nothing was changed: start that version again, or restore the backup taken before it.`,
    );
    this.name = "DatabaseNewer";
  }
}

/** What every database of 0.32.0 and later has run first. */
const FIRST = "0000_schema";
/** What every database made before 0.32.0 had run first. */
const FIRST_BEFORE = "0000_identity_catalog";

/**
 * A database made before 0.32.0, under the product's former name: that
 * version began its schema anew (ADR 0222), and takes nothing over.
 */
export class DatabaseFromBefore extends Error {
  constructor() {
    super(
      "This database was made by a version before 0.32.0, which TableurDB does not upgrade. Nothing was changed: start that version again on it, or give TableurDB an empty database.",
    );
    this.name = "DatabaseFromBefore";
  }
}

/**
 * Refuses a database whose recorded migrations this version cannot stand
 * on, whoever signs in: one made before 0.32.0, one a newer version brought
 * further, or one whose migration changed after it ran. `applied` maps each name to its checksum.
 */
export function assertKnownMigrations(
  known: ReadonlyArray<Pick<Migration, "name" | "checksum">>,
  applied: ReadonlyMap<string, string>,
): void {
  if (applied.has(FIRST_BEFORE) && !applied.has(FIRST)) {
    throw new DatabaseFromBefore();
  }
  const names = new Set(known.map((migration) => migration.name));
  const unknown = [...applied.keys()].filter((name) => !names.has(name));
  if (unknown.length > 0) throw new DatabaseNewer(unknown);
  for (const migration of known) {
    const checksum = applied.get(migration.name);
    if (checksum !== undefined && checksum !== migration.checksum) {
      throw new Error(
        `Migration ${migration.name} changed after it was applied`,
      );
    }
  }
}

async function assertSupportedServer(client: pg.PoolClient): Promise<void> {
  const answer = await client.query<{ version: string }>(
    `select current_setting('server_version_num') as version`,
  );
  const version = answer.rows[0]?.version ?? "";
  if (!/^\d+$/.test(version) || Number(version) < OLDEST_POSTGRES) {
    throw new PostgresTooOld(version);
  }
}

/** Migrations named as their number or their whole name, by commas. */
const ACCEPTED = /^(\d{4}(_[a-z0-9_]+)?)(,\d{4}(_[a-z0-9_]+)?)*$/;

/** What an operator accepts, read strictly: a list it cannot misread. */
export function acceptedUpgrades(value: string | undefined): string {
  const said = (value ?? "").replace(/\s+/g, "");
  if (said === "") return "";
  if (said.length > 400 || !ACCEPTED.test(said)) {
    throw new Error(
      "TABLEURDB_ACCEPT_UPGRADE names the migrations whose check is accepted, by number and commas: 0150, or 0150,0151",
    );
  }
  return said;
}

/**
 * Asks the check of each pending migration that has one, in a
 * transaction that may only read. A check refuses by raising.
 */
async function askChecks(
  client: pg.PoolClient,
  pending: readonly Migration[],
  accept: string,
): Promise<void> {
  for (const migration of pending) {
    if (migration.check === null) continue;
    await client.query("begin transaction read only");
    try {
      await client.query(
        "select set_config('tableurdb.accept_upgrade', $1, true)",
        [accept],
      );
      await client.query(migration.check);
    } catch (error) {
      throw new UpgradeRefused(migration.name, error);
    } finally {
      await client.query("rollback");
    }
  }
}

/** The migration names this process knows, in the order it applies them. */
export async function migrationNames(): Promise<string[]> {
  return (await knownMigrations()).map((file) => file.name);
}

/** The migrations this process knows, each with its checksum. */
export async function knownMigrations(): Promise<
  Array<Pick<Migration, "name" | "checksum">>
> {
  const files = await readMigrations(migrationsFolder());
  return files.map(({ name, checksum }) => ({ name, checksum }));
}

/** Applies the pending migrations; returns the names it applied. */
export async function migrateDb(
  pool: pg.Pool,
  folder: string = migrationsFolder(),
  options: { accept?: string } = {},
): Promise<string[]> {
  const accept = acceptedUpgrades(options.accept);
  const migrations = await readMigrations(folder);
  const client = await pool.connect();
  const ran: string[] = [];
  try {
    await assertSupportedServer(client);
  } catch (error) {
    client.release();
    throw error;
  }
  try {
    // A migration takes the time it needs: the pool's limits are for
    // requests, and an index built on a large table outlasts them.
    await client.query(`set statement_timeout = 0`);
    await client.query(`set lock_timeout = 0`);
    await client.query(`select pg_advisory_lock(hashtext($1))`, [LOCK]);
    await client.query(`
      create table if not exists schema_migrations (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )
    `);
    const applied = new Map(
      (
        await client.query<{ name: string; checksum: string }>(
          `select name, checksum from schema_migrations`,
        )
      ).rows.map((row) => [row.name, row.checksum]),
    );
    assertKnownMigrations(migrations, applied);
    const pending = migrations.filter(
      (migration) => !applied.has(migration.name),
    );
    // A database that holds nothing has nothing a check could refuse,
    // and none of the tables a check reads.
    if (applied.size > 0) await askChecks(client, pending, accept);
    for (const migration of pending) {
      await client.query("begin");
      try {
        await client.query(migration.sql);
        await client.query(
          `insert into schema_migrations (name, checksum) values ($1, $2)`,
          [migration.name, migration.checksum],
        );
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw new MigrationFailed(migration.name, [...ran], error);
      }
      ran.push(migration.name);
    }
  } finally {
    await client
      .query(`select pg_advisory_unlock(hashtext($1))`, [LOCK])
      .catch(() => undefined);
    // Closed rather than given back to the pool: it no longer has the limits
    // of the pool's others.
    client.release(true);
  }
  return ran;
}
