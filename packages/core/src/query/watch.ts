/**
 * Changes other applications make in a client's table (ADRs 0006, 0031):
 * the statements a check runs in the client's engine.
 *
 * - **A column the database sets on every change**, a date and time
 *   (`updated_at`) or SQL Server's `rowversion`. A check reads the rows
 *   past where the last one stopped, in the column's order, then the key's
 *   to page past rows sharing a value. A date and time is set when a
 *   transaction writes, not when it commits: a check also reads again a
 *   short window behind, where a late commit lands. A `rowversion` stops
 *   short of the oldest open transaction's, so nothing lands behind it.
 * - **SQL Server's Change Tracking**, which the DBA enables: the rows
 *   added, changed, and deleted since a version, by their key.
 *
 * A row is named by its key as the read engine names it (`keyId`). Values
 * travel as the engine writes them as text and go back in the column's
 * own type. Placeholders are `$n`, as in reads.
 */
import { AppError } from "../errors";
import { dialectOf, type DialectName } from "./dialect";
import type { EngineTable } from "./engine";
import {
  CHANGE_CONTEXT,
  keyParam,
  keysAfter,
  rowsMatch,
} from "./external-write";
import { quoteExternalIdent, SqlParams, type ParameterizedSql } from "./params";
import { keyColumns, keyType, tableSql } from "./storage";
import { withoutGroups } from "../plain-text";

/** How a column tells changes: by a date and time, or SQL Server's rowversion. */
type WatchKind = "time" | "version";

/** A client column a check reads: its name and declared type. */
export type WatchColumn = { name: string; type: string };

/** A declared type safe to write into SQL: `datetime2(3)`, `timestamp with time zone`. */
const SAFE_TYPE =
  /^[a-z][a-z0-9_]*(?: [a-z][a-z0-9_]*)*(?:\(\s*\d+\s*\))?(?: [a-z][a-z0-9_]*)*$/i;

function base(type: string): string {
  return withoutGroups(type.toLowerCase()).replace(/\s+/g, " ").trim();
}

const TIME_TYPES: Record<DialectName, ReadonlySet<string>> = {
  postgres: new Set([
    "timestamp with time zone",
    "timestamp without time zone",
    "timestamptz",
    "timestamp",
  ]),
  mysql: new Set(["datetime", "timestamp"]),
  mariadb: new Set(["datetime", "timestamp"]),
  sqlserver: new Set([
    "datetime",
    "datetime2",
    "smalldatetime",
    "datetimeoffset",
  ]),
  oracle: new Set([
    "timestamp",
    "timestamp with time zone",
    "timestamp with local time zone",
  ]),
};

/**
 * Whether a column can tell changes, and how: a date and time with a
 * time, or SQL Server's `rowversion` (`timestamp` there). Null otherwise.
 */
export function watchKind(
  dialect: DialectName,
  type: string,
): WatchKind | null {
  const name = base(type);
  if (
    dialect === "sqlserver" &&
    (name === "rowversion" || name === "timestamp")
  )
    return "version";
  return TIME_TYPES[dialect].has(name) ? "time" : null;
}

function external(table: EngineTable) {
  const found = table.external;
  if (!found) throw new AppError("internal_error", "native table");
  if (found.key.length === 0) throw new AppError("external_table_no_key");
  return found;
}

function declaredType(column: WatchColumn): string {
  const type = column.type.trim();
  if (type.length > 64 || !SAFE_TYPE.test(type)) {
    throw new AppError("source_watch_column");
  }
  return type;
}

function kindOf(table: EngineTable, column: WatchColumn): WatchKind {
  const kind = watchKind(external(table).dialect, column.type);
  if (!kind) throw new AppError("source_watch_column");
  return kind;
}

/** The column's value as text the engine reads back exactly. */
function markText(dialect: DialectName, kind: WatchKind, ref: string): string {
  if (kind === "version") {
    return `convert(varchar(18), cast(${ref} as binary(8)), 1)`;
  }
  switch (dialect) {
    case "postgres":
      // Sessions of a source read in UTC: an instant keeps its offset.
      return `(${ref})::text`;
    case "sqlserver":
      return `convert(varchar(40), ${ref}, 126)`;
    case "oracle":
      return `to_char(cast(${ref} as timestamp with time zone) at time zone '+00:00', 'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM')`;
    case "mariadb":
    case "mysql":
      return `cast(${ref} as char)`;
  }
}

/** A text value of the column, back in its own type. */
function markValue(
  dialect: DialectName,
  kind: WatchKind,
  column: WatchColumn,
  placeholder: string,
): string {
  if (kind === "version") return `convert(binary(8), ${placeholder}, 1)`;
  switch (dialect) {
    case "postgres":
      return `${placeholder}::${declaredType(column)}`;
    case "sqlserver":
      return `convert(${declaredType(column)}, ${placeholder}, 126)`;
    case "oracle":
      return `to_timestamp_tz(${placeholder}, 'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM')`;
    case "mariadb":
    case "mysql":
      // MySQL reads the text in the column's type, in the session's zone.
      return placeholder;
  }
}

/** `value` moved back by `seconds`. */
function behind(dialect: DialectName, value: string, seconds: number): string {
  const whole = String(Math.trunc(seconds));
  switch (dialect) {
    case "postgres":
      return `(${value} - interval '${whole} seconds')`;
    case "sqlserver":
      return `dateadd(second, -${whole}, ${value})`;
    case "oracle":
      return `(${value} - numtodsinterval(${whole}, 'SECOND'))`;
    case "mariadb":
    case "mysql":
      return `(${value} - interval ${whole} second)`;
  }
}

/**
 * The engine's time now, in the column's type: a check never takes a value
 * past it for where it stands. Sessions read in UTC, or in the server's own
 * time on SQL Server: a column written in a zone ahead of it only passes
 * through the rows kept apart (`buildWatchFuture`), and nothing is lost.
 */
function clockOf(dialect: DialectName, column: WatchColumn): string {
  const type = declaredType(column);
  switch (dialect) {
    case "postgres":
      return `clock_timestamp()::${type}`;
    case "sqlserver":
      return /^datetimeoffset/i.test(type)
        ? `cast(sysdatetimeoffset() as ${type})`
        : `cast(sysdatetime() as ${type})`;
    case "oracle":
      return "systimestamp";
    case "mariadb":
    case "mysql":
      return "now(6)";
  }
}

/** `value` moved forward by `seconds`. */
function ahead(dialect: DialectName, value: string, seconds: number): string {
  const whole = String(Math.trunc(seconds));
  switch (dialect) {
    case "postgres":
      return `(${value} + interval '${whole} seconds')`;
    case "sqlserver":
      return `dateadd(second, ${whole}, ${value})`;
    case "oracle":
      return `(${value} + numtodsinterval(${whole}, 'SECOND'))`;
    case "mariadb":
    case "mysql":
      return `(${value} + interval ${whole} second)`;
  }
}

function limitClause(
  dialect: DialectName,
  limit: number,
  bind: (value: unknown) => string,
): string {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new AppError("invalid_limit");
  }
  return dialect === "sqlserver" || dialect === "oracle"
    ? ` offset 0 rows fetch next ${String(limit)} rows only`
    : dialect === "postgres"
      ? ` limit ${bind(limit)}`
      : ` limit ${String(limit)}`;
}

/** Where a check stands in the column's order: a value, and the key at it. */
type ColumnMark = { value: string; key: readonly string[] | null };

/**
 * Where a first check starts: the column's highest value, and the highest
 * key when it is one whole number (a row past it was added since).
 */
export function buildWatchStart(
  table: EngineTable,
  column: WatchColumn,
  /** The engine's clock: a row dated past it is no place to start from. */
  upTo?: string,
): ParameterizedSql {
  const { key, dialect } = external(table);
  const kind = kindOf(table, column);
  const ref = `t.${quoteExternalIdent(column.name)}`;
  const [only, ...more] = key;
  if (upTo !== undefined && kind === "time") {
    const params = new SqlParams();
    const mark = `select ${markText(dialect, kind, `max(${ref})`)} as "m" from ${tableSql(table)} t where ${ref} <= ${markValue(dialect, kind, column, params.bind(upTo))}`;
    // The highest key over every row: one dated ahead is not new later.
    const highest =
      only !== undefined && more.length === 0
        ? `(select ${dialectOf(table).keyText(`max(k.${quoteExternalIdent(only)})`, keyType(table, only))} as "top" from ${tableSql(table)} k)`
        : `(select null as "top"${dialect === "oracle" ? " from dual" : ""})`;
    return {
      text: `select a."m" as "m", b."top" as "top" from (${mark}) a cross join ${highest} b`,
      values: params.values,
    };
  }
  const top =
    only !== undefined && more.length === 0
      ? `, ${dialectOf(table).keyText(`max(t.${quoteExternalIdent(only)})`, keyType(table, only))}`
      : ", null";
  const settled =
    kind === "version" ? ` where ${ref} < min_active_rowversion()` : "";
  return {
    text: `select ${markText(dialect, kind, `max(${ref})`)} as "m"${top} as "top" from ${tableSql(table)} t${settled}`,
    values: [],
  };
}

/**
 * Rows past `mark` in the column's order, then the key's: `id`, the
 * column's value `m`, and the key's columns `k0`, `k1`, … to page on.
 */
export function buildWatchPage(
  table: EngineTable,
  column: WatchColumn,
  mark: ColumnMark | null,
  limit: number,
  /** The engine's clock: a row dated past it waits, apart (`buildWatchFuture`). */
  upTo?: string,
): ParameterizedSql {
  const { key, dialect } = external(table);
  const d = dialectOf(table);
  const kind = kindOf(table, column);
  const params = new SqlParams();
  const ref = `t.${quoteExternalIdent(column.name)}`;
  const keys = keyColumns(table, "t");
  // No mark yet: the table was empty, every row is past it.
  let where = `${ref} is not null`;
  if (mark) {
    where = `${ref} > ${markValue(dialect, kind, column, params.bind(mark.value))}`;
  }
  if (mark?.key && mark.key.length === key.length) {
    const again = markValue(dialect, kind, column, params.bind(mark.value));
    const bound = key.map((name, index) =>
      keyParam(dialect, keyType(table, name), mark.key?.[index], params),
    );
    where = `(${where} or (${ref} = ${again} and (${keysAfter(
      keys.map((column) => column.sql),
      bound,
    )})))`;
  }
  if (kind === "version") where += ` and ${ref} < min_active_rowversion()`;
  if (kind === "time" && upTo !== undefined) {
    where += ` and ${ref} <= ${markValue(dialect, kind, column, params.bind(upTo))}`;
  }
  const columns = [
    `${d.keyId(keys)} as "id"`,
    `${markText(dialect, kind, ref)} as "m"`,
    ...keys.map(
      (column, index) =>
        `${d.keyText(column.sql, column.type)} as "k${String(index)}"`,
    ),
  ];
  return {
    text: `select ${columns.join(", ")} from ${tableSql(table)} t where ${where} order by ${[ref, ...keys.map((column) => column.sql)].join(", ")}${limitClause(dialect, limit, (item) => params.bind(item))}`,
    values: params.values,
  };
}

/**
 * The column's value on rows TableurDB wrote, read in its write's own
 * transaction: a check that reads that value later knows the change for
 * TableurDB's, and one that reads another for a change made after it.
 */
export function buildWatchMarks(
  table: EngineTable,
  column: WatchColumn,
  ids: readonly string[],
): ParameterizedSql {
  const { dialect } = external(table);
  const d = dialectOf(table);
  const kind = kindOf(table, column);
  const params = new SqlParams();
  const ref = `t.${quoteExternalIdent(column.name)}`;
  const keys = keyColumns(table, "t");
  return {
    text: `select ${d.keyId(keys)} as "id", ${markText(dialect, kind, ref)} as "m" from ${tableSql(table)} t where ${rowsMatch(table, ids, params)}`,
    values: params.values,
  };
}

/**
 * Rows whose value lies in the `seconds` before `at`, `at` included: where
 * a transaction that wrote before a check but committed after it lands.
 * A date and time only; a rowversion check never leaves one behind.
 */
export function buildWatchWindow(
  table: EngineTable,
  column: WatchColumn,
  at: string,
  seconds: number,
  limit: number,
): ParameterizedSql {
  const { dialect } = external(table);
  const d = dialectOf(table);
  const kind = kindOf(table, column);
  if (kind !== "time") throw new AppError("source_watch_column");
  const params = new SqlParams();
  const ref = `t.${quoteExternalIdent(column.name)}`;
  const keys = keyColumns(table, "t");
  const from = behind(
    dialect,
    markValue(dialect, kind, column, params.bind(at)),
    seconds,
  );
  const to = markValue(dialect, kind, column, params.bind(at));
  return {
    text: `select ${d.keyId(keys)} as "id", ${markText(dialect, kind, ref)} as "m" from ${tableSql(table)} t where ${ref} > ${from} and ${ref} <= ${to} order by ${[ref, ...keys.map((column) => column.sql)].join(", ")}${limitClause(dialect, limit, (item) => params.bind(item))}`,
    values: params.values,
  };
}

/**
 * The engine's clock as the column's values are written, and whether `at`,
 * a stored cursor, is past it. A date and time only.
 */
export function buildWatchClock(
  table: EngineTable,
  column: WatchColumn,
  at?: string | null,
): ParameterizedSql {
  const { dialect } = external(table);
  const kind = kindOf(table, column);
  if (kind !== "time") throw new AppError("source_watch_column");
  const params = new SqlParams();
  const clock = clockOf(dialect, column);
  const ahead =
    at === undefined || at === null
      ? "0"
      : `case when ${markValue(dialect, kind, column, params.bind(at))} > ${clock} then 1 else 0 end`;
  return {
    text: `select ${markText(dialect, kind, clock)} as "clock", ${ahead} as "ahead"${dialect === "oracle" ? " from dual" : ""}`,
    values: params.values,
  };
}

/** Past this, a date is no zone's difference: it says the row is dated ahead. */
const FAR_AHEAD_SECONDS = 86_400;

/**
 * Rows dated past `clock`: `id`, the column's value `m`, and `far` when it
 * is more than a day ahead, the nearest first. A check keeps them apart,
 * so that one of them hides nothing and is told once.
 */
export function buildWatchFuture(
  table: EngineTable,
  column: WatchColumn,
  clock: string,
  limit: number,
): ParameterizedSql {
  const { dialect } = external(table);
  const d = dialectOf(table);
  const kind = kindOf(table, column);
  if (kind !== "time") throw new AppError("source_watch_column");
  const params = new SqlParams();
  const ref = `t.${quoteExternalIdent(column.name)}`;
  const keys = keyColumns(table, "t");
  const far = ahead(
    dialect,
    markValue(dialect, kind, column, params.bind(clock)),
    FAR_AHEAD_SECONDS,
  );
  const from = markValue(dialect, kind, column, params.bind(clock));
  return {
    text: `select ${d.keyId(keys)} as "id", ${markText(dialect, kind, ref)} as "m", case when ${ref} > ${far} then 1 else 0 end as "far" from ${tableSql(table)} t where ${ref} > ${from} order by ${[ref, ...keys.map((column) => column.sql)].join(", ")}${limitClause(dialect, limit, (item) => params.bind(item))}`,
    values: params.values,
  };
}

/** SQL Server's Change Tracking: the current version and the oldest kept. */
export function buildChangeVersion(table: EngineTable): ParameterizedSql {
  const { schema, name, dialect } = external(table);
  if (dialect !== "sqlserver") throw new AppError("source_watch_unavailable");
  return {
    text: `select cast(change_tracking_current_version() as varchar(20)) as "v", cast(change_tracking_min_valid_version(object_id(quotename($1) + '.' + quotename($2))) as varchar(20)) as "min"`,
    values: [schema, name],
  };
}

/** Where a Change Tracking check stands inside the changes it reads. */
type VersionMark = { version: string; key: readonly string[] };

/**
 * The rows changed since version `since` up to `upTo`, in version then key
 * order: `id`, the operation `op` (I, U, D), the version `v`, whether
 * TableurDB made the last change `own`, and the key's columns `k0`, `k1`,
 * … to page on. CHANGETABLE takes a variable only.
 */
export function buildChangeTracking(
  table: EngineTable,
  since: string,
  upTo: string,
  resume: VersionMark | null,
  limit: number,
): ParameterizedSql {
  const { key, dialect } = external(table);
  if (dialect !== "sqlserver") throw new AppError("source_watch_unavailable");
  const d = dialectOf(table);
  const params = new SqlParams();
  const keys = keyColumns(table, "ct");
  const version = "ct.SYS_CHANGE_VERSION";
  let where = `${version} <= cast(${params.bind(upTo)} as bigint)`;
  if (resume && resume.key.length === key.length) {
    const at = `cast(${params.bind(resume.version)} as bigint)`;
    const again = `cast(${params.bind(resume.version)} as bigint)`;
    const bound = key.map((name, index) =>
      keyParam(dialect, keyType(table, name), resume.key[index], params),
    );
    where += ` and (${version} > ${at} or (${version} = ${again} and (${keysAfter(
      keys.map((column) => column.sql),
      bound,
    )})))`;
  }
  const since$ = params.bind(since);
  const columns = [
    `${d.keyId(keys)} as "id"`,
    `ct.SYS_CHANGE_OPERATION as "op"`,
    `cast(${version} as varchar(20)) as "v"`,
    `case when ct.SYS_CHANGE_CONTEXT = ${CHANGE_CONTEXT} then 1 else 0 end as "own"`,
    ...keys.map(
      (column, index) =>
        `${d.keyText(column.sql, column.type)} as "k${String(index)}"`,
    ),
  ];
  return {
    text: `declare @tableurdb_since bigint = cast(${since$} as bigint); select ${columns.join(", ")} from changetable(changes ${tableSql(table)}, @tableurdb_since) ct where ${where} order by ${[version, ...keys.map((column) => column.sql)].join(", ")}${limitClause(dialect, limit, (item) => params.bind(item))}`,
    values: params.values,
  };
}
