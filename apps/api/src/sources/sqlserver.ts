import { AppError } from "@tableurdb/core";
import { Connection, Request, TYPES } from "tedious";
import { codesOf, connectionError } from "./connection-error.js";
import type { CheckOptions, SourceCheck, SourceConnection } from "./types.js";

/** SQL Server 2017 (14) or later: STRING_AGG, TRIM, and CONCAT_WS. */
const MINIMUM_MAJOR = 14;

type SqlServerRow = Record<string, unknown>;

/**
 * Runs one statement and returns its rows by column name. Parameters are
 * named `@p1`, `@p2`, … and bound as the type their value has: text, a
 * whole number, or a boolean.
 */
export async function sqlServerQuery(
  connection: Connection,
  text: string,
  values: readonly unknown[] = [],
): Promise<SqlServerRow[]> {
  return (await sqlServerExecute(connection, text, values)).rows;
}

/** As `sqlServerQuery`, with the number of rows the statement changed. */
export function sqlServerExecute(
  connection: Connection,
  text: string,
  values: readonly unknown[] = [],
): Promise<{ rows: SqlServerRow[]; affected: number }> {
  return new Promise((resolve, reject) => {
    const rows: SqlServerRow[] = [];
    const request = new Request(text, (error, rowCount) => {
      if (error) reject(error);
      else resolve({ rows, affected: rowCount ?? 0 });
    });
    for (const [index, value] of values.entries()) {
      const name = `p${String(index + 1)}`;
      if (typeof value === "number" && Number.isSafeInteger(value)) {
        request.addParameter(name, TYPES.BigInt, value);
      } else if (typeof value === "boolean") {
        request.addParameter(name, TYPES.Bit, value);
      } else if (value === null || value === undefined) {
        request.addParameter(name, TYPES.NVarChar, null);
      } else {
        // The read engine binds text: numbers as decimal strings, lists
        // as JSON.
        const text = typeof value === "string" ? value : JSON.stringify(value);
        request.addParameter(name, TYPES.NVarChar, text, { length: Infinity });
      }
    }
    request.on(
      "row",
      (columns: Array<{ metadata: { colName: string }; value: unknown }>) => {
        const row: SqlServerRow = {};
        for (const column of columns) {
          row[column.metadata.colName] = column.value;
        }
        rows.push(row);
      },
    );
    connection.execSql(request);
  });
}

/**
 * Sets the session's options, as a batch of its own: one set through
 * `sqlServerExecute` ends with the statement that set it.
 */
export function sqlServerOptions(
  connection: Connection,
  text: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    connection.execSqlBatch(
      new Request(text, (error) => {
        if (error) reject(error);
        else resolve();
      }),
    );
  });
}

/**
 * How every connection to a SQL Server source signs in: TLS with the
 * certificate verified (the pasted one when there is one), the program
 * name TableurDB, UTC dates, and the source's time limit. A sysadmin, or
 * an account with CONTROL SERVER, is refused (ADR 0026).
 *
 * A connection, configured as every one to a source is, not yet open. */
export function sqlServerConnection(
  source: SourceConnection,
  options: { allowPlaintext: boolean },
): Connection {
  return new Connection({
    server: source.host,
    authentication: {
      type: "default",
      options: { userName: source.username, password: source.password },
    },
    options: {
      port: source.port,
      database: source.database,
      appName: "TableurDB",
      connectTimeout: 10_000,
      requestTimeout: source.queryTimeoutMs,
      useUTC: true,
      // No switch turns verification off (ADR 0026): only the operator's
      // development flag connects without TLS at all.
      encrypt: !options.allowPlaintext,
      trustServerCertificate: false,
      ...(source.tlsCa
        ? { cryptoCredentialsDetails: { ca: source.tlsCa } }
        : {}),
    },
  });
}

/** Opens a connection; it reports a drop through the request waiting on it. */
export function openSqlServer(connection: Connection): Promise<void> {
  connection.on("error", () => undefined);
  return new Promise<void>((resolve, reject) => {
    connection.connect((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

/**
 * Signs in to a SQL Server source the way every read does, and checks the
 * account and the server. The caller closes the connection.
 */
export async function connectSqlServer(
  source: SourceConnection,
  options: { allowPlaintext: boolean },
): Promise<{ connection: Connection; serverVersion: string }> {
  const connection = sqlServerConnection(source, options);
  // The server says "Login failed" for a wrong password and an unknown
  // database alike; the message before it tells them apart (4060).
  const messages: number[] = [];
  connection.on("errorMessage", (token: { number: number }) => {
    messages.push(token.number);
  });
  try {
    await openSqlServer(connection);
    const [row] = await sqlServerQuery(
      connection,
      `select cast(serverproperty('ProductVersion') as nvarchar(128)) as version,
              cast(serverproperty('ProductMajorVersion') as int) as major,
              is_srvrolemember('sysadmin') as sysadmin,
              has_perms_by_name(null, null, 'CONTROL SERVER') as control,
              has_perms_by_name(db_name(), 'DATABASE', 'CONTROL') as owner`,
    );
    const version = typeof row?.version === "string" ? row.version : "";
    // The server's administrator, or the database's: `db_owner` holds
    // CONTROL of it, as an account granted it does (ADR 0026).
    if (
      [row?.sysadmin, row?.control, row?.owner].some(
        (held) => Number(held) === 1,
      )
    ) {
      throw new AppError("source_admin_account");
    }
    if (Number(row?.major ?? 0) < MINIMUM_MAJOR) {
      throw new AppError("source_version_unsupported", version);
    }
    return { connection, serverVersion: version };
  } catch (error) {
    connection.close();
    if (messages.includes(4060)) throw new AppError("source_unknown_database");
    throw sqlServerSourceError(error);
  }
}

export async function checkSqlServer(
  source: SourceConnection,
  options: CheckOptions,
): Promise<SourceCheck> {
  const { connection, serverVersion } = await connectSqlServer(source, options);
  try {
    if (!options.sideSchema) return { serverVersion };
    // A table is made by who may make one in the database, and alter the
    // schema it goes in.
    const [row] = await sqlServerQuery(
      connection,
      `select schema_id(@p1) as id,
              has_perms_by_name(quotename(@p1), 'SCHEMA', 'ALTER') as alters,
              has_perms_by_name(db_name(), 'DATABASE', 'CREATE TABLE') as creates`,
      [options.sideSchema],
    );
    if (row?.id === null || row?.id === undefined) {
      return { serverVersion, side: "source_side_missing" };
    }
    return Number(row.alters) === 1 && Number(row.creates) === 1
      ? { serverVersion }
      : { serverVersion, side: "source_side_denied" };
  } catch (error) {
    throw sqlServerSourceError(error);
  } finally {
    connection.close();
  }
}

/**
 * The error SQL Server raised first. tedious gathers a request's errors in
 * an AggregateError: a refused statement is followed by 3621, "The
 * statement has been terminated", and the first one says why.
 */
export function firstSqlServerError(error: unknown): unknown {
  if (!(error instanceof AggregateError)) return error;
  const errors: unknown[] = error.errors;
  return (
    errors.find(
      (item) => item && typeof item === "object" && "number" in item,
    ) ??
    errors[0] ??
    error
  );
}

/** What went wrong, as an administrator can fix it; never the raw text. */
export function sqlServerSourceError(raised: unknown): AppError {
  if (raised instanceof AppError) return raised;
  const error = firstSqlServerError(raised);
  const codes = codesOf(error);
  const number =
    error && typeof error === "object" && "number" in error
      ? Number(error.number)
      : undefined;
  const message = error instanceof Error ? error.message : "";
  // 18456: login failed; 4060: cannot open the database.
  if (number === 18456 || codes.includes("ELOGIN")) {
    return /database/i.test(message) && /open/i.test(message)
      ? new AppError("source_unknown_database")
      : new AppError("source_auth_failed");
  }
  if (number === 4060) return new AppError("source_unknown_database");
  // tedious names a request and a connection out of time alike.
  if (codes.includes("ETIMEOUT")) {
    return /request/i.test(message)
      ? new AppError("source_timeout")
      : new AppError("source_unreachable", "ETIMEDOUT", { cause: error });
  }
  const failed = connectionError(error);
  if (failed) return failed;
  if (/certificate|self[- ]signed/i.test(message))
    return new AppError("source_tls_failed");
  // tedious has one code for a server without TLS and for one that takes
  // nothing else.
  if (/requires encryption/i.test(message))
    return new AppError("source_tls_required");
  if (/encrypt/i.test(message)) return new AppError("source_tls_unavailable");
  return new AppError("source_unreachable");
}
