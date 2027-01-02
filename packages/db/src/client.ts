import { AsyncLocalStorage } from "node:async_hooks";
import {
  CamelCasePlugin,
  CompiledQuery,
  Kysely,
  type PostgresCursor,
  PostgresDialect,
  type PostgresDialectConfig,
  PostgresDriver,
  type PostgresPool,
  type PostgresPoolClient,
  type PostgresQueryResult,
  type Transaction,
} from "kysely";
import pg from "pg";
import Cursor from "pg-cursor";
import { JsonValuesPlugin } from "./json-values.js";
import type { DB } from "./types.generated.js";

// `pg` reads these two types in the server's local time zone; TableurDB
// keeps dates as written and reads a timestamp without zone as UTC.
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value);
pg.types.setTypeParser(
  pg.types.builtins.TIMESTAMP,
  (value: string) => new Date(`${value.replace(" ", "T")}Z`),
);

/**
 * The catalog, through Kysely. Property names are camelCase in TypeScript
 * and snake_case in PostgreSQL. User tables never go through this mapping:
 * their rows are read and written with `runStatement`.
 */
export type Database = Kysely<DB>;
export type Tx = Transaction<DB>;
/** The database, or an open transaction on it. */
export type Executor = Kysely<DB>;

type Statement = { text: string; values: readonly unknown[] };

/**
 * How long a query waits for a connection: to open one, or for one of the
 * pool's to come free. Past it the query fails, and so does the request,
 * rather than hang for as long as the database is out of reach (a network
 * that drops packets) or every connection is busy.
 */
export const POOL_WAIT_MS = 30_000;

/** The pool's own limit on a statement that sets none: the server ends it. */
const STATEMENT_MS = 60_000;

/**
 * How much longer than the server's limit on a statement its answer is
 * waited for. The server's limit answers first, with its own error; this
 * one frees a request whose server, or the network to it, stops answering
 * without closing anything: a host that froze, a failover that drops
 * what it is sent.
 */
export const ANSWER_GRACE_MS = 5_000;

/** How long a statement that sets no limit of its own may stay unanswered. */
export const ANSWER_MS = STATEMENT_MS + ANSWER_GRACE_MS;

/**
 * What every connection TableurDB keeps open asks of the system: once the
 * server has said nothing for this long, check that it is still there. A
 * server whose host is gone, or a firewall that forgot a connection left
 * idle, is then found in seconds rather than by the next statement, or
 * never by a connection that only listens.
 */
export const KEEP_ALIVE = {
  keepAlive: true,
  keepAliveInitialDelayMillis: 30_000,
} as const;

/** The server's own limits on what a session does, in milliseconds. */
export type SessionLimits = {
  statementMs?: number;
  lockMs?: number;
  idleInTransactionMs?: number;
};

/**
 * The limits of the pools the requests and the queue's jobs share: a
 * backstop for work that does not set its own (reads use `readWithin`,
 * 15 s). A lock wait gives the connection back sooner, and a transaction
 * that has stopped running statements gives its locks back. A connection
 * opened beside the pools, for a work of its own, is not cut off.
 */
export const REQUEST_SESSION: SessionLimits = {
  statementMs: STATEMENT_MS,
  lockMs: 15_000,
  idleInTransactionMs: 60_000,
};

/**
 * What every session on TableurDB's own database reads and writes with,
 * whatever the server, the database or the role set (postgresql.conf,
 * ALTER DATABASE … SET, ALTER ROLE … SET): instants that add and subtract
 * in UTC, as on every engine (ADR 0005), dates in ISO (the driver reads no
 * other), a backslash as itself in a literal (`escape '\'`), and each
 * statement seeing what was committed before it (a count or a lock that
 * waited reads what it waited for), its tables found in public, never in
 * a schema of the role's name nor a temporary table first. No statement
 * is compiled to machine code (`jit`): a page of lookups, rollups and
 * formulas over them is one wide statement of many small subqueries,
 * and compiling it took seconds where reading it took milliseconds,
 * past the read's time limit. No session is ended for having nothing to
 * say (`idle_session_timeout`): the pool closes those it does not need, and
 * the others are kept to hold a lock, or to listen.
 */
const SESSION = [
  "set timezone = 'UTC'",
  "set datestyle = 'ISO, MDY'",
  "set standard_conforming_strings = on",
  "set default_transaction_isolation = 'read committed'",
  "set search_path = public, pg_temp",
  "set jit = off",
  "set idle_session_timeout = 0",
];

/**
 * Gives a connection just signed in what every session has, and its limits,
 * before anything else is asked of it. A session's own settings win over the
 * server's and the role's. They are not asked as the connection opens: a
 * pooler in session mode refuses there a setting it does not know.
 */
async function openSession(
  client: pg.ClientBase,
  limits: SessionLimits = {},
  waitMs = POOL_WAIT_MS,
): Promise<void> {
  const limit = (name: string, ms: number | undefined) =>
    ms === undefined ? [] : [`set ${name} = ${String(ms)}`];
  const opening: pg.QueryConfig & { query_timeout: number } = {
    text: [
      ...SESSION,
      ...limit("statement_timeout", limits.statementMs),
      ...limit("lock_timeout", limits.lockMs),
      ...limit(
        "idle_in_transaction_session_timeout",
        limits.idleInTransactionMs,
      ),
    ].join("; "),
    // A pooler that has no server to lend takes the connection and answers
    // nothing: waited for no longer than a connection is.
    query_timeout: waitMs,
  };
  await client.query(opening);
}

/**
 * A pool on TableurDB's own database: nobody is given one of its connections
 * before its session is opened, and one whose session cannot be is none.
 */
export function sessionPool(
  config: pg.PoolConfig,
  limits?: SessionLimits,
): pg.Pool {
  // The pool waits for what this answers, which its type does not say.
  const onConnect = (client: pg.ClientBase): unknown =>
    openSession(client, limits, config.connectionTimeoutMillis);
  return new pg.Pool({ ...config, onConnect });
}

/** Signs in a connection of its own, beside the pools, as theirs are. */
export async function connectSession(
  client: pg.Client,
  limits?: SessionLimits,
): Promise<void> {
  await client.connect();
  try {
    await openSession(client, limits);
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
}

/** What pg_stat_activity and a slow-statement log call this process. */
const APPLICATION_NAME = "tableurdb-api";

/**
 * TableurDB's database gave no connection, or ended the one a statement
 * ran on. It does not answer, refuses the sign-in, or has none left:
 * nothing was sent. Or it stopped, restarted or was told to end the
 * session, or the network between them broke, under a statement: what
 * that statement's transaction had not committed is rolled back with the
 * session. Or it left a statement unanswered (`Unanswered`), and the pool
 * ended the connection itself. The cause says which.
 */
export class DatabaseUnreachable extends Error {
  constructor(cause: unknown) {
    super("The database gave no connection, or ended the one in use", {
      cause,
    });
    this.name = "DatabaseUnreachable";
  }
}

/**
 * The server left a statement unanswered past its limit and the grace
 * after it, and the pool ended the connection rather than wait. Whether
 * the server ran the statement is not known, as when a network breaks.
 */
class Unanswered extends Error {
  readonly code = "ETIMEDOUT";

  constructor(cause: unknown) {
    super("The database left a statement unanswered", { cause });
    this.name = "Unanswered";
  }
}

const answerLimit = new AsyncLocalStorage<number>();

/**
 * Runs `work` with its own limit on how long the server may leave one of
 * its statements unanswered, where the pool's is too long (a probe
 * nobody waits for any more) or too short (a statement given more time
 * on the server).
 */
export function answeredWithin<T>(
  limitMs: number,
  work: () => Promise<T>,
): Promise<T> {
  return answerLimit.run(limitMs, work);
}

/** Whoever asked for a read has left: nobody waits for its answer. */
export class ReaderLeft extends Error {
  constructor(cause?: unknown) {
    super("Whoever asked for the read has left", { cause });
    this.name = "ReaderLeft";
  }
}

const reader = new AsyncLocalStorage<AbortSignal>();

/**
 * Runs `work` for a reader who may leave: once `left` is aborted, the reads
 * it has under way (`readWithin`) are stopped on the server too, and those
 * to come are not begun. Work that writes is never run so: it would stop
 * between two of its steps.
 */
export function readingUntil<T>(
  left: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  return reader.run(left, work);
}

/** Aborted once whoever asked for the reads of this work has left. */
export function readerLeaving(): AbortSignal | undefined {
  return reader.getStore();
}

/**
 * A statement whose reader may leave: `stop` then tells the server to end
 * it. The connection goes on to its next statement once that was said, so
 * that none but this one is ended. One whose server did not answer `stop`
 * has no next statement: it is closed (`endStatement`).
 */
export async function stoppedOnceLeft<T>(
  left: AbortSignal,
  ask: () => Promise<T>,
  stop: () => Promise<void>,
): Promise<T> {
  if (left.aborted) throw new ReaderLeft();
  let stopping: Promise<void> | undefined;
  const onLeft = () => {
    stopping = stop();
  };
  left.addEventListener("abort", onLeft, { once: true });
  try {
    const answer = await ask();
    // One told to stop may still answer, and not with all it was asked.
    if (stopping !== undefined) throw new ReaderLeft();
    return answer;
  } catch (error) {
    throw stopping === undefined || error instanceof ReaderLeft
      ? error
      : new ReaderLeft(error);
  } finally {
    left.removeEventListener("abort", onLeft);
    await stopping;
  }
}

/** How long the server is given to be told to stop a statement. */
export const STOP_MS = 5_000;

/** A session as its server knows it: its process, and the server's start. */
export type ServerSession = { pid: number; started: string };

/**
 * Asks a PostgreSQL session which one it is, in the transaction that may be
 * stopped: a pooler may give the next one another. The address alone does
 * not say it: replicas behind one name, or a failover, lead to servers that
 * number their processes alike, and none started at the same instant. The
 * session writes its dates in ISO.
 */
export const SESSION_ASKED =
  "select pg_backend_pid() as pid, pg_postmaster_start_time()::text as started";

/**
 * Tells a PostgreSQL server to end the statement a session runs, on a
 * connection of its own: the session's is busy. Another server, reached by
 * the same address, ends nothing. `onUnanswered` is told when the order was
 * sent and not answered: the server may follow it yet, on whatever that
 * session runs by then, so its connection must be closed.
 */
export async function endStatement(
  access: pg.ClientConfig,
  { pid, started }: ServerSession,
  told: { onError: (error: Error) => void; onUnanswered: () => void },
): Promise<void> {
  const asking = new pg.Client({
    ...access,
    connectionTimeoutMillis: STOP_MS,
    query_timeout: STOP_MS,
  });
  asking.on("error", told.onError);
  try {
    await asking.connect();
    try {
      await asking.query(
        "select pg_cancel_backend($1) where pg_postmaster_start_time() = $2::timestamptz",
        [pid, started],
      );
    } catch (error) {
      told.onUnanswered();
      throw error;
    }
  } finally {
    // Not waited for: a server that froze would not say goodbye.
    void asking.end().catch(() => undefined);
  }
}

type Stop = (session: ServerSession, onUnanswered: () => void) => Promise<void>;

/** The read under way in a session, stopped once its reader has left. */
const stoppable = new AsyncLocalStorage<{
  left: AbortSignal;
  session: ServerSession;
}>();

/**
 * One of the pool's connections as the driver uses it, each statement
 * and each read of a cursor given a time to be answered in. Past it the
 * connection is ended: the statement fails as on a connection that ended
 * under it, and the pool opens another for the next one. Without it, a
 * request sent to a server that stops answering and keeps its
 * connections waited for as long as the server said nothing, holding its
 * connection: a few of them, and the pool had none left.
 */
function answering(client: pg.PoolClient, stop: Stop): PostgresPoolClient {
  const sent: PostgresPoolClient = client;
  // Told to stop, and not known to have heard: the order may come yet.
  let unsure = false;
  const whileRead = <T>(ask: () => Promise<T>): Promise<T> => {
    const read = stoppable.getStore();
    return read === undefined
      ? ask()
      : stoppedOnceLeft(read.left, ask, () =>
          stop(read.session, () => {
            unsure = true;
          }),
        );
  };
  const answered = <T>(ask: () => Promise<T>): Promise<T> =>
    whileRead(() => inTime(ask));
  const inTime = async <T>(ask: () => Promise<T>): Promise<T> => {
    const given = { up: false };
    const timer = setTimeout(() => {
      given.up = true;
      // With a statement in flight the driver closes the socket at once,
      // and fails the statement.
      void client.end().catch(() => undefined);
    }, answerLimit.getStore() ?? ANSWER_MS);
    try {
      return await ask();
    } catch (error) {
      throw given.up ? new Unanswered(error) : error;
    } finally {
      clearTimeout(timer);
    }
  };
  function query<R>(
    sql: string,
    parameters: ReadonlyArray<unknown>,
  ): Promise<PostgresQueryResult<R>>;
  function query<R>(cursor: PostgresCursor<R>): PostgresCursor<R>;
  function query<R>(
    asked: string | PostgresCursor<R>,
    parameters: ReadonlyArray<unknown> = [],
  ): Promise<PostgresQueryResult<R>> | PostgresCursor<R> {
    if (typeof asked === "string") {
      return answered(async () => {
        const answer = await sent.query<R>(asked, parameters);
        // Statements sent as one message are answered by a list: its last.
        return [answer].flat().at(-1) ?? answer;
      });
    }
    // A cursor asks its question as it is made, before any read of it: one
    // made for a reader who has left would have nothing to stop it.
    if (stoppable.getStore()?.left.aborted) throw new ReaderLeft();
    const cursor = sent.query(asked);
    return {
      read: (rows) => answered(() => cursor.read(rows)),
      // Closed for a reader who has left too.
      close: () => inTime(() => cursor.close()),
    };
  }
  return {
    query,
    release: (destroy) => {
      client.release(destroy === true || unsure);
    },
    get processID() {
      return sent.processID;
    },
  };
}

/**
 * What says that a statement's connection is gone. The driver's own words
 * for a connection that ended under it, or that it already knows ended;
 * the system's codes for one the network broke; PostgreSQL's for a
 * session it ends (class 08, and 57P01 to 57P03: told to stop, stopping
 * after another process crashed, starting up or shutting down). Any other
 * failure is the statement's own: refused, or stopped by the pool's own
 * limits (57014, 55P03; and 25P03, which ends a session the application
 * left waiting in a transaction, its fault and not the server's).
 */
const ENDED_WORDS = new Set([
  "Connection terminated unexpectedly",
  "Connection terminated",
  "Client has encountered a connection error and is not queryable",
  "Client was closed and is not queryable",
]);
const BROKEN_CODES = new Set([
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);
const ENDED_SESSION_CODES = new Set(["57P01", "57P02", "57P03"]);

function connectionEnded(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code =
    "code" in error && typeof error.code === "string" ? error.code : null;
  if (code === null) return ENDED_WORDS.has(error.message);
  return (
    code.startsWith("08") ||
    ENDED_SESSION_CODES.has(code) ||
    BROKEN_CODES.has(code)
  );
}

/**
 * A cursor that waits for nothing that cannot come. Closing one waits for
 * the server to say it is ready again. A server that ended the connection
 * never says it; one that refused a statement says it once, which may be
 * before the reader is told, when a stop is waited for in between
 * (`stoppedOnceLeft`). Either way the read would wait forever, its
 * connection never given back to the pool.
 */
class EndingCursor<Row> extends Cursor<Row> {
  #ended = false;

  constructor(...args: ConstructorParameters<typeof Cursor<Row>>) {
    super(...args);
    let connection: pg.Connection | undefined;
    const submit = this.submit.bind(this);
    this.submit = (given) => {
      connection = given;
      submit(given);
    };
    // Told only to a listener; the reader is told by its read.
    this.on("error", (error: unknown) => {
      if (connectionEnded(error)) this.#ended = true;
      else {
        connection?.once("readyForQuery", () => {
          this.#ended = true;
        });
      }
    });
  }

  override close(): Promise<void>;
  override close(callback: (err: Error) => void): undefined;
  override close(callback?: (err: Error) => void): Promise<void> | undefined {
    if (callback !== undefined) {
      super.close(callback);
      return undefined;
    }
    // Nothing to wait for: the portal went with the session, or goes with
    // the transaction its error ended.
    return this.#ended ? Promise.resolve() : super.close();
  }
}

type Connection = Awaited<ReturnType<PostgresDriver["acquireConnection"]>>;

/** PostgreSQL found no room left on its disk for what it had to write. */
const DISK_FULL = "53100";

type Watchers = {
  onUnreachable: (error: DatabaseUnreachable) => void;
  onFull: (error: Error) => void;
};

/**
 * Kysely's driver, with what a statement meets when its connection ends
 * told apart from a statement that failed: it becomes `DatabaseUnreachable`,
 * as a connection the pool could not give does, counted once for each
 * connection it ends. Without it a request that was writing when the
 * server stopped would end as an internal fault. A statement refused for
 * a full disk is counted too.
 */
class WatchedDriver extends PostgresDriver {
  readonly #watched = new WeakSet<Connection>();
  readonly #ended = new WeakSet<Connection>();
  readonly #watchers: Watchers;

  constructor(config: PostgresDialectConfig, watchers: Watchers) {
    super(config);
    this.#watchers = watchers;
  }

  override async acquireConnection(
    options?: Parameters<PostgresDriver["acquireConnection"]>[0],
  ): Promise<Connection> {
    const connection = await super.acquireConnection(options);
    if (!this.#watched.has(connection)) {
      this.#watched.add(connection);
      this.#watch(connection);
    }
    return connection;
  }

  /**
   * A rollback on a connection that has ended has nothing left to undo:
   * the session took the transaction with it. Its failure would take the
   * place of the error that ended the transaction (a full disk, said by
   * the server as it stopped), which goes on instead.
   */
  override async rollbackTransaction(
    connection: Parameters<PostgresDriver["rollbackTransaction"]>[0],
  ): Promise<void> {
    try {
      await super.rollbackTransaction(connection);
    } catch (error) {
      if (!(error instanceof DatabaseUnreachable)) throw error;
    }
  }

  #told(connection: Connection, error: unknown): unknown {
    if (error instanceof DatabaseUnreachable) return error;
    if (!connectionEnded(error)) {
      if (error instanceof Error && Reflect.get(error, "code") === DISK_FULL) {
        this.#watchers.onFull(error);
      }
      return error;
    }
    const unreachable = new DatabaseUnreachable(error);
    if (!this.#ended.has(connection)) {
      this.#ended.add(connection);
      this.#watchers.onUnreachable(unreachable);
    }
    return unreachable;
  }

  /** Every statement on the connection, the transaction's own included. */
  #watch(connection: Connection): void {
    const execute = connection.executeQuery.bind(connection);
    const stream = connection.streamQuery.bind(connection);
    const told = (error: unknown) => this.#told(connection, error);
    connection.executeQuery = async (query, options) => {
      try {
        return await execute(query, options);
      } catch (error) {
        throw told(error);
      }
    };
    connection.streamQuery = async function* (query, chunkSize, options) {
      try {
        yield* stream(query, chunkSize, options);
      } catch (error) {
        throw told(error);
      }
    };
  }
}

export function createDb(
  connectionString: string,
  options: {
    max?: number;
    /** An idle connection failed, e.g. the server restarted. */
    onError?: (error: Error) => void;
    /**
     * A query got no connection, or the one it ran on ended under it:
     * once for each connection asked for or lost.
     */
    onUnreachable?: (error: DatabaseUnreachable) => void;
    /** A statement found no room left on the database's disk (53100). */
    onFull?: (error: Error) => void;
    waitMs?: number;
  } = {},
) {
  const pool = sessionPool(
    {
      connectionString,
      max: options.max ?? 10,
      connectionTimeoutMillis: options.waitMs ?? POOL_WAIT_MS,
      application_name: APPLICATION_NAME,
      ...KEEP_ALIVE,
    },
    REQUEST_SESSION,
  );
  // Without a listener, a connection's error would end the process: the
  // pool listens to idle ones and replaces them, but a connection in use
  // has no listener between two queries (a transaction waiting on the
  // application, a server restarting). Each one gets its own; the next
  // query on it then fails, and the pool drops it when it is released.
  const onError = options.onError ?? (() => undefined);
  pool.on("error", onError);
  pool.on("connect", (client) => {
    client.on("error", onError);
  });
  const onUnreachable = options.onUnreachable ?? (() => undefined);
  // A connection the pool cannot give is told apart from a statement that
  // failed: the request did nothing, and its caller may say so. The rest
  // is the pool's own, which Kysely reads to cancel a query.
  const own: PostgresPool = pool;
  /**
   * Told on a connection of its own: the pool may have none to give, which
   * is when a read nobody waits for costs the most. A server that cannot be
   * told ends the statement at its own limit.
   */
  const stop: Stop = async (session, onUnanswered) => {
    const access = { connectionString, application_name: APPLICATION_NAME };
    try {
      await endStatement(access, session, { onError, onUnanswered });
    } catch (error) {
      onError(error instanceof Error ? error : new Error("not stopped"));
    }
  };
  // One for each connection, as long as it lives: the driver keeps what
  // it knows of a connection by the object the pool gives it.
  const held = new WeakMap<pg.PoolClient, PostgresPoolClient>();
  const connecting: PostgresPool = {
    Client: own.Client,
    options: own.options,
    connect: () =>
      pool.connect().then(
        (client) => {
          const known = held.get(client);
          if (known) return known;
          const made = answering(client, stop);
          held.set(client, made);
          return made;
        },
        (error: unknown) => {
          const unreachable = new DatabaseUnreachable(error);
          onUnreachable(unreachable);
          throw unreachable;
        },
      ),
    end: () => pool.end(),
  };
  const config: PostgresDialectConfig = {
    pool: connecting,
    cursor: EndingCursor,
  };
  const db = new Kysely<DB>({
    dialect: new (class extends PostgresDialect {
      override createDriver() {
        return new WatchedDriver(config, {
          onUnreachable,
          onFull: options.onFull ?? (() => undefined),
        });
      }
    })(config),
    plugins: [
      // Column names only: keys inside jsonb documents (audit snapshots,
      // view and field configs) are data and stay as written.
      new CamelCasePlugin({ maintainNestedObjectKeys: true }),
      new JsonValuesPlugin(),
    ],
  });
  return {
    db,
    pool,
    close: async () => {
      // Kysely ends the pool only once it used it itself.
      await db.destroy();
      if (!pool.ended) await pool.end();
    },
  };
}

/**
 * Runs SQL built by `@tableurdb/core` (user tables, the read engine) on
 * the database or inside a transaction. Column names come back exactly as
 * PostgreSQL sends them.
 */
export async function runStatement<Row = Record<string, unknown>>(
  executor: Executor,
  statement: Statement,
): Promise<Row[]> {
  const result = await executor
    .withoutPlugins()
    .executeQuery<Row>(
      CompiledQuery.raw(statement.text, [...statement.values]),
    );
  return result.rows;
}

/**
 * The same statement, a few rows at a time, for a reader that may stop
 * before the last: leaving the loop closes the cursor.
 */
async function* streamStatement(
  executor: Executor,
  statement: Statement,
  chunkSize: number,
): AsyncGenerator<Record<string, unknown>[]> {
  const chunks = executor
    .withoutPlugins()
    .getExecutor()
    .stream<Record<string, unknown>>(
      CompiledQuery.raw(statement.text, [...statement.values]),
      chunkSize,
    );
  for await (const chunk of chunks) yield chunk.rows;
}

export type StatementStream = (
  statement: Statement,
  chunkSize: number,
) => AsyncGenerator<Record<string, unknown>[]>;

const UNIT_MS = { ms: 1, s: 1_000, min: 60_000 } as const;

/** A time limit as PostgreSQL reads it (`15s`, `2min`), in milliseconds. */
function milliseconds(timeout: string): number {
  const [, count, unit] = /^(\d+)(ms|s|min)$/.exec(timeout) ?? [];
  if (count === undefined) throw new Error("Invalid timeout");
  if (unit !== "ms" && unit !== "s" && unit !== "min") {
    throw new Error("Invalid timeout");
  }
  return Number(count) * UNIT_MS[unit];
}

/**
 * The statements `work` sends in a transaction, under another time limit
 * than the pool's: the server ends one that runs past it, and its answer
 * is waited for that long and the grace. The limit stays the
 * transaction's until it ends: nothing given less time follows `work`
 * in it.
 */
export function statementsWithin<T>(
  tx: Executor,
  timeout: string,
  work: () => Promise<T>,
): Promise<T> {
  return answeredWithin(milliseconds(timeout) + ANSWER_GRACE_MS, async () => {
    await runStatement(tx, {
      text: `set local statement_timeout = '${timeout}'`,
      values: [],
    });
    return work();
  });
}

/** The transactions that only read, which a reader who leaves may stop. */
const snapshots = new WeakSet<Executor>();

/**
 * Runs the reads of `body` in one transaction, which sees the rows as they
 * were when it began and may write nothing. They stop with their reader, as
 * those of a transaction of their own do (`readWithin`).
 */
export function inSnapshot<T>(
  db: Database,
  body: (tx: Database) => Promise<T>,
): Promise<T> {
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .setAccessMode("read only")
    .execute((tx) => {
      snapshots.add(tx);
      return body(tx);
    });
}

/**
 * A read under a time limit, so one query cannot hold a connection. Given
 * a transaction, it reads in it: the pages of one long read then all see
 * the rows as they were when it began. Otherwise it opens its own, with
 * its limit in the message that begins it: every read of rows starts
 * here, and a second message for the limit was one more answer waited
 * for, each time. A transaction that may write goes to its end, whether or
 * not its reader has left: it would stop between two of its steps.
 */
export async function readWithin<T>(
  db: Database,
  timeout: string,
  body: (
    run: (statement: Statement) => Promise<Record<string, unknown>[]>,
    stream: StatementStream,
  ) => Promise<T>,
): Promise<T> {
  const answerMs = milliseconds(timeout) + ANSWER_GRACE_MS;
  const left =
    db.isTransaction && !snapshots.has(db) ? undefined : reader.getStore();
  // Nothing is begun for a reader who has left.
  const wanted = () => {
    if (left?.aborted) throw new ReaderLeft();
  };
  const read = async (tx: Executor, opening: string) => {
    const reading = () =>
      body(
        (statement) => runStatement(tx, statement),
        (statement, chunkSize) => streamStatement(tx, statement, chunkSize),
      );
    if (left === undefined) {
      await runStatement(tx, { text: opening, values: [] });
      return reading();
    }
    const [session] = await runStatement<ServerSession>(tx, {
      text: `${opening}; ${SESSION_ASKED}`,
      values: [],
    });
    if (!session) throw new Error("The server did not name its session");
    return stoppable.run({ left, session }, reading);
  };
  // The session is in UTC (`openSession`): the reader's zone applies
  // where a formula asks for it.
  const limit = `set local statement_timeout = '${timeout}'`;
  wanted();
  if (db.isTransaction) return answeredWithin(answerMs, () => read(db, limit));
  return answeredWithin(answerMs, () =>
    db.connection().execute(async (held) => {
      // It may have left while the pool had no connection to give.
      wanted();
      try {
        const result = await read(held, `begin; ${limit}`);
        await runStatement(held, { text: "commit", values: [] });
        return result;
      } catch (error) {
        await rollBack(held);
        throw error;
      }
    }),
  );
}

/**
 * Ends a transaction `readWithin` opened, after what failed in it. On a
 * connection that has ended there is nothing left to undo, and the
 * failure that ended the read goes on (`rollbackTransaction`, above).
 */
async function rollBack(held: Executor): Promise<void> {
  try {
    await runStatement(held, { text: "rollback", values: [] });
  } catch (error) {
    if (!(error instanceof DatabaseUnreachable)) throw error;
  }
}
