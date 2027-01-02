/**
 * Writes to a client's table (ADRs 0006, 0007): the statements that lock
 * rows, change them, add them, and delete them, in the client's engine.
 *
 * A row is named by its key as the read engine names it (`keyId`): one
 * column's value as text, or several as JSON. A value is written in the
 * column's own type, the inverse of how the read engine reads it
 * (`readColumn`): an instant in UTC goes back to the zone a date and time
 * without one is stored in. Placeholders are `$n`, as in reads; each
 * engine's driver rewrites them.
 */
import type { CellValue } from "../cell-values";
import { numberToDecimal } from "../decimal";
import { AppError } from "../errors";
import { keptByMysql, parseJsonDocument } from "../json-text";
import { isTimeZone } from "../field-config";
import { currentZone } from "../time-zones";
import { dialectOf, mysqlKeyValue, type DialectName } from "./dialect";
import { FIELD_SQL, sideColumnType, type SideFieldType } from "./field-sql";
import { isSqlServerBytes, windowsZone } from "./dialect-sqlserver";
import type { EngineColumn, EngineTable, PhysicalColumn } from "./engine";
import { givenBack } from "./given-back";
import { parseIsoInstant } from "./iso-instant";
import { quoteExternalIdent, SqlParams, type ParameterizedSql } from "./params";
import { keyColumns, keyType, tableSql } from "./storage";
import { cutAt, trimEndRun } from "../plain-text";
import {
  insideConvertedSpan,
  offsetAt,
  throughZone,
  zoneHistory,
} from "./zone-history";

/** A client column, with where and how it is stored. */
export type StoredColumn = EngineColumn & { physical: PhysicalColumn };

export type ExternalValue = {
  column: StoredColumn;
  value: CellValue;
  /** The value is the text a page read, given back to a new row (`givenBack`). */
  asRead?: true;
};

function external(table: EngineTable) {
  const found = table.external;
  if (!found) throw new AppError("internal_error", "native table");
  if (found.key.length === 0) throw new AppError("external_table_no_key");
  return found;
}

/** A JSON value of a key, as text; numbers keep the digits they were written with. */
type Scalar = string | null;

/**
 * The scalars of a JSON array or object, in order, without turning numbers
 * into floats: a `bigint` key past 2^53 keeps its digits.
 */
function jsonScalars(text: string): Array<{ name?: string; value: Scalar }> {
  let at = 0;
  const fail = (): never => {
    throw new AppError("invalid_row_id");
  };
  const space = () => {
    while (at < text.length && /\s/.test(text[at] ?? "")) at += 1;
  };
  const string = (): string => {
    const match = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(at));
    if (!match) return fail();
    at += match[0].length;
    return JSON.parse(match[0]) as string;
  };
  const scalar = (): Scalar => {
    space();
    if (text[at] === '"') return string();
    const match = /^(?:-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null)/.exec(
      text.slice(at),
    );
    if (!match) return fail();
    at += match[0].length;
    return match[0] === "null" ? null : match[0];
  };
  space();
  const open = text[at];
  if (open !== "[" && open !== "{") return fail();
  const close = open === "[" ? "]" : "}";
  at += 1;
  const items: Array<{ name?: string; value: Scalar }> = [];
  space();
  if (text[at] === close) return fail();
  for (;;) {
    space();
    let name: string | undefined;
    if (open === "{") {
      name = string();
      space();
      if (text[at] !== ":") return fail();
      at += 1;
    }
    items.push({ ...(name === undefined ? {} : { name }), value: scalar() });
    space();
    if (text[at] === ",") {
      at += 1;
      continue;
    }
    if (text[at] !== close) return fail();
    at += 1;
    space();
    if (at !== text.length) return fail();
    return items;
  }
}

/**
 * The key values a row's id names, in key order: the inverse of the
 * dialect's `keyId`. One key column: the id itself. Several: a JSON array
 * (PostgreSQL, MySQL, MariaDB) or an object `{"k0": …}` (SQL Server).
 */
export function keyValues(table: EngineTable, id: string): string[] {
  const { key, dialect } = external(table);
  if (id.length > 1_000) {
    throw new AppError("invalid_row_id");
  }
  if (key.length === 1) return [id];
  const items = jsonScalars(id);
  const ordered =
    dialect === "sqlserver"
      ? key.map(
          (_, index) =>
            items.find((item) => item.name === `k${String(index)}`)?.value,
        )
      : items.map((item) => item.value);
  if (
    ordered.length !== key.length ||
    ordered.some((value) => value === null || value === undefined)
  ) {
    throw new AppError("invalid_row_id");
  }
  return ordered as string[];
}

/** A declared type safe to write into SQL: `decimal(14,2)`, `nvarchar(50)`. */
const SAFE_TYPE =
  /^[a-z][a-z0-9_]*(?: [a-z][a-z0-9_]*)*(?:\(\s*(?:\d+|max)\s*(?:,\s*\d+\s*)?\))?(?: unsigned)?$/i;

function declared(type: string | undefined): string | undefined {
  const trimmed = type?.trim();
  return trimmed && trimmed.length <= 64 && SAFE_TYPE.test(trimmed)
    ? trimmed
    : undefined;
}

function baseType(type: string): string {
  return cutAt(type.toLowerCase(), "(").replace(/\s+/g, " ").trim();
}

/**
 * A key value, bound in `params`, as its column is compared with it.
 * PostgreSQL reads the text in the column's type, and so do MySQL and
 * MariaDB but for bytes (`mysqlKeyValue`); SQL Server would convert a text
 * column to the parameter's Unicode instead, so the parameter takes the
 * column's type, unless it is the hexadecimal `keyId` gives of its bytes.
 * Oracle writes a date in a key of several columns as JSON does, with a
 * `T` where its session's format has a space: it is read either way.
 */
export function keyParam(
  dialect: DialectName,
  type: string | undefined,
  value: string | undefined,
  params: Pick<SqlParams, "bind">,
): string {
  if (dialect === "mysql" || dialect === "mariadb") {
    return mysqlKeyValue(type, value, (item) => params.bind(item));
  }
  // Oracle gives the type of bytes without the length a cast to it asks for.
  if (dialect === "oracle" && type !== undefined && baseType(type) === "raw") {
    return /^(?:[0-9A-F]{2})+$/.test(value ?? "")
      ? `hextoraw(${params.bind(value)})`
      : "null";
  }
  const placeholder = params.bind(value);
  if (
    dialect === "sqlserver" &&
    isSqlServerBytes(type) &&
    /^0x(?:[0-9A-F]{2})*$/.test(value ?? "")
  ) {
    return `convert(varbinary(8000), ${placeholder}, 1)`;
  }
  const sqlType =
    dialect === "sqlserver" || dialect === "oracle"
      ? declared(type)
      : undefined;
  if (!sqlType) return placeholder;
  const read =
    dialect === "oracle" && /^(?:date|timestamp)\b/i.test(sqlType)
      ? `replace(${placeholder}, 'T', ' ')`
      : placeholder;
  return `cast(${read} as ${sqlType})`;
}

/** `"k" = $1 and …`: the row a key names. */
function keyMatch(
  table: EngineTable,
  values: readonly string[],
  params: SqlParams,
  alias = "",
): string {
  const { key, dialect } = external(table);
  return key
    .map(
      (name, index) =>
        `${alias}${quoteExternalIdent(name)} = ${keyParam(dialect, keyType(table, name), values[index], params)}`,
    )
    .join(" and ");
}

/**
 * What TableurDB's own writes leave in SQL Server's Change Tracking, as
 * the context of their changes: its name in bytes.
 */
export const CHANGE_CONTEXT = "0x7461626c6575726462";

/** A client's statement, marked as TableurDB's where Change Tracking watches it. */
function marked(table: EngineTable, statement: string): string {
  const { dialect, tracked } = external(table);
  return dialect === "sqlserver" && tracked === true
    ? `with change_tracking_context (${CHANGE_CONTEXT}) ${statement}`
    : statement;
}

/** Rows by their ids: `"k" in (…)` for one key column, else each key. */
export function rowsMatch(
  table: EngineTable,
  ids: readonly string[],
  params: SqlParams,
): string {
  const { key, dialect } = external(table);
  const [single] = key;
  if (key.length === 1 && single !== undefined) {
    const type = keyType(table, single);
    return `${quoteExternalIdent(single)} in (${ids
      .map((id) => keyParam(dialect, type, id, params))
      .join(", ")})`;
  }
  return ids
    .map((id) => `(${keyMatch(table, keyValues(table, id), params)})`)
    .join(" or ");
}

/**
 * `(a, b) > (x, y)` written out, which SQL Server has no syntax for: the
 * rows after a key in the key's order.
 */
export function keysAfter(
  refs: readonly string[],
  values: readonly string[],
): string {
  const terms = refs.map((ref, index) => {
    const equal = refs
      .slice(0, index)
      .map((left, at) => `${left} = ${values[at] ?? ""}`);
    return [...equal, `${ref} > ${values[index] ?? ""}`].join(" and ");
  });
  return terms.map((term) => `(${term})`).join(" or ");
}

/**
 * The rows after the one an id names, in its key's order, on the
 * expression `at` gives each key column. A table read whole a page at a
 * time this way misses none of the rows it keeps, whatever rows go
 * meanwhile.
 */
export function keyAfter(
  table: EngineTable,
  id: string,
  params: SqlParams,
  at: (index: number) => string,
): string {
  const { key, dialect } = external(table);
  const values = keyValues(table, id);
  return `(${keysAfter(
    key.map((_, index) => at(index)),
    key.map((name, index) =>
      keyParam(dialect, keyType(table, name), values[index], params),
    ),
  )})`;
}

const INTEGER =
  /^(?:tinyint|smallint|mediumint|int|integer|bigint|serial|bigserial|smallserial|int2|int4|int8|year)\b/i;

/**
 * An exact type of declared size: `numeric(12,2)`, `decimal(12,2)
 * unsigned`, Oracle's `number(12,2)` and `number(12)`. Its precision, and
 * its scale when given (none is a scale of 0).
 */
const SIZED_DECIMAL =
  /^(?:numeric|decimal|number)\(\s*(\d{1,3})\s*(?:,\s*(-?\d{1,3})\s*)?\)(?:\s+(?:unsigned|zerofill))*$/;

/** The digits a column keeps: whole ones when it says, and decimals. */
type Kept = { whole?: number; scale: number };

/** SQL Server's money types, four decimals each. */
const MONEY: Readonly<Record<string, Kept>> = {
  money: { whole: 15, scale: 4 },
  smallmoney: { whole: 6, scale: 4 },
};

/**
 * The digits a client's exact column keeps, as its type declares them.
 * Undefined where it keeps any (an unbounded `numeric` or `number`), or
 * rounds anyway (a float). A negative scale keeps whole tens, hundreds…
 */
function keptDigits(type: string): Kept | undefined {
  const lower = type.trim().toLowerCase();
  const sized = SIZED_DECIMAL.exec(lower);
  if (sized) {
    const scale = Number(sized[2] ?? "0");
    return { whole: Number(sized[1]) - scale, scale };
  }
  if (INTEGER.test(lower)) return { scale: 0 };
  return Object.hasOwn(MONEY, lower) ? MONEY[lower] : undefined;
}

/**
 * Whether a column keeps a decimal as it is. The engine would round the
 * decimals past its scale without a word, and the value read back would
 * not be the one written.
 */
function keepsAsIs(text: string, kept: Kept): boolean {
  const match = /^-?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new AppError("invalid_cell");
  const whole = (match[1] ?? "").replace(/^0+/, "");
  const decimals = trimEndRun(match[2] ?? "", "0");
  // Places below the units, or above them for a number ending in zeros.
  const places =
    decimals.length > 0
      ? decimals.length
      : -(whole.length - trimEndRun(whole, "0").length);
  return (
    places <= kept.scale &&
    (kept.whole === undefined || whole.length <= kept.whole)
  );
}

/** `YYYY-MM-DD HH:MM:SS[.ffffff]` in UTC, from an instant. */
function utcTimestamp(value: string): string {
  // Seven decimals are SQL Server's; the column's own limit was checked.
  const parsed = parseIsoInstant(value, 1, 7);
  if (!parsed) throw new AppError("invalid_cell");
  return parsed.timestamp;
}

/**
 * `utc` (`YYYY-MM-DD HH:MM:SS[.f]`) as the wall clock of `zone`, where
 * CONVERT_TZ would leave it as it is; undefined inside its span.
 */
function wallClockOutsideSpan(utc: string, zone: string): string | undefined {
  const [whole = "", fraction = ""] = utc.split(".");
  const at = Date.parse(`${whole.replace(" ", "T")}Z`);
  if (Number.isNaN(at) || insideConvertedSpan(at)) return undefined;
  const history = zoneHistory(zone);
  if (!history) return undefined;
  const local = new Date(at + offsetAt(history, at) * 1000).toISOString();
  return `${local.slice(0, 10)} ${local.slice(11, 19)}${fraction ? `.${fraction}` : ""}`;
}

/** A zone as `dialect` names it: Oracle's own files keep every former name. */
function zoneName(dialect: DialectName, zone: string): string {
  if (!isTimeZone(zone)) throw new AppError("invalid_input");
  return dialect === "oracle" ? zone : currentZone(zone);
}

/** A number as an exact decimal string, refused where its column would round it. */
function decimalOf(column: StoredColumn, value: CellValue): string {
  const text =
    typeof value === "number" ? numberToDecimal(value) : String(value);
  if (text === undefined) throw new AppError("invalid_cell");
  const kept = keptDigits(column.physical.type);
  if (kept && !keepsAsIs(text, kept)) {
    throw new AppError("source_value_invalid", column.label);
  }
  return text;
}

/**
 * A document in its one spelling, which an engine that keeps its text would
 * not give it, and refused where MySQL would round a number of it.
 */
function documentOf(
  dialect: DialectName,
  column: StoredColumn,
  value: CellValue,
): string {
  const text = typeof value === "string" ? parseJsonDocument(value) : undefined;
  if (text === undefined) throw new AppError("invalid_cell");
  const doubles =
    dialect === "mysql" && baseType(column.physical.type) === "json";
  if (doubles && !keptByMysql(text)) {
    throw new AppError("source_value_invalid", column.label);
  }
  return text;
}

/**
 * A value in its column's type, bound: the inverse of the read. `held` is
 * the column itself in an update, whose value a day keeps its time from.
 */
function writeValue(
  dialect: DialectName,
  column: StoredColumn,
  value: CellValue,
  params: SqlParams,
  held?: string,
): string {
  if (value === null) return "null";
  const { physical } = column;
  const type = baseType(physical.type);
  const sql = FIELD_SQL[column.fieldType];
  if (!sql.writesToClient || sql.holds === null) {
    throw new AppError("column_is_read_only", column.label);
  }
  switch (sql.holds) {
    case "flag":
      if (typeof value !== "boolean") throw new AppError("invalid_cell");
      // MySQL's boolean is a tinyint; tedious binds a boolean as a bit.
      if (
        dialect === "mysql" ||
        dialect === "mariadb" ||
        dialect === "oracle"
      ) {
        return params.bind(value ? 1 : 0);
      }
      return dialect === "sqlserver"
        ? params.bind(value)
        : params.bind(value ? "true" : "false");
    case "number":
      return params.bind(decimalOf(column, value));
    case "text":
      if (typeof value !== "string") throw new AppError("invalid_cell");
      return params.bind(value);
    case "document": {
      const document = params.bind(documentOf(dialect, column, value));
      // PostgreSQL takes a bound text for text; the other engines read a
      // document out of the text they are given.
      return dialect === "postgres"
        ? `cast(${document} as ${type === "json" ? "json" : "jsonb"})`
        : document;
    }
    case "day": {
      if (typeof value !== "string") throw new AppError("invalid_cell");
      if (dialect !== "oracle") return params.bind(value);
      // Oracle reads a bound text by the session's format, which has a
      // time; and its DATE keeps a time of day, which a field of days
      // neither shows nor changes: an update keeps the one it had.
      const day = `to_date(${params.bind(value)}, 'YYYY-MM-DD')`;
      return held === undefined || type !== "date"
        ? day
        : `${day} + nvl(${held} - trunc(${held}), 0)`;
    }
    case "instant": {
      if (typeof value !== "string") throw new AppError("invalid_cell");
      const utc = utcTimestamp(value);
      const zone = zoneName(dialect, physical.zone);
      if (dialect === "postgres") {
        const instant = `${params.bind(`${utc}Z`)}::timestamptz`;
        return type === "timestamp without time zone" || type === "timestamp"
          ? `(${instant} at time zone '${zone}')`
          : instant;
      }
      if (dialect === "sqlserver") {
        const instant = `cast(${params.bind(`${utc} +00:00`)} as datetimeoffset)`;
        if (type === "datetimeoffset") return instant;
        return zone === "UTC"
          ? `cast(${instant} as datetime2(7))`
          : `cast(${instant} at time zone '${windowsZone(zone)}' as datetime2(7))`;
      }
      if (dialect === "oracle") {
        const instant = `to_timestamp_tz(${params.bind(`${utc} +00:00`)}, 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM')`;
        // `timestamp(6) with time zone`: the precision sits inside the name.
        const named = physical.type
          .toLowerCase()
          .replace(/\(\s*\d+\s*\)/g, "")
          .replace(/\s+/g, " ")
          .trim();
        return named === "timestamp with time zone" ||
          named === "timestamp with local time zone"
          ? instant
          : zone === "UTC"
            ? `cast(${instant} as timestamp(6))`
            : `cast(from_tz(cast(${instant} as timestamp), '+00:00') at time zone '${zone}' as timestamp(6))`;
      }
      // TIMESTAMP reads and writes in the session's zone, UTC; DATETIME
      // has none, and is stored in the source's: by CONVERT_TZ inside the
      // span it converts, by the zone's history outside it (ADR 0187).
      if (type === "datetime" && zone !== "UTC") {
        const local = wallClockOutsideSpan(utc, zone);
        return local === undefined
          ? throughZone(
              zone,
              (named) => `convert_tz(${params.bind(utc)}, '+00:00', ${named})`,
            )
          : params.bind(local);
      }
      return params.bind(utc);
    }
    case "link":
      // A link writes the client's own foreign key: the target's key.
      if (typeof value !== "string") throw new AppError("invalid_relation");
      return keyParam(dialect, physical.type, value, params);
  }
}

/**
 * Oracle has no lock timeout for a session: each lock says how long it
 * waits for a row another write holds, as long as the others do.
 */
const ORACLE_LOCK_WAIT_SECONDS = 10;

/** Locks the rows `where` keeps in `from` until the transaction ends. */
function lockRows(dialect: DialectName, from: string, where: string): string {
  switch (dialect) {
    case "sqlserver":
      return `select 1 as "locked" from ${from} with (updlock, holdlock, rowlock) where ${where}`;
    case "oracle":
      return `select 1 as "locked" from ${from} where ${where} for update wait ${String(ORACLE_LOCK_WAIT_SECONDS)}`;
    case "mariadb":
    case "mysql":
    case "postgres":
      return `select 1 as "locked" from ${from} where ${where} for update`;
  }
}

/**
 * Locks rows until the write's transaction ends, so no one changes them
 * between the read that compares and the write. SQL Server holds an
 * update lock to the end of the transaction.
 */
export function buildExternalLock(
  table: EngineTable,
  ids: readonly string[],
): ParameterizedSql {
  const params = new SqlParams();
  const { dialect } = external(table);
  const where = rowsMatch(table, ids, params);
  return {
    text: lockRows(dialect, tableSql(table), where),
    values: params.values,
  };
}

/** What a statement writes in one column of a row. */
function valueSql(
  dialect: DialectName,
  { column, value, asRead }: ExternalValue,
  params: SqlParams,
  held?: string,
): string {
  if (!asRead) return writeValue(dialect, column, value, params, held);
  const back =
    typeof value === "string"
      ? givenBack(dialect, column.physical, value)
      : undefined;
  if (!back) throw new AppError("column_is_read_only", column.label);
  return back.sql(params.bind(back.bound));
}

function assignments(
  dialect: DialectName,
  values: readonly ExternalValue[],
  params: SqlParams,
  /** An update's: each value may read the one it replaces. */
  update = false,
): Array<{ name: string; sql: string }> {
  return values.map((item) => {
    const name = quoteExternalIdent(item.column.physical.name);
    return {
      name,
      sql: valueSql(dialect, item, params, update ? name : undefined),
    };
  });
}

export function buildExternalUpdate(
  table: EngineTable,
  id: string,
  values: readonly ExternalValue[],
): ParameterizedSql {
  const { dialect } = external(table);
  const params = new SqlParams();
  const set = assignments(dialect, values, params, true);
  if (set.length === 0) throw new AppError("no_columns");
  const where = keyMatch(table, keyValues(table, id), params);
  return {
    text: marked(
      table,
      `update ${tableSql(table)} set ${set.map((item) => `${item.name} = ${item.sql}`).join(", ")} where ${where}`,
    ),
    values: params.values,
  };
}

export function buildExternalDelete(
  table: EngineTable,
  id: string,
): ParameterizedSql {
  const params = new SqlParams();
  const where = keyMatch(table, keyValues(table, id), params);
  return {
    text: marked(table, `delete from ${tableSql(table)} where ${where}`),
    values: params.values,
  };
}

/**
 * Whether a trigger of the client's writes in place of the statement, and
 * may have set it aside without a word: SQL Server counts the rows such a
 * trigger was given, not those it wrote. Null for the other engines, which
 * count what changed.
 */
export function buildTriggerCheck(
  table: EngineTable,
  action: "insert" | "update" | "delete",
): ParameterizedSql | null {
  if (external(table).dialect !== "sqlserver") return null;
  const params = new SqlParams();
  const name = params.bind(tableSql(table));
  const event = params.bind(action.toUpperCase());
  return {
    text: `select count(*) as "found" from sys.triggers t join sys.trigger_events e on e.object_id = t.object_id where t.parent_id = object_id(${name}) and t.is_instead_of_trigger = 1 and t.is_disabled = 0 and e.type_desc = ${event}`,
    values: params.values,
  };
}

/**
 * Adds a row. On PostgreSQL and SQL Server the statement returns the new
 * row's id; MySQL and MariaDB have no RETURNING for it, so
 * `buildInsertedId` reads it next, in the same transaction.
 */
export function buildExternalInsert(
  table: EngineTable,
  values: readonly ExternalValue[],
): ParameterizedSql {
  const { dialect, key } = external(table);
  const d = dialectOf(table);
  const params = new SqlParams();
  const set = assignments(dialect, values, params);
  // A row of defaults only: MySQL and MariaDB have no DEFAULT VALUES, and
  // Oracle takes the default of one column by name.
  const [first] = key;
  const named =
    set.length > 0
      ? ` (${set.map((item) => item.name).join(", ")})`
      : dialect === "oracle" && first !== undefined
        ? ` (${quoteExternalIdent(first)})`
        : "";
  const into = `insert into ${tableSql(table)}${named}`;
  const rows =
    set.length > 0
      ? ` values (${set.map((item) => item.sql).join(", ")})`
      : dialect === "mysql" || dialect === "mariadb"
        ? " () values ()"
        : dialect === "oracle"
          ? " values (default)"
          : " default values";
  if (dialect === "postgres") {
    const id = d.keyId(keyColumns(table, ""));
    return {
      text: `${into}${rows} returning ${id} as "id"`,
      values: params.values,
    };
  }
  if (dialect === "sqlserver") {
    // OUTPUT INTO a table variable: a plain OUTPUT fails on a table with
    // triggers, and OUTPUT takes no subquery.
    const columns = key.map((name, index) => {
      const type = declared(keyType(table, name));
      if (!type) throw new AppError("source_row_key_unknown");
      return { name, alias: `k${String(index)}`, type };
    });
    const id = d.keyId(
      columns.map((column) => ({
        sql: `a."${column.alias}"`,
        type: column.type,
      })),
    );
    return {
      text: `declare @ag table (${columns.map((column) => `"${column.alias}" ${column.type}`).join(", ")}); ${marked(table, `${into} output ${columns.map((column) => `inserted.${quoteExternalIdent(column.name)}`).join(", ")} into @ag${rows}`)}; select ${id} as "id" from @ag a`,
      values: params.values,
    };
  }
  if (dialect === "oracle" && key.length > 0) {
    // RETURNING takes INTO there: a block keeps the key in variables of
    // the columns' own types, then gives the id back as a result.
    const kept = key.map((_, index) => `"tableurdb_k${String(index)}"`);
    const declared = key
      .map(
        (name, index) =>
          `${kept[index] ?? ""} ${tableSql(table)}.${quoteExternalIdent(name)}%type;`,
      )
      .join(" ");
    return {
      text: `declare ${declared} "tableurdb_id" sys_refcursor; begin ${into}${rows} returning ${key.map((name) => quoteExternalIdent(name)).join(", ")} into ${kept.join(", ")}; open "tableurdb_id" for select ${d.keyId(kept.map((sql) => ({ sql })))} as "id" from dual; dbms_sql.return_result("tableurdb_id"); end;`,
      values: params.values,
    };
  }
  return { text: `${into}${rows}`, values: params.values };
}

/**
 * MySQL and MariaDB: the id of the row just added, from the key values it
 * was given, else from its AUTO_INCREMENT key. Null when neither names it.
 */
export function buildInsertedId(
  table: EngineTable,
  values: readonly ExternalValue[],
): ParameterizedSql | null {
  const { key } = external(table);
  const d = dialectOf(table);
  const params = new SqlParams();
  const id = d.keyId(keyColumns(table, "t"));
  const given = key.map((name) =>
    values.find((item) => item.column.physical.name === name),
  );
  if (given.every((item) => item && item.value !== null)) {
    const where = key
      .map((name, index) => {
        const item = given[index];
        if (!item) throw new AppError("source_row_key_unknown");
        return `t.${quoteExternalIdent(name)} = ${valueSql(d.name, item, params)}`;
      })
      .join(" and ");
    return {
      text: `select ${id} as "id" from ${tableSql(table)} t where ${where}`,
      values: params.values,
    };
  }
  const [single] = key;
  if (key.length !== 1 || single === undefined) return null;
  return {
    text: `select ${id} as "id" from ${tableSql(table)} t where t.${quoteExternalIdent(single)} = last_insert_id()`,
    values: [],
  };
}

/**
 * Whether two values of a cell are the same, as the read engine returns
 * them: numbers by value (`12.50` is `12.5`), anything else exactly.
 */
export function sameCell(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (
    left === null ||
    right === null ||
    left === undefined ||
    right === undefined
  )
    return (left ?? null) === (right ?? null);
  const number = (value: unknown) =>
    typeof value === "number"
      ? numberToDecimal(value)
      : typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value)
        ? value
        : undefined;
  const a = number(left);
  const b = number(right);
  if (a !== undefined && b !== undefined) {
    return canonicalDecimal(a) === canonicalDecimal(b);
  }
  return JSON.stringify(left) === JSON.stringify(right);
}

/** `-012.50` reads `-12.5`; `-0` reads `0`. */
export function canonicalDecimal(text: string): string {
  const negative = text.startsWith("-");
  const [whole = "0", fraction = ""] = text.replace(/^-/, "").split(".");
  const integer = whole.replace(/^0+(?=\d)/, "");
  const decimals = trimEndRun(fraction, "0");
  const body = decimals ? `${integer}.${decimals}` : integer;
  return negative && body !== "0" ? `-${body}` : body;
}

/* ------------------------------------------------------------------ */
/* Side tables (ADR 0032)                                              */
/* ------------------------------------------------------------------ */

function sideSql(table: EngineTable): string {
  const side = external(table).side;
  if (!side) throw new AppError("internal_error", "no side table");
  return `${quoteExternalIdent(side.schema)}.${quoteExternalIdent(side.name)}`;
}

/**
 * The side table of an exposed table, keyed like it: the client's key
 * columns, in their declared types, and nothing else until a field is
 * added. No foreign key: the client's table stays as it is.
 */
export function buildSideTable(table: EngineTable): ParameterizedSql {
  const { key } = external(table);
  const columns = key.map((name) => {
    const type = declared(keyType(table, name));
    if (!type) throw new AppError("source_row_key_unknown");
    return `${quoteExternalIdent(name)} ${type} not null`;
  });
  return {
    text: `create table ${sideSql(table)} (${columns.join(", ")}, primary key (${key.map((name) => quoteExternalIdent(name)).join(", ")}))`,
    values: [],
  };
}

/** A field's column in the side table: nullable, of its field's type. */
export function buildSideColumn(
  table: EngineTable,
  name: string,
  fieldType: SideFieldType,
): ParameterizedSql {
  const { dialect } = external(table);
  const add =
    dialect === "sqlserver" || dialect === "oracle" ? "add" : "add column";
  return {
    text: `alter table ${sideSql(table)} ${add} ${quoteExternalIdent(name)} ${sideColumnType(dialect, fieldType)} null`,
    values: [],
  };
}

/**
 * Writes side values of one row, adding its side row if it has none: the
 * row is the client's row the key names. The client's row is locked by
 * then, so two writers never race for the side row.
 */
export function buildSideUpsert(
  table: EngineTable,
  id: string,
  values: readonly ExternalValue[],
): ParameterizedSql {
  const { key, dialect } = external(table);
  const params = new SqlParams();
  const keys = keyValues(table, id).map((value, index) => {
    const name = key[index] ?? "";
    return {
      name: quoteExternalIdent(name),
      sql: keyParam(dialect, keyType(table, name), value, params),
    };
  });
  const set = assignments(dialect, values, params);
  if (set.length === 0) throw new AppError("no_columns");
  const into = `insert into ${sideSql(table)} (${[...keys, ...set].map((item) => item.name).join(", ")}) values (${[...keys, ...set].map((item) => item.sql).join(", ")})`;
  switch (dialect) {
    case "postgres":
      return {
        text: `${into} on conflict (${keys.map((item) => item.name).join(", ")}) do update set ${set.map((item) => `${item.name} = excluded.${item.name}`).join(", ")}`,
        values: params.values,
      };
    case "sqlserver": {
      const where = keys
        .map((item) => `${item.name} = ${item.sql}`)
        .join(" and ");
      return {
        text: `update ${sideSql(table)} set ${set.map((item) => `${item.name} = ${item.sql}`).join(", ")} where ${where}; if @@rowcount = 0 ${into}`,
        values: params.values,
      };
    }
    case "oracle": {
      const cols = [...keys, ...set];
      const match = keys
        .map((item) => `t.${item.name} = src.${item.name}`)
        .join(" and ");
      return {
        text: `merge into ${sideSql(table)} t using (select ${cols.map((item) => `${item.sql} as ${item.name}`).join(", ")} from dual) src on (${match}) when matched then update set ${set.map((item) => `t.${item.name} = src.${item.name}`).join(", ")} when not matched then insert (${cols.map((item) => item.name).join(", ")}) values (${cols.map((item) => `src.${item.name}`).join(", ")})`,
        values: params.values,
      };
    }
    case "mariadb":
    case "mysql":
      return {
        text: `${into} on duplicate key update ${set.map((item) => `${item.name} = values(${item.name})`).join(", ")}`,
        values: params.values,
      };
  }
}

/**
 * The rows that `ids` name by the key of `table`, each with the id it has by
 * `next`, another key of the same table: as `former` and as `row_id`. Found
 * by the key's own columns, as an index serves them; or by the text of their
 * ids (`asText`), which reads the whole table and refuses no id.
 */
export function buildFormerKeys(
  table: EngineTable,
  next: EngineTable,
  ids: readonly string[],
  asText = false,
): ParameterizedSql {
  const params = new SqlParams();
  const d = dialectOf(table);
  const former = d.keyId(keyColumns(table, ""));
  const where = asText
    ? d.inTexts(
        former,
        d.textList(ids, (value) => params.bind(value)),
      )
    : rowsMatch(table, ids, params);
  return {
    text: `select ${former} as ${quoteExternalIdent("former")}, ${d.keyId(keyColumns(next, ""))} as ${quoteExternalIdent("row_id")} from ${tableSql(table)} where ${where}`,
    values: params.values,
  };
}

/**
 * Fills the side table of `next`, just made, with the rows of the one
 * `table` has: both are the same client's table, each by its own key.
 */
export function buildSideCopy(
  table: EngineTable,
  next: EngineTable,
  columns: readonly string[],
): ParameterizedSql {
  const keys = external(next).key.map((name) => quoteExternalIdent(name));
  const fields = columns.map((name) => quoteExternalIdent(name));
  const on = external(table)
    .key.map((name) => quoteExternalIdent(name))
    .map((name) => `t.${name} = s.${name}`)
    .join(" and ");
  return {
    text: `insert into ${sideSql(next)} (${[...keys, ...fields].join(", ")}) select ${[...keys.map((name) => `t.${name}`), ...fields.map((name) => `s.${name}`)].join(", ")} from ${sideSql(table)} s join ${tableSql(table)} t on ${on}`,
    values: [],
  };
}

/** Takes the side values of these rows away. */
export function buildSideDelete(
  table: EngineTable,
  ids: readonly string[],
): ParameterizedSql {
  const params = new SqlParams();
  const where = rowsMatch(table, ids, params);
  return {
    text: `delete from ${sideSql(table)} where ${where}`,
    values: params.values,
  };
}

/**
 * Side rows for the rows `ids` name, where they have none: an empty one
 * to lock, so a change of TableurDB's own fields on a row of a table the
 * account may not update is compared under a lock too.
 */
export function buildSideEnsure(
  table: EngineTable,
  ids: readonly string[],
): ParameterizedSql | null {
  const { key, dialect } = external(table);
  // SQL Server's HOLDLOCK locks a missing row's key: nothing to add.
  if (dialect === "sqlserver") return null;
  const params = new SqlParams();
  const names = key.map((name) => quoteExternalIdent(name)).join(", ");
  if (dialect === "oracle") {
    const statements = ids.map((id) => {
      const values = keyValues(table, id);
      const where = keyMatch(table, values, params);
      const row = values
        .map((value, index) =>
          keyParam(dialect, keyType(table, key[index] ?? ""), value, params),
        )
        .join(", ");
      return `insert into ${sideSql(table)} (${names}) select ${row} from dual where not exists (select 1 from ${sideSql(table)} where ${where});`;
    });
    // One call runs one statement: a block holds them all.
    return {
      text: `begin ${statements.join(" ")} end;`,
      values: params.values,
    };
  }
  const rows = ids.map(
    (id) =>
      `(${keyValues(table, id)
        .map((value, index) =>
          keyParam(dialect, keyType(table, key[index] ?? ""), value, params),
        )
        .join(", ")})`,
  );
  return {
    text:
      dialect === "postgres"
        ? `insert into ${sideSql(table)} (${names}) values ${rows.join(", ")} on conflict do nothing`
        : `insert ignore into ${sideSql(table)} (${names}) values ${rows.join(", ")}`,
    values: params.values,
  };
}

/** Locks side rows until the write's transaction ends. */
export function buildSideLock(
  table: EngineTable,
  ids: readonly string[],
): ParameterizedSql {
  const params = new SqlParams();
  const { dialect } = external(table);
  const where = rowsMatch(table, ids, params);
  return {
    text: lockRows(dialect, sideSql(table), where),
    values: params.values,
  };
}
