/**
 * The rows of a client's table that ids name. An id is the text of the
 * row's key (`keyId`), and no index of the client's serves that text: asked
 * of it alone, one row read the whole table. The key is asked too, in its
 * own type, wherever every id is one its columns can hold; the text then
 * says which of the rows found are the ones named, as it always did.
 */
import { AppError } from "../errors";
import { cutAt } from "../plain-text";
import { dialectOf, isMysqlBytes, type DialectName } from "./dialect";
import { isSqlServerBytes } from "./dialect-sqlserver";
import type { EngineTable } from "./engine";
import { keyParam, keyValues } from "./external-write";
import type { SqlParams } from "./params";
import { isLive, keyType } from "./storage";

/**
 * How many values of keys of several columns one read asks for: past them,
 * its rows are found by the text of their ids, which binds each id once.
 */
const KEY_VALUES_ASKED = 500;

/** The largest whole number of each type, for a value cast to it. */
const WHOLE_MAX = new Map([
  ["tinyint", 127n],
  ["smallint", 32_767n],
  ["mediumint", 8_388_607n],
  ["int", 2_147_483_647n],
  ["integer", 2_147_483_647n],
  ["bigint", 9_223_372_036_854_775_807n],
]);

const DECIMALS = new Set(["numeric", "decimal", "number"]);
const TEXTS = new Set([
  "text",
  "varchar",
  "character varying",
  "char",
  "character",
  "nvarchar",
  "nchar",
  "varchar2",
  "nvarchar2",
]);
const UUIDS = new Set(["uuid", "uniqueidentifier"]);

const ASCII = /^[\x20-\x7e]+$/;
const WHOLE = /^(?:0|-?[1-9]\d{0,18})$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SIZE = /\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/;

/**
 * Whether a column of a type can hold a value written as an id writes it,
 * so that reading it in that type fails on no engine and finds the same
 * rows. A type left out (a date, a double) is read by its text alone.
 */
function holds(
  dialect: DialectName,
  type: string | undefined,
  value: string,
): boolean {
  if (type === undefined) return false;
  const declared = type.trim().toLowerCase();
  const name = cutAt(declared, "(")
    .replace(/ unsigned$/, "")
    .trim();
  const [, precision, scale = "0"] = SIZE.exec(declared) ?? [];
  if (UUIDS.has(name)) return UUID.test(value);
  if (TEXTS.has(name)) {
    if (dialect === "postgres" || dialect === "sqlserver") return true;
    // MySQL and MariaDB refuse a letter the column's character set has not,
    // and Oracle what is longer than the column, counted in bytes.
    return (
      ASCII.test(value) &&
      (dialect !== "oracle" || value.length <= Number(precision ?? 0))
    );
  }
  // Bytes, as an id writes them (`mysqlKeyValue`).
  if ((dialect === "mysql" || dialect === "mariadb") && isMysqlBytes(type)) {
    return ASCII.test(value);
  }
  if (dialect === "sqlserver" && isSqlServerBytes(type)) return true;
  if (!WHOLE.test(value)) return false;
  if (DECIMALS.has(name)) {
    return (
      precision === undefined ||
      value.replace("-", "").length <= Number(precision) - Number(scale)
    );
  }
  const max = WHOLE_MAX.get(name);
  if (max === undefined) return false;
  const whole = BigInt(value);
  return whole <= max && whole >= (name === "tinyint" ? 0n : -max);
}

/** A number as a column of any scale writes it, and what some hold besides. */
const NUMBER = /^(?:-?\d+(?:\.\d+)?|NaN|-?Infinity)$/;

/**
 * Whether no row was ever named `value` by a key column of this type: what
 * someone asked for in vain, and nothing of the table's. False where the type
 * does not tell.
 */
export function neverHeld(type: string | null, value: string): boolean {
  const name = cutAt((type ?? "").trim().toLowerCase(), "(")
    .replace(/ unsigned$/, "")
    .trim();
  if (UUIDS.has(name)) return !UUID.test(value);
  if (WHOLE_MAX.has(name)) return !/^-?\d+$/.test(value);
  return DECIMALS.has(name) && !NUMBER.test(value);
}

/** The key each id names, or undefined unless its columns can hold them all. */
function keysNamed(
  table: EngineTable,
  ids: readonly string[],
): string[][] | undefined {
  const key = table.external?.key ?? [];
  if (key.length === 0) return undefined;
  if (key.length > 1 && key.length * ids.length > KEY_VALUES_ASKED) {
    return undefined;
  }
  const { name: dialect } = dialectOf(table);
  const keys: string[][] = [];
  for (const id of ids) {
    let values: string[];
    try {
      values = keyValues(table, id);
    } catch (error) {
      // An id no row of the table can have: its text says so.
      if (error instanceof AppError) return undefined;
      throw error;
    }
    const held = key.every((name, index) =>
      holds(dialect, keyType(table, name), values[index] ?? ""),
    );
    if (!held) return undefined;
    keys.push(values);
  }
  return keys;
}

/**
 * True on the rows `ids` name. `id` is the row's id and `key` its key's
 * columns, as the statement reads them there; a table read from its copy
 * has the first alone.
 */
export function rowsNamedSql(
  table: EngineTable,
  row: { id: string; key: readonly string[] },
  ids: readonly string[],
  params: SqlParams,
): string {
  const d = dialectOf(table);
  // SQL Server takes 2,100 parameters: a value read twice is bound once. On
  // PostgreSQL a parameter has the one type its first use gives it, and is
  // compared with no column of another: a value is bound once a type there.
  const held = new Map<string, string>();
  const bind = (value: unknown, type = ""): string => {
    const once = `${d.name === "postgres" ? type : ""}:${String(value)}`;
    const placeholder = held.get(once) ?? params.bind(value);
    held.set(once, placeholder);
    return placeholder;
  };
  const named = d.inTexts(
    row.id,
    d.textList(ids, (value) => bind(value)),
  );
  const keys = isLive(table) ? keysNamed(table, ids) : undefined;
  if (!keys || keys.length === 0 || row.key.length === 0) return named;
  const types = (table.external?.key ?? []).map((name) => keyType(table, name));
  const value = (values: readonly string[], index: number) =>
    keyParam(d.name, types[index], values[index], {
      bind: (item) => bind(item, types[index]),
    });
  const [only] = row.key;
  const found =
    row.key.length === 1
      ? `${only ?? ""} in (${keys.map((values) => value(values, 0)).join(", ")})`
      : `(${keys
          .map(
            (values) =>
              `(${row.key.map((sql, index) => `${sql} = ${value(values, index)}`).join(" and ")})`,
          )
          .join(" or ")})`;
  return `(${found} and ${named})`;
}

/**
 * True where a column that holds the key of a row of `target` holds one of
 * those `ids` name: what lets the engine find the rows of a link by the
 * index of their foreign key. Null where the column cannot hold them all.
 */
export function keyHeldSql(
  own: EngineTable,
  column: string,
  sql: string,
  ids: readonly string[],
  params: SqlParams,
): string | null {
  const { name: dialect } = dialectOf(own);
  const type = keyType(own, column);
  if (ids.length === 0 || !ids.every((id) => holds(dialect, type, id))) {
    return null;
  }
  return `${sql} in (${ids.map((id) => keyParam(dialect, type, id, params)).join(", ")})`;
}
