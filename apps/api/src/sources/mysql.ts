import { AppError, cutAt } from "@tableurdb/core";
import mysql from "mysql2/promise";
import type {
  CheckOptions,
  SideRefusal,
  SourceCheck,
  SourceConnection,
} from "./types.js";
import { ANSWER_GRACE_MS, unanswered } from "./answer-limit.js";
import {
  addressRefused,
  certificateCode,
  connectionError,
  oldTlsCode,
} from "./connection-error.js";

/**
 * The oldest servers supported: window functions and JSON_TABLE; on MySQL,
 * derived tables that read the outer row and LATERAL (8.0.14), and the
 * view of check constraints the list of a source's tables reads (8.0.16).
 */
const MINIMUM = { mysql: [8, 0, 16], mariadb: [10, 6, 0] } as const;

/**
 * True when grants make an account an administrator (ADR 0026): anything
 * on `*.*` but `USAGE`. Rows of every database are the server's own too:
 * a global SELECT reads its accounts' password hashes, a global UPDATE
 * rewrites its grants. A dedicated account is granted database by
 * database.
 */
export function isAdministrator(grants: readonly string[]): boolean {
  for (const grant of grants) {
    // The server writes these lines: one space between words, so that a
    // long run of them is not read again from each of its positions.
    const line = grant.replace(/\s+/g, " ");
    const global = /^GRANT (.+?) ON \*\.\* TO /is.exec(line);
    if (!global) continue;
    if (/\bWITH GRANT OPTION\b/i.test(line)) return true;
    const privileges = (global[1] ?? "").split(",").map((item) => {
      const privilege = item.trim();
      return (
        privilege.endsWith(")") ? cutAt(privilege, "(").trimEnd() : privilege
      ).toUpperCase();
    });
    if (privileges.some((item) => item !== "USAGE")) return true;
  }
  return false;
}

/** `8.4.3` or `11.4.4-MariaDB-ubu2404`: which server, and is it recent enough. */
export function serverFlavor(version: string): {
  engine: "mysql" | "mariadb";
  supported: boolean;
} {
  const engine = /mariadb/i.test(version) ? "mariadb" : "mysql";
  const parts = version
    .split(/[.-]/)
    .slice(0, 3)
    .map((part) => Number.parseInt(part, 10) || 0);
  const needed = MINIMUM[engine];
  // The first part that differs decides.
  const order = needed
    .map((need, index) => (parts[index] ?? 0) - need)
    .find((difference) => difference !== 0);
  return { engine, supported: (order ?? 0) >= 0 };
}

/**
 * The TLS of every connection to a MySQL or MariaDB source: the chain, and
 * the host as it was declared on the certificate (ADR 0026). Nothing turns
 * either off.
 */
export function mysqlTls(tlsCa: string | null | undefined) {
  return {
    rejectUnauthorized: true,
    verifyIdentity: true,
    ca: tlsCa ?? undefined,
  };
}

/** How TableurDB connects to a MySQL or MariaDB source, to check or read. */
export function mysqlOptions(
  source: Omit<SourceConnection, "engine" | "queryTimeoutMs">,
  allowPlaintext: boolean,
): mysql.ConnectionOptions {
  return {
    host: source.host,
    port: source.port,
    database: source.database,
    user: source.username,
    password: source.password,
    connectTimeout: 10_000,
    connectAttributes: { program_name: "TableurDB" },
    // No switch turns verification off (ADR 0026): only the operator's
    // development flag connects without TLS at all.
    ssl: allowPlaintext ? undefined : mysqlTls(source.tlsCa),
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    dateStrings: true,
    timezone: "Z",
  };
}

/** A statement outside the pools, answered within the source's limit. */
export function limitedStatement(
  source: Pick<SourceConnection, "queryTimeoutMs">,
  sql: string,
): mysql.QueryOptions {
  return { sql, timeout: source.queryTimeoutMs + ANSWER_GRACE_MS };
}

/**
 * The SQL modes of every session, in place of the server's: those the
 * dialect is written in (quoted identifiers, `||`, a backslash as itself),
 * a value a column cannot hold refused, never cut or clamped, and no zero
 * date. A server's own, or one its `init_connect` sets, may change what a
 * statement means: an empty text read as null, NOT taken before the
 * comparison it heads, a CHAR read padded, a fraction cut.
 */
const SQL_MODES = [
  "ANSI_QUOTES",
  "PIPES_AS_CONCAT",
  "NO_BACKSLASH_ESCAPES",
  "STRICT_ALL_TABLES",
  "NO_ZERO_IN_DATE",
  "NO_ZERO_DATE",
  "ERROR_FOR_DIVISION_BY_ZERO",
  "NO_ENGINE_SUBSTITUTION",
].join(",");

/**
 * What a MySQL session may sort in, at least. The server's own 256 KiB must
 * hold some fifteen of the values a sort carries, or it refuses the
 * statement: a page grouped by a link that lists thousands of rows was
 * never read. MySQL takes of it what a sort fills. MariaDB refuses none of
 * these sorts, and keeps its own.
 */
const SORT_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * What every session reads and writes with (see dialect.ts), set after
 * sign-in, whatever the server, its `init_connect` or the account set
 * before: UTF-8 both ways, the modes above, UTC, long link lists, exact
 * division, every row a select asks for, room to sort, and the source's
 * limits on a statement and on a lock, a row's or a table's definition (a
 * DBA's ALTER TABLE or LOCK TABLES).
 */
export function mysqlSession(
  source: { engine: string; queryTimeoutMs: number },
  lockWaitMs = source.queryTimeoutMs,
): string {
  const lockWait = String(
    Math.max(1, Math.ceil(Math.min(source.queryTimeoutMs, lockWaitMs) / 1000)),
  );
  const ownToEngine =
    source.engine === "mariadb"
      ? `max_statement_time = ${String(source.queryTimeoutMs / 1000)}`
      : `max_execution_time = ${String(source.queryTimeoutMs)}, sort_buffer_size = cast(greatest(@@sort_buffer_size, ${String(SORT_BUFFER_BYTES)}) as unsigned)`;
  return `set names utf8mb4 collate utf8mb4_unicode_ci, sql_mode = '${SQL_MODES}', time_zone = '+00:00', group_concat_max_len = 16777216, div_precision_increment = 30, sql_select_limit = 18446744073709551615, innodb_lock_wait_timeout = ${lockWait}, lock_wait_timeout = ${lockWait}, ${ownToEngine}`;
}

/**
 * Signs in to a MySQL or MariaDB source the way every read does: verified
 * TLS (with the pasted certificate when there is one), the program name
 * TableurDB, UTC for TIMESTAMP values, exact numbers as text, and the
 * session every read has. The account must not administer the server, the
 * server must be the engine the administrator chose, and recent enough.
 * The caller ends it.
 */
export async function connectMysql(
  source: SourceConnection,
  options: { allowPlaintext: boolean },
): Promise<{ connection: mysql.Connection; serverVersion: string }> {
  let connection: mysql.Connection | undefined;
  try {
    connection = await mysql.createConnection(
      mysqlOptions(source, options.allowPlaintext),
    );
    // A connection that drops reports through the query that waits on it.
    connection.on("error", () => undefined);
    const [rows] = await connection.query<mysql.RowDataPacket[]>(
      limitedStatement(
        source,
        "select version() as version, current_role() as roles, convert_tz('2000-01-01 00:00:00', '+00:00', 'Europe/Paris') is not null as zones",
      ),
    );
    const version = String(rows[0]?.version ?? "");
    const flavor = serverFlavor(version);
    if (flavor.engine !== source.engine) {
      throw new AppError("source_engine_mismatch", flavor.engine);
    }
    if (!flavor.supported) {
      throw new AppError("source_version_unsupported", version);
    }
    if (isAdministrator(await grantsOf(connection, source, rows[0]))) {
      throw new AppError("source_admin_account");
    }
    // Named zones need the server's time zone tables (mysql_tzinfo_to_sql):
    // without them CONVERT_TZ is null, and dates would read blank.
    if (Number(rows[0]?.zones) !== 1) {
      throw new AppError("source_time_zones_missing");
    }
    await connection.query(limitedStatement(source, mysqlSession(source)));
    return { connection, serverVersion: version };
  } catch (error) {
    await connection?.end().catch(() => undefined);
    const told = mysqlSourceError(error);
    // An account held to TLS is refused in clear in the words of a wrong
    // password, and nothing says which it was.
    throw options.allowPlaintext && told.code === "source_auth_failed"
      ? new AppError("source_auth_failed_in_clear", { cause: error })
      : told;
  }
}

/** The account's grants, with those of its active roles. */
async function grantsOf(
  connection: mysql.Connection,
  source: SourceConnection,
  session: mysql.RowDataPacket | undefined,
): Promise<string[]> {
  // The server's own: a mismatch was refused before.
  const { engine } = source;
  const roles: unknown = session?.roles;
  // MariaDB lists the current role's grants with the user's own; MySQL
  // shows a role's only when asked to use it.
  const statement =
    engine === "mysql" && typeof roles === "string" && roles !== "NONE"
      ? `show grants for current_user() using ${roles}`
      : engine === "mysql"
        ? "show grants for current_user()"
        : "show grants";
  const [rows] = await connection.query<mysql.RowDataPacket[]>(
    limitedStatement(source, statement),
  );
  return rows.map((row) => String(Object.values(row)[0] ?? ""));
}

export async function checkMysql(
  source: SourceConnection,
  options: CheckOptions,
): Promise<SourceCheck> {
  const { connection, serverVersion } = await connectMysql(source, options);
  try {
    const side = options.sideSchema
      ? await sideRefusal(connection, source, options.sideSchema)
      : undefined;
    return { serverVersion, ...(side ? { side } : {}) };
  } catch (error) {
    throw mysqlSourceError(error);
  } finally {
    await connection.end().catch(() => undefined);
  }
}

/**
 * Enters the side schema, a database here. The server tells an account with
 * no right on it nothing of whether it exists (1044), as it will when a
 * field is added. The right to create a table there is not looked for: it
 * may come from a role or a pattern of names.
 */
export async function sideRefusal(
  connection: Pick<mysql.Connection, "query">,
  source: Pick<SourceConnection, "queryTimeoutMs">,
  schema: string,
): Promise<SideRefusal | undefined> {
  try {
    await connection.query(
      limitedStatement(source, `use ${mysql.escapeId(schema)}`),
    );
    return undefined;
  } catch (error) {
    const errno =
      error && typeof error === "object" && "errno" in error
        ? Number(error.errno)
        : 0;
    if (errno === 1049) return "source_side_missing";
    if (errno === 1044) return "source_side_denied";
    throw error;
  }
}

/** What went wrong, as an administrator can fix it; never the raw text. */
export function mysqlSourceError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : undefined;
  const message = error instanceof Error ? error.message : "";
  if (
    code === "ER_ACCESS_DENIED_ERROR" ||
    code === "ER_NOT_SUPPORTED_AUTH_MODE"
  )
    return new AppError("source_auth_failed");
  if (code === "ER_BAD_DB_ERROR" || code === "ER_DBACCESS_DENIED_ERROR")
    return new AppError("source_unknown_database");
  const errno =
    error && typeof error === "object" && "errno" in error
      ? Number(error.errno)
      : undefined;
  // 1130: no account of this name for where TableurDB calls from; 1129:
  // the server blocked that host after too many broken connections.
  if (error instanceof Error && (errno === 1130 || errno === 1129))
    return addressRefused(error);
  if (errno === 3159) return new AppError("source_tls_required");
  // MySQL's statement time limit (3024) and MariaDB's (1969, which mysql2
  // does not name), a lock waited for past it (1205: a write says the row
  // is busy before this), or no answer within it.
  if (errno === 3024 || errno === 1969 || errno === 1205 || unanswered(error))
    return new AppError("source_timeout", { cause: error });
  if (code === "HANDSHAKE_NO_SSL_SUPPORT" || /secure connection/i.test(message))
    return new AppError("source_tls_unavailable");
  // mysql2 writes its own code over that of any handshake that failed: a
  // TLS too old to be taken, or a certificate it refuses.
  if (code === "HANDSHAKE_SSL_ERROR") {
    if (oldTlsCode(message))
      return new AppError("source_tls_too_old", { cause: error });
    return new AppError("source_tls_failed", certificateCode(message) ?? code, {
      cause: error,
    });
  }
  return connectionError(error) ?? new AppError("source_unreachable");
}
