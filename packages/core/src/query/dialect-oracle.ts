/**
 * Oracle's dialect (ADRs 0005, 0047), for 19c and later. Empty text is
 * NULL: a blank text is unknown, never an empty string. Conditions are not
 * values (a flag is NUMBER(1) compared to 1). Pages use OFFSET … FETCH;
 * rows and lists are JSON built by JSON_OBJECT and JSON_ARRAYAGG, read back
 * by JSON_VALUE and JSON_TABLE. Identifiers stay double-quoted. Each
 * session reads in UTC and compares text by code point (sources/oracle.ts).
 * Regular expressions are refused: Oracle's lack what the portable subset
 * needs (`regex.ts`).
 */
import { AppError } from "../errors";
import { isTimeZone } from "../field-config";
import { currentZone } from "../time-zones";
import type { FieldType } from "../field-types";
import {
  FURTHEST,
  LAST_DAY,
  stopArms,
  stopsAtTheEnds,
  staysInCalendar,
} from "./calendar";
import { zoneEnds } from "./zone-history";
import type { PhysicalColumn } from "./engine";
import type { ScalarKind } from "./expressions";
import type {
  Bind,
  JsonKind,
  SortDirection,
  SqlDialect,
  WallClockShape,
  HashAlgorithm,
} from "./dialect";
import { holdsOf } from "./field-sql";
import { groupedByKeys } from "./group-rows";
import { jsonPathText } from "./json-path";
import { likePattern } from "./like-pattern";
import { withoutGroups } from "../plain-text";

const unavailable = (what: string): never => {
  throw new AppError("function_unavailable", what);
};

function zoneLiteral(zone: string): string {
  if (!isTimeZone(zone)) throw new AppError("invalid_input");
  return `'${zone}'`;
}

/** `number(14,2)` reads as `number`. */
function typeName(type: string): string {
  return withoutGroups(type.toLowerCase()).replace(/\s+/g, " ").trim();
}

/** The types a row's JSON takes, as they are or read as text below. */
const READ_TYPES: ReadonlySet<string> = new Set([
  "number",
  "float",
  "binary_float",
  "binary_double",
  "char",
  "nchar",
  "varchar2",
  "nvarchar2",
  "clob",
  "nclob",
  "date",
  "timestamp",
  "timestamp with time zone",
  "timestamp with local time zone",
  "interval year to month",
  "interval day to second",
  "boolean",
  "json",
  "raw",
  "blob",
  "rowid",
  "urowid",
  "xmltype",
  "vector",
]);

/**
 * LONG, BFILE, or a type of the client's own: no expression makes text of
 * it, and one such column in a row's JSON would stop the whole page.
 */
function isUnread(physical: PhysicalColumn): boolean {
  return !physical.side && !READ_TYPES.has(typeName(physical.type));
}

/**
 * Text compared by code point: each session's NLS_COMP and NLS_SORT are
 * BINARY (sources/oracle.ts), the order of UTF-8 bytes.
 */
function binary(sql: string): string {
  return sql;
}

/** A number as its shortest exact text. */
function numberText(sql: string): string {
  return `(case when ${sql} is null then null else ${decimalText(`to_char(${sql}, 'TM9', 'NLS_NUMERIC_CHARACTERS=''.,''')`)} end)`;
}

/** TO_CHAR writes `.25` and `-.5`: the zero before the point put back. */
function decimalText(text: string): string {
  return `regexp_replace(trim(${text}), '^(-?)\\.', '\\10.')`;
}

/** An instant as PostgreSQL writes it in UTC. */
function instantText(sql: string): string {
  return `(case when ${sql} is null then null else to_char(cast(${sql} as timestamp with time zone) at time zone '+00:00', 'YYYY-MM-DD"T"HH24:MI:SS') || case when to_char(cast(${sql} as timestamp), 'FF6') = '000000' then '' else '.' || rtrim(to_char(cast(${sql} as timestamp), 'FF6'), '0') end || '+00:00' end)`;
}

/**
 * The same day `months` later, or that month's last day; a timestamp
 * keeps its time of day. ADD_MONTHS would move a month's last day to the
 * next month's last, and an interval fails on a day the month lacks.
 */
function monthsLater(sql: string, months: string, date: boolean): string {
  const first = `add_months(trunc(${sql}, 'MM'), ${months})`;
  const day = `least(extract(day from ${sql}), extract(day from last_day(${first})))`;
  const moved = `(${first} + (${day} - 1))`;
  return date
    ? moved
    : `(cast(${moved} as timestamp(6)) + (cast(${sql} as timestamp(6)) - cast(trunc(${sql}) as timestamp(6))))`;
}

/**
 * The days from the first of the year 1 to the last of 9999, as Oracle counts
 * them: before October 1582 its calendar is the Julian one, two days longer.
 */
const ORACLE_CALENDAR_LENGTH = 3_652_061;

/**
 * `clock` moved by `shift` from UTC to a zone or back, stopped at the first
 * or the last instant of the years 1 to 9999: Oracle raises past the last,
 * or answers the year 32767, and goes on before the first. A zone passes
 * each end one way only.
 */
function heldInCalendar(
  clock: string,
  direction: "toUtc" | "fromUtc",
  zone: string | undefined,
  shift: (clock: string) => string,
): string {
  const { first, last } =
    zone !== undefined && isTimeZone(zone)
      ? zoneEnds(currentZone(zone))
      : direction === "toUtc"
        ? { first: FURTHEST.east, last: FURTHEST.west }
        : { first: FURTHEST.west, last: FURTHEST.east };
  const sign = direction === "toUtc" ? -1 : 1;
  const stops = stopsAtTheEnds(sign * first, sign * last);
  if (!stops.early && !stops.late) return shift(clock);
  const held = (v: string) =>
    `(case ${stopArms(stops, v, (instant) => `timestamp '${instant}'`)}else ${shift(v)} end)`;
  // Written once where it holds a subquery; a field is read in place.
  return clock.includes("(select ")
    ? `(select ${held("hc.v")} from (select ${clock} as v from dual) hc)`
    : held(clock);
}

/** The instant `sql` (UTC) as the wall clock of `tz`, SQL for a zone name. */
function local(sql: string, tz: string, zone?: string): string {
  return heldInCalendar(
    `cast(${sql} as timestamp)`,
    "fromUtc",
    zone,
    (clock) =>
      `cast(from_tz(${clock}, '+00:00') at time zone (${tz}) as timestamp(6))`,
  );
}

/**
 * A value as JSON, inside a JSON_OBJECT's VALUE: JSON text kept as JSON,
 * flags as true and false.
 */
function json(sql: string, kind: JsonKind): string {
  switch (kind) {
    case "json":
      return `${sql} format json`;
    case "boolean":
      return `(case when ${sql} = 1 then 'true' when ${sql} = 0 then 'false' end) format json`;
    case "datetime":
      return instantText(sql);
    case "date":
      return `to_char(${sql}, 'YYYY-MM-DD')`;
    case "number":
    case "text":
      return sql;
  }
}

/** A text as a JSON string (`"a\"b"`), NULL for NULL: JSON_ARRAY escapes it. */
function jsonString(sql: string): string {
  return `(case when ${sql} is null then null else regexp_replace(json_array(${sql}), '^\\[(.*)\\]$', '\\1', 1, 1, 'n') end)`;
}

/** A group key: JSON text, never NULL, so ROLLUP's own nulls stand out. */
function groupKey(sql: string, kind: JsonKind): string {
  const text =
    kind === "json"
      ? sql
      : kind === "boolean"
        ? `(case when ${sql} = 1 then 'true' when ${sql} = 0 then 'false' end)`
        : kind === "number"
          ? numberText(sql)
          : jsonString(
              kind === "datetime"
                ? instantText(sql)
                : kind === "date"
                  ? `to_char(${sql}, 'YYYY-MM-DD')`
                  : sql,
            );
  return `coalesce(${text}, 'null')`;
}

function items(list: string): string[] {
  return list === "null" ? [] : list.split(", ");
}

/**
 * A list's items as rows `alias(i, v, j)`: place, value as text (NULL for
 * a JSON null), and the item as JSON, to aggregate again as it was.
 */
function openItems(list: string, alias: string): string {
  return `json_table(${list}, '$[*]' columns (i for ordinality, v varchar2(4000) path '$', j varchar2(4000) format json path '$')) ${alias}`;
}

/** Items `alias.j` back as a JSON array, in `order`; `[]` for none. */
function arrayOf(alias: string, order: string, from: string): string {
  return `coalesce((select json_arrayagg(${alias}.j format json order by ${order} null on null returning clob) from ${from}), to_clob('[]'))`;
}

function listValue(sql: string, kind: ScalarKind): string {
  switch (kind) {
    case "number":
      return `to_number(${sql})`;
    case "date":
      return `to_date(${sql}, 'YYYY-MM-DD')`;
    case "datetime":
      return `cast(to_timestamp_tz(${sql}, 'YYYY-MM-DD"T"HH24:MI:SS.FFTZH:TZM') at time zone 'UTC' as timestamp(6))`;
    case "boolean":
      return `(case when ${sql} = 'true' then 1 when ${sql} = 'false' then 0 end)`;
    case "text":
      return sql;
  }
}

/** A list item as JSON_ARRAYAGG takes it: decimals as strings, as reads do. */
function listElement(sql: string, kind: ScalarKind): string {
  switch (kind) {
    case "boolean":
      return `(case when ${sql} = 1 then 'true' when ${sql} = 0 then 'false' end) format json`;
    case "number":
      return numberText(sql);
    case "date":
      return `to_char(${sql}, 'YYYY-MM-DD')`;
    case "datetime":
      return instantText(sql);
    case "text":
      return sql;
  }
}

const DIGIT = "[0-9]";
const DATE = `${DIGIT}${DIGIT}${DIGIT}${DIGIT}-${DIGIT}${DIGIT}-${DIGIT}${DIGIT}`;
const NUMERIC_TEXT = `'^[[:space:]]*[-+]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][-+]?[0-9]{1,4})?[[:space:]]*$'`;

/**
 * A clock's reading in the zone `tz`, a timestamp, as an instant. FROM_TZ refuses
 * the hour the clocks skip (ORA-01878), and the whole page with it: the same
 * reading made from a text answers nothing there, and the offset of the day
 * before moves it past the skipped hour, as the other engines do.
 */
function zonedInstant(
  clock: string,
  tz: string,
  zone: string | undefined,
  away = false,
): string {
  const instant = (value: string) =>
    `cast(${value} at time zone 'UTC' as timestamp(6))`;
  const read = (at: string) =>
    `to_timestamp_tz(to_char(${at}, 'YYYY-MM-DD HH24:MI:SS.FF6') || ' ' || ${tz} default null on conversion error, 'YYYY-MM-DD HH24:MI:SS.FF6 TZR')`;
  const shift = (at: string) =>
    `coalesce(${instant(read(at))}, ${instant(`from_tz(${at} - interval '1' day, ${tz})`)} + interval '1' day)`;
  return away ? shift(clock) : heldInCalendar(clock, "toUtc", zone, shift);
}

/** Wall-clock shapes matched without REGEXP when possible. */
function wallClockInstant(
  sql: string,
  tz: string,
  shape: WallClockShape,
  zone?: string,
): string {
  const pattern =
    shape === "date"
      ? DATE
      : shape === "minute"
        ? `${DATE} ${DIGIT}${DIGIT}:${DIGIT}${DIGIT}`
        : `${DATE} ${DIGIT}${DIGIT}:${DIGIT}${DIGIT}:${DIGIT}${DIGIT}`;
  const format =
    shape === "date"
      ? "YYYY-MM-DD"
      : shape === "minute"
        ? "YYYY-MM-DD HH24:MI"
        : "YYYY-MM-DD HH24:MI:SS";
  // A day the month lacks reads as nothing, as on the other engines.
  const local = `to_timestamp(${sql} default null on conversion error, '${format}')`;
  return `(case when regexp_like(${sql}, '^${pattern}$') then ${zonedInstant(local, tz, zone)} end)`;
}

/**
 * ISO 8601 as the other engines read it: a date, then a time to the
 * microsecond, then `Z` or an offset; nine groups at most, which is all
 * REGEXP_SUBSTR returns. 1 date, 2 time, 4 fraction, 5 zone.
 */
const ISO = `'^([0-9]{4}-[0-9]{2}-[0-9]{2})([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?)?[[:space:]]*(Z|[+-][0-9]{2}(:?[0-9]{2})?)?$'`;

/** Text read as an instant, in the zone `tz` when it names none. */
function isoInstant(text: string, tz: string, zone?: string): string {
  const part = (group: number) =>
    `regexp_substr(x.v, ${ISO}, 1, 1, null, ${String(group)})`;
  const clock = `p.d || ' ' || nvl(substr(p.t, 2, 2), '00') || ':' || nvl(substr(p.t, 5, 2), '00') || ':' || nvl(substr(p.t, 8, 2), '00') || '.' || nvl(substr(p.f, 2), '0')`;
  const local = `to_timestamp(${clock} default null on conversion error, 'YYYY-MM-DD HH24:MI:SS.FF')`;
  const offset = `substr(p.z, 1, 3) || ':' || nvl(substr(replace(p.z, ':'), 4, 2), '00')`;
  const offsetValid = `(to_number(substr(p.z, 2, 2)) <= 23 and nvl(to_number(substr(replace(p.z, ':'), 4, 2)), 0) <= 59)`;
  // On the calendar's first and last day an offset would pass its end.
  const asUtc = `p.z = 'Z' or p.d in ('0001-01-01', '${LAST_DAY}')`;
  return `(select case when p.d is null then null when p.z is null then ${zonedInstant(local, tz, zone)} when p.z <> 'Z' and not ${offsetValid} then null when ${asUtc} then cast(${local} as timestamp(6)) else cast(from_tz(${local}, ${offset}) at time zone 'UTC' as timestamp(6)) end from (select ${part(1)} as d, ${part(2)} as t, ${part(4)} as f, ${part(5)} as z from (select trim(${text}) as v from dual) x) p)`;
}

/** Tokens of a format, as TO_CHAR writes them: FM drops padding. */
const FORMAT_TOKENS: Array<[string, string]> = [
  ["YYYY", "YYYY"],
  ["YY", "YY"],
  ["MMMM", "FMMonth"],
  ["MMM", "FMMon"],
  ["MM", "MM"],
  ["M", "FMMM"],
  ["DD", "DD"],
  ["D", "FMDD"],
  ["dddd", "FMDay"],
  ["ddd", "FMDy"],
  ["HH", "HH24"],
  ["H", "FMHH24"],
  ["hh", "HH12"],
  ["h", "FMHH12"],
  ["mm", "MI"],
  ["ss", "SS"],
  ["A", "AM"],
  ["a", "AM"],
];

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
    const formatted = `to_char(${sql}, '${format}')`;
    parts.push(token === "a" ? `lower(${formatted})` : formatted);
    index += match[0].length;
  }
  if (literal) parts.push(bind(literal));
  return `(case when ${sql} is null then null else ${parts.join(" || ")} end)`;
}

const UNRESERVED =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.~-";

function encodeUrl(sql: string): string {
  let encoded = `regexp_replace(rawtohex(convert(${sql}, 'AL32UTF8')), '(..)', '%\\1')`;
  for (const char of UNRESERVED) {
    const hex = char.charCodeAt(0).toString(16).toUpperCase();
    encoded = `replace(${encoded}, '%${hex}', '${char}')`;
  }
  return encoded;
}

function hashHex(sql: string, algorithm: HashAlgorithm): string {
  const kind =
    algorithm === "md5" ? "MD5" : algorithm === "sha256" ? "SHA256" : "SHA512";
  return `(case when ${sql} is not null then lower(rawtohex(standard_hash(convert(${sql}, 'AL32UTF8'), '${kind}'))) end)`;
}

const FLOATS: ReadonlySet<string> = new Set([
  "binary_float",
  "binary_double",
  "float",
]);

/** Whether a float is one a decimal text of a cell can write out whole. */
function floatFits(ref: string): string {
  return `abs(${ref}) < 1e28 and (${ref} = 0 or abs(${ref}) >= 1e-30)`;
}

/** What the first seal format said of a stored value (ADR 0118). */
function firstStoredError(
  ref: string,
  physical: PhysicalColumn,
): string | undefined {
  const type = typeName(physical.type);
  if (isUnread(physical)) {
    return `(case when ${ref} is not null then '!${type.toUpperCase().replace(/'/g, "''")}' end)`;
  }
  return type === "binary_float" || type === "binary_double" || type === "float"
    ? `(case when ${ref} is not null and not abs(${ref}) < 1e28 then '!' || to_char(${ref}) end)`
    : undefined;
}

/** A client column as the first seal format read it (ADR 0118). */
function firstRead(
  ref: string,
  fieldType: FieldType,
  physical: PhysicalColumn,
): string {
  const type = typeName(physical.type);
  if (type === "binary_float" || type === "binary_double" || type === "float") {
    // Past what NUMBER(38,10) holds, or not a number: read empty, and
    // said beside it (`storedError`). Cast, it would stop the page.
    return `(case when abs(${ref}) < 1e28 then cast(${ref} as number(38,10)) end)`;
  }
  if (isUnread(physical)) return "cast(null as varchar2(1))";
  // Its text, joined to '' as a key's is: as it is, or as the function
  // gives it, a row's JSON would hold the document itself.
  if (type === "json") return `('' || json_serialize(${ref} returning clob))`;
  // Read-only types shown as text (`mapOracleType`), read as text.
  if (type === "boolean") {
    return `(case when ${ref} then 1 when not ${ref} then 0 end)`;
  }
  if (type.startsWith("interval")) return `to_char(${ref})`;
  if (type === "rowid") return `rowidtochar(${ref})`;
  if (type === "urowid") return `cast(${ref} as varchar2(4000))`;
  // A thousand characters always fit VARCHAR2's 4000 bytes, as a blob's
  // first bytes do below: a filter can then read them as any other text.
  if (type === "xmltype") {
    return `dbms_lob.substr(xmlserialize(content ${ref} as clob), 1000, 1)`;
  }
  if (type === "vector") {
    return `dbms_lob.substr(from_vector(${ref} returning clob), 1000, 1)`;
  }
  if (type === "raw") return `rawtohex(${ref})`;
  if (type === "blob") return `rawtohex(dbms_lob.substr(${ref}, 2000))`;
  // A DATE also holds a time of day: a date field reads the day alone.
  const holds = holdsOf(fieldType);
  if (holds === "day") return `trunc(${ref})`;
  if (holds !== "instant") return ref;
  if (type === "timestamp with time zone") {
    return `cast(${ref} at time zone 'UTC' as timestamp(6))`;
  }
  if (type === "timestamp with local time zone") {
    return `cast(${ref} at time zone 'UTC' as timestamp(6))`;
  }
  if (physical.zone === "UTC") return `cast(${ref} as timestamp(6))`;
  return zonedInstant(
    `cast(${ref} as timestamp)`,
    zoneLiteral(physical.zone),
    physical.zone,
  );
}

/**
 * The bytes a text holds on this instance: 4,000, or 32,767 where it was
 * set to extended strings. The engine says which to anyone who asks: a
 * text padded past 4,000 bytes is cut there, or is not.
 */
const TEXT_BYTES = `(select case when lengthb(rpad('x', 4001, 'x')) > 4000 then 32767 else 4000 end from dual)`;

/**
 * Case folded, as PostgreSQL's ILIKE; a blank matches nothing, and its
 * negation keeps it. No CASE: over a large text, Oracle refuses one in a
 * condition beside an XML column (ORA-22849).
 */
const oracleLike = (sql: string, pattern: string) =>
  `(${sql} is not null and lower(${sql}) like lower(${pattern}) escape '\\')`;

/**
 * Whether a text is written in ASCII alone: a letter past it is five
 * characters in ASCIISTR, which cuts a text too long and refuses none.
 */
const asciiAlone = (sql: string) => `length(asciistr(${sql})) = length(${sql})`;

/**
 * Puts case and accents aside, whatever the collation of what is read: by the
 * first weight of Unicode's own collation, for which `Ł` is an `l`, `Æ` an `a`
 * and an `e`, and an accent written apart no letter; signs and spaces count
 * (`_vn`). It takes twice to three times what Oracle's `binary_ai` does, which
 * misses those: a text and a word in ASCII, most often both, are compared as
 * they are, in a tenth of that.
 */
const searchFinds = (sql: string, pattern: string) =>
  `((case when ${asciiAlone(sql)} and ${asciiAlone(pattern)} then case when lower(${sql}) like lower(${pattern}) escape '\\' then 1 end when ${sql} collate uca0700_ducet_s1_vn like ${pattern} escape '\\' then 1 end) = 1)`;

export const ORACLE: SqlDialect = {
  name: "oracle",
  boolLiteral: (value) => (value ? "1" : "0"),
  cond: (sql) => `(${sql} = 1)`,
  boolValue: (condition) =>
    `(case when ${condition} then 1 when not (${condition}) then 0 end)`,
  truth: (condition) => `((case when ${condition} then 1 else 0 end) = 1)`,
  bitOf: (sql) =>
    `(case when ${sql} is null then null when ${sql} = 0 then 0 else 1 end)`,
  zone: (iana) => {
    if (!isTimeZone(iana)) return unavailable(`time zone ${iana}`);
    return iana;
  },
  nullOf: (kind) =>
    kind === "boolean"
      ? "cast(null as number(1))"
      : kind === "number"
        ? "cast(null as number)"
        : kind === "date"
          ? "cast(null as date)"
          : kind === "datetime"
            ? "cast(null as timestamp(6))"
            : "cast(null as varchar2(4000))",
  numberParam: (placeholder) => `to_number(${placeholder})`,
  textParam: (placeholder) => placeholder,
  intParam: (placeholder) => `to_number(${placeholder})`,
  count: (sql) => sql,
  numberText,
  dateText: (sql) => `to_char(${sql}, 'YYYY-MM-DD')`,
  localDatetimeText: (sql, tz, zone) =>
    `to_char(${local(sql, tz, zone)}, 'YYYY-MM-DD HH24:MI')`,
  localDate: (sql, tz, zone) => `trunc(cast(${local(sql, tz, zone)} as date))`,
  today: (tz) => `trunc(cast(systimestamp at time zone (${tz}) as date))`,
  addDays: (date, days) => `(${date} + ${days})`,
  addPeriod: (date, amount, unit) =>
    monthsLater(date, String(unit === "month" ? amount : amount * 12), true),
  // The calendar is Julian before 1582, and opens on a Saturday: a week that
  // starts before it is named by its first day.
  startOf: (date, unit, shift = 0) =>
    unit === "week"
      ? `greatest(${date} - mod(to_number(to_char(${date}, 'D')) + ${String(5 + shift)}, 7), date '0001-01-01')`
      : unit === "month"
        ? `trunc(${date}, 'MM')`
        : unit === "quarter"
          ? `trunc(${date}, 'Q')`
          : `trunc(${date}, 'YYYY')`,
  // A date minus a date is a type of its own, which JSON_OBJECT refuses.
  daysBetween: (end, start) => `to_number(${end} - ${start})`,
  secondsBetween: (end, start) =>
    `(extract(day from (${end} - ${start})) * 86400 + extract(hour from (${end} - ${start})) * 3600 + extract(minute from (${end} - ${start})) * 60 + extract(second from (${end} - ${start})))`,
  like: oracleLike,
  search: {
    pattern: (word, bind) => bind(likePattern(word, "contains", "oracle")),
    finds: searchFinds,
    // A large object takes no collation (ORA-00932): its accents count.
    large: oracleLike,
    list: (sql, pattern) =>
      `exists (select 1 from json_table(${sql}, '$[*]' columns (v varchar2(4000) path '$')) e where ${searchFinds("e.v", pattern)})`,
    links: (sql, pattern) =>
      `exists (select 1 from json_table(${sql}, '$[*]' columns (label varchar2(4000) path '$.label')) e where ${searchFinds("e.label", pattern)})`,
  },
  textList: (list, bind) =>
    list.length === 0 ? "null" : list.map((item) => bind(item)).join(", "),
  inTexts: (sql, list) => `${sql} in (${list})`,
  orderTerm: (sql, direction: SortDirection, emptyFirst?: boolean) =>
    `(case when ${sql} is null then ${emptyFirst ? "0 else 1" : "1 else 0"} end), ${sql} ${direction}`,
  optionPosition: (sql, list) =>
    `(case ${sql} ${items(list)
      .map((item, index) => `when ${item} then ${String(index + 1)}`)
      .join(" ")} end)`,
  sortText: (sql) => sql,
  countWhere: (condition) => `sum(case when ${condition} then 1 else 0 end)`,
  json,
  row: (entries) =>
    `json_object(${entries.map(([name, sql]) => `'${name}' value ${sql}`).join(", ")} returning clob) as "tableurdb_row"`,
  groupKey,
  groupKeyOrder: (sql) => sql,
  emptyLinks: () => "to_clob('[]')",
  linksAgg: ({ id, label, from, where, order }) =>
    `coalesce((select json_arrayagg(json_object('id' value ${id}, 'label' value ${label}) order by ${order.join(", ")} returning clob) from ${from} where ${where}), to_clob('[]'))`,
  linksLength: (sql) =>
    `(select count(*) from json_table(${sql}, '$[*]' columns (x varchar2(1) path '$')))`,
  firstLinkLabel: (sql) => `lower(json_value(${sql}, '$[0].label'))`,
  linksLabelLike: (sql, pattern) =>
    `exists (select 1 from json_table(${sql}, '$[*]' columns (label varchar2(4000) path '$.label')) e where lower(e.label) like lower(${pattern}) escape '\\')`,
  linksIdIn: (sql, list) =>
    `exists (select 1 from json_table(${sql}, '$[*]' columns (id varchar2(1000) path '$.id')) e where e.id in (${list}))`,
  largeText: (sql) => `to_clob(${sql})`,
  compareLarge: (a, symbol, b) =>
    `(dbms_lob.compare(to_clob(${a}), to_clob(${b})) ${symbol} 0)`,
  // What is not read has nothing to sort, group, or compare either.
  holdsLargeObject: (physical) =>
    isUnread(physical) || /^(n?clob|json)$/.test(typeName(physical.type)),
  // A CASE takes its results in one character set (ORA-12704), and the
  // national one holds every character of the database's.
  holdsNational: (physical) =>
    /^n(char|varchar2)$/.test(typeName(physical.type)),
  nationalText: (sql) => `to_nchar(${sql})`,
  // Past its size Oracle raises (ORA-01401), and the whole page is lost
  // for one row. Two bytes a character, as the default national set
  // (AL16UTF16) writes them: under the other one, UTF8, a longer text
  // still raises.
  nationalTooLong: (sql) => `(length2(${sql}) * 2 > ${TEXT_BYTES})`,
  // `errorJson` takes off a first character, which Oracle needs so that an
  // empty message is not NULL: a stored error carries one too.
  storedError: (ref, physical, fieldType) => {
    const type = typeName(physical.type);
    if (isUnread(physical)) return firstStoredError(ref, physical);
    if (FLOATS.has(type)) {
      return `(case when ${ref} is not null and not (${floatFits(ref)}) then '!' || to_char(${ref}) end)`;
    }
    // A flag holding another code: unticking it would lose the code.
    return fieldType !== undefined &&
      holdsOf(fieldType) === "flag" &&
      /^number\(\s*1\s*\)$/i.test(physical.type.trim())
      ? `(case when ${ref} not in (0, 1) then '!' || to_char(${ref}) end)`
      : undefined;
  },
  // Oracle orders NaN above every number: it would pass any "greater than".
  storedNumber: (ref, physical) => {
    const type = typeName(physical.type);
    if (type === "float") return ref;
    return type === "binary_float" || type === "binary_double"
      ? `(case when ${ref} is not nan then ${ref} end)`
      : undefined;
  },
  readColumn: (ref, fieldType, physical) => {
    if (FLOATS.has(typeName(physical.type))) {
      // Past what NUMBER(38,10) holds, too small to write out, or not a
      // number: read empty, and said beside it (`storedError`).
      return `(case when ${floatFits(ref)} then cast(${ref} as number(38,10)) end)`;
    }
    return firstRead(ref, fieldType, physical);
  },
  floatOutput: (stored, physical) => {
    const type = typeName(physical.type);
    if (!FLOATS.has(type)) return undefined;
    const kind =
      type === "binary_float" ? "f" : type === "binary_double" ? "d" : "n";
    return `(case when ${floatFits(stored)} then '${kind}' || to_char(${stored}) end)`;
  },
  firstSeal: {
    readColumn: firstRead,
    storedError: firstStoredError,
    storedNumber: (ref, physical) => {
      const type = typeName(physical.type);
      if (type === "float") return ref;
      return type === "binary_float" || type === "binary_double"
        ? `(case when ${ref} is not nan then ${ref} end)`
        : undefined;
    },
  },
  // trunc() would keep a filter off the column's index; a DATE or a
  // TIMESTAMP without a zone compares with midnight bounds as stored.
  comparesStoredDay: (fieldType, physical) =>
    holdsOf(fieldType) === "day" &&
    ["date", "timestamp"].includes(typeName(physical.type)),
  // A DATE holds seconds at most; FF would be refused there.
  storedTimeText: (stored, physical) =>
    typeName(physical.type) === "date"
      ? `to_char(${stored}, 'HH24:MI:SS')`
      : `to_char(${stored}, 'HH24:MI:SS.FF9')`,
  keyId: (columns) =>
    columns.length === 1
      ? `cast(${columns[0]?.sql ?? ""} as varchar2(1000))`
      : // Joined to '' so JSON_OBJECT takes it as text, not as a list.
        `('' || json_serialize(json_array(${columns.map((column) => column.sql).join(", ")})))`,
  contentId: (_alias, columns, bound) =>
    `lower(rawtohex(standard_hash(cast(${bound} as varchar2(32)) || lower(rawtohex(standard_hash(json_serialize(json_array(${columns.join(", ")})), 'MD5'))), 'MD5')))`,
  keyText: (sql) => `cast(${sql} as varchar2(1000))`,
  limitOffset: (limit, offset, _bind) => {
    if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset)) {
      throw new AppError("invalid_limit");
    }
    return ` offset ${String(offset)} rows fetch next ${String(limit)} rows only`;
  },
  groupCounts: ({ keys, source, limit, starts, bind: _bind }) => {
    const names = Array.from(
      { length: keys },
      (_, index) => `"k${String(index)}"`,
    );
    const depth = names
      .map((name) => `(case when grouping(${name}) = 0 then 1 else 0 end)`)
      .join(" + ");
    const row = [
      ...names.map(
        (name, index) => `'k${String(index)}' value g2.${name} format json`,
      ),
      `'depth' value g2."depth"`,
      `'count' value g2."count"`,
      ...(starts ? [`'start' value g2."start"`, `'span' value g2."span"`] : []),
    ];
    const sets = names.map(
      (_, index) => `(${names.slice(0, index + 1).join(", ")})`,
    );
    const placed = starts
      ? `, min("rn") - 1 as "start", max("rn") - min("rn") + 1 as "span"`
      : "";
    const order = starts ? ` order by g2."start", g2."depth"` : "";
    return `select json_object(${row.join(", ")} returning clob) as "tableurdb_row" from (select ${names.join(", ")}, ${depth} as "depth", count(*) as "count"${placed} from (${source}) g group by grouping sets (${sets.join(", ")})) g2${order} fetch first ${String(Math.trunc(limit))} rows only`;
  },
  groupedRows: groupedByKeys,
  groupKeyValue: (sql) => `${sql} format json`,
  histogramBucket: (value, lo, width, bins) =>
    `least(${String(bins - 1)}, greatest(0, floor(((${value}) - ${lo}) / ${width})))`,
  // MEDIAN is exact on NUMBER, and an aggregate: Oracle takes no scalar
  // subquery beside COUNT(*) in a query without GROUP BY (ORA-00937).
  median: (sql) => `median(${sql})`,
  stddev: (sql) => `stddev_samp(${sql})`,
  variance: (sql) => `var_samp(${sql})`,
  stddevPop: (sql) => `stddev_pop(${sql})`,
  variancePop: (sql) => `var_pop(${sql})`,
  exactText: (sql) => decimalText(`to_char(${sql})`),
  numberLiteral: (_placeholder, value) => {
    if (!/^-?\d+(\.\d+)?$/.test(value)) throw new AppError("invalid_formula");
    const [whole = "", fraction = ""] = value.replace(/^-/, "").split(".");
    const scale = Math.min(fraction.length, 38);
    const precision = Math.min(
      Math.max(whole.replace(/^0+/, "").length + scale, 1, scale),
      38,
    );
    return `cast(${value} as number(${String(precision)},${String(scale)}))`;
  },
  computedText: numberText,
  divide: (a, b) => `round(${a} / nullif(${b}, 0), 20)`,
  textToNumber: (sql) =>
    `(case when regexp_like(trim(${sql}), ${NUMERIC_TEXT}) then to_number(trim(${sql})) end)`,
  textToInstant: isoInstant,
  wallClockInstant,
  dateToInstant: (sql, tz, zone, away) =>
    zonedInstant(`cast(${sql} as timestamp)`, tz, zone, away),
  localTimestamp: local,
  dateTimestamp: (sql) => `cast(${sql} as timestamp(6))`,
  now: () => "cast(systimestamp at time zone 'UTC' as timestamp(6))",
  datePart: (part, sql) => {
    switch (part) {
      // The session's territory is AMERICA: 'D' is 1 on Sunday.
      case "dow":
        return `(to_number(to_char(${sql}, 'D')) - 1)`;
      case "week":
        return `to_number(to_char(${sql}, 'IW'))`;
      case "second":
        return `to_number(to_char(cast(${sql} as timestamp), 'SS.FF6'))`;
      default:
        return `extract(${part} from cast(${sql} as timestamp))`;
    }
  },
  // Whole calendar months, less one when the end's day and time in its
  // month come before the start's (MONTHS_BETWEEN counts fractions).
  monthsBetween: (end, start) =>
    `(select case when m.e >= m.s then m.d - (case when m.oe < m.os then 1 else 0 end) else m.d + (case when m.oe > m.os then 1 else 0 end) end from (select x.e, x.s, (extract(year from x.e) * 12 + extract(month from x.e)) - (extract(year from x.s) * 12 + extract(month from x.s)) as d, x.e - cast(trunc(x.e, 'MM') as timestamp(6)) as oe, x.s - cast(trunc(x.s, 'MM') as timestamp(6)) as os from (select cast(${end} as timestamp(6)) as e, cast(${start} as timestamp(6)) as s from dual) x) m)`,
  addUnit: (sql, amount, unit, date) => {
    const stays = staysInCalendar(
      {
        year: `extract(year from ${sql})`,
        month: `extract(month from ${sql})`,
        seconds: `round((cast(${sql} as date) - date '0001-01-01') * 86400)`,
      },
      amount,
      unit,
      ORACLE_CALENDAR_LENGTH,
    );
    const held = (moved: string) => `(case when ${stays} then ${moved} end)`;
    if (unit === "month" || unit === "year") {
      const months = unit === "month" ? amount : `12 * ${amount}`;
      return held(monthsLater(sql, months, date));
    }
    const interval =
      unit === "week"
        ? `numtodsinterval(7 * ${amount}, 'DAY')`
        : `numtodsinterval(${amount}, '${unit.toUpperCase()}')`;
    return held(
      date ? `cast((${sql} + ${interval}) as date)` : `(${sql} + ${interval})`,
    );
  },
  sameUnit: (a, b, unit) => {
    const fmt =
      unit === "year"
        ? "YYYY"
        : unit === "month"
          ? "YYYY-MM"
          : unit === "day"
            ? "YYYY-MM-DD"
            : unit === "hour"
              ? "YYYY-MM-DD HH24"
              : unit === "minute"
                ? "YYYY-MM-DD HH24:MI"
                : "YYYY-MM-DD HH24:MI:SS";
    return `(to_char(${a}, '${fmt}') = to_char(${b}, '${fmt}'))`;
  },
  formatTimestamp,
  concatAll: (parts) =>
    parts.length <= 1 ? (parts[0] ?? "null") : `(${parts.join(" || ")})`,
  // Past its text's size Oracle raises (ORA-01489), and the whole page is
  // lost for one row. The size is counted in bytes.
  joinTooLong: (parts) =>
    `(${parts.map((part) => `coalesce(lengthb(${part}), 0)`).join(" + ")} > ${TEXT_BYTES})`,
  trim: (sql) => `trim(${sql})`,
  locate: (needle, haystack, start, foldCase) => {
    const fold = (s: string) => (foldCase ? `lower(${s})` : s);
    return `(case when ${needle} is null or ${haystack} is null then null when length(${needle}) = 0 then ${start} else coalesce(nullif(instr(${fold(haystack)}, ${fold(needle)}, ${start}), 0), 0) end)`;
  },
  overlay: (text, insert, start, length) =>
    `(case when ${text} is null then null else substr(${text}, 1, ${start} - 1) || ${insert} || substr(${text}, ${start} + ${length}) end)`,
  compareText: (a, symbol, b) => {
    const [x, y] = [binary(a), binary(b)];
    return `(${x} ${symbol} ${y})`;
  },
  toInt: (sql) => `round(${sql})`,
  clamp: (sql, low, high) => {
    const value = `coalesce(${sql}, 0)`;
    return `(case when ${value} < ${String(low)} then ${String(low)} when ${value} > ${String(high)} then ${String(high)} else ${value} end)`;
  },
  mod: (a, b) => `mod(${a}, nullif(${b}, 0))`,
  ceil: (sql) => `ceil(${sql})`,
  ln: (sql) => `ln(${sql})`,
  expCeiling: 80,
  textLength: (sql) => `length(${sql})`,
  textFilled: (sql) => `(${sql} is not null)`,
  repeatTooLong: (sql, count) =>
    `(coalesce(lengthb(${sql}), 0) * ${count} > ${TEXT_BYTES})`,
  repeat: (sql, count) =>
    `substr(replace(rpad('x', to_number(${count}) + 1, 'x'), 'x', ${sql}), 1, length(${sql}) * to_number(${count}))`,
  replaceText: (text, search, replacement) =>
    `replace(${text}, ${search}, ${replacement})`,
  truncate: (sql, digits) => `trunc(${sql}, ${digits})`,
  log: (base, sql) => `(ln(${sql}) / ln(${base}))`,
  power: (base, exponent) => `power(${base}, ${exponent})`,
  // Inline, not in a subquery: the value may be an aggregate of the rows
  // around it.
  fromFloat: (sql) => {
    const x = `cast(${sql} as binary_double)`;
    return `(case when ${x} = 0 then 0 else round(cast(${x} as number), 14 - floor(log(10, abs(${x})))) end)`;
  },
  roundUp: (sql, digits) =>
    `(case when ${sql} = trunc(${sql}, ${digits}) then ${sql} else trunc(${sql}, ${digits}) + sign(${sql}) * power(10, -(${digits})) end)`,
  listAgg: ({ element, kind, from, where, order }) =>
    `coalesce((select json_arrayagg(${listElement(element, kind)} order by ${order.join(", ")} null on null returning clob) from ${from} where ${where}), to_clob('[]'))`,
  joinAgg: ({ element, separator, from, where, order }) =>
    `(select listagg(${element}, ${separator}) within group (order by ${order.join(", ")}) from ${from} where ${where})`,
  emptyList: (_kind) => "to_clob('[]')",
  listLength: (sql) =>
    `(select count(*) from json_table(${sql}, '$[*]' columns (v varchar2(1) path '$')))`,
  listTextLike: (sql, pattern) =>
    `exists (select 1 from json_table(${sql}, '$[*]' columns (v varchar2(4000) path '$')) e where lower(e.v) like lower(${pattern}) escape '\\')`,
  listHas: (sql, test, wanted, bind) => {
    if (wanted.length === 0) {
      return test === "any"
        ? "(1 = 0)"
        : test === "exactly"
          ? `((select count(*) from json_table(${sql}, '$[*]' columns (v varchar2(1) path '$'))) = 0)`
          : "(1 = 1)";
    }
    const values = wanted.map((item) => bind(item)).join(", ");
    const any = `exists (select 1 from json_table(${sql}, '$[*]' columns (v varchar2(4000) path '$')) e where e.v in (${values}))`;
    const all = `not exists (select 1 from (${wanted.map((item) => `select ${bind(item)} as v from dual`).join(" union all ")}) w where not exists (select 1 from json_table(${sql}, '$[*]' columns (v varchar2(4000) path '$')) e where ${binary("e.v")} = ${binary("w.v")}))`;
    switch (test) {
      case "any":
        return any;
      case "all":
        return all;
      case "none":
        return `(not ${any})`;
      case "exactly":
        return `(${all} and not exists (select 1 from json_table(${sql}, '$[*]' columns (v varchar2(4000) path '$')) e where e.v is null or ${binary("e.v")} not in (${values})))`;
    }
  },
  // A list is a CLOB, which no order takes: its first characters are.
  listSortText: (sql) => `lower(dbms_lob.substr(${sql}, 1000, 1))`,
  // Each item after the separator, then the first separator cut: an empty
  // text, which Oracle cannot hold, still takes its place.
  listJoin: (list, alias, text, separator) =>
    `(select substr(listagg(${separator} || ${text}) within group (order by ${alias}.i), nvl(length(${separator}), 0) + 1) from ${openItems(list, alias)} where ${text} is not null or ${alias}.j = '""')`,
  listInstant: (sql) =>
    `cast(from_tz(to_timestamp(replace(substr(${sql}, 1, length(${sql}) - 6), 'T', ' '), 'YYYY-MM-DD HH24:MI:SS.FF6'), '+00:00') as timestamp(6))`,
  listUnique: (list, _kind) =>
    arrayOf(
      "u",
      "u.i",
      `(select min(t.i) as i, t.j from ${openItems(list, "t")} group by t.j) u`,
    ),
  listCompact: (list, _kind) =>
    arrayOf("u", "u.i", `${openItems(list, "u")} where u.v is not null`),
  listSum: (list) =>
    `(select sum(to_number(u.v)) from ${openItems(list, "u")})`,
  // The list is computed first: JSON_TABLE reads no subquery that refers
  // to the row beside it.
  listItemsJoin: (list, alias) =>
    `cross apply (select ${list} as l from dual) ${alias}l cross apply ${openItems(`${alias}l.l`, alias)}`,
  listValue,
  listFrom: openItems,
  listOne: (sql, kind) =>
    `json_array(${listElement(sql, kind)} null on null returning clob)`,
  jsonObject: (entries) =>
    `json_object(${entries.map(([key, sql]) => `'${key}' value ${sql}`).join(", ")} absent on null returning clob)`,
  // Pieces between each delimiter, by their places: an empty delimiter
  // keeps the text whole.
  textSplit: (text, delimiter) =>
    `(case when ${text} is null then null when ${delimiter} is null then json_array(${text} returning clob) else (select json_arrayagg((case when p.b > p.a then ${jsonString("substr(p.x, p.a, p.b - p.a)")} else '""' end) format json order by p.k null on null returning clob) from (select t.x, level as k, case when level = 1 then 1 else instr(t.x, t.d, 1, level - 1) + length(t.d) end as a, case when instr(t.x, t.d, 1, level) = 0 then length(t.x) + 1 else instr(t.x, t.d, 1, level) end as b from (select ${text} as x, ${delimiter} as d from dual) t connect by level <= (length(t.x) - nvl(length(replace(t.x, t.d)), 0)) / length(t.d) + 1) p) end)`,
  listSort: (list, kind, descending) => {
    const key = kind === "text" ? binary("u.v") : listValue("u.v", kind);
    return arrayOf(
      "u",
      `(case when u.v is null then 1 else 0 end), ${key} ${descending ? "desc" : "asc"}, u.i`,
      openItems(list, "u"),
    );
  },
  listSlice: (list, _kind, from, to) =>
    arrayOf(
      "u",
      "u.i",
      `${openItems(list, "u")} where u.i >= ${from} and u.i <= ${to}`,
    ),
  listConcat: (lists) =>
    arrayOf(
      "u",
      "u.g, u.i",
      `(${lists.map((list, index) => `select ${String(index)} as g, t.i, t.j from ${openItems(list, "t")}`).join(" union all ")}) u`,
    ),
  boundRow: (values, alias) =>
    `(select ${values.map((value) => `${value.sql} as ${value.name}`).join(", ")} from dual) ${alias}`,
  listAggregate: (list, fn, kind) =>
    fn === "counta"
      ? `(select count(*) from ${openItems(list, "u")} where u.v is not null)`
      : `(select ${fn}(${listValue("u.v", fn === "min" || fn === "max" ? kind : "number")}) from ${openItems(list, "u")})`,
  encodeUrl,
  hashHex,
  textFrom: (sql, start) => `substr(${sql}, ${start})`,
  // No LEFT or RIGHT; SUBSTR of nothing is NULL, as empty text is.
  textLeft: (sql, count) => `substr(${sql}, 1, ${count})`,
  textRight: (sql, count) =>
    `(case when ${count} > 0 then substr(${sql}, greatest(length(${sql}) - ${count} + 1, 1)) end)`,
  textSlice: (sql, start, length) => `substr(${sql}, ${start}, ${length})`,
  // Oracle's expressions have no lookahead and no `(?:…)`, which the
  // portable subset needs, and its `$` also matches before a final newline.
  regexMatch: () => unavailable("REGEX_MATCH"),
  regexExtract: () => unavailable("REGEX_EXTRACT"),
  regexReplace: () => unavailable("REGEX_REPLACE"),
  // A JSON path must be written in the statement: the path, already
  // checked by jsonPathText, goes in as a quoted literal.
  // A JSON path must be written in the statement: the path, already
  // checked by jsonPathText, goes in as a quoted literal. A scalar reads as
  // text, an object or a list as JSON, a JSON null as nothing.
  jsonExtract: (sql, path, _bind) => {
    const at = `'${jsonPathText(path).replace(/'/g, "''")}'`;
    const doc = `(case when ${sql} is json then ${sql} end)`;
    // A number as written (`1.50`): JSON_VALUE would read it as a NUMBER.
    // Joined to '' so JSON_OBJECT takes an object read as text, as it is.
    return `(select '' || coalesce(case when regexp_like(x.w, '^\\[-?[0-9]') then substr(x.w, 2, length(x.w) - 2) end, x.v, case when substr(x.q, 1, 1) in ('{', '[') then x.q end) from (select json_value(${doc}, ${at} returning varchar2(4000)) as v, json_query(${doc}, ${at} returning varchar2(4000) with wrapper) as w, json_query(${doc}, ${at} returning varchar2(4000)) as q from dual) x)`;
  },
  exactTextKey: binary,
  // An error with no message is still one: its message carries a mark
  // first, since Oracle's empty text is NULL.
  errorMessage: (sql) => (sql === undefined ? "'!'" : `('!' || ${sql})`),
  errorJson: (sql) =>
    `(case when ${sql} is null then null when length(${sql}) = 1 then '""' else ${jsonString(`substr(${sql}, 2)`)} end) format json`,
  unavailable,
};
