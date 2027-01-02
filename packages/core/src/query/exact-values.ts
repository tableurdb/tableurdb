/**
 * What a client's row holds that its fields do not show, kept beside a row
 * that is deleted: an Oracle DATE's time of day, the offset an instant was
 * written with, the 5 under a ticked box, a number past what a field holds.
 * Each is the text its engine gives of the whole value, and `givenBack` is
 * the way back.
 */
import { AppError } from "../errors";
import { dialectOf, type DialectName } from "./dialect";
import type { EngineTable, PhysicalColumn } from "./engine";
import { rowsMatch } from "./external-write";
import {
  ORACLE_DATE,
  ORACLE_TIMESTAMP,
  ORACLE_ZONED,
  typeOf,
} from "./given-back";
import { holdsOf } from "./field-sql";
import { quoteExternalIdent, SqlParams, type ParameterizedSql } from "./params";
import { keyColumns, tableSql } from "./storage";

type Exact = {
  /** The whole value, as text. */
  text: (at: string) => string;
  /** The values a field shows a part of; none where it shows each it reads. */
  more?: (at: string) => string;
};

const MYSQL_NUMBER =
  /^(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|double|float)\b/;

/** An instant of Oracle in its own zone, or by its offset in an hour lived twice. */
const oracleZoned = (at: string): string => {
  const named = `to_char(${at}, '${ORACLE_ZONED}')`;
  const offset = `to_char(${at}, '${ORACLE_TIMESTAMP} TZH:TZM')`;
  return `trim(case when to_timestamp_tz(${named}, '${ORACLE_ZONED}') = ${at} then ${named} else ${offset} end)`;
};

/** Past the microsecond, and before our era: a page shows neither. */
const pastTheField = (at: string): string =>
  `extract(year from cast(${at} as timestamp)) < 1 or to_char(${at}, 'FF9') not like '%000'`;

function oracleExact(type: string): Exact | undefined {
  switch (type) {
    case "date":
      return {
        text: (at) => `trim(to_char(${at}, '${ORACLE_DATE}'))`,
        more: (at) => `${at} <> trunc(${at}) or extract(year from ${at}) < 1`,
      };
    case "timestamp":
      return {
        text: (at) => `trim(to_char(${at}, '${ORACLE_TIMESTAMP}'))`,
        more: pastTheField,
      };
    case "timestamp with time zone":
      return {
        text: oracleZoned,
        more: (at) =>
          `${pastTheField(at)} or to_char(${at}, 'TZR') <> '+00:00'`,
      };
    case "timestamp with local time zone":
      return {
        text: (at) => oracleZoned(`(${at} at time zone '+00:00')`),
        more: pastTheField,
      };
    case "binary_double":
    case "binary_float":
      return { text: (at) => `to_char(${at})` };
    case "number":
    case "float":
      return { text: (at) => `to_char(${at}, 'TM9')` };
    default:
      return undefined;
  }
}

/** How a column says the whole of a value, or undefined where it has no way. */
function exactOf(
  dialect: DialectName,
  physical: Pick<PhysicalColumn, "type">,
  flag: boolean,
): Exact | undefined {
  const type = typeOf(physical.type);
  switch (dialect) {
    case "postgres":
      return { text: (at) => `(${at})::text` };
    case "mysql":
    case "mariadb":
      if (!MYSQL_NUMBER.test(type)) return undefined;
      return {
        // As a double: a FLOAT's own text keeps six digits.
        text: (at) =>
          type.startsWith("float") ? `concat(${at} + 0e0)` : `concat(${at})`,
        ...(flag ? { more: (at: string) => `${at} not in (0, 1)` } : {}),
      };
    case "sqlserver":
      if (type === "datetimeoffset") {
        return {
          text: (at) => `convert(varchar(40), ${at}, 121)`,
          more: (at) => `datepart(tzoffset, ${at}) <> 0`,
        };
      }
      return type === "float" || type === "real"
        ? { text: (at) => `convert(varchar(40), ${at}, 3)` }
        : undefined;
    case "oracle":
      return oracleExact(type);
  }
}

export type ExactValues = ParameterizedSql & {
  /** The field each column of the answer is of: `e0`, `e1`, … */
  names: string[];
};

/**
 * Of rows, the whole of each value their fields show a part of, and of each
 * one of `refused`, which their fields would not take back as they read it;
 * and of `hidden`, whether the row holds one at all. Null where there is
 * nothing to ask.
 */
export function buildExactValues(
  table: EngineTable,
  ids: readonly string[],
  asked: { refused: ReadonlySet<string>; hidden: ReadonlySet<string> },
): ExactValues | null {
  const { external } = table;
  if (!external) throw new AppError("internal_error", "native table");
  const names: string[] = [];
  const held: string[] = [];
  for (const { name, physical, fieldType } of table.columns) {
    if (!physical || physical.side || physical.controlPlane) continue;
    const at = `t.${quoteExternalIdent(physical.name)}`;
    if (asked.hidden.has(name)) {
      held.push(`case when ${at} is not null then '1' end`);
      names.push(name);
      continue;
    }
    const exact = exactOf(
      external.dialect,
      physical,
      holdsOf(fieldType) === "flag",
    );
    if (!exact) continue;
    const whole = asked.refused.has(name);
    if (!whole && !exact.more) continue;
    held.push(
      whole || !exact.more
        ? exact.text(at)
        : `case when ${exact.more(at)} then ${exact.text(at)} end`,
    );
    names.push(name);
  }
  if (names.length === 0) return null;
  const params = new SqlParams();
  const id = dialectOf(table).keyId(keyColumns(table, "t"));
  const columns = held.map((sql, index) => `${sql} as "e${String(index)}"`);
  return {
    names,
    text: `select ${id} as "id", ${columns.join(", ")} from ${tableSql(table)} t where ${rowsMatch(table, ids, params)}`,
    values: params.values,
  };
}
