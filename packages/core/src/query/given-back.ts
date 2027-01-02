/**
 * A value of a client's row in a type TableurDB shows and does not write (an
 * identifier, a time of day, an interval, bytes, a document), given back to
 * the row when it is put back from the trash: the inverse of the text it was
 * read as (`readColumn`).
 */
import { AppError } from "../errors";
import { isMysqlBytes, type DialectName } from "./dialect";
import type { EngineTable, PhysicalColumn } from "./engine";
import { SqlParams, type ParameterizedSql } from "./params";
import { tableSql } from "./storage";

/** What is bound, and the SQL that makes the column's own type of it. */
type GivenBack = { bound: string; sql: (placeholder: string) => string };

const asIs = (bound: string): GivenBack => ({ bound, sql: (sql) => sql });

/** The hexadecimal of bytes written as base64. */
const hexOf = (base64: string): string =>
  Array.from(atob(base64), (byte) =>
    byte.charCodeAt(0).toString(16).padStart(2, "0"),
  ).join("");

const HEX = /^(?:[0-9A-F]{2})*$/;
const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The bytes of a BLOB a page reads on Oracle, and of any bytes on MySQL. */
const ORACLE_BLOB_READ = 2_000;
const MYSQL_BYTES_READ = 1_000;
/** The characters of an XML or a vector a page reads on Oracle. */
const ORACLE_TEXT_READ = 1_000;

/** The type's name, without its lengths: `interval day to second`. */
export const typeOf = (type: string): string =>
  type
    .toLowerCase()
    .replace(/\(\s*\d+\s*(?:,\s*-?\d+\s*)?\)/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * How a new row takes back what a page read of one that is gone, or undefined
 * where that text is not the whole value, or may not be: bytes read up to a
 * bound, a shape without its reference system, a variant without its type, a
 * type nobody here knows.
 */
export function givenBack(
  dialect: DialectName,
  physical: Pick<PhysicalColumn, "type">,
  text: string,
): GivenBack | undefined {
  const type = typeOf(physical.type);
  switch (dialect) {
    case "postgres":
      // Every type reads the text it writes, in its column's own type.
      return asIs(text);
    case "mysql":
    case "mariadb":
      return mysqlGivenBack(type, physical.type, text);
    case "sqlserver":
      return sqlServerGivenBack(type, text);
    case "oracle":
      return oracleGivenBack(type, text);
  }
}

const MYSQL_TEXTS = new Set(["time", "json", "uuid", "inet4", "inet6"]);

/** A number as an engine writes it: `5`, `1.5e200`, `1.7E+308`. */
const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const MYSQL_NUMBERS =
  /^(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|double|float)\b/;

function mysqlGivenBack(
  type: string,
  declared: string,
  text: string,
): GivenBack | undefined {
  if (MYSQL_TEXTS.has(type) || type.startsWith("set(")) return asIs(text);
  if (type === "bit") {
    return /^[01]{1,64}$/.test(text)
      ? { bound: text, sql: (sql) => `cast(conv(${sql}, 2, 10) as unsigned)` }
      : undefined;
  }
  if (MYSQL_NUMBERS.test(type))
    return NUMBER.test(text) ? asIs(text) : undefined;
  if (!isMysqlBytes(declared) || !text.startsWith("0x")) return undefined;
  const hex = text.slice(2);
  const length = Number(/\((\d+)\)/.exec(declared)?.[1] ?? Infinity);
  const whole = length <= MYSQL_BYTES_READ || hex.length < 2 * MYSQL_BYTES_READ;
  return whole && HEX.test(hex)
    ? { bound: hex, sql: (sql) => `unhex(${sql})` }
    : undefined;
}

function sqlServerGivenBack(type: string, text: string): GivenBack | undefined {
  switch (type) {
    case "uniqueidentifier":
    case "time":
    case "xml":
    case "hierarchyid":
      return { bound: text, sql: (sql) => `cast(${sql} as ${type})` };
    case "datetimeoffset":
      return { bound: text, sql: (sql) => `cast(${sql} as datetimeoffset)` };
    case "float":
    case "real":
      return NUMBER.test(text)
        ? { bound: text, sql: (sql) => `cast(${sql} as float)` }
        : undefined;
    // A page reads bytes as base64, whole.
    case "binary":
    case "varbinary":
    case "varbinary(max)":
    case "image":
      return BASE64.test(text)
        ? {
            bound: `0x${hexOf(text)}`,
            sql: (sql) => `convert(varbinary(max), ${sql}, 1)`,
          }
        : undefined;
    default:
      return undefined;
  }
}

/** How Oracle's dates are written whole, a year before ours with its sign. */
export const ORACLE_DATE = "SYYYY-MM-DD HH24:MI:SS";
export const ORACLE_TIMESTAMP = `${ORACLE_DATE}.FF9`;
/** With its zone, by its name or its offset. */
export const ORACLE_ZONED = `${ORACLE_TIMESTAMP} TZR`;

const ORACLE_INSTANT = /^-?\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{1,9}/;

function oracleGivenBack(type: string, text: string): GivenBack | undefined {
  const made = (by: string): GivenBack => ({
    bound: text,
    sql: (sql) => `${by}(${sql})`,
  });
  switch (type) {
    case "json":
      return asIs(text);
    case "interval day to second":
      return made("to_dsinterval");
    case "interval year to month":
      return made("to_yminterval");
    case "raw":
      return HEX.test(text) ? made("hextoraw") : undefined;
    case "blob":
      return HEX.test(text) && text.length < 2 * ORACLE_BLOB_READ
        ? { bound: text, sql: (sql) => `to_blob(hextoraw(${sql}))` }
        : undefined;
    case "xmltype":
      return text.length < ORACLE_TEXT_READ ? made("xmltype") : undefined;
    case "vector":
      return text.length < ORACLE_TEXT_READ ? made("to_vector") : undefined;
    // From here on, kept apart when the row is deleted, since a field does
    // not show all that such a value holds (`buildExactValues`).
    case "date":
      return /^-?\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)
        ? { bound: text, sql: (sql) => `to_date(${sql}, '${ORACLE_DATE}')` }
        : undefined;
    case "timestamp with time zone":
    case "timestamp with local time zone":
      return ORACLE_INSTANT.test(text) &&
        /^ [\w+:/-]+$/.test(text.replace(ORACLE_INSTANT, ""))
        ? {
            bound: text,
            sql: (sql) => `to_timestamp_tz(${sql}, '${ORACLE_ZONED}')`,
          }
        : undefined;
    case "binary_double":
    case "binary_float":
      return /^(?:nan|-?inf)$/i.test(text) || NUMBER.test(text)
        ? made(`to_${type}`)
        : undefined;
    case "number":
    case "float":
      return NUMBER.test(text) ? made("to_number") : undefined;
    case "timestamp":
      return ORACLE_INSTANT.test(text) &&
        text.replace(ORACLE_INSTANT, "") === ""
        ? {
            bound: text,
            sql: (sql) => `to_timestamp(${sql}, '${ORACLE_TIMESTAMP}')`,
          }
        : undefined;
    default:
      return undefined;
  }
}

/**
 * The columns of a table that take no value from this account, and `why`:
 * `filled` by its database itself (computed, an identity that is always its
 * own, a version, a column of a view that stands for no other), or `denied`,
 * the account's right to insert leaving it out. Oracle calls an XML column
 * virtual too, for the hidden one that stores it. SQL Server grants the right
 * on a whole table.
 */
export function buildUntakenColumns(table: EngineTable): ParameterizedSql {
  const { external } = table;
  if (!external) throw new AppError("internal_error", "native table");
  const params = new SqlParams();
  const text = (): string => {
    switch (external.dialect) {
      case "postgres": {
        const filled =
          "(a.attgenerated <> '' or a.attidentity = 'a' or not pg_column_is_updatable(a.attrelid, a.attnum, true))";
        return `select a.attname as "name", case when ${filled} then 'filled' else 'denied' end as "why" from pg_attribute a where a.attrelid = to_regclass(${params.bind(tableSql(table))}) and a.attnum > 0 and not a.attisdropped and (${filled} or not has_column_privilege(a.attrelid, a.attnum, 'INSERT'))`;
      }
      case "mysql":
      case "mariadb": {
        const filled =
          "(extra like '%GENERATED%' and extra not like '%DEFAULT_GENERATED%')";
        return `select column_name as "name", case when ${filled} then 'filled' else 'denied' end as "why" from information_schema.columns where table_schema = ${params.bind(external.schema)} and table_name = ${params.bind(external.name)} and (${filled} or find_in_set('insert', privileges) = 0)`;
      }
      case "sqlserver":
        return `select c.name as "name", 'filled' as "why" from sys.columns c where c.object_id = object_id(${params.bind(tableSql(table))}) and (c.is_computed = 1 or c.is_identity = 1 or c.system_type_id = 189)`;
      case "oracle": {
        const [owner, name] = [
          params.bind(external.schema),
          params.bind(external.name),
        ];
        const filled =
          "((c.virtual_column = 'YES' and c.data_type_owner is null) or i.generation_type = 'ALWAYS' or exists (select 1 from all_views v join all_updatable_columns u on u.owner = v.owner and u.table_name = v.view_name where v.owner = c.owner and v.view_name = c.table_name and u.column_name = c.column_name and u.insertable = 'NO'))";
        const granted = (view: string) =>
          `select 1 from ${view} p where p.table_schema = c.owner and p.table_name = c.table_name and p.privilege = 'INSERT' and (p.grantee in (sys_context('USERENV', 'SESSION_USER'), 'PUBLIC') or p.grantee in (select role from session_roles))`;
        const denied = `(exists (${granted("all_col_privs")}) and not exists (${granted("all_col_privs")} and p.column_name = c.column_name) and not exists (${granted("all_tab_privs")}))`;
        return `select c.column_name as "name", case when ${filled} then 'filled' else 'denied' end as "why" from all_tab_cols c left join all_tab_identity_cols i on i.owner = c.owner and i.table_name = c.table_name and i.column_name = c.column_name where c.owner = ${owner} and c.table_name = ${name} and c.hidden_column = 'NO' and (${filled} or ${denied})`;
      }
    }
  };
  return { text: text(), values: params.values };
}
