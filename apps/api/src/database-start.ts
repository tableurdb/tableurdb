/**
 * What a process does to its database before it serves. Migrations are the
 * owner's: an application that signs in as a role of its own (ADR 0119)
 * changes nothing there, and only checks that they have run.
 */
import {
  assertKnownMigrations,
  type Database,
  knownMigrations,
  migrateDb,
} from "@tableurdb/db";
import { randomBytes } from "node:crypto";
import type pg from "pg";
import { loggedError } from "./logged-error.js";
import { migrationsCurrent } from "./readiness.js";
import { migrateQueue, type QueueLog } from "./queue/worker.js";

/** The migrations this version needs have not run on the database. */
export class DatabaseNotPrepared extends Error {
  constructor() {
    super(
      "This database has not been brought to this version, and the role TableurDB signs in as cannot do it. Run `tableurdb database prepare` with the owner's address (docs/operations.md).",
    );
    this.name = "DatabaseNotPrepared";
  }
}

/**
 * What the pool and the driver say without a code, in words of their own,
 * and the system's code for the same: nothing came back in the time a
 * connection is given (a machine that is off, a network that drops what it is
 * sent), or it was closed before the sign-in (a forwarder whose server is
 * not up).
 */
const CODE_OF_WORDS = new Map([
  ["Connection terminated due to connection timeout", "ETIMEDOUT"],
  ["Connection terminated unexpectedly", "ECONNRESET"],
]);

/**
 * The start got no connection to its database: PostgreSQL is not there,
 * refused the sign-in, or its TLS did not hold. Nothing was asked of it,
 * so there is nothing to tell through it either. Says the code of what
 * failed, never its words, which may quote the address or the role.
 */
export class NoDatabaseConnection extends Error {
  readonly code: string | undefined;

  constructor(cause: unknown) {
    const code =
      loggedError(cause).code ??
      (cause instanceof Error ? CODE_OF_WORDS.get(cause.message) : undefined);
    super(
      `TableurDB got no connection to its database${code ? ` (${code})` : ""}. Check that PostgreSQL runs and answers at the address in DATABASE_URL, and that the user, the password and the TLS settings given there are the server's.`,
      { cause },
    );
    this.name = "NoDatabaseConnection";
    this.code = code;
  }
}

/** How long a message sent on one connection may take to reach another. */
const SESSION_PROBE_MS = 10_000;

/** The database is reached through a pooler that lends a server for each transaction. */
export class PooledConnection extends Error {
  constructor() {
    super(
      "TableurDB needs connections that keep their session on PostgreSQL: a message sent on one did not reach another that listened, as happens behind a pooler that lends a server for each transaction (PgBouncer in transaction mode, a provider's pooled address). Give DATABASE_URL the server's own address, or a pooler's in session mode (docs/operations.md).",
    );
    this.name = "PooledConnection";
  }
}

/**
 * Refuses connections that keep no session (ADR 0172). The bus hears what
 * other processes send, and the migrations, the queue's workers and a
 * copy's refresh hold locks as long as their session lasts: behind a
 * pooler that lends a server for each transaction, a connection that
 * listens hears nothing another sends, and a lock goes with a server the
 * pooler closes.
 */
export async function assertSessionConnection(
  pool: { connect(): Promise<pg.PoolClient> },
  waitMs = SESSION_PROBE_MS,
): Promise<void> {
  const channel = `tableurdb_probe_${randomBytes(8).toString("hex")}`;
  // The start's first connection: what refuses it is said apart.
  const listener = await pool.connect().catch((error: unknown) => {
    throw new NoDatabaseConnection(error);
  });
  let timer: NodeJS.Timeout | undefined;
  let hear: (message: pg.Notification) => void = () => undefined;
  const heard = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, waitMs);
    hear = (message) => {
      if (message.channel === channel) resolve(true);
    };
  });
  listener.on("notification", hear);
  try {
    await listener.query(`listen ${channel}`);
    const sender = await pool.connect();
    try {
      await sender.query("select pg_notify($1, '')", [channel]);
    } finally {
      sender.release();
    }
    if (!(await heard)) throw new PooledConnection();
    await listener.query(`unlisten ${channel}`);
    listener.release();
  } catch (error) {
    // A connection left listening, or lent by a pooler, is not given back.
    listener.release(true);
    throw error;
  } finally {
    clearTimeout(timer);
    listener.off("notification", hear);
  }
}

/**
 * What a server that is on its way up refuses a connection with: nothing
 * listens yet, its socket is not made, it is starting or recovering, its
 * machine or its name is not on the network yet, or what forwards to it closes
 * the connection.
 */
const COMING_UP = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOENT",
  "57P03",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
]);

const ASKED_AGAIN_MS = 1_000;

/**
 * `assertSessionConnection`, asked again for `withinMs` of a server that is
 * on its way up; `waiting` is told once. A sign-in it refuses, or a name
 * nobody knows, is refused at once: time would change nothing of it.
 */
export async function awaitSessionConnection(
  pool: { connect(): Promise<pg.PoolClient> },
  withinMs: number,
  waiting: (code: string) => void,
): Promise<void> {
  const until = Date.now() + withinMs;
  for (let told = false; ; told = true) {
    try {
      await assertSessionConnection(pool);
      return;
    } catch (error) {
      const code =
        error instanceof NoDatabaseConnection ? error.code : undefined;
      if (!code || !COMING_UP.has(code) || Date.now() >= until) throw error;
      if (!told) waiting(code);
    }
    await new Promise((resolve) => setTimeout(resolve, ASKED_AGAIN_MS));
  }
}

/**
 * Whether this session's role owns the tables. A database with no such
 * function is one this version has not migrated yet, or an empty one: the
 * role that may make tables there brings it to this version, and another
 * is told who can (`assertPrepared`).
 */
export async function signsInAsOwner(
  pool: Pick<pg.Pool, "query">,
): Promise<boolean> {
  const found = await pool.query<{ fn: string | null }>(
    "select to_regprocedure('public.tableurdb_role_owns_store(name)')::text as fn",
  );
  if (!found.rows[0]?.fn) {
    const { rows } = await pool.query<{ may: boolean }>(
      `select has_schema_privilege(oid, 'CREATE') as may
         from pg_namespace where nspname = 'public'`,
    );
    return rows[0]?.may !== false;
  }
  const { rows } = await pool.query<{ owns: boolean }>(
    "select public.tableurdb_role_owns_store(current_user) as owns",
  );
  return rows[0]?.owns === true;
}

/**
 * Refuses to start on a database a version behind this one, or one a
 * newer version brought further, as the owner's migrations refuse it.
 */
export async function assertPrepared(
  pool: Pick<pg.Pool, "query">,
): Promise<void> {
  const { rows } = await pool
    .query<{ name: string; checksum: string }>(
      "select name, checksum from schema_migrations",
    )
    .catch((error: unknown) => {
      // No such table, or no right to read it: `prepare` makes the one and
      // gives the other.
      const { code } = loggedError(error);
      if (code === "42P01" || code === "42501") throw new DatabaseNotPrepared();
      throw error;
    });
  const known = await knownMigrations();
  assertKnownMigrations(
    known,
    new Map(rows.map((row) => [row.name, row.checksum])),
  );
  const applied = rows.map((row) => row.name);
  if (
    !migrationsCurrent(
      applied,
      known.map((migration) => migration.name),
    )
  ) {
    throw new DatabaseNotPrepared();
  }
}

/**
 * Writes down, before the process answers anyone, that this database is
 * served. A restore takes the row out of what it gives, and the one after it
 * goes by it (`scripts/restore-switch.sh`): a database with no such row was
 * used by nobody, and one that has it may hold someone's work. Written first:
 * what anyone writes after it is never kept without it.
 */
export async function markServed(db: Database, now: Date): Promise<void> {
  await db
    .insertInto("instanceSettings")
    .values({ key: "servedSince", value: JSON.stringify(now.toISOString()) })
    .onConflict((conflict) => conflict.column("key").doNothing())
    .execute();
}

/** The migrations and the queue's schema: the owner's work. */
export async function migrateStore(
  pool: pg.Pool,
  connectionString: string,
  log: QueueLog,
): Promise<void> {
  // An operator accepts what a migration's check refused by naming it.
  await migrateDb(pool, undefined, {
    accept: process.env.TABLEURDB_ACCEPT_UPGRADE,
  });
  await migrateQueue(connectionString, log);
}
