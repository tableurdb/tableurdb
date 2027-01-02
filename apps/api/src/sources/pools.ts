/**
 * One connection pool per source, opened on its first read (ADR 0006).
 * It holds at most the source's connection limit; every read runs in a
 * read-only transaction under the source's time limit, so a mistaken
 * query can neither write nor run long. Writes, which an administrator
 * enables per table, run in their own read-write transaction under the
 * same limit, and wait a short while at most for a row another write
 * holds. A change of the source's settings or password opens a new pool
 * and drains the old one.
 */
import type { KeyRing } from "../auth/key-ring.js";
import {
  AppError,
  rewritePlaceholders,
  withExactFloats,
} from "@tableurdb/core";
import {
  type Database,
  endStatement,
  ReaderLeft,
  readerLeaving,
  type ServerSession,
  SESSION_ASKED,
  STOP_MS,
  stoppedOnceLeft,
} from "@tableurdb/db";
import mysql from "mysql2/promise";
import pg from "pg";
import { decryptSecret } from "../auth/crypto.js";
import { mysqlOptions, mysqlSession, mysqlSourceError } from "./mysql.js";
import { postgresSourceError } from "./postgres.js";
import {
  openSqlServer,
  sqlServerConnection,
  sqlServerExecute,
  sqlServerOptions,
  firstSqlServerError,
  sqlServerSourceError,
} from "./sqlserver.js";
import {
  closeOracle,
  connectOracle,
  oracleAnswered,
  oracleAnswers,
  oracleErrorNumber,
  oracleExecute,
  oracleSourceError,
} from "./oracle.js";
import { ISOLATION_LEVEL, type Connection } from "tedious";
import type { Connection as OracleConnection } from "oracledb";
import type { SourceSettings } from "./types.js";
import { connectionQueue } from "./connection-queue.js";
import { ANSWER_GRACE_MS, unanswered, Watched } from "./answer-limit.js";
import { ReplicaWatch } from "./replica-watch.js";
import { undoneAtCommit, writeError } from "./write-errors.js";
import { measureSource } from "../observability.js";
import { plaintextColumn } from "../relaxations.js";

export type Statement = { text: string; values: readonly unknown[] };
export type Run = (statement: Statement) => Promise<Record<string, unknown>[]>;
/** A statement that changes rows: what it returned, and how many it changed. */
export type Change = (
  statement: Statement,
) => Promise<{ rows: Record<string, unknown>[]; affected: number }>;
export type WriteBody<T> = (run: Run, change: Change) => Promise<T>;

type Log = (error: unknown) => void;

/** One engine's pool: reads in a read-only transaction, writes, and closes. */
type Backend = {
  read<T>(body: (run: Run) => Promise<T>, log: Log): Promise<T>;
  write<T>(body: WriteBody<T>, log: Log): Promise<T>;
  end(): Promise<void>;
};

/**
 * A read's statements, each ended on its server once whoever asked has
 * left: the client's database works for nobody otherwise, up to the
 * source's time limit. A server that cannot be told ends it there.
 */
function whileAwaited(run: Run, stop: () => Promise<unknown>, log: Log): Run {
  const left = readerLeaving();
  if (left === undefined) return run;
  const stopped = async () => {
    try {
      await stop();
    } catch (error) {
      log(error);
    }
  };
  return (statement) =>
    stoppedOnceLeft(left, () => run(statement), stopped).catch(
      (error: unknown) => {
        throw error instanceof ReaderLeft
          ? new AppError("request_closed", { cause: error })
          : error;
      },
    );
}

/** At most this long waiting for a row another write holds. */
const LOCK_WAIT_MS = 10_000;

/**
 * Errors of writes whose transaction was rolled back: nothing changed.
 * Any other failure of a write, such as one while it commits, leaves its
 * outcome unknown until the row is read again.
 */
const rolledBack = new WeakSet();

export function wasRolledBack(error: unknown): boolean {
  return typeof error === "object" && error !== null && rolledBack.has(error);
}

/**
 * Runs a write's body, rolls back on failure, and marks the error so. One
 * that the database refused as it committed is marked too: `undone` tells it.
 */
async function inWrite<T>(
  body: () => Promise<T>,
  commit: () => Promise<unknown>,
  rollback: () => Promise<unknown>,
  mapped: (error: unknown) => AppError,
  undone: (error: unknown) => boolean = () => false,
): Promise<T> {
  let result: T;
  try {
    result = await body();
  } catch (error) {
    const failure = mapped(error);
    const taken = await rollback().then(
      () => true,
      () => false,
    );
    if (taken) rolledBack.add(failure);
    throw failure;
  }
  try {
    await commit();
  } catch (error) {
    const failure = mapped(error);
    if (undone(error)) rolledBack.add(failure);
    throw failure;
  }
  return result;
}

/** Unpacks a row a read returned as one JSON object (see dialect.ts). */
function unpacked(row: Record<string, unknown>): Record<string, unknown> {
  const packed: unknown = row.tableurdb_row;
  if (packed === undefined) return row;
  return withExactFloats(
    (typeof packed === "string"
      ? JSON.parse(packed)
      : (packed ?? {})) as Record<string, unknown>,
  );
}

/** A source's read replica, and whether it is asked. */
type Replica = { backend: Backend; watch: ReplicaWatch };

type Entry = {
  backend: Backend;
  replica: Replica | null;
  stamp: string;
  engine: string;
};

type SourceRow = {
  engine: string;
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  tlsCa: string | null;
  allowPlaintext: boolean;
  connectionLimit: number;
  queryTimeoutMs: number;
};

/**
 * A failed connection as whoever reads the table is told of it, a visitor
 * of a shared view included: the address TableurDB calls from is for the
 * administrator who checks the source.
 */
function forReader(mapped: AppError): AppError {
  return mapped.code === "source_address_refused"
    ? new AppError(mapped.code, { cause: mapped.cause })
    : mapped;
}

/** What a failed PostgreSQL read tells the person. */
function postgresReadError(error: unknown, log: Log): AppError {
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : undefined;
  // undefined_table, undefined_column: the schema moved under the catalog;
  // insufficient_privilege: the right to read it was taken back.
  if (code === "42P01" || code === "42501")
    return new AppError("source_table_missing", { cause: error });
  if (code === "42703")
    return new AppError("source_schema_changed", { cause: error });
  if (code === "22003") {
    return new AppError("source_number_overflow", { cause: error });
  }
  const mapped = postgresSourceError(error);
  if (mapped.code !== "source_unreachable") return forReader(mapped);
  log(error);
  // A SQL error of the client's database, not a network one: `mapped`
  // names those, and EPIPE is written as a SQL state is.
  if (mapped.detail === undefined && code && /^[0-9A-Z]{5}$/.test(code)) {
    return new AppError("source_query_failed", { cause: error });
  }
  return mapped;
}

/** What a failed MySQL or MariaDB read tells the person. */
function mysqlReadError(error: unknown, log: Log): AppError {
  if (error instanceof AppError) return error;
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : undefined;
  // Gone, or the right to read it, whole or a column of it, taken back.
  if (
    code === "ER_NO_SUCH_TABLE" ||
    code === "ER_TABLEACCESS_DENIED_ERROR" ||
    code === "ER_COLUMNACCESS_DENIED_ERROR"
  )
    return new AppError("source_table_missing", { cause: error });
  if (code === "ER_BAD_FIELD_ERROR")
    return new AppError("source_schema_changed", { cause: error });
  if (code === "ER_DATA_OUT_OF_RANGE") {
    return new AppError("source_number_overflow", { cause: error });
  }
  const mapped = mysqlSourceError(error);
  if (mapped.code !== "source_unreachable") return forReader(mapped);
  log(error);
  // A SQL error of the client's database carries its SQL state.
  if (error && typeof error === "object" && "sqlState" in error) {
    return new AppError("source_query_failed", { cause: error });
  }
  return mapped;
}

/**
 * What every transaction on a PostgreSQL source reads and writes with,
 * whatever the role or the database set (ALTER ROLE … SET): instants
 * added and subtracted in UTC, as on every engine (ADR 0005), a float's
 * shortest exact text, ISO dates and intervals as text (a key's text is
 * its row's id), bytes in hex, a backslash as itself in a literal, each
 * statement seeing what was committed before it, no statement compiled
 * to machine code (a page of formulas compiled for seconds, to read in
 * milliseconds), and the source's time limit. One round trip with the
 * transaction's start.
 */
function postgresBegin(row: SourceRow, mode: "read" | "write"): string {
  return [
    mode === "read"
      ? "begin isolation level read committed read only"
      : "begin isolation level read committed",
    `set local statement_timeout = ${String(row.queryTimeoutMs)}`,
    ...(mode === "write"
      ? [
          `set local lock_timeout = ${String(Math.min(row.queryTimeoutMs, LOCK_WAIT_MS))}`,
        ]
      : []),
    "set local time zone 'UTC'",
    "set local extra_float_digits = 1",
    "set local datestyle = 'ISO, MDY'",
    "set local intervalstyle = 'postgres'",
    "set local bytea_output = 'hex'",
    "set local standard_conforming_strings = on",
    "set local jit = off",
  ].join("; ");
}

function postgresBackend(
  row: SourceRow,
  plaintext: boolean,
  log: Log,
): Backend {
  const access: pg.ClientConfig = {
    host: row.host,
    port: row.port,
    database: row.database,
    user: row.username,
    password: row.password,
    application_name: "TableurDB",
    ssl: plaintext
      ? false
      : { rejectUnauthorized: true, ca: row.tlsCa ?? undefined },
  };
  const pool = new pg.Pool({
    ...access,
    max: row.connectionLimit,
    idleTimeoutMillis: 60_000,
    // Both a new connection and the wait for a free one.
    connectionTimeoutMillis: 10_000,
    query_timeout: row.queryTimeoutMs + ANSWER_GRACE_MS,
  });
  // A connection in use has no listener between two queries (pg-pool's is
  // for idle ones): a client's database that ends it, as when restarted or
  // dropped, would end the process. The next query on it fails instead.
  pool.on("error", log);
  pool.on("connect", (client) => {
    client.on("error", log);
  });
  /** A pooled connection, watched, and its statements. */
  const session = async (failed: (error: unknown) => AppError) => {
    let client: pg.PoolClient;
    try {
      client = await pool.connect();
    } catch (error) {
      throw failed(error);
    }
    const watched = new Watched();
    const query = (text: string, values: readonly unknown[] = []) =>
      watched.send(() => client.query(text, [...values]));
    return {
      query,
      stop: (running: ServerSession) =>
        endStatement(access, running, {
          onError: log,
          onUnanswered: () => {
            watched.lost = true;
          },
        }),
      rollback: () => watched.rollback(() => client.query("rollback")),
      release: () => {
        client.release(watched.lost);
      },
    };
  };
  return {
    async read(body, readLog) {
      const { query, stop, rollback, release } = await session((error) =>
        postgresReadError(error, readLog),
      );
      try {
        const begun = await query(
          `${postgresBegin(row, "read")}; ${SESSION_ASKED}`,
        );
        // A list, an answer for each statement: the last says the session.
        const running = [begun].flat().at(-1)?.rows[0] as ServerSession;
        const result = await body(
          whileAwaited(
            async (statement) =>
              (await query(statement.text, statement.values)).rows as Record<
                string,
                unknown
              >[],
            () => stop(running),
            log,
          ),
        );
        await query("commit");
        return result;
      } catch (error) {
        await rollback().catch(() => undefined);
        throw postgresReadError(error, readLog);
      } finally {
        release();
      }
    },
    async write(body, writeLog) {
      const { query, rollback, release } = await session((error) =>
        postgresReadError(error, writeLog),
      );
      const mapped = (error: unknown) =>
        writeError("postgres", error) ?? postgresReadError(error, writeLog);
      try {
        return await inWrite(
          async () => {
            // Inside: a setting refused rolls the transaction back.
            await query(postgresBegin(row, "write"));
            return body(
              async (statement) =>
                (await query(statement.text, statement.values)).rows as Record<
                  string,
                  unknown
                >[],
              async (statement) => {
                const answer = await query(statement.text, statement.values);
                return {
                  rows: answer.rows as Record<string, unknown>[],
                  affected: answer.rowCount ?? 0,
                };
              },
            );
          },
          () => query("commit"),
          rollback,
          mapped,
          (error) => undoneAtCommit("postgres", error),
        );
      } catch (error) {
        throw mapped(error);
      } finally {
        release();
      }
    },
    end: () => pool.end(),
  };
}

/**
 * The read engine writes `$n` placeholders (ADR 0005); MySQL's are `?`,
 * in order of appearance. Quoted text and identifiers are left alone: a
 * JSON path such as `'$[0]'` is not a placeholder.
 */
export function toPositional(statement: Statement): {
  text: string;
  values: unknown[];
} {
  const values: unknown[] = [];
  const text = rewritePlaceholders(
    statement.text,
    statement.values.length,
    (position) => {
      values.push(statement.values[position - 1]);
      return "?";
    },
  );
  return { text, values };
}

/** SQL Server's placeholders are named: `$3` reads `@p3`, values unchanged. */
function toNamed(statement: Statement): string {
  return rewritePlaceholders(
    statement.text,
    statement.values.length,
    (position) => `@p${String(position)}`,
  );
}

/**
 * Oracle binds an array by the order placeholders appear in, whatever their
 * names: each `$n` becomes the next `:k`, its value repeated where `$n` is,
 * and a value no placeholder reads is left out.
 */
export function toOracle(statement: Statement): {
  text: string;
  values: unknown[];
} {
  const values: unknown[] = [];
  const text = rewritePlaceholders(
    statement.text,
    statement.values.length,
    (position) => {
      values.push(statement.values[position - 1]);
      return `:${String(values.length)}`;
    },
  );
  return { text, values };
}

type MysqlAnswer = mysql.RowDataPacket[] | mysql.ResultSetHeader;

/**
 * Which session this is, and on which server: one address may lead to
 * several (replicas behind one name, a failover), which number their
 * sessions alike. Replicas of one server each have an id of their own.
 */
const MYSQL_SESSION =
  "select connection_id() as id, concat_ws(' ', @@hostname, @@port, @@server_id) as server";

async function sessionOf(
  connection: mysql.Connection,
  timeout: number,
): Promise<{ id: string; server: string }> {
  const [[named]] = await connection.query<mysql.RowDataPacket[]>({
    sql: MYSQL_SESSION,
    timeout,
  });
  return { id: String(named?.id), server: String(named?.server) };
}

function mysqlBackend(row: SourceRow, plaintext: boolean, log: Log): Backend {
  const mariadb = row.engine === "mariadb";
  const timeout = row.queryTimeoutMs + ANSWER_GRACE_MS;
  const settings = mysqlSession(row, LOCK_WAIT_MS);
  // A connection the server ended, or one a statement left unanswered.
  const ended = new WeakSet<mysql.Connection>();
  /** The server each connection leads to, where it can be told to stop. */
  const servers = new WeakMap<mysql.Connection, string>();
  const queue = connectionQueue<mysql.Connection>(row.connectionLimit, {
    open: async () => {
      const connection = await mysql.createConnection(
        mysqlOptions(row, plaintext),
      );
      const end = () => {
        ended.add(connection);
        queue.drop(connection);
      };
      // One the server ends between two statements fails the next one,
      // never the process.
      connection.on("error", (error: unknown) => {
        log(error);
        end();
      });
      connection.on("end", end);
      try {
        await connection.query({ sql: settings, timeout });
        const { id, server } = await sessionOf(connection, timeout);
        // Another number than the server's own is a proxy's between them:
        // the server would end another session by it.
        if (id === String(connection.threadId)) servers.set(connection, server);
      } catch (error) {
        connection.destroy();
        throw error;
      }
      return connection;
    },
    usable: (connection) => !ended.has(connection),
    close: (connection) =>
      ended.has(connection)
        ? connection.destroy()
        : connection.end().catch(() => connection.destroy()),
  });
  /** On a connection of its own: the one it is about is busy. */
  const stop = async (connection: mysql.Connection, watched: Watched) => {
    const server = servers.get(connection);
    if (server === undefined) return;
    const asking = await mysql.createConnection({
      ...mysqlOptions(row, plaintext),
      connectTimeout: STOP_MS,
    });
    asking.on("error", log);
    try {
      if ((await sessionOf(asking, STOP_MS)).server !== server) return;
      try {
        await asking.query({
          sql: `kill query ${String(connection.threadId)}`,
          timeout: STOP_MS,
        });
      } catch (error) {
        watched.lost = true;
        throw error;
      }
    } finally {
      asking.destroy();
    }
  };
  /** A connection of the queue, watched, and its statements. */
  const session = async (failed: (error: unknown) => AppError) => {
    let connection: mysql.Connection;
    try {
      connection = await queue.acquire();
    } catch (error) {
      throw failed(error);
    }
    const watched = new Watched();
    const query = (sql: string) =>
      watched.send(() => connection.query({ sql, timeout }));
    /**
     * A statement of the read engine, prepared, then closed: the server
     * keeps a prepared statement whole until then, and MariaDB holds
     * hundreds of megabytes for a page of formulas.
     */
    const execute = async (statement: Statement) => {
      const positional = toPositional(statement);
      try {
        const [answer] = await watched.send(() =>
          connection.execute<MysqlAnswer>(
            { sql: positional.text, timeout },
            positional.values as never,
          ),
        );
        return answer;
      } finally {
        if (!ended.has(connection)) connection.unprepare(positional.text);
      }
    };
    return {
      query,
      execute,
      stop: () => stop(connection, watched),
      rollback: () =>
        watched.rollback(() => connection.query({ sql: "rollback", timeout })),
      release: () => {
        if (watched.lost) ended.add(connection);
        queue.release(connection, watched.lost);
      },
    };
  };
  return {
    async read(body, readLog) {
      const { query, execute, stop, rollback, release } = await session(
        (error) => mysqlReadError(error, readLog),
      );
      try {
        await query("start transaction read only");
        const result = await body(
          whileAwaited(
            async (statement) => {
              // A result row comes as one JSON object (see dialect.ts): JSON
              // already on MySQL, its text on MariaDB.
              const rows = (await execute(statement)) as mysql.RowDataPacket[];
              return rows.map(unpacked);
            },
            stop,
            log,
          ),
        );
        await query("commit");
        return result;
      } catch (error) {
        await rollback().catch(() => undefined);
        throw mysqlReadError(error, readLog);
      } finally {
        release();
      }
    },
    async write(body, writeLog) {
      const { query, execute, rollback, release } = await session((error) =>
        mysqlReadError(error, writeLog),
      );
      const engine = mariadb ? "mariadb" : "mysql";
      const mapped = (error: unknown) =>
        writeError(engine, error) ?? mysqlReadError(error, writeLog);
      const changed = async (statement: Statement) => {
        const answer = await execute(statement);
        return Array.isArray(answer)
          ? { rows: answer.map(unpacked), affected: answer.length }
          : { rows: [], affected: answer.affectedRows };
      };
      try {
        // Each statement reads what committed last: the rows it changes
        // are locked first, so nothing moves under the comparison.
        await query("set transaction isolation level read committed");
        await query("start transaction");
        return await inWrite(
          () =>
            body(async (statement) => (await changed(statement)).rows, changed),
          () => query("commit"),
          rollback,
          mapped,
        );
      } catch (error) {
        throw mapped(error);
      } finally {
        release();
      }
    },
    end: () => queue.end(),
  };
}

/** What a failed SQL Server read tells the person. */
function sqlServerReadError(raised: unknown, log: Log): AppError {
  if (raised instanceof AppError) return raised;
  const error = firstSqlServerError(raised);
  const number =
    error && typeof error === "object" && "number" in error
      ? Number(error.number)
      : undefined;
  // 208: invalid object name; 229, 230: no right to read it, or a column of
  // it; 207: invalid column name.
  if (number === 208 || number === 229 || number === 230)
    return new AppError("source_table_missing", { cause: error });
  if (number === 207)
    return new AppError("source_schema_changed", { cause: error });
  // 8632: an expression services limit; 8623: the query processor ran
  // out of internal resources. Both mean a query too complex to compile.
  if (number === 8632 || number === 8623)
    return new AppError("source_query_too_complex", { cause: error });
  // 8115: arithmetic overflow.
  if (number === 8115) {
    return new AppError("source_number_overflow", { cause: error });
  }
  const mapped = sqlServerSourceError(error);
  if (mapped.code !== "source_unreachable") return mapped;
  log(error);
  // A SQL error of the client's database carries its number.
  if (number !== undefined && Number.isFinite(number)) {
    return new AppError("source_query_failed", { cause: error });
  }
  return mapped;
}

/** Begins, commits, or rolls back a transaction with tedious's own calls. */
function transaction(
  connection: Connection,
  step: "begin" | "commit" | "rollback",
): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error: Error | null | undefined) => {
      if (error) reject(error);
      else resolve();
    };
    if (step === "begin") {
      connection.beginTransaction(
        done,
        "tableurdb",
        ISOLATION_LEVEL.READ_COMMITTED,
      );
    } else if (step === "commit") {
      connection.commitTransaction(done);
    } else {
      connection.rollbackTransaction(done);
    }
  });
}

/**
 * Connections to a SQL Server source, at most its connection limit:
 * tedious has no pool, so this one keeps idle connections and queues the
 * reads that wait for one.
 */
function sqlServerBackend(
  row: SourceRow,
  plaintext: boolean,
  log: Log,
): Backend {
  const source = { ...row, engine: "sqlserver" as const };
  // tedious reports a connection the server ended by its "end" event.
  const dropped = new WeakSet<Connection>();
  const queue = connectionQueue<Connection>(row.connectionLimit, {
    open: async () => {
      const connection = sqlServerConnection(source, {
        allowPlaintext: plaintext,
      });
      await openSqlServer(connection);
      connection.on("end", () => {
        dropped.add(connection);
        queue.drop(connection);
      });
      return connection;
    },
    usable: (connection) => !dropped.has(connection),
    close: (connection) => {
      connection.close();
    },
  });
  const { acquire, release } = queue;
  return {
    async read(body, readLog) {
      let connection: Connection;
      try {
        connection = await acquire();
      } catch (error) {
        log(error);
        throw sqlServerReadError(error, readLog);
      }
      let broken = false;
      try {
        // SQL Server has no read-only transaction: the dedicated account's
        // rights keep the read a read (ADR 0026). The driver's own
        // transaction: one begun in sp_executesql would not outlive it.
        await transaction(connection, "begin");
        const result = await body(
          whileAwaited(
            async (statement) => {
              const { rows } = await sqlServerExecute(
                connection,
                toNamed(statement),
                statement.values,
              );
              // A result row comes as one FOR JSON object (see the dialect).
              return rows.map(unpacked);
            },
            () => Promise.resolve(connection.cancel()),
            log,
          ),
        );
        await transaction(connection, "commit");
        return result;
      } catch (error) {
        await transaction(connection, "rollback").catch(() => {
          broken = true;
        });
        throw sqlServerReadError(error, readLog);
      } finally {
        release(connection, broken);
      }
    },
    async write(body, writeLog) {
      let connection: Connection;
      try {
        connection = await acquire();
      } catch (error) {
        log(error);
        throw sqlServerReadError(error, writeLog);
      }
      const mapped = (error: unknown) =>
        writeError("sqlserver", error) ?? sqlServerReadError(error, writeLog);
      const execute = async (statement: Statement) => {
        const answer = await sqlServerExecute(
          connection,
          toNamed(statement),
          statement.values,
        );
        return { rows: answer.rows.map(unpacked), affected: answer.affected };
      };
      const session = { broken: false };
      try {
        // Each statement counts the rows it changed, whatever the server's
        // default: a write that changed none is refused (`changeRow`).
        await sqlServerOptions(
          connection,
          `set nocount off; set lock_timeout ${String(Math.min(row.queryTimeoutMs, LOCK_WAIT_MS))}`,
        );
        await transaction(connection, "begin");
        return await inWrite(
          () =>
            body(async (statement) => (await execute(statement)).rows, execute),
          () => transaction(connection, "commit"),
          () =>
            transaction(connection, "rollback").catch((error: unknown) => {
              session.broken = true;
              throw error;
            }),
          mapped,
        );
      } catch (error) {
        throw mapped(error);
      } finally {
        // A read on this connection waits as long as its own time limit.
        if (!session.broken) {
          await sqlServerOptions(connection, "set lock_timeout -1").catch(
            () => {
              session.broken = true;
            },
          );
        }
        release(connection, session.broken);
      }
    },
    end: () => queue.end(),
  };
}

/** What a failed Oracle read tells the person. */
function oracleReadError(raised: unknown, log: Log): AppError {
  if (raised instanceof AppError) return raised;
  const number = oracleErrorNumber(raised);
  // 942: no such table or view; 1031, 41900: no right to read it; 904: no
  // such column.
  if (number === 942 || number === 1031 || number === 41900) {
    return new AppError("source_table_missing", { cause: raised });
  }
  if (number === 904) {
    return new AppError("source_schema_changed", { cause: raised });
  }
  // 1792: more columns than a query gives.
  if (number === 1792) {
    return new AppError("external_table_too_wide", { cause: raised });
  }
  // 1426: numeric overflow; 1438, 1455: a value past its column's type.
  if (number === 1426 || number === 1438 || number === 1455) {
    return new AppError("source_number_overflow", { cause: raised });
  }
  // 1489: texts joined past what a text holds; 1401: a text past what
  // one of the national character set holds.
  if (number === 1489 || number === 1401) {
    return new AppError("source_text_too_long", { cause: raised });
  }
  const mapped = oracleSourceError(raised);
  if (mapped.code !== "source_unreachable") return mapped;
  log(raised);
  return number > 0
    ? new AppError("source_query_failed", { cause: raised })
    : mapped;
}

/**
 * Connections to an Oracle source, at most its connection limit: the thin
 * driver's own pool would keep its sessions apart from the session set-up
 * each connection needs, so this one keeps idle connections and queues
 * the reads that wait for one, as for SQL Server.
 */
function oracleBackend(row: SourceRow, plaintext: boolean, log: Log): Backend {
  const source = { ...row, engine: "oracle" as const };
  const queue = connectionQueue<OracleConnection>(row.connectionLimit, {
    open: async () => {
      const { connection } = await connectOracle(source, {
        allowPlaintext: plaintext,
      });
      return connection;
    },
    usable: oracleAnswers,
    close: closeOracle,
  });
  const { acquire, release } = queue;
  const ended = (connection: OracleConnection, by: "commit" | "rollback") =>
    oracleAnswered(connection, () => connection[by]());
  const execute = async (
    connection: OracleConnection,
    statement: Statement,
  ) => {
    const { text, values } = toOracle(statement);
    const answer = await oracleExecute(connection, text, values);
    return { rows: answer.rows.map(unpacked), affected: answer.affected };
  };
  return {
    async read(body, readLog) {
      let connection: OracleConnection;
      try {
        connection = await acquire();
      } catch (error) {
        log(error);
        throw oracleReadError(error, readLog);
      }
      let broken = false;
      const run = whileAwaited(
        async (statement) => (await execute(connection, statement)).rows,
        () => connection.break(),
        log,
      );
      try {
        await oracleExecute(connection, "set transaction read only");
        let result: Awaited<ReturnType<typeof body>>;
        try {
          result = await body(run);
        } catch (error) {
          // ORA-01466: a read-only transaction refuses a table whose
          // definition changed in the last seconds (a field just added).
          // Read once more, in an ordinary transaction.
          if (oracleErrorNumber(error) !== 1466) throw error;
          await ended(connection, "rollback");
          result = await body(run);
        }
        await ended(connection, "commit");
        return result;
      } catch (error) {
        await ended(connection, "rollback").catch(() => {
          broken = true;
        });
        throw oracleReadError(error, readLog);
      } finally {
        release(connection, broken);
      }
    },
    async write(body, writeLog) {
      let connection: OracleConnection;
      try {
        connection = await acquire();
      } catch (error) {
        log(error);
        throw oracleReadError(error, writeLog);
      }
      const mapped = (error: unknown) =>
        writeError("oracle", error) ?? oracleReadError(error, writeLog);
      let broken = false;
      try {
        return await inWrite(
          () =>
            body(
              async (statement) => (await execute(connection, statement)).rows,
              (statement) => execute(connection, statement),
            ),
          () => ended(connection, "commit"),
          () =>
            ended(connection, "rollback").catch((error: unknown) => {
              broken = true;
              throw error;
            }),
          mapped,
          (error) => undoneAtCommit("oracle", error),
        );
      } catch (error) {
        throw mapped(error);
      } finally {
        release(connection, broken);
      }
    },
    end: () => queue.end(),
  };
}

export class SourcePools {
  private readonly pools = new Map<string, Entry>();

  constructor(
    private readonly deps: {
      db: Database;
      key: KeyRing;
      settings: SourceSettings;
      log: (error: unknown, message: string) => void;
    },
  ) {}

  private async entry(sourceId: string): Promise<Entry> {
    const row = await this.deps.db
      .selectFrom("sources")
      .selectAll()
      .select(plaintextColumn)
      .where("id", "=", sourceId)
      .executeTakeFirst();
    if (!row) throw new AppError("unknown_source");
    // Whoever reads or writes a table may be anyone the instance serves, a
    // shared link's visitor included: the refusal does not name the host,
    // which Administration's test of the source does.
    if (!this.deps.settings.allows(row.host)) {
      throw new AppError("source_host_not_allowed");
    }
    // A source's clear connection is its relaxation, which may change apart.
    const stamp = `${String(row.updatedAt.getTime())}:${String(row.passwordChangedAt.getTime())}:${String(row.allowPlaintext)}`;
    const current = this.pools.get(sourceId);
    if (current?.stamp === stamp) return current;
    if (current) {
      this.pools.delete(sourceId);
      void current.backend.end().catch(() => undefined);
      void current.replica?.backend.end().catch(() => undefined);
    }
    const source: SourceRow = {
      engine: row.engine,
      host: row.host,
      port: row.port,
      database: row.database,
      username: row.username,
      password: decryptSecret(
        row.passwordCiphertext,
        row.passwordNonce,
        this.deps.key,
        "source",
      ),
      tlsCa: row.tlsCa,
      allowPlaintext: row.allowPlaintext,
      connectionLimit: row.connectionLimit,
      queryTimeoutMs: row.queryTimeoutMs,
    };
    const log: Log = (error) =>
      this.deps.log(error, "source connection failed");
    const plaintext =
      this.deps.settings.allowPlaintext || source.allowPlaintext;
    const open = (target: SourceRow): Backend => {
      switch (row.engine) {
        case "postgres":
          return postgresBackend(target, plaintext, log);
        case "mysql":
        case "mariadb":
          return mysqlBackend(target, plaintext, log);
        case "sqlserver":
          return sqlServerBackend(target, plaintext, log);
        case "oracle":
          return oracleBackend(target, plaintext, log);
        default:
          throw new AppError("source_engine_unsupported", row.engine);
      }
    };
    const backend = open(source);
    let replica: Replica | null = null;
    if (row.replicaHost && row.replicaPort) {
      if (!this.deps.settings.allows(row.replicaHost)) {
        throw new AppError("source_host_not_allowed");
      }
      const replicaPassword =
        row.replicaPasswordCiphertext && row.replicaPasswordNonce
          ? decryptSecret(
              row.replicaPasswordCiphertext,
              row.replicaPasswordNonce,
              this.deps.key,
              "source",
            )
          : source.password;
      const standby = open({
        ...source,
        host: row.replicaHost,
        port: row.replicaPort,
        database: row.replicaDatabase ?? row.database,
        username: row.replicaUsername ?? row.username,
        password: replicaPassword,
      });
      // A transaction that reads nothing: it signs in, or does not.
      const reach = () =>
        standby.read(
          () => Promise.resolve(),
          () => undefined,
        );
      replica = { backend: standby, watch: new ReplicaWatch(reach) };
    }
    const entry = { backend, replica, stamp, engine: row.engine };
    this.pools.set(sourceId, entry);
    return entry;
  }

  /**
   * Runs `body` against the source in one read-only transaction: on its
   * replica when it has one, unless the read asks for the primary.
   */
  async read<T>(
    sourceId: string,
    body: (run: Run) => Promise<T>,
    options: { primary?: boolean } = {},
  ): Promise<T> {
    if (readerLeaving()?.aborted) throw new AppError("request_closed");
    const { backend, replica, engine } = await this.entry(sourceId);
    const runRead = (target: Backend) =>
      measureSource({ id: sourceId, engine }, "read", () =>
        target.read(body, (cause) =>
          this.deps.log(cause, "source read failed"),
        ),
      );
    if (!replica || options.primary || !replica.watch.asked())
      return runRead(backend);
    try {
      return await runRead(replica.backend);
    } catch (error) {
      // A replica that cannot be reached, or went silent, hands the read to
      // the primary. One whose own limit ended the query does not: the same
      // query would load the primary as long, which the replica is there to
      // spare.
      if (
        error instanceof AppError &&
        (error.code === "source_unreachable" || unanswered(error.cause))
      ) {
        replica.watch.silent();
        this.deps.log(error, "source replica unreachable; reading primary");
        return runRead(backend);
      }
      throw error;
    }
  }

  /**
   * Runs `body` against the source in one read-write transaction. When it
   * fails, `wasRolledBack` tells whether nothing changed.
   */
  async write<T>(sourceId: string, body: WriteBody<T>): Promise<T> {
    const { backend, engine } = await this.entry(sourceId);
    return measureSource({ id: sourceId, engine }, "write", () =>
      backend.write(body, (cause) =>
        this.deps.log(cause, "source write failed"),
      ),
    );
  }

  /** Closes a source's pool, as when it is deleted. */
  async forget(sourceId: string): Promise<void> {
    const current = this.pools.get(sourceId);
    this.pools.delete(sourceId);
    await current?.backend.end().catch(() => undefined);
    await current?.replica?.backend.end().catch(() => undefined);
  }

  async close(): Promise<void> {
    const all = [...this.pools.values()];
    this.pools.clear();
    await Promise.allSettled(
      all.flatMap((entry) => [
        entry.backend.end(),
        ...(entry.replica ? [entry.replica.backend.end()] : []),
      ]),
    );
  }
}

let current: SourcePools | undefined;

/** Set once at start; reads of external tables go through it. */
export function setSourcePools(pools: SourcePools | undefined): void {
  current = pools;
}

export function sourcePools(): SourcePools {
  if (!current) throw new Error("Source pools not started");
  return current;
}
