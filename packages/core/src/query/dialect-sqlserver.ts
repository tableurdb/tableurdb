/**
 * SQL Server's dialect (ADR 0005). T-SQL differs most from PostgreSQL:
 * conditions are not values (a boolean is a BIT compared to 1), zones
 * have Windows names, pages use OFFSET … FETCH, lists are JSON built by
 * STRING_AGG and read by OPENJSON, and a result row comes back as one
 * FOR JSON object. Identifiers keep their double quotes: the driver runs
 * with QUOTED_IDENTIFIER on. Text compares by code point (BIN2), its
 * trailing spaces counted; decimals are typed to 38 digits, which the
 * compiler follows (`digits.ts`, ADR 0027).
 */
import { AppError } from "../errors";
import { cutAt } from "../plain-text";
import { isTimeZone } from "../field-config";
import { currentZone } from "../time-zones";
import type { FieldType } from "../field-types";
import {
  FURTHEST,
  LAST_DAY,
  stopArms,
  stopsAtTheEnds,
  staysInCalendar,
  weekFrom,
} from "./calendar";
import type { PhysicalColumn } from "./engine";
import type { ScalarKind } from "./expressions";
import type { Bind, JsonKind, SqlDialect } from "./dialect";
import { holdsOf } from "./field-sql";
import { groupedByKeys } from "./group-rows";
import { jsonPathText } from "./json-path";
import { likePattern } from "./like-pattern";
import { exactMedian } from "./median";
import { WINDOWS_ZONES } from "./windows-zones";
import { zoneReach } from "./zone-history";

/** Compares by code point, case and accents apart. */
const BIN = "Latin1_General_100_BIN2";

/** A text told apart to the character. Bytes take no collation: as they are. */
const exactTextKey = (sql: string, physical?: PhysicalColumn) =>
  physical && BYTES.has(typeName(physical.type))
    ? sql
    : `${sql} collate ${BIN}`;

/** Puts case and accents aside, whatever the collation of what is read. */
const searchFinds = (sql: string, pattern: string) =>
  `cast(${sql} as nvarchar(max)) collate Latin1_General_100_CI_AI like ${pattern} escape '\\'`;

/** Text as Unicode, compared by code point. */
function exact(sql: string): string {
  return `cast(${sql} as nvarchar(max)) collate ${BIN}`;
}

/**
 * The same text, whose collation yields to a column's beside it. A value
 * OPENJSON reads keeps its document's, which TEXT_SPLIT names (`exact`):
 * beside a column of another, the two have none, and the engine refuses
 * the statement. A text made from bytes holds none of its own. It is made
 * Unicode first: an instant is written in one byte a character, and its
 * bytes would be read two by two.
 */
function yielding(sql: string): string {
  return `cast(cast(cast(${sql} as nvarchar(max)) as varbinary(max)) as nvarchar(max))`;
}

/** Types a sum would keep, to overflow, or a mean round to a whole number. */
const WHOLE_OR_MONEY: ReadonlySet<string> = new Set([
  "tinyint",
  "smallint",
  "int",
  "bigint",
  "money",
  "smallmoney",
]);

const unavailable = (what: string): never => {
  throw new AppError("function_unavailable", what);
};

/** Zones IANA split from another since the CLDR list was made. */
const SINCE: Readonly<Record<string, string>> = {
  "America/Ciudad_Juarez": "America/Ojinaga",
};

/** The list by each zone's current name: it names some as they were. */
const BY_CURRENT_NAME: ReadonlyMap<string, string> = new Map(
  Object.entries(WINDOWS_ZONES).map(([iana, name]) => [
    currentZone(iana),
    name,
  ]),
);

/** The Windows name of an IANA zone, which AT TIME ZONE reads. */
export function windowsZone(iana: string): string {
  if (iana === "UTC" || iana === "Etc/UTC") return "UTC";
  const current = currentZone(iana);
  const name = BY_CURRENT_NAME.get(SINCE[current] ?? current);
  if (!name || !isTimeZone(iana)) return unavailable(`time zone ${iana}`);
  return name;
}

function zoneLiteral(iana: string): string {
  return `'${windowsZone(iana)}'`;
}

/** `decimal(14,2)` reads as `decimal`. */
function typeName(type: string): string {
  return cutAt(type.toLowerCase(), "(").trim();
}

/** The types read as the bytes they hold. */
const BYTES: ReadonlySet<string> = new Set(["binary", "varbinary", "image"]);

/**
 * The style that writes a value whole, for the types whose plain text
 * loses part of it: a datetime's seconds, money's third and fourth
 * decimals, a float's digits past the sixth.
 */
const WHOLE_STYLES = new Map([
  ["datetime", 126],
  ["money", 2],
  ["smallmoney", 2],
  ["float", 3],
  ["real", 3],
]);

/** Whether a column is declared to hold bytes. */
export const isSqlServerBytes = (type: string | undefined): boolean =>
  type !== undefined && /^(?:var)?binary$/.test(typeName(type));

/** A control character, or half of one written in two: no text of a key's. */
const KEY_NO_TEXT = `N'%[^ -' + nchar(55295) + nchar(57344) + N'-' + nchar(65533) + N']%'`;

/**
 * A key as text: the engine's own, as ids were always written, where it
 * gives the value back; the value whole where it does not, or two rows a
 * few seconds apart would share an id, and a write by it would reach the
 * one at the minute.
 */
function keyText(sql: string, type?: string): string {
  const plain = `cast(${sql} as nvarchar(1000))`;
  const name = type === undefined ? "" : typeName(type);
  if (isSqlServerBytes(type)) {
    return `(case when datalength(${plain}) = datalength(${sql}) and ${plain} collate Latin1_General_100_BIN2 not like ${KEY_NO_TEXT} and ${plain} not like N'0x%' then ${plain} else convert(nvarchar(max), ${sql}, 1) end)`;
  }
  const style = WHOLE_STYLES.get(name);
  return style === undefined
    ? plain
    : `(case when cast(${plain} as ${name}) = ${sql} then ${plain} else convert(nvarchar(1000), ${sql}, ${String(style)}) end)`;
}

/** A value as JSON text: a quoted, escaped string. */
function jsonString(sql: string): string {
  return `'"' + string_escape(${sql}, 'json') + '"'`;
}

/** Text without its trailing zeros: zeros become spaces, which rtrim drops. */
function trimZeros(sql: string): string {
  return `replace(rtrim(replace(${sql}, '0', ' ')), ' ', '0')`;
}

/** An instant (datetime2 in UTC) as PostgreSQL writes it: `…T09:30:00.25+00:00`. */
function instantText(sql: string): string {
  const fraction = `right('0000000' + cast(datepart(nanosecond, ${sql}) / 100 as varchar(7)), 7)`;
  return `(case when ${sql} is null then null else convert(char(19), ${sql}, 126) + case when datepart(nanosecond, ${sql}) = 0 then '' else '.' + ${trimZeros(fraction)} end + '+00:00' end)`;
}

/**
 * The instant `sql` (UTC) as the wall clock of the zone `tz`: AT TIME ZONE
 * stops it at the first and the last instant of the years 1 to 9999.
 */
function local(sql: string, tz: string): string {
  return `cast((${sql} at time zone 'UTC') at time zone ${tz} as datetime2(7))`;
}

/** Where a wall clock of `zone` stops on its way to UTC. */
function stopsOf(zone: string | undefined) {
  const { east, west } =
    zone !== undefined && isTimeZone(zone)
      ? zoneReach(currentZone(zone))
      : FURTHEST;
  return stopsAtTheEnds(-east, -west);
}

const datetime = (instant: string) => `cast('${instant}' as datetime2(7))`;

/** A wall clock of the zone `tz` as an instant, no end of the calendar near. */
function toUtc(clock: string, tz: string): string {
  return `cast((${clock} at time zone ${tz}) at time zone 'UTC' as datetime2(7))`;
}

/**
 * The wall clock `clock` of the zone `tz` as an instant (UTC). This way AT
 * TIME ZONE raises where the instant leaves the years 1 to 9999, for one row
 * and the whole page with it: it stops there first, as `local` does by
 * itself. Only the end a zone may pass is asked, for SQL Server counts each
 * reading of the clock against what it compiles.
 */
function zonedInstant(clock: string, tz: string, zone?: string): string {
  const arms = stopArms(stopsOf(zone), clock, datetime);
  return arms === ""
    ? toUtc(clock, tz)
    : `(case ${arms}else ${toUtc(clock, tz)} end)`;
}

/** A number as its shortest exact text: `12.50` reads `12.5`, `3.00` reads `3`. */
function numberText(sql: string): string {
  const text = `cast(${sql} as varchar(64))`;
  // Trailing zeros go, then a trailing point, the same way.
  return `(case when charindex('.', ${text}) = 0 then ${text} else replace(rtrim(replace(${trimZeros(text)}, '.', ' ')), ' ', '.') end)`;
}

/** A float under 1e20 as the exact number its fifteen digits write. */
function fromFloat(ref: string): string {
  return `(case when ${ref} = 0 then 0 else round(cast(${ref} as decimal(38,18)), 14 - floor(log10(abs(${ref})))) end)`;
}

function json(sql: string, kind: JsonKind): string {
  switch (kind) {
    case "json":
      return `json_query(${sql})`;
    case "boolean":
      return `(case when ${sql} = 1 then cast(1 as bit) when ${sql} = 0 then cast(0 as bit) end)`;
    case "datetime":
      return instantText(sql);
    case "date":
      return `convert(char(10), ${sql}, 23)`;
    case "number":
    case "text":
      return sql;
  }
}

/** The placeholders of a list, one by one. */
function items(list: string): string[] {
  return list === "null" ? [] : list.split(", ");
}

/**
 * A list's values as a FROM item `alias(i, v, t)`: place, value as text,
 * and OPENJSON's type (0 null, 1 text, 3 boolean).
 */
function openItems(list: string, alias: string): string {
  return `(select cast([key] as int) as i, [value] as v, [type] as t from openjson(${list})) ${alias}`;
}

/** A list's value (text) back as the kind it was. */
function listValue(sql: string, kind: ScalarKind): string {
  switch (kind) {
    case "number":
      return `try_convert(decimal(38,18), ${sql})`;
    case "date":
      return `try_convert(date, ${sql})`;
    case "datetime":
      return `cast(left(${sql}, len(${sql}) - 6) as datetime2(7))`;
    case "boolean":
      return `(case when ${sql} = 'true' then cast(1 as bit) when ${sql} = 'false' then cast(0 as bit) end)`;
    case "text":
      return sql;
  }
}

/** A list's value as the JSON it was: text quoted again, blanks null. */
function itemJson(alias: string): string {
  return `(case ${alias}.t when 0 then 'null' when 1 then ${jsonString(`${alias}.v`)} else ${alias}.v end)`;
}

/** The digits 0–9 as a table, for counting places by cross joins. */
const DIGITS = "(values (0),(1),(2),(3),(4),(5),(6),(7),(8),(9))";

/**
 * A text character by character, each written by `piece`, joined in
 * order: `u.c` is the character and `u.u` its UTF-16 code unit, `pair`
 * the code point of a surrogate pair, `w.x` the text and `p.n` the place.
 * Places run to 10^`depth`; a longer text is blank. No regular
 * expressions or UTF-8 collations: SQL Server 2017 has neither.
 */
function perCharacter(
  sql: string,
  depth: number,
  piece: (pair: string) => string,
): string {
  // T-SQL aggregates no expression that mixes an outer column with its
  // own: the text comes into the inner query through VALUES.
  const tables = Array.from(
    { length: depth },
    (_, index) => `${DIGITS} d${String(index)}(d)`,
  ).join(" cross join ");
  const places = `(select top (len(w.x + N'.') - 1) row_number() over (order by (select null)) as n from ${tables})`;
  const pair = `(65536 + (u.u - 55296) * 1024 + (unicode(substring(w.x, p.n + 1, 1)) - 56320))`;
  const limit = `1${"0".repeat(depth)}`;
  return `(select case when s.x is null or len(s.x + N'.') - 1 > ${limit} then null else coalesce((select string_agg(cast(${piece(pair)} as nvarchar(max)), '') within group (order by p.n) from (values (s.x)) w(x) cross apply ${places} p cross apply (values (substring(w.x, p.n, 1), unicode(substring(w.x, p.n, 1)))) u(c, u)), '') end from (values (cast(${sql} as nvarchar(max)))) s(x))`;
}

/** A character's UTF-8 bytes, each written by `byte` (a number 0–255). */
function utf8Bytes(pair: string, byte: (sql: string) => string): string {
  return `when u.u between 55296 and 56319 then ${byte(`240 + ${pair} / 262144`)} + ${byte(`128 + (${pair} / 4096) % 64`)} + ${byte(`128 + (${pair} / 64) % 64`)} + ${byte(`128 + ${pair} % 64`)} when u.u between 56320 and 57343 then '' when u.u < 128 then ${byte("u.u")} when u.u < 2048 then ${byte("192 + u.u / 64")} + ${byte("128 + u.u % 64")} else ${byte("224 + u.u / 4096")} + ${byte("128 + (u.u / 64) % 64")} + ${byte("128 + u.u % 64")}`;
}

/** One byte as two hex digits. */
function hexByte(byte: string): string {
  return `convert(char(2), cast(${byte} as binary(1)), 2)`;
}

/** ENCODE_URL_COMPONENT: unreserved characters kept, the rest %-encoded. */
function encodeUrl(sql: string): string {
  return perCharacter(
    sql,
    4,
    (pair) =>
      `(case when u.c collate ${BIN} like '[A-Za-z0-9]' or u.c in (N'_', N'.', N'~', N'-') then u.c ${utf8Bytes(pair, (byte) => `'%' + ${hexByte(byte)}`)} end)`,
  );
}

const HASHES = {
  md5: { name: "MD5", length: 32 },
  sha256: { name: "SHA2_256", length: 64 },
  sha512: { name: "SHA2_512", length: 128 },
} as const;

/** A text's UTF-8 bytes hashed, as lower-case hex: up to 100,000 characters. */
function hashHex(sql: string, algorithm: keyof typeof HASHES): string {
  const { name, length } = HASHES[algorithm];
  const hex = perCharacter(
    sql,
    5,
    (pair) => `(case ${utf8Bytes(pair, hexByte)} end)`,
  );
  return `(select lower(convert(varchar(${String(length)}), hashbytes('${name}', convert(varbinary(max), cast(h.x as varchar(max)), 2)), 2)) from (values (${hex})) h(x))`;
}

/** One value of a list as JSON text: numbers canonical, as PostgreSQL's. */
function listElement(sql: string, kind: ScalarKind): string {
  switch (kind) {
    case "boolean":
      return `(case when ${sql} = 1 then 'true' when ${sql} = 0 then 'false' end)`;
    case "number":
      return jsonString(numberText(sql));
    case "date":
      return jsonString(`convert(char(10), ${sql}, 23)`);
    case "datetime":
      return jsonString(instantText(sql));
    case "text":
      return jsonString(sql);
  }
}

const D = "[0-9]";
const DATE = `${D}${D}${D}${D}-${D}${D}-${D}${D}`;
const CLOCK = `${DATE}[T ]${D}${D}:${D}${D}`;

/**
 * Text read as an instant by TableurDB's ISO 8601 grammar (ADR 0005),
 * without regular expressions: LIKE finds how long the date and time are
 * (h.n), the rest must be a zone, and TRY_CONVERT checks the day exists.
 */
function isoInstant(text: string, tz: string, zone?: string): string {
  const v = "p.v";
  const fraction = `patindex('%[^0-9]%', substring(${v}, 21, 7) + 'x') - 1`;
  const head = `(case when ${v} like '${CLOCK}:${D}${D}.${D}%' then (case when ${fraction} <= 6 then 20 + ${fraction} else -1 end) when ${v} like '${CLOCK}:${D}${D}%' then 19 when ${v} like '${CLOCK}%' then 16 when ${v} like '${DATE}%' then 10 else -1 end)`;
  const clock = `(case when h.n >= 16 then substring(${v}, 12, 5) + (case when h.n >= 19 then substring(${v}, 17, 3) else ':00' end) + (case when h.n > 20 then substring(${v}, 20, h.n - 19) else '' end) else '00:00:00' end)`;
  const local = `try_convert(datetime2(7), left(${v}, 10) + ' ' + ${clock}, 121)`;
  const minutes = `(case when len(z.z) = 5 then try_convert(int, substring(z.z, 4, 2)) when len(z.z) = 6 then try_convert(int, substring(z.z, 5, 2)) else 0 end)`;
  const hours = `try_convert(int, substring(z.z, 2, 2))`;
  const offset = `((case when left(z.z, 1) = '-' then -1 else 1 end) * (${hours} * 60 + ${minutes}))`;
  // On the calendar's first and last day the offset would pass its end.
  const within = `(case when left(${v}, 10) in ('0001-01-01', '${LAST_DAY}') then 0 else 1 end)`;
  const zoned = `(z.z like '[+-]${D}${D}' or z.z like '[+-]${D}${D}${D}${D}' or z.z like '[+-]${D}${D}:${D}${D}')`;
  // Asked of the text, to the minute: `c.t` is copied into every use.
  const { early, late } = stopsOf(zone);
  const minute = `replace(left(${v}, 16), 'T', ' ')`;
  const arms = [
    early
      ? `when ${minute} < '${early.before.slice(0, 16)}' then ${datetime(early.at)} `
      : "",
    late
      ? `when ${minute} > '${late.after.slice(0, 16)}' then ${datetime(late.at)} `
      : "",
  ].join("");
  const unzoned =
    arms === ""
      ? toUtc("c.t", tz)
      : `(case ${arms}else ${toUtc("c.t", tz)} end)`;
  return `(select case when h.n < 0 or c.t is null then null when datalength(z.z) = 0 then ${unzoned} when z.z = 'Z' then c.t when ${zoned} and ${hours} <= 23 and ${minutes} <= 59 then dateadd(minute, -${offset} * ${within}, c.t) end from (values (trim(${text}) collate ${BIN})) p(v) cross apply (values (${head})) h(n) cross apply (values (ltrim(substring(${v}, h.n + 1, 4000)))) z(z) cross apply (values (${local})) c(t))`;
}

/** .NET format strings of TableurDB's date tokens, in English. */
const FORMAT_TOKENS: Array<[string, string]> = [
  ["YYYY", "yyyy"],
  ["YY", "yy"],
  ["MMMM", "MMMM"],
  ["MMM", "MMM"],
  ["MM", "MM"],
  ["M", "%M"],
  ["DD", "dd"],
  ["D", "%d"],
  ["dddd", "dddd"],
  ["ddd", "ddd"],
  ["HH", "HH"],
  ["H", "%H"],
  ["hh", "hh"],
  ["h", "%h"],
  ["mm", "mm"],
  ["ss", "ss"],
  ["A", "tt"],
  ["a", "tt"],
];

/** A wall-clock timestamp formatted by a `YYYY-MM-DD`-style pattern. */
function formatTimestamp(sql: string, pattern: string, bind: Bind): string {
  if (pattern.length === 0 || pattern.length > 64) {
    throw new AppError("invalid_formula");
  }
  const parts: string[] = [];
  let literal = "";
  for (let index = 0; index < pattern.length;) {
    const match = FORMAT_TOKENS.find(([token]) =>
      pattern.startsWith(token, index),
    );
    if (!match) {
      literal += pattern[index] ?? "";
      index += 1;
      continue;
    }
    if (literal) parts.push(bind(literal));
    literal = "";
    const [token, format] = match;
    const formatted = `format(${sql}, '${format}', 'en-US')`;
    parts.push(token === "a" ? `lower(${formatted})` : formatted);
    index += token.length;
  }
  if (literal) parts.push(bind(literal));
  return `(case when ${sql} is null then null else concat(${parts.join(", ")}, '') end)`;
}

/** Whole months from `start` to `end`, the day and time of each counted. */
function monthsBetween(end: string, start: string): string {
  const offset = (sql: string) =>
    `datediff_big(microsecond, datefromparts(year(${sql}), month(${sql}), 1), ${sql})`;
  return `(select case when m.e >= m.s then n.d - (case when ${offset("m.e")} < ${offset("m.s")} then 1 else 0 end) else n.d + (case when ${offset("m.e")} > ${offset("m.s")} then 1 else 0 end) end from (values (${end}, ${start})) m(e, s) cross apply (values (datediff(month, m.s, m.e))) n(d))`;
}

/** Whether a float is one a decimal text of a cell can write out whole. */
function floatFits(ref: string): string {
  return `abs(${ref}) < 1e28 and (${ref} = 0 or abs(${ref}) >= 1e-30)`;
}

/** A client column as the first seal format read it (ADR 0118). */
function firstRead(
  ref: string,
  fieldType: FieldType,
  physical: PhysicalColumn,
): string {
  const type = typeName(physical.type);
  // A float past what decimal(38,10) holds reads empty, and is said
  // beside it (`storedError`): cast, it would stop the whole page.
  if (type === "float" || type === "real") {
    return `(case when abs(${ref}) < 1e28 then cast(${ref} as decimal(38,10)) end)`;
  }
  // Read-only types shown as text (`mapSqlServerType`), read as text:
  // FOR JSON writes no CLR type, and none of these compares with one.
  switch (type) {
    case "geography":
    case "geometry":
      return `${ref}.STAsText()`;
    case "hierarchyid":
      return `${ref}.ToString()`;
    case "xml":
      return `cast(${ref} as nvarchar(max))`;
    case "sql_variant":
      return `cast(${ref} as nvarchar(4000))`;
    case "uniqueidentifier":
      return `cast(${ref} as char(36))`;
    case "time":
      return `cast(${ref} as varchar(16))`;
    case "timestamp":
    case "rowversion":
      return `convert(varchar(18), ${ref}, 1)`;
    default:
      break;
  }
  // The old large types can be neither compared, sorted, nor grouped.
  if (type === "text" || type === "ntext") {
    return `cast(${ref} as nvarchar(max))`;
  }
  if (type === "image") return `cast(${ref} as varbinary(max))`;
  if (holdsOf(fieldType) !== "instant") return ref;
  if (type === "datetimeoffset") {
    return `cast(switchoffset(${ref}, '+00:00') as datetime2(7))`;
  }
  // A datetime without a zone is in the source's.
  if (physical.zone === "UTC") return `cast(${ref} as datetime2(7))`;
  return zonedInstant(
    `cast(${ref} as datetime2(7))`,
    zoneLiteral(physical.zone),
    physical.zone,
  );
}

export const SQLSERVER: SqlDialect = {
  name: "sqlserver",
  boolLiteral: (value) => `cast(${value ? 1 : 0} as bit)`,
  cond: (sql) => `(${sql} = 1)`,
  boolValue: (condition) =>
    `(case when ${condition} then cast(1 as bit) when not (${condition}) then cast(0 as bit) end)`,
  truth: (condition) => `((case when ${condition} then 1 else 0 end) = 1)`,
  bitOf: (sql) => `cast(${sql} as bit)`,
  zone: windowsZone,
  nullOf: (kind) =>
    kind === "boolean"
      ? "cast(null as bit)"
      : kind === "number"
        ? "cast(null as decimal(1,0))"
        : kind === "date"
          ? "cast(null as date)"
          : kind === "datetime"
            ? "cast(null as datetime2(7))"
            : "cast(null as nvarchar(max))",
  numberParam: (placeholder) => `cast(${placeholder} as decimal(38,18))`,
  textParam: (placeholder) => placeholder,
  intParam: (placeholder) => `cast(${placeholder} as int)`,
  count: (sql) => sql,
  numberText,
  dateText: (sql) => `convert(char(10), ${sql}, 23)`,
  localDatetimeText: (sql, tz) => `convert(char(16), ${local(sql, tz)}, 120)`,
  localDate: (sql, tz) => `cast(${local(sql, tz)} as date)`,
  today: (tz) => `cast(${local("sysutcdatetime()", tz)} as date)`,
  addDays: (date, days) => `dateadd(day, ${days}, ${date})`,
  addPeriod: (date, amount, unit) =>
    `dateadd(${unit}, ${String(amount)}, ${date})`,
  // From Monday, whatever DATEFIRST the session has.
  startOf: (date, unit, shift = 0) =>
    unit === "week"
      ? weekFrom(
          date,
          `dateadd(day, -((datepart(weekday, ${date}) + @@datefirst + ${String(5 + shift)}) % 7), ${date})`,
          shift,
          (day) => `cast('${day}' as date)`,
        )
      : unit === "month"
        ? `datefromparts(year(${date}), month(${date}), 1)`
        : unit === "quarter"
          ? `datefromparts(year(${date}), (datepart(quarter, ${date}) - 1) * 3 + 1, 1)`
          : `datefromparts(year(${date}), 1, 1)`,
  daysBetween: (end, start) => `datediff(day, ${start}, ${end})`,
  secondsBetween: (end, start) =>
    `(datediff_big(microsecond, ${start}, ${end}) / 1000000.0)`,
  // Filters follow the source's collation (ADR 0005).
  like: (sql, pattern) => `${sql} like ${pattern} escape '\\'`,
  search: {
    pattern: (word, bind) => bind(likePattern(word, "contains", "sqlserver")),
    finds: searchFinds,
    list: (sql, pattern) =>
      `exists (select 1 from openjson(${sql}) e where ${searchFinds("e.[value]", pattern)})`,
    links: (sql, pattern) =>
      `exists (select 1 from openjson(${sql}) with (label nvarchar(max) '$.label') e where ${searchFinds("e.label", pattern)})`,
  },
  textList: (list, bind) =>
    list.length === 0 ? "null" : list.map((item) => bind(item)).join(", "),
  inTexts: (sql, list) => `${sql} in (${list})`,
  orderTerm: (sql, direction, emptyFirst) =>
    `(case when ${sql} is null then ${emptyFirst ? "0 else 1" : "1 else 0"} end), ${sql} ${direction}`,
  optionPosition: (sql, list) =>
    `(case ${sql} ${items(list)
      .map((item, index) => `when ${item} then ${String(index + 1)}`)
      .join(" ")} end)`,
  sortText: (sql) => sql,
  countWhere: (condition) => `sum(case when ${condition} then 1 else 0 end)`,
  json,
  row: (entries) =>
    `(select ${entries.map(([name, sql]) => `${sql} as "${name}"`).join(", ")} for json path, without_array_wrapper, include_null_values) as "tableurdb_row"`,
  // Two texts that differ by their case or an accent are two groups, whatever
  // the collation of what is read: Unique counts two.
  groupKey: (sql, kind, physical) =>
    kind === "text" ? exactTextKey(sql, physical) : json(sql, kind),
  groupKeyOrder: (sql) => sql,
  emptyLinks: () => "'[]'",
  // T-SQL aggregates no expression holding a subquery (error 130), and a
  // composite key's id or a computed label is one: they are computed in a
  // derived table first, and only its columns are aggregated.
  linksAgg: ({ id, label, from, where, order }) =>
    `coalesce((select '[' + string_agg(cast('{"id":' + ${jsonString('l."i"')} + ',"label":' + ${jsonString('l."l"')} + '}' as nvarchar(max)), ',') within group (order by ${order.map((_, index) => `l."o${String(index)}"`).join(", ")}) + ']' from (select ${id} as "i", ${label} as "l"${order.map((sql, index) => `, ${sql} as "o${String(index)}"`).join("")} from ${from} where ${where}) l), '[]')`,
  linksLength: (sql) => `(select count(*) from openjson(${sql}))`,
  firstLinkLabel: (sql) => `lower(json_value(${sql}, '$[0].label'))`,
  linksLabelLike: (sql, pattern) =>
    `exists (select 1 from openjson(${sql}) with (label nvarchar(max) '$.label') e where e.label like ${pattern} escape '\\')`,
  linksIdIn: (sql, list) =>
    `exists (select 1 from openjson(${sql}) with (id nvarchar(1000) '$.id') e where e.id in (${list}))`,
  readColumn: (ref, fieldType, physical) => {
    const type = typeName(physical.type);
    // Past what decimal(38,10) holds, or too small to write out, a float
    // reads empty and is said beside it (`storedError`).
    if (type === "float" || type === "real") {
      return `(case when ${floatFits(ref)} then cast(${ref} as decimal(38,10)) end)`;
    }
    // Their own four decimals: a cast to text would keep two.
    if (type === "money") return `cast(${ref} as decimal(19,4))`;
    if (type === "smallmoney") return `cast(${ref} as decimal(10,4))`;
    // Through binary(8): as it is stored, FOR JSON writes its raw bytes.
    if (type === "timestamp" || type === "rowversion") {
      return `convert(varchar(18), cast(${ref} as binary(8)), 1)`;
    }
    return firstRead(ref, fieldType, physical);
  },
  ordersAsStored: (fieldType, physical) => {
    const type = typeName(physical.type);
    return holdsOf(fieldType) === "instant"
      ? /^(small)?datetime(2|offset)?$/.test(type)
      : ["money", "smallmoney"].includes(type);
  },
  floatOutput: (stored, physical) => {
    const type = typeName(physical.type);
    if (type !== "float" && type !== "real") return undefined;
    const kind = type === "real" ? "f" : "d";
    return `(case when ${floatFits(stored)} then '${kind}' + convert(varchar(32), ${stored}, 3) end)`;
  },
  readsCanonical: (physical) =>
    ["money", "smallmoney"].includes(typeName(physical.type)),
  firstSeal: {
    readColumn: firstRead,
    storedError: (ref, physical) => {
      const type = typeName(physical.type);
      return type === "float" || type === "real"
        ? `(case when abs(${ref}) >= 1e28 then convert(varchar(32), ${ref}, 2) end)`
        : undefined;
    },
    storedNumber: (ref, physical) => {
      const type = typeName(physical.type);
      return type === "float" || type === "real" ? ref : undefined;
    },
  },
  // SUM(int) stays an int and overflows; AVG(int) drops the fraction.
  summed: (sql, physical) =>
    WHOLE_OR_MONEY.has(typeName(physical.type))
      ? `cast(${sql} as decimal(38,10))`
      : sql,
  storedNumber: (ref, physical) => {
    const type = typeName(physical.type);
    return type === "float" || type === "real" ? ref : undefined;
  },
  storedError: (ref, physical) => {
    const type = typeName(physical.type);
    return type === "float" || type === "real"
      ? `(case when not (${floatFits(ref)}) then convert(varchar(32), ${ref}, 2) end)`
      : undefined;
  },
  keyId: (columns) =>
    columns.length === 1
      ? keyText(columns[0]?.sql ?? "", columns[0]?.type)
      : `(select ${columns.map((column, index) => `${isSqlServerBytes(column.type) ? keyText(column.sql, column.type) : column.sql} as "k${String(index)}"`).join(", ")} for json path, without_array_wrapper, include_null_values)`,
  contentId: (_alias, columns, bound) =>
    // A SELECT names one column at least.
    `lower(convert(char(32), hashbytes('MD5', convert(varchar(32), ${bound}) + lower(convert(char(32), hashbytes('MD5', (select ${columns.join(", ") || "1 as [none]"} for json path, without_array_wrapper)), 2))), 2))`,
  keyText,
  // Whole numbers the engine checked, written out.
  limitOffset: (limit, offset) => {
    if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset)) {
      throw new AppError("invalid_limit");
    }
    return ` offset ${String(offset)} rows fetch next ${String(limit)} rows only`;
  },
  groupCounts: ({ keys, source, limit, starts }) => {
    const names = Array.from(
      { length: keys },
      (_, index) => `"k${String(index)}"`,
    );
    const sets = names.map(
      (_, index) => `(${names.slice(0, index + 1).join(", ")})`,
    );
    const depth = names
      .map((name) => `(case when grouping(${name}) = 0 then 1 else 0 end)`)
      .join(" + ");
    const row = [
      ...names,
      `"depth"`,
      `"count"`,
      ...(starts ? [`"start"`, `"span"`] : []),
    ]
      .map((name) => `g2.${name} as ${name}`)
      .join(", ");
    const placed = starts
      ? `, min("rn") - 1 as "start", max("rn") - min("rn") + 1 as "span"`
      : "";
    const order = starts ? ` order by g2."start", g2."depth"` : "";
    return `select top (${String(Math.trunc(limit))}) (select ${row} for json path, without_array_wrapper, include_null_values) as "tableurdb_row" from (select ${names.join(", ")}, ${depth} as "depth", count(*) as "count"${placed} from (${source}) g group by grouping sets (${sets.join(", ")})) g2${order}`;
  },
  // The aggregate is computed in a derived table and made JSON outside:
  // FOR JSON's subquery would count its own single row.
  groupedRows: groupedByKeys,
  groupKeyValue: (sql) => sql,
  // LEAST and GREATEST came with SQL Server 2022: the bounds are a CASE.
  histogramBucket: (value, lo, width, bins) => {
    // A width too small for a DECIMAL's eighteen decimals reads as zero:
    // no bin then, rather than a division the engine refuses.
    const place = `floor(((${value}) - ${lo}) / nullif(${width}, 0))`;
    return `(case when ${place} < 0 then 0 when ${place} > ${String(bins - 1)} then ${String(bins - 1)} else cast(${place} as int) end)`;
  },
  median: exactMedian,
  stddev: (sql) => `stdev(${sql})`,
  variance: (sql) => `var(${sql})`,
  stddevPop: (sql) => `stdevp(${sql})`,
  variancePop: (sql) => `varp(${sql})`,
  exactText: (sql) => `cast(${sql} as varchar(64))`,
  // A literal the compiler wrote from a number: digits, a point, a sign.
  numberLiteral: (_placeholder, value) => {
    if (!/^-?\d+(\.\d+)?$/.test(value)) throw new AppError("invalid_formula");
    const [whole = "", fraction = ""] = value.replace(/^-/, "").split(".");
    const scale = Math.min(fraction.length, 38);
    const precision = Math.min(
      Math.max(whole.replace(/^0+/, "").length + scale, 1, scale),
      38,
    );
    return `cast(${value} as decimal(${String(precision)},${String(scale)}))`;
  },
  computedText: numberText,
  // The compiler divides SQL Server's decimals itself, by their types.
  divide: (a, b) => `(${a} / nullif(${b}, 0))`,
  textToNumber: (sql) =>
    `(select case when try_convert(float, p.v) is null then null when p.v like '%[eE]%' then try_convert(decimal(38,18), try_convert(float, p.v)) else try_convert(decimal(38,18), p.v) end from (values (trim(${sql}))) p(v))`,
  textToInstant: isoInstant,
  // Digits where the shape has them, then TRY_CONVERT, which refuses a day
  // that does not exist. Cheaper than isoInstant, whose named values SQL
  // Server copies into every use.
  wallClockInstant: (sql, tz, shape, zone) => {
    const pattern =
      shape === "date"
        ? DATE
        : shape === "minute"
          ? `${DATE} ${D}${D}:${D}${D}`
          : `${DATE} ${D}${D}:${D}${D}:${D}${D}`;
    const local = `try_convert(datetime2(7), ${sql}, 120)`;
    return `(case when ${sql} collate ${BIN} like '${pattern}' then ${zonedInstant(local, tz, zone)} end)`;
  },
  dateToInstant: (sql, tz, zone, away) =>
    (away ? toUtc : zonedInstant)(`cast(${sql} as datetime2(7))`, tz, zone),
  localTimestamp: local,
  dateTimestamp: (sql) => `cast(${sql} as datetime2(7))`,
  now: () => "sysutcdatetime()",
  datePart: (part, sql) => {
    switch (part) {
      // Sunday is 0, whatever DATEFIRST the session has.
      case "dow":
        return `((datepart(weekday, ${sql}) + @@datefirst - 1) % 7)`;
      case "week":
        return `datepart(iso_week, ${sql})`;
      case "second":
        return `cast(datepart(second, ${sql}) + datepart(nanosecond, ${sql}) / 1000000000.0 as decimal(9,7))`;
      default:
        return `datepart(${part}, ${sql})`;
    }
  },
  monthsBetween,
  addUnit: (sql, amount, unit) => {
    const stays = staysInCalendar(
      {
        year: `year(${sql})`,
        month: `month(${sql})`,
        seconds: `datediff_big(second, cast('00010101' as date), ${sql})`,
      },
      `cast(${amount} as bigint)`,
      unit,
    );
    return `(case when ${stays} then dateadd(${unit}, ${amount}, ${sql}) end)`;
  },
  sameUnit: (a, b, unit) => `(datediff_big(${unit}, ${a}, ${b}) = 0)`,
  formatTimestamp,
  concatAll: (parts) => `concat(${parts.join(", ")}, '')`,
  trim: (sql) => `trim(${sql})`,
  locate: (needle, haystack, start, foldCase) => {
    const fold = (sql: string) => exact(foldCase ? `lower(${sql})` : sql);
    return `(case when ${needle} is null or ${haystack} is null then null when datalength(${needle}) = 0 then ${start} else charindex(${fold(needle)}, ${fold(haystack)}, ${start}) end)`;
  },
  // PostgreSQL's OVERLAY: past the end, the text is appended (STUFF would
  // return null).
  overlay: (text, insert, start, length) =>
    `(case when ${text} is null then null else concat(left(${text}, ${start} - 1), ${insert}, substring(${text}, ${start} + ${length}, 2147483647)) end)`,
  // By code point, trailing spaces counted: T-SQL pads the shorter text
  // with spaces before it compares.
  compareText: (a, symbol, b) => {
    const [x, y] = [exact(a), exact(b)];
    const length = (sql: string) => `datalength(cast(${sql} as nvarchar(max)))`;
    const same = `(${x} = ${y} and ${length(a)} = ${length(b)})`;
    switch (symbol) {
      case "=":
        return same;
      case "<>":
        return `(not ${same})`;
      case "<":
      case "<=":
      case ">":
      case ">=": {
        const strict = symbol[0] ?? "<";
        const shorter = `${length(a)} ${strict} ${length(b)}`;
        const ordered = `(${x} ${strict} ${y} or (${x} = ${y} and ${shorter}))`;
        return symbol.length === 2 ? `(${ordered} or ${same})` : ordered;
      }
      default:
        throw new AppError("invalid_formula");
    }
  },
  // Within int's range already (`clamp`): no rounding overflows there.
  toInt: (sql) => `cast(round(cast(${sql} as decimal(38,20)), 0) as int)`,
  clamp: (sql, low, high) => {
    const value = `coalesce(${sql}, 0)`;
    return `(case when ${value} < ${String(low)} then ${String(low)} when ${value} > ${String(high)} then ${String(high)} else ${value} end)`;
  },
  mod: (a, b) => `(${a} % nullif(${b}, 0))`,
  ceil: (sql) => `ceiling(${sql})`,
  ln: (sql) => `log(${sql})`,
  // Read back into decimal(38,18), which holds 20 digits before the point.
  expCeiling: 46,
  floatFigure: (sql) =>
    `(select case when abs(f.v) < 9.9e19 then ${numberText(fromFloat("f.v"))} when abs(f.v) < 1e28 then ${numberText("cast(f.v as decimal(38,10))")} end from (values (${sql})) f(v))`,
  textLength: (sql) => `(len(${sql} + N'.') - 1)`,
  textFilled: (sql) => `(datalength(${sql}) > 0)`,
  repeat: (sql, count) => `replicate(cast(${sql} as nvarchar(max)), ${count})`,
  replaceText: (text, search, replacement) =>
    `replace(${exact(text)}, ${exact(search)}, ${replacement})`,
  truncate: (sql, digits) => `round(${sql}, ${digits}, 1)`,
  log: (base, sql) => `log(${sql}, ${base})`,
  // POWER keeps a decimal base's type, and its rounding: in floating point.
  power: (base, exponent) => `power(cast(${base} as float), ${exponent})`,
  // Past what decimal(38,18) holds, blank: a variance of large amounts
  // would fail the read of every row beside it.
  fromFloat: (sql) =>
    `(select case when abs(f.v) < 9.9e19 then ${fromFloat("f.v")} end from (values (cast(${sql} as float))) f(v))`,
  // The compiler rounds up SQL Server's decimals itself, by their types.
  roundUp: () => unavailable("ROUNDUP"),
  listAgg: ({ element, kind, from, where, order }) =>
    `coalesce((select '[' + string_agg(cast(coalesce(${listElement(element, kind)}, 'null') as nvarchar(max)), ',') within group (order by ${order.join(", ")}) + ']' from ${from} where ${where}), '[]')`,
  joinAgg: ({ element, separator, from, where, order }) =>
    `(select string_agg(cast(${element} as nvarchar(max)), ${separator}) within group (order by ${order.join(", ")}) from ${from} where ${where})`,
  emptyList: () => "'[]'",
  listLength: (sql) => `(select count(*) from openjson(${sql}))`,
  listTextLike: (sql, pattern) =>
    `exists (select 1 from openjson(${sql}) e where e.[value] like ${pattern} escape '\\')`,
  listHas: (sql, test, wanted, bind) => {
    if (wanted.length === 0) {
      return test === "any"
        ? "(1 = 0)"
        : test === "exactly"
          ? `((select count(*) from openjson(${sql})) = 0)`
          : "(1 = 1)";
    }
    const values = wanted.map((item) => `(${bind(item)})`).join(", ");
    const listed = `select w.v from (values ${values}) w(v)`;
    const any = `exists (select 1 from openjson(${sql}) e where e.[value] collate ${BIN} in (${listed}))`;
    const all = `not exists (select 1 from (values ${values}) w(v) where not exists (select 1 from openjson(${sql}) e where e.[value] collate ${BIN} = w.v))`;
    switch (test) {
      case "any":
        return any;
      case "all":
        return all;
      case "none":
        return `(not ${any})`;
      case "exactly":
        return `(${all} and not exists (select 1 from openjson(${sql}) e where e.[value] is null or e.[value] collate ${BIN} not in (${listed})))`;
    }
  },
  listSortText: (sql) => `lower(${sql})`,
  // STRING_AGG's separator must be written out: each value carries it in
  // front, and STUFF cuts the first one. It comes through VALUES, as it may
  // be read from a column: T-SQL aggregates no expression that mixes an
  // outer column with its own.
  listJoin: (list, alias, text, separator) =>
    `(select stuff(string_agg(cast(case when ${text} is null then null else concat(${alias}s.x, ${yielding(text)}) end as nvarchar(max)), '') within group (order by ${alias}.i), 1, max(len(${alias}s.x + N'.')) - 1, '') from ${openItems(list, alias)} cross join (values (${separator})) ${alias}s(x))`,
  listInstant: (sql) => `cast(left(${sql}, len(${sql}) - 6) as datetime2(7))`,
  listUnique: (list) =>
    `coalesce((select '[' + string_agg(cast(u.j as nvarchar(max)), ',') within group (order by u.i) + ']' from (select min(t.i) as i, min(${itemJson("t")}) as j from ${openItems(list, "t")} group by t.t, t.v collate ${BIN}) u), '[]')`,
  listCompact: (list) =>
    `coalesce((select '[' + string_agg(cast(${itemJson("u")} as nvarchar(max)), ',') within group (order by u.i) + ']' from ${openItems(list, "u")} where u.t <> 0 and datalength(u.v) > 0), '[]')`,
  listSum: (list) =>
    `(select sum(try_convert(decimal(38,18), u.v)) from ${openItems(list, "u")})`,
  listItemsJoin: (list, alias) => `cross apply ${openItems(list, alias)}`,
  listValue,
  listFrom: openItems,
  listOne: (sql, kind) =>
    `'[' + coalesce(${listElement(sql, kind)}, 'null') + ']'`,
  // The delimiter becomes U+FFFF, a noncharacter no text carries and
  // STRING_ESCAPE leaves as it is; then each one closes a value and opens
  // the next.
  textSplit: (text, delimiter) =>
    `(case when ${text} is null then null when datalength(${text}) = 0 then '[]' when datalength(coalesce(${delimiter}, '')) = 0 then '[' + ${jsonString(text)} + ']' else '["' + replace(string_escape(replace(${exact(text)}, ${exact(delimiter)}, nchar(65535)), 'json') collate ${BIN}, nchar(65535), '","') + '"]' end)`,
  listSort: (list, kind, descending) => {
    const key = kind === "text" ? `u.v collate ${BIN}` : listValue("u.v", kind);
    // An empty text is a blank, last as a null is.
    const blank = kind === "text" ? " or datalength(u.v) = 0" : "";
    return `coalesce((select '[' + string_agg(cast(${itemJson("u")} as nvarchar(max)), ',') within group (order by (case when u.t = 0${blank} then 1 else 0 end), ${key} ${descending ? "desc" : "asc"}, u.i) + ']' from ${openItems(list, "u")}), '[]')`;
  },
  // OPENJSON counts places from 0.
  listSlice: (list, _kind, from, to) =>
    `coalesce((select '[' + string_agg(cast(${itemJson("u")} as nvarchar(max)), ',') within group (order by u.i) + ']' from ${openItems(list, "u")} where u.i + 1 >= ${from} and u.i + 1 <= ${to}), '[]')`,
  listConcat: (lists) =>
    `coalesce((select '[' + string_agg(cast(${itemJson("u")} as nvarchar(max)), ',') within group (order by u.g, u.i) + ']' from (${lists.map((list, index) => `select ${String(index)} as g, cast([key] as int) as i, [value] as v, [type] as t from openjson(${list})`).join(" union all ")}) u), '[]')`,
  // FOR JSON leaves out a null value.
  jsonObject: (entries) =>
    `(select ${entries.map(([key, sql]) => `${sql} as "${key}"`).join(", ")} for json path, without_array_wrapper)`,
  boundRow: (values, alias) =>
    `(select ${values.map((value) => `${value.sql} as ${value.name}`).join(", ")}) ${alias}`,
  listAggregate: (list, fn, kind) =>
    fn === "counta"
      ? `(select count(*) from ${openItems(list, "u")} where u.t <> 0 and datalength(u.v) > 0)`
      : `(select ${fn}(${listValue("u.v", fn === "min" || fn === "max" ? kind : "number")}) from ${openItems(list, "u")})`,
  encodeUrl,
  hashHex,
  textFrom: (sql, start) => `substring(${sql}, ${start}, 2147483647)`,
  errorMessage: (sql) => (sql === undefined ? "''" : `coalesce(${sql}, '')`),
  errorJson: (sql) => sql,
  textLeft: (sql, count) => `left(${sql}, ${count})`,
  textRight: (sql, count) => `right(${sql}, ${count})`,
  textSlice: (sql, start, length) => `substring(${sql}, ${start}, ${length})`,
  // JSON_VALUE reads scalars, JSON_QUERY objects and lists. A scalar past
  // 4,000 characters is null to both, as a key that is not there would be:
  // OPENJSON reads it whole. Its path is written in the statement, which
  // takes no parameter there: `jsonPathText` has checked it.
  // SQL Server reads no regular expression before 2025.
  regexMatch: () => unavailable("REGEX_MATCH"),
  regexExtract: () => unavailable("REGEX_EXTRACT"),
  regexReplace: () => unavailable("REGEX_REPLACE"),
  jsonExtract: (sql, path, bind) => {
    const at = bind(jsonPathText(path));
    const json = `(case when isjson(${sql}) = 1 then ${sql} end)`;
    const written = `'${jsonPathText(path).replace(/'/g, "''")}'`;
    return `coalesce(json_value(${json}, ${at}), json_query(${json}, ${at}), (select j.v from openjson(${json}) with (v nvarchar(max) ${written}) j))`;
  },
  exactTextKey,
  unavailable,
};
