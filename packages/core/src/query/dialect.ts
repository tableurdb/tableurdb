/**
 * What differs between the SQL engines a read compiles for (ADR 0005).
 * The compiler emits one query shape; a dialect renders the constructs
 * engines spell differently. Where an engine computes a function its own
 * way, the compiler records a limit the field shows (ADR 0027); what a
 * dialect cannot produce at all it refuses (`function_unavailable`). A
 * result is never silently different.
 *
 * Every dialect writes identifiers in double quotes and joins text with
 * `||`: MySQL and MariaDB sessions run with ANSI_QUOTES, PIPES_AS_CONCAT,
 * and NO_BACKSLASH_ESCAPES, so literals read as they do in PostgreSQL.
 * Placeholders are always `$n`; the driver of each engine rewrites them.
 */
import { accentPattern, literalPattern } from "../accents";
import { AppError } from "../errors";
import { jsonPathText, jsonSteps, type JsonStep } from "./json-path";
import type { PortableRegex, ReplacementPart } from "./regex";
import { isTimeZone } from "../field-config";
import { currentZone } from "../time-zones";
import {
  isWritableType,
  physicalSqlType,
  type FieldType,
} from "../field-types";
import {
  stopArms,
  stopsAtTheEnds,
  staysInCalendar,
  weekFrom,
} from "./calendar";
import type { EngineTable, PhysicalColumn } from "./engine";
import type { ScalarKind } from "./expressions";
import { ORACLE } from "./dialect-oracle";
import { holdsOf } from "./field-sql";
import { SQLSERVER } from "./dialect-sqlserver";
import { groupedByKeys, groupKeyNames } from "./group-rows";
import { likePattern } from "./like-pattern";
import { exactMedian } from "./median";
import { withoutGroups } from "../plain-text";
import {
  CONVERTED_SPAN,
  HISTORY_ORIGIN,
  historySeconds,
  throughZone,
  type ZoneHistory,
  zoneEnds,
  zoneHistory,
} from "./zone-history";

export type DialectName =
  "postgres" | "mysql" | "mariadb" | "sqlserver" | "oracle";

export type SortDirection = "asc" | "desc";

/** A key column of a client's table, and the type its table declares. */
export type KeyColumn = { sql: string; type?: string };

/**
 * How an engine finds a word typed in a search, its case and its accents put
 * aside: "societe" finds "Société". A filter compares by `like`, which keeps
 * the accents, and a rule of rows with it.
 */
export type SearchSql = {
  /** The word as every other member reads it, what it holds bound. */
  pattern: (word: string, bind: (pattern: string) => string) => string;
  /** True when a text holds the word. */
  finds: (sql: string, pattern: string) => string;
  /** The same over a large object, where the engine compares one otherwise. */
  large?: (sql: string, pattern: string) => string;
  /** True when one of a list's values holds it. */
  list: (sql: string, pattern: string) => string;
  /** True when a link leads to a row whose name holds it. */
  links: (sql: string, pattern: string) => string;
};

export interface SqlDialect {
  readonly search: SearchSql;
  /** The server's version, when the catalog knows it (`[16, 4]`). */
  version?: readonly number[];
  readonly name: DialectName;
  /** A boolean literal as a value. */
  boolLiteral(value: boolean): string;
  /**
   * A boolean value as a condition. Most engines read one as the other;
   * T-SQL keeps conditions (WHERE, WHEN) apart from values (BIT).
   */
  cond(sql: string): string;
  /**
   * A condition as a boolean value. Most engines read one as the other;
   * T-SQL makes it a BIT, null when the condition is unknown.
   */
  boolValue(condition: string): string;
  /** A condition that is false where `condition` is unknown. */
  truth(condition: string): string;
  /** 1 or 0 as a boolean value. */
  bitOf(sql: string): string;
  /** The time zone a read binds, as the engine names it. */
  zone(iana: string): string;
  /** A typed null. */
  nullOf(kind: ScalarKind): string;
  /** A bound number (a decimal string), exact. */
  numberParam(placeholder: string): string;
  /** A bound text. */
  textParam(placeholder: string): string;
  /** A bound whole number. */
  intParam(placeholder: string): string;
  /** A count as a number the driver returns. */
  count(sql: string): string;
  /** A number as its shortest exact text: `12.50` reads `12.5`. */
  numberText(sql: string): string;
  /** A date as `YYYY-MM-DD`. */
  dateText(sql: string): string;
  /** An instant as `YYYY-MM-DD HH:MM` in the zone `tz`. */
  localDatetimeText(sql: string, tz: string, zone?: string): string;
  /** The day of an instant in the zone `tz`. */
  localDate(sql: string, tz: string, zone?: string): string;
  /** Today in the zone `tz`. */
  today(tz: string): string;
  /** A date `days` later (or earlier, when negative). */
  addDays(date: string, days: string): string;
  /** A date moved by whole months or years. */
  addPeriod(date: string, amount: number, unit: "month" | "year"): string;
  /**
   * The first day of the week, month, quarter, or year of a date. A week
   * starts `shift` days before Monday (`weekShift`): the day's place in it is
   * moved, never the date, which may be the engine's last. The first week of
   * all starts on the first day there is (`weekFrom`).
   */
  startOf(date: string, unit: DateSpan, shift?: number): string;
  /** Days from `start` to `end`, two dates. */
  daysBetween(end: string, start: string): string;
  /** Seconds from `start` to `end`, two instants. */
  secondsBetween(end: string, start: string): string;
  /** Text matched against a pattern, as `LIKE` with `\` escaping. */
  like(sql: string, pattern: string): string;
  /** A bound list of texts, for `inTexts` and `optionPosition`. */
  textList(items: readonly string[], bind: Bind): string;
  /** True when `sql` equals one of a list's texts. */
  inTexts(sql: string, list: string): string;
  /** `ORDER BY` term with nulls last, or first. */
  orderTerm(
    sql: string,
    direction: SortDirection,
    emptyFirst?: boolean,
  ): string;
  /** Position of `sql` in a list of option names, else null. */
  optionPosition(sql: string, list: string): string;
  /** A sortable text: TableurDB folds case; MySQL follows the column's collation. */
  sortText(sql: string): string;
  /** A row count that matches a condition, as an aggregate. */
  countWhere(condition: string): string;
  /** A value as JSON, the way the driver returns it. */
  json(sql: string, kind: JsonKind): string;
  /**
   * The select list of a result, from aliases and JSON values: a column
   * each in PostgreSQL; one `tableurdb_row` object in MySQL and MariaDB, which
   * keeps JSON through derived tables and is read back by the driver.
   */
  row(entries: ReadonlyArray<readonly [string, string]>): string;
  /** A group key: JSON that is never SQL null, so ROLLUP's nulls stand out. */
  groupKey(sql: string, kind: JsonKind): string;
  /**
   * A group key as an ORDER BY term: two keys GROUP BY keeps apart never
   * order as equal, so ordering by it keeps each group's rows together.
   */
  groupKeyOrder(sql: string): string;
  /**
   * A group's key as the engine groups by it, where its order tells apart
   * two that a summary counts as one. Absent, `groupKeyOrder` says it.
   */
  groupIdentity?(sql: string): string;
  /**
   * A number as its group's key says it, where the engine rounds one on the
   * way: two values of one group then order alike. Absent, the value itself.
   */
  groupNumber?(sql: string): string;
  /**
   * A list of numbers with each written one way, where the engine keeps how
   * one was typed: `5` and `5.00` make one group, and two texts to sort by.
   */
  groupNumbers?(sql: string): string;
  /** An empty link list. */
  emptyLinks(): string;
  /** Links `[{id, label}]` of the rows `from … where …`, in order. */
  linksAgg(input: {
    id: string;
    label: string;
    from: string;
    where: string;
    order: readonly string[];
  }): string;
  /** The number of links in a link cell. */
  linksLength(sql: string): string;
  /** The first link's label, to sort by. */
  firstLinkLabel(sql: string): string;
  /** True when a link cell has a link whose label matches a pattern. */
  linksLabelLike(sql: string, pattern: string): string;
  /** True when a link cell links one of a list's ids. */
  linksIdIn(sql: string, list: string): string;
  /** A client column read in its field's SQL type. */
  readColumn(
    ref: string,
    fieldType: FieldType,
    physical: PhysicalColumn,
  ): string;
  /**
   * A stored value its field's type cannot hold, written as text, or null;
   * undefined for a type that holds them all. The cell shows it as an
   * error: one value must not stop the read of a whole page.
   */
  storedError?(
    ref: string,
    physical: PhysicalColumn,
    fieldType?: FieldType,
  ): string | undefined;
  /**
   * A stored number as a comparison reads it, for a type that can hold what
   * `storedError` says: what is not a number reads as null. A filter and a
   * sort compare this, so that a value keeps its place whatever a read of it
   * rounds.
   */
  storedNumber?(ref: string, physical: PhysicalColumn): string | undefined;
  /**
   * What the row carries for a float this engine would round on its way
   * out: the value `storedNumber` read, coded as `float-text.ts` says.
   */
  floatOutput?(stored: string, physical: PhysicalColumn): string | undefined;
  /** Whether a stored number reads without the zeros its type pads it with. */
  readsCanonical?(physical: PhysicalColumn): boolean;
  /**
   * How the first seal format read a column (ADR 0118): a row sealed then is
   * compared by this reading until it is sealed again.
   */
  firstSeal?: Pick<SqlDialect, "readColumn" | "storedError" | "storedNumber">;
  /**
   * How the second seal format read a column, where it differs (ADR 0187):
   * a row sealed then is compared by this reading until it is sealed again.
   */
  secondSeal?: Pick<SqlDialect, "readColumn">;
  /**
   * A number as a sum or a mean takes it, where the engine would keep the
   * column's own type and overflow or drop the fraction.
   */
  summed?(sql: string, physical: PhysicalColumn): string;
  /**
   * Whether the engine works out every row of a subquery whose columns hold
   * one of their own (a link, a lookup) before it keeps a page of them.
   */
  readsWholeBeforePaging?: boolean;
  /** Whether the engine holds this column as a large object it cannot compare. */
  holdsLargeObject?(physical: PhysicalColumn): boolean;
  /** A text as a large object, for a CASE with one among its results. */
  largeText?(sql: string): string;
  /** Two texts compared where one is a large object. */
  compareLarge?(a: string, symbol: string, b: string): string;
  /**
   * Whether the engine holds this column in a second character set, which
   * a CASE refuses beside a text of the first among its results.
   */
  holdsNational?(physical: PhysicalColumn): boolean;
  /** A text in that second character set, for such a CASE. */
  nationalText?(sql: string): string;
  /**
   * The condition that a text is longer than a text of that second
   * character set holds, where the engine raises on it. Used as
   * `joinTooLong` is: the result is blank on that row, and its cell says
   * why.
   */
  nationalTooLong?(sql: string): string;
  /**
   * Whose collation a text column's text holds where it is read: its own,
   * or the session's, for one read by a cast. Both as firmly: a join, a
   * choice or a replacement that puts the two together has none, and the
   * engine refuses to filter, sort or search it. Undefined for a text that
   * yields to either (a number's), and not given where no engine raises.
   */
  textCollation?(physical: PhysicalColumn): "column" | "session" | undefined;
  /** The same text, whose collation yields to a column's beside it. */
  yieldingText?(sql: string): string;
  /**
   * True when `readColumn` reads a date field's day out of a stored value
   * that midnight bounds compare as it is: a filter then compares the
   * column itself, and the engine can use its index.
   */
  comparesStoredDay?(fieldType: FieldType, physical: PhysicalColumn): boolean;
  /**
   * True when `readColumn` writes the stored value otherwise and in the same
   * order: a sort then reads the column itself, and the engine can use its
   * index. A clock read in a zone keeps its order but for an hour the zone
   * never had, on the day it goes forward.
   */
  ordersAsStored?(fieldType: FieldType, physical: PhysicalColumn): boolean;
  /**
   * The time of day a date field's stored value holds, as text, where
   * `comparesStoredDay` says it holds one: a seal keeps it (ADR 0184).
   */
  storedTimeText?(stored: string, physical: PhysicalColumn): string;
  /**
   * A client table's id from its key columns: text that gives each key's
   * value back whole, so that the id names its row and no other.
   */
  keyId(columns: readonly KeyColumn[]): string;
  /**
   * A row's id for a table or view without a key: the digest of its
   * source's secret and of the digest of its content, lowercase
   * hexadecimal. `bound` is a placeholder for that secret (32 hexadecimal
   * digits, checked by the caller): the statement's text never holds it.
   * With no column left to read, every row has the same id, as rows alike do.
   */
  contentId(alias: string, columns: readonly string[], bound: string): string;
  /** A key, or a key column of the declared `type`, as text. */
  keyText(sql: string, type?: string): string;
  /** ` LIMIT … OFFSET …`, two whole numbers the engine checked. */
  limitOffset(limit: number, offset: number, bind: Bind): string;
  /**
   * Counts per group prefix over `source`, a select of keys `k0…`: one
   * query, with `depth` (how many keys) and `count`. With `starts`, the
   * source also holds `rn`, each row's place in the read's order from 1:
   * every group then says where its rows begin (`start`, from 0) and how
   * far they reach (`span`), in the order they come.
   */
  groupCounts(input: {
    keys: number;
    source: string;
    limit: number;
    starts: boolean;
    bind: Bind;
  }): string;
  /**
   * One row per group over `source`, a select of keys `k0…` and of what
   * `figures` reads (as `q`): the keys, then the figures.
   */
  groupedRows(input: { keys: number; source: string; figures: string }): string;
  /** A group's key as `row` takes it: its value in JSON. */
  groupKeyValue(sql: string): string;
  /**
   * A list's key as a reader reads it: its items, or the names of its links,
   * joined by `, `. Absent where the engine keeps no list of its own.
   */
  groupLabel?(key: string): string;
  /**
   * The place of a number in equal bins, from 0 to `bins - 1`: how many
   * times `width` fits between `lo`, the least value, and it. A number
   * below `lo` counts in the first bin and one past the last in the last,
   * so the greatest value, which sits on the last line, is in the last.
   * `lo` and `width` are numbers of the engine (`numberParam`).
   */
  histogramBucket(
    value: string,
    lo: string,
    width: string,
    bins: number,
  ): string;
  /** An exact number as its text, scale and all: `14.50`. */
  exactText(sql: string): string;
  /**
   * A floating-point figure as the text of the number it shows, where
   * `exactText` would keep a few of its digits.
   */
  floatFigure?(sql: string): string;
  /**
   * The median of a column of `source` (a FROM item and its WHERE): the
   * middle value, or the mean of the two middle ones, exact.
   */
  median(sql: string, source: string): string;
  /** The sample standard deviation. */
  stddev(sql: string): string;
  /** The sample variance. */
  variance(sql: string): string;
  /** The population standard deviation. */
  stddevPop(sql: string): string;
  /** The population variance. */
  variancePop(sql: string): string;
  /* Formulas (ADR 0005): TableurDB's semantics, reproduced exactly. */
  /** A bound decimal literal: exact, at its own scale where it matters. */
  numberLiteral(placeholder: string, value: string): string;
  /** A computed number as canonical text: `14.50` reads `14.5`. */
  computedText(sql: string): string;
  /** `a / b`, rounded to 20 decimal places; null when `b` is zero. */
  divide(a: string, b: string): string;
  /** Text read as a number, when it is one. */
  textToNumber(sql: string): string;
  /** Text read as an instant (ISO 8601), in the zone `tz` when it has none. */
  textToInstant(sql: string, tz: string, zone?: string): string;
  /**
   * Text shaped `YYYY-MM-DD`, `YYYY-MM-DD HH:MM`, or `YYYY-MM-DD HH:MM:SS`
   * as the instant it is in the zone `tz`; blank when it is not a real
   * date and time.
   */
  wallClockInstant(
    sql: string,
    tz: string,
    shape: WallClockShape,
    zone?: string,
  ): string;
  /**
   * Midnight of a date in the zone `tz`, as an instant. `away`: the date is
   * known to be on neither end of the calendar, where a zone could pass it.
   */
  dateToInstant(sql: string, tz: string, zone?: string, away?: boolean): string;
  /** An instant as the wall clock of the zone `tz`. */
  localTimestamp(sql: string, tz: string, zone?: string): string;
  /** A date as a timestamp at midnight. */
  dateTimestamp(sql: string): string;
  /** Now, as an instant. */
  now(): string;
  /** A part of a wall-clock timestamp, as a number. */
  datePart(part: DatePart, sql: string): string;
  /** Whole months from `start` to `end`, two instants. */
  monthsBetween(end: string, start: string): string;
  /**
   * An instant or a date moved by a whole amount of a unit; a blank where
   * that leaves the years 1 to 9999. MySQL and MariaDB answer so by
   * themselves past the last; elsewhere the sum is asked for first
   * (`calendar.ts`).
   */
  addUnit(sql: string, amount: string, unit: TimeUnit, date: boolean): string;
  /** True when two wall-clock timestamps fall in the same unit. */
  sameUnit(a: string, b: string, unit: Exclude<TimeUnit, "week">): string;
  /** A wall-clock timestamp formatted by a `YYYY-MM-DD`-style pattern. */
  formatTimestamp(sql: string, pattern: string, bind: Bind): string;
  /** Texts joined, nulls skipped. */
  concatAll(parts: readonly string[]): string;
  /**
   * The condition that these texts, joined, are longer than the engine's
   * text holds, where it raises on such a join and stops the whole
   * statement for one row. Used by a read that guards its joins
   * (`EngineCatalog.guardedJoins`): the join is blank on that row, and its
   * cell says why. Absent where a text has no such bound.
   */
  joinTooLong?(parts: readonly string[]): string;
  /** Text without spaces at either end. */
  trim(sql: string): string;
  /** The position of `needle` in `haystack` from `start` (0 when absent). */
  locate(
    needle: string,
    haystack: string,
    start: string,
    foldCase: boolean,
  ): string;
  /** `text` with `length` characters from `start` replaced by `insert`. */
  overlay(text: string, insert: string, start: string, length: string): string;
  /** Two texts compared by code point, so the result is the same everywhere. */
  compareText(a: string, symbol: string, b: string): string;
  /** A number rounded to a whole number, as an integer. */
  toInt(sql: string): string;
  /** A number bounded to `[low, high]`, a blank read as 0. */
  clamp(sql: string, low: number, high: number): string;
  /** `a` modulo `b`, with the sign of `a`; blank when `b` is zero. */
  mod(a: string, b: string): string;
  /** The smallest whole number at or above a number. */
  ceil(sql: string): string;
  /** The natural logarithm. */
  ln(sql: string): string;
  /** EXP and POWER stop past e to this power: their result is blank. */
  readonly expCeiling: number;
  /** A text's length in characters, spaces at its end included. */
  textLength(sql: string): string;
  /** True when a text has a character; unknown when it is blank. */
  textFilled(sql: string): string;
  /** A text repeated `count` times. */
  repeat(sql: string, count: string): string;
  /** Whether a text repeated `count` times is past what a text holds, where it would be cut. */
  repeatTooLong?(sql: string, count: string): string;
  /** Every `search` in `text` replaced, matching case and accents exactly. */
  replaceText(text: string, search: string, replacement: string): string;
  /** A number cut to `digits` decimal places (negative cuts left of the point). */
  truncate(sql: string, digits: string): string;
  /** The logarithm of `sql` in `base`. */
  log(base: string, sql: string): string;
  /**
   * `base` to the power `exponent`, in floating point but on PostgreSQL,
   * where a whole exponent's power is exact.
   */
  power(base: string, exponent: string): string;
  /**
   * A floating-point result (SQRT, EXP, LN, LOG, POWER) as the engine's
   * exact number, so what follows it computes exactly again.
   */
  fromFloat(sql: string): string;
  /** A number rounded away from zero to `digits` decimal places. */
  roundUp(sql: string, digits: string): string;
  /* Lists: lookups, and link labels a formula reads. */
  /** The values of `element` over `from … where …`, in order, as a list. */
  listAgg(input: ListInput & { kind: ScalarKind }): string;
  /** The same values as text joined by `separator`, blanks left out. */
  joinAgg(input: ListInput & { separator: string }): string;
  /** An empty list of a kind. */
  emptyList(kind: ScalarKind): string;
  /** The number of values in a list. */
  listLength(sql: string): string;
  /** True when a list holds a text that matches a pattern. */
  listTextLike(sql: string, pattern: string): string;
  /** True when a list holds any, all, none, or exactly the listed texts. */
  listHas(
    sql: string,
    test: "any" | "all" | "none" | "exactly",
    items: readonly string[],
    bind: Bind,
  ): string;
  /** A list as text to sort by. */
  listSortText(sql: string): string;
  /**
   * A list's values joined by `separator` in order, blanks left out:
   * `text` reads each value as `alias.v`.
   */
  listJoin(
    list: string,
    alias: string,
    text: string,
    separator: string,
  ): string;
  /** An instant as a list holds it (JSON text elsewhere than PostgreSQL). */
  listInstant(sql: string): string;
  /** A list without repeated values, each where it first appears. */
  listUnique(list: string, kind: ScalarKind): string;
  /** A list without its blank values. */
  listCompact(list: string, kind: ScalarKind): string;
  /** The sum of a list of numbers. */
  listSum(list: string): string;
  /** ENCODE_URL_COMPONENT: `A-Za-z0-9_.~-` kept, the rest as %-encoded UTF-8. */
  encodeUrl(sql: string): string;
  /** A text's UTF-8 bytes hashed, as lower-case hex. */
  hashHex(sql: string, algorithm: HashAlgorithm): string;
  /**
   * A formula error's message, never NULL even when empty (ADR 0036): NULL
   * means no error. `sql` is the message, or undefined for none.
   */
  errorMessage(sql: string | undefined): string;
  /** A message `errorMessage` made, as the JSON the row carries. */
  errorJson(sql: string): string;
  /** A text from character `start` (1-based) to its end. */
  textFrom(sql: string, start: string): string;
  /** The first `count` characters of a text (`count` at least 0). */
  textLeft(sql: string, count: string): string;
  /** The last `count` characters of a text (`count` at least 0). */
  textRight(sql: string, count: string): string;
  /** `length` characters from character `start` (1-based). */
  textSlice(sql: string, start: string, length: string): string;
  /**
   * The value at `path` in a JSON text: a scalar as text (a string
   * unquoted), an object or a list as its JSON, blank for JSON null, a
   * missing path, or text that is not JSON.
   */
  jsonExtract(sql: string, path: readonly JsonStep[], bind: Bind): string;
  /** Whether a text matches a portable pattern (`regex.ts`): a condition. */
  regexMatch(sql: string, regex: PortableRegex, bind: Bind): string;
  /** The first match of a pattern in a text; blank without one. */
  regexExtract(sql: string, regex: PortableRegex, bind: Bind): string;
  /**
   * Every match replaced: by parts written in the formula, or by a text
   * read as it is.
   */
  regexReplace(
    sql: string,
    regex: PortableRegex,
    replacement: readonly ReplacementPart[] | { sql: string },
    bind: Bind,
  ): string;
  /**
   * A join that repeats each row of a FROM once per value of `list`, a
   * list that row computes: `alias.i` its place, `alias.v` its value.
   */
  listItemsJoin(list: string, alias: string): string;
  /** A list's value, as `alias.v` reads it, back as the kind it was. */
  listValue(sql: string, kind: ScalarKind): string;
  /**
   * A list as a FROM item of a subquery, `alias.v` its values and `alias.i`
   * their places: it may read the outer row.
   */
  listFrom(list: string, alias: string): string;
  /** A list of one value. */
  listOne(sql: string, kind: ScalarKind): string;
  /**
   * A JSON object of texts, keys written out (column names); a null value
   * is left out or kept as null.
   */
  jsonObject(entries: ReadonlyArray<readonly [string, string]>): string;
  /**
   * A text cut at each delimiter, matched exactly: a list of texts. An
   * empty text has no parts; an empty delimiter leaves the text whole.
   */
  textSplit(text: string, delimiter: string): string;
  /** A list in order, blanks last, texts by code point; ties keep their places. */
  listSort(list: string, kind: ScalarKind, descending: boolean): string;
  /** A list's values from place `from` to place `to` (1-based, both kept). */
  listSlice(list: string, kind: ScalarKind, from: string, to: string): string;
  /** Lists of one kind, one after the other. */
  listConcat(lists: readonly string[], kind: ScalarKind): string;
  /**
   * Values named once, as a FROM item of one row that may read the outer
   * row: `alias.name` reads each, however often.
   */
  boundRow(values: readonly BoundValue[], alias: string): string;
  /** An aggregate over a list's values; `counta` counts the filled ones. */
  listAggregate(
    list: string,
    fn: "sum" | "count" | "counta" | "min" | "max",
    kind: ScalarKind,
  ): string;
  /**
   * A text value distinct by code point, for DISTINCT and its order;
   * `physical` is the client's column it is read from, if any.
   */
  exactTextKey(sql: string, physical?: PhysicalColumn): string;
  /** Throws when the engine cannot reproduce `what` exactly. */
  unavailable(what: string): never;
}

/** The rows a list aggregates, and their order. */
type ListInput = {
  element: string;
  from: string;
  where: string;
  order: readonly string[];
};

/** What a date is brought back to the first day of. */
export type DateSpan = "week" | "month" | "quarter" | "year";

export type DatePart =
  "year" | "month" | "day" | "hour" | "minute" | "second" | "dow" | "week";

export type TimeUnit =
  "year" | "month" | "week" | "day" | "hour" | "minute" | "second";

/** Binds a value and returns its placeholder. */
export type Bind = (value: unknown) => string;

export type HashAlgorithm = "md5" | "sha256" | "sha512";

/** Whether the server is at least `wanted`; true when its version is unknown. */
export function serverAtLeast(
  d: SqlDialect,
  wanted: readonly number[],
): boolean {
  const version = d.version;
  if (!version) return true;
  for (const [index, part] of wanted.entries()) {
    const have = version[index] ?? 0;
    if (have !== part) return have > part;
  }
  return true;
}

/** `16.4 (Debian 16.4-1)`, `8.4.3`, `11.4.4-MariaDB`, `16.0.4135.4` as numbers. */
export function parseServerVersion(
  text: string | null | undefined,
): number[] | undefined {
  const digits = /^\s*(\d+(?:\.\d+){0,2})/.exec(text ?? "")?.[1];
  return digits?.split(".").map(Number);
}

export type WallClockShape = "date" | "minute" | "second";

/** A value `boundRow` names: its SQL and its type. */
type BoundValue = {
  name: string;
  sql: string;
  type: "date" | "datetime(6)" | "int";
};

/** The values of `boundRow` as the columns of a one-row derived table. */
function boundSelect(values: readonly BoundValue[], alias: string): string {
  return `(select ${values.map((value) => `${value.sql} as ${value.name}`).join(", ")}) ${alias}`;
}

export type JsonKind =
  "text" | "number" | "boolean" | "date" | "datetime" | "json";

const unavailable = (what: string): never => {
  throw new AppError("function_unavailable", what);
};

/** PostgreSQL's names of the types a field holds natively. */
const SAME_TYPE: Record<string, string> = {
  text: "text",
  numeric: "numeric",
  boolean: "boolean",
  date: "date",
  timestamptz: "timestamp with time zone",
};

/** `numeric(12,2)` reads as `numeric`, `timestamp(3) with time zone` as `timestamp with time zone`. */
/** The spatial types of MySQL and MariaDB, read as their text. */
const MYSQL_SPATIAL: ReadonlySet<string> = new Set([
  "geometry",
  "point",
  "linestring",
  "polygon",
  "multipoint",
  "multilinestring",
  "multipolygon",
  "geometrycollection",
  "geomcollection",
]);

function typeName(type: string): string {
  return withoutGroups(type.toLowerCase()).replace(/\s+/g, " ").trim();
}

function zoneLiteral(zone: string): string {
  if (!isTimeZone(zone)) throw new AppError("invalid_input");
  return `'${currentZone(zone)}'`;
}

/** What ENCODE_URL_COMPONENT leaves as it is; the rest is %-encoded UTF-8. */
const UNRESERVED =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.~-";

/**
 * MySQL and MariaDB: every UTF-8 byte as `%XX`, then the unreserved ones
 * back. A `%` only ever starts an encoded byte, so no replacement can
 * match across two of them.
 */
function mysqlEncodeUrl(name: "mysql" | "mariadb", sql: string): string {
  const reference = name === "mysql" ? "$1" : "\\1";
  let encoded = `regexp_replace(hex(convert(${sql} using utf8mb4)), '(..)', '%${reference}')`;
  for (const char of UNRESERVED) {
    const hex = char.charCodeAt(0).toString(16).toUpperCase();
    encoded = `replace(${encoded}, '%${hex}', '${char}')`;
  }
  return encoded;
}

const PG_SCALAR: Record<ScalarKind, string> = {
  number: "numeric",
  text: "text",
  boolean: "boolean",
  date: "date",
  datetime: "timestamptz",
};

/** A number field over one of PostgreSQL's two float types. */
function isPostgresFloat(
  fieldType: FieldType,
  physical: PhysicalColumn,
): boolean {
  const stored = typeName(physical.type);
  return (
    holdsOf(fieldType) === "number" &&
    (stored === "real" || stored === "double precision")
  );
}

function postgresNotFinite(ref: string): string {
  return `${ref} in ('Infinity'::float8, '-Infinity'::float8, 'NaN'::float8)`;
}

/** An instant kept without a zone: the source's says which one it is. */
function readInItsZone(
  fieldType: FieldType,
  physical: PhysicalColumn,
): boolean {
  return (
    physicalSqlType(fieldType) === "timestamptz" &&
    typeName(physical.type) === "timestamp without time zone"
  );
}

/** A client column as the first seal format read it (ADR 0118). */
function firstPostgresRead(
  ref: string,
  fieldType: FieldType,
  physical: PhysicalColumn,
): string {
  if (!isWritableType(fieldType)) return ref;
  // A document is read as its text, as a table of TableurDB's own is.
  if (holdsOf(fieldType) === "document") return `(${ref})::text`;
  const wanted = physicalSqlType(fieldType);
  const stored = typeName(physical.type);
  if (stored === wanted || stored === SAME_TYPE[wanted]) return ref;
  if (readInItsZone(fieldType, physical)) {
    return `(${ref} at time zone ${zoneLiteral(physical.zone)})`;
  }
  return `(${ref})::${wanted}`;
}

export const POSTGRES: SqlDialect = {
  name: "postgres",
  boolLiteral: (value) => (value ? "true" : "false"),
  cond: (sql) => sql,
  boolValue: (condition) => condition,
  truth: (condition) => `coalesce(${condition}, false)`,
  bitOf: (sql) => `(${sql} = 1)`,
  zone: currentZone,
  nullOf: (kind) => `null::${PG_SCALAR[kind]}`,
  numberParam: (placeholder) => `${placeholder}::numeric`,
  textParam: (placeholder) => `${placeholder}::text`,
  intParam: (placeholder) => `${placeholder}::int`,
  count: (sql) => `${sql}::int`,
  numberText: (sql) => `trim_scale(${sql})::text`,
  dateText: (sql) => `to_char(${sql}, 'YYYY-MM-DD')`,
  localDatetimeText: (sql, tz) =>
    `to_char(${sql} at time zone ${tz}, 'YYYY-MM-DD HH24:MI')`,
  localDate: (sql, tz) => `(${sql} at time zone ${tz})::date`,
  today: (tz) => `(now() at time zone ${tz})::date`,
  addDays: (date, days) => `(${date} + ${days})`,
  addPeriod: (date, amount, unit) =>
    `(${date} ${amount < 0 ? "-" : "+"} interval '${String(Math.abs(amount))} ${unit}')::date`,
  startOf: (date, unit, shift = 0) =>
    unit === "week" && shift > 0
      ? weekFrom(
          date,
          `(date_trunc('week', ${date} + ${String(shift)})::date - ${String(shift)})`,
          shift,
          (day) => `date '${day}'`,
        )
      : `date_trunc('${unit}', ${date})::date`,
  daysBetween: (end, start) => `(${end} - ${start})`,
  secondsBetween: (end, start) => `extract(epoch from (${end} - ${start}))`,
  like: (sql, pattern) => `${sql} ilike ${pattern} escape '\\'`,
  search: {
    pattern: (word, bind) => bind(accentPattern(word)),
    finds: (sql, pattern) => `${sql} ~* ${pattern}`,
    list: (sql, pattern) => `array_to_string(${sql}, ' ') ~* ${pattern}`,
    links: (sql, pattern) =>
      `exists (select 1 from jsonb_array_elements(${sql}) e where e->>'label' ~* ${pattern})`,
  },
  textList: (items, bind) =>
    `array(select jsonb_array_elements_text(${bind(JSON.stringify(items))}::text::jsonb))`,
  inTexts: (sql, list) => `${sql} = any(${list})`,
  orderTerm: (sql, direction, emptyFirst) =>
    `${sql} ${direction} nulls ${emptyFirst ? "first" : "last"}`,
  optionPosition: (sql, list) => `array_position(${list}, ${sql})`,
  sortText: (sql) => `lower(${sql})`,
  countWhere: (condition) => `count(*) filter (where ${condition})`,
  json: (sql) => `to_jsonb(${sql})`,
  row: (entries) =>
    entries
      .map(([name, sql]) =>
        sql === `q."${name}"` ? sql : `${sql} as "${name}"`,
      )
      .join(", "),
  groupKey: (sql) => `to_jsonb(${sql})`,
  groupKeyOrder: (sql) => sql,
  groupNumbers: (sql) =>
    `array(select trim_scale(u.v) from unnest(${sql}) with ordinality u(v, i) order by u.i)`,
  emptyLinks: () => "'[]'::jsonb",
  linksAgg: ({ id, label, from, where, order }) =>
    `coalesce((select jsonb_agg(jsonb_build_object('id', ${id}, 'label', ${label}) order by ${order.join(", ")}) from ${from} where ${where}), '[]'::jsonb)`,
  linksLength: (sql) => `jsonb_array_length(${sql})`,
  firstLinkLabel: (sql) => `${sql}->0->>'label'`,
  linksLabelLike: (sql, pattern) =>
    `exists (select 1 from jsonb_array_elements(${sql}) e where e->>'label' ilike ${pattern} escape '\\')`,
  linksIdIn: (sql, list) =>
    `exists (select 1 from jsonb_array_elements(${sql}) e where e->>'id' = any(${list}))`,
  readColumn: (ref, fieldType, physical) => {
    if (isPostgresFloat(fieldType, physical)) {
      return `(case when ${postgresNotFinite(ref)} then null else ((${ref})::text)::numeric end)`;
    }
    const read = firstPostgresRead(ref, fieldType, physical);
    if (!readInItsZone(fieldType, physical)) return read;
    // A clock read in a zone may leave the years 1 to 9999, which no page
    // reads back: it stops at the end, as on the other engines. An infinite
    // one is in no zone and is read as it is.
    const { first, last } = zoneEnds(currentZone(physical.zone));
    const { early, late } = stopsAtTheEnds(-first, -last);
    const arms = [
      early
        ? `when ${ref} < timestamp '${early.before}' and isfinite(${ref}) then timestamptz '${early.at}+00' `
        : "",
      late
        ? `when ${ref} > timestamp '${late.after}' and isfinite(${ref}) then timestamptz '${late.at}+00' `
        : "",
    ].join("");
    return arms === "" ? read : `(case ${arms}else ${read} end)`;
  },
  ordersAsStored: (fieldType, physical) => {
    const stored = typeName(physical.type);
    return holdsOf(fieldType) === "instant"
      ? stored === "timestamp without time zone"
      : holdsOf(fieldType) === "number" &&
          ["smallint", "integer", "bigint"].includes(stored);
  },
  // Infinity and NaN are no number a field holds, and PostgreSQL 13 cannot
  // cast the first to numeric at all: one value must not stop the page.
  storedError: (ref, physical, fieldType) =>
    fieldType && isPostgresFloat(fieldType, physical)
      ? `(case when ${postgresNotFinite(ref)} then (${ref})::text end)`
      : undefined,
  firstSeal: {
    readColumn: firstPostgresRead,
    storedError: undefined,
    storedNumber: undefined,
  },
  keyId: (columns) =>
    columns.length === 1
      ? `(${columns[0]?.sql ?? ""})::text`
      : `jsonb_build_array(${columns.map((column) => column.sql).join(", ")})::text`,
  contentId: (alias, _columns, bound) =>
    `md5(${bound} || md5(row_to_json(${alias})::text))`,
  keyText: (sql) => `${sql}::text`,
  limitOffset: (limit, offset, bind) =>
    ` limit ${bind(limit)} offset ${bind(offset)}`,
  groupCounts: ({ keys, source, limit, starts, bind }) => {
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
    const placed = starts
      ? `, (min("rn") - 1)::int as "start", (max("rn") - min("rn") + 1)::int as "span"`
      : "";
    const order = starts ? ` order by "start", "depth"` : "";
    return `select ${names.join(", ")}, (${depth})::int as "depth", count(*)::int as "count"${placed} from (${source}) g group by grouping sets (${sets.join(", ")})${order} limit ${bind(limit)}`;
  },
  groupedRows: groupedByKeys,
  groupKeyValue: (sql) => sql,
  // A number as the page reads it: 10.50 is 10.5 there.
  groupLabel: (key) =>
    `(select string_agg(coalesce(e.v ->> 'label', case when jsonb_typeof(e.v) = 'number' then trim_scale((e.v #>> '{}')::numeric)::text else e.v #>> '{}' end, ''), ', ' order by e.i) from jsonb_array_elements(${key}) with ordinality e(v, i))`,
  histogramBucket: (value, lo, width, bins) =>
    `least(${String(bins - 1)}, greatest(0, floor(((${value}) - ${lo}) / ${width})::int))`,
  exactText: (sql) => `(${sql})::text`,
  median: exactMedian,
  stddev: (sql) => `stddev_samp(${sql})`,
  variance: (sql) => `var_samp(${sql})`,
  stddevPop: (sql) => `stddev_pop(${sql})`,
  variancePop: (sql) => `var_pop(${sql})`,
  numberLiteral: (placeholder) => `${placeholder}::numeric`,
  computedText: (sql) => `trim_scale(${sql})::text`,
  // Rounded once: `/` would round the quotient at a scale of its own
  // first, and a 21st decimal of 4 could become a 5. `div` truncates
  // exactly, and 21 decimals truncated round to 20 as the whole quotient
  // does.
  divide: (a, b) =>
    `round(div((${a}) * 1000000000000000000000, nullif(${b}, 0)) * 0.000000000000000000001, 20)`,
  textToNumber: (sql) =>
    `(case when ${sql} ~ ${NUMERIC_TEXT} then trim(${sql})::numeric end)`,
  textToInstant: postgresIsoInstant,
  wallClockInstant: (sql, tz) => postgresIsoInstant(sql, tz),
  dateToInstant: (sql, tz) => `(${sql}::timestamp at time zone ${tz})`,
  localTimestamp: (sql, tz) => `(${sql} at time zone ${tz})`,
  dateTimestamp: (sql) => `${sql}::timestamp`,
  now: () => "now()",
  datePart: (part, sql) => `extract(${part} from ${sql})::numeric`,
  monthsBetween: (end, start) => {
    const age = `age(${end}, ${start})`;
    return `(extract(year from ${age}) * 12 + extract(month from ${age}))`;
  },
  addUnit: (sql, amount, unit, date) => {
    const stays = staysInCalendar(
      {
        year: `extract(year from ${sql})`,
        month: `extract(month from ${sql})`,
        seconds: `floor(extract(epoch from ${sql})) + 62135596800`,
      },
      `${amount}::bigint`,
      unit,
    );
    const interval = `make_interval(${unit === "minute" ? "mins" : unit === "second" ? "secs" : `${unit}s`} => ${amount})`;
    const sum = date
      ? `(${sql} + ${interval})::date`
      : `(${sql} + ${interval})`;
    return `(case when ${stays} then ${sum} end)`;
  },
  sameUnit: (a, b, unit) =>
    `(date_trunc('${unit}', ${a}) = date_trunc('${unit}', ${b}))`,
  formatTimestamp: (sql, pattern, bind) =>
    `to_char(${sql}, ${bind(toCharPattern(pattern))}::text)`,
  concatAll: (parts) => `concat(${parts.join(", ")})`,
  trim: (sql) => `btrim(${sql})`,
  locate: (needle, haystack, start) =>
    `coalesce(nullif(strpos(substr(${haystack}, ${start}), ${needle}), 0) + ${start} - 1, 0)`,
  overlay: (text, insert, start, length) =>
    `overlay(${text} placing ${insert} from ${start} for ${length})`,
  compareText: (a, symbol, b) =>
    `(${a} collate "C" ${symbol} ${b} collate "C")`,
  toInt: (sql) => `${sql}::int`,
  clamp: (sql, low, high) =>
    `least(greatest(coalesce(${sql}, 0), ${String(low)}), ${String(high)})`,
  mod: (a, b) => `mod(${a}, nullif(${b}, 0))`,
  ceil: (sql) => `ceil(${sql})`,
  ln: (sql) => `ln(${sql})`,
  expCeiling: 700,
  textLength: (sql) => `char_length(${sql})`,
  textFilled: (sql) => `(${sql} <> '')`,
  repeat: (sql, count) => `repeat(${sql}, ${count})`,
  replaceText: (text, search, replacement) =>
    `replace(${text}, ${search}, ${replacement})`,
  truncate: (sql, digits) => `trunc(${sql}, ${digits})`,
  log: (base, sql) => `log(${base}, ${sql})`,
  // A whole exponent of none or more is multiplied out exactly: the base is
  // taken at the scale its power has (its own times the exponent, up to a
  // thousand digits), where PostgreSQL would round it to about sixteen
  // significant digits. Any other power is the engine's.
  power: (base, exponent) => {
    const a = `${base}::numeric`;
    const b = `${exponent}::numeric`;
    return `(case when ${b} >= 0 and ${b} = trunc(${b}) and scale(${a}) * ${b} <= 1000 then trim_scale(power(round(${a}, (scale(${a}) * ${b})::int), ${b})) else power(${base}, ${exponent}) end)`;
  },
  fromFloat: (sql) => sql,
  roundUp: (sql, digits) =>
    `(sign(${sql}) * ceil(abs(${sql}) * power(10::numeric, ${digits})) / power(10::numeric, ${digits}))`,
  listAgg: ({ element, from, where, order }) =>
    `array(select ${element} from ${from} where ${where} order by ${order.join(", ")})`,
  joinAgg: ({ element, separator, from, where, order }) =>
    `(select string_agg(${element}, ${separator} order by ${order.join(", ")}) from ${from} where ${where})`,
  emptyList: (kind) => `array[]::${PG_SCALAR[kind]}[]`,
  listLength: (sql) => `cardinality(${sql})`,
  listTextLike: (sql, pattern) =>
    `exists (select 1 from unnest(${sql}) v where v ilike ${pattern} escape '\\')`,
  listHas: (sql, test, items, bind) => {
    const list = `array(select jsonb_array_elements_text(${bind(JSON.stringify(items))}::text::jsonb))`;
    switch (test) {
      case "any":
        return `coalesce(${sql} && ${list}, false)`;
      case "all":
        return `coalesce(${sql} @> ${list}, false)`;
      case "none":
        return `(not coalesce(${sql} && ${list}, false))`;
      case "exactly":
        return `coalesce(${sql} @> ${list} and ${sql} <@ ${list}, false)`;
    }
  },
  // An emptied list sorts with the cell never filled, and so does one of blanks.
  listSortText: (sql) =>
    `nullif(lower(array_to_string(array_remove(${sql}::text[], ''), ',')), '')`,
  listJoin: (list, alias, text, separator) =>
    `(select string_agg(${text}, ${separator} order by ${alias}.i) from unnest(${list}) with ordinality ${alias}(v, i))`,
  listInstant: (sql) => sql,
  listUnique: (list) =>
    `array(select u.v from unnest(${list}) with ordinality u(v, i) group by u.v order by min(u.i))`,
  listCompact: (list) =>
    `array(select u.v from unnest(${list}) with ordinality u(v, i) where u.v is not null and u.v::text <> '' order by u.i)`,
  listSum: (list) => `(select sum(v) from unnest(${list}) v)`,
  listItemsJoin: (list, alias) =>
    `cross join lateral unnest(${list}) with ordinality ${alias}(v, i)`,
  listValue: (sql) => sql,
  listFrom: (list, alias) => `unnest(${list}) with ordinality ${alias}(v, i)`,
  listOne: (sql, kind) => `array[${sql}]::${PG_SCALAR[kind]}[]`,
  boundRow: boundSelect,
  // A call takes 100 arguments, two an entry: a wide table takes several.
  jsonObject: (entries) => {
    const parts: string[] = [];
    for (let start = 0; start < entries.length; start += 40) {
      const part = entries
        .slice(start, start + 40)
        .map(([key, sql]) => `'${key}', ${sql}`);
      parts.push(`jsonb_build_object(${part.join(", ")})`);
    }
    return `jsonb_strip_nulls(${parts.join(" || ") || "'{}'::jsonb"})`;
  },
  textSplit: (text, delimiter) =>
    `string_to_array(${text}, coalesce(${delimiter}, ''))`,
  // An empty text is a blank, last as a null is, whichever way.
  listSort: (list, kind, descending) =>
    `array(select u.v from unnest(${list}) with ordinality u(v, i) order by ${kind === "text" ? `nullif(u.v, '') collate "C"` : "u.v"} ${descending ? "desc" : "asc"} nulls last, u.i)`,
  listSlice: (list, _kind, from, to) =>
    `array(select u.v from unnest(${list}) with ordinality u(v, i) where u.i >= ${from} and u.i <= ${to} order by u.i)`,
  listConcat: (lists) => `(${lists.join(" || ")})`,
  listAggregate: (list, fn) =>
    fn === "counta"
      ? `(select count(*) from unnest(${list}) v where v is not null and v::text <> '')`
      : `(select ${fn}(v) from unnest(${list}) v)`,
  encodeUrl: (sql) =>
    `(select string_agg(case when c ~ '^[A-Za-z0-9_.~-]$' then c else upper(regexp_replace(encode(convert_to(c, 'UTF8'), 'hex'), '(..)', '%\\1', 'g')) end, '' order by i) from regexp_split_to_table(${sql}, '') with ordinality as x(c, i))`,
  hashHex: (sql, algorithm) =>
    algorithm === "md5"
      ? `md5(convert_to(${sql}, 'UTF8'))`
      : `encode(${algorithm}(convert_to(${sql}, 'UTF8')), 'hex')`,
  textFrom: (sql, start) => `substr(${sql}, ${start})`,
  errorMessage: (sql) => (sql === undefined ? "''" : `coalesce(${sql}, '')`),
  errorJson: (sql) => sql,
  textLeft: (sql, count) => `left(${sql}, ${count})`,
  textRight: (sql, count) => `right(${sql}, ${count})`,
  textSlice: (sql, start, length) => `substring(${sql}, ${start}, ${length})`,
  // An ARE takes its case option first. The whole match is the first
  // group of the pattern wrapped in one more.
  regexMatch: (sql, regex, bind) =>
    `(${sql} ~ ${bind(`${regex.caseless ? "(?i)" : ""}${regex.pattern}`)}::text)`,
  regexExtract: (sql, regex, bind) =>
    `(regexp_match(${sql}, ${bind(`${regex.caseless ? "(?i)" : ""}(${regex.pattern})`)}::text))[1]`,
  regexReplace: (sql, regex, replacement, bind) => {
    const pattern = `${regex.caseless ? "(?i)" : ""}${regex.pattern}`;
    const written =
      "sql" in replacement
        ? `replace(${replacement.sql}, '\\', '\\\\')`
        : `${bind(
            replacement
              .map((part) =>
                "text" in part
                  ? part.text.replace(/\\/g, "\\\\")
                  : part.group === 0
                    ? "\\&"
                    : `\\${String(part.group)}`,
              )
              .join(""),
          )}::text`;
    return `regexp_replace(${sql}, ${bind(pattern)}::text, ${written}, 'g')`;
  },
  // Text that is not JSON becomes null before the cast, which a planner
  // folding a constant then never sees. Strict mode reads only the path
  // written; a mismatch is blank (silent).
  jsonExtract: (sql, path, bind) =>
    `(jsonb_path_query_first((case when pg_input_is_valid(${sql}, 'jsonb') then ${sql} end)::jsonb, ${bind(`strict $${jsonSteps(path)}`)}::jsonpath, '{}', true) #>> '{}')`,
  exactTextKey: (sql) => `(${sql}) collate "C"`,
  unavailable,
};

/**
 * What MySQL and MariaDB sort a text by: its first 1,024 characters. Asked
 * for the whole of it, MySQL keeps each text whole in its sort buffer, and
 * refuses the page when some fifteen of them do not fit there.
 */
function mysqlSorted(sql: string): string {
  return `left(${sql}, 1024)`;
}

/**
 * The characters of a group's key that MySQL and MariaDB compare as they
 * are. Both may stop at 1,024 bytes of a value they sort (MariaDB's GROUP BY
 * with them): two keys that start alike past that would be one group, or
 * have their rows mixed. A longer key is told apart by its digest, 64
 * characters, which fits beside 240 of at most four bytes.
 */
const MYSQL_KEY_CHARS = 240;

/**
 * The order of a group's key on MySQL and MariaDB: its bytes. MySQL sorts
 * no JSON array, and a collation can call two texts equal that GROUP BY
 * keeps apart.
 */
function mysqlKeyOrder(sql: string): string {
  return `cast(concat(left(cast(${sql} as char), ${String(MYSQL_KEY_CHARS)}), sha2(${sql}, 256)) as binary)`;
}

/**
 * A key as MariaDB groups by it: its text, under the collation it is in. A
 * digest is a text of the connection's, which it refuses beside one of an
 * older character set (`latin1`); written from its bytes, it takes the key's.
 */
function mariadbGroup(sql: string): string {
  return `if(char_length(${sql}) > ${String(MYSQL_KEY_CHARS)}, hex(unhex(sha2(${sql}, 256))), ${sql})`;
}

/** A limit that leaves no row out: the engines have no word for it. */
const MYSQL_EVERY_ROW = "18446744073709551615";

/**
 * What a statement groups its keys by. MySQL compares them whole, as JSON,
 * and sorts no JSON array: `nested`, a ROLLUP of several levels would give a
 * group of the first in pieces, so each key goes by its bytes there.
 * MariaDB has them as text: a long one is grouped by its digest, and the
 * key itself is read beside it, null where ROLLUP rolled it up. The cast
 * gives it a collation, which a key made of links does not have.
 */
function mysqlGrouping(
  name: "mysql" | "mariadb",
  names: readonly string[],
  source: string,
  nested = false,
): { by: string[]; keys: string[]; source: string } {
  const mysql = name === "mysql";
  if (mysql && !nested) return { by: [...names], keys: [...names], source };
  const by = names.map((_, index) => `"g${String(index)}"`);
  const marks = names.map((key, index) => {
    const mark = mysql
      ? `if(char_length(cast(${key} as char)) > ${String(MYSQL_KEY_CHARS)}, sha2(${key}, 256), cast(${key} as binary))`
      : mariadbGroup(key);
    return `${mark} as ${by[index] ?? ""}`;
  });
  return {
    by,
    keys: names.map(
      (key, index) =>
        `(case when ${by[index] ?? ""} is not null then ${mysql ? `any_value(${key})` : `min(cast(${key} as char))`} end) as ${key}`,
    ),
    // With a limit the engine keeps the rows apart, each key computed once.
    // It would write the key in place of each of its names otherwise, and
    // read a list of links as many times.
    source: `select s.*, ${marks.join(", ")} from (${source} limit ${MYSQL_EVERY_ROW}) s`,
  };
}

/** MySQL's and MariaDB's text of a number: `12.50` reads `12.5`, `3.0` reads `3`. */
function mysqlNumberText(sql: string): string {
  // Not a cast: its text would hold the connection's collation as firmly
  // as a column holds its own, and joined to a text field (`{name} &
  // {amount}`) the two have none, which the engine refuses to compare.
  const text = `concat(${sql})`;
  return `(case when locate('.', ${text}) > 0 and locate('e', lower(${text})) = 0 then trim(trailing '.' from trim(trailing '0' from ${text})) else ${text} end)`;
}

const FORMAT_TOKENS: Array<[string, string]> = [
  ["YYYY", "YYYY"],
  ["YY", "YY"],
  ["MMMM", "FMMonth"],
  ["MMM", "Mon"],
  ["MM", "MM"],
  ["M", "FMMM"],
  ["DD", "DD"],
  ["D", "FMDD"],
  ["dddd", "FMDay"],
  ["ddd", "Dy"],
  ["HH", "HH24"],
  ["H", "FMHH24"],
  ["hh", "HH12"],
  ["h", "FMHH12"],
  ["mm", "MI"],
  ["ss", "SS"],
  ["A", "AM"],
  ["a", "am"],
];

/** Maps a `YYYY-MM-DD HH:mm` style pattern to a `to_char` pattern. */
export function toCharPattern(pattern: string): string {
  if (pattern.length === 0 || pattern.length > 64) {
    throw new AppError("invalid_formula");
  }
  let index = 0;
  let output = "";
  let literal = "";
  const flush = (): void => {
    if (literal) {
      output += `"${literal.replace(/"/g, "")}"`;
      literal = "";
    }
  };
  while (index < pattern.length) {
    const match = FORMAT_TOKENS.find(([token]) =>
      pattern.startsWith(token, index),
    );
    if (match) {
      flush();
      output += match[1];
      index += match[0].length;
      continue;
    }
    const char = pattern[index] ?? "";
    if (/[\s:/.,-]/.test(char)) {
      flush();
      output += char;
    } else {
      literal += char;
    }
    index += 1;
  }
  flush();
  return output;
}

/** A number as text: optional sign, digits, a point, an exponent. */
const NUMERIC_TEXT = `'^\\s*[-+]?(\\d+\\.?\\d*|\\.\\d+)([eE][-+]?\\d{1,4})?\\s*$'`;
const MYSQL_NUMERIC_TEXT = `'(?-i)^[[:space:]]*[-+]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][-+]?[0-9]{1,4})?[[:space:]]*$'`;

/** `YYYY-MM-DD`, then `T` or a space and `HH:MM[:SS[.ffffff]]`, then a zone. */
const ISO_DATETIME = `'^(\\d{4})-(\\d{2})-(\\d{2})(?:[T ](\\d{2}):(\\d{2})(?::(\\d{2})(\\.\\d{1,6})?)?)?\\s*(Z|([+-])(\\d{2})(?::?(\\d{2}))?)?$'`;

/**
 * Text read as an instant (ADR 0005), by TableurDB's grammar: ISO 8601, a
 * date, then optionally a time and a zone (`Z`, `±HH`, `±HH:MM`,
 * `±HHMM`). Text without a zone is in the zone `tz`. Anything else, a day
 * that does not exist included, is blank. Every cast reads digits the
 * pattern matched, and a nested case checks the date before building it.
 */
function postgresIsoInstant(text: string, tz: string): string {
  const int = (group: number) => `g[${String(group)}]::int`;
  const clock = (group: number) => `coalesce(${int(group)}, 0)`;
  const local = `make_timestamp(${int(1)}, ${int(2)}, ${int(3)}, ${clock(4)}, ${clock(5)}, ${clock(6)} + coalesce(('0' || g[7])::numeric, 0))`;
  const offset = `(case when g[9] = '-' then -1 else 1 end) * make_interval(hours => ${clock(10)}, mins => ${clock(11)})`;
  const valid = [
    `${int(3)} between 1 and extract(day from (make_date(${int(1)}, ${int(2)}, 1) + interval '1 month' - interval '1 day'))`,
    `${clock(4)} <= 23`,
    `${clock(5)} <= 59`,
    `${clock(6)} <= 59`,
    `${clock(10)} <= 23`,
    `${clock(11)} <= 59`,
  ].join(" and ");
  return `(select case when ${int(1)} >= 1 and ${int(2)} between 1 and 12 then case when ${valid} then case when g[8] is null then ${local} at time zone ${tz} else (${local} - ${offset}) at time zone 'UTC' end end end from (select regexp_match(btrim(${text}), ${ISO_DATETIME}) as g) p)`;
}

/** The same grammar on MySQL and MariaDB, whose patterns capture nothing. */
const MYSQL_ISO = `'(?-i)^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?)?[[:space:]]*(Z|[+-][0-9]{2}(:?[0-9]{2})?)?$'`;

/**
 * A value named once and read many times, as a FROM item: `alias.column`.
 * MySQL reads it from a derived table; MariaDB's cannot see the outer
 * query, so it comes through JSON_TABLE, which can.
 */
function mysqlBound(
  name: "mysql" | "mariadb",
  sql: string,
  type: "double" | "longtext" | "datetime(6)",
  alias: string,
): string {
  return name === "mysql"
    ? `(select ${sql} as v) ${alias}`
    : `json_table(json_array(${sql}), '$[*]' columns (v ${type} path '$')) ${alias}`;
}

/** A column (`r."name"`, `z.v`), a bound value, or a literal. */
const MYSQL_ATOM = String.raw`(?:\w+\.)?(?:"(?:[^"]|"")+"|\w+)|\$\d+|'(?:[^']|'')*'`;

/**
 * A value as cheap to name again as to read: an atom, or a cast of one.
 * MariaDB holds some 2 MB for each subquery a statement names, and next to
 * nothing for a column named again: a page that bound each date it read
 * in a zone took twice the memory it takes with them written in place.
 */
const MYSQL_PLAIN = new RegExp(
  String.raw`^(?:${MYSQL_ATOM}|cast\((?:${MYSQL_ATOM}) as [a-z]+(?:\(\d+\))?\))$`,
);

/** `sql` as a `datetime(6)`, as JSON_TABLE would read it. */
function mysqlDatetime(sql: string): string {
  return sql.endsWith(" as datetime(6))") ? sql : `cast(${sql} as datetime(6))`;
}

/**
 * Where a clock stops, its zone taking it out of the years 1 to 9999: MariaDB
 * answers nothing there, and MySQL nothing or a day of the year 0. A zone's
 * offset at either end is one number.
 */
function mysqlStops(history: ZoneHistory, direction: "toUtc" | "fromUtc") {
  const last = history.shifts.at(-1)?.offset ?? history.first;
  const sign = direction === "toUtc" ? -1 : 1;
  const stops = stopsAtTheEnds(sign * history.first, sign * last);
  return (value: string) =>
    stopArms(stops, value, (instant) => `cast('${instant}' as datetime(6))`);
}

/**
 * `sql`, a wall clock of the zone `tz` (`toUtc`) or an instant in UTC
 * (`fromUtc`), read on the other side. CONVERT_TZ converts inside the span
 * it converts on every version; outside it, where it would leave the value
 * as it is, the zone's offsets come from its history (ADR 0187). Without
 * the zone's name, CONVERT_TZ alone.
 */
function mysqlZoned(
  name: "mysql" | "mariadb",
  sql: string,
  tz: string,
  zone: string | undefined,
  direction: "toUtc" | "fromUtc",
): string {
  const converted = (value: string) => {
    const through = (named: string) =>
      direction === "toUtc"
        ? `convert_tz(${value}, ${named}, '+00:00')`
        : `convert_tz(${value}, '+00:00', ${named})`;
    return zone === undefined ? through(tz) : throughZone(zone, through, tz);
  };
  const history = zone === undefined ? undefined : zoneHistory(zone);
  if (!history) return converted(sql);
  const shifted = (value: string) => {
    // The offset after the last shift the value has reached: INTERVAL
    // finds it among the shifts, in whole seconds since the history's
    // origin, by halves, and ELT takes the offset that follows. MariaDB
    // pays for every number a statement names (a condition a shift took
    // some 70 KB to compile): a zone's offsets, eight at most, are named
    // once, and each shift's is a digit of a text.
    let before = history.first;
    const bounds: string[] = [];
    const offsets = [String(before)];
    for (const shift of history.shifts) {
      // A wall clock leaves the offset before where the shift's instant
      // reads in it.
      const until = direction === "toUtc" ? shift.at + before * 1000 : shift.at;
      bounds.push(String(historySeconds(until)));
      offsets.push(String(shift.offset));
      before = shift.offset;
    }
    const seconds = `timestampdiff(second, '${HISTORY_ORIGIN}', ${value})`;
    const found = `interval(${seconds}, ${bounds.join(", ")}) + 1`;
    const kinds = [...new Set(offsets)];
    // `ascii(…) - 47` reads a digit without a conversion a strict write
    // would refuse, and a value that is null finds no offset.
    const offset =
      bounds.length === 0
        ? String(before)
        : kinds.length <= 10
          ? `elt(ascii(substr('${offsets.map((kind) => String(kinds.indexOf(kind))).join("")}', ${found}, 1)) - 47, ${kinds.join(", ")})`
          : `elt(${found}, ${offsets.join(", ")})`;
    return `${direction === "toUtc" ? "date_sub" : "date_add"}(${value}, interval ${offset} second)`;
  };
  const stops = mysqlStops(history, direction);
  const read = (value: string) =>
    `(case when ${value} >= '${CONVERTED_SPAN.from}' and ${value} < '${CONVERTED_SPAN.until}' then ${converted(value)} ${stops(value)}else ${shifted(value)} end)`;
  return MYSQL_PLAIN.test(sql)
    ? read(mysqlDatetime(sql))
    : `(select ${read("z.v")} from ${mysqlBound(name, sql, "datetime(6)", "z")})`;
}

/**
 * Text read as an instant, by the grammar of `postgresIsoInstant`. Parts
 * sit at fixed places once the pattern matched: the date at 1–10, the
 * time at 12–16, seconds at 18–19, a fraction after 20, then the zone.
 */
function mysqlIsoInstant(
  name: "mysql" | "mariadb",
  text: string,
  tz: string,
  named: string | undefined,
): string {
  const s = `p.v`;
  const part = (from: number, length: number) =>
    `cast(substr(${s}, ${String(from)}, ${String(length)}) as unsigned)`;
  const hasTime = `(length(${s}) >= 16 and substr(${s}, 11, 1) in ('T', ' ') and substr(${s}, 14, 1) = ':')`;
  const hasSeconds = `(${hasTime} and substr(${s}, 17, 1) = ':')`;
  const fraction = `(case when ${hasSeconds} and substr(${s}, 20, 1) = '.' then regexp_substr(substr(${s}, 20), '^[.][0-9]{1,6}') else '' end)`;
  const end = `(case when ${hasSeconds} then 20 + length(${fraction}) when ${hasTime} then 17 else 11 end)`;
  const zone = `trim(substr(${s}, ${end}))`;
  const hour = `(case when ${hasTime} then ${part(12, 2)} else 0 end)`;
  const minute = `(case when ${hasTime} then ${part(15, 2)} else 0 end)`;
  const second = `(case when ${hasSeconds} then ${part(18, 2)} else 0 end)`;
  const local = `cast(concat(substr(${s}, 1, 10), ' ', lpad(${hour}, 2, '0'), ':', lpad(${minute}, 2, '0'), ':', lpad(${second}, 2, '0'), ${fraction}) as datetime(6))`;
  const compact = `replace(${zone}, ':', '')`;
  // Minutes east of UTC: CONVERT_TZ leaves a value as it is outside its
  // span, even between two fixed offsets (ADR 0187).
  const minutes = `(case when ${zone} = 'Z' then 0 else (case when substr(${compact}, 1, 1) = '-' then -1 else 1 end) * (cast(substr(${compact}, 2, 2) as signed) * 60 + cast(if(length(${compact}) = 5, substr(${compact}, 4, 2), '0') as signed)) end)`;
  const valid = [
    `${part(1, 4)} >= 1000`,
    `${part(6, 2)} between 1 and 12`,
    `${part(9, 2)} between 1 and day(last_day(concat(substr(${s}, 1, 7), '-01')))`,
    `${hour} <= 23`,
    `${minute} <= 59`,
    `${second} <= 59`,
    `(${zone} in ('', 'Z') or (cast(substr(${compact}, 2, 2) as unsigned) <= 23 and (length(${compact}) = 3 or cast(substr(${compact}, 4, 2) as unsigned) <= 59)))`,
  ].join(" and ");
  return `(select case when ${s} regexp ${MYSQL_ISO} then case when ${valid} then case when ${zone} = '' then ${mysqlZoned(name, local, tz, named, "toUtc")} else date_sub(${local}, interval ${minutes} minute) end end end from ${mysqlBound(name, `trim(${text})`, "longtext", "p")})`;
}

/** MySQL's `date_format` field of each IS_SAME unit. */
const MYSQL_UNIT_FORMAT: Record<Exclude<TimeUnit, "week">, string> = {
  year: "%Y",
  month: "%Y-%m",
  day: "%Y-%m-%d",
  hour: "%Y-%m-%d %H",
  minute: "%Y-%m-%d %H:%i",
  second: "%Y-%m-%d %H:%i:%s",
};

const MYSQL_FORMAT_TOKENS: Array<[string, string | null]> = [
  ["YYYY", "%Y"],
  ["YY", "%y"],
  ["MMMM", "%M"],
  ["MMM", "%b"],
  ["MM", "%m"],
  ["M", "%c"],
  ["DD", "%d"],
  ["D", "%e"],
  ["dddd", "%W"],
  ["ddd", "%a"],
  ["HH", "%H"],
  ["H", "%k"],
  ["hh", "%h"],
  ["h", "%l"],
  ["mm", "%i"],
  ["ss", "%s"],
  ["A", "%p"],
  // MySQL has no lower-case am/pm.
  ["a", null],
];

/**
 * A `YYYY-MM-DD HH:mm` style pattern as MySQL `date_format` patterns, a
 * null where the lower-case am/pm goes: MySQL has only `%p`, upper case.
 */
function mysqlDatePattern(pattern: string): Array<string | null> {
  if (pattern.length === 0 || pattern.length > 64) {
    throw new AppError("invalid_formula");
  }
  const parts: Array<string | null> = [];
  let output = "";
  for (let index = 0; index < pattern.length;) {
    const match = MYSQL_FORMAT_TOKENS.find(([token]) =>
      pattern.startsWith(token, index),
    );
    if (match) {
      const [token, field] = match;
      if (field === null) {
        if (output) parts.push(output);
        parts.push(null);
        output = "";
      } else {
        output += field;
      }
      index += token.length;
      continue;
    }
    const char = pattern[index] ?? "";
    output += char === "%" ? "%%" : char;
    index += 1;
  }
  if (output) parts.push(output);
  return parts;
}

/**
 * A list's values as a FROM item `alias(i, v)`: place, and value as text
 * (null for JSON null). MySQL's JSON_TABLE cannot read a list a correlated
 * subquery builds: it reads it from a derived table first, which can.
 */
function mysqlItems(
  name: "mysql" | "mariadb",
  list: string,
  alias: string,
): string {
  const table = (source: string) =>
    `json_table(${source}, '$[*]' columns (i for ordinality, v longtext path '$'))`;
  return name === "mariadb"
    ? `${table(list)} ${alias}`
    : `(select j.i, j.v from (select ${list} as l) l cross join ${table("l.l")} j) ${alias}`;
}

/** A portable pattern for MySQL and MariaDB: its case option written out. */
function mysqlPattern(regex: PortableRegex): string {
  return `${regex.caseless ? "(?i)" : "(?-i)"}${regex.pattern}`;
}

/** Puts case and accents aside, and tells one emoji from another. */
const MYSQL_SEARCH = "utf8mb4_unicode_520_ci";

/** JSON text compares as binary: the pattern says how to read it. */
const mysqlListFinds = (sql: string, pattern: string) =>
  `(json_search(${sql}, 'one', convert(${pattern} using utf8mb4) collate ${MYSQL_SEARCH}, '\\') is not null)`;

/** U+FFFF in UTF-8, as a literal that needs no backslash. */
const MYSQL_SENTINEL = "_utf8mb4 X'EFBFBF' collate utf8mb4_bin";

/** A list's value (text) back as the kind it was. */
function mysqlListValue(sql: string, kind: ScalarKind): string {
  switch (kind) {
    case "number":
      return `cast(${sql} as decimal(65,30))`;
    case "date":
      return `cast(${sql} as date)`;
    case "datetime":
      return `cast(replace(left(${sql}, char_length(${sql}) - 6), 'T', ' ') as datetime(6))`;
    case "boolean":
      return `(case when ${sql} = 'true' then true when ${sql} = 'false' then false end)`;
    case "text":
      return sql;
  }
}

/** A list's value (text) as the JSON it was: booleans bare, blanks null. */
function mysqlItemJson(sql: string, kind: ScalarKind): string {
  return kind === "boolean"
    ? `coalesce(${sql}, 'null')`
    : `coalesce(json_quote(${sql}), 'null')`;
}

/** One value of a list as JSON text: numbers canonical, as PostgreSQL's. */
function mysqlListElement(sql: string, kind: ScalarKind): string {
  switch (kind) {
    case "boolean":
      return `(case when ${sql} then 'true' when not ${sql} then 'false' end)`;
    case "number":
      return `json_quote(${mysqlNumberText(sql)})`;
    case "date":
      return `json_quote(date_format(${sql}, '%Y-%m-%d'))`;
    case "datetime":
      return `json_quote(${mysqlJson(sql, "datetime")})`;
    case "text":
      return `json_quote(${sql})`;
  }
}

/** A value as MySQL and MariaDB JSON: booleans as JSON, dates as text. */
function mysqlJson(sql: string, kind: JsonKind): string {
  switch (kind) {
    case "json":
      // Text of JSON (MariaDB has no JSON type) read back as JSON.
      return `json_extract(${sql}, '$')`;
    case "boolean":
      return `(case when ${sql} then json_extract('true', '$') when not ${sql} then json_extract('false', '$') end)`;
    case "datetime":
      // As PostgreSQL writes an instant in UTC: the fraction trimmed.
      return `concat(date_format(${sql}, '%Y-%m-%dT%H:%i:%s'), case when microsecond(${sql}) = 0 then '' else trim(trailing '0' from date_format(${sql}, '.%f')) end, '+00:00')`;
    case "date":
      return `date_format(${sql}, '%Y-%m-%d')`;
    case "number":
    case "text":
      return sql;
  }
}

/** The instant `sql` (UTC) as the wall clock of `tz`, the zone `zone`. */
function mysqlLocal(
  name: "mysql" | "mariadb",
  sql: string,
  tz: string,
  zone?: string,
): string {
  return mysqlZoned(name, sql, tz, zone, "fromUtc");
}

const MYSQL_BINARY: ReadonlySet<string> = new Set([
  "binary",
  "varbinary",
  "tinyblob",
  "blob",
  "mediumblob",
  "longblob",
]);

/** Whether a column of MySQL or MariaDB is declared to hold bytes. */
export const isMysqlBytes = (type: string | undefined): boolean =>
  type !== undefined && MYSQL_BINARY.has(typeName(type));

/** The texts `mysqlKeyValue` would read as hexadecimal, and those no id holds. */
const MYSQL_KEY_NO_TEXT = `'(?-i)^0x([0-9A-F]{2})*$|[[:cntrl:]]'`;

/**
 * A key column as its row's id gives it. Bytes are the text they spell, as
 * they always were, or else their hexadecimal: read as a text, those of an
 * identifier are no text at all. Bits are the number they make.
 */
function mysqlKeyPart({ sql, type }: KeyColumn): string {
  if (type !== undefined && typeName(type) === "bit") return `(${sql} + 0)`;
  if (!isMysqlBytes(type)) return sql;
  const text = `cast(${sql} as char)`;
  return `(case when cast(${text} as binary) = ${sql} and ${text} not regexp ${MYSQL_KEY_NO_TEXT} then ${text} else concat('0x', hex(${sql})) end)`;
}

const mysqlKeyText = (sql: string, type?: string) =>
  `cast(${mysqlKeyPart({ sql, ...(type === undefined ? {} : { type }) })} as char)`;

/** The inverse of `mysqlKeyPart`: what its column of `type` is compared with. */
export function mysqlKeyValue(
  type: string | undefined,
  value: string | undefined,
  bind: Bind,
): string {
  if (type !== undefined && typeName(type) === "bit") {
    return /^\d{1,20}$/.test(value ?? "")
      ? `cast(${bind(value)} as unsigned)`
      : "null";
  }
  const hex = isMysqlBytes(type)
    ? /^0x((?:[0-9A-F]{2})*)$/.exec(value ?? "")?.[1]
    : undefined;
  return hex === undefined ? bind(value) : `unhex(${bind(hex)})`;
}

/** A client column as the first seal format read it (ADR 0118). */
function firstMysqlRead(
  ref: string,
  fieldType: FieldType,
  physical: PhysicalColumn,
): string {
  const type = typeName(physical.type);
  // A JSON document (MySQL's JSON, MariaDB's LONGTEXT alias) shows as
  // its text: JSON_OBJECT would nest it as an object otherwise.
  const holds = holdsOf(fieldType);
  if (
    (holds === "text" || holds === "document") &&
    (type === "json" || type === "longtext")
  ) {
    return `cast(${ref} as char)`;
  }
  // Bits as a person reads them: raw, they are no text JSON can hold.
  if (type === "bit") {
    const width = /\((\d+)\)/.exec(physical.type)?.[1] ?? "1";
    return `lpad(bin(${ref}), ${width}, '0')`;
  }
  if (MYSQL_SPATIAL.has(type)) return `st_astext(${ref})`;
  if (holds !== "instant") return ref;
  // TIMESTAMP reads in the session's zone, UTC; DATETIME has none:
  // it is in the source's.
  if (type !== "datetime" || physical.zone === "UTC") return ref;
  const { zone } = physical;
  return throughZone(
    zone,
    (named) => `convert_tz(${ref}, ${named}, '+00:00')`,
    zoneLiteral(zone),
  );
}

/**
 * A client column as a page reads it. A DATETIME is in the source's zone
 * whatever its year (ADR 0187); `anyYear` false reads it as seals did
 * before their third format, by CONVERT_TZ alone.
 */
function mysqlRead(
  name: "mysql" | "mariadb",
  anyYear: boolean,
): SqlDialect["readColumn"] {
  return (ref, fieldType, physical) => {
    const type = typeName(physical.type);
    // JSON_OBJECT writes a TIME wrong past 31 hours. Its text by CONCAT,
    // not a cast: a cast holds the connection's collation as firmly as a
    // column holds its own, and a formula that joins it to a text field,
    // or chooses between the two, has none: the engine then refuses to
    // filter, sort or search it.
    if (type === "time") return `concat(${ref})`;
    // A long text holds its column's own collation, for the same reason.
    // MySQL reads the column as it is; on MariaDB it may be a JSON (a
    // LONGTEXT that a check keeps valid), which JSON_OBJECT would nest as
    // an object: CONCAT makes it a text again, its collation kept. No
    // collation is named instead: MariaDB's JSON_OBJECT refuses a page
    // where two columns name different ones, and a rollup names its own.
    if (type === "longtext" && holdsOf(fieldType) === "text") {
      return name === "mysql" ? ref : `concat(${ref})`;
    }
    // Bytes as hexadecimal, a thousand at most, as on Oracle: raw, they
    // are no text JSON can hold.
    if (MYSQL_BINARY.has(type)) {
      return `concat('0x', hex(left(${ref}, 1000)))`;
    }
    // A flag holding 2 is checked: the grid, a filter and a group agree.
    if (holdsOf(fieldType) === "flag" && type.startsWith("tinyint")) {
      return `(${ref} <> 0)`;
    }
    if (
      anyYear &&
      holdsOf(fieldType) === "instant" &&
      type === "datetime" &&
      physical.zone !== "UTC"
    ) {
      return mysqlZoned(
        name,
        ref,
        zoneLiteral(physical.zone),
        physical.zone,
        "toUtc",
      );
    }
    return firstMysqlRead(ref, fieldType, physical);
  };
}

function mysqlDialect(name: "mysql" | "mariadb"): SqlDialect {
  return {
    name,
    readsWholeBeforePaging: true,
    boolLiteral: (value) => (value ? "true" : "false"),
    cond: (sql) => sql,
    boolValue: (condition) => condition,
    truth: (condition) => `coalesce(${condition}, false)`,
    bitOf: (sql) => sql,
    zone: currentZone,
    // A blank text is typed: in a prepared statement, CASE over NULL and a
    // bound text is binary, which JSON_OBJECT writes as base64. And typed
    // as a literal is: a cast has the connection's collation as firmly as
    // a column has its own, and a CASE of the two has none, which the
    // engine then refuses to compare or sort.
    nullOf: (kind) => (kind === "text" ? "nullif('', '')" : "null"),
    numberParam: (placeholder) => `cast(${placeholder} as decimal(65,30))`,
    textParam: (placeholder) => placeholder,
    intParam: (placeholder) => `cast(${placeholder} as signed)`,
    count: (sql) => sql,
    numberText: mysqlNumberText,
    dateText: (sql) => `date_format(${sql}, '%Y-%m-%d')`,
    localDatetimeText: (sql, tz, zone) =>
      `date_format(${mysqlLocal(name, sql, tz, zone)}, '%Y-%m-%d %H:%i')`,
    localDate: (sql, tz, zone) => `date(${mysqlLocal(name, sql, tz, zone)})`,
    // Now is inside the span CONVERT_TZ converts.
    today: (tz) => `date(${mysqlLocal(name, "utc_timestamp(6)", tz)})`,
    addDays: (date, days) => `date_add(${date}, interval ${days} day)`,
    addPeriod: (date, amount, unit) =>
      `date_add(${date}, interval ${String(amount)} ${unit})`,
    startOf: (date, unit, shift = 0) =>
      unit === "week"
        ? weekFrom(
            date,
            `date_sub(${date}, interval ${shift > 0 ? `(weekday(${date}) + ${String(shift)}) % 7` : `weekday(${date})`} day)`,
            shift,
            (day) => `cast('${day}' as date)`,
          )
        : unit === "month"
          ? `date_sub(${date}, interval dayofmonth(${date}) - 1 day)`
          : unit === "quarter"
            ? `date_add(makedate(year(${date}), 1), interval quarter(${date}) - 1 quarter)`
            : `makedate(year(${date}), 1)`,
    daysBetween: (end, start) => `datediff(${end}, ${start})`,
    secondsBetween: (end, start) =>
      `timestampdiff(microsecond, ${start}, ${end}) / 1000000`,
    // Filters follow the source's collation (ADR 0005).
    like: (sql, pattern) => `${sql} like ${pattern} escape '\\'`,
    search: {
      pattern: (word, bind) => bind(likePattern(word, "contains", name)),
      finds: (sql, pattern) =>
        `convert(${sql} using utf8mb4) collate ${MYSQL_SEARCH} like ${pattern} escape '\\'`,
      list: mysqlListFinds,
      links: (sql, pattern) =>
        mysqlListFinds(`json_extract(${sql}, '$[*].label')`, pattern),
    },
    textList: (items, bind) =>
      items.length === 0 ? "null" : items.map((item) => bind(item)).join(", "),
    inTexts: (sql, list) => `${sql} in (${list})`,
    orderTerm: (sql, direction, emptyFirst) =>
      `(${sql} is ${emptyFirst ? "not null" : "null"}), ${sql} ${direction}`,
    optionPosition: (sql, list) => `nullif(field(${sql}, ${list}), 0)`,
    sortText: mysqlSorted,
    countWhere: (condition) => `sum(case when ${condition} then 1 else 0 end)`,
    json: mysqlJson,
    row: (entries) =>
      `json_object(${entries.map(([name, sql]) => `'${name}', ${sql}`).join(", ")}) as "tableurdb_row"`,
    groupKey: (sql, kind) => `json_array(${mysqlJson(sql, kind)})`,
    groupKeyOrder: mysqlKeyOrder,
    ...(name === "mariadb" ? { groupIdentity: mariadbGroup } : {}),
    // A FLOAT is written with six digits, and compared with all it holds.
    groupNumber: (sql) => `cast(${mysqlNumberText(sql)} as decimal(65,30))`,
    emptyLinks: () => "'[]'",
    // GROUP_CONCAT keeps the order it is given, which JSON_ARRAYAGG does
    // not. The list is JSON text; `json` reads it back as JSON.
    linksAgg: ({ id, label, from, where, order }) =>
      `coalesce((select concat('[', group_concat(json_object('id', ${id}, 'label', ${label}) order by ${order.join(", ")} separator ','), ']') from ${from} where ${where}), '[]')`,
    linksLength: (sql) => `json_length(${sql})`,
    // JSON text compares as binary: labels fold case, as in PostgreSQL.
    firstLinkLabel: (sql) =>
      `lower(json_unquote(json_extract(${sql}, '$[0].label')))`,
    // JSON_TABLE in a correlated EXISTS reads wrong on MySQL: search the
    // labels and ids as JSON instead.
    linksLabelLike: (sql, pattern) =>
      `(json_search(lower(json_extract(${sql}, '$[*].label')), 'one', lower(${pattern}), '\\') is not null)`,
    linksIdIn: (sql, list) =>
      `(${list
        .split(", ")
        .map(
          (item) =>
            `json_contains(json_extract(${sql}, '$[*].id'), json_quote(${item}))`,
        )
        .join(" or ")})`,
    readColumn: mysqlRead(name, true),
    // A zero date, which a DATETIME holds in place of none, reads empty in a
    // zone, and is stored before every other.
    ordersAsStored: (fieldType, physical) =>
      physical.neverEmpty === true &&
      holdsOf(fieldType) === "instant" &&
      typeName(physical.type) === "datetime",
    firstSeal: {
      readColumn: firstMysqlRead,
      storedError: undefined,
      storedNumber: undefined,
    },
    secondSeal: { readColumn: mysqlRead(name, false) },
    keyId: (columns) =>
      columns.length === 1
        ? mysqlKeyText(columns[0]?.sql ?? "", columns[0]?.type)
        : `cast(json_array(${columns.map(mysqlKeyPart).join(", ")}) as char)`,
    contentId: (_alias, columns, bound) =>
      `md5(concat(${bound}, md5(json_array(${columns.join(", ")}))))`,
    keyText: mysqlKeyText,
    textCollation: (physical) => {
      const type = typeName(physical.type);
      // A MySQL JSON has no collation of its own: it is read by a cast.
      if (type === "json") return "session";
      return /^((var)?char|(tiny|medium|long)?text|enum|set)$/.test(type)
        ? "column"
        : undefined;
    },
    // Through JSON and back, the same characters: what JSON_UNQUOTE gives
    // yields to a column, as no conversion to a character set does.
    yieldingText: (sql) => `json_unquote(json_quote(${sql}))`,
    // Whole numbers the engine checked, written out: MySQL refuses a
    // bound LIMIT in a prepared statement in some versions.
    limitOffset: (limit, offset) => {
      if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset)) {
        throw new AppError("invalid_limit");
      }
      return ` limit ${String(limit)} offset ${String(offset)}`;
    },
    // ROLLUP gives every prefix and a grand total. Keys are JSON, never
    // SQL null, so a rolled-up key is the only null (MariaDB has no
    // GROUPING()).
    groupCounts: ({ keys, source, limit, starts }) => {
      const names = Array.from(
        { length: keys },
        (_, index) => `"k${String(index)}"`,
      );
      const grouped = mysqlGrouping(name, names, source, names.length > 1);
      const depth = grouped.by.map((by) => `(${by} is not null)`).join(" + ");
      const row = [
        ...names.map(
          (key, index) => `'k${String(index)}', json_extract(${key}, '$[0]')`,
        ),
        `'depth', "depth"`,
        `'count', "count"`,
        ...(starts ? [`'start', "start"`, `'span', "span"`] : []),
      ];
      const placed = starts
        ? `, min("rn") - 1 as "start", max("rn") - min("rn") + 1 as "span"`
        : "";
      // ROLLUP takes no ORDER BY beside it in MariaDB: the outer query orders.
      const order = starts ? ` order by "start", "depth"` : "";
      return `select json_object(${row.join(", ")}) as "tableurdb_row" from (select ${grouped.keys.join(", ")}, ${depth} as "depth", count(*) as "count"${placed} from (${grouped.source}) g group by ${grouped.by.join(", ")} with rollup) r where "k0" is not null${order} limit ${String(Math.trunc(limit))}`;
    },
    groupedRows: ({ keys, source, figures }) => {
      const grouped = mysqlGrouping(name, groupKeyNames(keys), source);
      return `select ${grouped.keys.join(", ")}, ${figures} from (${grouped.source}) q group by ${grouped.by.join(", ")}`;
    },
    groupKeyValue: (sql) => `json_extract(${sql}, '$[0]')`,
    histogramBucket: (value, lo, width, bins) =>
      `least(${String(bins - 1)}, greatest(0, floor(((${value}) - ${lo}) / ${width})))`,
    exactText: (sql) => `cast(${sql} as char)`,
    median: exactMedian,
    stddev: (sql) => `stddev_samp(${sql})`,
    variance: (sql) => `var_samp(${sql})`,
    stddevPop: (sql) => `stddev_pop(${sql})`,
    variancePop: (sql) => `var_pop(${sql})`,
    numberLiteral: (placeholder, value) => {
      const [whole = "", fraction = ""] = value.replace(/^-/, "").split(".");
      const scale = Math.min(fraction.length, 30);
      const precision = Math.min(
        Math.max(whole.replace(/^0+/, "").length + scale, 1),
        65,
      );
      return `cast(${placeholder} as decimal(${String(Math.max(precision, scale))},${String(scale)}))`;
    },
    computedText: mysqlNumberText,
    // The session divides with 30 decimals (div_precision_increment).
    divide: (a, b) => `round(${a} / nullif(${b}, 0), 20)`,
    textToNumber: (sql) =>
      `(case when ${sql} regexp ${MYSQL_NUMERIC_TEXT} then cast(trim(${sql}) as decimal(65,30)) end)`,
    textToInstant: (text, tz, zone) => mysqlIsoInstant(name, text, tz, zone),
    wallClockInstant: (text, tz, _shape, zone) =>
      mysqlIsoInstant(name, text, tz, zone),
    dateToInstant: (sql, tz, zone) =>
      mysqlZoned(name, `cast(${sql} as datetime(6))`, tz, zone, "toUtc"),
    localTimestamp: (sql, tz, zone) => mysqlLocal(name, sql, tz, zone),
    dateTimestamp: (sql) => `cast(${sql} as datetime(6))`,
    now: () => "utc_timestamp(6)",
    datePart: (part, sql) => {
      switch (part) {
        case "dow":
          return `(dayofweek(${sql}) - 1)`;
        case "week":
          return `week(${sql}, 3)`;
        case "second":
          return `(second(${sql}) + microsecond(${sql}) / 1000000)`;
        default:
          return `extract(${part} from ${sql})`;
      }
    },
    monthsBetween: (end, start) => `timestampdiff(month, ${start}, ${end})`,
    // Past the year 9999 both answer a blank. Before the year 1 they give a
    // day of the year 0, which no other engine has. MySQL's NULLIF loses the
    // fraction of a second, so its sum is written twice.
    addUnit: (sql, amount, unit, date) => {
      const day = (text: string) =>
        `cast('${text}' as ${date ? "date" : "datetime(6)"})`;
      const moved = `date_add(${sql}, interval ${amount} ${unit})`;
      return name === "mysql"
        ? `(case when ${moved} >= ${day("0001-01-01")} then ${moved} end)`
        : `nullif(greatest(${moved}, ${day("0000-12-31")}), ${day("0000-12-31")})`;
    },
    sameUnit: (a, b, unit) => {
      const key = (sql: string) =>
        `date_format(${sql}, '${MYSQL_UNIT_FORMAT[unit]}')`;
      return `(${key(a)} = ${key(b)})`;
    },
    formatTimestamp: (sql, pattern, bind) => {
      const parts = mysqlDatePattern(pattern).map((part) =>
        part === null
          ? `lower(date_format(${sql}, '%p'))`
          : `date_format(${sql}, ${bind(part)})`,
      );
      return parts.length === 1
        ? (parts[0] ?? "null")
        : `concat(${parts.join(", ")})`;
    },
    concatAll: (parts) => `concat_ws('', ${parts.join(", ")})`,
    trim: (sql) => `trim(${sql})`,
    locate: (needle, haystack, start, foldCase) => {
      // By code point, as PostgreSQL: a ci or ai collation would match
      // `e` with `É`.
      const exact = (sql: string) =>
        `convert(${foldCase ? `lower(${sql})` : sql} using utf8mb4) collate utf8mb4_bin`;
      return `(case when ${needle} is null or ${haystack} is null then null else locate(${exact(needle)}, ${exact(haystack)}, ${start}) end)`;
    },
    // PostgreSQL's OVERLAY: past the end, the text is appended (MySQL's
    // INSERT would leave the text as it was).
    overlay: (text, insert, start, length) =>
      `concat(left(${text}, ${start} - 1), ${insert}, substring(${text}, ${start} + ${length}))`,
    compareText: (a, symbol, b) =>
      `(convert(${a} using utf8mb4) collate utf8mb4_bin ${symbol} convert(${b} using utf8mb4) collate utf8mb4_bin)`,
    toInt: (sql) => `cast(${sql} as signed)`,
    clamp: (sql, low, high) =>
      `least(greatest(coalesce(${sql}, 0), ${String(low)}), ${String(high)})`,
    mod: (a, b) => `mod(${a}, nullif(${b}, 0))`,
    ceil: (sql) => `ceil(${sql})`,
    ln: (sql) => `ln(${sql})`,
    expCeiling: 80,
    textLength: (sql) => `char_length(${sql})`,
    // Not `<> ''`: a PAD SPACE collation (MariaDB's default) reads a
    // space as empty.
    textFilled: (sql) => `(char_length(${sql}) > 0)`,
    repeat: (sql, count) => `repeat(${sql}, ${count})`,
    replaceText: (text, search, replacement) =>
      `replace(${text}, ${search}, ${replacement})`,
    truncate: (sql, digits) => `truncate(${sql}, ${digits})`,
    log: (base, sql) => `log(${base}, ${sql})`,
    power: (base, exponent) => `power(${base}, ${exponent})`,
    // A double holds 15 significant digits reliably: rounded there, LOG of
    // 1000 reads 3, not 2.9999999999999996. EXP and POWER stop at e^80,
    // which decimal(65,30) holds.
    fromFloat: (sql) =>
      `(select round(cast(f.v as decimal(65,30)), coalesce(14 - floor(log10(abs(f.v))), 0)) from ${mysqlBound(name, sql, "double", "f")})`,
    roundUp: (sql, digits) =>
      `(case when ${sql} = truncate(${sql}, ${digits}) then ${sql} else truncate(${sql}, ${digits}) + sign(${sql}) * cast(concat('1e', -(${digits})) as decimal(65,30)) end)`,
    // A list is JSON text in order (GROUP_CONCAT keeps it; JSON_ARRAYAGG
    // does not), a blank kept as null.
    listAgg: ({ element, kind, from, where, order }) =>
      `coalesce((select concat('[', group_concat(coalesce(${mysqlListElement(element, kind)}, 'null') order by ${order.join(", ")} separator ','), ']') from ${from} where ${where}), '[]')`,
    joinAgg: ({ element, separator, from, where, order }) =>
      `(select group_concat(${element} order by ${order.join(", ")} separator ${separator}) from ${from} where ${where})`,
    emptyList: () => "'[]'",
    listLength: (sql) => `json_length(${sql})`,
    listTextLike: (sql, pattern) =>
      `(json_search(lower(${sql}), 'one', lower(${pattern}), '\\') is not null)`,
    listHas: (sql, test, items, bind) => {
      const contains = (item: string) =>
        `json_contains(${sql}, json_quote(${bind(item)}))`;
      const all = `(${items.map(contains).join(" and ")})`;
      switch (test) {
        case "any":
          return `coalesce(${items.map(contains).join(" or ")}, false)`;
        case "all":
          return `coalesce(${all}, false)`;
        case "none":
          return `(not coalesce(${items.map(contains).join(" or ")}, false))`;
        case "exactly": {
          const listed = `json_array(${items.map((item) => bind(item)).join(", ")})`;
          return `coalesce(json_contains(${sql}, ${listed}) and json_contains(${listed}, ${sql}), false)`;
        }
      }
    },
    listSortText: (sql) => mysqlSorted(`lower(cast(${sql} as char))`),
    // GROUP_CONCAT's separator must be written out: each value carries it
    // in front, and the first one is cut.
    listJoin: (list, alias, text, separator) =>
      `(select substring(group_concat(concat(${separator}, ${text}) order by ${alias}.i separator ''), char_length(${separator}) + 1) from ${mysqlItems(name, list, alias)})`,
    listInstant: (sql) =>
      `cast(replace(left(${sql}, char_length(${sql}) - 6), 'T', ' ') as datetime(6))`,
    // A value is kept where no earlier one is the same. MySQL reads the
    // earlier ones as a JSON range (its JSON_TABLE reads wrong in a
    // correlated EXISTS); MariaDB before 10.9 has no ranges, and its
    // JSON_TABLE reads right.
    listUnique: (list, kind) =>
      `(select concat('[', coalesce(group_concat(${mysqlItemJson("a.v", kind)} order by a.i separator ','), ''), ']') from ${mysqlItems(name, list, "a")} where ${
        name === "mysql"
          ? `a.i = 1 or not json_contains(json_extract(${list}, concat('$[0 to ', a.i - 2, ']')), json_extract(${list}, concat('$[', a.i - 1, ']')))`
          : `not exists (select 1 from ${mysqlItems(name, list, "b")} where b.i < a.i and (binary b.v = binary a.v or (b.v is null and a.v is null)))`
      })`,
    listCompact: (list, kind) =>
      `(select concat('[', coalesce(group_concat(${mysqlItemJson("u.v", kind)} order by u.i separator ','), ''), ']') from ${mysqlItems(name, list, "u")} where char_length(u.v) > 0)`,
    listSum: (list) =>
      `(select sum(cast(u.v as decimal(65,30))) from ${mysqlItems(name, list, "u")})`,
    // MySQL's derived table reads the row before it only when LATERAL.
    listItemsJoin: (list, alias) =>
      `cross join ${name === "mysql" ? "lateral " : ""}${mysqlItems(name, list, alias)}`,
    listValue: mysqlListValue,
    listFrom: (list, alias) => mysqlItems(name, list, alias),
    listOne: (sql, kind) =>
      `concat('[', coalesce(${mysqlListElement(sql, kind)}, 'null'), ']')`,
    // The delimiter becomes U+FFFF, a noncharacter no text carries and
    // JSON_QUOTE leaves as it is; then each one closes a value and opens
    // the next. REPLACE matches exactly, whatever the collation.
    textSplit: (text, delimiter) => {
      const bin = (sql: string) =>
        `convert(${sql} using utf8mb4) collate utf8mb4_bin`;
      const marked = `replace(${bin(text)}, ${bin(delimiter)}, ${MYSQL_SENTINEL})`;
      return `(case when ${text} is null then null when char_length(${text}) = 0 then '[]' when char_length(coalesce(${delimiter}, '')) = 0 then concat('[', json_quote(${text}), ']') else concat('[', replace(${bin(`json_quote(${marked})`)}, ${MYSQL_SENTINEL}, ${bin(`'","'`)}), ']') end)`;
    },
    listSort: (list, kind, descending) => {
      const key =
        kind === "text"
          ? "convert(u.v using utf8mb4) collate utf8mb4_bin"
          : mysqlListValue("u.v", kind);
      // An empty text is a blank, last as a null is.
      const blank =
        kind === "text"
          ? "(u.v is null or char_length(u.v) = 0)"
          : "(u.v is null)";
      return `(select concat('[', coalesce(group_concat(${mysqlItemJson("u.v", kind)} order by ${blank}, ${key} ${descending ? "desc" : "asc"}, u.i separator ','), ''), ']') from ${mysqlItems(name, list, "u")})`;
    },
    listSlice: (list, kind, from, to) =>
      `(select concat('[', coalesce(group_concat(${mysqlItemJson("u.v", kind)} order by u.i separator ','), ''), ']') from ${mysqlItems(name, list, "u")} where u.i >= ${from} and u.i <= ${to})`,
    listConcat: (lists) =>
      lists.length === 1
        ? (lists[0] ?? "'[]'")
        : `cast(json_merge_preserve(${lists.map((list) => `coalesce(${list}, '[]')`).join(", ")}) as char)`,
    jsonObject: (entries) =>
      `json_object(${entries.map(([key, sql]) => `'${key}', ${sql}`).join(", ")})`,
    // MariaDB's derived tables cannot read the outer row; JSON_TABLE can.
    boundRow: (values, alias) =>
      name === "mysql"
        ? boundSelect(values, alias)
        : `json_table(json_array(${values.map((value) => value.sql).join(", ")}), '$' columns (${values.map((value, index) => `${value.name} ${value.type} path '$[${String(index)}]'`).join(", ")})) ${alias}`,
    listAggregate: (list, fn, kind) =>
      fn === "counta"
        ? `(select count(*) from ${mysqlItems(name, list, "u")} where char_length(u.v) > 0)`
        : `(select ${fn}(${mysqlListValue("u.v", fn === "min" || fn === "max" ? kind : "number")}) from ${mysqlItems(name, list, "u")})`,
    encodeUrl: (sql) => mysqlEncodeUrl(name, sql),
    // The text's bytes in UTF-8, whatever its column's character set.
    hashHex: (sql, algorithm) => {
      const bytes = `convert(${sql} using utf8mb4)`;
      return algorithm === "md5"
        ? `md5(${bytes})`
        : `sha2(${bytes}, ${algorithm === "sha256" ? "256" : "512"})`;
    },
    textFrom: (sql, start) => `substring(${sql}, ${start})`,
    errorMessage: (sql) => (sql === undefined ? "''" : `coalesce(${sql}, '')`),
    errorJson: (sql) => sql,
    textLeft: (sql, count) => `left(${sql}, ${count})`,
    textRight: (sql, count) => `right(${sql}, ${count})`,
    textSlice: (sql, start, length) => `substring(${sql}, ${start}, ${length})`,
    // The case option comes first: a case-insensitive collation would
    // make the match ignore case otherwise. MySQL's ICU names a group `$1`,
    // MariaDB's PCRE2 `\1`.
    regexMatch: (sql, regex, bind) =>
      `(${sql} regexp ${bind(mysqlPattern(regex))})`,
    regexExtract: (sql, regex, bind) => {
      const pattern = bind(mysqlPattern(regex));
      // MariaDB's REGEXP_SUBSTR reads '' when nothing matches.
      return `(case when ${sql} regexp ${pattern} then regexp_substr(${sql}, ${pattern}) end)`;
    },
    regexReplace: (sql, regex, replacement, bind) => {
      // A backslash is bound, never written: to push a condition into the
      // page's subquery, MySQL copies the field it names by printing its
      // SQL and reading it again, and prints a literal's backslash as two,
      // which this session (NO_BACKSLASH_ESCAPES) then reads as two.
      const escaped = (text: string) =>
        `replace(${text}, ${bind("\\")}, ${bind("\\\\")})`;
      const written =
        "sql" in replacement
          ? name === "mysql"
            ? `replace(${escaped(replacement.sql)}, '$', ${bind("\\$")})`
            : escaped(replacement.sql)
          : bind(
              replacement
                .map((part) =>
                  "text" in part
                    ? name === "mysql"
                      ? part.text.replace(/[\\$]/g, (sign) => `\\${sign}`)
                      : part.text.replace(/\\/g, "\\\\")
                    : name === "mysql"
                      ? `$${String(part.group)}`
                      : `\\${String(part.group)}`,
                )
                .join(""),
            );
      return `regexp_replace(${sql}, ${bind(mysqlPattern(regex))}, ${written})`;
    },
    // Text that is not JSON becomes null before JSON_EXTRACT, which the
    // optimizer may run ahead on a constant. CONVERT keeps a bound value
    // text: a prepared statement would type it JSON from its place, and
    // cast it on binding.
    jsonExtract: (sql, path, bind) => {
      const text = `convert(${sql} using utf8mb4)`;
      const found = `json_extract((case when json_valid(${text}) then ${text} end), ${bind(jsonPathText(path))})`;
      return `(case when json_type(${found}) = 'NULL' then null else json_unquote(${found}) end)`;
    },
    exactTextKey: (sql) => `convert(${sql} using utf8mb4) collate utf8mb4_bin`,
    unavailable,
  };
}

export const MYSQL = mysqlDialect("mysql");
export const MARIADB = mysqlDialect("mariadb");

/** The dialect a table's rows are read in. */
/** The dialect as a row sealed in the first format was read (ADR 0118). */
/** The dialect as the second seal format read (ADR 0187). */
export function secondSealDialect(dialect: SqlDialect): SqlDialect {
  return { ...dialect, ...dialect.secondSeal };
}

export function firstSealDialect(dialect: SqlDialect): SqlDialect {
  return {
    ...dialect,
    ...dialect.firstSeal,
    floatOutput: undefined,
    readsCanonical: undefined,
  };
}

export function dialectOf(table: EngineTable): SqlDialect {
  const dialect = baseDialect(table);
  return table.serverVersion
    ? { ...dialect, version: table.serverVersion }
    : dialect;
}

/**
 * A client's PostgreSQL, whose database may write its texts otherwise than in
 * UTF-8. The pattern of a word whatever its accents names its letters by their
 * numbers, which are other letters there: the word is looked for as typed. The
 * server is asked once a statement which of the two it reads.
 */
const CLIENT_POSTGRES: SqlDialect = {
  ...POSTGRES,
  search: {
    ...POSTGRES.search,
    pattern: (word, bind) =>
      `(select case when current_setting('server_encoding') = 'UTF8' then ${bind(accentPattern(word))} else ${bind(literalPattern(word))} end)`,
  },
};

function baseDialect(table: EngineTable): SqlDialect {
  switch (table.external?.dialect) {
    case "mysql":
      return MYSQL;
    case "mariadb":
      return MARIADB;
    case "sqlserver":
      return SQLSERVER;
    case "oracle":
      return ORACLE;
    case "postgres":
      return CLIENT_POSTGRES;
    case undefined:
      return POSTGRES;
  }
}
