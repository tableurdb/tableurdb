/**
 * The conformance suite (ADR 0005): the same formulas over the same rows
 * on PostgreSQL, MySQL, MariaDB, SQL Server, and Oracle must read the same,
 * or, where the engine computes in floating point, nearly the same (a
 * double's digits) with the field saying so; Oracle's differences all come
 * from its having no empty text, and are written out. PostgreSQL is the
 * reference; a few results are pinned outright, so the reference cannot
 * drift either.
 *
 * Everything goes the way an administrator's does: a source is declared,
 * its table exposed, each formula added as a field, and rows read.
 */
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { loadBindings } from "../auth/access.js";
import { createHash, randomBytes } from "node:crypto";
import {
  AppError,
  type CircuitDefinition,
  definitionOf,
  buildAggregates,
  buildChartGroups,
  buildGroupAggregates,
  type WeekStart,
  buildHistogram,
  buildReadRows,
  clientSortIndexOf,
  decimalToNumber,
  describeColumns,
  type EngineCatalog,
  type FilterGroup,
  type FilterOperator,
  aggregatesByGroup,
  aggregatesOfField,
  COMPARING_OPERATORS,
  filterOperatorsFor,
  type FormulaExpr,
  formulaExprOf,
  type ReadSpec,
  type SummaryOrder,
  rowError,
  sealRow,
  sealText,
} from "@tableurdb/core";
import { keyRing } from "../auth/key-ring.js";
import { chartSeries, histogramSeries, lastValue } from "../data/dashboards.js";
import { type PivotConfig, type PivotTable, readPivot } from "../data/pivot.js";
import { readAll } from "../data/data-ops.js";
import { importIntoTable } from "../data/import-commit.js";
import { rowsSource } from "../data/import-request.js";
import { linkCandidates } from "../data/link-candidates.js";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import oracledb from "oracledb";
import pg from "pg";
import {
  GenericContainer,
  Wait,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { giveOnTableOnly } from "../data/sharing.test-helpers.js";
import { loadEngine } from "../data/engine.js";
import {
  readByIds,
  aggregateByGroup,
  aggregateRows,
  attachSignatures,
  readPage,
  rowPlace,
  readSummary,
  readTransaction,
  type RowRecord,
  visibleFields,
} from "../data/rows.js";
import { addColumn, insertBase } from "../data/schema-ops.js";
import { createTestDatabase } from "../test-database.js";
import { insertComputed } from "../data/computed.js";
import {
  changeStatus,
  createRows,
  deleteRows,
  loadRowScope,
  replaceLinks,
  restoreRows,
  updateRows,
} from "../services/rows.js";
import { linksWritten } from "../linked-rows.js";
import { revertRow } from "../services/revert-row.js";
import { exposeTables, refreshExposedTable, setTableWrites } from "./expose.js";
import { indexAdvice } from "./index-advice.js";
import { loadTableCircuit, saveTableCircuit } from "../data/status-circuits.js";
import { setSourcePools, sourcePools, SourcePools } from "./pools.js";
import {
  mysqlSkewedDefaults,
  oracleSkewedDefaults,
  postgresSkewedDefaults,
  sqlServerSkewedDefaults,
} from "./source-defaults.test-helpers.js";
import { dropUnusedCopy, runSync, setTableSync } from "./sync.js";
import { readerEngine } from "../data/acl.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { withAudit } from "../data/audit-context.js";
import {
  createSource,
  listSourceTables,
  namedSourceTables,
  testSourceChange,
  updateSource,
} from "./sources.js";
import type { SourceSettings } from "./types.js";
import { listExternalTrash, settleExternalWrites } from "./writes.js";
import {
  attachExternalStatuses,
  checkSeals,
  transitionExternalRow,
} from "./statuses.js";
import { runWatch, setTableWatch } from "./watch.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";

// The client servers run on this machine, without TLS: plaintext is the
// operator's development flag, which the suite turns on.
const settings: SourceSettings = {
  allows: () => true,
  allowedHosts: [],
  allowPlaintext: true,
};

type Engine = "postgres" | "mysql" | "mariadb" | "sqlserver" | "oracle";

const ROWS = [
  "(1, 7.25, -2.5, 3, 'Hello World', 'o', '2026-02-28', '2026-01-10 09:30:00.25', true, 1)",
  "(2, null, 0, null, null, '', null, null, false, 1)",
  "(3, 1000000.10, 3, -4, 'Élan vital', 'é', '2024-02-29', '2024-12-31 23:59:59', null, 2)",
];

/** Groups the cases point to: lookups and rollups read across the link. */
const GROUPS = ["(1, 'Alpha', 1.5)", "(2, 'Beta', null)", "(3, 'Gamma', 2)"];

/** Lookups and rollups on `groups`, over its `cases` link: [label, target, fn]. */
const COMPUTED: Array<[string, string, string | undefined, FilterGroup?]> = [
  ["L_n", "n", undefined],
  ["L_s", "s", undefined],
  ["L_d", "d", undefined],
  ["L_ts", "ts", undefined],
  ["L_b", "b", undefined],
  ["L_t", "t", undefined],
  // `dup` is "x" on every case: a list that repeats itself.
  ["L_dup", "dup", undefined],
  ["R_count", "n", "count"],
  ["R_counta", "s", "counta"],
  // A zero and a false are values; an empty text is none.
  ["R_counta_m", "m", "counta"],
  ["R_counta_b", "b", "counta"],
  ["R_counta_t", "t", "counta"],
  ["R_unique", "t", "count_unique"],
  ["R_sum", "n", "sum"],
  ["R_avg", "n", "avg"],
  ["R_min", "m", "min"],
  ["R_max", "n", "max"],
  ["R_min_s", "s", "min"],
  // The smallest of checkboxes: whether all are ticked; the largest, one.
  ["R_min_b", "b", "min"],
  ["R_max_b", "b", "max"],
  ["R_concat", "s", "concatenate"],
  ["R_earliest", "d", "earliest"],
  ["R_latest", "ts", "latest"],
  ["R_and", "b", "and"],
  ["R_or", "b", "or"],
  ["R_sum_d", "n", "sum_distinct"],
  ["R_avg_d", "m", "avg_distinct"],
  // Sample statistics: floating point on MySQL, MariaDB, and SQL Server.
  ["R_std", "m", "std_dev"],
  ["R_var", "m", "variance"],
  // Population statistics: one value has none, spread 0.
  ["R_std_p", "m", "std_dev_pop"],
  ["R_var_p", "m", "variance_pop"],
  // Only the linked rows a condition keeps, on the cases' own fields.
  [
    "LF_s",
    "s",
    undefined,
    { conjunction: "and", conditions: [{ column: "n", op: "is_not_empty" }] },
  ],
  [
    "RF_sum",
    "n",
    "sum",
    {
      conjunction: "and",
      conditions: [{ column: "m", op: "gt", value: "0" }],
    },
  ],
  [
    "RF_count",
    "n",
    "count",
    {
      conjunction: "or",
      conditions: [
        { column: "t", op: "is", value: "O" },
        { column: "d", op: "is_before", value: "2025-01-01" },
      ],
    },
  ],
];

/** Rollups computed in floating point beyond PostgreSQL: 13 digits agree. */
const APPROXIMATE_ACROSS = ["R_std", "R_var", "R_std_p", "R_var_p"];

/** Formulas on `groups` that read the lookups and rollups. */
const GROUP_FORMULAS = [
  '{L_s} & "|"',
  "IS_BLANK({L_n})",
  "{R_sum} * 2",
  '{cases} & ""',
  'IF({R_and}, "all", "not all")',
  // Lists: joined as text, unique where first seen, blanks dropped, summed.
  'ARRAY_JOIN({L_ts}, " / ")',
  'ARRAY_JOIN(ARRAY_COMPACT({L_t}), "+")',
  'ARRAY_JOIN(ARRAY_UNIQUE({L_dup}), "+") & "|" & ARRAY_JOIN(ARRAY_UNIQUE({L_b}))',
  "{L_n} + 1",
  'SUM({L_n}, 1) & "|" & MAX({L_n}) & "|" & COUNTA({L_t}) & "|" & COUNTALL({L_t})',
  // Holidays read from a lookup: dates, and instants by the day in Paris.
  'WORKDAY_DIFF("2024-02-26", "2024-03-01", {L_d})',
  'WORKDAY("2024-02-28", 1, {L_d})',
  'WORKDAY("2024-03-04", -2, {L_d})',
  'WORKDAY_DIFF("2024-12-30", "2025-01-03", {L_ts})',
  // Lists read from a lookup: sorted with blanks last, flattened.
  'ARRAY_JOIN(ARRAY_SORT({L_t}), "+") & "|" & ARRAY_JOIN(ARRAY_SORT({L_t}, "desc"), "+") & "|" & COUNTALL(ARRAY_SORT({L_n}, "desc"))',
  'ARRAY_JOIN(ARRAY_SORT({L_b})) & "|" & ARRAY_JOIN(ARRAY_SORT({L_d}, "desc"))',
  'COUNTALL(ARRAY_FLATTEN({L_n}, {L_n}, 1)) & "|" & SUM(ARRAY_FLATTEN({L_n}, 2))',
];

/**
 * Back on `cases`, through each case's team: its team's lookups, lists of
 * lists that read flat. [label, target on teams, fn].
 */
const NESTED: Array<[string, string, string | undefined]> = [
  ["LL_n", "L_n", undefined],
  ["RR_dup", "L_dup", "array_unique"],
  // Over a list, on what it holds: a day, an instant, a text, a checkbox.
  ["RR_first_d", "L_d", "min"],
  ["RR_last_s", "L_s", "max"],
  ["RR_latest_ts", "L_ts", "latest"],
  ["RR_any_b", "L_b", "max"],
];

/** Filters on lookups, by the ids of the groups they keep. */
const LIST_FILTERS: Array<
  [string, { column: string; op: string; value: unknown }]
> = [
  ["contains", { column: "L_s", op: "contains", value: "world" }],
  ["has any", { column: "L_s", op: "has_any_of", value: ["Élan vital"] }],
  ["empty", { column: "L_n", op: "is_empty", value: null }],
  // Beta's one case holds a blank there: its cell shows nothing.
  ["empty of blanks", { column: "L_b", op: "is_empty", value: null }],
  ["empty of texts", { column: "L_s", op: "is_not_empty", value: null }],
];

/** Filters on `cases`, by the ids of the rows they keep. */
const FILTERS: Array<[string, { column: string; op: string; value: unknown }]> =
  [
    [
      "n between",
      { column: "n", op: "is_between", value: ["7.25", "1000000.1"] },
    ],
    ["n up to", { column: "n", op: "is_between", value: ["", "100"] }],
    [
      "d between",
      { column: "d", op: "is_between", value: ["2024-02-29", "2026-02-27"] },
    ],
    // By the day in Paris: 2024-12-31 23:59:59 there is already 2025-01-01.
    [
      "ts between",
      { column: "ts", op: "is_between", value: ["2025-01-01", "2026-01-10"] },
    ],
    [
      "ts one day",
      { column: "ts", op: "is_between", value: ["2024-12-31", "2024-12-31"] },
    ],
  ];

/** Formulas over columns n, m (decimals), i (integer), s, t (text), d (date), ts, b. */
const FORMULAS: string[] = [
  // Arithmetic, exact; division to 20 decimals.
  "{n} + {m}",
  "{n} - {m}",
  "{n} * {m}",
  "{n} / {m}",
  "{n} / 3",
  "1 / 3",
  // A 21st decimal of 4, then 9s: rounded once, never at a scale of the
  // engine's own first.
  "1 / ({i} + 19999)",
  "MOD({i}, 3)",
  "-{n}",
  "{i} * 2.5",
  "{n} * {i}",
  // Rounding.
  "ROUND({n} / 3, 2)",
  "ROUND({m}, 0)",
  "ROUNDDOWN({n}, 1)",
  "ROUNDUP({n}, 1)",
  "ROUNDUP({m}, 0)",
  "ROUND(1234.5678, -2)",
  "FLOOR({m})",
  "CEIL({m})",
  "ABS({m})",
  "SIGN({m})",
  "INT({n})",
  // Several values.
  "SUM({n}, {m}, {i})",
  "AVERAGE({n}, {m})",
  "AVERAGE(1, 2, 2)",
  "COUNT({n}, {m}, {i})",
  "MIN({n}, {m}, {i})",
  "MAX({n}, {m}, {i})",
  "COUNTA({s}, {t})",
  "COUNTALL({s}, {t})",
  "MIN({d}, DATE_ADD({d}, -1, 'days'))",
  // Text.
  '{s} & "!"',
  'CONCAT({s}, "-", {i})',
  "LOWER({s})",
  "UPPER({s})",
  "LEN({s})",
  'TRIM("  a b  ")',
  "LEFT({s}, 3)",
  "RIGHT({s}, 3)",
  "MID({s}, 2, 4)",
  "FIND({t}, {s})",
  'SEARCH("WORLD", {s})',
  'FIND("o", {s}, 6)',
  'SEARCH("É", {s})',
  'SUBSTITUTE({s}, "o", "0")',
  'REPLACE({s}, 1, 5, "Bye")',
  "REPT({t}, 3)",
  "T({s})",
  'VALUE("12.50")',
  'VALUE(" 1e3 ")',
  'VALUE("abc")',
  '{n} & ""',
  'ENCODE_URL_COMPONENT({s} & "/?&é~")',
  // Logic and comparisons; text compares by code point.
  'IF({n} > 5, "big", "small")',
  "AND({b}, {i} > 0)",
  "OR({b}, {i} > 0)",
  "XOR({b}, {i} > 0)",
  "NOT({b})",
  'SWITCH({t}, "o", 1, "é", 2, 0)',
  "IS_BLANK({s})",
  // Compared to a blank: what IS_BLANK asks, whatever the type.
  "{n} = BLANK()",
  "{n} <> BLANK()",
  "{i} * 0 = BLANK()",
  "{s} = BLANK()",
  "{d} <> BLANK()",
  "{b} = BLANK()",
  'SWITCH({i} * 0, BLANK(), "blank", 0, "zero", "other")',
  '{s} = "Hello World"',
  '{s} < "hello"',
  '{t} = "É"',
  "BLANK()",
  // Dates, in the reader's zone (Europe/Paris).
  "YEAR({d})",
  "MONTH({d})",
  "DAY({d})",
  "WEEKDAY({d})",
  "WEEKNUM({d})",
  "HOUR({ts})",
  "MINUTE({ts})",
  "SECOND({ts})",
  "DATESTR({ts})",
  "DATE_ADD({d}, 1, 'months')",
  "DATE_ADD({d}, 1, 'years')",
  "DATE_ADD({ts}, 90, 'minutes')",
  // Out of the years 1 to 9999: a blank on that row, and the others read.
  "DATE_ADD({d}, {i} * 100000, 'years')",
  "DATE_ADD({ts}, {i} * 100000, 'months')",
  "DATE_ADD({d}, {i} * 300000, 'days')",
  "DATE_ADD({ts}, {i} * 300000, 'weeks')",
  "DATE_ADD({ts}, {i} * 300000, 'hours')",
  "DATE_ADD(DATE_ADD({d}, 10000 - YEAR({d}), 'years'), -1, 'days')",
  "DATE_ADD(DATE_ADD({d}, 9999 - YEAR({d}), 'years'), 11, 'months')",
  "WORKDAY(DATE_ADD({d}, 9999 - YEAR({d}), 'years'), 400)",
  "WORKDAY(DATE_ADD({d}, 1 - YEAR({d}), 'years'), -400)",
  // A date in a sum counts in days: DATE_ADD's and DATETIME_DIFF's.
  "{d} + 30",
  "30 + {d}",
  "{d} - 30",
  "{d} + 1.5",
  "{ts} + 1",
  "{d} + {i} * 300000",
  // Months, years, weeks and days go by the reader's calendar and clock, not
  // by UTC's: a month from the first of February to the first of March, a
  // day from ten o'clock to ten o'clock across the night the clocks change.
  'DATETIME_DIFF("2026-03-01", "2026-02-01", "months") & "|" & DATETIME_DIFF("2026-07-10", "1970-07-10", "years") & "|" & DATETIME_DIFF("2026-04-03", "2026-03-27", "weeks") & "|" & DATETIME_DIFF("2026-03-30 10:00", "2026-03-28 10:00", "days") & "|" & DATETIME_DIFF("2026-03-30 10:00", "2026-03-28 10:00", "hours")',
  'DATETIME_FORMAT(DATE_ADD("2026-03-01 00:30", 1, "months"), "YYYY-MM-DD HH:mm") & "|" & DATETIME_FORMAT(DATE_ADD("2026-03-28 10:00", 1, "days"), "YYYY-MM-DD HH:mm") & "|" & DATETIME_FORMAT(DATE_ADD("2026-10-24 10:00", 1, "weeks"), "YYYY-MM-DD HH:mm") & "|" & DATETIME_FORMAT(DATE_ADD("2026-03-28 10:00", 24, "hours"), "YYYY-MM-DD HH:mm")',
  // An hour the clocks skip is the one after it, whichever side it is reached
  // from and whatever writes it; one they give twice is read as one of them.
  'DATETIME_FORMAT(DATE_ADD("2026-03-28 02:30", 1, "days"), "YYYY-MM-DD HH") & "|" & DATETIME_FORMAT(DATE_ADD("2026-03-30 02:30", -1, "days"), "YYYY-MM-DD HH") & "|" & DATETIME_FORMAT("2026-03-29 02:30", "YYYY-MM-DD HH")',
  'HOUR(CONCAT("2026-03-29 ", "02:30")) & "|" & HOUR(DATETIME_PARSE("29/03/2026 02:30", "DD/MM/YYYY HH:mm"))',
  'DATETIME_FORMAT(DATE_ADD("2026-10-24 02:30", 1, "days"), "YYYY-MM-DD HH:mm") & "|" & DATETIME_FORMAT(DATE_ADD("2026-10-26 02:30", -1, "days"), "YYYY-MM-DD HH:mm")',
  "{d} - DATE_ADD({d}, -45, 'days')",
  "{ts} - {d}",
  "DATETIME_DIFF({ts}, {d}, 'hours')",
  "DATETIME_DIFF({d}, \"2024-01-31\", 'months')",
  "DATETIME_DIFF({d}, \"2020-02-29\", 'years')",
  "DATETIME_DIFF({d}, \"2026-01-01\", 'days')",
  'DATETIME_FORMAT({ts}, "DD/MM/YYYY HH:mm")',
  'DATETIME_FORMAT({d}, "dddd D MMMM YYYY")',
  'DATETIME_FORMAT({ts}, "h:mm a")',
  "IS_SAME({ts}, \"2026-01-10T08:00:00Z\", 'day')",
  "IS_SAME({d}, \"2026-02-23\", 'week')",
  // Dates compared and ordered as dates, whatever writes them.
  'IF(IS_BEFORE("2024-01-01T23:00:00-05:00", "2024-01-02T01:00:00Z"), "before", "not") & "|" & IF(IS_AFTER({ts}, "2026-01-10T08:00:00Z"), "after", "not") & "|" & IF(IS_BEFORE({d}, {ts}), "before", "not") & "|" & IF(IS_BEFORE({s}, {d}), "before", "not")',
  'DATETIME_FORMAT(MIN({ts}, "2026-01-10T08:00:00Z"), "YYYY-MM-DD HH:mm") & "|" & DATETIME_FORMAT(MAX({d}, {ts}), "YYYY-MM-DD HH:mm")',
  'DATETIME_FORMAT(MAX("2024-01-01", "2024-06-01"), "YYYY-MM-DD") & "|" & DATETIME_FORMAT(MIN({d}, "2024-06-01"), "YYYY-MM-DD")',
  // Text read as dates, by TableurDB's grammar; a field's text too.
  'DATETIME_DIFF(CONCAT("2026-01-", {i} + 10), "2026-01-01", "days")',
  // Of any year from the first, as a field's own dates are; an offset passes
  // neither end of the calendar.
  'DATETIME_DIFF("0999-05-03", "0999-05-01", "days") & "|" & YEAR("0001-01-01") & "|" & YEAR("0001-01-01T00:30+02:00") & "|" & YEAR("9999-12-31T12:30-12:00")',
  // The same read from a text, one to a formula: each weighs on the page that
  // reads every formula, near what SQL Server compiles (error 8632).
  'DATETIME_DIFF(CONCAT("0999-05-0", "3"), "0999-05-01", "days")',
  'YEAR(SWITCH({i}, 3, "0001-01-01T00:30+02:00", -4, "9999-12-31T12:30-12:00", "0000-12-31"))',
  'YEAR(CONCAT("0001-01-0", "1"))',
  'DATETIME_DIFF("2026-03-01", "2026-02-28", "days") & "|" & YEAR("2026-02-30") & "|" & DATETIME_DIFF("2026-01-10T10:00:00Z", "2026-01-10 09:30", "minutes") & "|" & DATETIME_DIFF("2026-01-10T09:59:00+02:00", "2026-01-10 09:00", "minutes") & "|" & DATETIME_DIFF("2026-01-10T12:00+0530", "2026-01-10T06:30Z", "minutes")',
  "RECORD_ID()",
  // A text or a blank: MySQL once typed it binary (base64 in JSON).
  'IF({b}, "oui") & "|" & SWITCH({i}, 3, "trois")',
  // Logic, rounding to even and odd, text around a delimiter, hashes.
  'IF(TRUE(), "y", "n") & IF(FALSE(), "y", "n")',
  "IS_NOT_BLANK({s})",
  "IS_NOT_BLANK({t})",
  "EVEN({m})",
  "ODD({m})",
  "EVEN({n})",
  "ODD({n})",
  'TEXT_BEFORE({s}, " ")',
  'TEXT_AFTER({s}, " ")',
  'TEXT_BEFORE({s}, "o") & "|" & TEXT_AFTER({s}, "O") & "|" & TEXT_BEFORE({s}, "") & "|" & TEXT_AFTER({s}, "l")',
  "MID({s}, 7)",
  "SUBSTR({s}, 2, 3)",
  "MD5({s})",
  "SHA256({t})",
  "SHA512({s})",
  'MD5({t} & " ")',
  // Working days: weekends skipped, holidays written out or read; how far
  // from now; text read by a format.
  "WORKDAY({d}, 1)",
  "WORKDAY({d}, -1)",
  "WORKDAY({d}, 10)",
  "WORKDAY({d}, -7)",
  "WORKDAY({d}, 0)",
  'WORKDAY({d}, 5, "2026-03-02, 2026-03-04 2024-03-01")',
  'WORKDAY({d}, -3, "2026-02-26; 2024-02-26")',
  'WORKDAY_DIFF({d}, "2026-03-13")',
  'WORKDAY_DIFF({d}, "2026-03-13", "2026-03-02, 2026-03-04, 2026-03-07")',
  'WORKDAY_DIFF("2026-03-02", {d})',
  "TONOW({d}) - DATETIME_DIFF(TODAY(), {d})",
  'FROMNOW({ts}, "hours") - TONOW({ts}, "hours")',
  'TONOW("2100-01-01", "years") > 70',
  'DATETIME_PARSE(DATETIME_FORMAT({d}, "DD.MM.YYYY"), "DD.MM.YYYY")',
  'DATETIME_PARSE("28/02/2026 14:05", "DD/MM/YYYY HH:mm")',
  'DATETIME_PARSE("20260228235959", "YYYYMMDDHHmmss")',
  'DATETIME_PARSE("2026-07-01T10:00:00Z")',
  'DATETIME_PARSE("31/02/2026", "DD/MM/YYYY") & "|" & DATETIME_PARSE("28-02-2026", "DD/MM/YYYY") & "|" & DATETIME_PARSE("2026-02-28 7:05", "YYYY-MM-DD HH:mm")',
  // Lists: text cut at a delimiter, sorted by code point, sliced, joined.
  'ARRAY_JOIN(TEXT_SPLIT({s}, "l"), "+")',
  'COUNTALL(TEXT_SPLIT({s}, " ")) & "|" & COUNTALL(TEXT_SPLIT({t}, ","))',
  // A list's texts count as the numbers they are, one by one.
  'COUNT(TEXT_SPLIT("1,2.5,x,", ","), {i})',
  'SUM(TEXT_SPLIT("1,2.5,x,", ","))',
  'SUM(TEXT_SPLIT({s}, " "))',
  'AVERAGE(TEXT_SPLIT("1,2.5,x", ","))',
  'MIN(TEXT_SPLIT("7,2.5,x", ",")) & "|" & MAX(TEXT_SPLIT("7,2.5,x", ","))',
  'ARRAY_JOIN(TEXT_SPLIT({s}, ""), "+")',
  'ARRAY_JOIN(TEXT_SPLIT("a\\\\b\\"c\\"d", "\\""), "+")',
  'ARRAY_JOIN(ARRAY_SORT(TEXT_SPLIT("b,a,C,é,A,,b", ",")), "") & "|" & ARRAY_JOIN(ARRAY_SORT(TEXT_SPLIT("b,a,C,é,A", ","), "desc"), "")',
  // An empty text sorts last, either way: the first of the sort is no blank.
  'ARRAY_JOIN(ARRAY_SLICE(ARRAY_SORT(TEXT_SPLIT("b,,a", ",")), 1, 1), "") & "|" & ARRAY_JOIN(ARRAY_SLICE(ARRAY_SORT(TEXT_SPLIT("b,,a", ","), "desc"), 1, 1), "")',
  'ARRAY_JOIN(ARRAY_SLICE(TEXT_SPLIT("a,b,c,d,e", ","), 2, -2), "") & "|" & ARRAY_JOIN(ARRAY_SLICE(TEXT_SPLIT("a,b,c,d,e", ","), -2), "") & "|" & ARRAY_JOIN(ARRAY_SLICE(TEXT_SPLIT("a,b,c,d,e", ","), 4, 10), "") & "|" & COUNTALL(ARRAY_SLICE(TEXT_SPLIT("a,b,c", ","), 3, 2))',
  'ARRAY_JOIN(ARRAY_SLICE(TEXT_SPLIT({s}, " "), -1), "")',
  'ARRAY_JOIN(ARRAY_FLATTEN(TEXT_SPLIT({s}, " "), {t}, TEXT_SPLIT("x y", " ")), "+")',
  // JSON: scalars as text, objects as JSON, blank where nothing reads.
  'JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[1]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[0]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[2]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[3]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", ".a.b[1]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$[\\"é\\"]")',
  'LEFT(JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a"), 1) & RIGHT(JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b"), 1) & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.x") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[9]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[1].c") & "|" & JSON_EXTRACT("{not json", "$.a")',
  'JSON_EXTRACT(CONCAT("{\\"v\\": \\"", {t}, "\\"}"), "$.v")',
];

/**
 * Regular expressions, in the portable subset: the same on PostgreSQL,
 * MySQL, and MariaDB; SQL Server reads none before 2025.
 */
const REGEXES = [
  'REGEX_MATCH({s}, "^[A-Z]\\w+ \\w+$") & "|" & REGEX_MATCH({s}, "(?i)élan") & "|" & REGEX_MATCH({s}, "world")',
  'REGEX_EXTRACT({s}, "o\\s*\\w") & "|" & REGEX_EXTRACT({s}, "\\d+") & "|" & REGEX_EXTRACT({s}, "(?i)L+")',
  'REGEX_REPLACE({s}, "(\\w+) (\\w+)", "$2, $1 ($$) [$&]")',
  'REGEX_REPLACE({s}, "[aeiou]", "\\\\")',
  'REGEX_REPLACE({s}, " ", CONCAT("$1\\\\", {t}))',
  'REGEX_MATCH({t}, "^$")',
  'REGEX_REPLACE("a.b.c", "\\.", "-") & "|" & REGEX_REPLACE("x\\ny", "y$", "z") & "|" & REGEX_MATCH("ab\\n", "b$")',
];

/**
 * What Oracle reads apart from the others, all for one reason: it stores
 * no empty text, so case 2's `t` ('' elsewhere) is NULL there, and lists
 * built from it hold nothing where the others hold "" (docs/sources.md).
 */
const ORACLE_EMPTY_TEXT: Record<string, unknown[]> = {
  '{t} = "É"': [false, null, false],
  "SHA256({t})": [
    "65c74c15a686187bb6bbf9958f494fc6b80068034a659a9ad44991b08c58f2d2",
    null,
    "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c",
  ],
  'ARRAY_JOIN(ARRAY_FLATTEN(TEXT_SPLIT({s}, " "), {t}, TEXT_SPLIT("x y", " ")), "+")':
    ["Hello+World+o+x+y", "x+y", "Élan+vital+é+x+y"],
  // Alpha's cases have `t` "o" and blank: one value, not two.
  R_unique: ["1", "1", "0"],
  'ARRAY_JOIN(ARRAY_SORT({L_t}), "+") & "|" & ARRAY_JOIN(ARRAY_SORT({L_t}, "desc"), "+") & "|" & COUNTALL(ARRAY_SORT({L_n}, "desc"))':
    ["o|o|2", "é|é|1", "||0"],
};

/** An alternative: PostgreSQL takes the longest match, the others the first. */
const REGEX_AMBIGUOUS = 'REGEX_EXTRACT("ab", "a|ab")';

/**
 * Errors (ADR 0036): the value is blank, the message beside it, passed on
 * by what reads it and stopped by IS_ERROR.
 */
const ERRORS = [
  'IF({n} > 100, ERROR("trop grand"), {n})',
  'IF({n} > 100, ERROR("big: " & {s}), {n}) * 2',
  'IS_ERROR(IF({n} > 100, ERROR("x"), 1)) & "|" & IF(IS_ERROR(ERROR()), "caught", "no")',
  'SWITCH({i}, 3, ERROR("three"), -4, "minus", ERROR("other"))',
  "ERROR()",
  // An error's value is blank, whatever the formula wrote around it.
  'IF({n} > 100, ERROR("big"), "a") & "z"',
];

/** A JSON number: MySQL reads it as a double, and says so (ADR 0027). */
const JSON_NUMBER =
  'JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[4].c")';

/** What reads across the link, compared like the formulas. */
const ACROSS = [
  ...COMPUTED.map(([label]) => label),
  ...GROUP_FORMULAS,
  ...NESTED.map(([label]) => label),
];
const ACROSS_COMPARED = [
  ...ACROSS.filter((label) => !APPROXIMATE_ACROSS.includes(label)),
  ...LIST_FILTERS.map(([name]) => `filter ${name}`),
];

/**
 * Formulas MySQL and MariaDB compute in floating point: rounded to 15
 * significant digits there, and the field says it is approximate.
 */
const APPROXIMATE = [
  "SQRT({n})",
  "POWER({n}, 2)",
  "POWER(2, {m})",
  "LN({n})",
  "EXP({m})",
  "LOG({n}, 2)",
  "LOG(1000)",
  "SQRT(2) * 2",
];

/**
 * Whether two results agree as doubles do: to 13 significant digits, once
 * a rounded value has gone through more arithmetic (`SQRT(2) * 2`).
 */
function agrees(expected: unknown, actual: unknown): boolean {
  if (typeof expected !== "string" || typeof actual !== "string") {
    return expected === actual;
  }
  const [a, b] = [Number(expected), Number(actual)];
  return Math.abs(a - b) <= 1e-13 * Math.max(Math.abs(a), Math.abs(b));
}

/**
 * Oracle's NUMBER keeps no scale (7.50 is stored and read as 7.5): its
 * traces compare with decimals written without trailing zeros.
 */
function scaleFree(value: unknown): unknown {
  if (typeof value === "string" && /^-?\d+\.\d*0$/.test(value)) {
    return value.replace(/\.?0+$/, "");
  }
  if (Array.isArray(value)) return value.map(scaleFree);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, scaleFree(item)]),
    );
  }
  return value;
}

/** A trace as an engine reads it: Oracle's without its decimals' scale. */
function asRead(engine: Engine, value: unknown): unknown {
  return engine === "oracle" ? scaleFree(value) : value;
}

/** A read that failed, as the comparison shows it: code, then the cause. */
function failed(error: unknown): string {
  if (!(error instanceof AppError)) return `ERR ${String(error)}`;
  const cause = error.cause instanceof Error ? error.cause.message : "";
  return `ERR ${error.code} ${cause.split("\n")[0] ?? ""}`.trim();
}

/** What MySQL prints behind a backslash, beside a quote. */
const UNPRINTED = ["\\", "\n", "\r", "\0", "\u001a"];

/**
 * Whether SQL holds a text literal that MySQL does not read back as it
 * was written. To push a condition into the page's subquery, MySQL copies
 * the field the condition names by printing its SQL and reading it again:
 * it prints a backslash, a quote and a control character behind a
 * backslash, which a session under NO_BACKSLASH_ESCAPES reads as one more
 * character. A bound value is copied as it is.
 */
function copiedWrong(sql: string): boolean {
  for (let at = 0; at < sql.length; at += 1) {
    const quote = sql[at];
    if (quote !== "'" && quote !== '"') continue;
    for (at += 1; at < sql.length; at += 1) {
      const char = sql[at] ?? "";
      if (char === quote) {
        if (sql[at + 1] !== quote) break;
        if (quote === "'") return true;
        at += 1;
      } else if (quote === "'" && UNPRINTED.includes(char)) {
        return true;
      }
    }
  }
  return false;
}

/** A client's table with its own columns and these formulas alone. */
function withFormulas<Catalog extends EngineCatalog>(
  catalog: Catalog,
  names: readonly string[],
): Catalog {
  return {
    ...catalog,
    table: {
      ...catalog.table,
      columns: catalog.table.columns.filter(
        (column) => column.physical || names.includes(column.name),
      ),
    },
  };
}

/** A client's table with its own columns and these formulas, kept nowhere. */
function withMade<Catalog extends EngineCatalog>(
  catalog: Catalog,
  made: Readonly<Record<string, FormulaExpr>>,
): Catalog {
  const own = withFormulas(catalog, []);
  const table = {
    ...own.table,
    columns: [
      ...own.table.columns,
      ...Object.entries(made).map(([name, expr]) => ({
        id: name,
        name,
        label: name,
        fieldType: "formula" as const,
        config: { expr },
      })),
    ],
  };
  return {
    ...own,
    table,
    tables: new Map([...own.tables, [table.id, table]]),
  };
}

/** The field name a client column got when exposed (`id` becomes `f_id`). */
function columnOf(engine: EngineCatalog, physical: string): string {
  const column = engine.table.columns.find(
    (item) => item.physical?.name === physical,
  );
  if (!column) throw new Error(`no field for ${physical}`);
  return column.name;
}

/** Footer totals over `cases`, compared like the formulas. */
const FOOTER = [
  // Counts: T-SQL once counted 1 when FOR JSON wrapped `count(*)`.
  { column: "n", fn: "count_all" },
  { column: "n", fn: "count_filled" },
  { column: "n", fn: "median" },
  { column: "m", fn: "median" },
  { column: "n", fn: "avg" },
  { column: "n", fn: "sum" },
] as const;

/** Results pinned on the reference: TableurDB's semantics, written out. */
const PINNED: Record<string, unknown[]> = {
  'IF({n} > 100, ERROR("big"), "a") & "z"': ["az", "az", null],
  'ENCODE_URL_COMPONENT({s} & "/?&é~")': [
    "Hello%20World%2F%3F%26%C3%A9~",
    "%2F%3F%26%C3%A9~",
    "%C3%89lan%20vital%2F%3F%26%C3%A9~",
  ],
  'DATETIME_FORMAT({ts}, "h:mm a")': ["10:30 am", null, "12:59 am"],
  'ARRAY_JOIN({L_ts}, " / ")': ["2026-01-10 10:30", "2025-01-01 00:59", null],
  'ARRAY_JOIN(ARRAY_COMPACT({L_t}), "+")': ["o", "é", null],
  'ARRAY_JOIN(ARRAY_UNIQUE({L_dup}), "+") & "|" & ARRAY_JOIN(ARRAY_UNIQUE({L_b}))':
    ["x|true, false", "x|", "|"],
  "{L_n} + 1": ["8.25", "1000001.1", null],
  'SUM({L_n}, 1) & "|" & MAX({L_n}) & "|" & COUNTA({L_t}) & "|" & COUNTALL({L_t})':
    ["8.25|7.25|1|2", "1000001.1|1000000.1|1|1", "1||0|0"],
  LL_n: [["7.25", null], ["7.25", null], ["1000000.1"]],
  RR_dup: [["x"], ["x"], ["x"]],
  RR_first_d: ["2026-02-28", "2026-02-28", "2024-02-29"],
  RR_last_s: ["Hello World", "Hello World", "Élan vital"],
  RR_any_b: [true, true, false],
  footer: [3, 2, 500003.675, 0, 500003.675, 1000007.35],
  "filter n between": ["1", "3"],
  "filter n up to": ["1"],
  "filter d between": ["3"],
  "filter ts between": ["1", "3"],
  "filter ts one day": [],
  // Rollups on teams 1, 2, 3: n is 7.25 and empty, 1000000.10, nothing;
  // m is -2.5 and 0, 3, nothing. One value has no sample spread. A sum
  // of nothing is 0, as a count is.
  R_sum_d: ["7.25", "1000000.1", "0"],
  R_avg_d: ["-1.25", "3", null],
  R_std: ["1.7677669529663688", null, null],
  R_var: ["3.125", null, null],
  R_std_p: ["1.25", "0", null],
  R_var_p: ["1.5625", "0", null],
  LF_s: [["Hello World"], ["Élan vital"], []],
  RF_sum: ["0", "1000000.1", "0"],
  RF_count: ["1", "1", "0"],
  "{n} / {m}": ["-2.9", null, "333333.36666666666666666667"],
  "1 / ({i} + 19999)": ["0.00004999500049995", null, "0.00005001250312578145"],
  'IF(TRUE(), "y", "n") & IF(FALSE(), "y", "n")': ["yn", "yn", "yn"],
  'TEXT_BEFORE({s}, "o") & "|" & TEXT_AFTER({s}, "O") & "|" & TEXT_BEFORE({s}, "") & "|" & TEXT_AFTER({s}, "l")':
    ["Hell|||lo World", "|||", "|||an vital"],
  "WORKDAY({d}, 1)": ["2026-03-02", null, "2024-03-01"],
  "WORKDAY({d}, -1)": ["2026-02-27", null, "2024-02-28"],
  "WORKDAY({d}, 10)": ["2026-03-13", null, "2024-03-14"],
  "WORKDAY({d}, -7)": ["2026-02-19", null, "2024-02-20"],
  "WORKDAY({d}, 0)": ["2026-02-28", null, "2024-02-29"],
  'WORKDAY({d}, 5, "2026-03-02, 2026-03-04 2024-03-01")': [
    "2026-03-10",
    null,
    "2024-03-08",
  ],
  'WORKDAY({d}, -3, "2026-02-26; 2024-02-26")': [
    "2026-02-24",
    null,
    "2024-02-23",
  ],
  'WORKDAY_DIFF({d}, "2026-03-13")': ["10", null, "532"],
  'WORKDAY_DIFF({d}, "2026-03-13", "2026-03-02, 2026-03-04, 2026-03-07")': [
    "8",
    null,
    "530",
  ],
  'WORKDAY_DIFF("2026-03-02", {d})': ["-1", null, "-523"],
  "TONOW({d}) - DATETIME_DIFF(TODAY(), {d})": ["0", null, "0"],
  'FROMNOW({ts}, "hours") - TONOW({ts}, "hours")': ["0", null, "0"],
  'TONOW("2100-01-01", "years") > 70': [true, true, true],
  'DATETIME_PARSE(DATETIME_FORMAT({d}, "DD.MM.YYYY"), "DD.MM.YYYY")': [
    "2026-02-28",
    null,
    "2024-02-29",
  ],
  'DATETIME_PARSE("31/02/2026", "DD/MM/YYYY") & "|" & DATETIME_PARSE("28-02-2026", "DD/MM/YYYY") & "|" & DATETIME_PARSE("2026-02-28 7:05", "YYYY-MM-DD HH:mm")':
    ["||", "||", "||"],
  'WORKDAY_DIFF("2024-02-26", "2024-03-01", {L_d})': ["5", "4", "5"],
  'WORKDAY("2024-02-28", 1, {L_d})': ["2024-02-29", "2024-03-01", "2024-02-29"],
  'WORKDAY("2024-03-04", -2, {L_d})': [
    "2024-02-29",
    "2024-02-28",
    "2024-02-29",
  ],
  'WORKDAY_DIFF("2024-12-30", "2025-01-03", {L_ts})': ["5", "4", "5"],
  'ARRAY_JOIN(TEXT_SPLIT({s}, "l"), "+")': ["He++o Wor+d", null, "É+an vita+"],
  'JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[1]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[0]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[2]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[3]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", ".a.b[1]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$[\\"é\\"]")':
    ["x|10|true||x|accent", "x|10|true||x|accent", "x|10|true||x|accent"],
  'LEFT(JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a"), 1) & RIGHT(JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b"), 1) & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.x") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[9]") & "|" & JSON_EXTRACT("{\\"a\\": {\\"b\\": [10, \\"x\\", true, null, {\\"c\\": 1.50}]}, \\"é\\": \\"accent\\"}", "$.a.b[1].c") & "|" & JSON_EXTRACT("{not json", "$.a")':
    ["{]||||", "{]||||", "{]||||"],
  'JSON_EXTRACT(CONCAT("{\\"v\\": \\"", {t}, "\\"}"), "$.v")': ["o", "", "é"],
  [JSON_NUMBER]: ["1.50", "1.50", "1.50"],
  [REGEXES[0] ?? ""]: [
    "true|false|false",
    "false|false|false",
    "false|true|false",
  ],
  [REGEXES[1] ?? ""]: ["o W||ll", "||", "||l"],
  [REGEXES[2] ?? ""]: [
    "World, Hello ($) [Hello World]",
    null,
    "Évital, lan ($) [lan vital]",
  ],
  [REGEXES[3] ?? ""]: ["H\\ll\\ W\\rld", null, "Él\\n v\\t\\l"],
  [REGEXES[4] ?? ""]: ["Hello$1\\oWorld", null, "Élan$1\\évital"],
  [REGEXES[5] ?? ""]: [false, true, false],
  [REGEXES[6] ?? ""]: [
    "a-b-c|x\nz|false",
    "a-b-c|x\nz|false",
    "a-b-c|x\nz|false",
  ],
  [REGEX_AMBIGUOUS]: ["ab", "ab", "ab"],
  'IF({b}, "oui") & "|" & SWITCH({i}, 3, "trois")': ["oui|trois", "|", "|"],
  [ERRORS[0] ?? ""]: ["7.25", null, null],
  [`errors ${ERRORS[0] ?? ""}`]: [null, null, "trop grand"],
  [ERRORS[1] ?? ""]: ["14.5", null, null],
  [`errors ${ERRORS[1] ?? ""}`]: [null, null, "big: Élan vital"],
  [ERRORS[2] ?? ""]: ["false|caught", "false|caught", "true|caught"],
  [`errors ${ERRORS[2] ?? ""}`]: [null, null, null],
  [ERRORS[3] ?? ""]: [null, null, "minus"],
  [`errors ${ERRORS[3] ?? ""}`]: ["three", "other", null],
  [ERRORS[4] ?? ""]: [null, null, null],
  [`errors ${ERRORS[4] ?? ""}`]: ["", "", ""],
  'COUNTALL(TEXT_SPLIT({s}, " ")) & "|" & COUNTALL(TEXT_SPLIT({t}, ","))': [
    "2|1",
    "0|0",
    "2|1",
  ],
  'ARRAY_JOIN(TEXT_SPLIT({s}, ""), "+")': ["Hello World", null, "Élan vital"],
  'ARRAY_JOIN(TEXT_SPLIT("a\\\\b\\"c\\"d", "\\""), "+")': [
    "a\\b+c+d",
    "a\\b+c+d",
    "a\\b+c+d",
  ],
  'ARRAY_JOIN(ARRAY_SORT(TEXT_SPLIT("b,a,C,é,A,,b", ",")), "") & "|" & ARRAY_JOIN(ARRAY_SORT(TEXT_SPLIT("b,a,C,é,A", ","), "desc"), "")':
    ["ACabbé|ébaCA", "ACabbé|ébaCA", "ACabbé|ébaCA"],
  'ARRAY_JOIN(ARRAY_SLICE(ARRAY_SORT(TEXT_SPLIT("b,,a", ",")), 1, 1), "") & "|" & ARRAY_JOIN(ARRAY_SLICE(ARRAY_SORT(TEXT_SPLIT("b,,a", ","), "desc"), 1, 1), "")':
    ["a|b", "a|b", "a|b"],
  'ARRAY_JOIN(ARRAY_SLICE(TEXT_SPLIT("a,b,c,d,e", ","), 2, -2), "") & "|" & ARRAY_JOIN(ARRAY_SLICE(TEXT_SPLIT("a,b,c,d,e", ","), -2), "") & "|" & ARRAY_JOIN(ARRAY_SLICE(TEXT_SPLIT("a,b,c,d,e", ","), 4, 10), "") & "|" & COUNTALL(ARRAY_SLICE(TEXT_SPLIT("a,b,c", ","), 3, 2))':
    ["bcd|de|de|0", "bcd|de|de|0", "bcd|de|de|0"],
  'ARRAY_JOIN(ARRAY_SLICE(TEXT_SPLIT({s}, " "), -1), "")': [
    "World",
    null,
    "vital",
  ],
  'ARRAY_JOIN(ARRAY_FLATTEN(TEXT_SPLIT({s}, " "), {t}, TEXT_SPLIT("x y", " ")), "+")':
    ["Hello+World+o+x+y", "+x+y", "Élan+vital+é+x+y"],
  'ARRAY_JOIN(ARRAY_SORT({L_t}), "+") & "|" & ARRAY_JOIN(ARRAY_SORT({L_t}, "desc"), "+") & "|" & COUNTALL(ARRAY_SORT({L_n}, "desc"))':
    ["o+|o+|2", "é|é|1", "||0"],
  'ARRAY_JOIN(ARRAY_SORT({L_b})) & "|" & ARRAY_JOIN(ARRAY_SORT({L_d}, "desc"))':
    ["false, true|2026-02-28", "|2024-02-29", "|"],
  'COUNTALL(ARRAY_FLATTEN({L_n}, {L_n}, 1)) & "|" & SUM(ARRAY_FLATTEN({L_n}, 2))':
    ["5|9.25", "3|1000002.1", "1|2"],
  "IS_NOT_BLANK({t})": [true, false, true],
  "EVEN({m})": ["-4", "0", "4"],
  "ODD({m})": ["-3", "1", "3"],
  "EVEN({n})": ["8", null, "1000002"],
  "ODD({n})": ["9", null, "1000001"],
  'TEXT_BEFORE({s}, " ")': ["Hello", null, "Élan"],
  'TEXT_AFTER({s}, " ")': ["World", null, "vital"],
  "MID({s}, 7)": ["World", null, "ital"],
  "SUBSTR({s}, 2, 3)": ["ell", null, "lan"],
  "MD5({s})": [
    "b10a8db164e0754105b7a99be72e3fe5",
    null,
    "603aedacf76e6182a1bbc477a79f5230",
  ],
  "SHA256({t})": [
    "65c74c15a686187bb6bbf9958f494fc6b80068034a659a9ad44991b08c58f2d2",
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c",
  ],
  "SHA512({s})": [
    "2c74fd17edafd80e8447b0d46741ee243b7eb74dd2149a0ab1b9246fb30382f27e853d8585719e0e67cbda0daa8f51671064615d645ae27acb15bfb1447f459b",
    null,
    "61329ac470d6e733f4f750f304ca811ca35a779128db742333e8f31d8f24c7e23f01ace12e3df821c686e01fc8698acfc51885724cac161b03011e138ec8731c",
  ],
  'MD5({t} & " ")': [
    "236508fdc8586ad6ed73c3f5fb305fb6",
    "7215ee9c7d9dc229d2921a40e899ec5f",
    "644c0d68c55642032d90870be2b9f772",
  ],
  "1 / 3": [
    "0.33333333333333333333",
    "0.33333333333333333333",
    "0.33333333333333333333",
  ],
  "AVERAGE(1, 2, 2)": [
    "1.66666666666666666667",
    "1.66666666666666666667",
    "1.66666666666666666667",
  ],
  "{n} * {m}": ["-18.125", null, "3000000.3"],
  // Across the link: groups Alpha (cases 1, 2), Beta (case 3), Gamma (none).
  L_n: [["7.25", null], ["1000000.1"], []],
  L_b: [[true, false], [null], []],
  R_count: ["2", "1", "0"],
  R_counta: ["1", "1", "0"],
  R_counta_m: ["2", "1", "0"],
  R_counta_b: ["2", "0", "0"],
  R_counta_t: ["1", "1", "0"],
  R_avg: ["7.25", "1000000.1", null],
  R_concat: ["Hello World", "Élan vital", null],
  // A blank counts as false.
  R_and: [false, false, null],
  R_or: [true, false, null],
  '{L_s} & "|"': ["Hello World|", "Élan vital|", "|"],
  'FIND("o", {s}, 6)': ["8", null, "0"],
  'SEARCH("É", {s})': ["0", null, "1"],
  // By code point: É (U+00C9) comes after h.
  '{s} < "hello"': [true, null, false],
  '{t} = "É"': [false, false, false],
  "SECOND({ts})": ["0.25", null, "59"],
  "DATESTR({ts})": ["2026-01-10", null, "2025-01-01"],
  'DATETIME_FORMAT({d}, "dddd D MMMM YYYY")': [
    "Saturday 28 February 2026",
    null,
    "Thursday 29 February 2024",
  ],
  "{d} + 30": ["2026-03-30", null, "2024-03-30"],
  "30 + {d}": ["2026-03-30", null, "2024-03-30"],
  "{d} - 30": ["2026-01-29", null, "2024-01-30"],
  "{d} + 1.5": ["2026-03-02", null, "2024-03-02"],
  "{ts} + 1": [
    "2026-01-11T09:30:00.25+00:00",
    null,
    "2025-01-01T23:59:59+00:00",
  ],
  'DATETIME_DIFF("2026-03-01", "2026-02-01", "months") & "|" & DATETIME_DIFF("2026-07-10", "1970-07-10", "years") & "|" & DATETIME_DIFF("2026-04-03", "2026-03-27", "weeks") & "|" & DATETIME_DIFF("2026-03-30 10:00", "2026-03-28 10:00", "days") & "|" & DATETIME_DIFF("2026-03-30 10:00", "2026-03-28 10:00", "hours")':
    ["1|56|1|2|47", "1|56|1|2|47", "1|56|1|2|47"],
  'DATETIME_FORMAT(DATE_ADD("2026-03-01 00:30", 1, "months"), "YYYY-MM-DD HH:mm") & "|" & DATETIME_FORMAT(DATE_ADD("2026-03-28 10:00", 1, "days"), "YYYY-MM-DD HH:mm") & "|" & DATETIME_FORMAT(DATE_ADD("2026-10-24 10:00", 1, "weeks"), "YYYY-MM-DD HH:mm") & "|" & DATETIME_FORMAT(DATE_ADD("2026-03-28 10:00", 24, "hours"), "YYYY-MM-DD HH:mm")':
    [
      "2026-04-01 00:30|2026-03-29 10:00|2026-10-31 10:00|2026-03-29 11:00",
      "2026-04-01 00:30|2026-03-29 10:00|2026-10-31 10:00|2026-03-29 11:00",
      "2026-04-01 00:30|2026-03-29 10:00|2026-10-31 10:00|2026-03-29 11:00",
    ],
  'DATETIME_FORMAT(DATE_ADD("2026-03-28 02:30", 1, "days"), "YYYY-MM-DD HH") & "|" & DATETIME_FORMAT(DATE_ADD("2026-03-30 02:30", -1, "days"), "YYYY-MM-DD HH") & "|" & DATETIME_FORMAT("2026-03-29 02:30", "YYYY-MM-DD HH")':
    [
      "2026-03-29 03|2026-03-29 03|2026-03-29 03",
      "2026-03-29 03|2026-03-29 03|2026-03-29 03",
      "2026-03-29 03|2026-03-29 03|2026-03-29 03",
    ],
  'HOUR(CONCAT("2026-03-29 ", "02:30")) & "|" & HOUR(DATETIME_PARSE("29/03/2026 02:30", "DD/MM/YYYY HH:mm"))':
    ["3|3", "3|3", "3|3"],
  'DATETIME_FORMAT(DATE_ADD("2026-10-24 02:30", 1, "days"), "YYYY-MM-DD HH:mm") & "|" & DATETIME_FORMAT(DATE_ADD("2026-10-26 02:30", -1, "days"), "YYYY-MM-DD HH:mm")':
    [
      "2026-10-25 02:30|2026-10-25 02:30",
      "2026-10-25 02:30|2026-10-25 02:30",
      "2026-10-25 02:30|2026-10-25 02:30",
    ],
  "{d} - DATE_ADD({d}, -45, 'days')": ["45", null, "45"],
  "{ts} - {d}": ["-48", null, "307"],
  "DATE_ADD({ts}, 90, 'minutes')": [
    "2026-01-10T11:00:00.25+00:00",
    null,
    "2025-01-01T01:29:59+00:00",
  ],
  'DATETIME_DIFF("2026-03-01", "2026-02-28", "days") & "|" & YEAR("2026-02-30") & "|" & DATETIME_DIFF("2026-01-10T10:00:00Z", "2026-01-10 09:30", "minutes") & "|" & DATETIME_DIFF("2026-01-10T09:59:00+02:00", "2026-01-10 09:00", "minutes") & "|" & DATETIME_DIFF("2026-01-10T12:00+0530", "2026-01-10T06:30Z", "minutes")':
    ["1||90|-1|0", "1||90|-1|0", "1||90|-1|0"],
  'DATETIME_DIFF("0999-05-03", "0999-05-01", "days") & "|" & YEAR("0001-01-01") & "|" & YEAR("0001-01-01T00:30+02:00") & "|" & YEAR("9999-12-31T12:30-12:00")':
    ["2|1|1|9999", "2|1|1|9999", "2|1|1|9999"],
  'DATETIME_DIFF(CONCAT("0999-05-0", "3"), "0999-05-01", "days")': [
    "2",
    "2",
    "2",
  ],
  'YEAR(SWITCH({i}, 3, "0001-01-01T00:30+02:00", -4, "9999-12-31T12:30-12:00", "0000-12-31"))':
    ["1", null, "9999"],
  'YEAR(CONCAT("0001-01-0", "1"))': ["1", "1", "1"],
};

function mysqlServer(image: string, env: Record<string, string>) {
  return new GenericContainer(image)
    .withEnvironment(env)
    .withExposedPorts(3306)
    .withWaitStrategy(Wait.forLogMessage(/port: 3306/))
    .withStartupTimeout(180_000)
    .start();
}

const SA_PASSWORD = "Admin!Passw0rd-2026";

/** The same tables in T-SQL: N'' text, bits for booleans. */
const SQLSERVER_SETUP = [
  "create database erp",
  "go",
  "use erp",
  "create login reader with password = 'readerpass', check_policy = off",
  "create user reader for login reader",
  // A login whose language is not the dialect's (sources/pools.ts).
  sqlServerSkewedDefaults("reader"),
  "create table teams (id int primary key, name nvarchar(100), weight decimal(10,3))",
  "create table cases (id int primary key, n decimal(14,2), m decimal(14,2), i int, s nvarchar(100), t nvarchar(100), d date, ts datetime2(6), b bit, g int, foreign key (g) references teams(id))",
  ...[
    `insert into teams values ${GROUPS.join(", ")}`,
    `insert into cases values ${ROWS.join(", ")}`,
  ].map((sql) =>
    sql
      .replace(/'([^']*)'/g, "N'$1'")
      .replace(/\btrue\b/g, "1")
      .replace(/\bfalse\b/g, "0"),
  ),
  "grant select on cases to reader",
  "grant select on teams to reader",
  // Written to by the writes test; the read fixtures stay as they are.
  "create table ledger (id int identity primary key, label nvarchar(20) not null unique, amount decimal(10,2), qty int, paid bit, due date, at datetime2(6), team int foreign key references teams(id), note nvarchar(5), constraint ledger_most check (qty < 1000000))",
  "create table pairs (a int, b nvarchar(10), v int, primary key (a, b), foreign key (a) references teams(id))",
  "insert into ledger (label, amount, qty, paid, due, at, team, note) values (N'L1', 10.50, 1, 0, '2026-01-01', '2026-01-01 08:00:00', 1, N'x')",
  "grant select, insert, update, delete on ledger to reader",
  "grant select, insert, update, delete on pairs to reader",
  // Changes made elsewhere (ADR 0031): Change Tracking on one table.
  "alter database erp set change_tracking = on (change_retention = 1 days)",
  "create table watched (id int primary key, label nvarchar(20) check (label <> 'refused'), changed datetime2(3) not null default sysutcdatetime())",
  "alter table watched enable change_tracking",
  "insert into watched (id, label) values (1, N'a'), (2, N'b')",
  "grant select, insert, update on watched to reader",
  "grant view change tracking on watched to reader",
  // Statuses and seals (ADR 0033): rows TableurDB may change, not delete.
  "create table approvals (id int primary key, label nvarchar(20), amount decimal(10,2), due date)",
  "insert into approvals values (1, N'A1', 10.50, '2026-03-01'), (2, N'A2', 20.00, null)",
  "grant select, update on approvals to reader",
  // Field and row rules (ADR 0016) where the rows live.
  "create table staff (id int primary key, name nvarchar(20), dept nvarchar(10), salary decimal(10,2))",
  "insert into staff values (1, N'Ann', N'sales', 100.00), (2, N'Bob', N'ops', 200.00), (3, N'Cy', N'sales', 300.00), (4, N'Di', N'ops', 400.00)",
  "grant select, update on staff to reader",
  // Fields TableurDB adds (ADR 0032): a schema kept for it.
  "go",
  "create schema tableurdb_side",
  "go",
  "grant create table to reader",
  "grant alter, select, insert, update, delete on schema::tableurdb_side to reader",
].join("\n");

async function sqlServer(): Promise<StartedTestContainer> {
  const server = await new GenericContainer(
    "mcr.microsoft.com/mssql/server:2022-latest",
  )
    .withEnvironment({ ACCEPT_EULA: "Y", MSSQL_SA_PASSWORD: SA_PASSWORD })
    .withExposedPorts(1433)
    .withWaitStrategy(
      Wait.forLogMessage(/SQL Server is now ready for client connections/),
    )
    .withStartupTimeout(240_000)
    .start();
  const sqlcmd = (...args: string[]) =>
    server.exec([
      "/opt/mssql-tools18/bin/sqlcmd",
      "-S",
      "localhost",
      "-U",
      "sa",
      "-P",
      SA_PASSWORD,
      "-C",
      "-b",
      ...args,
    ]);
  // The server says it is ready a moment before sa can sign in.
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if ((await sqlcmd("-Q", "select 1")).exitCode === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  await server.exec([
    "bash",
    "-c",
    `cat > /tmp/setup.sql <<'SQL'\n${SQLSERVER_SETUP}\nSQL`,
  ]);
  const created = await sqlcmd("-i", "/tmp/setup.sql");
  expect(created.exitCode, created.output).toBe(0);
  return server;
}

const ORACLE_PASSWORD = "Admin_Passw0rd_2026";

/**
 * The same tables on Oracle, owned by `erp` and read by a dedicated
 * account given rights on them, as docs/sources.md asks: names quoted in
 * lower case, as the other engines spell them; NUMBER(1) for booleans;
 * the side table in the account's own schema.
 */
const ORACLE_TABLES = [
  'create table "teams" ("id" number(10) primary key, "name" varchar2(100), "weight" number(10,3))',
  'create table "cases" ("id" number(10) primary key, "n" number(14,2), "m" number(14,2), "i" number(10), "s" varchar2(100), "t" varchar2(100), "d" date, "ts" timestamp(6), "b" number(1) check ("b" in (0, 1)), "g" number(10) references "teams"("id"))',
  'create table "ledger" ("id" number(10) generated by default as identity (nocache) primary key, "label" varchar2(20) not null unique, "amount" number(10,2), "qty" number(10), "paid" number(1) check ("paid" in (0, 1)), "due" date, "at" timestamp(6), "team" number(10) references "teams"("id"), "note" varchar2(5), constraint "ledger_most" check ("qty" < 1000000))',
  'create table "pairs" ("a" number(10), "b" varchar2(10), "v" number(10), primary key ("a", "b"), foreign key ("a") references "teams"("id"))',
  `create table "watched" ("id" number(10) primary key, "label" varchar2(20) check ("label" <> 'refused'), "changed" timestamp(3) default sys_extract_utc(systimestamp) not null)`,
  'create trigger "watched_touch" before update on "watched" for each row begin :new."changed" := sys_extract_utc(systimestamp); end;',
  'create table "approvals" ("id" number(10) primary key, "label" varchar2(20), "amount" number(10,2), "due" date)',
  'create table "staff" ("id" number(10) primary key, "name" varchar2(20), "dept" varchar2(10), "salary" number(10,2))',
];

/** Names the suite's SQL uses, quoted for the tables above. */
const ORACLE_NAMES =
  /\b(teams|cases|ledger|pairs|watched|approvals|staff|sales|town|seller|sold|id|name|weight|label|amount|qty|paid|due|at|team|note|changed|dept|salary)\b/g;

/**
 * The suite's SQL as Oracle takes it: names quoted, dates and instants
 * typed, booleans as 0 and 1, several rows inserted one by one, one
 * statement at a time.
 */
function oracleStatements(statement: string): string[] {
  return statement
    .split(/;\s*/)
    .filter((part) => part.trim() !== "")
    .flatMap((part) => {
      const typed = part
        .replace(/'(\d{4}-\d{2}-\d{2})'/g, "date '$1'")
        .replace(
          /'(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?)'/g,
          "timestamp '$1'",
        )
        .replace(/\btrue\b/g, "1")
        .replace(/\bfalse\b/g, "0");
      const quoted = typed.replace(/'[^']*'|"[^"]*"|[A-Za-z_]+/g, (word) =>
        /^['"]/.test(word) ? word : word.replace(ORACLE_NAMES, '"$1"'),
      );
      const many = /^(insert into \S+(?: \([^)]*\))? values )(\(.*\))$/i.exec(
        quoted,
      );
      if (!many) return [quoted];
      const [, head = "", rows = ""] = many;
      return rows
        .split(/\),\s*\(/)
        .map((row) => `${head}(${row.replace(/^\(|\)$/g, "")})`);
    });
}

async function oracleServer(): Promise<StartedTestContainer> {
  const server = await new GenericContainer(
    "gvenzl/oracle-free:23-slim-faststart",
  )
    .withEnvironment({
      ORACLE_PASSWORD,
      APP_USER: "erp",
      APP_USER_PASSWORD: "erppass",
    })
    .withExposedPorts(1521)
    .withWaitStrategy(Wait.forLogMessage(/DATABASE IS READY TO USE/i))
    .withStartupTimeout(600_000)
    .start();
  const connectString = `localhost:${String(server.getMappedPort(1521))}/FREEPDB1`;
  const system = await oracledb.getConnection({
    user: "system",
    password: ORACLE_PASSWORD,
    connectString,
  });
  for (const statement of [
    "create user reader identified by readerpass quota unlimited on users",
    "grant create session, create table to reader",
    // A server whose defaults are not the dialect's (sources/oracle.ts).
    oracleSkewedDefaults("reader"),
  ]) {
    await system.execute(statement);
  }
  await system.close();
  const erp = await oracledb.getConnection({
    user: "erp",
    password: "erppass",
    connectString,
  });
  for (const statement of [
    ...ORACLE_TABLES,
    ...[
      `insert into teams values ${GROUPS.join(", ")}`,
      `insert into cases values ${ROWS.join(", ")}`,
      "insert into ledger (label, amount, qty, paid, due, at, team, note) values ('L1', 10.50, 1, 0, '2026-01-01', '2026-01-01 08:00:00', 1, 'x')",
      "insert into watched (id, label) values (1, 'a'), (2, 'b')",
      "insert into approvals values (1, 'A1', 10.50, '2026-03-01'), (2, 'A2', 20.00, null)",
      "insert into staff values (1, 'Ann', 'sales', 100.00), (2, 'Bob', 'ops', 200.00), (3, 'Cy', 'sales', 300.00), (4, 'Di', 'ops', 400.00)",
      "grant select on cases to reader",
      "grant select on teams to reader",
      "grant select, insert, update, delete on ledger to reader",
      "grant select, insert, update, delete on pairs to reader",
      "grant select, insert, update on watched to reader",
      "grant select, update on approvals to reader",
      "grant select, update on staff to reader",
    ].flatMap(oracleStatements),
  ]) {
    await erp.execute(statement);
  }
  await erp.commit();
  await erp.close();
  return server;
}

const MYSQL_TABLES = [
  "create table teams (id int primary key, name varchar(100), weight decimal(10,3))",
  "create table cases (id int primary key, n decimal(14,2), m decimal(14,2), i int, s varchar(100), t varchar(100), d date, ts datetime(6), b tinyint(1), g int, foreign key (g) references teams(id))",
  "create table ledger (id int auto_increment primary key, label varchar(20) not null unique, amount decimal(10,2), qty int, paid tinyint(1), due date, at datetime(6), team int, note varchar(5), foreign key (team) references teams(id), constraint ledger_most check (qty < 1000000))",
  "create table pairs (a int, b varchar(10), v int, primary key (a, b), foreign key (a) references teams(id))",
  "create table watched (id int primary key, label varchar(20) check (label <> 'refused'), changed datetime(3) not null default current_timestamp(3) on update current_timestamp(3))",
  "create table approvals (id int primary key, label varchar(20), amount decimal(10,2), due date)",
  "create table staff (id int primary key, name varchar(20), dept varchar(10), salary decimal(10,2))",
];

const MYSQL_NATIVE = [
  "create table native (id int primary key, t_int int, t_double double, t_text longtext, t_bit bit(8), t_bytes varbinary(8), t_blob blob, t_time time, t_year year, t_json json, t_enum enum('a','b'), t_set set('a','b'), t_point point null)",
  "insert into native values (1, 7, 2.5, 'plain', b'10101010', x'00ff', x'ff', '09:30:00', 2026, '{\"a\":1}', 'a', 'a,b', ST_GeomFromText('POINT(1 2)')), (2, 2147483647, 1e308, 'z', b'11111111', x'ffff', x'00', '23:59:59', 2155, '[]', 'b', 'b', null), (3, null, null, null, null, null, null, null, null, null, null, null, null)",
  "grant select on erp.native to 'reader'@'%'",
];

/**
 * A table of the types each engine has beyond the ones the suite's other
 * tables use: one row of plain values, one of extremes, one of nothing.
 */
const NATIVE_TABLES: Record<Engine, readonly string[]> = {
  postgres: [
    "create table native (id int primary key, t_int int, t_double double precision, t_text text, t_bytes bytea, t_uuid uuid, t_json jsonb, t_xml xml, t_inet inet, t_range int4range, t_list int[], t_point point, t_span interval)",
    "insert into native values (1, 7, 2.5, 'plain', decode('00ff', 'hex'), 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', '{\"a\":1}', '<a>1</a>', '192.0.2.1', '[1,5)', '{1,2}', '(1,2)', '1 day'), (2, 2147483647, 1e308, 'z', decode('ff', 'hex'), 'ffffffff-ffff-4fff-bfff-ffffffffffff', '[]', '<b/>', '2001:db8::1', 'empty', '{}', '(0,0)', '-1 day'), (3, null, null, null, null, null, null, null, null, null, null, null, null)",
    "grant select on native to conformance_reader",
  ],
  mysql: MYSQL_NATIVE,
  mariadb: MYSQL_NATIVE,
  sqlserver: [
    "create table native (id int primary key, t_int int, t_float float, t_real real, t_money money, t_text text, t_ntext ntext, t_image image, t_xml xml, t_guid uniqueidentifier, t_variant sql_variant, t_tree hierarchyid, t_shape geography, t_flat geometry, t_time time, t_version rowversion)",
    "insert into native (id, t_int, t_float, t_real, t_money, t_text, t_ntext, t_image, t_xml, t_guid, t_variant, t_tree, t_shape, t_flat, t_time) values (1, 7, 2.5, 1.5, 9.99, 'plain', N'plain', 0xFF, '<a>1</a>', 'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11', cast(7 as int), '/1/', geography::Point(48.85, 2.35, 4326), geometry::Point(1, 2, 0), '09:30:00')",
    "insert into native (id, t_int, t_float, t_real, t_money, t_text, t_ntext, t_image, t_xml, t_guid, t_variant, t_tree, t_shape, t_flat, t_time) values (2, 2147483647, 1.79E+308, 3.4E+38, 922337203685477.5807, 'z', N'z', 0x00, '<b/>', 'FFFFFFFF-FFFF-4FFF-BFFF-FFFFFFFFFFFF', N'text', '/', geography::Point(-89, -179, 4326), geometry::Point(-1.5, 2.5, 0), '23:59:59')",
    "insert into native (id) values (3)",
    "grant select on native to reader",
  ],
  oracle: [
    "create table native (id number(10) primary key, T_NUMBER number, T_DOUBLE binary_double, T_FLOAT binary_float, T_CLOB clob, T_NCLOB nclob, T_BLOB blob, T_RAW raw(8), T_NATIONAL nvarchar2(20), T_YEARS interval year to month, T_DAYS interval day to second, T_DATE date, T_BOOL boolean)",
    "insert into native values (1, 7, 2.5D, 1.5F, 'plain', 'plain', hextoraw('ff'), hextoraw('00ff'), 'plain', interval '1-2' year to month, interval '1 02:03:04' day to second, '2026-03-14', true)",
    "insert into native values (2, 2147483647, 1.7E308D, 3.4E38F, 'z', 'z', hextoraw('00'), hextoraw('ff'), 'z', interval '-1-0' year to month, interval '-1 00:00:00' day to second, '9999-12-31', false)",
    "insert into native (id) values (3)",
    "grant select on native to reader",
  ],
};

/**
 * What a client's tables are keyed by, a type a table, with keys at its
 * ends: one name for every engine, or each its own where it has the type.
 */
const KEY_TYPES: ReadonlyArray<{
  name: string;
  type?: string;
  own?: Partial<Record<Engine, string>>;
  keys: readonly string[];
}> = [
  { name: "int", type: "int", keys: ["1", "31", "2147483647"] },
  { name: "small", type: "smallint", keys: ["-5", "1", "32767"] },
  {
    name: "big",
    type: "bigint",
    own: { oracle: "number(19)" },
    keys: ["1", "9007199254740993", "9223372036854775807"],
  },
  {
    name: "whole",
    type: "decimal(10,0)",
    own: { oracle: "number(10)" },
    keys: ["1", "9999999999"],
  },
  {
    name: "parts",
    type: "decimal(8,2)",
    own: { oracle: "number(8,2)" },
    keys: ["1.5", "31"],
  },
  {
    name: "text",
    type: "varchar(12)",
    keys: ["0012", "B c", "ab%", "abcdefghijkl"],
  },
  { name: "fixed", type: "char(8)", keys: ["12345678", "ab"] },
  // A letter outside the column's character set is refused beside it.
  {
    name: "latin",
    own: {
      mysql: "varchar(12) character set latin1",
      mariadb: "varchar(12) character set latin1",
    },
    keys: ["abc"],
  },
  {
    name: "raw",
    own: {
      postgres: "bytea",
      mysql: "varbinary(20)",
      mariadb: "varbinary(20)",
      oracle: "raw(16)",
    },
    keys: ["0D0A", "4142"],
  },
  { name: "day", type: "date", keys: ["1999-12-31", "2026-01-02"] },
  {
    name: "uuid",
    own: { postgres: "uuid", mariadb: "uuid", sqlserver: "uniqueidentifier" },
    keys: ["a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"],
  },
];

/** The table of one key type, or none where the engine has no such type. */
function keyTable(
  engine: Engine,
  { name, type, own, keys }: (typeof KEY_TYPES)[number],
): Array<{ name: string; statements: string[] }> {
  const declared = own?.[engine] ?? type;
  if (declared === undefined) return [];
  const table = `keyed_${name}`;
  return [
    {
      name: table,
      statements: [
        `create table ${table} (k ${declared} primary key, v int)`,
        ...keys.map((key) => `insert into ${table} values ('${key}', 1)`),
        `grant select on ${table} to ${KEY_READER[engine]}`,
      ],
    },
  ];
}

const KEY_READER: Record<Engine, string> = {
  postgres: "conformance_reader",
  mysql: "'reader'@'%'",
  mariadb: "'reader'@'%'",
  sqlserver: "reader",
  oracle: "reader",
};

/**
 * A plain text beside the native types, added once the rows are in so
 * that each holds it: what a formula joins a type to, or chooses before it.
 */
const NATIVE_LABEL: Record<Engine, string> = {
  postgres: "alter table native add t_label varchar(20) default 'Label'",
  mysql: "alter table native add t_label varchar(20) default 'Label'",
  mariadb: "alter table native add t_label varchar(20) default 'Label'",
  sqlserver:
    "alter table native add t_label varchar(20) not null default 'Label'",
  oracle: "alter table native add (T_LABEL varchar2(20) default 'Label')",
};

/** Oracle's types a row's JSON refuses as they are: one LONG to a table. */
const ORACLE_ODD_TABLES = [
  "create or replace type native_point as object (x number)",
  "grant execute on native_point to reader",
  "create table native_odd (id number(10) primary key, T_LONG long, T_BFILE bfile, T_XML xmltype, T_ROWID rowid, T_UROWID urowid, T_VECTOR vector(3), T_POINT native_point, T_JSON json)",
  "insert into native_odd values (1, 'plain', bfilename('NOWHERE', 'a.txt'), xmltype('<a>plain</a>'), chartorowid('AAAAAAAAAAAAAAAAAA'), chartorowid('AAAAAAAAAAAAAAAAAA'), to_vector('[1,2,3]'), native_point(1), '{\"a\":1,\"b\":[null,\"plain\"]}')",
  "insert into native_odd (id) values (2)",
  "grant select on native_odd to reader",
  "create table native_raw (id number(10) primary key, T_LONG_RAW long raw)",
  "insert into native_raw values (1, hextoraw('ff'))",
  "grant select on native_raw to reader",
];

describe("conformance of formulas across engines", () => {
  const servers: StartedTestContainer[] = [];
  const results = new Map<Engine, Map<string, unknown[]>>();
  /** Each engine's `cases` table, and the field of each formula there. */
  const casesTables = new Map<
    Engine,
    { tableId: string; formulas: Map<string, string> }
  >();
  const refused = new Map<Engine, Map<string, string>>();
  const limited = new Map<Engine, Map<string, unknown>>();
  let db: Database;
  /** The tables' owner, for what a version before wrote (ADR 0119). */
  let ownerDb: Database;
  let close: (() => Promise<void>) | undefined;
  let pools: SourcePools | undefined;
  const key = keyRing(randomBytes(32));
  /** What the writes test needs: each source, its schema, and the base. */
  const declared = new Map<Engine, { sourceId: string; schema: string }>();
  let actorId = "";
  let baseId = "";
  /** The PostgreSQL client database, as its own administrator reaches it. */
  let erpUrl = "";
  let oracle: StartedTestContainer | undefined;
  /** Runs SQL as another application would, with the engine's administrator. */
  const outside = async (engine: Engine, statement: string) => {
    if (engine === "postgres") {
      const other = new pg.Client({ connectionString: erpUrl });
      await other.connect();
      await other.query(statement);
      await other.end();
      return;
    }
    if (engine === "oracle") {
      const erp = await oracledb.getConnection({
        user: "erp",
        password: "erppass",
        connectString: `localhost:${String(oracle?.getMappedPort(1521))}/FREEPDB1`,
      });
      try {
        for (const part of oracleStatements(statement)) {
          await erp.execute(part, [], { autoCommit: true });
        }
      } finally {
        await erp.close();
      }
      return;
    }
    const [mysqlContainer, mariadbContainer, sqlServerContainer] = servers;
    const done =
      engine === "sqlserver"
        ? await sqlServerContainer?.exec([
            "/opt/mssql-tools18/bin/sqlcmd",
            "-S",
            "localhost",
            "-U",
            "sa",
            "-P",
            SA_PASSWORD,
            "-C",
            "-b",
            "-d",
            "erp",
            "-Q",
            statement,
          ])
        : await (engine === "mysql" ? mysqlContainer : mariadbContainer)?.exec([
            engine,
            "--default-character-set=utf8mb4",
            "-uroot",
            "-prootpass",
            "erp",
            "-e",
            statement,
          ]);
    expect(done?.exitCode, done?.output).toBe(0);
  };

  /** What the client's own account reads on Oracle: one value, as text. */
  const oracleValue = async (query: string): Promise<unknown> => {
    const erp = await oracledb.getConnection({
      user: "erp",
      password: "erppass",
      connectString: `localhost:${String(oracle?.getMappedPort(1521))}/FREEPDB1`,
    });
    try {
      const result = await erp.execute<unknown[]>(query, [], {
        outFormat: oracledb.OUT_FORMAT_ARRAY,
      });
      return result.rows?.[0]?.[0];
    } finally {
      await erp.close();
    }
  };

  beforeAll(async () => {
    const [
      mysqlContainer,
      mariadbContainer,
      sqlServerContainer,
      oracleContainer,
    ] = await Promise.all([
      mysqlServer("mysql:8.4", {
        MYSQL_ROOT_PASSWORD: "rootpass",
        MYSQL_DATABASE: "erp",
      }),
      mysqlServer("mariadb:11.4", {
        MARIADB_ROOT_PASSWORD: "rootpass",
        MARIADB_DATABASE: "erp",
      }),
      sqlServer(),
      oracleServer(),
    ]);
    oracle = oracleContainer;
    servers.push(
      mysqlContainer,
      mariadbContainer,
      sqlServerContainer,
      oracleContainer,
    );
    for (const [server, client] of [
      [mysqlContainer, "mysql"],
      [mariadbContainer, "mariadb"],
    ] as const) {
      const created = await server.exec([
        client,
        // The command line's own charset would garble É on the way in.
        "--default-character-set=utf8mb4",
        "-uroot",
        "-prootpass",
        "erp",
        "-e",
        [
          "create user 'reader'@'%' identified by 'readerpass'",
          ...MYSQL_TABLES,
          `insert into teams values ${GROUPS.join(", ")}`,
          `insert into cases values ${ROWS.join(", ")}`,
          "grant select on erp.cases to 'reader'@'%'",
          "grant select on erp.teams to 'reader'@'%'",
          "insert into ledger (label, amount, qty, paid, due, at, team, note) values ('L1', 10.50, 1, 0, '2026-01-01', '2026-01-01 08:00:00', 1, 'x')",
          "grant select, insert, update, delete on erp.ledger to 'reader'@'%'",
          "grant select, insert, update, delete on erp.pairs to 'reader'@'%'",
          "insert into watched (id, label) values (1, 'a'), (2, 'b')",
          "grant select, insert, update on erp.watched to 'reader'@'%'",
          "insert into approvals values (1, 'A1', 10.50, '2026-03-01'), (2, 'A2', 20.00, null)",
          "grant select, update on erp.approvals to 'reader'@'%'",
          "insert into staff values (1, 'Ann', 'sales', 100.00), (2, 'Bob', 'ops', 200.00), (3, 'Cy', 'sales', 300.00), (4, 'Di', 'ops', 400.00)",
          "grant select, update on erp.staff to 'reader'@'%'",
          "create database tableurdb_side",
          "grant create, alter, select, insert, update, delete on tableurdb_side.* to 'reader'@'%'",
          // A server whose defaults are not the dialect's (sources/pools.ts).
          mysqlSkewedDefaults(client),
        ].join("; "),
      ]);
      expect(created.exitCode, created.output).toBe(0);
    }

    // The PostgreSQL client: a database of its own on the test server.
    const adminUrl = inject("adminUrl");
    const name = `erp_${randomBytes(4).toString("hex")}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`create database ${name}`);
    await admin
      .query(`create role conformance_reader login password 'readerpass'`)
      .catch(() => undefined);
    // A role whose defaults are not the dialect's (sources/pools.ts).
    for (const statement of postgresSkewedDefaults(
      "conformance_reader",
      name,
    )) {
      await admin.query(statement);
    }
    await admin.end();
    const clientUrl = new URL(adminUrl);
    clientUrl.pathname = `/${name}`;
    const client = new pg.Client({ connectionString: clientUrl.toString() });
    await client.connect();
    await client.query(
      "create table teams (id int primary key, name varchar(100), weight numeric(10,3))",
    );
    await client.query(
      "create table cases (id int primary key, n numeric(14,2), m numeric(14,2), i int, s varchar(100), t varchar(100), d date, ts timestamp(6), b boolean, g int references teams(id))",
    );
    await client.query(`insert into teams values ${GROUPS.join(", ")}`);
    await client.query(`insert into cases values ${ROWS.join(", ")}`);
    await client.query("grant select on cases, teams to conformance_reader");
    await client.query(
      "create table ledger (id serial primary key, label varchar(20) not null unique, amount numeric(10,2), qty int, paid boolean, due date, at timestamp(6), team int references teams(id), note varchar(5), constraint ledger_most check (qty < 1000000))",
    );
    await client.query(
      "create table pairs (a int, b varchar(10), v int, primary key (a, b), foreign key (a) references teams(id))",
    );
    await client.query(
      "insert into ledger (label, amount, qty, paid, due, at, team, note) values ('L1', 10.50, 1, false, '2026-01-01', '2026-01-01 08:00:00', 1, 'x')",
    );
    await client.query(
      "grant select, insert, update, delete on ledger, pairs to conformance_reader",
    );
    await client.query(
      "grant usage on sequence ledger_id_seq to conformance_reader",
    );
    // A column the database sets on every change, as a trigger keeps it.
    await client.query(`
      create table watched (id int primary key, label varchar(20) check (label <> 'refused'), changed timestamptz not null default clock_timestamp());
      create function touch_watched() returns trigger language plpgsql as $$ begin new.changed = clock_timestamp(); return new; end $$;
      create trigger watched_touch before update on watched for each row execute function touch_watched();
      insert into watched (id, label) values (1, 'a'), (2, 'b');
      grant select, insert, update on watched to conformance_reader;
      create table approvals (id int primary key, label varchar(20), amount numeric(10,2), due date);
      insert into approvals values (1, 'A1', 10.50, '2026-03-01'), (2, 'A2', 20.00, null);
      grant select, update on approvals to conformance_reader;
      create table staff (id int primary key, name varchar(20), dept varchar(10), salary numeric(10,2));
      insert into staff values (1, 'Ann', 'sales', 100.00), (2, 'Bob', 'ops', 200.00), (3, 'Cy', 'sales', 300.00), (4, 'Di', 'ops', 400.00);
      grant select, update on staff to conformance_reader;
      create schema tableurdb_side;
      grant usage, create on schema tableurdb_side to conformance_reader;
    `);
    await client.end();
    erpUrl = clientUrl.toString();

    const control = await createTestDatabase("conformance");
    db = control.db;
    ownerDb = control.owner.db;
    close = control.close;
    const actor = (
      await db
        .insertInto("users")
        .values({
          email: "admin@example.com",
          displayName: "Admin",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await giveInstanceRole(db, actor, "administrator");
    pools = new SourcePools({ db, key, settings, log: () => undefined });
    setSourcePools(pools);
    const deps = { db, key, settings };
    const base = await insertBase(db, actor, { name: "Conformance" });
    actorId = actor;
    baseId = base.id;

    const sources: Array<{
      engine: Engine;
      host: string;
      port: number;
      database: string;
      username: string;
      schema: string;
    }> = [
      {
        engine: "postgres",
        host: new URL(adminUrl).hostname,
        port: Number(new URL(adminUrl).port),
        database: name,
        username: "conformance_reader",
        schema: "public",
      },
      {
        engine: "mysql",
        host: "localhost",
        port: mysqlContainer.getMappedPort(3306),
        database: "erp",
        username: "reader",
        schema: "erp",
      },
      {
        engine: "mariadb",
        host: "localhost",
        port: mariadbContainer.getMappedPort(3306),
        database: "erp",
        username: "reader",
        schema: "erp",
      },
      {
        engine: "sqlserver",
        host: "localhost",
        port: sqlServerContainer.getMappedPort(1433),
        database: "erp",
        username: "reader",
        schema: "dbo",
      },
      {
        engine: "oracle",
        host: "localhost",
        port: oracleContainer.getMappedPort(1521),
        database: "FREEPDB1",
        username: "reader",
        schema: "ERP",
      },
    ];
    for (const source of sources) {
      const created = await createSource(deps, actor, {
        name: `Cases ${source.engine}`,
        engine: source.engine,
        host: source.host,
        port: source.port,
        database: source.database,
        username: source.username,
        password: "readerpass",
        tlsCa: null,
        allowPlaintext: true,
        connectionLimit: 2,
        queryTimeoutMs: 15_000,
        timeZone: "UTC",
      });
      declared.set(source.engine, {
        sourceId: created.id,
        schema: source.schema,
      });
      const {
        tableIds: [groupsId = "", tableId = ""],
      } = await exposeTables(deps, actor, {
        sourceId: created.id,
        baseId: base.id,
        tables: [
          { schema: source.schema, name: "teams" },
          { schema: source.schema, name: "cases" },
        ],
      });
      const columns = new Map<string, string>();
      const failures = new Map<string, string>();
      for (const [index, formula] of [
        ...FORMULAS,
        ...APPROXIMATE,
        JSON_NUMBER,
        ...REGEXES,
        REGEX_AMBIGUOUS,
        ...ERRORS,
      ].entries()) {
        try {
          const column = await addColumn(db, actor, tableId, {
            label: `c${String(index).padStart(3, "0")}`,
            fieldType: "formula",
            formulaSource: formula,
          });
          columns.set(formula, column.name);
        } catch (error) {
          failures.set(
            formula,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      const { engine } = await loadEngine(db, tableId, () => true);
      const values = new Map<string, unknown[]>();
      // Forty formulas per page, the client's columns with them: two
      // hundred in one query are more than SQL Server compiles (error 8632,
      // source_query_too_complex).
      const entries = [...columns];
      const withOnly = (wanted: ReadonlySet<string>): EngineCatalog => ({
        ...engine,
        table: {
          ...engine.table,
          columns: engine.table.columns.filter(
            (column) => column.physical || wanted.has(column.name),
          ),
        },
      });
      const pageOf = (wanted: ReadonlySet<string>) =>
        readPage(
          db,
          withOnly(wanted),
          {
            limit: 10,
            sort: [{ column: "f_id", direction: "asc" }],
            timeZone: "Europe/Paris",
          },
          { total: false },
        );
      for (let from = 0; from < entries.length; from += 40) {
        const chunk = entries.slice(from, from + 40);
        const wanted = new Set(chunk.map(([, column]) => column));
        const page = await pageOf(wanted).catch(() => null);
        if (!page) {
          // One formula the engine refuses fails the page: read each alone,
          // so the comparison names it, with what the engine said.
          for (const [formula, column] of chunk) {
            const alone = await pageOf(new Set([column])).catch(
              (error: unknown) => error,
            );
            const rows =
              "rows" in (alone as object)
                ? (alone as Awaited<ReturnType<typeof pageOf>>).rows
                : undefined;
            values.set(
              formula,
              rows ? rows.map((row) => row[column] ?? null) : [failed(alone)],
            );
            values.set(
              `errors ${formula}`,
              rows
                ? rows.map(
                    (row) =>
                      (
                        row.tableurdb_errors as
                          Record<string, unknown> | undefined
                      )?.[column] ?? null,
                  )
                : [failed(alone)],
            );
          }
          continue;
        }
        for (const [formula, column] of chunk) {
          values.set(
            formula,
            page.rows.map((row) => row[column] ?? null),
          );
          values.set(
            `errors ${formula}`,
            page.rows.map(
              (row) =>
                (row.tableurdb_errors as Record<string, unknown> | undefined)?.[
                  column
                ] ?? null,
            ),
          );
        }
      }
      /** A value of the comparison, or what the engine said instead. */
      const attempt = async (name: string, read: () => Promise<unknown[]>) => {
        values.set(
          name,
          await read().catch((error: unknown) => [failed(error)]),
        );
      };
      await attempt("footer", async () =>
        (
          await aggregateRows(
            db,
            engine,
            { timeZone: "Europe/Paris" },
            FOOTER.map((item) => ({
              column: columnOf(engine, item.column),
              fn: item.fn,
            })),
          )
        ).map(Number),
      );
      const firstForty = withOnly(
        new Set(entries.slice(0, 40).map(([, column]) => column)),
      );
      for (const [name, condition] of FILTERS) {
        await attempt(`filter ${name}`, async () =>
          (
            await readPage(
              db,
              firstForty,
              {
                limit: 10,
                timeZone: "Europe/Paris",
                sort: [{ column: "f_id", direction: "asc" }],
                filter: {
                  conjunction: "and",
                  conditions: [
                    {
                      ...condition,
                      column: columnOf(engine, condition.column),
                    } as never,
                  ],
                },
              },
              { total: false },
            )
          ).rows.map((row) => row.id),
        );
      }
      const described = new Map(
        describeColumns(engine).map((column) => [column.name, column]),
      );
      limited.set(
        source.engine,
        new Map(
          [...columns].map(([formula, column]) => [
            formula,
            described.get(column)?.limits ?? [],
          ]),
        ),
      );
      // Lookups and rollups on `groups`, then formulas that read them.
      await addColumn(db, actor, tableId, {
        label: "dup",
        fieldType: "formula",
        formulaSource: 'LEFT({s}, 0) & "x"',
      });
      const groupColumns = new Map<string, string>();
      for (const [label, target, fn, filter] of COMPUTED) {
        try {
          const column = await insertComputed(
            db,
            actor,
            {
              tableId: groupsId,
              label,
              relation: "cases",
              target,
              ...(fn ? { fn: fn as never } : {}),
              ...(filter ? { filter } : {}),
            },
            () => true,
          );
          groupColumns.set(label, column.name);
        } catch (error) {
          failures.set(
            label,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      for (const [index, formula] of GROUP_FORMULAS.entries()) {
        try {
          const column = await addColumn(db, actor, groupsId, {
            label: `g${String(index).padStart(3, "0")}`,
            fieldType: "formula",
            formulaSource: formula,
          });
          groupColumns.set(formula, column.name);
        } catch (error) {
          failures.set(
            formula,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      const groups = (await loadEngine(db, groupsId, () => true)).engine;
      const groupPage = (wanted: ReadonlySet<string>) =>
        readPage(
          db,
          {
            ...groups,
            table: {
              ...groups.table,
              columns: groups.table.columns.filter(
                (column) =>
                  column.physical || column.relation || wanted.has(column.name),
              ),
            },
          },
          {
            limit: 10,
            sort: [{ column: "f_id", direction: "asc" }],
            timeZone: "Europe/Paris",
          },
          { total: false },
        );
      const together = await groupPage(new Set(groupColumns.values())).catch(
        () => null,
      );
      for (const [name, column] of groupColumns) {
        await attempt(name, async () =>
          (together ?? (await groupPage(new Set([column])))).rows.map(
            (row) => row[column] ?? null,
          ),
        );
      }
      for (const [name, condition] of LIST_FILTERS) {
        const column = groupColumns.get(condition.column);
        if (!column) {
          values.set(`filter ${name}`, [`no column ${condition.column}`]);
          continue;
        }
        await attempt(`filter ${name}`, async () =>
          (
            await readPage(
              db,
              groups,
              {
                limit: 10,
                timeZone: "Europe/Paris",
                sort: [{ column: "f_id", direction: "asc" }],
                filter: {
                  conjunction: "and",
                  conditions: [{ ...condition, column } as never],
                },
              },
              { total: false },
            )
          ).rows.map((row) => row.id),
        );
      }
      for (const [label, target, fn] of NESTED) {
        try {
          const column = await insertComputed(
            db,
            actor,
            {
              tableId,
              label,
              relation: "g",
              target: groupColumns.get(target) ?? target,
              ...(fn ? { fn: fn as never } : {}),
            },
            () => true,
          );
          const nested = await readPage(
            db,
            (await loadEngine(db, tableId, () => true)).engine,
            {
              limit: 10,
              fields: [column.name],
              sort: [{ column: "f_id", direction: "asc" }],
              timeZone: "Europe/Paris",
            },
            { total: false },
          );
          values.set(
            label,
            nested.rows.map((row) => row[column.name] ?? null),
          );
        } catch (error) {
          failures.set(label, failed(error));
        }
      }
      results.set(source.engine, values);
      refused.set(source.engine, failures);
      casesTables.set(source.engine, { tableId, formulas: columns });
    }
  }, 600_000);

  afterAll(async () => {
    setSourcePools(undefined);
    await pools?.close();
    await close?.();
    await Promise.all(servers.map((server) => server.stop()));
  });

  /**
   * A table as a member reads it who is given `plain` on every row and
   * `shown` on the rows a condition keeps.
   */
  const readerOfSomeRows = async (
    tableId: string,
    member: string,
    plain: readonly string[],
    shown: string,
    condition: FilterGroup["conditions"][number],
  ) => {
    await giveOnTableOnly(db, actorId, tableId, member, "editor");
    await narrowOn(db, actorId, {
      tableId,
      userId: member,
      rowFilter: null,
      columns: [
        ...plain.map((column) => ({ column, access: "read" as const })),
        {
          column: shown,
          access: "read",
          rows: { conjunction: "and", conditions: [condition] },
        },
      ],
    });
    const { engine } = await readerEngine(db, tableId, {
      userId: member,
      bindings: await loadBindings(db, member),
    });
    return engine;
  };

  it("finds each row by what a formula shows on it, sorted or grouped by it", async () => {
    // What an engine may answer in place of rows: a kind it does not
    // sort, group or compare.
    const quiet = new Set([
      "function_unavailable",
      "invalid_filter",
      "invalid_group",
      "not_comparable",
    ]);
    const said: string[] = [];
    for (const [engine, { tableId, formulas }] of casesTables) {
      const { engine: whole } = await loadEngine(db, tableId, () => true);
      const described = new Map(
        describeColumns(whole).map((field) => [field.name, field]),
      );
      for (const [formula, name] of formulas) {
        const field = described.get(name);
        if (!field || field.error) continue;
        // The client's columns, the link among them, and this formula
        // alone: a statement of every formula is more than some compile.
        const catalog = withFormulas(whole, [name]);
        if (
          engine === "mysql" &&
          copiedWrong(
            buildReadRows(catalog, { limit: 1 }).columns.find(
              (column) => column.name === name,
            )?.sql ?? "",
          )
        )
          said.push(`mysql | ${formula} | a literal MySQL copies wrong`);
        const read = async (
          what: string,
          more: Pick<
            Parameters<typeof readPage>[2],
            "filter" | "sort" | "groupBy"
          >,
        ) => {
          try {
            const page = await readPage(
              db,
              catalog,
              { limit: 10, timeZone: "Europe/Paris", ...more },
              { total: false, ...(more.groupBy ? { groups: "starts" } : {}) },
            );
            return page.rows;
          } catch (error) {
            if (!(error instanceof AppError && quiet.has(error.code)))
              said.push(`${engine} | ${formula} | ${what}: ${failed(error)}`);
            return null;
          }
        };
        const holding = (op: FilterOperator, value?: string): FilterGroup => ({
          conjunction: "and",
          conditions: [
            { column: name, op, ...(value === undefined ? {} : { value }) },
          ],
        });
        const ids = (rows: Array<Record<string, unknown>> | null) =>
          rows
            ?.map((row) => String(row.id))
            .sort()
            .join(",");
        if (!field.noCompare)
          await read("sorted", { sort: [{ column: name, direction: "desc" }] });
        if (!field.noGroup)
          await read("grouped", {
            groupBy: [{ column: name, direction: "asc" }],
          });
        const shown = await read("read", {});
        if (!shown) continue;
        const something = shown.filter(
          (row) => row[name] !== null && row[name] !== "",
        );
        if (["text", "number", "date", "datetime"].includes(field.kind)) {
          const kept = ids(
            await read("is_not_empty", { filter: holding("is_not_empty") }),
          );
          if (kept !== undefined && kept !== ids(something))
            said.push(
              `${engine} | ${formula} | is_not_empty keeps ${kept}, the page shows ${String(ids(something))}`,
            );
        }
        if (field.kind !== "text" || field.noCompare) continue;
        for (const row of something) {
          const value = row[name];
          if (typeof value !== "string") continue;
          const found = await read("is", { filter: holding("is", value) });
          if (found && !found.some((other) => other.id === row.id))
            said.push(
              `${engine} | ${formula} | row ${row.id} is not found by ${JSON.stringify(value)}`,
            );
        }
      }
    }
    expect(said).toEqual([]);
  }, 1_800_000);

  it("compares a text field joined to each text a formula makes, or chosen beside it", async () => {
    const said: string[] = [];
    for (const [engine, { tableId, formulas }] of casesTables) {
      const { engine: whole } = await loadEngine(db, tableId, () => true);
      const described = new Map(
        describeColumns(whole).map((field) => [field.name, field]),
      );
      const textField = columnOf(whole, "t");
      const label: FormulaExpr = { op: "col", name: textField };
      // The list's separator and the text a replacement writes are texts
      // put together too.
      const split = (text: FormulaExpr): FormulaExpr => ({
        op: "call",
        fn: "text_split",
        args: [text, { op: "str", value: "l" }],
      });
      const made = new Map<string, FormulaExpr>([
        [
          "a list's separator",
          { op: "call", fn: "array_join", args: [split(label), label] },
        ],
        ["a list shown as text", split(label)],
        ["a key", { op: "call", fn: "record_id", args: [] }],
      ]);
      for (const [formula, name] of formulas) {
        const field = described.get(name);
        const column = whole.table.columns.find((item) => item.name === name);
        const expr = column && formulaExprOf(column);
        if (expr && field?.kind === "text" && !field.error)
          made.set(formula, expr);
      }
      for (const [formula, expr] of made) {
        const joined: FormulaExpr = { op: "concat", left: label, right: expr };
        const chosen: FormulaExpr = {
          op: "if",
          cond: { op: "eq", left: label, right: { op: "str", value: "x" } },
          then: expr,
          else: label,
        };
        const replaced: FormulaExpr = {
          op: "call",
          fn: "substitute",
          args: [label, { op: "str", value: "a" }, expr],
        };
        const catalog = withMade(whole, { expr, joined, chosen, replaced });
        const read = async (
          what: string,
          more: Pick<Parameters<typeof readPage>[2], "search" | "sort">,
        ) => {
          try {
            const page = await readPage(
              db,
              catalog,
              { limit: 10, timeZone: "UTC", ...more },
              { total: false },
            );
            return page.rows;
          } catch (error) {
            const refused =
              error instanceof AppError && error.code === "not_comparable";
            if (!refused)
              said.push(`${engine} | ${formula} | ${what}: ${failed(error)}`);
            return [];
          }
        };
        const shown = (row: Record<string, unknown>, name: string) =>
          typeof row[name] === "string" ? row[name] : "";
        for (const row of await read("read", {})) {
          // An error, its message empty or not, and a list are no text.
          const errors = (row.tableurdb_errors ?? {}) as Record<string, string>;
          if (errors.joined !== undefined || Array.isArray(row.expr)) continue;
          const both = shown(row, textField) + shown(row, "expr");
          if (shown(row, "joined") !== both)
            said.push(
              `${engine} | ${formula} | joined shows ${shown(row, "joined")}, not ${both}`,
            );
        }
        await read("searched", { search: "a" });
        for (const column of ["joined", "chosen", "replaced"])
          await read(`${column}, sorted`, {
            sort: [{ column, direction: "desc" }],
          });
      }
    }
    expect(said).toEqual([]);
  }, 1_800_000);

  it("filters a field a rule shows on the rows a search keeps, beside a link", async () => {
    const member = (
      await db
        .insertInto("users")
        .values({ email: "searched-rows@example.com", displayName: "Searched" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const kept = new Map<Engine, unknown>();
    for (const [engine, { tableId }] of casesTables) {
      const { engine: owned } = await loadEngine(db, tableId, () => true);
      const field = (physical: string) => columnOf(owned, physical);
      // The link read too: its subquery is what makes MySQL keep the
      // page's fields apart from its conditions, then copy them into each.
      const teams = owned.table.columns.find(
        (column) => column.physical?.name === "g",
      )?.relation?.targetTableId;
      await giveOnTableOnly(db, actorId, teams ?? "", member, "viewer");
      // To the member, `s` on the rows whose `t` holds an "o": row 1.
      const narrowed = await readerOfSomeRows(
        tableId,
        member,
        [field("id"), field("t"), field("g")],
        field("s"),
        { column: field("t"), op: "contains", value: "o" },
      );
      const fields = visibleFields(narrowed);
      const ids = async (filter: FilterGroup) => {
        try {
          const page = await readPage(
            db,
            narrowed,
            {
              filter,
              ...(fields ? { fields } : {}),
              sort: [{ column: field("id"), direction: "asc" }],
              limit: 10,
              timeZone: "UTC",
            },
            { total: false },
          );
          return page.rows.map((row) => row.id);
        } catch (error) {
          return failed(error);
        }
      };
      const linked = await readPage(
        db,
        narrowed,
        { ...(fields ? { fields } : {}), limit: 10, timeZone: "UTC" },
        { total: false },
      );
      expect(
        linked.rows.map((row) => row[field("g")]).flat().length,
        engine,
      ).toBe(3);
      const on = (op: FilterOperator, value?: string): FilterGroup => ({
        conjunction: "and",
        conditions: [
          { column: field("s"), op, ...(value === undefined ? {} : { value }) },
        ],
      });
      kept.set(engine, [
        await ids(on("is_not_empty")),
        await ids(on("is_empty")),
        await ids(on("contains", "world")),
        await ids(on("is", "Hello World")),
      ]);
    }
    for (const engine of casesTables.keys())
      expect(kept.get(engine), engine).toEqual([
        ["1"],
        ["2", "3"],
        ["1"],
        ["1"],
      ]);
  }, 300_000);

  it("computes every formula on the reference", () => {
    const reference = results.get("postgres");
    expect(refused.get("postgres")).toEqual(new Map());
    for (const formula of [...FORMULAS, ...ACROSS]) {
      expect(reference?.get(formula), formula).toHaveLength(3);
    }
    for (const [formula, expected] of Object.entries(PINNED)) {
      expect(reference?.get(formula), formula).toEqual(expected);
    }
    // PostgreSQL computes all of it exactly.
    for (const formula of [
      ...FORMULAS,
      ...APPROXIMATE,
      JSON_NUMBER,
      ...REGEXES,
      REGEX_AMBIGUOUS,
      ...ERRORS,
    ]) {
      expect(limited.get("postgres")?.get(formula), formula).toEqual([]);
    }
  });

  it.each(["mysql", "mariadb", "sqlserver", "oracle"] as const)(
    "reads the same on %s, or says it is approximate",
    (engine) => {
      // Oracle stores no empty text: '' is NULL there, and so is a
      // formula's empty result. Both read as a blank cell.
      const blank = (value: unknown): unknown =>
        engine !== "oracle"
          ? value
          : value === ""
            ? null
            : Array.isArray(value)
              ? value.map(blank)
              : value;
      const reference = new Map(
        [...(results.get("postgres") ?? [])].map(([formula, value]) => [
          formula,
          blank(value) as unknown[],
        ]),
      );
      const values = new Map(
        [...(results.get(engine) ?? [])].map(([formula, value]) => [
          formula,
          blank(value) as unknown[],
        ]),
      );
      const differences: string[] = [];
      for (const formula of [
        ...FORMULAS,
        ...ACROSS_COMPARED,
        "footer",
        ...FILTERS.map(([name]) => `filter ${name}`),
        ...ERRORS.flatMap((formula) => [formula, `errors ${formula}`]),
      ]) {
        const expected =
          engine === "oracle" && formula in ORACLE_EMPTY_TEXT
            ? ORACLE_EMPTY_TEXT[formula]
            : reference.get(formula);
        const actual = values.get(formula);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          differences.push(
            `${formula}\n    postgres: ${JSON.stringify(expected)}\n    ${engine}: ${JSON.stringify(actual)}${refused.get(engine)?.has(formula) ? ` (refused: ${refused.get(engine)?.get(formula) ?? ""})` : ""}`,
          );
        }
      }
      for (const formula of [...APPROXIMATE, ...APPROXIMATE_ACROSS]) {
        const expected = reference.get(formula) ?? [];
        const actual = values.get(formula) ?? [];
        if (
          actual.length !== expected.length ||
          expected.some((value, index) => !agrees(value, actual[index]))
        ) {
          differences.push(
            `${formula} (13 digits)\n    postgres: ${JSON.stringify(expected)}\n    ${engine}: ${JSON.stringify(actual)}${refused.get(engine)?.has(formula) ? ` (refused: ${refused.get(engine)?.get(formula) ?? ""})` : ""}`,
          );
        }
      }
      // MySQL reads a JSON number as a double: to 13 digits, and said.
      const number = values.get(JSON_NUMBER) ?? [];
      const exact = reference.get(JSON_NUMBER) ?? [];
      if (
        engine === "mysql"
          ? exact.some((value, index) => !agrees(value, number[index]))
          : JSON.stringify(number) !== JSON.stringify(exact)
      ) {
        differences.push(
          `${JSON_NUMBER}\n    postgres: ${JSON.stringify(exact)}\n    ${engine}: ${JSON.stringify(number)}`,
        );
      }
      // Regular expressions: SQL Server and Oracle refuse them, naming
      // themselves (Oracle lacks lookaheads and `(?:…)`); the others read
      // the same, but where the pattern lets them choose.
      for (const formula of [...REGEXES, REGEX_AMBIGUOUS]) {
        if (engine === "sqlserver" || engine === "oracle") {
          if (!/cannot compute/.test(refused.get(engine)?.get(formula) ?? "")) {
            differences.push(`${formula}\n    not refused on ${engine}`);
          }
          continue;
        }
        const expected =
          formula === REGEX_AMBIGUOUS
            ? ["a", "a", "a"]
            : reference.get(formula);
        if (JSON.stringify(values.get(formula)) !== JSON.stringify(expected)) {
          differences.push(
            `${formula}\n    expected: ${JSON.stringify(expected)}\n    ${engine}: ${JSON.stringify(values.get(formula))}`,
          );
        }
        const said = limited.get(engine)?.get(formula);
        const told =
          formula === REGEX_AMBIGUOUS
            ? [{ code: "regex", engine, fn: "REGEX_EXTRACT" }]
            : [];
        if (JSON.stringify(said) !== JSON.stringify(told)) {
          differences.push(
            `${formula} (limits)\n    expected: ${JSON.stringify(told)}\n    ${engine}: ${JSON.stringify(said)}`,
          );
        }
      }
      expect(differences, differences.join("\n")).toEqual([]);
      const jsonLimit = {
        code: "approximate",
        engine: "mysql",
        fn: "JSON_EXTRACT",
      };
      for (const formula of [...FORMULAS, JSON_NUMBER]) {
        expect(limited.get(engine)?.get(formula), formula).toEqual(
          engine === "mysql" && formula.includes("JSON_EXTRACT(")
            ? [jsonLimit]
            : // A list's texts say nothing of the digits they hold.
              engine === "sqlserver" && formula.startsWith("AVERAGE(TEXT_SPLIT")
              ? [{ code: "precision", engine }]
              : [],
        );
      }
      for (const formula of APPROXIMATE) {
        const fn = /^[A-Z]+/.exec(formula)?.[0];
        // On SQL Server the floating result is a wide decimal: what is
        // computed from it may be rounded too.
        expect(limited.get(engine)?.get(formula), formula).toContainEqual({
          code: "approximate",
          engine,
          fn,
        });
      }
    },
  );
  it("writes to client tables, comparing what each person saw", async () => {
    const deps = { db, key, settings };
    const services = {
      db,
      bus: { publish: () => Promise.resolve() } as never,
      log: () => undefined,
    };
    const meta = { source: "web" };
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => "ok",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const trace: unknown[] = [];
      const {
        tableIds: [ledgerId = "", pairsId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId,
        tables: [
          { schema, name: "ledger" },
          { schema, name: "pairs" },
        ],
      });
      const scopeOf = async (tableId: string) =>
        loadRowScope(
          db,
          {
            userId: actorId,
            bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
          },
          await db
            .selectFrom("dataTables")
            .selectAll()
            .where("id", "=", tableId)
            .executeTakeFirstOrThrow(),
        );
      let scope = await scopeOf(ledgerId);
      const field = (physical: string) => columnOf(scope.engine, physical);
      const read = async (ids: string[]) =>
        (
          await readPage(
            db,
            scope.engine,
            {
              rowIds: ids,
              limit: 10,
              sort: [{ column: field("id"), direction: "asc" }],
              timeZone: "UTC",
            },
            { total: false },
          )
        ).rows.map((row) =>
          Object.fromEntries(
            [
              "id",
              "label",
              "amount",
              "qty",
              "paid",
              "due",
              "at",
              "team",
              "note",
            ].map((name) => {
              const value = row[field(name)] ?? null;
              return [
                name,
                Array.isArray(value)
                  ? value.map((item: { id: unknown }) => item.id)
                  : value,
              ];
            }),
          ),
        );

      // Read-only until an administrator enables writes.
      trace.push(
        await failure(
          updateRows(
            services,
            scope,
            [{ rowId: "1", values: { [field("qty")]: "2" } }],
            meta,
          ),
        ),
      );
      for (const tableId of [ledgerId, pairsId]) {
        await setTableWrites(deps, actorId, {
          tableId,
          update: true,
          insert: true,
          delete: true,
        });
      }
      scope = await scopeOf(ledgerId);

      // A row added, its key given back by the engine.
      const [added = ""] = await createRows(
        services,
        scope,
        [
          {
            values: {
              [field("label")]: "L2",
              [field("amount")]: "7.5",
              [field("qty")]: "3",
              [field("paid")]: true,
              [field("due")]: "2026-03-01",
              [field("at")]: "2026-03-01T12:30:00.000Z",
            },
            links: [{ column: field("team"), targetIds: ["2"] }],
          },
        ],
        meta,
      );
      trace.push(added, await read([added]));

      // A text names a team by its key, or by its name; any other names none.
      const named = (template: string) =>
        linksWritten(
          services,
          scope,
          field("team"),
          { template, values: {}, linked: {} },
          [],
        ).then(
          ({ targetIds }) => targetIds,
          (error: unknown) => (error as AppError).code,
        );
      expect(
        [
          await named("2"),
          await named("Beta"),
          await named("BETA"),
          await named("nobody's"),
          await named("2, 3"),
          await named(""),
        ],
        engine,
      ).toEqual([["2"], ["2"], ["2"], "link_unknown", "invalid_relation", []]);

      // Changed as seen; refused once it moved, the row left as it was.
      await updateRows(
        services,
        scope,
        [
          {
            rowId: added,
            values: { [field("qty")]: "4", [field("note")]: "ok" },
            expected: { [field("qty")]: "3", [field("note")]: null },
          },
        ],
        meta,
      );
      trace.push(
        await failure(
          updateRows(
            services,
            scope,
            [
              {
                rowId: added,
                values: { [field("qty")]: "5" },
                expected: { [field("qty")]: "3" },
              },
            ],
            meta,
          ),
        ),
        await read([added]),
      );

      // Written with what it holds, it tells nothing outside; with one field
      // changed among others, it tells of that one.
      const told = async () =>
        (
          await sql<{ columns: string[] }>`
            select event -> 'columns' as "columns"
              from graphile_worker._private_jobs jobs,
                   json_array_elements(jobs.payload -> 'events') event
             where event ->> 'tableId' = ${ledgerId}
               and event ->> 'rowId' = ${added}
               and event ->> 'event' = 'update'
             order by jobs.id
          `.execute(db)
        ).rows.map((row) => row.columns);
      const before = (await told()).length;
      const held = {
        [field("label")]: "L2",
        [field("amount")]: "7.50",
        [field("qty")]: "4",
        [field("paid")]: true,
        [field("due")]: "2026-03-01",
        [field("at")]: "2026-03-01T12:30:00.000Z",
        [field("note")]: "ok",
      };
      const same = [{ column: field("team"), targetIds: ["2"] }];
      for (const qty of ["4", "6", "4"]) {
        await updateRows(
          services,
          scope,
          [
            {
              rowId: added,
              values: { ...held, [field("qty")]: qty },
              links: same,
            },
          ],
          meta,
        );
      }
      expect((await told()).slice(before), engine).toEqual([
        [field("qty")],
        [field("qty")],
      ]);

      // An Oracle DATE holds a time of day that a field of days neither
      // shows nor changes: writing the day keeps it. The row ends on the
      // day it had, on every engine.
      if (engine === "oracle") {
        await outside(
          engine,
          `update "ledger" set "due" = "due" + 15.5 / 24 where "id" = ${added}`,
        );
      }
      for (const day of ["2026-03-04", "2026-03-01"]) {
        await updateRows(
          services,
          scope,
          [{ rowId: added, values: { [field("due")]: day } }],
          meta,
        );
        expect((await read([added]))[0]?.due, engine).toBe(day);
        if (engine === "oracle") {
          expect(
            await oracleValue(
              `select to_char("due", 'YYYY-MM-DD HH24:MI') from "ledger" where "id" = ${added}`,
            ),
          ).toBe(`${day} 15:30`);
        }
      }

      // What the engine refuses, said plainly.
      const refused = async (
        values: Record<string, unknown>,
        links?: string[],
      ) =>
        failure(
          updateRows(
            services,
            scope,
            [
              {
                rowId: added,
                values: values as never,
                ...(links
                  ? { links: [{ column: field("team"), targetIds: links }] }
                  : {}),
              },
            ],
            meta,
          ),
        );
      trace.push(
        await refused({ [field("label")]: "L1" }),
        await refused({ [field("note")]: "abcdefgh" }),
        await refused({ [field("label")]: null }),
        await refused({ [field("qty")]: "1.5" }),
        // Each engine would round it to its column's two decimals.
        await refused({ [field("amount")]: "7.505" }),
        await refused({}, ["99"]),
        await read([added]),
      );

      // A key of two columns.
      const pairs = await scopeOf(pairsId);
      const pair = (physical: string) => columnOf(pairs.engine, physical);
      const [pairId = ""] = await createRows(
        services,
        pairs,
        [{ values: { [pair("a")]: "1", [pair("b")]: "x", [pair("v")]: "1" } }],
        meta,
      );
      await updateRows(
        services,
        pairs,
        [{ rowId: pairId, values: { [pair("v")]: "2" } }],
        meta,
      );
      // Its key is the one it was added with: given again it is no change,
      // and another is refused.
      const keyed = (b: string, v: string) =>
        updateRows(
          services,
          pairs,
          [
            {
              rowId: pairId,
              values: { [pair("a")]: "1", [pair("b")]: b, [pair("v")]: v },
            },
          ],
          meta,
        );
      expect(await failure(keyed("y", "3")), engine).toBe(
        "column_is_read_only",
      );
      expect(await keyed("x", "2"), engine).toEqual([pairId]);
      const pairRows = await readPage(
        db,
        pairs.engine,
        { limit: 10, timeZone: "UTC" },
        { total: false },
      );
      trace.push(pairRows.rows.map((row) => row[pair("v")]));
      // A page that starts after a row reads past both columns of its key,
      // in their order, as a synced table's copy reads its table.
      const past = async (after: string) =>
        (
          await readPage(
            db,
            pairs.engine,
            { limit: 10, timeZone: "UTC", after },
            { total: false },
          )
        ).rows.map((row) => row.id);
      expect(await past(pairId), engine).toEqual([]);
      expect(await past(pairId.replace('"x"', '"w"')), engine).toEqual([
        pairId,
      ]);
      // The team lists its pairs, whose ids hold two key columns: T-SQL
      // aggregates no subquery, so the ids are built before STRING_AGG.
      const teamsTable = await db
        .selectFrom("dataTables")
        .select("id")
        .where("sourceId", "=", sourceId)
        .where("externalName", "=", "teams")
        .where("deletedAt", "is", null)
        .executeTakeFirstOrThrow();
      const teams = (await loadEngine(db, teamsTable.id, () => true)).engine;
      const listing = teams.table.columns.find(
        (column) => column.relation?.targetTableId === pairsId,
      );
      const [team] = (
        await readPage(
          db,
          teams,
          { rowIds: ["1"], limit: 1, timeZone: "UTC" },
          { total: false },
        )
      ).rows;
      const teamPairs = listing
        ? (team?.[listing.name] as Array<{ label: string }> | undefined)?.map(
            (link) => link.label,
          )
        : "no link";
      // Opened as a page of their own table, they are the same.
      const opened = await readPage(
        db,
        pairs.engine,
        {
          limit: 10,
          timeZone: "UTC",
          linkedFrom: { from: teams, column: listing?.name ?? "", rowId: "1" },
        },
        { total: true },
      );
      expect(
        opened.rows.map(({ id }) => id),
        engine,
      ).toEqual([pairId]);
      expect(opened.total, engine).toBe(1);
      await deleteRows(services, pairs, [pairId], meta);
      trace.push(
        (
          await readPage(
            db,
            pairs.engine,
            { limit: 10, timeZone: "UTC" },
            { total: false },
          )
        ).rows.length,
      );

      // Every applied write is confirmed by reading its row again.
      await settleExternalWrites(db, () => undefined);
      await deleteRows(services, scope, [added], meta);
      trace.push(await read([added]));
      await settleExternalWrites(db, () => undefined);

      // The trail: each write, then its steps.
      const writes = await db
        .selectFrom("externalWrites as w")
        .select([
          "w.id",
          "w.action",
          "w.tableId",
          "w.oldValue",
          "w.newValue",
          "w.requestedAt",
        ])
        .where("w.tableId", "in", [ledgerId, pairsId])
        .orderBy("w.requestedAt")
        .orderBy("w.id")
        .execute();
      const steps = await db
        .selectFrom("externalWriteSteps")
        .select(["writeId", "step"])
        .where(
          "writeId",
          "in",
          writes.map((write) => write.id),
        )
        .execute();
      trace.push(
        writes.map((write) => [
          write.tableId === ledgerId ? "ledger" : "pairs",
          write.action,
          steps
            .filter((step) => step.writeId === write.id)
            .map((step) => step.step)
            .sort(),
        ]),
      );

      // A row of defaults only: the engine says what it requires (MySQL
      // and MariaDB take no DEFAULT VALUES).
      trace.push(
        await failure(createRows(services, scope, [{ values: {} }], meta)),
      );
      // A link given as a list of ids, as a new row's form sends it.
      const [listed = ""] = await createRows(
        services,
        scope,
        [
          {
            values: {
              [field("label")]: "L3",
              [field("team")]: ["3"] as never,
            },
          },
        ],
        meta,
      );
      trace.push((await read([listed]))[0]?.team, teamPairs);
      await deleteRows(services, scope, [listed], meta);
      // A rule of the client's own.
      trace.push(
        await failure(
          createRows(
            services,
            scope,
            [
              {
                values: { [field("label")]: "L9", [field("qty")]: 5_000_000 },
              },
            ],
            meta,
          ),
        ),
      );
      traces.set(engine, trace);
    }

    const reference = traces.get("postgres");
    expect(reference?.[0]).toBe("external_table_read_only");
    expect(reference?.[1]).toBe("2");
    expect(reference?.[2]).toEqual([
      {
        id: "2",
        label: "L2",
        // A stored number keeps its column's scale.
        amount: "7.50",
        qty: "3",
        paid: true,
        due: "2026-03-01",
        at: "2026-03-01T12:30:00+00:00",
        team: ["2"],
        note: null,
      },
    ]);
    expect(reference?.slice(3, 5)).toEqual([
      "source_conflict",
      [expect.objectContaining({ qty: "4", note: "ok" })],
    ]);
    expect(reference?.slice(5, 11)).toEqual([
      "source_value_duplicate",
      "source_value_too_long",
      "source_value_required",
      "source_value_invalid",
      "source_value_invalid",
      "source_value_reference",
    ]);
    expect(reference?.[11]).toEqual([
      expect.objectContaining({ amount: "7.50" }),
    ]);
    expect(reference?.slice(12, 15)).toEqual([["2"], 0, []]);
    const confirmed = ["applied", "confirmed"];
    expect(reference?.[15]).toEqual([
      ["ledger", "insert", confirmed],
      ["ledger", "update", confirmed],
      // What it holds, then its number changed and changed back: a write
      // that changes nothing is in the trail all the same.
      ["ledger", "update", confirmed],
      ["ledger", "update", confirmed],
      ["ledger", "update", confirmed],
      // The day written twice.
      ["ledger", "update", confirmed],
      ["ledger", "update", confirmed],
      ["ledger", "update", ["abandoned"]],
      ["ledger", "update", ["abandoned"]],
      ["ledger", "update", ["abandoned"]],
      ["ledger", "update", ["abandoned"]],
      ["pairs", "insert", confirmed],
      ["pairs", "update", confirmed],
      ["pairs", "update", confirmed],
      ["pairs", "delete", confirmed],
      ["ledger", "delete", confirmed],
    ]);
    expect(reference?.slice(16)).toEqual([
      "source_value_required",
      ["3"],
      ["x"],
      "source_value_check",
    ]);
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(asRead(engine, traces.get(engine)), engine).toEqual(
        asRead(engine, reference),
      );
    }
  }, 300_000);

  it("keeps the fields TableurDB adds in a side table, joined where the rows live", async () => {
    const deps = { db, key, settings };
    const services = {
      db,
      bus: { publish: () => Promise.resolve() } as never,
      log: () => undefined,
    };
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => "ok",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId }] of declared) {
      const trace: unknown[] = [];
      const teamsTable = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("sourceId", "=", sourceId)
        .where("externalName", "=", "teams")
        .where("deletedAt", "is", null)
        .executeTakeFirstOrThrow();
      // No side schema yet: the field is kept in TableurDB's database, by
      // the row's key (ADR 0046). A view filters on it; it never sorts.
      const remarque = await addColumn(db, actorId, teamsTable.id, {
        label: "Remarque",
        fieldType: "text",
      });
      const keptScope = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
        },
        await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", teamsTable.id)
          .executeTakeFirstOrThrow(),
      );
      trace.push(
        await failure(
          updateRows(
            services,
            keptScope,
            [
              { rowId: "1", values: { [remarque.name]: "Vue" } },
              { rowId: "3", values: { [remarque.name]: "Revue" } },
            ],
            { source: "web" },
          ),
        ),
      );
      const remarks = async (spec: Record<string, unknown> = {}) =>
        (
          await readPage(
            db,
            (await loadEngine(db, teamsTable.id, () => true)).engine,
            { limit: 10, timeZone: "UTC", ...spec },
            { total: true },
          )
        ).rows
          .map((row): [string, unknown] => [row.id, row[remarque.name] ?? null])
          .sort((left, right) => left[0].localeCompare(right[0]));
      const remarkIs = (op: string, value?: string) => ({
        filter: {
          conjunction: "and",
          conditions: [{ column: remarque.name, op, value }],
        },
      });
      trace.push(
        await remarks(),
        await remarks(remarkIs("is", "vue")),
        await remarks(remarkIs("is_empty")),
        await failure(
          remarks({ sort: [{ column: remarque.name, direction: "asc" }] }),
        ),
        // Compared under the lock of its row in TableurDB.
        await failure(
          updateRows(
            services,
            keptScope,
            [
              {
                rowId: "1",
                values: { [remarque.name]: "Tard" },
                expected: { [remarque.name]: null },
              },
            ],
            { source: "web" },
          ),
        ),
      );
      // A connection is tried with the schema named, which says whether a
      // field can go there. MySQL and MariaDB do not tell an account
      // without a right on a database whether it exists.
      const sideOf = async (sideSchema: string) =>
        (await testSourceChange(deps, { id: sourceId, sideSchema })).side;
      const hides = engine === "mysql" || engine === "mariadb";
      expect(await sideOf("no_such_schema")).toBe(
        hides ? "source_side_denied" : "source_side_missing",
      );
      expect(
        await sideOf(
          engine === "oracle"
            ? "SYSTEM"
            : engine === "sqlserver"
              ? "dbo"
              : engine === "postgres"
                ? "pg_catalog"
                : "mysql",
        ),
      ).toBe("source_side_denied");
      // On Oracle, a schema is an account: TableurDB's fields go in its own.
      const sideSchema = engine === "oracle" ? "READER" : "tableurdb_side";
      expect(await sideOf(sideSchema)).toBeUndefined();
      await updateSource(deps, actorId, { id: sourceId, sideSchema });
      // A field stays where it was made: naming a side schema moves none.
      trace.push(await remarks());
      const statut = await addColumn(db, actorId, teamsTable.id, {
        label: "Statut",
        fieldType: "single_select",
        options: ["Actif", "Pause"],
      });
      const score = await addColumn(db, actorId, teamsTable.id, {
        label: "Score",
        fieldType: "number",
      });
      const scope = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
        },
        await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", teamsTable.id)
          .executeTakeFirstOrThrow(),
      );
      // The client's table takes no writes: TableurDB's own fields do.
      trace.push(
        await failure(
          updateRows(
            services,
            scope,
            [
              {
                rowId: "1",
                values: { [statut.name]: "Actif", [score.name]: "12.50" },
                expected: { [statut.name]: null },
              },
              { rowId: "2", values: { [statut.name]: "Pause" } },
            ],
            { source: "web" },
          ),
        ),
      );
      const read = async (filter?: unknown) =>
        (
          await readPage(
            db,
            (await loadEngine(db, teamsTable.id, () => true)).engine,
            {
              limit: 10,
              timeZone: "UTC",
              sort: [{ column: score.name, direction: "desc" }],
              ...(filter ? { filter: filter as never } : {}),
            },
            { total: true },
          )
        ).rows.map((row) => [row.id, row[statut.name], row[score.name]]);
      trace.push(
        await read(),
        await read({
          conjunction: "and",
          conditions: [{ column: statut.name, op: "is", value: "Actif" }],
        }),
      );
      // A stale value is refused, as for a client's own column.
      trace.push(
        await failure(
          updateRows(
            services,
            scope,
            [
              {
                rowId: "1",
                values: { [statut.name]: "Pause" },
                expected: { [statut.name]: "Pause" },
              },
            ],
            { source: "web" },
          ),
        ),
      );
      // A colour and a place are kept beside the client's rows too, each
      // in its one spelling, and found again by the filter a map uses.
      const tint = await addColumn(db, actorId, teamsTable.id, {
        label: "Teinte",
        fieldType: "color",
      });
      const spot = await addColumn(db, actorId, teamsTable.id, {
        label: "Lieu",
        fieldType: "place",
      });
      // The table as it is now: a scope read before knows neither field.
      const widened = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
        },
        await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", teamsTable.id)
          .executeTakeFirstOrThrow(),
      );
      trace.push(
        await failure(
          updateRows(
            services,
            widened,
            [
              {
                rowId: "2",
                values: {
                  [tint.name]: "#1f3fae",
                  [spot.name]: "48.8566,2.3522",
                },
              },
            ],
            { source: "web" },
          ),
        ),
        await failure(
          updateRows(
            services,
            widened,
            [{ rowId: "3", values: { [spot.name]: "48.8566, 2.3522" } }],
            { source: "web" },
          ),
        ),
        (
          await readPage(
            db,
            (await loadEngine(db, teamsTable.id, () => true)).engine,
            {
              limit: 10,
              timeZone: "UTC",
              filter: {
                conjunction: "and",
                conditions: [{ column: spot.name, op: "is_not_empty" }],
              },
            },
            { total: true },
          )
        ).rows.map((row) => [row.id, row[tint.name], row[spot.name]]),
      );
      // A document is kept beside the client's rows too, in the engine's
      // JSON type where it has one, and a formula reads into it where
      // the rows live. Its names are in the order jsonb and MySQL's JSON
      // give them, so every engine reads the same text.
      const sheet = await addColumn(db, actorId, teamsTable.id, {
        label: "Fiche",
        fieldType: "json",
      });
      const town = await addColumn(db, actorId, teamsTable.id, {
        label: "Ville",
        fieldType: "formula",
        formulaSource: 'JSON_EXTRACT({Fiche}, "$.adresse.ville")',
      });
      const documented = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
        },
        await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", teamsTable.id)
          .executeTakeFirstOrThrow(),
      );
      // Typed otherwise, it is kept in its one spelling.
      const document = '{"n": [1, 2], "adresse": {"ville": "Lyon"}}';
      const typed = '{"n":[1,2e0],  "adresse":{"ville":"Lyon"}}';
      trace.push(
        await failure(
          updateRows(
            services,
            documented,
            [{ rowId: "2", values: { [sheet.name]: typed } }],
            { source: "web" },
          ),
        ),
        await failure(
          updateRows(
            services,
            documented,
            [{ rowId: "3", values: { [sheet.name]: "12" } }],
            { source: "web" },
          ),
        ),
        (
          await readPage(
            db,
            (await loadEngine(db, teamsTable.id, () => true)).engine,
            {
              limit: 10,
              timeZone: "UTC",
              filter: {
                conjunction: "and",
                conditions: [
                  { column: sheet.name, op: "contains", value: "Lyon" },
                ],
              },
            },
            { total: true },
          )
        ).rows.map((row) => [row.id, row[sheet.name], row[town.name]]),
        // Written again over what was read, it is still the row's.
        await failure(
          updateRows(
            services,
            documented,
            [
              {
                rowId: "2",
                values: { [sheet.name]: '{"n": []}' },
                expected: { [sheet.name]: document },
              },
            ],
            { source: "web" },
          ),
        ),
      );
      // MySQL's JSON holds no more digits than a double: a document that has
      // some is refused there, and kept whole by every other engine.
      const digits = '{"n": 0.12345678901234567890}';
      const sent = await failure(
        updateRows(
          services,
          documented,
          [{ rowId: "3", values: { [sheet.name]: digits } }],
          { source: "web" },
        ),
      );
      expect(sent, engine).toBe(
        engine === "mysql" ? "source_value_invalid" : "ok",
      );
      if (engine !== "mysql") {
        const kept = await readPage(
          db,
          (await loadEngine(db, teamsTable.id, () => true)).engine,
          {
            limit: 10,
            timeZone: "UTC",
            filter: {
              conjunction: "and",
              conditions: [
                { column: sheet.name, op: "contains", value: "0.1" },
              ],
            },
          },
          { total: true },
        );
        expect(
          kept.rows.map((row) => row[sheet.name]),
          engine,
        ).toEqual([digits]);
        expect(
          await failure(
            updateRows(
              services,
              documented,
              [{ rowId: "3", values: { [sheet.name]: null } }],
              { source: "web" },
            ),
          ),
        ).toBe(sent);
      }
      // A lookup from the cases reads it through their link.
      const casesId = (
        await db
          .selectFrom("dataTables")
          .select("id")
          .where("sourceId", "=", sourceId)
          .where("externalName", "=", "cases")
          .where("deletedAt", "is", null)
          .executeTakeFirstOrThrow()
      ).id;
      const relation = (
        await loadEngine(db, casesId, () => true)
      ).engine.table.columns.find(
        (column) => column.relation?.targetTableId === teamsTable.id,
      );
      const looked = await insertComputed(
        db,
        actorId,
        {
          tableId: casesId,
          label: "Statut équipe",
          relation: relation?.name ?? "",
          target: statut.name,
        },
        () => true,
      );
      // Of the cases, the fields made here alone: with every formula the
      // suite gave them, a page is more than SQL Server compiles (8632).
      const pageOf = async (tableId: string, made?: readonly string[]) => {
        const whole = (await loadEngine(db, tableId, () => true)).engine;
        return (
          await readPage(
            db,
            made ? withFormulas(whole, made) : whole,
            {
              limit: 3,
              timeZone: "UTC",
              sort: [{ column: "f_id", direction: "asc" }],
            },
            { total: false },
          )
        ).rows;
      };
      trace.push(
        (await pageOf(casesId, [looked.name])).map((row) => row[looked.name]),
      );
      // A column the client drops stops what reads it, and nothing else:
      // the cases' page goes on while nothing there names it.
      await outside(engine, "alter table teams add spare int");
      await refreshExposedTable(deps, actorId, teamsTable.id);
      const spare = (
        await loadEngine(db, teamsTable.id, () => true)
      ).engine.table.columns.find(
        (column) => column.physical?.name.toLowerCase() === "spare",
      );
      await outside(engine, "alter table teams drop column spare");
      trace.push(
        (await pageOf(casesId, [looked.name])).map((row) => row[looked.name]),
        await failure(pageOf(teamsTable.id)),
      );
      const spared = await insertComputed(
        db,
        actorId,
        {
          tableId: casesId,
          label: "Réserve équipe",
          relation: relation?.name ?? "",
          target: spare?.name ?? "",
        },
        () => true,
      );
      const both = [looked.name, spared.name];
      trace.push(await failure(pageOf(casesId, both)));
      // The cases' own refresh puts right the table they link to.
      const refreshed = await refreshExposedTable(deps, actorId, casesId);
      trace.push(
        refreshed.added.length,
        refreshed.removed.length,
        (await pageOf(casesId, both)).map((row) => [
          row[looked.name],
          row[spared.name],
        ]),
        await failure(pageOf(teamsTable.id)),
      );
      traces.set(engine, trace);
    }
    const reference = traces.get("postgres");
    const remarked = [
      ["1", "Vue"],
      ["2", null],
      ["3", "Revue"],
    ];
    expect(reference?.slice(0, 18)).toEqual([
      "ok",
      remarked,
      [["1", "Vue"]],
      [["2", null]],
      "control_plane_sort",
      "source_conflict",
      remarked,
      "ok",
      [
        ["1", "Actif", "12.5"],
        ["2", "Pause", null],
        ["3", null, null],
      ],
      [["1", "Actif", "12.5"]],
      "source_conflict",
      "ok",
      "invalid_cell",
      [["2", "#1f3fae", "48.8566,2.3522"]],
      "ok",
      "invalid_cell",
      [["2", '{"n": [1, 2], "adresse": {"ville": "Lyon"}}', "Lyon"]],
      "ok",
    ]);
    const looked = reference?.[18] as unknown[];
    expect(looked).toHaveLength(3);
    expect(reference?.slice(19)).toEqual([
      looked,
      "source_schema_changed",
      "source_schema_changed",
      0,
      1,
      looked.map((value) => [value, []]),
      "ok",
    ]);
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(asRead(engine, traces.get(engine)), engine).toEqual(
        asRead(engine, reference),
      );
    }
  }, 300_000);

  it("tells changes other applications make, once each", async () => {
    const deps = { db, key, settings };
    const { bus, published } = recordingBus();
    const watchDeps = { db, bus, log: () => undefined };
    const services = { db, bus, log: () => undefined };
    const told = () =>
      published
        .map(
          (item) =>
            item.message as { type: string; op?: string; rowIds?: string[] },
        )
        .filter((message) => message.type === "rows")
        .map((message) => [message.op, message.rowIds])
        .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId,
        tables: [{ schema, name: "watched" }],
      });
      await setTableWrites(deps, actorId, {
        tableId,
        update: true,
        insert: true,
        delete: false,
      });
      // SQL Server tells by Change Tracking; the others by their column.
      await setTableWatch(
        deps,
        actorId,
        engine === "sqlserver"
          ? { tableId, method: "change_tracking", intervalSeconds: 5 }
          : {
              tableId,
              method: "column",
              column: "changed",
              intervalSeconds: 5,
            },
      );
      const trace: unknown[] = [];
      published.length = 0;
      // The first check takes its bearings: nothing there is a change.
      trace.push(await runWatch(watchDeps, tableId), told());
      published.length = 0;
      for (const statement of [
        "update watched set label = 'x' where id = 1",
        "insert into watched (id, label) values (3, 'c')",
        "delete from watched where id = 2",
      ]) {
        await outside(engine, statement);
      }
      trace.push(await runWatch(watchDeps, tableId), told());
      const watch = await db
        .selectFrom("externalWatches")
        .select(["changes", "errorCode"])
        .where("tableId", "=", tableId)
        .executeTakeFirstOrThrow();
      trace.push(watch);
      // Nothing more happened: a check finds nothing again.
      published.length = 0;
      await runWatch(watchDeps, tableId);
      trace.push(told());
      // TableurDB's own write sent its events already: not told again.
      const scope = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
        },
        await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", tableId)
          .executeTakeFirstOrThrow(),
      );
      const label = columnOf(scope.engine, "label");
      await updateRows(
        services,
        scope,
        [{ rowId: "1", values: { [label]: "own" } }],
        { source: "web" },
      );
      published.length = 0;
      await runWatch(watchDeps, tableId);
      trace.push(told());
      // Nor does a row TableurDB added.
      await createRows(
        services,
        scope,
        [{ values: { [columnOf(scope.engine, "id")]: "5", [label]: "added" } }],
        { source: "web" },
      );
      published.length = 0;
      await runWatch(watchDeps, tableId);
      trace.push(told());
      // A change another application makes after TableurDB's own is told.
      // MySQL's column keeps milliseconds: the two must not share one.
      const later =
        engine === "mysql" || engine === "mariadb"
          ? ", changed = changed + interval 1 second"
          : "";
      await updateRows(
        services,
        scope,
        [{ rowId: "1", values: { [label]: "own again" } }],
        { source: "web" },
      );
      await outside(
        engine,
        `update watched set label = 'theirs'${later} where id = 1`,
      );
      published.length = 0;
      await runWatch(watchDeps, tableId);
      trace.push(told());
      // So is one that comes after an edit its database refused.
      await expect(
        updateRows(
          services,
          scope,
          [{ rowId: "1", values: { [label]: "refused" } }],
          { source: "web" },
        ),
        engine,
      ).rejects.toThrow();
      await outside(
        engine,
        `update watched set label = 'theirs again'${later} where id = 1`,
      );
      published.length = 0;
      await runWatch(watchDeps, tableId);
      trace.push(told());
      await outside(engine, "delete from watched where id = 5");
      traces.set(engine, trace);
    }
    const byColumn = [
      5,
      [],
      5,
      // A column tells no delete.
      [
        ["insert", ["3"]],
        ["update", ["1"]],
      ],
      { changes: 2, errorCode: null },
      [],
      [],
      [],
      [["update", ["1"]]],
      [["update", ["1"]]],
    ];
    for (const engine of ["postgres", "mysql", "mariadb", "oracle"] as const) {
      expect(traces.get(engine), engine).toEqual(byColumn);
    }
    expect(traces.get("sqlserver")).toEqual([
      5,
      [],
      5,
      [
        ["delete", ["2"]],
        ["insert", ["3"]],
        ["update", ["1"]],
      ],
      { changes: 3, errorCode: null },
      [],
      [],
      [],
      [["update", ["1"]]],
      [["update", ["1"]]],
    ]);
  }, 300_000);

  it("reads a table by its name, and finds one by a piece of it", async () => {
    const deps = { db, key, settings };
    for (const [engine, { sourceId, schema }] of declared) {
      const named = (table: string) =>
        engine === "oracle" ? table.toUpperCase() : table;
      const teams = engine === "oracle" ? "teams" : named("teams");
      const found = await namedSourceTables(deps, sourceId, [
        { schema, name: teams },
        { schema, name: "never_there" },
        { schema: "elsewhere", name: teams },
      ]);
      expect(
        found.map((table) => table.name),
        engine,
      ).toEqual([teams]);
      expect(found[0]?.primaryKey, engine).toEqual(["id"]);
      const search = await listSourceTables(deps, sourceId, {
        scope: { search: "TEAM" },
      });
      expect(
        search.tables.map((table) => table.name),
        engine,
      ).toEqual([teams]);
      expect(search.truncated, engine).toBe(false);
      for (const text of ["%", "'"]) {
        const nothing = await listSourceTables(deps, sourceId, {
          scope: { search: text },
        });
        expect(nothing.tables, `${engine} ${text}`).toEqual([]);
      }
    }
  }, 120_000);

  it("hides no change behind a row dated ahead, and tells that row once", async () => {
    const deps = { db, key, settings };
    const { bus, published } = recordingBus();
    const watchDeps = { db, bus, log: () => undefined };
    const told = () => {
      const seen = published
        .map(
          (item) =>
            item.message as { type: string; op?: string; rowIds?: string[] },
        )
        .filter(
          (message) => message.type === "rows" && message.op !== "refresh",
        )
        .map((message) => [message.op, message.rowIds]);
      published.length = 0;
      return seen;
    };
    const shape: Record<Engine, { id: string; at: string; to: string }> = {
      postgres: { id: "int", at: "timestamptz", to: "conformance_reader" },
      mysql: { id: "int", at: "datetime(3)", to: "'reader'@'%'" },
      mariadb: { id: "int", at: "datetime(3)", to: "'reader'@'%'" },
      sqlserver: { id: "int", at: "datetime2(3)", to: "reader" },
      oracle: { id: "number(10)", at: "timestamp(3)", to: "reader" },
    };
    const now: Record<Engine, string> = {
      postgres: "clock_timestamp()",
      mysql: "current_timestamp(3)",
      mariadb: "current_timestamp(3)",
      sqlserver: "sysutcdatetime()",
      oracle: "sys_extract_utc(systimestamp)",
    };
    const days = (engine: Engine, count: number) => {
      const from = now[engine];
      if (engine === "postgres")
        return `${from} + interval '${String(count)} days'`;
      if (engine === "sqlserver")
        return `dateadd(day, ${String(count)}, ${from})`;
      if (engine === "oracle")
        return `${from} + numtodsinterval(${String(count)}, 'DAY')`;
      return `${from} + interval ${String(count)} day`;
    };
    const earlier = (engine: Engine) => {
      const from = now[engine];
      if (engine === "postgres") return `${from} - interval '30 seconds'`;
      if (engine === "sqlserver") return `dateadd(second, -30, ${from})`;
      if (engine === "oracle") return `${from} - numtodsinterval(30, 'SECOND')`;
      return `${from} - interval 30 second`;
    };
    const expected = [
      [],
      [["update", ["1"]]],
      [["update", ["2"]]],
      "source_watch_future",
      [],
      [["update", ["1"]]],
      [["update", ["2"]]],
      [],
      [["update", ["1"]]],
      [],
      "source_watch_future",
      [["update", ["1"]]],
      [],
      "source_watch_future",
      [["update", ["1"]]],
    ];
    for (const [engine, { sourceId, schema }] of declared) {
      const { id, at, to } = shape[engine];
      const target =
        engine === "mysql" || engine === "mariadb" ? "erp.dated" : "dated";
      await outside(
        engine,
        `create table dated (id ${id} primary key, changed ${at} not null)`,
      );
      await outside(engine, `grant select, update on ${target} to ${to}`);
      await outside(
        engine,
        `insert into dated (id, changed) values (1, ${now[engine]})`,
      );
      await outside(
        engine,
        `insert into dated (id, changed) values (2, ${now[engine]})`,
      );
      const set = (row: number, value: string) =>
        outside(
          engine,
          `update dated set changed = ${value} where id = ${String(row)}`,
        );
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId,
        tables: [{ schema, name: engine === "oracle" ? "DATED" : "dated" }],
      });
      const watchOn = () =>
        setTableWatch(deps, actorId, {
          tableId,
          method: "column",
          column: "changed",
          intervalSeconds: 5,
        });
      const stored = () =>
        db
          .selectFrom("externalWatches")
          .select(["cursor", "errorCode"])
          .where("tableId", "=", tableId)
          .executeTakeFirstOrThrow();
      const check = async () => {
        await runWatch(watchDeps, tableId);
        return told();
      };
      await watchOn();
      const trace: unknown[] = [await check()];
      await set(1, now[engine]);
      trace.push(await check());
      await set(2, days(engine, 400));
      trace.push(await check(), (await stored()).errorCode);
      // Nothing changed: the row dated ahead is not told again.
      trace.push(await check());
      await set(1, now[engine]);
      trace.push(await check());
      // It changed: it is told again.
      await set(2, days(engine, 500));
      trace.push(await check());
      trace.push(await check());
      // A commit that lands behind the cursor, within the window.
      await set(1, earlier(engine));
      trace.push(await check());
      // A cursor an earlier version left past the clock is brought back.
      const { cursor } = await stored();
      const held = cursor as { future: Record<string, string> };
      await db
        .updateTable("externalWatches")
        .set({
          cursor: { ...held, at: held.future["2"] ?? null, future: undefined },
        })
        .where("tableId", "=", tableId)
        .execute();
      trace.push(await check(), (await stored()).errorCode);
      await set(1, now[engine]);
      trace.push(await check());
      // Watching a table that already holds a row dated ahead.
      await setTableWatch(deps, actorId, {
        tableId,
        method: null,
        intervalSeconds: 5,
      });
      await watchOn();
      trace.push(await check(), (await stored()).errorCode);
      await set(1, now[engine]);
      trace.push(await check());
      expect(trace, engine).toEqual(expected);
    }
  }, 300_000);

  it("seals locked client rows and tells a change made elsewhere", async () => {
    const deps = { db, key, settings };
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => "ok",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const trace: unknown[] = [];
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId,
        tables: [{ schema, name: "approvals" }],
      });
      await setTableWrites(deps, actorId, {
        tableId,
        update: true,
        insert: false,
        delete: false,
      });
      const table = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow();
      const scope = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
        },
        table,
      );
      const owner = { ...scope, role: "owner" as const };
      const field = (physical: string) => columnOf(scope.engine, physical);
      const told: unknown[] = [];
      const sealDeps = {
        db,
        log: () => undefined,
        notify: (items: unknown[]) => {
          told.push(...items);
          return Promise.resolve();
        },
      };
      const state = () =>
        db
          .selectFrom("externalStatuses")
          .select(["status", "fingerprint", "sealed", "drift"])
          .where("tableId", "=", tableId)
          .where("rowId", "=", "1")
          .executeTakeFirst();
      const byPhysical = (values: unknown) =>
        Object.fromEntries(
          Object.entries((values ?? {}) as Record<string, unknown>).map(
            ([name, value]) => [
              scope.engine.table.columns.find((column) => column.name === name)
                ?.physical?.name ?? name,
              value,
            ],
          ),
        );
      const statuses = async () => {
        const rows = (
          await readPage(
            db,
            scope.engine,
            { rowIds: ["1", "2"], limit: 10, timeZone: "UTC" },
            { total: false },
          )
        ).rows;
        const drifts = await attachExternalStatuses(db, scope.engine, rows);
        return rows
          .sort((left, right) => left.id.localeCompare(right.id))
          .map((row) => [
            row.id,
            row.tableurdb_status,
            drifts
              .get(row.id)
              ?.fields.map((name) => Object.keys(byPhysical({ [name]: 1 }))[0]),
          ]);
      };
      const status = (rowId: string, next: "submitted" | "locked" | "draft") =>
        failure(changeStatus(services, owner, rowId, next, { source: "web" }));
      const sign = () =>
        failure(
          transitionExternalRow(db, {
            userId: actorId,
            role: "owner",
            table,
            rowId: "1",
            transitionKey: "sign",
            meaning: "Approuvé",
            proved: "password",
            source: "web",
            depth: 0,
          }),
        );
      const edit = (rowId: string) =>
        failure(
          updateRows(
            services,
            scope,
            [{ rowId, values: { [field("label")]: `${rowId}b` } }],
            { source: "web" },
          ),
        );

      // Every row of a keyed client table is a draft until submitted.
      trace.push(await statuses());
      // Locking needs a submitted row, and an owner.
      trace.push(await status("1", "locked"));
      trace.push(await status("1", "submitted"));
      trace.push(
        await failure(
          transitionExternalRow(db, {
            userId: actorId,
            role: "editor",
            table,
            rowId: "1",
            transitionKey: "lock",
            source: "web",
            depth: 0,
          }),
        ),
      );
      trace.push(await status("1", "locked"));
      const locked = await state();
      trace.push(
        locked?.status,
        /^[0-9a-f]{64}$/.test(locked?.fingerprint ?? ""),
      );
      const sealedRow = byPhysical(locked?.sealed);
      // An Oracle DATE seals its time of day too (ADR 0184): midnight here,
      // checked, then its day compared with the other engines'.
      if (engine === "oracle") {
        expect(sealedRow.due, engine).toBe("2026-03-01 00:00:00");
        sealedRow.due = "2026-03-01";
      }
      trace.push(sealedRow);
      // TableurDB refuses its own writes to a locked row, not to the others.
      trace.push(await edit("1"), await edit("2"));
      // Nothing moved: a check finds nothing to tell.
      trace.push(await checkSeals(sealDeps, { tableId, rowIds: ["1"] }));
      trace.push((await state())?.drift ?? null, told.length);

      // Another application changes the locked row.
      await outside(engine, "update approvals set amount = 11.25 where id = 1");
      await checkSeals(sealDeps);
      trace.push(
        byPhysical(
          Object.fromEntries(
            (
              ((await state())?.drift as { fields?: string[] } | null)
                ?.fields ?? []
            ).map((name) => [name, true]),
          ),
        ),
      );
      trace.push(
        told.length > 0,
        (told[0] as { kind?: string } | undefined)?.kind,
      );
      trace.push(await statuses());
      // Signing compares first: the row no longer holds what was sealed.
      trace.push(await sign());
      // Put back, the row is told restored, and may be signed.
      await outside(engine, "update approvals set amount = 10.50 where id = 1");
      await checkSeals(sealDeps, { tableId, rowIds: ["1"] });
      trace.push((await state())?.drift ?? null);
      trace.push(await sign());
      const signature = await db
        .selectFrom("rowSignatures")
        .select(["recordId", "fingerprint", "meaning"])
        .where("tableId", "=", tableId)
        .executeTakeFirst();
      trace.push(
        signature?.recordId,
        signature?.meaning,
        signature?.fingerprint === locked?.fingerprint,
      );
      trace.push((await state())?.status, await edit("1"));
      // Deleted elsewhere: told missing.
      await outside(engine, "delete from approvals where id = 1");
      await checkSeals(sealDeps, { tableId, rowIds: ["1"] });
      trace.push((await state())?.drift);
      // An owner unlocks: the row is a draft again, the trail stays.
      trace.push(await status("1", "draft"));
      trace.push((await state()) ?? null);
      const events = await db
        .selectFrom("externalStatusEvents")
        .select(["action", "userId", "fingerprint"])
        .where("tableId", "=", tableId)
        .where("rowId", "=", "1")
        .orderBy("at")
        .orderBy("id")
        .execute();
      trace.push(
        events.map((event) => [
          event.action,
          event.userId === null ? "check" : "person",
          event.fingerprint === null
            ? null
            : event.fingerprint === locked?.fingerprint,
        ]),
      );
      if (engine === "postgres") {
        // A lock waits for a write recorded before it, then seals.
        trace.push(await status("2", "submitted"));
        const write = await db
          .insertInto("externalWrites")
          .values({
            userId: actorId,
            tableId,
            sourceId,
            rowId: "2",
            action: "update",
            oldValue: {},
            newValue: {},
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        const started = Date.now();
        const locking = status("2", "locked");
        await new Promise((resolve) => setTimeout(resolve, 600));
        // Meanwhile the row reads locked: a write checking now is refused.
        trace.push(
          await failure(
            updateRows(
              services,
              scope,
              [{ rowId: "2", values: { [field("label")]: "late" } }],
              { source: "web" },
            ),
          ),
        );
        await db
          .insertInto("externalWriteSteps")
          .values({ writeId: write.id, step: "abandoned", detail: null })
          .execute();
        trace.push(await locking, Date.now() - started >= 600);
        trace.push(await status("2", "draft"));
      }
      // A signature shows while the row holds what it signed, in any
      // state: a write TableurDB makes once the row is open hides it.
      const shown = async () => {
        const { rows } = await readPage(
          db,
          scope.engine,
          { rowIds: ["2"], limit: 10, timeZone: "UTC" },
          { total: false },
        );
        const [row] = await attachSignatures(
          db,
          { id: tableId, external: true },
          rows,
        );
        return row?.tableurdb_signature?.meaning ?? null;
      };
      expect(await status("2", "submitted"), engine).toBe("ok");
      expect(await status("2", "locked"), engine).toBe("ok");
      expect(
        await failure(
          transitionExternalRow(db, {
            userId: actorId,
            role: "owner",
            table,
            rowId: "2",
            transitionKey: "sign",
            meaning: "Vu",
            proved: "password",
            source: "web",
            depth: 0,
          }),
        ),
        engine,
      ).toBe("ok");
      expect(await shown(), engine).toBe("Vu");
      expect(await status("2", "draft"), engine).toBe("ok");
      expect(await shown(), engine).toBe("Vu");
      await updateRows(
        services,
        scope,
        [{ rowId: "2", values: { [field("label")]: "2c" } }],
        { source: "web" },
      );
      expect(await shown(), engine).toBeNull();
      traces.set(engine, trace);
      // Back for the next engine's run, should the suite be repeated.
      await outside(
        engine,
        engine === "sqlserver"
          ? "insert into approvals values (1, N'A1', 10.50, '2026-03-01')"
          : "insert into approvals values (1, 'A1', 10.50, '2026-03-01')",
      );
    }
    const reference = traces.get("postgres");
    expect(reference?.slice(-5)).toEqual([
      "ok",
      "row_locked",
      "ok",
      true,
      "ok",
    ]);
    reference?.splice(-5);
    expect(reference).toEqual([
      [
        ["1", "draft", undefined],
        ["2", "draft", undefined],
      ],
      "invalid_status",
      "ok",
      "invalid_status",
      "ok",
      "locked",
      true,
      { id: "1", label: "A1", amount: "10.5", due: "2026-03-01" },
      "row_locked",
      "ok",
      1,
      null,
      0,
      { amount: true },
      true,
      "row_changed",
      [
        ["1", "locked", ["amount"]],
        ["2", "draft", undefined],
      ],
      "row_changed_elsewhere",
      null,
      "ok",
      "1",
      "Approuvé",
      true,
      "signed",
      "row_locked",
      { missing: true, fields: [] },
      "ok",
      null,
      [
        ["submit", "person", null],
        ["lock", "person", true],
        ["changed", "check", null],
        ["restored", "check", null],
        ["sign", "person", true],
        ["changed", "check", null],
        ["unlock", "person", true],
      ],
    ]);
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(asRead(engine, traces.get(engine)), engine).toEqual(
        asRead(engine, reference),
      );
    }
  }, 300_000);

  /** A table of one engine's, made as another application would, exposed. */
  const exposedTable = async (
    engine: Engine,
    name: string,
    statements: readonly string[],
    /** Whether its rows are changed; `all` adds and deletes some too. */
    writes: boolean | "all" = false,
  ) => {
    for (const statement of statements) await outside(engine, statement);
    const source = declared.get(engine);
    if (!source) throw new Error(`no ${engine} source`);
    const deps = { db, key, settings };
    const {
      tableIds: [tableId = ""],
    } = await exposeTables(deps, actorId, {
      sourceId: source.sourceId,
      baseId,
      tables: [{ schema: source.schema, name }],
    });
    if (writes) {
      await setTableWrites(deps, actorId, {
        tableId,
        update: true,
        insert: writes === "all",
        delete: writes === "all",
      });
    }
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const { engine: catalog } = await loadEngine(db, tableId, () => true);
    const field = (physical: string) => columnOf(catalog, physical);
    const rows = async (
      options: {
        filter?: FilterGroup;
        sort?: Array<{ column: string; direction: "asc" | "desc" }>;
        timeZone?: string;
      } = {},
      read: EngineCatalog = catalog,
    ) =>
      (
        await readPage(
          db,
          read,
          {
            limit: 50,
            timeZone: options.timeZone ?? "UTC",
            sort: options.sort ?? [{ column: field("id"), direction: "asc" }],
            ...(options.filter ? { filter: options.filter } : {}),
          },
          { total: false },
        )
      ).rows;
    const scope = async () => {
      const loaded = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
        },
        table,
      );
      return { ...loaded, role: "owner" as const };
    };
    return { tableId, table, catalog, field, rows, scope };
  };
  const only = (column: string, op: string, value?: unknown): FilterGroup =>
    ({
      conjunction: "and",
      conditions: [{ column, op, ...(value === undefined ? {} : { value }) }],
    }) as FilterGroup;
  const codeOf = (promise: Promise<unknown>) =>
    promise.then(
      () => "ok",
      (error: unknown) =>
        error instanceof AppError ? error.code : String(error),
    );

  it("reads SQL Server's money and floats as they are stored", async () => {
    const { catalog, field, rows } = await exposedTable(
      "sqlserver",
      "exact_ss",
      [
        "create table exact_ss (id int primary key, m money, sm smallmoney, f float, r real)",
        "insert into exact_ss values (1, 12.3456, 0.0001, 1e-11, 16777216), (2, -922337203685477.5808, 214748.3647, 0.1234567890123456, 123456.7), (3, 0.0001, -214748.3648, 1e27, 0.1), (4, null, null, 1e28, null), (5, 9.99, 1, 0, 0)",
        "grant select on exact_ss to reader",
      ],
    );
    const page = await rows();
    expect(page.map((row) => row[field("m")])).toEqual([
      "12.3456",
      "-922337203685477.5808",
      "0.0001",
      null,
      "9.99",
    ]);
    expect(page.map((row) => row[field("sm")])).toEqual([
      "0.0001",
      "214748.3647",
      "-214748.3648",
      null,
      "1",
    ]);
    expect(page.map((row) => row[field("f")])).toEqual([
      "0.00000000001",
      "0.1234567890123456",
      "1000000000000000000000000000",
      null,
      "0",
    ]);
    expect(page.map((row) => row[field("r")])).toEqual([
      "16777216",
      "123456.7",
      "0.1",
      null,
      "0",
    ]);
    // Past what a cell writes: said, and the page still reads.
    expect(rowError(page[3] ?? {}, field("f"))).toBeTruthy();
    const ids = (list: Array<Record<string, unknown>>) =>
      list.map((row) => row[field("id")]);
    expect(
      ids(await rows({ filter: only(field("m"), "is", "12.3456") })),
    ).toEqual(["1"].map(Number).map(String));
    expect(ids(await rows({ filter: only(field("f"), "gt", "0") }))).toContain(
      ids(page)[0],
    );
    expect(ids(await rows({ filter: only(field("r"), "is", "0.1") }))).toEqual([
      ids(page)[2],
    ]);
    expect(
      ids(await rows({ sort: [{ column: field("f"), direction: "asc" }] }))
        .slice(0, 2)
        .map(Number),
    ).toEqual([5, 1]);
    const [total] = await aggregateRows(db, catalog, { timeZone: "UTC" }, [
      { column: field("sm"), fn: "sum" },
    ]);
    expect(Number(total)).toBe(1);
  }, 120_000);

  it("reads PostgreSQL's floats whole, and a value no number holds as an error", async () => {
    const { field, rows } = await exposedTable("postgres", "exact_pg", [
      "create table exact_pg (id int primary key, r real, d double precision)",
      "insert into exact_pg values (1, 16777216, 1234567.123456789), (2, 123456.7, 0.1), (3, 'NaN', 'Infinity'), (4, null, null)",
      "grant select on exact_pg to conformance_reader",
    ]);
    const page = await rows();
    expect(page.map((row) => row[field("r")])).toEqual([
      "16777216",
      "123456.7",
      null,
      null,
    ]);
    expect(page.map((row) => row[field("d")])).toEqual([
      "1234567.123456789",
      "0.1",
      null,
      null,
    ]);
    expect(rowError(page[2] ?? {}, field("d"))).toBe("Infinity");
    expect(rowError(page[3] ?? {}, field("d"))).toBeNull();
    const found = await rows({ filter: only(field("r"), "is", "16777216") });
    expect(found).toHaveLength(1);
  }, 120_000);

  const SORTED = (
    [
      ["postgres", "timestamp", "conformance_reader"],
      ["mysql", "datetime", "'reader'@'%'"],
      ["mariadb", "datetime", "'reader'@'%'"],
      ["sqlserver", "datetime2", "reader"],
      ["oracle", "timestamp(6)", "reader"],
    ] as const
  ).map(([engine, instant, reader]) => {
    const q = (name: string) => (engine === "oracle" ? `"${name}"` : name);
    const on = engine === "mysql" || engine === "mariadb" ? "erp." : "";
    const whole = engine === "oracle" ? "number(10)" : "int";
    return {
      engine,
      statements: [
        `create table ${q("sorted")} (${q("id")} ${whole} primary key, ${q("due")} date not null, ${q("paid")} date, ${q("at")} ${instant} not null, ${q("qty")} ${whole} not null)`,
        ...[
          "(1, '2026-03-01', '2026-03-02', '2026-03-29 03:00:00', 5)",
          "(2, '2026-01-01', null, '2026-03-29 01:59:59', 7)",
          "(3, '2026-03-01', '2026-03-01', '2026-10-25 02:30:00', 5)",
          "(4, '2026-02-01', null, '2025-12-31 23:59:59', 10)",
        ].map((row) => `insert into ${q("sorted")} values ${row}`),
        `create index ${q("sorted_due")} on ${q("sorted")} (${q("due")})`,
        `grant select on ${on}${q("sorted")} to ${reader}`,
      ],
    };
  });

  it.each(SORTED)(
    "sorts a client's column that is never empty by its index on $engine",
    async ({ engine, statements }) => {
      const { tableId, catalog, field } = await exposedTable(
        engine,
        "sorted",
        statements,
      );
      const paris = inZone(catalog, "Europe/Paris");
      const sorted = async (
        ...sort: Array<[column: string, direction: "asc" | "desc"]>
      ) =>
        (
          await readPage(
            db,
            paris,
            {
              limit: 10,
              timeZone: "UTC",
              sort: sort.map(([column, direction]) => ({
                column: field(column),
                direction,
              })),
            },
            { total: false },
          )
        ).rows.map((row) => row.id);
      // Rows of one value follow their key in the direction of the sort.
      expect(await sorted(["due", "asc"])).toEqual(["2", "4", "1", "3"]);
      // Oracle's DATE holds a time too: its day is worked out, no index holds
      // it, and ties stay as they were.
      expect(await sorted(["due", "desc"])).toEqual(
        engine === "oracle" ? ["1", "3", "4", "2"] : ["3", "1", "4", "2"],
      );
      expect(await sorted(["at", "asc"])).toEqual(["4", "2", "1", "3"]);
      expect(await sorted(["at", "desc"])).toEqual(["3", "1", "2", "4"]);
      expect(await sorted(["qty", "desc"])).toEqual(["4", "2", "3", "1"]);
      expect(await sorted(["id", "desc"])).toEqual(["4", "3", "2", "1"]);
      expect(await sorted(["due", "desc"], ["at", "asc"])).toEqual([
        "1",
        "3",
        "4",
        "2",
      ]);
      // Empty cells stay last, both ways.
      expect(await sorted(["paid", "asc"])).toEqual(["3", "1", "2", "4"]);
      expect(await sorted(["paid", "desc"])).toEqual(["1", "3", "2", "4"]);
      expect(
        await db
          .selectFrom("dataColumns")
          .select("physicalName")
          .where("tableId", "=", tableId)
          .where("externalNeverEmpty", "=", true)
          .orderBy("physicalName")
          .execute(),
      ).toEqual(
        ["at", "due", "id", "qty"].map((physicalName) => ({ physicalName })),
      );
    },
    120_000,
  );

  it.each(["postgres", "mysql", "mariadb", "sqlserver"] as const)(
    "names the index a view's sort lacks on %s, and takes it once made",
    async (engine) => {
      const { catalog, field } = await exposedTable(engine, "unserved", [
        "create table unserved (id int primary key, due date not null, qty int not null, kept int not null)",
        "create index unserved_kept on unserved (kept, id)",
        {
          postgres: "grant select on unserved to conformance_reader",
          mysql: "grant select on erp.unserved to 'reader'@'%'",
          mariadb: "grant select on erp.unserved to 'reader'@'%'",
          sqlserver: "grant select on unserved to reader",
        }[engine],
      ]);
      const source = declared.get(engine);
      const advice = async (...columns: string[]) => {
        const sorted = clientSortIndexOf(catalog, {
          sort: columns.map((column) => ({
            column: field(column),
            direction: "desc" as const,
          })),
        });
        const { tables } = await listSourceTables(
          { db, key, settings },
          source?.sourceId ?? "",
          {
            scope: {
              only: [{ schema: source?.schema ?? "", name: "unserved" }],
            },
          },
        );
        return tables.flatMap((table) =>
          indexAdvice(
            engine,
            { ...table, estimatedRows: null },
            { linked: () => false, sorted: sorted ? [sorted] : [] },
          ),
        );
      };
      for (const columns of [["id"], ["kept"], ["kept", "id"]]) {
        expect(await advice(...columns), columns.join()).toEqual([]);
      }
      const [asked, ...others] = await advice("due", "qty");
      expect(others).toEqual([]);
      expect(asked).toMatchObject({ serves: "sort", columns: ["due", "qty"] });
      await outside(engine, asked?.statement ?? "");
      expect(await advice("due", "qty")).toEqual([]);
      expect(await advice("due")).toEqual([]);
      expect(await advice("qty")).toHaveLength(1);
    },
    120_000,
  );

  it.each(["mysql", "mariadb"] as const)(
    "tells which indexes of %s find a row by a column",
    async (engine) => {
      await exposedTable(engine, "indexed", [
        [
          "create table indexed (id int primary key, owner int, code varchar(80), note text, qty int, fulltext (note))",
          "create index by_code on indexed (code(10), qty)",
          "create index by_qty on indexed (qty, code)",
          "alter table indexed add foreign key (owner) references indexed (id)",
          // MariaDB has none on an expression.
          ...(engine === "mysql"
            ? ["create index by_sum on indexed ((qty + 1), owner)"]
            : []),
          "grant select on erp.indexed to 'reader'@'%'",
        ].join("; "),
      ]);
      const source = declared.get(engine);
      const { tables } = await listSourceTables(
        { db, key, settings },
        source?.sourceId ?? "",
        {
          scope: { only: [{ schema: source?.schema ?? "", name: "indexed" }] },
        },
      );
      expect(
        tables
          .flatMap((table) => table.indexes.map((one) => one.join()))
          .sort(),
      ).toEqual(
        [
          ",qty",
          ...(engine === "mysql" ? [",owner"] : []),
          "id",
          "owner",
          "qty,code",
        ].sort(),
      );
    },
    60_000,
  );

  it.each(["mysql", "mariadb"] as const)(
    "sorts the zero dates of %s as they are read",
    async (engine) => {
      const { catalog, field } = await exposedTable(engine, "zeroes", [
        // One connection for all of it: the mode is its own.
        [
          "set sql_mode = ''",
          "create table zeroes (id int primary key, seen datetime not null default '0000-00-00 00:00:00', made datetime not null)",
          "insert into zeroes values (1, '2026-01-02 10:00', '2026-01-01'), (2, '0000-00-00 00:00', '2026-01-02'), (3, '2026-01-01 10:00', '2026-01-03')",
          "grant select on erp.zeroes to 'reader'@'%'",
        ].join("; "),
      ]);
      const paris = inZone(catalog, "Europe/Paris");
      const never = paris.table.columns.map((column) => [
        column.physical?.name,
        column.physical?.neverEmpty ?? false,
      ]);
      expect(never).toEqual([
        ["id", true],
        ["seen", false],
        ["made", true],
      ]);
      // MariaDB reads one as an empty cell, last both ways; MySQL as the
      // first instant there is.
      for (const [direction, ids] of [
        ["asc", engine === "mysql" ? ["2", "3", "1"] : ["3", "1", "2"]],
        ["desc", ["1", "3", "2"]],
      ] as const) {
        const { rows: page } = await readPage(
          db,
          paris,
          {
            limit: 10,
            timeZone: "UTC",
            sort: [{ column: field("seen"), direction }],
          },
          { total: false },
        );
        expect(page.map((row) => row.id)).toEqual(ids);
      }
    },
    60_000,
  );

  it("reads the greatest first from a PostgreSQL index, backwards", async () => {
    const { catalog, field } = await exposedTable("postgres", "by_index", [
      "create table by_index (id int primary key, at timestamp not null, qty bigint not null)",
      "insert into by_index select g, timestamp '2026-01-01' + g * interval '1 minute', g from generate_series(1, 5000) g",
      "create index on by_index (at)",
      "create index on by_index (qty)",
      "analyze by_index",
      "grant select on by_index to conformance_reader",
    ]);
    const client = new pg.Client({ connectionString: erpUrl });
    await client.connect();
    try {
      for (const column of ["at", "qty"]) {
        const { text, values } = buildReadRows(inZone(catalog, "Asia/Tokyo"), {
          limit: 10,
          sort: [{ column: field(column), direction: "desc" }],
        });
        const { rows: plan } = await client.query<Record<string, string>>(
          `explain (costs off) ${text}`,
          values,
        );
        const said = plan.map((line) => line["QUERY PLAN"]).join("\n");
        expect(said, column).toMatch(/Index Scan Backward using by_index/);
        expect(said, column).not.toContain("Seq Scan");
      }
    } finally {
      await client.end();
    }
  }, 60_000);

  it.each([
    ["postgres", "conformance_reader"],
    ["mysql", "'reader'@'%'"],
    ["mariadb", "'reader'@'%'"],
    ["sqlserver", "reader"],
    ["oracle", "reader"],
  ] as const)(
    "finds each word of a search in a field of its own on %s",
    async (engine, reader) => {
      const q = (name: string) => (engine === "oracle" ? `"${name}"` : name);
      const on = engine === "mysql" || engine === "mariadb" ? "erp." : "";
      const whole = engine === "oracle" ? "number(10)" : "int";
      const { catalog } = await exposedTable(engine, "worded", [
        `create table ${q("worded")} (${q("id")} ${whole} primary key, ${q("name")} varchar(40), ${q("town")} varchar(40), ${q("room")} ${whole})`,
        ...[
          "(1, 'Jean Dupont', 'Paris', 204)",
          "(2, 'Dupont Jean', 'Lyon', 12)",
          "(3, 'Paris Hall', 'Oslo', 204)",
          "(4, '100% \"cotton\"', 'Lyon', 7)",
          "(5, 'Société Müller', 'Orléans', 31)",
          "(6, 'Hohe Straße', 'Sacré-Cœur', 8)",
          "(7, 'Hohe Strasse', 'Sacre-Coeur', 9)",
          "(8, 'Łódź', 'Ægir', 10)",
          // An accent written apart from its letter.
          "(9, 'Cafe\u0301 Ne\u0300gre', 'Brest', 11)",
        ].map((row) => `insert into ${q("worded")} values ${row}`),
        `grant select on ${on}${q("worded")} to ${reader}`,
      ]);
      const found = async (search: string) =>
        (
          await readPage(
            db,
            catalog,
            { limit: 10, timeZone: "UTC", search },
            { total: false },
          )
        ).rows.map((row) => row.id);
      expect(await found("dupont paris")).toEqual(["1"]);
      expect(await found("PARIS 204")).toEqual(["1", "3"]);
      expect(await found("jean dupont")).toEqual(["1", "2"]);
      expect(await found('"jean dupont"')).toEqual(["1"]);
      expect(await found("dupont nowhere")).toEqual([]);
      expect(await found('100% "cotton')).toEqual(["4"]);
      // Whatever the accents, typed or held, and the collation of the column.
      expect(await found("societe orleans")).toEqual(["5"]);
      expect(await found("MÜLLER")).toEqual(["5"]);
      expect(await found("dùpont pâris")).toEqual(["1"]);
      expect(await found("lodz")).toEqual(["8"]);
      expect(await found("ŁÓDŹ")).toEqual(["8"]);
      // Two letters written as one: MySQL and MariaDB compare one by one.
      const apart = engine === "mysql" || engine === "mariadb";
      for (const [two, one] of [
        ["strasse", "STRAßE"],
        ["coeur", "cœur"],
      ] as const) {
        expect(await found(two)).toEqual(apart ? ["7"] : ["6", "7"]);
        expect(await found(one)).toEqual(apart ? ["6"] : ["6", "7"]);
      }
      expect(await found("aegir")).toEqual(apart ? [] : ["8"]);
      expect(await found("ægir")).toEqual(["8"]);
      // A VARCHAR of SQL Server holds no accent but those of its code page.
      if (engine !== "sqlserver") {
        for (const word of ["cafe negre", "café nègre"]) {
          expect(await found(word)).toEqual(apart ? [] : ["9"]);
        }
      }
      // Signs and spaces count.
      expect(await found("jeandupont")).toEqual([]);
      for (const word of ["sacre-coeur", "sacre coeur"]) {
        expect(await found(word)).toEqual(apart ? ["7"] : ["6", "7"]);
      }
      expect(await found("jean dupont of paris in room 204")).toEqual([]);
    },
    60_000,
  );

  it("reads and writes a PostgreSQL source as its role's settings would not", async () => {
    // The role reads days day first, intervals the SQL standard's way,
    // bytes escaped, and starts each transaction serializable
    // (postgresSkewedDefaults).
    const { field, rows, scope } = await exposedTable(
      "postgres",
      "styled_pg",
      [
        "create table styled_pg (day date primary key, span interval, bytes bytea, note text)",
        "insert into styled_pg values ('2026-01-10', '1 day 02:00:00', decode('00ff', 'hex'), 'first'), ('2026-10-01', '-1 mon', null, 'second')",
        "grant select, update (note) on styled_pg to conformance_reader",
      ],
      true,
    );
    const page = await rows({
      sort: [{ column: field("day"), direction: "asc" }],
    });
    // A row's id is its key's text: the same whatever the role's style.
    expect(page.map((row) => row.id)).toEqual(["2026-01-10", "2026-10-01"]);
    expect(page.map((row) => row[field("span")])).toEqual([
      "1 day 02:00:00",
      "-1 mons",
    ]);
    expect(page.map((row) => row[field("bytes")])).toEqual(["\\x00ff", null]);

    // Another application holds the row while TableurDB writes it: the
    // write waits, then writes over the change it waited for, as on a
    // database left read committed, where serializable would refuse it.
    const other = new pg.Client({ connectionString: erpUrl });
    await other.connect();
    try {
      await other.query("begin");
      await other.query(
        "update styled_pg set note = 'elsewhere' where day = '2026-01-10'",
      );
      const services = { db, bus: recordingBus().bus, log: () => undefined };
      const write = codeOf(
        updateRows(
          services,
          await scope(),
          [{ rowId: "2026-01-10", values: { [field("note")]: "mine" } }],
          { source: "web" },
        ),
      );
      const watcher = new pg.Client({ connectionString: erpUrl });
      await watcher.connect();
      try {
        await vi.waitFor(
          async () => {
            const { rows: waiting } = await watcher.query<{ n: number }>(
              "select count(*)::int as n from pg_stat_activity where usename = 'conformance_reader' and wait_event_type = 'Lock'",
            );
            expect(waiting[0]?.n).toBe(1);
          },
          { timeout: 5_000 },
        );
      } finally {
        await watcher.end();
      }
      await other.query("commit");
      expect(await write).toBe("ok");
    } finally {
      await other.end();
    }
    expect(
      (await rows({ sort: [{ column: field("day"), direction: "asc" }] }))[0]?.[
        field("note")
      ],
    ).toBe("mine");
  }, 120_000);

  it.each(["mysql", "mariadb"] as const)(
    "reads %s's times, bytes, and flags as they are",
    async (engine) => {
      const { field, rows } = await exposedTable(engine, "exact_my", [
        "create table exact_my (id int primary key, t time, t6 time(6), b varbinary(8), bl blob, flag tinyint(1))",
        "insert into exact_my values (1, '31:59:59', '12:00:00.123456', x'DEADBEEF', x'00ff', 2), (2, '32:00:00', null, x'00', repeat('a', 1500), 0), (3, '838:59:59', '-12:00:00.000001', null, null, 1), (4, '-12:00:00', null, null, null, null), (5, '100:00:00', null, null, null, -1)",
        "grant select on erp.exact_my to 'reader'@'%'",
      ]);
      const page = await rows();
      expect(page.map((row) => row[field("t")])).toEqual([
        "31:59:59",
        "32:00:00",
        "838:59:59",
        "-12:00:00",
        "100:00:00",
      ]);
      expect(page[0]?.[field("t6")]).toBe("12:00:00.123456");
      expect(page[2]?.[field("t6")]).toBe("-12:00:00.000001");
      expect(page.map((row) => row[field("b")])).toEqual([
        "0xDEADBEEF",
        "0x00",
        null,
        null,
        null,
      ]);
      expect(page[0]?.[field("bl")]).toBe("0x00FF");
      expect(page[1]?.[field("bl")]).toHaveLength(2 + 2000);
      expect(page.map((row) => row[field("flag")])).toEqual([
        true,
        false,
        true,
        null,
        true,
      ]);
      const ids = (list: Array<Record<string, unknown>>) =>
        list.map((row) => Number(row[field("id")]));
      expect(
        ids(await rows({ filter: only(field("flag"), "is", true) })),
      ).toEqual([1, 3, 5]);
      expect(
        ids(await rows({ filter: only(field("flag"), "is", false) })),
      ).toEqual([2, 4]);
    },
    120_000,
  );

  it("reads Oracle's floats whole, and keeps a code out of a flag's two states", async () => {
    const { catalog, tableId, field, rows, scope } = await exposedTable(
      "oracle",
      "exact_or",
      [
        'create table "exact_or" ("id" number(10) primary key, "d" binary_double, "f" binary_float, "x" float, "code" number(1), "flag" number(1) check ("flag" in (0, 1)))',
        'insert into "exact_or" values (1, 1e-11D, 16777216F, 0.1234567890123456, 5, 1)',
        'insert into "exact_or" values (2, 0.1234567890123456D, 0.1F, 1e27, 0, 0)',
        'insert into "exact_or" values (3, 1e28D, null, null, null, null)',
        'grant select, update on "exact_or" to reader',
      ],
      true,
    );
    // A NUMBER(1) no check keeps to 0 and 1 is a number; one that does, a flag.
    const type = (name: string) =>
      catalog.table.columns.find((column) => column.name === field(name))
        ?.fieldType;
    expect(type("code")).toBe("number");
    expect(type("flag")).toBe("boolean");
    const page = await rows();
    expect(page.map((row) => row[field("d")])).toEqual([
      "0.00000000001",
      "0.1234567890123456",
      null,
    ]);
    expect(page.map((row) => row[field("f")])).toEqual([
      "16777216",
      "0.1",
      null,
    ]);
    expect(page[0]?.[field("x")]).toBe("0.1234567890123456");
    expect(page[1]?.[field("x")]).toBe("1000000000000000000000000000");
    expect(page[0]?.[field("code")]).toBe("5");
    expect(rowError(page[2] ?? {}, field("d"))).toBeTruthy();
    const above = await rows({ filter: only(field("d"), "gt", "0") });
    expect(above.map((row) => Number(row[field("id")]))).toContain(1);
    // A field exposed earlier as a flag keeps its type: 5 is an error there.
    await withAudit(db, { userId: actorId, source: "web" }, (tx) =>
      tx
        .updateTable("dataColumns")
        .set({ fieldType: "boolean" })
        .where("tableId", "=", tableId)
        .where("name", "=", field("code"))
        .execute(),
    );
    const { engine: flagged } = await loadEngine(db, tableId, () => true);
    const asFlag = await rows({}, flagged);
    expect(asFlag[0]?.[field("code")]).toBeNull();
    expect(rowError(asFlag[0] ?? {}, field("code"))).toBe("5");
    expect(asFlag[1]?.[field("code")]).toBe(false);
    // Ticking it would write 1 over the code: refused, and the code stays.
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    await expect(
      updateRows(
        services,
        await scope(),
        [
          { rowId: "2", values: { [field("code")]: true } },
          { rowId: "1", values: { [field("code")]: true } },
        ],
        { source: "web" },
      ),
    ).rejects.toMatchObject({ code: "source_flag_holds_code", record: 1 });
    expect((await rows())[0]?.[field("code")]).toBe("5");
    expect(
      await codeOf(
        updateRows(
          services,
          await scope(),
          [{ rowId: "2", values: { [field("code")]: true } }],
          { source: "web" },
        ),
      ),
    ).toBe("ok");
  }, 120_000);

  /** A catalog whose source is read in `zone`. */
  const inZone = (catalog: EngineCatalog, zone: string): EngineCatalog => ({
    ...catalog,
    table: {
      ...catalog.table,
      columns: catalog.table.columns.map((column) =>
        column.physical
          ? { ...column, physical: { ...column.physical, zone } }
          : column,
      ),
    },
  });

  it.each([
    ["postgres", "timestamp", "conformance_reader"],
    ["mysql", "datetime", "'reader'@'%'"],
    ["mariadb", "datetime", "'reader'@'%'"],
    ["sqlserver", "datetime2(3)", "reader"],
    ["oracle", "timestamp(3)", "reader"],
  ] as const)(
    "reads on %s the calendar's first and last days, which stand for always and never",
    async (engine, instant, reader) => {
      const quoted = (name: string) =>
        engine === "oracle" ? `"${name}"` : name;
      const ENDS = [
        ["0001-01-01", "00:00:00"],
        ["2026-07-01", "12:00:00"],
        ["9999-12-31", "00:00:00"],
        ["9999-12-31", "23:59:59"],
      ] as const;
      const { catalog, tableId, field, rows } = await exposedTable(
        engine,
        "ends",
        [
          `create table ${quoted("ends")} (${quoted("id")} int primary key, ${quoted("at")} ${instant}, ${quoted("d")} date)`,
          ...ENDS.map(
            ([day, time], index) =>
              `insert into ${quoted("ends")} values (${String(index + 1)}, '${day} ${time}', '${day}')`,
          ),
          `insert into ${quoted("ends")} values (5, null, null)`,
          `grant select on ${quoted("ends")} to ${reader}`,
        ],
      );
      const [at, day] = [field("at"), field("d")];
      const values = async (
        column: string,
        read: EngineCatalog,
        timeZone = "UTC",
      ) => (await rows({ timeZone }, read)).map((row) => row[column]);
      // One such row took the whole table with it where its source is east
      // of UTC (the first day) or west of it (the last).
      const paris = await values(at, inZone(catalog, "Europe/Paris"));
      expect(paris).toEqual([
        "0001-01-01T00:00:00+00:00",
        "2026-07-01T10:00:00+00:00",
        "9999-12-30T23:00:00+00:00",
        "9999-12-31T22:59:59+00:00",
        null,
      ]);
      const [first, , ...rest] = await values(
        at,
        inZone(catalog, "America/New_York"),
      );
      expect(first).toMatch(/^0001-01-01T0[45]:/);
      expect(rest).toEqual([
        "9999-12-31T05:00:00+00:00",
        expect.stringMatching(/^9999-12-31T23:59:59\.9+\+00:00$/) as string,
        null,
      ]);
      // "Never" is a day one looks for, and the last there is.
      const found = async (column: string, op: string, value?: unknown) =>
        (await rows({ filter: only(column, op, value) })).map(
          (row) => row[field("id")],
        );
      for (const column of [at, day]) {
        expect(await found(column, "is", "9999-12-31")).toEqual(["3", "4"]);
        expect(await found(column, "is_not", "9999-12-31")).toEqual([
          "1",
          "2",
          "5",
        ]);
        expect(await found(column, "is_after", "9999-12-31")).toEqual([]);
        expect(await found(column, "is_on_or_before", "9999-12-31")).toEqual([
          "1",
          "2",
          "3",
          "4",
        ]);
        expect(
          await found(column, "is_between", ["2026-01-01", "9999-12-31"]),
        ).toEqual(["2", "3", "4"]);
        expect(await found(column, "is", "0001-01-01")).toEqual(["1"]);
      }
      // What a formula makes of them, read on both sides of UTC.
      const formulas: Record<string, string> = {};
      for (const [label, formulaSource] of Object.entries({
        before: "{d} - 1",
        after: "{d} + 1",
        month: 'DATE_ADD({d}, -1, "months")',
        text: 'DATETIME_FORMAT({at}, "YYYY-MM-DD")',
        moved: 'DATETIME_FORMAT({at} - 1, "YYYY-MM-DD")',
        year: "YEAR({at})",
        later: 'IF({at} > "2026-01-01", "yes", "no")',
        since: 'IF({at} >= {d}, "yes", "no")',
        gone: 'IF(DATETIME_DIFF({at}, {d}, "days") = 0, "same day", "other")',
      })) {
        const made = await addColumn(db, actorId, tableId, {
          label,
          fieldType: "formula",
          formulaSource,
        });
        formulas[label] = made.name;
      }
      const { engine: withFormulas } = await loadEngine(
        db,
        tableId,
        () => true,
      );
      for (const timeZone of ["UTC", "Europe/Paris", "America/New_York"]) {
        const page = await rows({ timeZone }, withFormulas);
        const read = (label: string) =>
          page.map((row) => row[formulas[label] ?? ""] ?? null);
        expect(read("before"), timeZone).toEqual([
          null,
          "2026-06-30",
          "9999-12-30",
          "9999-12-30",
          null,
        ]);
        expect(read("after"), timeZone).toEqual([
          "0001-01-02",
          "2026-07-02",
          null,
          null,
          null,
        ]);
        expect(read("month"), timeZone).toEqual([
          null,
          "2026-06-01",
          "9999-11-30",
          "9999-11-30",
          null,
        ]);
        expect(read("later").slice(0, 3), timeZone).toEqual([
          "no",
          "yes",
          "yes",
        ]);
        expect(read("text")[1], timeZone).toBe("2026-07-01");
        expect(read("moved")[1], timeZone).toBe("2026-06-30");
        expect(read("moved")[2], timeZone).toBe(
          timeZone === "America/New_York" ? "9999-12-29" : "9999-12-30",
        );
        // PostgreSQL alone counts on past the end, into the year 10000.
        if (engine !== "postgres") {
          expect(read("text")[3], timeZone).toBe("9999-12-31");
          expect(Number(read("year")[3]), timeZone).toBe(9999);
          expect(read("gone")[3], timeZone).toBe("same day");
          expect(read("later")[3], timeZone).toBe("yes");
        }
        expect(read("since")[1], timeZone).toBe("yes");
      }
    },
    240_000,
  );

  it.each([
    ["postgres", "timestamp", "conformance_reader"],
    ["mysql", "datetime", "'reader'@'%'"],
    ["mariadb", "datetime", "'reader'@'%'"],
    ["sqlserver", "datetime2(3)", "reader"],
    ["oracle", "timestamp(3)", "reader"],
  ] as const)(
    "counts on %s the days of a field that keeps its own zone where it shows them",
    async (engine, instant, reader) => {
      const quoted = (name: string) =>
        engine === "oracle" ? `"${name}"` : name;
      const zoned = quoted("zoned");
      const { catalog, field, rows } = await exposedTable(engine, "zoned", [
        `create table ${zoned} (${quoted("id")} int primary key, ${quoted("here")} ${instant}, ${quoted("there")} ${instant})`,
        // In New York: 30 June 23:30, 1 July 00:30, then 31 December 23:30.
        ...["2026-07-01 03:30:00", "2026-07-01 04:30:00", "2027-01-01 04:30:00"]
          .map((at) => `'${at}'`)
          .map(
            (at, index) =>
              `insert into ${zoned} values (${String(index + 1)}, ${at}, ${at})`,
          ),
        `grant select on ${zoned} to ${reader}`,
      ]);
      const [here, there] = [field("here"), field("there")];
      const read: EngineCatalog = {
        ...catalog,
        table: {
          ...catalog.table,
          columns: catalog.table.columns.map((column) =>
            column.name === there
              ? {
                  ...column,
                  config: { date: { timeZone: "America/New_York" } },
                }
              : column,
          ),
        },
      };
      const timeZone = "Europe/Paris";
      const found = async (column: string, op: string, value: unknown) =>
        (await rows({ timeZone, filter: only(column, op, value) }, read)).map(
          (row) => row[field("id")],
        );
      expect(await found(here, "is", "2026-07-01")).toEqual(["1", "2"]);
      expect(await found(there, "is", "2026-07-01")).toEqual(["2"]);
      expect(await found(there, "is", "2026-06-30")).toEqual(["1"]);
      expect(await found(there, "is_not", "2026-06-30")).toEqual(["2", "3"]);
      expect(
        await found(there, "is_between", ["2026-07-01", "2026-12-31"]),
      ).toEqual(["2", "3"]);
      // Both zones in one statement.
      const both = await rows(
        {
          timeZone,
          filter: {
            conjunction: "and",
            conditions: [
              ...only(here, "is", "2026-07-01").conditions,
              ...only(there, "is", "2026-06-30").conditions,
            ],
          },
        },
        read,
      );
      expect(both.map((row) => row[field("id")])).toEqual(["1"]);
      const { groups } = await readPage(
        db,
        read,
        {
          limit: 10,
          timeZone,
          groupBy: [
            { column: there, direction: "asc" },
            { column: here, direction: "asc" },
          ],
        },
        { total: false, groups: "starts" },
      );
      expect(
        groups.filter((group) => group.depth === 2).map((group) => group.keys),
      ).toEqual([
        ["2026-06-30", "2026-07-01"],
        ["2026-07-01", "2026-07-01"],
        ["2026-12-31", "2027-01-01"],
      ]);
      const months = async (column: string) => {
        const { categories, series } = chartSeries(
          read.table.columns,
          { groupBy: column, fn: "count_all", byValue: false, limit: 40 },
          await readTransaction(db, read, (run) =>
            run(
              buildChartGroups(
                read,
                { timeZone },
                {
                  groups: [column],
                  item: { column, fn: "count_all" },
                  spans: ["month"],
                  byValue: false,
                  limit: 40,
                },
              ),
            ),
          ),
        );
        return categories.map((key, at) => [key, series[0]?.values[at]]);
      };
      expect(await months(there)).toEqual([
        ["2026-06-01", 1],
        ["2026-07-01", 1],
        ["2026-12-01", 1],
      ]);
      expect(await months(here)).toEqual([
        ["2026-07-01", 2],
        ["2027-01-01", 1],
      ]);
    },
    240_000,
  );

  it.each([
    ["postgres", "timestamp", "timestamptz", "conformance_reader"],
    ["mysql", "datetime", "timestamp", "'reader'@'%'"],
    ["mariadb", "datetime", "timestamp", "'reader'@'%'"],
    ["sqlserver", "datetime2(3)", "datetimeoffset(3)", "reader"],
    ["oracle", "timestamp(3)", "timestamp(3) with time zone", "reader"],
  ] as const)(
    "counts on %s the hours and minutes of a condition from now",
    async (engine, plain, zoned, reader) => {
      const quoted = (name: string) =>
        engine === "oracle" ? `"${name}"` : name;
      const lately = quoted("lately");
      const at = (minutes: number) =>
        new Date(Date.now() + minutes * 60_000)
          .toISOString()
          .slice(0, 19)
          .replace("T", " ");
      const withZone = (text: string) =>
        engine === "oracle"
          ? `timestamp '${text} +00:00'`
          : engine === "postgres" || engine === "sqlserver"
            ? `'${text} +00:00'`
            : `'${text}'`;
      const { field, rows } = await exposedTable(engine, "lately", [
        `create table ${lately} (${quoted("id")} int primary key, ${quoted("plain")} ${plain} null, ${quoted("zoned")} ${zoned} null)`,
        // Three hours ago, twenty minutes ago, in twenty minutes, in three
        // hours, and never: far enough from a bound for a slow machine.
        ...[-180, -20, 20, 180]
          .map(at)
          .map(
            (text, index) =>
              `insert into ${lately} values (${String(index + 1)}, '${text}', ${withZone(text)})`,
          ),
        `insert into ${lately} values (5, null, null)`,
        `grant select on ${lately} to ${reader}`,
      ]);
      for (const column of [field("plain"), field("zoned")]) {
        // Whoever reads it: an hour ago is the same in every zone.
        for (const timeZone of ["UTC", "Asia/Tokyo"]) {
          const found = async (op: string, value: unknown) =>
            (await rows({ timeZone, filter: only(column, op, value) })).map(
              (row) => row[field("id")],
            );
          const said = `${column} ${timeZone}`;
          expect(await found("is_before", { mode: "now" }), said).toEqual([
            "1",
            "2",
          ]);
          expect(await found("is_after", { mode: "now" }), said).toEqual([
            "3",
            "4",
          ]);
          expect(
            await found("is_within", { mode: "past_minutes", minutes: 60 }),
            said,
          ).toEqual(["2"]);
          expect(
            await found("is_within", { mode: "past_hours", hours: 4 }),
            said,
          ).toEqual(["1", "2"]);
          expect(
            await found("is_within", { mode: "next_hours", hours: 1 }),
            said,
          ).toEqual(["3"]);
          expect(
            await found("is_before", { mode: "hours_ago", hours: 1 }),
            said,
          ).toEqual(["1"]);
          expect(
            await found("is_after", {
              mode: "minutes_from_now",
              minutes: 30,
            }),
            said,
          ).toEqual(["4"]);
          // As far as a condition counts.
          expect(
            await found("is_within", { mode: "past_hours", hours: 36_500 }),
            said,
          ).toEqual(["1", "2"]);
        }
      }
    },
    240_000,
  );

  it("reads PostgreSQL's infinite dates as they are, whatever zone the source is in", async () => {
    const { catalog, field, rows } = await exposedTable("postgres", "forever", [
      "create table forever (id int primary key, at timestamp, d date)",
      "insert into forever values (1, '-infinity', '-infinity'), (2, '2026-07-01 12:00', '2026-07-01'), (3, 'infinity', 'infinity')",
      "grant select on forever to conformance_reader",
    ]);
    for (const zone of ["UTC", "Europe/Paris", "America/New_York"]) {
      const read = inZone(catalog, zone);
      for (const column of [field("at"), field("d")]) {
        const page = await rows({}, read);
        expect(page[0]?.[column], zone).toBe("-infinity");
        expect(page[2]?.[column], zone).toBe("infinity");
        const later = await rows(
          { filter: only(column, "is_after", "2026-12-31") },
          read,
        );
        expect(
          later.map((row) => row[field("id")]),
          zone,
        ).toEqual(["3"]);
      }
    }
  }, 120_000);

  it("reads on Oracle the hour a clock skips, and the rows around it", async () => {
    const { catalog, field, rows } = await exposedTable("oracle", "skipped", [
      'create table "skipped" ("id" number(10) primary key, "at" timestamp(6), "day" date)',
      `insert into "skipped" values (1, '2026-03-29 01:59:59', '2026-03-29')`,
      `insert into "skipped" values (2, '2026-03-29 02:30:00.25', '2026-03-29')`,
      `insert into "skipped" values (3, '2026-03-29 03:00:00', '2026-03-29')`,
      `insert into "skipped" values (4, null, null)`,
      'grant select on "skipped" to reader',
    ]);
    // Its source read in Paris, whose clocks went from two to three.
    const paris = inZone(catalog, "Europe/Paris");
    const at = field("at");
    expect((await rows({}, paris)).map((row) => row[at])).toEqual([
      "2026-03-29T00:59:59+00:00",
      "2026-03-29T01:30:00.25+00:00",
      "2026-03-29T01:00:00+00:00",
      null,
    ]);
    const thatDay = await rows(
      { filter: only(at, "is_between", ["2026-03-29", "2026-03-29"]) },
      paris,
    );
    expect(thatDay.map((row) => row[field("id")])).toEqual(["1", "2", "3"]);
  }, 120_000);

  it("locks and signs rows holding a rowversion, a nul byte, or a nul in a text", async () => {
    const lockAndSign = async (
      engine: Engine,
      name: string,
      statements: readonly string[],
    ) => {
      const { table, tableId } = await exposedTable(
        engine,
        name,
        statements,
        true,
      );
      const step = (transitionKey: string) =>
        codeOf(
          transitionExternalRow(db, {
            userId: actorId,
            role: "owner",
            table,
            rowId: "1",
            transitionKey,
            meaning: "Approuvé",
            proved: "password",
            source: "web",
            depth: 0,
          }),
        );
      expect(await step("submit"), engine).toBe("ok");
      expect(await step("lock"), engine).toBe("ok");
      expect(await step("sign"), engine).toBe("ok");
      const done = await db
        .selectFrom("externalStatuses")
        .select(["status", "sealFormat"])
        .where("tableId", "=", tableId)
        .executeTakeFirstOrThrow();
      expect(done).toEqual({ status: "signed", sealFormat: 3 });
    };
    await lockAndSign("sqlserver", "lock_rv", [
      "create table lock_rv (id int primary key, v rowversion, label varchar(10))",
      "insert into lock_rv (id, label) values (1, 'a')",
      "grant select, update on lock_rv to reader",
    ]);
    await lockAndSign("mariadb", "lock_bytes", [
      "create table lock_bytes (id int primary key, bl blob, note varchar(10))",
      "insert into lock_bytes values (1, x'00ff00', concat('a', char(0), 'b'))",
      "grant select, update on erp.lock_bytes to 'reader'@'%'",
    ]);
    await lockAndSign("mysql", "lock_bytes", [
      "create table lock_bytes (id int primary key, bl blob, note varchar(10))",
      "insert into lock_bytes values (1, x'00ff00', concat('a', char(0 using utf8mb4), 'b'))",
      "grant select, update on erp.lock_bytes to 'reader'@'%'",
    ]);
  }, 180_000);

  it.each([
    ["postgres", "int", "varchar(20)", "conformance_reader"],
    ["mysql", "int", "varchar(20)", "'reader'@'%'"],
    ["mariadb", "int", "varchar(20)", "'reader'@'%'"],
    ["sqlserver", "int", "varchar(20)", "reader"],
    ["oracle", "number(10)", "varchar2(20)", "reader"],
  ] as const)(
    "keeps the rows of a client's table what it kept for them once its key is another, on %s",
    async (engine, whole, text, reader) => {
      const deps = { db, key, settings };
      const q = (name: string) => (engine === "oracle" ? `"${name}"` : name);
      const named = q("keyed_anew");
      const mine = engine === "mysql" || engine === "mariadb";
      const { sourceId = "" } = declared.get(engine) ?? {};
      await updateSource(deps, actorId, {
        id: sourceId,
        sideSchema: engine === "oracle" ? "READER" : "tableurdb_side",
      });
      // Each row's code is the other's id.
      const { tableId } = await exposedTable(
        engine,
        "keyed_anew",
        [
          `create table ${named} (${q("id")} ${whole} not null, ${q("code")} ${text} not null, ${q("name")} ${text}, constraint ${q("keyed_anew_key")} primary key (${q("id")}))`,
          `insert into ${named} values (1, '2', 'Ana')`,
          `insert into ${named} values (2, '1', 'Bob')`,
          `grant select, update on ${mine ? "erp." : ""}${named} to ${reader}`,
        ],
        true,
      );
      const mark = await addColumn(db, actorId, tableId, {
        label: "Mark",
        fieldType: "text",
      });
      const scope = async () =>
        loadRowScope(
          db,
          {
            userId: actorId,
            bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
          },
          await db
            .selectFrom("dataTables")
            .selectAll()
            .where("id", "=", tableId)
            .executeTakeFirstOrThrow(),
        );
      const services = { db, bus: recordingBus().bus, log: () => undefined };
      const before = await scope();
      await updateRows(
        services,
        before,
        [{ rowId: "1", values: { [mark.name]: "Seen" } }],
        { source: "web" },
      );
      await changeStatus(
        services,
        { ...before, role: "owner" },
        "1",
        "submitted",
        { source: "web" },
      );
      const kept = async () => {
        const { engine: read } = await scope();
        const { rows } = await readPage(
          db,
          read,
          { limit: 5, timeZone: "UTC" },
          { total: false },
        );
        await attachExternalStatuses(db, read, rows);
        const name = columnOf(read, "name");
        return Object.fromEntries(
          rows.map((row): [string, unknown[]] => [
            String(row[name]),
            [row.id, row[mark.name], row.tableurdb_status],
          ]),
        );
      };
      const keyedBy = async (columns: readonly string[]) => {
        await outside(
          engine,
          mine
            ? `alter table ${named} drop primary key`
            : `alter table ${named} drop constraint ${q("keyed_anew_key")}`,
        );
        await outside(
          engine,
          `alter table ${named} add constraint ${q("keyed_anew_key")} primary key (${columns.map(q).join(", ")})`,
        );
        const result = await refreshExposedTable(deps, actorId, tableId);
        expect(result.key, engine).toMatchObject({ now: columns, held: null });
      };
      await keyedBy(["code"]);
      expect(await kept(), engine).toEqual({
        Ana: ["2", "Seen", "submitted"],
        Bob: ["1", null, "draft"],
      });
      await keyedBy(["id", "code"]);
      expect(
        Object.values(await kept()).map((held) => held.slice(1)),
        engine,
      ).toEqual(
        expect.arrayContaining([
          ["Seen", "submitted"],
          [null, "draft"],
        ]),
      );
      await keyedBy(["id"]);
      expect(await kept(), engine).toEqual({
        Ana: ["1", "Seen", "submitted"],
        Bob: ["2", null, "draft"],
      });
    },
    180_000,
  );

  it.each([
    ["postgres", "bytea", (hex: string) => `decode('${hex}', 'hex')`],
    ["mysql", "binary(16)", (hex: string) => `x'${hex}'`],
    ["mariadb", "binary(16)", (hex: string) => `x'${hex}'`],
    ["sqlserver", "binary(16)", (hex: string) => `0x${hex}`],
    ["oracle", "raw(16)", (hex: string) => `hextoraw('${hex}')`],
  ] as const)(
    "writes and links the rows of a table keyed by bytes, on %s",
    async (engine, type, bytes) => {
      const mine = engine === "mysql" || engine === "mariadb";
      const q = (name: string) => (engine === "oracle" ? `"${name}"` : name);
      const text = engine === "oracle" ? "varchar2(20)" : "varchar(20)";
      const reader = {
        postgres: "conformance_reader",
        mysql: "'reader'@'%'",
        mariadb: "'reader'@'%'",
        sqlserver: "reader",
        oracle: "reader",
      }[engine];
      const on = mine ? "erp." : "";
      // The bytes of an identifier, which make no text; some that hold what
      // ends a text, and some that spell one.
      const [ada, bob, cy] = [
        "9F3CC0004AE64B0D8E5DDC00FFFE10A9",
        "00000000000000000000000000000A0D",
        "4142434445464748494A4B4C4D4E4F50",
      ].map(bytes);
      const made = await exposedTable(
        engine,
        "keyed_bytes",
        [
          `create table ${q("keyed_bytes")} (${q("id")} ${type} not null primary key, ${q("name")} ${text})`,
          ...[
            [ada, "Ada"],
            [bob, "Bob"],
            [cy, "Cy"],
          ].map(
            ([id, name]) =>
              `insert into ${q("keyed_bytes")} values (${id ?? ""}, '${name ?? ""}')`,
          ),
          `grant select, update on ${on}${q("keyed_bytes")} to ${reader}`,
        ],
        true,
      );
      const page = async (read: EngineCatalog) =>
        (
          await readPage(
            db,
            read,
            { limit: 10, timeZone: "UTC" },
            { total: false },
          )
        ).rows;
      const name = made.field("name");
      const idOf = Object.fromEntries(
        (await made.rows()).map((row) => [String(row[name]), row.id]),
      );
      expect(new Set(Object.values(idOf)).size, engine).toBe(3);
      const services = { db, bus: recordingBus().bus, log: () => undefined };
      const scope = await made.scope();
      await updateRows(
        services,
        scope,
        ["Ada", "Bob", "Cy"].map((one) => ({
          rowId: idOf[one] ?? "",
          values: { [name]: `${one}!` },
        })),
        { source: "web" },
      );
      for (const one of ["Ada", "Bob", "Cy"]) {
        const [row] = await readByIds(
          db,
          made.catalog,
          [idOf[one] ?? ""],
          "UTC",
        );
        expect(row, engine).toMatchObject({
          id: idOf[one],
          [name]: `${one}!`,
        });
      }
      // A key of several columns, one of them bytes, that links to it.
      const links = await exposedTable(
        engine,
        "keyed_links",
        [
          `create table ${q("keyed_links")} (${q("id")} ${type} not null, ${q("nth")} ${engine === "oracle" ? "number(5)" : "int"} not null, ${q("name")} ${text}, constraint ${q("keyed_links_key")} primary key (${q("id")}, ${q("nth")}), constraint ${q("keyed_links_to")} foreign key (${q("id")}) references ${q("keyed_bytes")} (${q("id")}))`,
          `insert into ${q("keyed_links")} values (${ada ?? ""}, 1, 'a')`,
          `insert into ${q("keyed_links")} values (${bob ?? ""}, 2, 'b')`,
          `grant select, update on ${on}${q("keyed_links")} to ${reader}`,
        ],
        true,
      );
      const label = links.field("name");
      const person = links.field("id");
      const before = await page(links.catalog);
      await updateRows(
        services,
        await links.scope(),
        before.map((row) => ({
          rowId: row.id,
          values: { [label]: `${String(row[label])}!` },
        })),
        { source: "web" },
      );
      expect(
        (await page(links.catalog)).map((row) => [
          row[label],
          (row[person] as Array<{ id: string }> | null)?.map(({ id }) => id),
        ]),
        engine,
      ).toEqual(
        expect.arrayContaining([
          ["a!", [idOf.Ada]],
          ["b!", [idOf.Bob]],
        ]),
      );
    },
    180_000,
  );

  it.each(["mysql", "mariadb", "sqlserver"] as const)(
    "names a row by the text its key's bytes spell, by them where they spell none, and by its key's bits, on %s",
    async (engine) => {
      const deps = { db, key, settings };
      const { sourceId = "" } = declared.get(engine) ?? {};
      await updateSource(deps, actorId, {
        id: sourceId,
        sideSchema: "tableurdb_side",
      });
      const services = { db, bus: recordingBus().bus, log: () => undefined };
      const named = async (
        table: string,
        type: string,
        keys: Record<string, string>,
      ) => {
        const made = await exposedTable(
          engine,
          table,
          [
            `create table ${table} (id ${type} primary key, name varchar(20))`,
            `insert into ${table} values ${Object.entries(keys)
              .map(([name, value]) => `(${value}, '${name}')`)
              .join(", ")}`,
            `grant select, update on ${engine === "sqlserver" ? `${table} to reader` : `erp.${table} to 'reader'@'%'`}`,
          ],
          true,
        );
        const mark = await addColumn(db, actorId, made.tableId, {
          label: "Mark",
          fieldType: "text",
        });
        const { engine: read } = await loadEngine(db, made.tableId, () => true);
        const name = made.field("name");
        const ids = async (from: EngineCatalog) => {
          const { rows } = await readPage(
            db,
            from,
            { limit: 20, timeZone: "UTC" },
            { total: false },
          );
          return Object.fromEntries(
            rows.map((row): [string, unknown[]] => [
              String(row[name]),
              [row.id, row[mark.name]],
            ]),
          );
        };
        // Each row is found by its id, and what is kept beside it too.
        await updateRows(
          services,
          await loadRowScope(
            db,
            {
              userId: actorId,
              bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
            },
            await db
              .selectFrom("dataTables")
              .selectAll()
              .where("id", "=", made.tableId)
              .executeTakeFirstOrThrow(),
          ),
          Object.entries(await ids(read)).map(([one, [id]]) => ({
            rowId: String(id),
            values: { [mark.name]: `of ${one}` },
          })),
          { source: "web" },
        );
        const found = await ids(read);
        // A copy holds them all, by the same ids.
        await setTableSync(db, actorId, {
          tableId: made.tableId,
          intervalMinutes: 15,
        });
        await runSync(
          {
            db,
            bus: recordingBus().bus,
            log: (error) => {
              throw error;
            },
          },
          made.tableId,
        );
        const copy = await loadEngine(db, made.tableId, () => true);
        expect(copy.engine.table.external?.synced, table).toBe(true);
        expect(await ids(copy.engine), table).toEqual(found);
        return found;
      };
      // SQL Server spells a text in two bytes a character.
      const spelt =
        engine === "sqlserver"
          ? {
              plain: ["cast(N'AB' as varbinary(20))", "AB"],
              lower: ["cast(N'0xab' as varbinary(20))", "0x3000780061006200"],
              odd: ["0xab", "0xAB"],
              ended: ["0x41000d00", "0x41000D00"],
              half: ["0x00d8", "0x00D8"],
              zero: ["0x0000", "0x0000"],
            }
          : {
              plain: ["'AB'", "AB"],
              accented: ["'é'", "é"],
              lower: ["'0xab'", "0xab"],
              // What another row's bytes are written as.
              upper: ["'0xAB'", "0x30784142"],
              raw: ["x'ab'", "0xAB"],
              ended: ["x'410d'", "0x410D"],
              zero: ["x'00'", "0x00"],
            };
      const half = (index: 0 | 1) =>
        Object.fromEntries(
          Object.entries(spelt).map(([name, pair]) => [
            name,
            pair[index] ?? "",
          ]),
        );
      expect(
        await named("spelt_text", "varbinary(20)", half(0)),
        engine,
      ).toEqual(
        Object.fromEntries(
          Object.entries(half(1)).map(([name, id]) => [
            name,
            [id, `of ${name}`],
          ]),
        ),
      );
      if (engine === "sqlserver") return;
      expect(
        await named("spelt_bits", "bit(64)", {
          five: "b'101'",
          most: `b'${"1".repeat(63)}'`,
        }),
        engine,
      ).toEqual({
        five: ["5", "of five"],
        most: ["9223372036854775807", "of most"],
      });
    },
    180_000,
  );

  it.each([
    ["postgres", "chr"],
    ["mysql", "char"],
    ["mariadb", "char"],
    ["sqlserver", "char"],
    ["oracle", "chr"],
  ] as const)(
    "writes, copies and deletes the rows whose key is empty or holds a line break or a tab, on %s",
    async (engine, char) => {
      const oracle = engine === "oracle";
      const q = (name: string) => (oracle ? `"${name}"` : name);
      const text = (length: number) =>
        `${oracle ? "varchar2" : "varchar"}(${String(length)})`;
      const mine = engine === "mysql" || engine === "mariadb";
      const reader = {
        postgres: "conformance_reader",
        mysql: "'reader'@'%'",
        mariadb: "'reader'@'%'",
        sqlserver: "reader",
        oracle: "reader",
      }[engine];
      const after = (code: number) =>
        mine || engine === "sqlserver"
          ? `concat('B', ${char}(${String(code)}))`
          : `'B' || ${char}(${String(code)})`;
      // Oracle holds no empty text: it is a null there, and no key's.
      const ids = [...(oracle ? [] : [""]), "A", "B\r", "B\t"];
      const made = await exposedTable(engine, "keyed_unseen", [
        `create table ${q("keyed_unseen")} (${q("id")} ${text(20)} not null primary key, ${q("name")} ${text(20)})`,
        ...[...(oracle ? [] : ["''"]), "'A'", after(13), after(9)].map(
          (id) => `insert into ${q("keyed_unseen")} values (${id}, 'before')`,
        ),
        `grant select, insert, update, delete on ${mine ? "erp." : ""}${q("keyed_unseen")} to ${reader}`,
      ]);
      await setTableWrites({ db, key, settings }, actorId, {
        tableId: made.tableId,
        update: true,
        insert: false,
        delete: true,
      });
      const name = made.field("name");
      const read = async (from: EngineCatalog) =>
        (
          await readPage(
            db,
            from,
            { limit: 10, timeZone: "UTC" },
            { total: false },
          )
        ).rows
          .map((row) => [row.id, row[name]])
          .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
      const sorted = [...ids].sort();
      const services = { db, bus: recordingBus().bus, log: () => undefined };
      const scope = async () =>
        loadRowScope(
          db,
          {
            userId: actorId,
            bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
          },
          await db
            .selectFrom("dataTables")
            .selectAll()
            .where("id", "=", made.tableId)
            .executeTakeFirstOrThrow(),
        );
      await updateRows(
        services,
        await scope(),
        ids.map((rowId) => ({ rowId, values: { [name]: "after" } })),
        { source: "web" },
      );
      expect(await read(made.catalog), engine).toEqual(
        sorted.map((id) => [id, "after"]),
      );
      await setTableSync(db, actorId, {
        tableId: made.tableId,
        intervalMinutes: 15,
      });
      await runSync(
        {
          db,
          bus: recordingBus().bus,
          log: (error) => {
            throw error;
          },
        },
        made.tableId,
      );
      const copy = (await loadEngine(db, made.tableId, () => true)).engine;
      expect(copy.table.external?.synced, engine).toBe(true);
      expect(await read(copy), engine).toEqual(
        sorted.map((id) => [id, "after"]),
      );
      await setTableSync(db, actorId, {
        tableId: made.tableId,
        intervalMinutes: null,
      });
      await deleteRows(services, await scope(), ids, { source: "web" });
      expect(await read(made.catalog), engine).toEqual([]);
    },
    180_000,
  );

  const REVIEWS: ReadonlyArray<{ engine: Engine; statements: string[] }> = (
    [
      ["postgres", "int", "varchar(20)", "conformance_reader"],
      ["mysql", "int", "varchar(20)", "'reader'@'%'"],
      ["mariadb", "int", "varchar(20)", "'reader'@'%'"],
      ["sqlserver", "int", "varchar(20)", "reader"],
      ["oracle", "number(10)", "varchar2(20)", "reader"],
    ] as const
  ).map(([engine, whole, text, reader]) => {
    const q = (name: string) => (engine === "oracle" ? `"${name}"` : name);
    const on = engine === "mysql" || engine === "mariadb" ? "erp." : "";
    return {
      engine,
      statements: [
        `create table ${q("review_rows")} (${q("id")} ${whole} primary key, ${q("label")} ${text}, ${q("amount")} ${whole})`,
        `insert into ${q("review_rows")} values (1, 'a', 1)`,
        `insert into ${q("review_rows")} values (2, null, 2)`,
        `grant select, update, delete on ${on}${q("review_rows")} to ${reader}`,
      ],
    };
  });

  it.each(REVIEWS)(
    "takes a client table's own circuit on $engine: a state's rules, a sealed state, a step's asks",
    async ({ engine, statements }) => {
      const { tableId, table, catalog, field } = await exposedTable(
        engine,
        "review_rows",
        statements,
        true,
      );
      await setTableWrites({ db, key, settings }, actorId, {
        tableId,
        update: true,
        insert: false,
        delete: true,
      });
      const reviewer = (
        await db
          .insertInto("users")
          .values({
            email: `reviewer-${engine}@example.com`,
            displayName: "Reviewer",
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      const state = (
        key: string,
        rules: Partial<CircuitDefinition["states"][number]>,
      ) => ({
        key,
        label: key,
        initial: false,
        writable: true,
        writableFields: null,
        delete: true,
        seal: false,
        ...rules,
      });
      const step = (
        key: string,
        from: string,
        to: string,
        rules: Partial<CircuitDefinition["steps"][number]> = {},
      ) => ({
        key,
        label: key,
        from,
        to,
        reason: false,
        fields: [],
        signature: "none" as const,
        fourEyes: false,
        roles: ["owner" as const],
        madeRoles: [],
        ...rules,
      });
      const circuit: CircuitDefinition = {
        name: "Review",
        states: [
          state("draft", { initial: true }),
          state("review", { writableFields: [field("label")], delete: false }),
          state("approved", { writable: false, delete: false, seal: true }),
        ],
        steps: [
          // A field that went, which nobody can fill, is not waited for.
          step("send", "draft", "review", { fields: ["gone", field("label")] }),
          step("approve", "review", "approved", {
            reason: true,
            fourEyes: true,
          }),
          step("reopen", "approved", "draft"),
        ],
      };
      /** Saves a circuit, its rows moved where told. */
      const saveAs = (
        shape: CircuitDefinition,
        remap: Record<string, string> = {},
      ) =>
        codeOf(
          saveTableCircuit(db, {
            userId: actorId,
            tableId,
            physicalName: table.physicalName,
            storage: "external",
            keyed: true,
            circuit: shape,
            remap,
          }),
        );
      /** Saves the circuit without a state, its rows moved where told. */
      const save = (without = "", remap: Record<string, string> = {}) =>
        saveAs(
          {
            ...circuit,
            states: circuit.states.filter((item) => item.key !== without),
            steps: circuit.steps.filter(
              (item) => item.from !== without && item.to !== without,
            ),
          },
          remap,
        );
      expect(await save(), engine).toBe("ok");
      /** Saves the circuit with some of its states changed. */
      const reshaped = (
        changes: Record<string, Partial<(typeof circuit.states)[number]>>,
        remap: Record<string, string> = {},
      ) =>
        codeOf(
          saveTableCircuit(db, {
            userId: actorId,
            tableId,
            physicalName: table.physicalName,
            storage: "external",
            keyed: true,
            circuit: {
              ...circuit,
              states: circuit.states.map((item) => ({
                ...item,
                ...changes[item.key],
              })),
            },
            remap,
          }),
        );
      const sealing = {
        seal: true,
        writable: false,
        writableFields: null,
        delete: false,
      };
      const services = { db, bus: recordingBus().bus, log: () => undefined };
      // Read again: deletes were turned on after the table was exposed.
      const owner = {
        ...(await loadRowScope(
          db,
          {
            userId: actorId,
            bindings: [{ role: "owner", scope: "base", scopeId: baseId }],
          },
          await db
            .selectFrom("dataTables")
            .selectAll()
            .where("id", "=", tableId)
            .executeTakeFirstOrThrow(),
        )),
        role: "owner" as const,
      };
      const take = (
        rowId: string,
        transitionKey: string,
        userId = actorId,
        reason?: string,
      ) =>
        codeOf(
          transitionExternalRow(db, {
            userId,
            role: "owner",
            table,
            rowId,
            transitionKey,
            reason,
            source: "web",
            depth: 0,
          }),
        );
      const write = (values: Record<string, string | number>) =>
        codeOf(
          updateRows(services, owner, [{ rowId: "1", values }], {
            source: "web",
          }),
        );
      const entry = () =>
        db
          .selectFrom("externalStatuses")
          .select(["status", "fingerprint", "drift"])
          .where("tableId", "=", tableId)
          .where("rowId", "=", "1")
          .executeTakeFirst();
      const physical = (name: string) =>
        catalog.table.columns.find((column) => column.name === name)?.physical
          ?.name ?? name;
      const trace: unknown[] = [];
      // A step asks its fields filled, read from the client's row; who may
      // not read one is not told which it waits for.
      const told = (names: () => boolean) =>
        transitionExternalRow(db, {
          userId: actorId,
          role: "owner",
          table,
          rowId: "2",
          transitionKey: "send",
          names,
          source: "web",
          depth: 0,
        }).then(
          () => "ok",
          (error: unknown) => (error as AppError).detail,
        );
      expect(await told(() => false), engine).toBeUndefined();
      expect(await told(() => true), engine).toMatch(/\S/);
      trace.push(await take("2", "send"), await take("1", "send"));
      const read = (
        await readPage(
          db,
          catalog,
          { rowIds: ["1", "2"], limit: 10, timeZone: "UTC" },
          { total: false },
        )
      ).rows;
      await attachExternalStatuses(db, catalog, read);
      trace.push(
        read
          .sort((left, right) => left.id.localeCompare(right.id))
          .map((row) => [row.id, row.tableurdb_status]),
      );
      // In review only the label changes, and the row is not deleted.
      trace.push(
        await write({ [field("amount")]: 5 }),
        await write({ [field("label")]: "b" }),
        await codeOf(deleteRows(services, owner, ["1"], { source: "web" })),
      );
      // Another hand approves, and says why: the row is sealed.
      trace.push(
        await take("1", "approve", actorId, "Checked"),
        await take("1", "approve", reviewer),
        await take("1", "approve", reviewer, "Checked"),
      );
      const sealed = await entry();
      trace.push(
        sealed?.status,
        /^[0-9a-f]{64}$/.test(sealed?.fingerprint ?? ""),
      );
      trace.push(await write({ [field("label")]: "c" }));
      // A circuit that would free the sealed row is refused.
      trace.push(await save("approved", { approved: "draft" }));
      // Changed elsewhere, the sealed row is found changed.
      await outside(
        engine,
        engine === "oracle"
          ? 'update "review_rows" set "amount" = 9 where "id" = 1'
          : "update review_rows set amount = 9 where id = 1",
      );
      await checkSeals(
        { db, log: () => undefined },
        { tableId, rowIds: ["1"] },
      );
      trace.push(
        (
          ((await entry())?.drift as { fields?: string[] } | null)?.fields ?? []
        ).map(physical),
      );
      // Reopened, the row is in the first state again, its seal gone.
      trace.push(await take("1", "reopen"), (await entry()) ?? null);
      trace.push(await write({ [field("amount")]: 1 }));
      // A state that goes has its rows moved where they are told.
      // No row is shown sealed on values no step sealed: a state that
      // holds one does not start to seal, none is moved into one, and the
      // first state, which every row with no entry is in, does not seal.
      trace.push(
        await take("1", "send"),
        await reshaped({ review: sealing }),
        await save("review", { review: "approved" }),
        await reshaped({ draft: sealing }),
        await save("review", { review: "draft" }),
      );
      trace.push(
        (await entry())?.status,
        await write({ [field("amount")]: 2 }),
      );
      // A row an earlier version left in a state that seals, with no seal:
      // the circuit is still saved, and that state may stop sealing, for a
      // step to seal the row.
      await db
        .deleteFrom("externalStatuses")
        .where("tableId", "=", tableId)
        .where("rowId", "=", "2")
        .execute();
      await db
        .insertInto("externalStatuses")
        .values({ tableId, rowId: "2", status: "approved", updatedBy: actorId })
        .execute();
      trace.push(
        await save(),
        await reshaped({
          approved: { seal: false, writable: true, delete: true },
        }),
      );
      // Its entry goes again: the circuit is saved back as it was below.
      await db
        .deleteFrom("externalStatuses")
        .where("tableId", "=", tableId)
        .where("rowId", "=", "2")
        .execute();
      // A move by the circuit is no one's step: the reviewer sent the row,
      // the owner moved it to a check of its own, and may then take the
      // step that asks two people.
      trace.push(await save(), await take("1", "send", reviewer));
      trace.push(
        await saveAs(
          {
            ...circuit,
            states: circuit.states.map((item) =>
              item.key === "review" ? { ...item, key: "check" } : item,
            ),
            steps: circuit.steps.map((item) =>
              item.key === "send"
                ? { ...item, to: "check" }
                : item.key === "approve"
                  ? { ...item, from: "check" }
                  : item,
            ),
          },
          { review: "check" },
        ),
        await take("1", "approve", actorId, "Checked again"),
      );
      const events = await db
        .selectFrom("externalStatusEvents")
        .select(["action", "userId", "fingerprint", "reason", "detail"])
        .where("tableId", "=", tableId)
        .where("rowId", "=", "1")
        .orderBy("at")
        .orderBy("id")
        .execute();
      trace.push(
        events.map((event) => [
          event.action,
          event.userId === null
            ? "check"
            : event.userId === reviewer
              ? "reviewer"
              : "actor",
          event.fingerprint === null
            ? null
            : event.fingerprint === sealed?.fingerprint,
          event.reason,
          (event.detail as { from?: string; to?: string } | null)?.to ?? null,
        ]),
      );
      expect(trace, engine).toEqual([
        "value_required",
        "ok",
        [
          ["1", "review"],
          ["2", "draft"],
        ],
        "row_locked",
        "ok",
        "row_locked",
        "four_eyes",
        "reason_required",
        "ok",
        "approved",
        true,
        "row_locked",
        "row_locked",
        ["amount"],
        "ok",
        null,
        "ok",
        "ok",
        "state_holds_rows",
        "state_holds_rows",
        "state_holds_rows",
        "ok",
        "draft",
        "ok",
        "ok",
        "ok",
        "ok",
        "ok",
        "ok",
        "ok",
        [
          ["transition", "actor", null, null, "review"],
          ["transition", "reviewer", true, "Checked", "approved"],
          ["changed", "check", null, null, null],
          ["transition", "actor", true, null, "draft"],
          ["transition", "actor", null, null, "review"],
          // Moved by the circuit saved without its state, on its trail too.
          ["remapped", "actor", null, null, "draft"],
          ["transition", "reviewer", null, null, "review"],
          ["remapped", "actor", null, null, "check"],
          // Sealed again, over the values the row holds now.
          ["transition", "actor", false, "Checked again", "approved"],
        ],
      ]);
    },
    120_000,
  );

  it.each([
    ["postgres", "int", "conformance_reader"],
    ["mysql", "int", "'reader'@'%'"],
    ["mariadb", "int", "'reader'@'%'"],
    ["sqlserver", "int", "reader"],
    ["oracle", "number(10)", "reader"],
  ] as const)(
    "reads more than a page whole on %s: in a sort's order, and rows alike of a view without a key",
    async (engine, whole, reader) => {
      const q = (name: string) => (engine === "oracle" ? `"${name}"` : name);
      const on = engine === "mysql" || engine === "mariadb" ? "erp." : "";
      const grant = (name: string) =>
        `grant select on ${on}${q(name)} to ${reader}`;
      // Doubled from one row to 2,048, numbered from 1.
      const lined = await exposedTable(engine, "whole_lines", [
        `create table ${q("whole_lines")} (${q("id")} ${whole} primary key)`,
        `insert into ${q("whole_lines")} values (1)`,
        ...Array.from(
          { length: 11 },
          (_, power) =>
            `insert into ${q("whole_lines")} select ${q("id")} + ${String(2 ** power)} from ${q("whole_lines")}`,
        ),
        grant("whole_lines"),
      ]);
      const ids: string[] = [];
      await readAll(
        db,
        lined.catalog,
        [],
        (page) => {
          ids.push(...page.map((row) => row.id));
        },
        { sort: [{ column: lined.field("id"), direction: "desc" }] },
      );
      expect(ids).toEqual(
        Array.from({ length: 2048 }, (_, index) => String(2048 - index)),
      );

      // The first 1,100 all alike, more than a page of them.
      const alike = await exposedTable(engine, "whole_alike", [
        `create view ${q("whole_alike")} as select case when ${q("id")} <= 1100 then 0 else ${q("id")} end as ${q("amount")} from ${q("whole_lines")}`,
        grant("whole_alike"),
      ]);
      const amount = alike.field("amount");
      const amounts: number[] = [];
      await readAll(db, alike.catalog, [amount], (page) => {
        amounts.push(...page.map((row) => Number(row[amount])));
      });
      expect(amounts.sort((a, b) => a - b)).toEqual(
        Array.from({ length: 2048 }, (_, index) =>
          index < 1100 ? 0 : index + 1,
        ),
      );
    },
    120_000,
  );

  it.each([
    ["postgres", "int", "conformance_reader"],
    ["mysql", "int", "'reader'@'%'"],
    ["mariadb", "int", "'reader'@'%'"],
    ["sqlserver", "int", "reader"],
    ["oracle", "number(10)", "reader"],
  ] as const)(
    "names a row of a view without a key on %s by the id its upgrade moved the old one to",
    async (engine, whole, reader) => {
      const q = (name: string) => (engine === "oracle" ? `"${name}"` : name);
      const on = engine === "mysql" || engine === "mariadb" ? "erp." : "";
      const view = await exposedTable(engine, "keyless_ids", [
        `create table ${q("keyless_source")} (${q("id")} ${whole} primary key, ${q("label")} varchar(40))`,
        ...["1, 'plain'", "2, null", "3, 'it''s'", "4, 'plain'"].map(
          (values) => `insert into ${q("keyless_source")} values (${values})`,
        ),
        `create view ${q("keyless_ids")} as select ${q("id")} as ${q("n")}, ${q("label")} from ${q("keyless_source")}`,
        `grant select on ${on}${q("keyless_ids")} to ${reader}`,
      ]);
      const table = view.catalog.table;
      // The id each engine gave such a row through 0.29.3, which the
      // migration keyed in SQL: md5(secret || old id).
      const list = table.columns
        .flatMap((column) =>
          column.physical ? [`r."${column.physical.name}"`] : [],
        )
        .join(", ");
      const before: Record<Engine, string> = {
        postgres: "md5(row_to_json(r)::text)",
        mysql: `md5(json_array(${list}))`,
        mariadb: `md5(json_array(${list}))`,
        sqlserver: `lower(convert(char(32), hashbytes('MD5', (select ${list} for json path, without_array_wrapper)), 2))`,
        oracle: `lower(rawtohex(standard_hash(json_serialize(json_array(${list})), 'MD5')))`,
      };
      const source = declared.get(engine);
      if (!source) throw new Error(`no ${engine} source`);
      const old = await sourcePools().read(
        source.sourceId,
        (run) =>
          run({
            text: `select ${before[engine]} as "old_id" from "${source.schema}"."keyless_ids" r`,
            values: [],
          }),
        { primary: true },
      );
      const olds = old.map((row) => {
        const id = Object.entries(row).find(
          ([name]) => name.toLowerCase() === "old_id",
        )?.[1];
        expect(id, engine).toMatch(/^[0-9a-f]{32}$/);
        return String(id);
      });
      // Where the migration moved them, computed as it does, in PostgreSQL.
      const { rows: targets } = await sql<{ moved: string }>`
        select md5(s.content_secret || old.id) as moved
          from sources s,
               unnest(array[${sql.join(olds.map((id) => sql`${id}`))}]::text[]) as old(id)
         where s.id = ${source.sourceId}
      `.execute(db);
      const moved = targets.map(({ moved: id }) => id);
      const ids: string[] = [];
      await readAll(db, view.catalog, [], (page) => {
        ids.push(...page.map((row) => row.id));
      });
      expect(ids, engine).toHaveLength(4);
      expect([...ids].sort(), engine).toEqual([...moved].sort());
    },
    120_000,
  );

  it("offers no circuit to a client's table without a key", async () => {
    const { tableId, table } = await exposedTable("postgres", "review_free", [
      "create table review_free (id int, label varchar(20))",
      "grant select on review_free to conformance_reader",
    ]);
    const saving = saveTableCircuit(db, {
      userId: actorId,
      tableId,
      physicalName: table.physicalName,
      storage: "external",
      keyed: false,
      circuit: definitionOf(await loadTableCircuit(db, tableId)),
    });
    expect(await codeOf(saving)).toBe("external_table_no_key");
  });

  it("holds a client's row while a step seals it, and takes it back when the step stopped", async () => {
    const { tableId, table, field, scope } = await exposedTable(
      "postgres",
      "review_fenced",
      [
        "create table review_fenced (id int primary key, label varchar(20))",
        "insert into review_fenced values (1, 'a')",
        "grant select, update on review_fenced to conformance_reader",
      ],
      true,
    );
    const take = (transitionKey: string) =>
      codeOf(
        transitionExternalRow(db, {
          userId: actorId,
          role: "owner",
          table,
          rowId: "1",
          transitionKey,
          meaning: "Approuvé",
          proved: "password",
          source: "web",
          depth: 0,
        }),
      );
    const entry = () =>
      db
        .selectFrom("externalStatuses")
        .select(["status", "fencedFrom", "fingerprint"])
        .where("tableId", "=", tableId)
        .where("rowId", "=", "1")
        .executeTakeFirstOrThrow();
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    const write = async () =>
      codeOf(
        updateRows(
          services,
          await scope(),
          [{ rowId: "1", values: { [field("label")]: "b" } }],
          { source: "web" },
        ),
      );
    expect(await take("submit")).toBe("ok");
    // A lock that took the state and has not sealed the row yet, as its
    // process left it when it stopped.
    await db
      .updateTable("externalStatuses")
      .set({ status: "locked", fencedFrom: "submitted" })
      .where("tableId", "=", tableId)
      .where("rowId", "=", "1")
      .execute();
    const trace: unknown[] = [
      await take("sign"),
      await take("unlock"),
      await write(),
      await entry(),
    ];
    // Past its time, the scheduled check takes the row back where it was.
    await db
      .updateTable("externalStatuses")
      .set({ updatedAt: new Date(Date.now() - 600_000) })
      .where("tableId", "=", tableId)
      .where("rowId", "=", "1")
      .execute();
    await checkSeals({ db, log: () => undefined });
    trace.push(await entry(), await take("lock"));
    const sealed = await entry();
    trace.push(
      sealed.status,
      sealed.fencedFrom,
      /^[0-9a-f]{64}$/.test(sealed.fingerprint ?? ""),
    );
    expect(trace).toEqual([
      "source_row_busy",
      "source_row_busy",
      "row_locked",
      { status: "locked", fencedFrom: "submitted", fingerprint: null },
      { status: "submitted", fencedFrom: null, fingerprint: null },
      "ok",
      "locked",
      null,
      true,
    ]);
  });

  const SEALED_BEFORE: ReadonlyArray<{
    engine: Engine;
    statements: readonly string[];
    column: string;
    nudge: string;
    /** A change the first reading could not see. */
    under: string;
  }> = [
    {
      engine: "postgres",
      statements: [
        "create table sealed_before (id int primary key, v real)",
        "insert into sealed_before values (1, 16777216)",
        "grant select on sealed_before to conformance_reader",
      ],
      column: "v",
      nudge: "update sealed_before set v = 26777216 where id = 1",
      under: "update sealed_before set v = 16777218 where id = 1",
    },
    {
      engine: "mysql",
      statements: [
        "create table sealed_before (id int primary key, v time)",
        "insert into sealed_before values (1, '40:00:00')",
        "grant select on erp.sealed_before to 'reader'@'%'",
      ],
      column: "v",
      nudge: "update sealed_before set v = '41:00:00' where id = 1",
      under: "update sealed_before set v = '40:00:01' where id = 1",
    },
    {
      engine: "mariadb",
      statements: [
        "create table sealed_before (id int primary key, v varbinary(8))",
        "insert into sealed_before values (1, x'4142')",
        "grant select on erp.sealed_before to 'reader'@'%'",
      ],
      column: "v",
      nudge: "update sealed_before set v = x'4144' where id = 1",
      under: "update sealed_before set v = x'4143' where id = 1",
    },
    {
      engine: "sqlserver",
      statements: [
        "create table sealed_before (id int primary key, v money)",
        "insert into sealed_before values (1, 12.3456)",
        "grant select on sealed_before to reader",
      ],
      column: "v",
      nudge: "update sealed_before set v = 13.3456 where id = 1",
      under: "update sealed_before set v = 12.3457 where id = 1",
    },
    {
      engine: "oracle",
      statements: [
        'create table "sealed_before" ("id" number(10) primary key, "v" binary_double)',
        'insert into "sealed_before" values (1, 1e-11D)',
        'grant select on "sealed_before" to reader',
      ],
      column: "v",
      nudge: 'update "sealed_before" set "v" = 1 where "id" = 1',
      under: 'update "sealed_before" set "v" = 2e-11D where "id" = 1',
    },
  ];

  it.each(SEALED_BEFORE)(
    "keeps a seal made before the reading changed on $engine, then renews it",
    async ({ engine, statements, column, under, nudge }) => {
      const { tableId, catalog, field, rows } = await exposedTable(
        engine,
        "sealed_before",
        statements,
      );
      const told: unknown[] = [];
      const sealDeps = {
        db,
        log: () => undefined,
        notify: (items: unknown[]) => {
          told.push(...items);
          return Promise.resolve();
        },
      };
      // Sealed as the version before read it.
      const [before] = await rows({}, { ...catalog, firstSealReading: true });
      if (!before) throw new Error("no row");
      const sealed = sealRow(catalog.table, before, 1);
      const fingerprint = createHash("sha256")
        .update(`tableurdb-seal-1\n${sealText(sealed)}`)
        .digest("hex");
      await db
        .insertInto("externalStatuses")
        .values({
          tableId,
          rowId: "1",
          status: "locked",
          sealed,
          fingerprint,
          sealedAt: new Date(),
          sealFormat: 1,
          version: 1,
        })
        .execute();
      const state = () =>
        db
          .selectFrom("externalStatuses")
          .select(["sealFormat", "sealed", "drift", "fingerprint"])
          .where("tableId", "=", tableId)
          .where("rowId", "=", "1")
          .executeTakeFirstOrThrow();
      const actions = async () =>
        (
          await db
            .selectFrom("externalStatusEvents")
            .select(["action", "detail", "fingerprint"])
            .where("tableId", "=", tableId)
            .orderBy("at")
            .orderBy("id")
            .execute()
        ).map((event) => event.action);

      // Nothing moved: no alert, and it is sealed again, the trail says so.
      await checkSeals(sealDeps, { tableId, rowIds: ["1"] });
      const renewed = await state();
      expect(renewed.drift, engine).toBeNull();
      expect(told, engine).toEqual([]);
      expect(renewed.sealFormat, engine).toBe(3);
      expect(renewed.fingerprint, engine).not.toBe(fingerprint);
      const [now] = await rows();
      expect(renewed.sealed, engine).toEqual(sealRow(catalog.table, now ?? {}));
      expect(await actions(), engine).toEqual(["resealed"]);
      const event = await db
        .selectFrom("externalStatusEvents")
        .select(["detail", "fingerprint"])
        .where("tableId", "=", tableId)
        .executeTakeFirstOrThrow();
      expect(event.fingerprint).toBe(renewed.fingerprint);
      expect((event.detail as { previous?: string }).previous).toBe(
        fingerprint,
      );

      // What the first reading could not see, the new seal does.
      await outside(engine, under);
      await checkSeals(sealDeps, { tableId, rowIds: ["1"] });
      expect(
        ((await state()).drift as { fields?: string[] } | null)?.fields,
        engine,
      ).toEqual([field(column)]);
      expect(told.length, engine).toBeGreaterThan(0);
      expect(await actions(), engine).toEqual(["resealed", "changed"]);

      // A seal of the first format on a row that did move is not renewed.
      // Written as the version before wrote it, before a seal changed only
      // with its step (ADR 0180).
      await ownerDb.transaction().execute(async (tx) => {
        await sql`alter table external_statuses disable trigger tableurdb_hold_seals_update`.execute(
          tx,
        );
        await tx
          .updateTable("externalStatuses")
          .set({
            sealFormat: 1,
            sealed,
            fingerprint,
            drift: null,
            driftAt: null,
          })
          .where("tableId", "=", tableId)
          .execute();
        await sql`alter table external_statuses enable trigger tableurdb_hold_seals_update`.execute(
          tx,
        );
      });
      await outside(engine, nudge);
      await checkSeals(sealDeps, { tableId, rowIds: ["1"] });
      const moved = await state();
      expect(moved.sealFormat, engine).toBe(1);
      expect(moved.fingerprint, engine).toBe(fingerprint);
      expect((moved.drift as { fields?: string[] }).fields, engine).toEqual([
        field(column),
      ]);
    },
    180_000,
  );

  it("seals the time of day an Oracle DATE holds, and renews a seal made without it", async () => {
    // Written as a timestamp, which the column keeps as its DATE.
    const at = (time: string) => `'2026-03-04 ${time}'`;
    const { table, tableId, catalog, field, rows } = await exposedTable(
      "oracle",
      "dated_seal",
      [
        'create table "dated_seal" ("id" number(10) primary key, "due" date)',
        `insert into "dated_seal" values (1, ${at("15:30:00")})`,
        `insert into "dated_seal" values (2, ${at("15:30:00")})`,
        `insert into "dated_seal" values (3, ${at("15:30:00")})`,
        'grant select, update on "dated_seal" to reader',
      ],
      true,
    );
    const sealDeps = {
      db,
      log: () => undefined,
      notify: () => Promise.resolve(),
    };
    const entry = (rowId: string) =>
      db
        .selectFrom("externalStatuses")
        .select(["sealFormat", "sealed", "drift", "fingerprint"])
        .where("tableId", "=", tableId)
        .where("rowId", "=", rowId)
        .executeTakeFirstOrThrow();
    const due = (rowId: string) =>
      entry(rowId).then(
        (held) => (held.sealed as Record<string, unknown>)[field("due")],
      );
    const drift = (rowId: string) =>
      entry(rowId).then(
        (held) => (held.drift as { fields?: string[] } | null)?.fields,
      );
    // A page shows the day, and nothing of the time.
    const [shown] = await rows();
    expect(shown?.[field("due")]).toBe("2026-03-04");
    expect(Object.keys(shown ?? {})).not.toContain("tableurdb_times");

    // Row 1 is sealed at a step: its seal holds the time.
    for (const transitionKey of ["submit", "lock"]) {
      expect(
        await codeOf(
          transitionExternalRow(db, {
            userId: actorId,
            role: "owner",
            table,
            rowId: "1",
            transitionKey,
            source: "web",
            depth: 0,
          }),
        ),
      ).toBe("ok");
    }
    expect((await entry("1")).sealFormat).toBe(3);
    expect(await due("1")).toBe("2026-03-04 15:30:00");

    // Rows 2 and 3 were sealed by the version before, which read the day
    // alone.
    const page = await rows();
    for (const before of page.slice(1)) {
      const sealed = sealRow(catalog.table, before, 2);
      expect(sealed[field("due")]).toBe("2026-03-04");
      await db
        .insertInto("externalStatuses")
        .values({
          tableId,
          rowId: before.id,
          status: "locked",
          sealed,
          fingerprint: createHash("sha256")
            .update(`tableurdb-seal-2\n${sealText(sealed)}`)
            .digest("hex"),
          sealedAt: new Date(),
          sealFormat: 2,
          version: 1,
        })
        .execute();
    }
    const fingerprint = (await entry("2")).fingerprint;
    // A step on row 3 compares it as it was read, and seals it anew first.
    expect(
      await codeOf(
        transitionExternalRow(db, {
          userId: actorId,
          role: "owner",
          table,
          rowId: "3",
          transitionKey: "sign",
          meaning: "Approuvé",
          proved: "password",
          source: "web",
          depth: 0,
        }),
      ),
    ).toBe("ok");
    expect((await entry("3")).sealFormat).toBe(3);
    expect(await due("3")).toBe("2026-03-04 15:30:00");
    expect(
      (
        await db
          .selectFrom("externalStatusEvents")
          .select("action")
          .where("tableId", "=", tableId)
          .where("rowId", "=", "3")
          .orderBy("at")
          .orderBy("id")
          .execute()
      ).map((event) => event.action),
    ).toEqual(["resealed", "sign"]);
    // Compared as it was read, then sealed again with the time.
    await checkSeals(sealDeps, { tableId, rowIds: ["1", "2", "3"] });
    const renewed = await entry("2");
    expect(renewed.drift).toBeNull();
    expect(renewed.sealFormat).toBe(3);
    expect(await due("2")).toBe("2026-03-04 15:30:00");
    const event = await db
      .selectFrom("externalStatusEvents")
      .select(["action", "detail", "fingerprint"])
      .where("tableId", "=", tableId)
      .where("rowId", "=", "2")
      .executeTakeFirstOrThrow();
    expect(event.action).toBe("resealed");
    expect(event.fingerprint).toBe(renewed.fingerprint);
    expect(event.detail).toMatchObject({
      from: 2,
      to: 3,
      previous: fingerprint,
    });
    expect(await drift("1")).toBeUndefined();
    expect(await drift("3")).toBeUndefined();

    // Another application moves the time and leaves the day: both seals see it.
    await outside(
      "oracle",
      `update "dated_seal" set "due" = ${at("16:30:00")}`,
    );
    await checkSeals(sealDeps, { tableId, rowIds: ["1", "2", "3"] });
    expect(await drift("1")).toEqual([field("due")]);
    expect(await drift("2")).toEqual([field("due")]);
    expect(await drift("3")).toEqual([field("due")]);
  }, 180_000);

  it("refuses a text a column's code page would alter, and writes one it keeps", async () => {
    const { field, rows, scope } = await exposedTable(
      "sqlserver",
      "code_page",
      [
        "create table code_page (id int primary key, lat varchar(50) collate Latin1_General_100_CI_AS, big varchar(max) collate Latin1_General_100_CI_AS, uni nvarchar(50), utf varchar(50) collate Latin1_General_100_CI_AS_SC_UTF8, pad char(10) collate Latin1_General_100_CI_AS)",
        "insert into code_page values (1, 'before', 'before', N'before', 'before', 'before')",
        "grant select, update on code_page to reader",
      ],
      true,
    );
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    const owner = await scope();
    const write = (values: Record<string, string>) =>
      updateRows(services, owner, [{ rowId: "1", values }], { source: "web" });
    const cell = async (name: string) => (await rows())[0]?.[field(name)];
    for (const name of ["lat", "big"]) {
      const refused = await write({ [field(name)]: "日本語 🎉" }).catch(
        (error: unknown) => error,
      );
      expect(refused, name).toBeInstanceOf(AppError);
      expect((refused as AppError).code).toBe("source_value_unrepresentable");
      expect((refused as AppError).detail).toBe(name);
      expect(await cell(name), name).toBe("before");
    }
    // A character it lacks may become a near one, as silently.
    const nearOne = await write({ [field("lat")]: "Āb" }).catch(
      (error: unknown) => error,
    );
    expect((nearOne as AppError).code).toBe("source_value_unrepresentable");
    expect(await cell("lat")).toBe("before");
    await write({ [field("lat")]: "été 10 €" });
    expect(await cell("lat")).toBe("été 10 €");
    await write({ [field("uni")]: "日本語 🎉" });
    expect(await cell("uni")).toBe("日本語 🎉");
    await write({ [field("utf")]: "日本語 🎉" });
    expect(await cell("utf")).toBe("日本語 🎉");
    await write({ [field("pad")]: "court" });
    expect(String(await cell("pad")).trimEnd()).toBe("court");
  }, 120_000);

  it("keeps seven decimals of a second where the column does, and only there", async () => {
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    const seven = "2026-01-02T03:04:05.1234567+00:00";
    const onServer = await exposedTable(
      "sqlserver",
      "seven_ss",
      [
        "create table seven_ss (id int primary key, dt datetime2(7), dto datetimeoffset(7))",
        "insert into seven_ss values (1, null, null)",
        "grant select, update on seven_ss to reader",
      ],
      true,
    );
    await updateRows(
      services,
      await onServer.scope(),
      [
        {
          rowId: "1",
          values: {
            [onServer.field("dt")]: seven,
            [onServer.field("dto")]: seven,
          },
        },
      ],
      { source: "web" },
    );
    const [row] = await onServer.rows();
    expect(row?.[onServer.field("dt")]).toBe(seven);
    expect(row?.[onServer.field("dto")]).toBe(seven);
    // Emptied, then put back from the row's history to its last decimal.
    await updateRows(
      services,
      await onServer.scope(),
      [{ rowId: "1", values: { [onServer.field("dt")]: null } }],
      { source: "web" },
    );
    const scope = await onServer.scope();
    const emptied = await db
      .selectFrom("externalWrites")
      .select("id")
      .where("tableId", "=", scope.table.id)
      .orderBy("requestedAt", "desc")
      .limit(1)
      .executeTakeFirstOrThrow();
    await revertRow(services, scope, {
      recordId: "1",
      eventId: emptied.id,
      field: onServer.field("dt"),
      seen: { [onServer.field("dt")]: null },
    });
    expect((await onServer.rows())[0]?.[onServer.field("dt")]).toBe(seven);
    const eight = "2026-01-02T03:04:05.12345678+00:00";
    expect(
      await codeOf(
        updateRows(
          services,
          await onServer.scope(),
          [{ rowId: "1", values: { [onServer.field("dt")]: eight } }],
          { source: "web" },
        ),
      ),
    ).toBe("invalid_cell");
    const onPostgres = await exposedTable(
      "postgres",
      "seven_pg",
      [
        "create table seven_pg (id int primary key, at timestamptz)",
        "insert into seven_pg values (1, null)",
        "grant select, update on seven_pg to conformance_reader",
      ],
      true,
    );
    expect(
      await codeOf(
        updateRows(
          services,
          await onPostgres.scope(),
          [{ rowId: "1", values: { [onPostgres.field("at")]: seven } }],
          { source: "web" },
        ),
      ),
    ).toBe("invalid_cell");
  }, 120_000);

  it("applies field and row rules where the rows live", async () => {
    const deps = { db, key, settings };
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => "ok",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    const member = (
      await db
        .insertInto("users")
        .values({ email: "member@example.com", displayName: "Member" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    // An editor of each client's table alone: a rule narrows only a role
    // given on its table (ADR 0131).
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const trace: unknown[] = [];
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId,
        tables: [{ schema, name: "staff" }],
      });
      await setTableWrites(deps, actorId, {
        tableId,
        update: true,
        insert: false,
        delete: false,
      });
      const owned = await loadEngine(db, tableId, () => true);
      const field = (physical: string) => columnOf(owned.engine, physical);
      // Sales only; salaries hidden; names read-only.
      await giveOnTableOnly(db, actorId, tableId, member, "editor");
      await narrowOn(db, actorId, {
        tableId,
        userId: member,
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: field("dept"), op: "is", value: "sales" }],
        },
        // A field the rules do not name is hidden: each one is named.
        columns: [
          { column: field("id"), access: "read" },
          { column: field("dept"), access: "write" },
          { column: field("salary"), access: "hide" },
          { column: field("name"), access: "read" },
        ],
      });
      const bindings = await loadBindings(db, member);
      const { engine: reader } = await readerEngine(db, tableId, {
        userId: member,
        bindings,
      });
      const fields = visibleFields(reader);
      const page = (filter?: Parameters<typeof readPage>[2]["filter"]) =>
        readPage(
          db,
          reader,
          {
            ...(filter ? { filter } : {}),
            ...(fields ? { fields } : {}),
            sort: [{ column: field("id"), direction: "asc" }],
            limit: 10,
            timeZone: "UTC",
          },
          { total: true },
        );
      const all = await page();
      trace.push(
        all.total,
        all.rows.map((row) => [
          row.id,
          row[field("name")],
          field("salary") in row,
        ]),
      );
      // A hidden field filters as empty: its values do not leak.
      const rich = await page({
        conjunction: "and",
        conditions: [{ column: field("salary"), op: "gt", value: "150" }],
      });
      trace.push(rich.total);
      // Aggregates count what the reader may see.
      trace.push(
        await aggregateRows(db, reader, { timeZone: "UTC" }, [
          { column: field("id"), fn: "count_all" },
        ]),
      );
      // Writes: a read-only field, a row outside the rule, a writable one.
      const table = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", tableId)
        .executeTakeFirstOrThrow();
      const scope = await loadRowScope(db, { userId: member, bindings }, table);
      const edit = (rowId: string, name: string, value: string) =>
        failure(
          updateRows(
            services,
            scope,
            [{ rowId, values: { [field(name)]: value } }],
            { source: "web" },
          ),
        );
      trace.push(
        await edit("1", "name", "Anne"),
        await edit("2", "dept", "ops"),
        await edit("1", "dept", "sales"),
        await edit("3", "salary", "1"),
      );
      traces.set(engine, trace);
    }
    const reference = traces.get("postgres");
    expect(reference).toEqual([
      2,
      [
        ["1", "Ann", false],
        ["3", "Cy", false],
      ],
      0,
      [2],
      "access_denied",
      "access_denied",
      "ok",
      "access_denied",
    ]);
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(asRead(engine, traces.get(engine)), engine).toEqual(
        asRead(engine, reference),
      );
    }
  }, 300_000);

  // A text or a blank, beside a column that has a collation of its own:
  // MySQL and MariaDB once gave the two no collation, and refused to
  // compare or sort what they made.
  it("filters, sorts and searches a text shown or computed on some rows", async () => {
    const deps = { db, key, settings };
    const member = (
      await db
        .insertInto("users")
        .values({ email: "some-rows@example.com", displayName: "Some Rows" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      // A base of its own: the table is exposed elsewhere already.
      const base = await insertBase(db, actorId, { name: `Some ${engine}` });
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [{ schema, name: "staff" }],
      });
      const computed = async (label: string, formulaSource: string) =>
        (
          await addColumn(db, actorId, tableId, {
            label,
            fieldType: "formula",
            formulaSource,
          })
        ).name;
      // A name or nothing, a name and a number, a name or a number.
      const some = await computed("some", "IF({salary} > 150, {name})");
      const joined = await computed("joined", "{name} & {salary}");
      const either = await computed(
        "either",
        "IF({salary} > 150, {name}, {salary})",
      );
      const { engine: owned } = await loadEngine(db, tableId, () => true);
      const field = (physical: string) => columnOf(owned, physical);
      // To the member, names on the rows of sales only.
      const narrowed = await readerOfSomeRows(
        tableId,
        member,
        [field("id"), field("dept"), field("salary")],
        field("name"),
        { column: field("dept"), op: "is", value: "sales" },
      );
      const ids = (
        reader: EngineCatalog,
        spec: Pick<
          Parameters<typeof readPage>[2],
          "filter" | "sort" | "search"
        >,
      ) => {
        const fields = visibleFields(reader);
        return readPage(
          db,
          reader,
          {
            ...spec,
            ...(fields ? { fields } : {}),
            limit: 10,
            timeZone: "UTC",
          },
          { total: false },
        ).then((page) => page.rows.map((row) => row.id), failed);
      };
      const byId = {
        sort: [{ column: field("id"), direction: "asc" as const }],
      };
      const holding = (column: string, op: "is_not_empty" | "contains") => ({
        filter: {
          conjunction: "and" as const,
          conditions: [
            { column, op, ...(op === "contains" ? { value: "o" } : {}) },
          ],
        },
        ...byId,
      });
      const by = (column: string) => ({
        sort: [
          { column, direction: "asc" as const },
          { column: field("id"), direction: "asc" as const },
        ],
      });
      traces.set(engine, [
        // Each formula, as the table's owner reads it.
        await ids(owned, holding(some, "is_not_empty")),
        await ids(owned, holding(some, "contains")),
        await ids(owned, by(some)),
        await ids(owned, holding(joined, "contains")),
        await ids(owned, by(joined)),
        await ids(owned, holding(either, "contains")),
        await ids(owned, by(either)),
        await ids(owned, { search: "Cy", ...byId }),
        // The name, as the member reads it: Bob's is not theirs to find.
        await ids(narrowed, holding(field("name"), "is_not_empty")),
        await ids(narrowed, holding(field("name"), "contains")),
        await ids(narrowed, by(field("name"))),
        await ids(narrowed, { search: "Cy", ...byId }),
        await ids(narrowed, { search: "Bob", ...byId }),
      ]);
    }
    const reference = traces.get("postgres");
    expect(reference).toEqual([
      ["2", "3", "4"],
      ["2"],
      ["2", "3", "4", "1"],
      ["2"],
      ["1", "2", "3", "4"],
      ["2"],
      ["1", "2", "3", "4"],
      ["3"],
      ["1", "3"],
      [],
      ["1", "3", "2", "4"],
      ["3"],
      [],
    ]);
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(traces.get(engine), engine).toEqual(reference);
    }
  }, 300_000);

  it("reads a synced table from its copy, and tells what changed", async () => {
    const deps = { db, key, settings };
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => "ok",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const trace: unknown[] = [];
      const { bus, published } = recordingBus();
      const syncDeps = { db, bus, log: () => undefined };
      // A base of its own: these tables are exposed elsewhere already.
      const base = await insertBase(db, actorId, { name: `Sync ${engine}` });
      const {
        tableIds: [casesId = "", teamsId = "", staffId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [
          { schema, name: "cases" },
          { schema, name: "teams" },
          { schema, name: "staff" },
        ],
      });
      const read = async (tableId: string) => {
        const { engine: catalog } = await loadEngine(db, tableId, () => true);
        const page = await readPage(
          db,
          catalog,
          {
            sort: [{ column: columnOf(catalog, "id"), direction: "asc" }],
            limit: 50,
            timeZone: "UTC",
          },
          { total: true },
        );
        return {
          synced: catalog.table.external?.synced === true,
          total: page.total,
          rows: page.rows.map((row) =>
            Object.fromEntries(
              Object.entries(row).filter(
                ([name]) => !name.startsWith("tableurdb_"),
              ),
            ),
          ),
        };
      };
      const live = await read(casesId);
      // Both ends of the link are copied: it reads in the copy too.
      for (const tableId of [teamsId, casesId, staffId]) {
        await setTableSync(db, actorId, { tableId, intervalMinutes: 15 });
        trace.push(await runSync(syncDeps, tableId));
      }
      const copied = await read(casesId);
      trace.push(live.synced, copied.synced, copied.total === live.total);
      expect(copied.rows, engine).toEqual(live.rows);
      // Teams read live again: a copy cannot join them, the link reads
      // empty and the rest of the row as before.
      await setTableSync(db, actorId, {
        tableId: teamsId,
        intervalMinutes: null,
      });
      const { engine: casesEngine } = await loadEngine(db, casesId, () => true);
      const team = columnOf(casesEngine, "g");
      const apart = await read(casesId);
      trace.push(
        apart.rows.every(
          (row) => Array.isArray(row[team]) && row[team].length === 0,
        ),
        apart.rows.map((row) => ({ ...row, [team]: null })),
      );
      expect(apart.rows.map((row) => ({ ...row, [team]: null }))).toEqual(
        live.rows.map((row) => ({ ...row, [team]: null })),
      );
      trace.pop();

      // Another application adds, changes, and deletes rows.
      await outside(
        engine,
        engine === "sqlserver"
          ? "update staff set name = N'Ann B' where id = 1; insert into staff values (5, N'Eve', N'ops', 500.00); delete from staff where id = 4"
          : "update staff set name = 'Ann B' where id = 1; insert into staff values (5, 'Eve', 'ops', 500.00); delete from staff where id = 4",
      );
      published.length = 0;
      trace.push(await runSync(syncDeps, staffId));
      trace.push(
        published
          .map(
            (item) =>
              item.message as { type: string; op?: string; rowIds?: string[] },
          )
          .filter((message) => message.type === "rows")
          .map((message) => [message.op, message.rowIds])
          .sort((left, right) =>
            String(left[0]).localeCompare(String(right[0])),
          ),
      );
      const state = await db
        .selectFrom("externalSyncs")
        .select(["changes", "rowCount", "errorCode"])
        .where("tableId", "=", staffId)
        .executeTakeFirstOrThrow();
      trace.push(state);
      const staff = await read(staffId);
      const { engine: staffEngine } = await loadEngine(db, staffId, () => true);
      trace.push(
        staff.rows.map((row) => [row.id, row[columnOf(staffEngine, "name")]]),
      );
      // A copy takes no writes.
      const table = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", staffId)
        .executeTakeFirstOrThrow();
      const scope = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: base.id }],
        },
        table,
      );
      trace.push(
        await failure(
          updateRows(
            { db, bus, log: () => undefined },
            scope,
            [{ rowId: "1", values: { [columnOf(staffEngine, "name")]: "x" } }],
            { source: "web" },
          ),
        ),
      );
      // Live again: the copy is gone, and the client's table is read.
      await setTableSync(db, actorId, {
        tableId: staffId,
        intervalMinutes: null,
      });
      trace.push((await read(staffId)).synced);
      // The copy goes once reads on it ended (the job a minute later).
      await dropUnusedCopy(db, staffId);
      const { rows: copies } = await sql<{ name: string }>`
        select tablename as "name" from pg_tables where schemaname = 'tableurdb_sync'
      `.execute(db);
      trace.push(
        copies.some((row) => row.name.includes(staffId.replaceAll("-", ""))),
      );
      traces.set(engine, trace);
    }
    const reference = traces.get("postgres");
    expect(reference).toEqual([
      900,
      900,
      900,
      false,
      true,
      true,
      true,
      900,
      [
        ["delete", ["4"]],
        ["insert", ["5"]],
        ["update", ["1"]],
      ],
      { changes: 3, rowCount: "4", errorCode: null },
      [
        ["1", "Ann B"],
        ["2", "Bob"],
        ["3", "Cy"],
        ["5", "Eve"],
      ],
      "external_table_synced",
      false,
      false,
    ]);
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(asRead(engine, traces.get(engine)), engine).toEqual(
        asRead(engine, reference),
      );
    }
  }, 300_000);

  it("refreshes a synced table by its change column", async () => {
    const deps = { db, key, settings };
    const failure = (promise: Promise<unknown>) =>
      promise.then(
        () => "ok",
        (error: unknown) =>
          error instanceof AppError ? error.code : String(error),
      );
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const trace: unknown[] = [];
      const { bus, published } = recordingBus();
      const syncDeps = { db, bus, log: () => undefined };
      const base = await insertBase(db, actorId, {
        name: `Incremental ${engine}`,
      });
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [{ schema, name: "watched" }],
      });
      const text = (value: string) =>
        engine === "sqlserver" ? `N'${value}'` : `'${value}'`;
      // SQL Server's fixture has no trigger: the application moves it.
      const touch =
        engine === "sqlserver" ? ", changed = sysutcdatetime()" : "";
      // The column's clock, moved by some seconds.
      const shifted = (seconds: number) =>
        ({
          postgres: `clock_timestamp() + interval '${String(seconds)} seconds'`,
          mysql: `current_timestamp(3) + interval ${String(seconds)} second`,
          mariadb: `current_timestamp(3) + interval ${String(seconds)} second`,
          sqlserver: `dateadd(second, ${String(seconds)}, sysutcdatetime())`,
          oracle: `sys_extract_utc(systimestamp) + numtodsinterval(${String(seconds)}, 'SECOND')`,
        })[engine];
      await outside(
        engine,
        `insert into watched (id, label) values (40, ${text("p")})`,
      );
      // A column that does not tell changes is refused, as for a watch.
      trace.push(
        await failure(
          setTableSync(db, actorId, {
            tableId,
            intervalMinutes: 15,
            syncMode: "incremental",
            changeColumn: "label",
          }),
        ),
      );
      await setTableSync(db, actorId, {
        tableId,
        intervalMinutes: 15,
        syncMode: "incremental",
        changeColumn: "changed",
        fullEvery: 2,
      });
      // The first refresh copies the table whole and takes its mark.
      trace.push(await runSync(syncDeps, tableId));
      const copy = async () => {
        const { engine: catalog } = await loadEngine(db, tableId, () => true);
        const label = columnOf(catalog, "label");
        const page = await readPage(
          db,
          catalog,
          { rowIds: ["40", "41", "42", "43"], limit: 4, timeZone: "UTC" },
          { total: false },
        );
        return page.rows
          .map((row): [string, unknown] => [row.id, row[label]])
          .sort((left, right) => left[0].localeCompare(right[0]));
      };
      trace.push(await copy());
      await outside(
        engine,
        `update watched set label = ${text("q")}${touch} where id = 40`,
      );
      await outside(
        engine,
        `insert into watched (id, label) values (41, ${text("r")})`,
      );
      // An incremental pass reads the rows past the mark, live, and tells
      // the ones it adds from the ones it changes.
      published.length = 0;
      trace.push(await runSync(syncDeps, tableId), await copy());
      trace.push(
        published
          .map(({ message }) => message as { op?: string; rowIds?: string[] })
          .flatMap(({ op, rowIds }) => (op && rowIds ? [[op, rowIds]] : [])),
      );
      const state = async () =>
        db
          .selectFrom("externalSyncs")
          .select(["changes", "refreshCount", "errorCode"])
          .where("tableId", "=", tableId)
          .executeTakeFirstOrThrow();
      trace.push(await state());
      // A delete is not seen by a pass; the full copy every 2 finds it.
      await outside(engine, "delete from watched where id = 40");
      trace.push(await runSync(syncDeps, tableId), await copy());
      trace.push(await runSync(syncDeps, tableId), await copy(), await state());
      // A row dated ahead of the engine's clock is copied, and hides no
      // change made after it.
      await outside(
        engine,
        `insert into watched (id, label, changed) values (42, ${text("s")}, ${shifted(7200)})`,
      );
      trace.push(await runSync(syncDeps, tableId), await copy(), await state());
      await outside(
        engine,
        `update watched set label = ${text("t")}${touch} where id = 41`,
      );
      // A transaction that committed late lands behind the mark.
      await outside(
        engine,
        `insert into watched (id, label, changed) values (43, ${text("u")}, ${shifted(-60)})`,
      );
      trace.push(await runSync(syncDeps, tableId), await copy(), await state());
      // A mark an earlier version took past the clock hides nothing: the
      // table is copied whole at once.
      const { watermark } = await db
        .selectFrom("externalSyncs")
        .select("watermark")
        .where("tableId", "=", tableId)
        .executeTakeFirstOrThrow();
      const past = JSON.parse(watermark ?? "{}") as { value: string };
      await db
        .updateTable("externalSyncs")
        .set({
          refreshCount: 1,
          watermark: JSON.stringify({
            value: `2099${past.value.slice(4)}`,
            key: null,
          }),
        })
        .where("tableId", "=", tableId)
        .execute();
      await outside(
        engine,
        `update watched set label = ${text("v")}${touch} where id = 41`,
      );
      trace.push(await runSync(syncDeps, tableId), await copy(), await state());
      // The mark that copy took is behind the clock, and knows the row
      // dated ahead: the next pass finds nothing to copy.
      trace.push(await runSync(syncDeps, tableId), await state());
      await outside(engine, "delete from watched where id in (42, 43)");
      await outside(engine, "delete from watched where id = 41");
      await setTableSync(db, actorId, { tableId, intervalMinutes: null });
      traces.set(engine, trace);
    }
    const reference = traces.get("postgres");
    expect(reference).toEqual([
      "source_watch_column",
      900,
      [["40", "p"]],
      900,
      [
        ["40", "q"],
        ["41", "r"],
      ],
      [
        ["insert", ["41"]],
        ["update", ["40"]],
      ],
      { changes: 2, refreshCount: 1, errorCode: null },
      900,
      [
        ["40", "q"],
        ["41", "r"],
      ],
      900,
      [["41", "r"]],
      { changes: 1, refreshCount: 0, errorCode: null },
      900,
      [
        ["41", "r"],
        ["42", "s"],
      ],
      { changes: 1, refreshCount: 1, errorCode: null },
      900,
      [
        ["41", "t"],
        ["42", "s"],
        ["43", "u"],
      ],
      { changes: 2, refreshCount: 2, errorCode: null },
      900,
      [
        ["41", "v"],
        ["42", "s"],
        ["43", "u"],
      ],
      { changes: 1, refreshCount: 0, errorCode: null },
      900,
      { changes: 0, refreshCount: 1, errorCode: null },
    ]);
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(asRead(engine, traces.get(engine)), engine).toEqual(
        asRead(engine, reference),
      );
    }
  }, 300_000);

  /** The client's table `cases` on a source, exposed in a base of its own. */
  const exposedCases = async (
    sourceId: string,
    schema: string,
    name: string,
  ): Promise<string> => {
    const base = await insertBase(db, actorId, { name });
    const {
      tableIds: [casesId = ""],
    } = await exposeTables({ db, key, settings }, actorId, {
      sourceId,
      baseId: base.id,
      tables: [{ schema, name: "cases" }],
    });
    return casesId;
  };
  /** That table as the read engine knows it, and each column's field. */
  const casesCatalog = async (casesId: string) => {
    const { engine: catalog } = await loadEngine(db, casesId, () => true);
    return {
      catalog,
      field: (physical: string) => columnOf(catalog, physical),
    };
  };

  it("finds again the rows of each group a chart draws, as many as it counts", async () => {
    await Promise.all(
      [...declared].map(async ([engine, { sourceId, schema }]) => {
        const casesId = await exposedCases(sourceId, schema, `Rows ${engine}`);
        const { catalog, field } = await casesCatalog(casesId);
        const timeZone = "Asia/Tokyo";
        const counted = async (behind: NonNullable<ReadSpec["behind"]>) =>
          (
            await readPage(
              db,
              catalog,
              { timeZone, limit: 1, behind },
              { total: true, countUpTo: Infinity },
            )
          ).total;
        const spans = ["month", undefined] as const;
        for (const [groups, span] of [
          ...["b", "t", "n", "m", "i"].map(
            (name) => [[field(name)], undefined] as const,
          ),
          ...["d", "ts"].flatMap((name) =>
            spans.map((each) => [[field(name)], each] as const),
          ),
          [[field("b"), field("t")], undefined] as const,
        ]) {
          const [column = "", parted] = groups;
          const rows = await readTransaction(db, catalog, (run) =>
            run(
              buildChartGroups(
                catalog,
                { timeZone },
                {
                  groups,
                  item: { column, fn: "count_all" },
                  spans: [span],
                  byValue: false,
                  limit: 40,
                },
              ),
            ),
          );
          const { categories, series } = chartSeries(
            catalog.table.columns,
            {
              groupBy: column,
              seriesBy: parted,
              fn: "count_all",
              byValue: false,
              limit: 40,
            },
            rows,
          );
          expect(categories.length, `${engine} ${column}`).toBeGreaterThan(0);
          for (const [at, key] of categories.entries()) {
            for (const { name, others, values } of series) {
              if (others) continue;
              const said = `${engine} ${groups.join(" ")} ${String(key)} ${String(name)}`;
              const count = await counted({
                groups: [
                  { column, ...(span ? { span } : {}), keys: [key] },
                  ...(parted ? [{ column: parted, keys: [name] }] : []),
                ],
              });
              expect(count, said).toBe(values[at]);
            }
          }
          // Several keys, as a funnel's step asks for its own and the next.
          if (!parted) {
            const every = await counted({
              groups: [{ column, ...(span ? { span } : {}), keys: categories }],
            });
            const { total } = await readPage(
              db,
              catalog,
              { timeZone, limit: 1 },
              { total: true, countUpTo: Infinity },
            );
            expect(every, `${engine} ${column}`).toBe(total);
          }
        }
        // And those a histogram counts in each of its bins.
        for (const name of ["n", "i"]) {
          const column = field(name);
          const { bounds, drawn } = await readTransaction(
            db,
            catalog,
            async (run) => {
              const [edges] = await run(
                buildAggregates(catalog, { timeZone }, [
                  { column, fn: "min" },
                  { column, fn: "max" },
                ]),
              );
              const within = {
                lo: decimalToNumber(edges?.a0) ?? Number.NaN,
                hi: decimalToNumber(edges?.a1) ?? Number.NaN,
              };
              const rows = await run(
                buildHistogram(
                  catalog,
                  { timeZone },
                  { column, bins: 5, ...within },
                ),
              );
              return {
                bounds: within,
                drawn: histogramSeries(
                  rows.map((row) => ({ bin: row.k0, rows: row.a0 })),
                  5,
                ),
              };
            },
          );
          for (const [at, value] of (drawn.series[0]?.values ?? []).entries()) {
            expect(
              await counted({ bin: { column, ...bounds, bins: 5, at } }),
              `${engine} ${column} ${String(at)}`,
            ).toBe(value);
          }
        }
      }),
    );
  }, 300_000);

  it("computes a chart's groups and series where the rows live", async () => {
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const casesId = await exposedCases(sourceId, schema, `Charts ${engine}`);
      const { catalog, field } = await casesCatalog(casesId);
      const chart = async (
        groups: string[],
        column: string,
        fn: "sum" | "count_all" | "avg" | "max",
        // The span the first group's dates are grouped by, and where the
        // reader is: an instant is first a day there.
        span?: "week" | "month" | "quarter" | "year",
        timeZone = "UTC",
        second?: { column: string; fn: "sum" | "count_all" | "avg" },
      ) => {
        const rows = await readTransaction(db, catalog, (run) =>
          run(
            buildChartGroups(
              catalog,
              { timeZone },
              {
                groups,
                item: { column, fn },
                second,
                spans: [span],
                byValue: false,
                limit: 40,
              },
            ),
          ),
        );
        const { total: _total, ...drawn } = chartSeries(
          catalog.table.columns,
          {
            groupBy: groups[0] ?? "",
            seriesBy: groups[1],
            fn,
            secondFn: second?.fn,
            byValue: false,
            limit: 40,
          },
          rows,
        );
        return drawn;
      };
      // A histogram, as the server reads one: the least and the greatest
      // value, then the rows counted in the bins between them.
      const histogram = async (column: string, bins: number) =>
        readTransaction(db, catalog, async (run) => {
          const [edges] = await run(
            buildAggregates(catalog, { timeZone: "UTC" }, [
              { column, fn: "min" },
              { column, fn: "max" },
            ]),
          );
          const lo = decimalToNumber(edges?.a0) ?? Number.NaN;
          const hi = decimalToNumber(edges?.a1) ?? Number.NaN;
          const rows = await run(
            buildHistogram(
              catalog,
              { timeZone: "UTC" },
              { column, lo, hi, bins },
            ),
          );
          return {
            lo,
            hi,
            ...histogramSeries(
              rows.map((row) => ({ bin: row.k0, rows: row.a0 })),
              bins,
            ),
          };
        });
      traces.set(engine, [
        await chart([field("b")], field("n"), "sum"),
        await chart([field("b"), field("t")], field("n"), "sum"),
        await chart([field("d")], field("id"), "count_all"),
        await chart([field("t")], field("m"), "avg"),
        await chart([field("b")], field("i"), "max"),
        await histogram(field("m"), 4),
        await histogram(field("i"), 2),
        await histogram(field("n"), 40),
        // Dates grouped by more than a day, each named by its first day.
        await chart([field("d")], field("id"), "count_all", "week"),
        await chart([field("d")], field("id"), "count_all", "month"),
        await chart([field("d")], field("id"), "count_all", "quarter"),
        await chart([field("d")], field("n"), "sum", "year"),
        // An instant's day is the reader's: the last second of 2024 in
        // UTC is already 2025 in Tokyo.
        await chart([field("ts")], field("id"), "count_all", "quarter"),
        await chart(
          [field("ts")],
          field("id"),
          "count_all",
          "quarter",
          "Asia/Tokyo",
        ),
        await chart(
          [field("ts")],
          field("id"),
          "count_all",
          "year",
          "Asia/Tokyo",
        ),
        // A span means nothing to a text: its groups are as they were.
        await chart([field("t")], field("id"), "count_all", "month"),
        // Two figures of the same groups, of two fields.
        await chart([field("b")], field("n"), "sum", undefined, "UTC", {
          column: field("i"),
          fn: "sum",
        }),
      ]);
    }
    const reference = traces.get("postgres");
    // The reference, written out: n sums by checkbox, then by checkbox and
    // t. The box of one row holds nothing: it is one of those unchecked.
    expect(reference?.[0]).toEqual({
      categories: ["false", "true"],
      series: [{ name: "", values: [1000000.1, 7.25] }],
      omitted: { categories: 0, series: 0 },
    });
    expect(reference?.[1]).toMatchObject({
      categories: ["false", "true"],
    });
    // m holds -2.5, 0 and 3: four bins of 1.375, the greatest in the last,
    // and a bin no row fell in. The row without a value is in none.
    expect(reference?.[5]).toEqual({
      lo: -2.5,
      hi: 3,
      categories: ["0", "1", "2", "3"],
      series: [{ name: "", values: [1, 1, 0, 1] }],
      omitted: { categories: 0, series: 0 },
      total: null,
    });
    expect(reference?.[6]).toMatchObject({
      lo: -4,
      hi: 3,
      series: [{ name: "", values: [1, 1] }],
    });
    // The most bins a chart takes, over a million: the two ends hold a row.
    expect(
      (reference?.[7] as { series: Array<{ values: number[] }> }).series[0]
        ?.values,
    ).toEqual([1, ...Array.from({ length: 38 }, () => 0), 1]);
    // The dates are 2026-02-28, a Saturday, and 2024-02-29, a Thursday;
    // one row has none, and its group comes last.
    const dated = (at: number) =>
      (reference?.[at] as { categories: Array<string | null> } | undefined)
        ?.categories;
    expect(dated(8)).toEqual(["2024-02-26", "2026-02-23", null]);
    expect(dated(9)).toEqual(["2024-02-01", "2026-02-01", null]);
    expect(dated(10)).toEqual(["2024-01-01", "2026-01-01", null]);
    expect(reference?.[11]).toEqual({
      categories: ["2024-01-01", "2026-01-01", null],
      series: [{ name: "", values: [1000000.1, 7.25, null] }],
      omitted: { categories: 0, series: 0 },
    });
    // The instants are 2026-01-10 09:30 and 2024-12-31 23:59:59, in UTC.
    expect(dated(12)).toEqual(["2024-10-01", "2026-01-01", null]);
    expect(dated(13)).toEqual(["2025-01-01", "2026-01-01", null]);
    expect(dated(14)).toEqual(["2025-01-01", "2026-01-01", null]);
    expect(reference?.[16]).toEqual({
      categories: ["false", "true"],
      series: [{ name: "", values: [1000000.1, 7.25] }],
      second: { fn: "sum", values: [-4, 3] },
      omitted: { categories: 0, series: 0 },
    });
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(asRead(engine, traces.get(engine)), engine).toEqual(
        asRead(engine, reference),
      );
    }
  }, 300_000);

  it("cuts a week from the day the instance says, where the rows live", async () => {
    // The first and the last days an engine has are what "nothing yet" and
    // "never" are written as: neither may refuse the chart of all the others.
    const days = [
      ...["0001-01-01", "0001-01-05", "0001-01-06", "0001-01-07"],
      ...["2026-02-21", "2026-02-22", "2026-02-23", "2026-02-28"],
      "9999-12-31",
    ];
    for (const [engine, { sourceId, schema }] of declared) {
      const [target, to] =
        engine === "mysql" || engine === "mariadb"
          ? ["erp.weeks", "'reader'@'%'"]
          : ["weeks", engine === "postgres" ? "conformance_reader" : "reader"];
      await outside(
        engine,
        "create table weeks (id int primary key, due date)",
      );
      await outside(engine, `grant select on ${target} to ${to}`);
      const rows = days.map((day, at) => `(${String(at + 1)}, '${day}')`);
      await outside(engine, `insert into weeks values ${rows.join(", ")}`);
      const base = await insertBase(db, actorId, {
        name: `Weeks ${engine}`,
      });
      const {
        tableIds: [weeksId = ""],
      } = await exposeTables({ db, key, settings }, actorId, {
        sourceId,
        baseId: base.id,
        tables: [{ schema, name: engine === "oracle" ? "WEEKS" : "weeks" }],
      });
      const { catalog: bare, field } = await casesCatalog(weeksId);
      const day = field("due");
      const label = bare.table.columns.find(({ name }) => name === day)?.label;
      const formula = await addColumn(db, actorId, weeksId, {
        label: "Same week",
        fieldType: "formula",
        formulaSource: `IS_SAME({${label ?? ""}}, "2026-02-22", "week")`,
      });
      const { catalog } = await casesCatalog(weeksId);
      const read = async (weekStart: WeekStart) => {
        const said = { ...catalog, weekStart };
        const weeks = await readTransaction(db, said, (run) =>
          run(
            buildGroupAggregates(
              said,
              { timeZone: "UTC" },
              {
                groups: [day],
                item: { column: day, fn: "count_all" },
                spans: ["week"],
              },
            ),
          ),
        );
        const page = await readPage(db, said, { limit: 10 }, { total: false });
        return {
          weeks: Object.fromEntries(
            weeks.map((row) => [row.k0, Number(row.a0)]).sort(),
          ),
          same: page.rows
            .filter((row) => row[formula.name] === true)
            .map((row) => String(row[day]).slice(0, 10))
            .sort(),
        };
      };
      // 2026-02-22 is a Sunday, 9999-12-31 a Friday, and the first day of all
      // a Monday; but on Oracle, whose calendar is Julian before 1582, a
      // Saturday.
      const julian = engine === "oracle";
      expect(await read("monday"), engine).toEqual({
        weeks: {
          ...(julian
            ? { "0001-01-01": 1, "0001-01-03": 3 }
            : { "0001-01-01": 4 }),
          "2026-02-16": 2,
          "2026-02-23": 2,
          "9999-12-27": 1,
        },
        same: ["2026-02-21", "2026-02-22"],
      });
      expect(await read("sunday"), engine).toEqual({
        weeks: {
          ...(julian
            ? { "0001-01-01": 1, "0001-01-02": 3 }
            : { "0001-01-01": 3, "0001-01-07": 1 }),
          "2026-02-15": 1,
          "2026-02-22": 3,
          "9999-12-26": 1,
        },
        same: ["2026-02-22", "2026-02-23", "2026-02-28"],
      });
      expect(await read("saturday"), engine).toEqual({
        weeks: {
          ...(julian
            ? { "0001-01-01": 4 }
            : { "0001-01-01": 2, "0001-01-06": 2 }),
          "2026-02-21": 3,
          "2026-02-28": 1,
          "9999-12-25": 1,
        },
        same: ["2026-02-21", "2026-02-22", "2026-02-23"],
      });
    }
  }, 300_000);

  it("chooses a chart's groups among all of them, where the rows live", async () => {
    // 13 towns, one of them unnamed; 11 sellers; 30 months of sales, and
    // some whose day or amount nobody wrote.
    const sales = Array.from({ length: 330 }, (_, at) => {
      const month = at % 30;
      return {
        id: at + 1,
        town: at % 13 === 12 ? null : `Town ${String(at % 13)}`,
        seller: `Seller ${String((at * 7) % 11)}`,
        amount: at % 17 === 0 ? null : ((at * at) % 1009) / 4 - 20,
        sold:
          at % 29 === 0
            ? null
            : `${String(2024 + Math.floor(month / 12))}-${String((month % 12) + 1).padStart(2, "0")}-${String((at % 28) + 1).padStart(2, "0")}`,
      };
    });
    type Sale = (typeof sales)[number];
    const text = (value: string | number | null) =>
      typeof value === "string" ? `'${value}'` : String(value);
    for (const [engine, { sourceId, schema }] of declared) {
      const name = "sales";
      const create = `create table ${name} (id int primary key, town varchar(20), seller varchar(20), amount decimal(10,2), sold date)`;
      await outside(engine, create);
      await outside(
        engine,
        `insert into ${name} values ${sales
          .map(
            (row) =>
              `(${[row.id, row.town, row.seller, row.amount, row.sold].map(text).join(", ")})`,
          )
          .join(", ")}`,
      );
      await outside(
        engine,
        engine === "postgres"
          ? `grant select on ${name} to conformance_reader`
          : engine === "sqlserver" || engine === "oracle"
            ? `grant select on ${name} to reader`
            : `grant select on erp.${name} to 'reader'@'%'`,
      );
      const base = await insertBase(db, actorId, { name: `Sales ${engine}` });
      const {
        tableIds: [tableId = ""],
      } = await exposeTables({ db, key, settings }, actorId, {
        sourceId,
        baseId: base.id,
        tables: [{ schema, name }],
      });
      const { catalog, field } = await casesCatalog(tableId);
      const chart = async (
        groups: Array<"town" | "seller" | "amount" | "sold">,
        fn: "sum" | "avg" | "count_all",
        drawn: { byValue: boolean; limit: number },
      ) => {
        const [groupBy = "", seriesBy] = groups.map(field);
        const rows = await readTransaction(db, catalog, (run) =>
          run(
            buildChartGroups(
              catalog,
              { timeZone: "UTC" },
              {
                groups: groups.map(field),
                item: { column: field("amount"), fn },
                spans: [groups[0] === "sold" ? "month" : undefined],
                ...drawn,
              },
            ),
          ),
        );
        return chartSeries(
          catalog.table.columns,
          {
            groupBy,
            seriesBy,
            fn,
            dated: groups[0] === "sold" ? "month" : undefined,
            ...drawn,
          },
          rows,
        );
      };
      /** The same, worked out here from the rows. */
      const figure = (kept: Sale[]) => {
        const amounts = kept.flatMap((row) => row.amount ?? []);
        return amounts.length === 0
          ? null
          : amounts.reduce((sum, amount) => sum + amount, 0);
      };
      const grouped = (keyOf: (row: Sale) => string | null) =>
        [...new Set(sales.map(keyOf))].map((key) => {
          const rows = sales.filter((row) => keyOf(row) === key);
          return { key, rows, sum: figure(rows) ?? 0 };
        });
      const towns = grouped((row) => row.town).sort((a, b) => b.sum - a.sum);
      const total = figure(sales);

      const three = { byValue: true, limit: 3 };
      const greatest = await chart(["town"], "sum", three);
      expect(greatest, engine).toEqual({
        categories: towns.slice(0, 3).map((town) => town.key),
        series: [{ name: "", values: towns.slice(0, 3).map((t) => t.sum) }],
        omitted: { categories: 10, series: 0 },
        total,
      });

      // In series: the same towns, whose bars hold every seller.
      const sellers = await chart(["town", "seller"], "sum", three);
      expect(sellers.categories, engine).toEqual(greatest.categories);
      expect(sellers.omitted, engine).toEqual({ categories: 10, series: 0 });
      expect(sellers.total, engine).toBe(total);
      expect(sellers.series, engine).toHaveLength(8);
      expect(sellers.series.at(-1)?.others, engine).toBe(true);
      const ranked = grouped((row) => row.seller)
        .map((seller) => ({
          key: seller.key,
          weight: towns.reduce(
            (sum, town) =>
              sum +
              Math.abs(
                figure(town.rows.filter((row) => row.seller === seller.key)) ??
                  0,
              ),
            0,
          ),
        }))
        .sort((a, b) => b.weight - a.weight)
        .map((seller) => seller.key);
      const drawnSellers = sellers.series.slice(0, 7).map((item) => item.name);
      expect(new Set(drawnSellers), engine).toEqual(
        new Set(ranked.slice(0, 7)),
      );
      towns.slice(0, 3).forEach((town, at) => {
        for (const item of sellers.series) {
          const sold = town.rows.filter((row) =>
            item.others
              ? !drawnSellers.includes(row.seller)
              : row.seller === item.name,
          );
          // Nothing sold is zero; sold at no known amount, no figure.
          expect(item.values[at], engine).toBe(
            sold.length === 0 ? 0 : figure(sold),
          );
        }
      });

      // A mean does not add up: the sellers past the seventh are counted.
      const means = await chart(["town", "seller"], "avg", three);
      expect(means.series, engine).toHaveLength(7);
      expect(means.omitted, engine).toEqual({ categories: 10, series: 4 });
      expect(means.total, engine).toBeNull();

      // Of dates, the latest, in the order of time; what has none beside.
      const months = await chart(["sold"], "count_all", {
        byValue: false,
        limit: 5,
      });
      expect(months.categories, engine).toEqual([
        "2026-03-01",
        "2026-04-01",
        "2026-05-01",
        "2026-06-01",
        null,
      ]);
      expect(months.series[0]?.values, engine).toEqual(
        months.categories.map(
          (month) =>
            sales.filter((row) =>
              month === null
                ? row.sold === null
                : row.sold?.startsWith(month.slice(0, 7)),
            ).length,
        ),
      );
      expect(months.omitted, engine).toEqual({
        categories: 26,
        series: 0,
        earlier: true,
      });

      // Exact numbers in the order of numbers, not of their digits.
      const amounts = await chart(["amount"], "count_all", {
        byValue: false,
        limit: 4,
      });
      expect(amounts.categories.map(Number), engine).toEqual(
        [...new Set(sales.flatMap((row) => row.amount ?? []))]
          .sort((a, b) => a - b)
          .slice(0, 4),
      );

      // Several figures of each group in one statement, page after page.
      const summary = (
        order: SummaryOrder[],
        page: { limit: number; offset: number },
      ) =>
        readSummary(
          db,
          catalog,
          { timeZone: "UTC" },
          {
            groups: [field("sold"), field("town")],
            spans: ["month"],
            items: [
              { column: field("amount"), fn: "sum" },
              { column: field("amount"), fn: "max" },
              { column: field("amount"), fn: "count_empty" },
              { column: field("sold"), fn: "latest" },
              { column: field("seller"), fn: "count_unique" },
              { column: field("town"), fn: "count_all" },
            ],
            order,
            ...page,
          },
        );
      const told = (rows: Record<string, unknown>[]) =>
        rows.map((row) => [
          row.k0,
          row.k1,
          row.a0 === null ? null : Number(row.a0),
          row.a1 === null ? null : Number(row.a1),
          ...[row.a2, row.a3, row.a4, row.a5],
        ]);
      const last = (a: string | null, b: string | null) =>
        a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1;
      const expected = [
        ...new Set(
          sales.map((row) =>
            JSON.stringify([
              row.sold === null ? null : `${row.sold.slice(0, 7)}-01`,
              row.town,
            ]),
          ),
        ),
      ]
        .map((key) => {
          const [month = null, town = null] = JSON.parse(key) as Array<
            string | null
          >;
          const rows = sales.filter(
            (row) =>
              row.town === town &&
              (month === null
                ? row.sold === null
                : row.sold?.startsWith(month.slice(0, 7))),
          );
          const amounts = rows.flatMap((row) => row.amount ?? []);
          return [
            month,
            town,
            figure(rows),
            amounts.length === 0 ? null : Math.max(...amounts),
            rows.length - amounts.length,
            month === null
              ? null
              : (rows
                  .map((row) => row.sold ?? "")
                  .sort()
                  .at(-1) ?? null),
            new Set(rows.map((row) => row.seller)).size,
            rows.length,
          ] as const;
        })
        .sort((a, b) => last(a[0], b[0]) || last(a[1], b[1]));
      const whole = await summary([], { limit: 1000, offset: 0 });
      expect(whole.total, engine).toBe(expected.length);
      expect(told(whole.rows), engine).toEqual(expected);
      // The greatest sum first, what adds up to nothing last; the groups'
      // own order tells apart those that add up alike.
      const greatestSum: SummaryOrder[] = [
        { of: "figure", index: 0, direction: "desc" },
      ];
      const pages: unknown[] = [];
      for (let offset = 0; offset < expected.length; offset += 100) {
        const page = await summary(greatestSum, { limit: 100, offset });
        expect(page.total, engine).toBe(expected.length);
        pages.push(...told(page.rows));
      }
      expect(pages, engine).toEqual(
        [...expected].sort((a, b) =>
          a[2] === null || b[2] === null
            ? Number(a[2] === null) - Number(b[2] === null)
            : b[2] - a[2],
        ),
      );
      expect(await summary([], { limit: 5, offset: 9999 }), engine).toEqual({
        rows: [],
        total: expected.length,
      });

      // A pivot table past its groups keeps the latest months too.
      const latest = await readTransaction(db, catalog, (run) =>
        run(
          buildGroupAggregates(
            catalog,
            { timeZone: "UTC" },
            {
              groups: [field("sold")],
              item: { column: field("amount"), fn: "count_all" },
              spans: ["month"],
              limit: 3,
            },
          ),
        ),
      );
      expect(
        latest.map((row) => row.k0),
        engine,
      ).toEqual([null, "2026-06-01", "2026-05-01"]);

      // The first rows of each group and no others, in the order asked:
      // chosen over the whole table, then read page after page.
      const firsts = async (
        spec: Omit<ReadSpec, "limit" | "timeZone">,
        size = 100,
      ) => {
        const ids: number[] = [];
        for (let offset = 0; ; offset += size) {
          const page = await readPage(
            db,
            catalog,
            { ...spec, limit: size, offset, timeZone: "UTC" },
            { total: true, groups: "none" },
          );
          ids.push(...page.rows.map((row) => Number(row[field("id")])));
          if (page.rows.length < size) {
            expect(page.total, engine).toBe(ids.length);
            return ids;
          }
        }
      };
      const chosen = (
        rows: Sale[],
        keyOf: (row: Sale) => string | null,
        compare: (a: Sale, b: Sale) => number,
        count: number,
      ) =>
        [...new Set(rows.map(keyOf))].sort(last).flatMap((key) =>
          rows
            .filter((row) => keyOf(row) === key)
            .sort((a, b) => compare(a, b) || a.id - b.id)
            .slice(0, count)
            .map((row) => row.id),
        );
      // Its latest three sales, those without a day after them.
      const latestFirst = (a: Sale, b: Sale) =>
        a.sold === null || b.sold === null
          ? Number(a.sold === null) - Number(b.sold === null)
          : last(b.sold, a.sold);
      const byTown = {
        groupBy: [{ column: field("town"), direction: "asc" as const }],
        sort: [{ column: field("sold"), direction: "desc" as const }],
        firstOfGroups: 3,
      };
      const ofTowns = chosen(sales, (row) => row.town, latestFirst, 3);
      expect(ofTowns, engine).toHaveLength(39);
      expect(await firsts(byTown), engine).toEqual(ofTowns);
      expect(await firsts(byTown, 7), engine).toEqual(ofTowns);
      // A filter chooses before the rows are numbered, not after.
      expect(
        await firsts({
          ...byTown,
          filter: {
            conjunction: "and",
            conditions: [{ column: field("amount"), op: "lt", value: 50 }],
          },
        }),
        engine,
      ).toEqual(
        chosen(
          sales.filter((row) => row.amount !== null && row.amount < 50),
          (row) => row.town,
          latestFirst,
          3,
        ),
      );
      // Two fields, a day by its month; a group that has fewer gives them all.
      expect(
        await firsts({
          groupBy: [
            { column: field("sold"), span: "month", direction: "asc" },
            { column: field("seller"), direction: "asc" },
          ],
          sort: [{ column: field("amount"), direction: "desc" }],
          firstOfGroups: 1,
        }),
        engine,
      ).toEqual(
        [...new Set(sales.map((row) => row.sold?.slice(0, 7) ?? null))]
          .sort(last)
          .flatMap((month) =>
            chosen(
              sales.filter((row) => (row.sold?.slice(0, 7) ?? null) === month),
              (row) => row.seller,
              (a, b) =>
                a.amount === null || b.amount === null
                  ? Number(a.amount === null) - Number(b.amount === null)
                  : b.amount - a.amount,
              1,
            ),
          ),
      );
      await outside(engine, `drop table ${name}`);
    }
  }, 300_000);

  it("keeps the first rows of the very groups a summary counts", async () => {
    // Floats an engine rounds before it groups them, or cannot write out;
    // texts its collation calls one, and that make a group each.
    const kept = [
      { amount: "0.1", weight: "1234567", town: "Oslo", sold: "2026-01-01" },
      {
        amount: "0.10000000001",
        weight: "1234568",
        town: "OSLO",
        sold: "2026-02-01",
      },
      {
        amount: "0.1",
        weight: "1234567",
        town: "\u00d6slo",
        sold: "2026-03-01",
      },
      { amount: "2.5", weight: "2", town: "Paris", sold: "2026-01-05" },
      { amount: "1e300", weight: "1234568", town: "Oslo", sold: "2026-02-07" },
      { amount: null, weight: null, town: null, sold: "2026-02-08" },
      { amount: "1e300", weight: "2", town: "paris", sold: "2026-02-09" },
      { amount: "-2.5", weight: "0.1", town: "Bonn", sold: "2026-02-10" },
    ];
    const floats: Record<Engine, [string, string]> = {
      postgres: ["double precision", "real"],
      sqlserver: ["float", "real"],
      oracle: ["binary_double", "binary_float"],
      mysql: ["double", "float"],
      mariadb: ["double", "float"],
    };
    for (const engine of declared.keys()) {
      const [double, single] = floats[engine];
      const quoted = (value: string | null) =>
        value === null ? "null" : `'${value}'`;
      // Without its letter, Oracle reads the literal as a NUMBER.
      const number = (value: string | null) =>
        value === null ? "null" : engine === "oracle" ? `${value}d` : value;
      const grants: Record<Engine, string> = {
        postgres: "conformance_reader",
        sqlserver: "reader",
        oracle: "reader",
        mysql: "'reader'@'%'",
        mariadb: "'reader'@'%'",
      };
      // Written before the database spoke UTF-8, as many a table is.
      const old = ["mysql", "mariadb"].includes(engine)
        ? " character set latin1"
        : "";
      const { catalog, field } = await exposedTable(engine, "sales", [
        `create table sales (id int primary key, amount ${double}, weight ${single}, town varchar(20), team varchar(20)${old}, sold date)`,
        ...kept.map(
          (row, at) =>
            `insert into sales values (${[String(at + 1), number(row.amount), row.weight ?? "null", quoted(row.town), quoted(row.town), quoted(row.sold)].join(", ")})`,
        ),
        `grant select on sales to ${grants[engine]}`,
      ]);
      for (const by of ["amount", "weight", "town", "team"]) {
        const firsts = async (count: number, sortedBy = "sold") => {
          const page = await readPage(
            db,
            catalog,
            {
              limit: 100,
              timeZone: "UTC",
              groupBy: [{ column: field(by), direction: "asc" }],
              sort: [{ column: field(sortedBy), direction: "desc" }],
              firstOfGroups: count,
            },
            { total: true, groups: "none" },
          );
          expect(page.total, `${engine} ${by}`).toBe(page.rows.length);
          return page.rows.map((row) => Number(row[field("id")]));
        };
        const { rows: groups } = await readSummary(
          db,
          catalog,
          { timeZone: "UTC" },
          {
            groups: [field(by)],
            spans: [],
            items: [
              { column: field("id"), fn: "count_all" },
              { column: field("sold"), fn: "latest" },
            ],
            order: [],
            limit: 100,
            offset: 0,
          },
        );
        if (["town", "team"].includes(by)) {
          expect(groups.length, `${engine} ${by}`).toBe(
            new Set(kept.map(({ town }) => town)).size,
          );
        }
        // Every row, a group after the other, the latest first in each.
        const all = await firsts(1000);
        // Sorted by the very field, the greatest first in each: two an engine
        // rounds to one group are not one value.
        const greatest = ["town", "team"].includes(by)
          ? undefined
          : await firsts(1000, by);
        const found: Array<{ rows: number; latest: unknown }> = [];
        let from = 0;
        for (const group of groups) {
          const ids = all.slice(from, from + Number(group.a0));
          const days = ids.map((id) => kept[id - 1]?.sold ?? "");
          expect(days, `${engine} ${by} ${String(all)}`).toEqual(
            [...days].sort((a, b) => (a < b ? 1 : -1)),
          );
          found.push({ rows: ids.length, latest: days[0] });
          const values = greatest
            ?.slice(from, from + Number(group.a0))
            .map((id) =>
              Number(kept[id - 1]?.[by === "amount" ? by : "weight"]),
            );
          expect(values, `${engine} ${by} ${String(greatest)}`).toEqual(
            values && [...values].sort((a, b) => b - a),
          );
          from += ids.length;
        }
        expect(from, `${engine} ${by}`).toBe(kept.length);
        expect(found, `${engine} ${by} ${String(all)}`).toEqual(
          groups.map((group) => ({ rows: Number(group.a0), latest: group.a1 })),
        );
        const heads: Array<number | undefined> = [];
        let head = 0;
        for (const group of groups) {
          heads.push(all[head]);
          head += Number(group.a0);
        }
        expect(await firsts(1), `${engine} ${by}`).toEqual(heads);
      }
      await outside(engine, "drop table sales");
    }
  }, 300_000);

  it("makes one group of a formula that is always blank, or always an error", async () => {
    for (const [engine, { sourceId, schema }] of declared) {
      const casesId = await exposedCases(sourceId, schema, `Blanks ${engine}`);
      for (const [name, formulaSource] of [
        ["nothing", "BLANK()"],
        ["broken", "ERROR()"],
      ] as const) {
        await addColumn(db, actorId, casesId, {
          name,
          label: name,
          fieldType: "formula",
          formulaSource,
        });
      }
      const { catalog, field } = await casesCatalog(casesId);
      const { total } = await readPage(
        db,
        catalog,
        { limit: 1, timeZone: "UTC" },
        { total: true },
      );
      for (const groups of [["nothing"], ["broken"], ["nothing", "broken"]]) {
        const { rows } = await readSummary(
          db,
          catalog,
          { timeZone: "UTC" },
          {
            groups,
            spans: [],
            items: [{ column: field("id"), fn: "count_all" }],
            order: [],
            limit: 100,
            offset: 0,
          },
        );
        expect(
          rows.map((row) => Number(row.a0)),
          `${engine} ${groups.join(" ")}`,
        ).toEqual([total]);
      }
    }
  }, 300_000);

  it("computes a pivot table's cells and totals where the rows live", async () => {
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const casesId = await exposedCases(sourceId, schema, `Pivots ${engine}`);
      const { catalog, field } = await casesCatalog(casesId);
      // Figures compared as numbers, as the footer's: each engine writes
      // an exact one its own way (`7.25`, `7.250000`).
      const figure = (value: unknown) =>
        value === null ? null : Number(value);
      const pivot = async (config: PivotConfig, timeZone = "UTC") => {
        const table = await readPivot(
          db,
          catalog,
          { timeZone, limit: 1 },
          config,
        );
        return {
          ...table,
          cells: table.cells.map((line) => line.map(figure)),
          rowTotals: table.rowTotals.map(figure),
          columnTotals: table.columnTotals.map(figure),
          total: figure(table.total),
        };
      };
      traces.set(engine, [
        // Lines by checkbox, columns by the year of a date, a sum in each.
        await pivot({
          rowsBy: field("b"),
          columnsBy: field("d"),
          columnsPeriod: "year",
          column: field("n"),
          fn: "sum",
        }),
        // Lines by a text, columns by an instant's quarter where the
        // reader is, rows counted.
        await pivot(
          {
            rowsBy: field("t"),
            columnsBy: field("ts"),
            columnsPeriod: "quarter",
            fn: "count_all",
          },
          "Asia/Tokyo",
        ),
        // A mean: each total over its rows, not over its cells. Of n,
        // whose mean is exact: SQL Server keeps six decimals of one.
        await pivot({
          rowsBy: field("b"),
          columnsBy: field("t"),
          column: field("n"),
          fn: "avg",
        }),
        // Lines alone, by the month of a date.
        await pivot({
          rowsBy: field("d"),
          rowsPeriod: "month",
          column: field("i"),
          fn: "max",
        }),
      ]);
    }
    const reference = traces.get("postgres") as PivotTable[] | undefined;
    // Every row counted, and the sum of n: the engine's, over every row.
    expect(reference?.[1]?.total).toBe(3);
    expect(reference?.[0]?.total).toBe(1000007.35);
    expect(reference?.[2]?.total).toBe(500003.675);
    // The dates are 2026-02-28 and 2024-02-29, and one row has none: its
    // column is last, whichever end the engine sorts nothing to.
    expect(reference?.[0]?.columns).toEqual(["2024-01-01", "2026-01-01", null]);
    expect(reference?.[0]?.rows).toEqual(["false", "true"]);
    expect(reference?.[3]?.rows).toEqual(["2024-02-01", "2026-02-01", null]);
    for (const table of reference ?? []) {
      expect(table.omitted).toEqual({ rows: 0, columns: 0, more: false });
    }
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(asRead(engine, traces.get(engine)), engine).toEqual(
        asRead(engine, reference),
      );
    }
  }, 300_000);

  it("reads a figure's last value where the rows live, the row made last among those that tie", async () => {
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const casesId = await exposedCases(sourceId, schema, `Last ${engine}`);
      // The same on every row: ordered by it, the three rows tie, and the
      // last is the one that comes last by its key.
      const same = await addColumn(db, actorId, casesId, {
        label: "same",
        fieldType: "formula",
        formulaSource: "{id} * 0",
      });
      const { catalog, field } = await casesCatalog(casesId);
      const last = (
        column: string,
        orderBy: string,
        filter?: FilterGroup,
      ): Promise<unknown> =>
        lastValue(
          db,
          catalog,
          { timeZone: "UTC", ...(filter ? { filter } : {}) },
          { column, orderBy },
        ).catch(failed);
      traces.set(engine, [
        // By a date and by an instant: the row of 2026.
        await last(field("n"), field("d")),
        await last(field("s"), field("ts")),
        // Rows that tie: the third, made last. The second has no `n`, no
        // `i` and an empty `t`: a value that is not there is passed over.
        await last(field("t"), same.name),
        await last(field("m"), same.name),
        await last(field("i"), same.name),
        await last(field("n"), same.name),
        // Within a filter: of the rows whose `i` is positive, the first.
        await last(field("n"), same.name, {
          conjunction: "and",
          conditions: [{ column: field("i"), op: "gt", value: 0 }],
        }),
        // Nothing to read: no row holds both.
        await last(field("n"), same.name, {
          conjunction: "and",
          conditions: [{ column: field("i"), op: "gt", value: 100 }],
        }),
      ]);
    }
    expect(traces.get("postgres")).toEqual([
      "7.25",
      "Hello World",
      "é",
      "3.00",
      "-4",
      "1000000.10",
      "7.25",
      null,
    ]);
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      expect(asRead(engine, traces.get(engine)), engine).toEqual(
        asRead(engine, traces.get("postgres")),
      );
    }
  }, 300_000);

  it("imports a file into a client's table, naming the lines it refuses", async () => {
    const deps = { db, key, settings };
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const base = await insertBase(db, actorId, { name: `Import ${engine}` });
      const {
        tableIds: [ledgerId = "", teamsId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [
          { schema, name: "ledger" },
          { schema, name: "teams" },
        ],
      });
      await setTableWrites(deps, actorId, {
        tableId: ledgerId,
        update: true,
        insert: true,
        delete: false,
      });
      const table = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", ledgerId)
        .executeTakeFirstOrThrow();
      const { engine: catalog } = await loadEngine(db, ledgerId, () => true);
      const field = (physical: string) => columnOf(catalog, physical);
      const stamp = engine.slice(0, 2);
      const mapping = ["label", "amount", "qty", "team"].map(
        (physical, source) => ({ source, column: field(physical) }),
      );
      const own = await loadBindings(db, actorId);
      const run = (rows: string[][], upsertSource?: number) =>
        importIntoTable(db, {
          userId: actorId,
          table,
          source: rowsSource(["label", "amount", "qty", "team"], rows),
          mapping,
          ...(upsertSource === undefined ? {} : { upsertSource }),
          addOptions: false,
          canManage: true,
          eventKey: `import:${engine}`,
          bindings: own,
        });
      const first = await run([
        [`${stamp}-A`, "1.50", "1", "1"],
        [`${stamp}-B`, "2", "2", "9"],
        [`${stamp}-C`, "x", "3", "1"],
        [`${stamp}-D`, "4", "", "2"],
      ]);
      // A line again, without a key to update by: the client's unique
      // label refuses it; the rest of the file is written.
      const second = await run([
        [`${stamp}-A`, "5", "5", "1"],
        [`${stamp}-E`, "6", "6", "1"],
      ]);
      // By key: the label finds its row.
      const third = await run([[`${stamp}-A`, "9.99", "7", "3"]], 0);
      // Under a row rule: a line outside it is refused on its number, and
      // nothing of it reaches the client.
      const ruledUser = (
        await db
          .insertInto("users")
          .values({
            email: `import-rule-${engine}@example.org`,
            displayName: "Ruled",
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      await giveOnTableOnly(db, actorId, ledgerId, ruledUser, "editor");
      // A team is a link: a person who cannot read the teams imports none.
      const blind = await readerEngine(db, ledgerId, {
        userId: ruledUser,
        bindings: await loadBindings(db, ruledUser),
      });
      await expect(
        importIntoTable(db, {
          userId: ruledUser,
          table,
          source: rowsSource(
            ["label", "amount", "qty", "team"],
            [[`${stamp}-IN0`, "1", "1", "1"]],
          ),
          mapping,
          addOptions: false,
          canManage: false,
          eventKey: `import-blind:${engine}`,
          rowScope: () => Promise.resolve(blind.engine),
          bindings: await loadBindings(db, ruledUser),
        }),
      ).rejects.toMatchObject({ code: "access_denied" });
      const { engine: teamsCatalog } = await loadEngine(
        db,
        teamsId,
        () => true,
      );
      await giveOnTableOnly(db, actorId, teamsId, ruledUser, "viewer");
      await narrowOn(db, actorId, {
        tableId: teamsId,
        userId: ruledUser,
        rowFilter: {
          conjunction: "and",
          conditions: [
            {
              column: columnOf(teamsCatalog, "name"),
              op: "is_not",
              value: "Beta",
            },
          ],
        },
        columns: [],
      });
      await narrowOn(db, actorId, {
        tableId: ledgerId,
        userId: ruledUser,
        rowFilter: {
          conjunction: "and",
          conditions: [
            { column: field("label"), op: "starts_with", value: `${stamp}-IN` },
          ],
        },
        columns: [],
      });
      const { engine: ruled } = await readerEngine(db, ledgerId, {
        userId: ruledUser,
        bindings: await loadBindings(db, ruledUser),
      });
      const outside = await importIntoTable(db, {
        userId: ruledUser,
        table,
        source: rowsSource(
          ["label", "amount", "qty", "team"],
          [[`${stamp}-OUT`, "1", "1", "1"]],
        ),
        mapping,
        addOptions: false,
        canManage: false,
        eventKey: `import-rule:${engine}`,
        rowScope: () => Promise.resolve(ruled),
        bindings: await loadBindings(db, ruledUser),
      });
      expect(outside).toMatchObject({ inserted: 0, updated: 0, failed: 1 });
      expect(outside.errors[0]).toMatchObject({
        line: 2,
        code: "row_outside_rule",
      });
      const shape = (result: typeof first) => ({
        inserted: result.inserted,
        updated: result.updated,
        failed: result.failed,
        errors: result.errors.map((error) => [
          error.line,
          error.message,
          error.code ?? null,
        ]),
      });
      const rows = await readPage(
        db,
        catalog,
        {
          filter: {
            conjunction: "and",
            conditions: [
              { column: field("label"), op: "starts_with", value: stamp },
            ],
          },
          sort: [{ column: field("label"), direction: "asc" }],
          limit: 20,
          timeZone: "UTC",
        },
        { total: false },
      );
      traces.set(engine, [
        shape(first),
        shape(second),
        shape(third),
        rows.rows.map((row) => [
          row[field("label")],
          row[field("amount")],
          row[field("qty")],
          (row[field("team")] as Array<{ id: string }>)[0]?.id ?? null,
        ]),
      ]);
      // A team they may not read is refused on its line, as one that is
      // not there: the line says nothing of which it is. The others are
      // written, without a team or with one they read.
      const reached = await importIntoTable(db, {
        userId: ruledUser,
        table,
        source: rowsSource(
          ["label", "amount", "qty", "team"],
          [
            [`${stamp}-IN1`, "1", "1", "2"],
            [`${stamp}-IN2`, "1", "1", "9"],
            [`${stamp}-IN3`, "1", "1", "3"],
            [`${stamp}-IN4`, "1", "1", ""],
          ],
        ),
        mapping,
        addOptions: false,
        canManage: false,
        eventKey: `import-teams:${engine}`,
        rowScope: () => Promise.resolve(ruled),
        bindings: await loadBindings(db, ruledUser),
      });
      expect(reached, engine).toMatchObject({
        inserted: 2,
        updated: 0,
        failed: 2,
      });
      expect(
        reached.errors.map((error) => [error.line, error.code, error.value]),
        engine,
      ).toEqual([
        [2, "access_denied", "2"],
        [3, "access_denied", "9"],
      ]);
      const written = await readPage(
        db,
        catalog,
        {
          filter: {
            conjunction: "and",
            conditions: [
              {
                column: field("label"),
                op: "starts_with",
                value: `${stamp}-IN`,
              },
            ],
          },
          sort: [{ column: field("label"), direction: "asc" }],
          limit: 20,
          timeZone: "UTC",
        },
        { total: false },
      );
      expect(
        written.rows.map((row) => [
          row[field("label")],
          (row[field("team")] as Array<{ id: string }>)[0]?.id ?? null,
        ]),
        engine,
      ).toEqual([
        [`${stamp}-IN3`, "3"],
        [`${stamp}-IN4`, null],
      ]);
    }
    const reference = traces.get("postgres");
    expect(reference).toEqual([
      {
        inserted: 2,
        updated: 0,
        failed: 2,
        errors: [
          [3, "Refused", "source_value_reference"],
          [4, "Invalid value", null],
        ],
      },
      {
        inserted: 1,
        updated: 0,
        failed: 1,
        errors: [[2, "Refused", "source_value_duplicate"]],
      },
      { inserted: 0, updated: 1, failed: 0, errors: [] },
      [
        ["po-A", "9.99", "7", "3"],
        ["po-D", "4.00", null, "2"],
        ["po-E", "6.00", "6", "1"],
      ],
    ]);
    for (const engine of ["mysql", "mariadb", "sqlserver", "oracle"] as const) {
      const trace = traces.get(engine);
      expect(trace?.slice(0, 3), engine).toEqual(reference?.slice(0, 3));
      expect(
        asRead(
          engine,
          (trace?.[3] as unknown[][]).map((row) => row.slice(1)),
        ),
        engine,
      ).toEqual(
        asRead(
          engine,
          (reference?.[3] as unknown[][]).map((row) => row.slice(1)),
        ),
      );
    }
  }, 300_000);

  it("puts rows deleted through TableurDB back from the trash", async () => {
    const deps = { db, key, settings };
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    const traces = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const base = await insertBase(db, actorId, { name: `Trash ${engine}` });
      const {
        tableIds: [ledgerId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [
          { schema, name: "ledger" },
          { schema, name: "teams" },
        ],
      });
      await setTableWrites(deps, actorId, {
        tableId: ledgerId,
        update: true,
        insert: true,
        delete: true,
      });
      const table = await db
        .selectFrom("dataTables")
        .selectAll()
        .where("id", "=", ledgerId)
        .executeTakeFirstOrThrow();
      const scope = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: base.id }],
        },
        table,
      );
      const field = (physical: string) => columnOf(scope.engine, physical);
      const label = `trash-${engine.slice(0, 2)}`;
      const [id = ""] = await createRows(
        services,
        scope,
        [
          {
            values: {
              [field("label")]: label,
              [field("amount")]: "12.30",
              [field("team")]: "2",
            },
          },
        ],
        { source: "web" },
      );
      await deleteRows(services, scope, [id], { source: "web" });
      const before = await listExternalTrash(db, scope.engine, 50);
      const {
        ids: [restored = ""],
      } = await restoreRows(services, scope, [id], {
        source: "restore",
      });
      const after = await listExternalTrash(db, scope.engine, 50);
      const back = await readPage(
        db,
        scope.engine,
        {
          rowIds: [restored],
          fields: [field("label"), field("amount"), field("team")],
          limit: 1,
          timeZone: "UTC",
        },
        { total: false },
      );
      const row: Record<string, unknown> = back.rows[0] ?? {};
      traces.set(engine, [
        before.some((item) => item.rowId === id && item.label === label),
        after.some((item) => item.rowId === id),
        row[field("label")],
        row[field("amount")],
        (row[field("team")] as Array<{ id: string }> | undefined)?.[0]?.id,
        // PostgreSQL and MySQL take the old key back; SQL Server's
        // identity gives a new one, and the row still leaves the trash.
        engine === "sqlserver" ? restored !== "" : restored === id,
      ]);
    }
    for (const engine of [
      "postgres",
      "mysql",
      "mariadb",
      "sqlserver",
      "oracle",
    ] as const) {
      expect(traces.get(engine), engine).toEqual([
        true,
        false,
        `trash-${engine.slice(0, 2)}`,
        asRead(engine, "12.30"),
        "2",
        true,
      ]);
    }
  }, 300_000);

  it.each([
    [
      "postgres",
      "text",
      [
        "guid uuid default gen_random_uuid()",
        "bytes bytea",
        "doc jsonb",
        "tree xml",
        "addr inet",
        "span interval",
        "clock time",
        "list int[]",
        "start time default '09:00'",
        "vast double precision",
        "none numeric",
        "ever date",
        "old timestamptz",
        "story text",
        "loud text generated always as (label || '!') stored",
      ],
      "(id, label, guid, bytes, doc, tree, addr, span, clock, list, start, vast, none, ever, old, story) values (1, 'one', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', decode('00ff', 'hex'), '{\"a\": 1}', '<a>1</a>', '192.0.2.1', '1 day 02:00:00', '09:30:00.123456', '{1,2}', null, 1e200, 'NaN', 'infinity', '0044-03-15 12:00:00+00 BC', repeat('long ', 10000))",
      0,
      "start::text, vast::text, none::text, ever::text, old::text, length(story) as size",
    ],
    ...(["mysql", "mariadb"] as const).map(
      (engine) =>
        [
          engine,
          "varchar(20)",
          [
            "bits bit(8)",
            "bytes varbinary(8)",
            "code binary(4)",
            "large blob",
            "clock time(3)",
            "doc json",
            "many set('a','b')",
            "loud varchar(30) generated always as (concat(label, '!')) stored",
            "place point null",
            "start time default '09:00'",
            "flag tinyint(1)",
            "vast double",
            "story longtext",
          ],
          "(id, label, bits, bytes, code, large, clock, doc, many, place, start, flag, vast, story) values (1, 'one', b'10101010', x'00ff', x'61620000', x'ff00', '26:30:00.125', '{\"a\": 1}', 'a,b', ST_GeomFromText('POINT(1 2)'), null, 5, 1e200, repeat('long ', 10000))",
          // A shape's text leaves its reference system out.
          1,
          "concat(start) as start, concat(flag) as flag, concat(vast) as vast, length(story) as size",
        ] as const,
    ),
    [
      "sqlserver",
      "varchar(20)",
      [
        "guid uniqueidentifier default newid()",
        "clock time",
        "bytes varbinary(8)",
        "code binary(4)",
        "large varbinary(max)",
        "tree hierarchyid",
        "doc xml",
        "made datetime",
        "sent datetime",
        "stamp rowversion",
        "loud as (label + '!')",
        "place geometry",
        "any_of sql_variant",
        "start time default '09:00'",
        "abroad datetimeoffset",
        "vast float",
        "story nvarchar(max)",
      ],
      "(id, label, start, abroad, vast, story, guid, clock, bytes, code, large, tree, doc, made, sent, place, any_of) values (1, 'one', null, '2027-01-04T10:11:12.1234567+05:00', 1.7E308, replicate(cast('long ' as nvarchar(max)), 10000), 'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11', '09:30:00.1234567', 0x00FF, 0x61620000, 0xFF00, '/1/2/', '<a>1</a>', '2027-01-04T10:11:12.347', '2027-01-04T10:11:12.343', geometry::Point(1, 2, 0), cast(7 as int))",
      // A shape's, and a variant's own type.
      2,
      "start, convert(varchar(40), abroad, 121) as abroad, convert(varchar(40), vast, 3) as vast, len(story + '.') as size",
    ],
    [
      "oracle",
      "varchar2(20)",
      [
        '"bytes" raw(8)',
        '"large" blob',
        '"years" interval year to month',
        '"days" interval day to second',
        '"doc" json',
        '"tree" xmltype',
        '"day" date',
        // Of before our era, which a field does not show.
        '"old" date',
        '"sent" timestamp(3)',
        `"loud" varchar2(90) generated always as (to_char("day", 'YYYY-MM-DD HH24:MI:SS') || to_char("old", 'SYYYY-MM-DD') || to_char("sent", 'SYYYY-MM-DD HH24:MI:SS.FF3')) virtual`,
        '"vast" binary_double',
        '"none" binary_float',
        '"huge" number',
        '"flag" number(1)',
        "\"start\" interval day to second default interval '1' hour",
        '"fine" timestamp(9)',
        '"abroad" timestamp(6) with time zone',
        '"ancient" timestamp(6) with time zone',
        '"local" timestamp(9) with local time zone',
        '"story" clob',
      ],
      `("id", "label", "story", "none", "huge", "flag", "start", "fine", "abroad", "ancient", "local", "bytes", "large", "years", "days", "doc", "tree", "day", "old", "sent", "vast") values (1, 'one', ${Array.from({ length: 6 }, () => "to_clob(rpad('a', 4000, 'b'))").join(" || ")}, binary_float_nan, 1e100, 5, null, '2027-01-04 10:11:12.123456789', timestamp '2027-10-31 02:30:00 Europe/Paris CEST', to_timestamp_tz('-0044-03-15 12:00:00 +02:00', 'SYYYY-MM-DD HH24:MI:SS TZH:TZM'), timestamp '2027-01-04 10:11:12.123456789 +03:00', hextoraw('00FF'), hextoraw('FF00'), interval '1-2' year to month, interval '1 02:03:04.5' day to second, '{"a":1}', xmltype('<a>1</a>'), '2027-01-04 10:11:12', to_date('-4712-01-01', 'SYYYY-MM-DD'), to_timestamp('-0044-03-15 12:30:00.125', 'SYYYY-MM-DD HH24:MI:SS.FF3'), 1.7E308D)`,
      0,
      `to_char("none") as n, to_char("huge", 'TM9') as h, to_char("flag") as f, to_char("start") as s, to_char("fine", 'FF9') as d, to_char("abroad", 'YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM') as a, to_char("ancient", 'SYYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM') as o, to_char("local" at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.FF9') as l, to_char("vast") as v, dbms_lob.getlength("story") as size_of`,
    ],
  ] as const)(
    "puts a row of %s back with what its columns held, shown or not, and counts the rest",
    async (engine, text, columns, held, cleared, whole) => {
      const mine = engine === "mysql" || engine === "mariadb";
      const q = (name: string) => (engine === "oracle" ? `"${name}"` : name);
      const name = q("given_back");
      const reader = mine
        ? "'reader'@'%'"
        : engine === "postgres"
          ? "conformance_reader"
          : "reader";
      const made = await exposedTable(
        engine,
        "given_back",
        [
          `create table ${name} (${q("id")} int primary key, ${q("label")} ${text}, ${columns.join(", ")})`,
          `insert into ${name} ${held}`,
          `insert into ${name} (${q("id")}, ${q("start")}) values (2, null)`,
          `grant select, insert, update, delete on ${mine ? "erp." : ""}${name} to ${reader}`,
        ],
        "all",
      );
      const services = { db, bus: recordingBus().bus, log: () => undefined };
      const scope = await made.scope();
      // What the client's database counts by itself is another one each time.
      const shown = async () =>
        (await made.rows()).map((row) => ({
          ...row,
          ...(engine === "sqlserver" ? { [made.field("stamp")]: null } : {}),
        }));
      // And what no page shows, as the client's database writes it.
      const stored = () =>
        sourcePools().read(made.catalog.table.external?.sourceId ?? "", (run) =>
          run({
            text: `select ${whole} from ${engine === "oracle" ? "erp." : mine ? "erp." : ""}${name} order by ${q("id")}`,
            values: [],
          }),
        );
      const before = await shown();
      const kept = await stored();
      expect(before).toHaveLength(2);
      await deleteRows(services, scope, ["1", "2"], { source: "web" });
      expect(await shown()).toEqual([]);
      const back = await restoreRows(services, scope, ["1", "2"], {
        source: "restore",
      });
      expect([...back.ids].sort()).toEqual(["1", "2"]);
      const lost = new Set(
        ["place", "any_of"].map((column) => {
          const found = made.catalog.table.columns.find(
            (item) => item.physical?.name === column,
          );
          return found?.name ?? column;
        }),
      );
      const without = (rows: Array<Record<string, unknown>>) =>
        rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(([field]) => !lost.has(field)),
          ),
        );
      expect(without(await shown())).toEqual(without(before));
      expect(await stored()).toEqual(kept);
      expect(back.valuesCleared).toBe(cleared);
    },
    300_000,
  );

  it.each(["mysql", "mariadb", "oracle"] as const)(
    "leaves out of a row put back on %s the column its account may not fill",
    async (engine) => {
      const mine = engine !== "oracle";
      const q = (name: string) => (mine ? name : `"${name}"`);
      const on = `${mine ? "erp." : ""}${q("part_filled")}`;
      const reader = mine ? "'reader'@'%'" : "reader";
      const made = await exposedTable(
        engine,
        "part_filled",
        [
          `create table ${q("part_filled")} (${q("id")} int primary key, ${q("label")} varchar(20), ${q("price")} decimal(6,2), ${q("bytes")} ${mine ? "varbinary" : "raw"}(8))`,
          `insert into ${q("part_filled")} values (1, 'one', 5, ${mine ? "x'00ff'" : "hextoraw('00FF')"})`,
          `insert into ${q("part_filled")} (${q("id")}, ${q("label")}) values (2, 'two')`,
          `grant select, update, delete on ${on} to ${reader}`,
          `grant insert (${q("id")}, ${q("label")}) on ${on} to ${reader}`,
        ],
        "all",
      );
      const services = { db, bus: recordingBus().bus, log: () => undefined };
      const scope = await made.scope();
      await deleteRows(services, scope, ["1", "2"], { source: "web" });
      const back = await restoreRows(services, scope, ["1", "2"], {
        source: "restore",
      });
      expect(back.valuesCleared).toBe(2);
      const label = made.field("label");
      const price = made.field("price");
      expect(
        (await made.rows()).map((row) => [row[label], row[price]]).sort(),
      ).toEqual([
        ["one", null],
        ["two", null],
      ]);
    },
    120_000,
  );

  it("reads an Oracle table as wide as a page can be, and says that a wider one is not read", async () => {
    const wide = (name: string, count: number, type: string) => [
      `create table "${name}" ("id" number(10) primary key, ${Array.from({ length: count - 1 }, (_, index) => `"c${String(index)}" ${type}`).join(", ")})`,
      `insert into "${name}" ("id") values (1)`,
      `grant select on "${name}" to reader`,
    ];
    const most = await exposedTable(
      "oracle",
      "wide_most",
      wide("wide_most", 992, "varchar2(5)"),
    );
    expect(await most.rows()).toHaveLength(1);
    expect(
      await codeOf(
        exposedTable(
          "oracle",
          "wide_past",
          wide("wide_past", 993, "number(5)"),
        ),
      ),
    ).toBe("external_table_too_wide");
    // A float takes more than one column of a page: known once it is read.
    const floats = await exposedTable(
      "oracle",
      "wide_floats",
      wide("wide_floats", 400, "binary_double"),
    );
    expect(await codeOf(floats.rows())).toBe("external_table_too_wide");
  }, 300_000);

  it.each(["postgres", "mysql", "mariadb", "sqlserver", "oracle"] as const)(
    "says of a table of %s that its account may no longer read it",
    async (engine) => {
      const mine = engine === "mysql" || engine === "mariadb";
      const q = (name: string) => (engine === "oracle" ? `"${name}"` : name);
      const on = `on ${mine ? "erp." : ""}${q("taken_back")}`;
      const reader = mine
        ? "'reader'@'%'"
        : engine === "postgres"
          ? "conformance_reader"
          : "reader";
      const made = await exposedTable(engine, "taken_back", [
        `create table ${q("taken_back")} (${q("id")} int primary key, ${q("label")} varchar(20))`,
        `grant select ${on} to ${reader}`,
      ]);
      expect(await codeOf(made.rows())).toBe("ok");
      await outside(engine, `revoke select ${on} from ${reader}`);
      expect(await codeOf(made.rows())).toBe("source_table_missing");
      // Of one column alone, which Oracle does not grant to read.
      if (engine === "oracle") return;
      const only =
        engine === "sqlserver"
          ? `grant select ${on} (id) to ${reader}`
          : `grant select (id) ${on} to ${reader}`;
      await outside(engine, only);
      expect(await codeOf(made.rows())).toBe("source_table_missing");
    },
    120_000,
  );

  it("starts a row added under the key of one deleted elsewhere with nothing of it", async () => {
    const deps = { db, key, settings };
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    for (const [engine, { sourceId, schema }] of declared) {
      const base = await insertBase(db, actorId, { name: `Anew ${engine}` });
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [{ schema, name: "pairs" }],
      });
      await setTableWrites(deps, actorId, {
        tableId,
        update: true,
        insert: true,
        delete: true,
      });
      await updateSource(deps, actorId, {
        id: sourceId,
        sideSchema: engine === "oracle" ? "READER" : "tableurdb_side",
      });
      const mark = await addColumn(db, actorId, tableId, {
        label: "Mark",
        fieldType: "text",
      });
      const scope = await loadRowScope(
        db,
        {
          userId: actorId,
          bindings: [{ role: "owner", scope: "base", scopeId: base.id }],
        },
        await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", tableId)
          .executeTakeFirstOrThrow(),
      );
      expect(scope.table.externalSide, engine).not.toBeNull();
      const field = (physical: string) => columnOf(scope.engine, physical);
      const add = (values: Record<string, string>) =>
        createRows(
          services,
          scope,
          [{ values: { [field("a")]: "1", [field("b")]: "anew", ...values } }],
          { source: "web" },
        );
      const shown = async (rowId: string) => {
        const { rows } = await readPage(
          db,
          scope.engine,
          { rowIds: [rowId], limit: 1, timeZone: "UTC" },
          { total: false },
        );
        await attachExternalStatuses(db, scope.engine, rows);
        return rows.map((row) => [row[mark.name], row.tableurdb_status]);
      };
      const [first = ""] = await add({ [mark.name]: "Seen" });
      await changeStatus(
        services,
        { ...scope, role: "owner" },
        first,
        "submitted",
        { source: "web" },
      );
      expect(await shown(first), engine).toEqual([["Seen", "submitted"]]);
      await outside(
        engine,
        engine === "oracle"
          ? `delete from "pairs" where "b" = 'anew'`
          : "delete from pairs where b = 'anew'",
      );
      const [second = ""] = await add({ [field("v")]: "1" });
      expect(second, engine).toBe(first);
      expect(await shown(second), engine).toEqual([[null, "draft"]]);
      await deleteRows(services, scope, [second], { source: "web" });
    }
  }, 300_000);

  it("links rows from the other end, writing their foreign key", async () => {
    const deps = { db, key, settings };
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    const traces = new Map<Engine, unknown[]>();
    const offers = new Map<Engine, Record<string, unknown[]>>();
    for (const [engine, { sourceId, schema }] of declared) {
      const base = await insertBase(db, actorId, { name: `Links ${engine}` });
      const {
        tableIds: [ledgerId = "", teamsId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [
          { schema, name: "ledger" },
          { schema, name: "teams" },
        ],
      });
      const bindings = [
        { role: "owner" as const, scope: "base" as const, scopeId: base.id },
      ];
      const scopeOf = async (tableId: string) =>
        loadRowScope(
          db,
          { userId: actorId, bindings },
          await db
            .selectFrom("dataTables")
            .selectAll()
            .where("id", "=", tableId)
            .executeTakeFirstOrThrow(),
        );
      const failure = (promise: Promise<unknown>) =>
        promise.then(
          () => "ok",
          (error: unknown) =>
            error instanceof AppError ? error.code : String(error),
        );
      let ledger = await scopeOf(ledgerId);
      const teams = await scopeOf(teamsId);
      const field = (physical: string) => columnOf(ledger.engine, physical);
      const inverse = teams.engine.table.columns.find(
        (column) => column.relation?.direction === "inverse",
      )?.name;
      // The rows its link offers, told apart by the client's own columns,
      // which a search reads after the names.
      const team = ledger.engine.table.columns.find(
        (column) => column.name === field("team"),
      );
      if (!team) throw new Error("no link");
      const offered = async (search?: string) =>
        (
          await linkCandidates(
            db,
            ledger.engine,
            team,
            { userId: actorId, bindings },
            { search, limit: 10 },
          )
        ).map(({ label, details, byDetail }) => [
          label,
          ...details.map(({ value }) => Number(value)),
          ...(byDetail ? ["by detail"] : []),
        ]);
      offers.set(engine, {
        all: await offered(),
        named: await offered("alpha"),
        detailed: await offered("1.5"),
      });
      // The other table takes no writes yet: the link is refused.
      await setTableWrites(deps, actorId, {
        tableId: ledgerId,
        update: false,
        insert: true,
        delete: false,
      });
      ledger = await scopeOf(ledgerId);
      const label = `link-${engine.slice(0, 2)}`;
      const ids = await createRows(
        services,
        ledger,
        [1, 2].map((n) => ({
          values: {
            [field("label")]: `${label}-${String(n)}`,
            [field("team")]: "1",
          },
        })),
        { source: "web" },
      );
      const link = (
        asked: { targetIds: string[] } | { add: string[]; remove: string[] },
      ) =>
        failure(
          replaceLinks(
            services,
            teams,
            "3",
            { column: inverse ?? "", ...asked },
            { source: "web" },
          ),
        );
      const refused = await link({ targetIds: ids });
      await setTableWrites(deps, actorId, {
        tableId: ledgerId,
        update: true,
        insert: true,
        delete: false,
      });
      const linked = await link({ add: ids, remove: [] });
      const teamOf = async () =>
        (
          await readPage(
            db,
            ledger.engine,
            {
              rowIds: ids,
              fields: [field("label"), field("team")],
              sort: [{ column: field("label"), direction: "asc" }],
              limit: 5,
              timeZone: "UTC",
            },
            { total: false },
          )
        ).rows.map(
          (row) => (row[field("team")] as Array<{ id: string }>)[0]?.id ?? null,
        );
      const afterLink = await teamOf();
      // Unlinking the second row clears its key.
      const unlinked = await link({ add: [], remove: ids.slice(1) });
      const afterUnlink = await teamOf();
      // A sealed row on either side keeps what it lists.
      const seal = async (
        scope: Awaited<ReturnType<typeof scopeOf>>,
        rowId: string,
      ) => {
        for (const next of ["submitted", "locked"] as const) {
          await changeStatus(
            services,
            { ...scope, role: "owner" },
            rowId,
            next,
            { source: "web" },
          );
        }
      };
      const relink = (rowId: string, targetIds: string[]) =>
        failure(
          updateRows(
            services,
            ledger,
            [
              {
                rowId,
                values: {},
                links: [{ column: field("team"), targetIds }],
              },
            ],
            { source: "web" },
          ),
        );
      ledger = await scopeOf(ledgerId);
      const [held = "", free = ""] = ids;
      const [third = ""] = await createRows(
        services,
        ledger,
        [{ values: { [field("label")]: `${label}-9`, [field("team")]: "2" } }],
        { source: "web" },
      );
      await seal(ledger, held);
      const holderSealed = await link({ targetIds: [free] });
      const movedOntoOther = await failure(
        replaceLinks(
          services,
          teams,
          "1",
          { column: inverse ?? "", targetIds: [held] },
          { source: "web" },
        ),
      );
      await relink(free, ["1"]);
      await seal(teams, "1");
      const offSealedTeam = await relink(free, ["2"]);
      const takenFromSealedTeam = await failure(
        replaceLinks(
          services,
          teams,
          "2",
          { column: inverse ?? "", targetIds: [third, free] },
          { source: "web" },
        ),
      );
      const ontoSealedTeam = await relink(third, ["1"]);
      const freeTeam = await relink(third, ["3"]);
      const afterSeals = await teamOf();
      traces.set(engine, [
        refused,
        linked,
        afterLink,
        unlinked,
        afterUnlink,
        holderSealed,
        movedOntoOther,
        offSealedTeam,
        takenFromSealedTeam,
        ontoSealedTeam,
        freeTeam,
        afterSeals,
      ]);
    }
    for (const engine of [
      "postgres",
      "mysql",
      "mariadb",
      "sqlserver",
      "oracle",
    ] as const) {
      expect(offers.get(engine), engine).toEqual({
        all: [["Alpha", 1.5], ["Beta"], ["Gamma", 2]],
        named: [["Alpha", 1.5]],
        detailed: [["Alpha", 1.5, "by detail"]],
      });
      expect(traces.get(engine), engine).toEqual([
        "external_table_read_only",
        "ok",
        ["3", "3"],
        "ok",
        ["3", null],
        "row_locked",
        "row_locked",
        "row_locked",
        "row_locked",
        "row_locked",
        "ok",
        ["3", "1"],
      ]);
    }
  }, 300_000);

  it("keeps the links a rule hides when the rest of the list is written", async () => {
    const deps = { db, key, settings };
    const services = { db, bus: recordingBus().bus, log: () => undefined };
    const meta = { source: "web" };
    for (const [engine, { sourceId, schema }] of declared) {
      const base = await insertBase(db, actorId, { name: `Hidden ${engine}` });
      const {
        tableIds: [ledgerId = "", teamsId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [
          { schema, name: "ledger" },
          { schema, name: "teams" },
        ],
      });
      await setTableWrites(deps, actorId, {
        tableId: ledgerId,
        update: true,
        insert: true,
        delete: false,
      });
      const { id: member } = await db
        .insertInto("users")
        .values({
          email: `hidden-links-${engine}@example.org`,
          displayName: "Member",
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const scopeOf = async (
        tableId: string,
        userId: string,
        bindings: Parameters<typeof loadRowScope>[1]["bindings"],
      ) =>
        loadRowScope(
          db,
          { userId, bindings },
          await db
            .selectFrom("dataTables")
            .selectAll()
            .where("id", "=", tableId)
            .executeTakeFirstOrThrow(),
        );
      const asOwner = (tableId: string) =>
        scopeOf(tableId, actorId, [
          { role: "owner", scope: "base", scopeId: base.id },
        ]);
      const asMember = async (tableId: string) =>
        scopeOf(tableId, member, await loadBindings(db, member));
      const ledger = await asOwner(ledgerId);
      const teams = await asOwner(teamsId);
      const label = columnOf(ledger.engine, "label");
      const team = columnOf(ledger.engine, "team");
      const teamKey = columnOf(teams.engine, "id");
      const inverse =
        teams.engine.table.columns.find(
          (column) => column.relation?.direction === "inverse",
        )?.name ?? "";
      const tag = engine.slice(0, 3);
      const [seen = "", hidden = ""] = await createRows(
        services,
        ledger,
        ["seen", "kept"].map((kind) => ({
          values: { [label]: `${kind}-${tag}`, [team]: "3" },
        })),
        meta,
      );
      const teamsOf = async () =>
        (
          await readPage(
            db,
            ledger.engine,
            {
              rowIds: [seen, hidden],
              fields: [label, team],
              sort: [{ column: label, direction: "desc" }],
              limit: 5,
              timeZone: "UTC",
            },
            { total: false },
          )
        ).rows.map(
          (row) => (row[team] as Array<{ id: string }>)[0]?.id ?? null,
        );
      const only = (column: string, op: "is_not", value: string) => ({
        conjunction: "and" as const,
        conditions: [{ column, op, value }],
      });
      await giveOnTableOnly(db, actorId, ledgerId, member, "editor");
      await giveOnTableOnly(db, actorId, teamsId, member, "editor");

      // From the team, a line its writer does not see keeps its key.
      await narrowOn(db, actorId, {
        tableId: ledgerId,
        userId: member,
        rowFilter: only(label, "is_not", `kept-${tag}`),
        columns: [],
      });
      await replaceLinks(
        services,
        await asMember(teamsId),
        "3",
        { column: inverse, targetIds: [] },
        meta,
      );
      expect(await teamsOf(), engine).toEqual([null, "3"]);

      // From the line, a team its writer does not see shows as an empty
      // cell: emptied, it stays, and another team takes its place.
      await narrowOn(db, actorId, {
        tableId: ledgerId,
        userId: member,
        rowFilter: null,
        columns: [],
      });
      await narrowOn(db, actorId, {
        tableId: teamsId,
        userId: member,
        rowFilter: only(teamKey, "is_not", "3"),
        columns: [],
      });
      const relink = async (targetIds: string[]) =>
        updateRows(
          services,
          await asMember(ledgerId),
          [{ rowId: hidden, values: {}, links: [{ column: team, targetIds }] }],
          meta,
        );
      await relink([]);
      expect(await teamsOf(), engine).toEqual([null, "3"]);
      await relink(["2"]);
      expect(await teamsOf(), engine).toEqual([null, "2"]);
      await relink([]);
      expect(await teamsOf(), engine).toEqual([null, null]);
    }
  }, 300_000);

  it("groups exact numbers, and sums computed ones, as canonical text", async () => {
    const deps = { db, key, settings };
    for (const [engine, { sourceId, schema }] of declared) {
      const type = engine === "oracle" ? "number(30,2)" : "decimal(30,2)";
      await outside(
        engine,
        `create table exact_keys (id int primary key, amount ${type})`,
      );
      for (const [id, value] of [
        [1, "9007199254740992.00"],
        [2, "9007199254740993.00"],
        [3, "1.50"],
      ] as const) {
        await outside(
          engine,
          `insert into exact_keys values (${String(id)}, ${value})`,
        );
      }
      await outside(
        engine,
        engine === "postgres"
          ? "grant select on exact_keys to conformance_reader"
          : engine === "mysql" || engine === "mariadb"
            ? "grant select on erp.exact_keys to 'reader'@'%'"
            : "grant select on exact_keys to reader",
      );
      const base = await insertBase(db, actorId, { name: `Exact ${engine}` });
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [
          { schema, name: engine === "oracle" ? "EXACT_KEYS" : "exact_keys" },
        ],
      });
      const added = await addColumn(db, actorId, tableId, {
        label: "computed",
        fieldType: "formula",
        formulaSource: "{amount} + 0",
      });
      const { engine: catalog } = await loadEngine(db, tableId, () => true);
      const column = columnOf(catalog, "amount");
      const page = await readPage(
        db,
        catalog,
        {
          limit: 100,
          timeZone: "UTC",
          groupBy: [{ column, direction: "asc" }],
        },
        { total: false, groups: "starts" },
      );
      expect(
        page.groups
          .filter((group) => group.depth === 1)
          .map((group) => group.keys[0]),
        engine,
      ).toEqual(["1.5", "9007199254740992", "9007199254740993"]);
      const figures = await aggregateRows(db, catalog, { timeZone: "UTC" }, [
        { column: added.name, fn: "sum" },
        { column: added.name, fn: "min" },
        { column: added.name, fn: "max" },
      ]);
      expect(figures, engine).toEqual([
        "18014398509481986.5",
        "1.5",
        "9007199254740993",
      ]);
    }
  }, 300_000);

  it("says where each group starts, its rows together, where the rows live", async () => {
    const deps = { db, key, settings };
    const tops = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      // "Ops" sorts with "ops" under a collation blind to case, but groups
      // apart from it wherever keys compare as bytes or as JSON: the rows
      // of each must still follow each other.
      await outside(
        engine,
        engine === "sqlserver"
          ? "insert into staff values (6, N'Fay', N'Ops', 600.00)"
          : "insert into staff values (6, 'Fay', 'Ops', 600.00)",
      );
      // Enough of them for a group given in pieces to show.
      await outside(
        engine,
        `insert into staff values ${Array.from({ length: 40 }, (_, index) => `(${String(index + 10)}, 'P${String(index)}', '${index % 2 === 0 ? "ops" : "sales"}', 10.00)`).join(", ")}`,
      );
      const base = await insertBase(db, actorId, { name: `Grouped ${engine}` });
      const {
        tableIds: [staffId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [{ schema, name: "staff" }],
      });
      const { engine: catalog } = await loadEngine(db, staffId, () => true);
      const levels = [columnOf(catalog, "dept"), columnOf(catalog, "name")];
      const spec: ReadSpec = {
        limit: 100,
        timeZone: "UTC",
        groupBy: levels.map((column) => ({ column, direction: "asc" })),
      };
      const page = await readPage(db, catalog, spec, {
        total: false,
        groups: "starts",
      });
      // Each row is placed where the page gives it.
      expect(page.rows.length, engine).toBeGreaterThan(3);
      const places = [];
      for (const row of page.rows) {
        places.push(await rowPlace(db, catalog, spec, row.id));
      }
      expect(places, engine).toEqual([...page.rows.keys()]);
      expect(await rowPlace(db, catalog, spec, "999"), engine).toBeNull();
      const salary = columnOf(catalog, "salary");
      const told = await aggregateByGroup(
        db,
        catalog,
        { timeZone: "UTC" },
        levels.map((column) => ({ column, direction: "asc" })),
        [
          { column: salary, fn: "sum" },
          { column: salary, fn: "count_all" },
        ],
        undefined,
      );
      await outside(engine, "delete from staff where id = 6");
      // At every level, each group's figures are those of its own rows.
      expect(told, engine).toHaveLength(page.groups.length);
      for (const { keys, values } of told) {
        const group = page.groups.find(
          (item) =>
            JSON.stringify(item.keys.slice(0, item.depth)) ===
            JSON.stringify(keys),
        );
        expect(group, `${engine} ${JSON.stringify(keys)}`).toBeDefined();
        const under = page.rows.slice(
          group?.start ?? 0,
          (group?.start ?? 0) + (group?.count ?? 0),
        );
        expect(values.map(Number), engine).toEqual([
          under.reduce((sum, row) => sum + Number(row[salary] ?? 0), 0),
          under.length,
        ]);
      }
      const folded = (value: unknown) => String(value).toLowerCase();
      expect(page.groups.length, engine).toBeGreaterThan(0);
      for (const group of page.groups) {
        expect(group.start, engine).toBeTypeOf("number");
        const start = group.start ?? 0;
        const under = page.rows.slice(start, start + group.count);
        expect(under, engine).toHaveLength(group.count);
        for (const row of under) {
          group.keys.slice(0, group.depth).forEach((value, depth) => {
            expect(folded(row[levels[depth] ?? ""]), engine).toBe(
              folded(value),
            );
          });
        }
      }
      const top = page.groups.filter((group) => group.depth === 1);
      expect(
        top.reduce((sum, group) => sum + group.count, 0),
        engine,
      ).toBe(page.rows.length);
      // A group is given once, with all its rows.
      const named = page.groups.map(({ keys, depth }) =>
        JSON.stringify(keys.slice(0, depth)),
      );
      expect(new Set(named).size, engine).toBe(named.length);
      await outside(engine, "delete from staff where id >= 10");
      tops.set(
        engine,
        top.map((group) => group.keys[0]),
      );
    }
    for (const engine of ["postgres", "mysql", "oracle"] as const) {
      expect(tops.get(engine), engine).toEqual(
        expect.arrayContaining(["Ops", "ops"]),
      );
    }
  }, 300_000);

  it("sorts and groups a page by long texts and by long lists of links", async () => {
    const deps = { db, key, settings };
    // Eighteen texts of 400,000 characters, two of them alike but for their
    // end, then short, empty and missing ones; and eighteen teams of 1,500
    // people each. MySQL sorts in 256 KiB unless told otherwise.
    const long = (n: string) => ({
      postgres: `lpad(${n}::text, 2, '0') || repeat(' é', 200000)`,
      mysql: `concat(lpad(${n}, 2, '0'), repeat(' é', 200000))`,
      mariadb: `concat(lpad(${n}, 2, '0'), repeat(' é', 200000))`,
      sqlserver: `right(concat(N'0', ${n}), 2) + replicate(cast(N' é' as nvarchar(max)), 200000)`,
    });
    const numbers = (last: number) => ({
      postgres: `(select generate_series(1, ${String(last)}) as n) x`,
      mysql: `(select @n := @n + 1 as n from information_schema.columns a, information_schema.columns b, (select @n := 0) z limit ${String(last)}) x`,
      mariadb: `(select seq as n from seq_1_to_${String(last)}) x`,
      sqlserver: `(select top ${String(last)} cast(row_number() over (order by (select 1)) as int) as n from sys.all_columns a cross join sys.all_columns b) x`,
    });
    for (const engine of [
      "postgres",
      "mysql",
      "mariadb",
      "sqlserver",
    ] as const) {
      const source = declared.get(engine);
      if (!source) throw new Error(`no ${engine} source declared`);
      const text = {
        postgres: "text",
        mysql: "longtext",
        mariadb: "longtext",
        sqlserver: "nvarchar(max)",
      }[engine];
      for (const statement of [
        `create table long_notes (id int primary key, note ${text})`,
        `insert into long_notes select n, ${long("n")[engine]} from ${numbers(17)[engine]}`,
        engine === "postgres"
          ? "insert into long_notes select 18, note || '!' from long_notes where id = 17"
          : engine === "sqlserver"
            ? "insert into long_notes select 18, note + N'!' from long_notes where id = 17"
            : "insert into long_notes select 18, concat(note, '!') from long_notes where id = 17",
        "insert into long_notes values (19, '50 short'), (20, ''), (21, null)",
        // The first of the two again, its row made after the other's.
        "insert into long_notes select 22, note from long_notes where id = 17",
        "create table long_teams (id int primary key, name varchar(20))",
        `insert into long_teams select n, ${engine === "postgres" ? "'T' || n" : "concat('T', n)"} from ${numbers(18)[engine]}`,
        "create table long_people (id int primary key, name varchar(200), team int references long_teams(id))",
        ...(engine === "mysql" || engine === "mariadb"
          ? [
              "alter table long_people add foreign key (team) references long_teams(id)",
            ]
          : []),
        `insert into long_people select n, ${engine === "postgres" ? "n || repeat('x', 180)" : engine === "sqlserver" ? "concat(n, replicate('x', 180))" : "concat(n, repeat('x', 180))"}, 1 + n % 18 from ${numbers(27_000)[engine]}`,
        ...["long_notes", "long_teams", "long_people"].map((table) =>
          engine === "postgres"
            ? `grant select on ${table} to conformance_reader`
            : engine === "sqlserver"
              ? `grant select on ${table} to reader`
              : `grant select on erp.${table} to 'reader'@'%'`,
        ),
      ]) {
        await outside(engine, statement);
      }
      const base = await insertBase(db, actorId, { name: `Long ${engine}` });
      const { tableIds } = await exposeTables(deps, actorId, {
        sourceId: source.sourceId,
        baseId: base.id,
        tables: ["long_notes", "long_teams", "long_people"].map((name) => ({
          schema: source.schema,
          name,
        })),
      });
      const [notesId = "", teamsId = ""] = tableIds;
      const { engine: notes } = await loadEngine(db, notesId, () => true);
      const note = columnOf(notes, "note");
      const read = (spec: Pick<ReadSpec, "sort" | "groupBy">) =>
        readPage(
          db,
          notes,
          { limit: 100, timeZone: "UTC", ...spec },
          { total: false, groups: "starts" },
        );
      const ids = (rows: ReadonlyArray<{ id: string }>) =>
        rows.map((row) => Number(row.id));
      const first = Array.from({ length: 16 }, (_, index) => index + 1);
      const alike = (rows: readonly number[]) =>
        [...rows].sort((left, right) => left - right);
      // MySQL and MariaDB order by the start of a text: the three that start
      // alike follow each other, whichever comes first.
      const ascending = ids(
        (await read({ sort: [{ column: note, direction: "asc" }] })).rows,
      );
      expect(ascending.slice(0, 16), engine).toEqual(first);
      expect(alike(ascending.slice(16, 19)), engine).toEqual([17, 18, 22]);
      expect(ascending.slice(19), engine).toEqual([19, 20, 21]);
      const descending = ids(
        (await read({ sort: [{ column: note, direction: "desc" }] })).rows,
      );
      expect(descending[0], engine).toBe(19);
      expect(alike(descending.slice(1, 4)), engine).toEqual([17, 18, 22]);
      expect(descending.slice(4), engine).toEqual(
        [...first].reverse().concat([20, 21]),
      );
      // Two texts that differ at their end only are two groups, the rows of
      // each together, and what holds nothing is one.
      const grouped = await read({
        groupBy: [{ column: note, direction: "asc" }],
      });
      const members = grouped.groups.map((group) => {
        const start = group.start ?? 0;
        return ids(grouped.rows.slice(start, start + group.count));
      });
      expect(members.slice(0, 16), engine).toEqual(first.map((id) => [id]));
      expect(members.slice(16, 18), engine).toEqual(
        expect.arrayContaining([[17, 22], [18]]),
      );
      expect(members.slice(18), engine).toEqual([[19], [20, 21]]);
      // A chart counts them apart too, whatever it computes of each.
      const statement = buildGroupAggregates(
        notes,
        { timeZone: "UTC" },
        {
          groups: [note],
          item: { column: columnOf(notes, "id"), fn: "count_unique" },
        },
      );
      const bars = await readTransaction(db, notes, (run) => run(statement));
      expect(alike(bars.map((bar) => Number(bar.a0))), engine).toEqual([
        ...Array.from({ length: 18 }, () => 1),
        2,
        2,
      ]);

      const { engine: teams } = await loadEngine(db, teamsId, () => true);
      const people = teams.table.columns.find(
        (column) => column.fieldType === "relation_one_to_many",
      );
      if (!people) throw new Error(`${engine}: no link to the people`);
      const byPeople = await readPage(
        db,
        teams,
        {
          limit: 100,
          timeZone: "UTC",
          groupBy: [{ column: people.name, direction: "asc" }],
        },
        { total: false, groups: "starts" },
      );
      expect(byPeople.groups, engine).toHaveLength(18);
      expect(byPeople.rows, engine).toHaveLength(18);
    }
  }, 300_000);

  it("orders a page once by a field its sorts or its groups name twice", async () => {
    const deps = { db, key, settings };
    for (const [engine, { sourceId, schema }] of declared) {
      const base = await insertBase(db, actorId, { name: `Twice ${engine}` });
      const {
        tableIds: [staffId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [{ schema, name: "staff" }],
      });
      const { engine: catalog } = await loadEngine(db, staffId, () => true);
      const dept = columnOf(catalog, "dept");
      const name = columnOf(catalog, "name");
      const read = (spec: Pick<ReadSpec, "sort" | "groupBy">) =>
        readPage(
          db,
          catalog,
          { limit: 100, timeZone: "UTC", ...spec },
          { total: false, groups: "starts" },
        ).then((page) => ({
          rows: page.rows.map((row) => row.id),
          tops: page.groups
            .filter((group) => group.depth === 1)
            .map((group) => [group.keys[0], group.start, group.count]),
        }));
      // The first level that names the field decides: a second one orders
      // nothing more, and SQL Server refuses an order that names a term
      // twice.
      const sorted = await read({
        sort: [
          { column: dept, direction: "desc" },
          { column: name, direction: "asc" },
        ],
      });
      expect(sorted.rows.length, engine).toBeGreaterThan(2);
      expect(
        await read({
          sort: [
            { column: dept, direction: "desc" },
            { column: name, direction: "asc" },
            { column: dept, direction: "asc" },
          ],
        }),
        engine,
      ).toEqual(sorted);
      const grouped = await read({
        groupBy: [{ column: dept, direction: "asc" }],
        sort: [{ column: name, direction: "desc" }],
      });
      expect(grouped.tops.length, engine).toBeGreaterThan(1);
      const twice = await read({
        groupBy: [
          { column: dept, direction: "asc" },
          { column: dept, direction: "desc" },
        ],
        sort: [
          { column: dept, direction: "desc" },
          { column: name, direction: "desc" },
        ],
      });
      expect(twice, engine).toEqual(grouped);
    }
  }, 300_000);

  it("reads a JSON value of any length on SQL Server, and a missing one as blank", async () => {
    const mssql = declared.get("sqlserver");
    if (!mssql) throw new Error("no SQL Server source declared");
    const deps = { db, key, settings };
    // Past 4,000 characters the value read blank, as a key that is not
    // there does.
    await outside(
      "sqlserver",
      "create table docs (id int primary key, j nvarchar(max))",
    );
    await outside("sqlserver", "grant select on docs to reader");
    const text = (length: number) =>
      `N'{"a":"' + replicate(cast(N'x' as nvarchar(max)), ${String(length)}) + N'"}'`;
    for (const [id, document] of [
      [1, text(4000)],
      [2, text(4001)],
      [3, text(20000)],
      [4, `N'{"b":"elsewhere"}'`],
      [5, `N'{"a":null}'`],
      [6, `N'{"a":{"b":[1,2]}}'`],
      [7, `N'{"a":12.50}'`],
    ] as const) {
      await outside(
        "sqlserver",
        `insert into docs values (${String(id)}, ${document})`,
      );
    }
    const base = await insertBase(db, actorId, { name: "Long documents" });
    const {
      tableIds: [docsId = ""],
    } = await exposeTables(deps, actorId, {
      sourceId: mssql.sourceId,
      baseId: base.id,
      tables: [{ schema: mssql.schema, name: "docs" }],
    });
    const value = await addColumn(db, actorId, docsId, {
      label: "Value",
      fieldType: "formula",
      formulaSource: 'JSON_EXTRACT({j}, "$.a")',
    });
    const { engine: catalog } = await loadEngine(db, docsId, () => true);
    const page = await readPage(
      db,
      catalog,
      {
        limit: 10,
        timeZone: "UTC",
        sort: [{ column: columnOf(catalog, "id"), direction: "asc" }],
      },
      { total: false },
    );
    expect(
      page.rows.map((row) => {
        const read = row[value.name];
        return typeof read === "string" && read.length > 20
          ? read.length
          : read;
      }),
    ).toEqual([4000, 4001, 20000, null, null, '{"b":[1,2]}', "12.50"]);
    await outside("sqlserver", "drop table docs");
  }, 300_000);

  it("leaves a joined text too long for Oracle blank on its row, and says so", async () => {
    const oracle = declared.get("oracle");
    if (!oracle) throw new Error("no Oracle source declared");
    const deps = { db, key, settings };
    // Two texts of 3,000 bytes: joined, they are past what a text holds
    // there, and Oracle raised for the whole page.
    await outside(
      "oracle",
      'create table "longs" ("id" number(10) primary key, "a" varchar2(3000), "b" varchar2(3000))',
    );
    await outside("oracle", 'grant select on "longs" to reader');
    await outside("oracle", `insert into "longs" values (1, 'short', 'text')`);
    await outside(
      "oracle",
      `insert into "longs" values (2, rpad('a', 3000, 'a'), rpad('b', 3000, 'b'))`,
    );
    // 2,000 accented letters are 4,000 bytes: the most a text holds.
    await outside(
      "oracle",
      `insert into "longs" values (3, rpad('é', 1500, 'é'), rpad('é', 500, 'é'))`,
    );
    const base = await insertBase(db, actorId, { name: "Long texts" });
    const {
      tableIds: [longsId = ""],
    } = await exposeTables(deps, actorId, {
      sourceId: oracle.sourceId,
      baseId: base.id,
      tables: [{ schema: oracle.schema, name: "longs" }],
    });
    const joined = await addColumn(db, actorId, longsId, {
      label: "Joined",
      fieldType: "formula",
      formulaSource: "{a} & {b}",
    });
    const size = await addColumn(db, actorId, longsId, {
      label: "Size",
      fieldType: "formula",
      formulaSource: "LEN(CONCAT({a}, {b}))",
    });
    const { engine: catalog } = await loadEngine(db, longsId, () => true);
    const page = await readPage(
      db,
      catalog,
      {
        limit: 10,
        timeZone: "UTC",
        sort: [{ column: columnOf(catalog, "id"), direction: "asc" }],
      },
      { total: false },
    );
    const told = page.rows.map((row) => {
      const text = row[joined.name];
      const errors = (row.tableurdb_errors ?? {}) as Record<string, string>;
      return [
        typeof text === "string" ? text.length : text,
        row[size.name],
        errors[joined.name] ?? null,
        errors[size.name] ?? null,
      ];
    });
    expect(told).toEqual([
      [9, "9", null, null],
      [null, null, "Text too long", "Text too long"],
      [2000, "2000", null, null],
    ]);
    // The rest of the page reads, the long row included.
    expect(page.rows.map((row) => row[columnOf(catalog, "a")])).toHaveLength(3);
    // A filter and a figure read the join on every row: they answer too.
    const found = await readPage(
      db,
      catalog,
      {
        limit: 10,
        timeZone: "UTC",
        filter: {
          conjunction: "and",
          conditions: [{ column: joined.name, op: "contains", value: "ortte" }],
        },
      },
      { total: true },
    );
    expect(found.rows.map((row) => row[joined.name])).toEqual(["shorttext"]);
    expect(found.total).toBe(1);
    const [longest] = await aggregateRows(db, catalog, { timeZone: "UTC" }, [
      { column: size.name, fn: "max" },
    ]);
    expect(Number(longest)).toBe(2000);
    // A page without the long row is read as it always was, in one read.
    const short = await readPage(
      db,
      catalog,
      {
        limit: 1,
        timeZone: "UTC",
        sort: [{ column: columnOf(catalog, "id"), direction: "asc" }],
      },
      { total: false },
    );
    expect(short.rows.map((row) => row[joined.name])).toEqual(["shorttext"]);
    await outside("oracle", 'drop table "longs"');
  }, 300_000);

  /** Every sort, group, filter and figure a field offers, on its engine. */
  const playEveryField = async (
    engine: Engine,
    catalog: Awaited<ReturnType<typeof loadEngine>>["engine"],
  ) => {
    const quiet = new Set([
      "function_unavailable",
      "invalid_filter",
      "invalid_group",
      "not_comparable",
    ]);
    const filterValue = (op: string, kind: string): unknown => {
      if (op === "is_empty" || op === "is_not_empty") return undefined;
      if (kind === "boolean") return true;
      if (kind === "number") return op === "is_between" ? ["1", "100"] : "7";
      if (kind === "date" || kind === "datetime") {
        if (op === "is_between") return ["2020-01-01", "2030-12-31"];
        if (op === "is_within") return { mode: "past_year" };
        return { mode: "exact", date: "2026-03-14" };
      }
      return /_(any|all|none)_of$|is_exactly/.test(op) ? ["plain"] : "a";
    };
    const play = async (what: string, run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (error) {
        if (error instanceof AppError && quiet.has(error.code)) return;
        throw new Error(`${engine}, ${what}: ${failed(error)}`, {
          cause: error,
        });
      }
    };
    for (const field of describeColumns(catalog)) {
      expect(field.error, `${engine} ${field.name}`).toBeUndefined();
      const c = field.name;
      const read = (more: object) =>
        readPage(
          db,
          catalog,
          { limit: 10, timeZone: "UTC", ...more },
          { total: false },
        );
      if (!field.noCompare) {
        await play(`sort ${c}`, async () => {
          // Empty as the filter finds it: a float past what a decimal holds
          // comes blank in the row, and beside it.
          const none = await read({
            filter: {
              conjunction: "and",
              conditions: [{ column: c, op: "is_empty" }],
            },
          });
          const without = new Set(none.rows.map((row) => row.id));
          for (const emptyFirst of [false, true]) {
            const { rows } = await read({
              sort: [{ column: c, direction: "desc", emptyFirst }],
            });
            const empty = rows.map((row) => Number(without.has(row.id)));
            expect(
              empty,
              `${engine} ${c}, empty cells ${emptyFirst ? "first" : "last"}`,
            ).toEqual([...empty].sort((a, b) => (emptyFirst ? b - a : a - b)));
          }
        });
      }
      if (!field.noGroup) {
        await play(`group ${c}`, async () => {
          const groupBy = [{ column: c, direction: "asc" as const }];
          const { groups } = await read({ groupBy });
          // Each group finds its figures: by the same key, over its rows.
          const told = await aggregateByGroup(
            db,
            catalog,
            { timeZone: "UTC" },
            groupBy,
            aggregatesByGroup(field).map((fn) => ({ column: c, fn })),
            undefined,
          );
          const counted = aggregatesByGroup(field).indexOf("count_all");
          expect(
            told.map(({ keys, values }) => [
              JSON.stringify(keys),
              Number(values[counted]),
            ]),
            `${engine} ${c}`,
          ).toEqual(
            expect.arrayContaining(
              groups.map(({ keys, count }) => [JSON.stringify(keys), count]),
            ),
          );
          expect(told, `${engine} ${c}`).toHaveLength(groups.length);
        });
      }
      for (const op of filterOperatorsFor(field.kind)) {
        if (field.noCompare && COMPARING_OPERATORS.has(op)) continue;
        const value = filterValue(op, field.kind);
        await play(`${op} ${c}`, () =>
          read({
            filter: {
              conjunction: "and",
              conditions: [
                { column: c, op, ...(value === undefined ? {} : { value }) },
              ],
            },
          }),
        );
      }
      for (const fn of aggregatesOfField(field)) {
        await play(`${fn} ${c}`, () =>
          aggregateRows(db, catalog, { timeZone: "UTC" }, [{ column: c, fn }]),
        );
      }
    }
    await play("search", () =>
      readPage(
        db,
        catalog,
        { limit: 10, timeZone: "UTC", search: "plain" },
        { total: false },
      ),
    );
    // A word leaves the numbers and days out; a digit searches them too,
    // each written as text the way its engine does.
    await play("search a digit", () =>
      readPage(
        db,
        catalog,
        { limit: 10, timeZone: "UTC", search: "2026" },
        { total: false },
      ),
    );
    // With numbers alone on the page, no row can hold a word.
    const numbers = describeColumns(catalog)
      .filter((field) => field.kind === "number")
      .map((field) => field.name);
    await play("search a word in numbers", async () => {
      const page = await readPage(
        db,
        catalog,
        { limit: 10, timeZone: "UTC", search: "plain", fields: numbers },
        { total: true },
      );
      expect(page.rows).toEqual([]);
    });
  };

  /**
   * Oracle takes the results of a CASE in one character set: a national
   * text chosen beside another text is read, and a result too long for
   * the national set is blank on its row, which says why.
   */
  const nationalChoices = async (tableId: string) => {
    const long = 'IF({T_NUMBER} > 8, {T_NATIONAL}, REPT("x", 3000))';
    const cases: ReadonlyArray<[string, ReadonlyArray<string | null>]> = [
      ['IF({T_NUMBER} > 1, {T_NATIONAL}, "none")', ["plain", "z", "none"]],
      ["IF({T_NUMBER} > 1, {T_NATIONAL})", ["plain", "z", null]],
      ["IF({T_NUMBER} > 1, {T_NATIONAL}, {T_NUMBER})", ["plain", "z", null]],
      [
        "IF({T_NUMBER} > 1, UPPER({T_NATIONAL}), {T_LABEL})",
        ["PLAIN", "Z", "Label"],
      ],
      [
        'SWITCH({T_NUMBER}, 7, {T_NATIONAL}, "other")',
        ["plain", "other", "other"],
      ],
      [
        'IF({T_NUMBER} > 1, {T_NATIONAL} & {T_LABEL}, "none")',
        ["plainLabel", "zLabel", "none"],
      ],
      // A large object beside it makes them all one, as it did.
      ["IF({T_NUMBER} > 1, {T_NATIONAL}, {T_CLOB})", ["plain", "z", null]],
      [long, [null, "z", null]],
      [`LEN(${long})`, [null, "1", null]],
    ];
    const names: string[] = [];
    for (const [source] of cases) {
      const made = await addColumn(db, actorId, tableId, {
        label: `n${String(names.length)}`,
        fieldType: "formula",
        formulaSource: source,
      });
      names.push(made.name);
    }
    const { engine: loaded } = await loadEngine(db, tableId, () => true);
    const catalog = withFormulas(loaded, names);
    const page = await readPage(
      db,
      catalog,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    cases.forEach(([source, shown], index) => {
      expect(
        page.rows.map((row) => row[names[index] ?? ""]),
        source,
      ).toEqual(shown);
    });
    // The two that hold a text of 3,000 characters say so, row by row.
    expect(
      page.rows.map((row) => {
        const errors = (row.tableurdb_errors ?? {}) as Record<string, string>;
        return names.map((name) => errors[name] ?? null).slice(-3);
      }),
    ).toEqual([
      [null, "Text too long", "Text too long"],
      [null, null, null],
      [null, "Text too long", "Text too long"],
    ]);
    // A filter reads the choice on every row: it answers too.
    const found = await readPage(
      db,
      catalog,
      {
        limit: 10,
        timeZone: "UTC",
        filter: {
          conjunction: "and",
          conditions: [
            { column: names[names.length - 2] ?? "", op: "is", value: "z" },
          ],
        },
      },
      { total: true },
    );
    expect(found.rows.map((row) => row.id)).toEqual(["2"]);
  };

  /**
   * A text field joined to each other field of a client's table, and
   * chosen before it, by a formula: what each formula makes is read,
   * sorted, grouped, filtered and searched. Answers what was refused.
   */
  const joinedToEach = async (
    tableId: string,
    catalog: Awaited<ReturnType<typeof loadEngine>>["engine"],
    text: string,
  ) => {
    const quiet = new Set([
      "function_unavailable",
      "invalid_filter",
      "invalid_group",
      "not_comparable",
    ]);
    const refused: string[] = [];
    const sources = new Map<string, string>();
    const label = catalog.table.columns.find(
      (column) => column.name === columnOf(catalog, text),
    )?.label;
    for (const column of catalog.table.columns) {
      if (!column.physical || column.label === label) continue;
      for (const source of [
        `{${String(label)}} & {${column.label}}`,
        `IF({${String(label)}} = "", {${column.label}}, {${String(label)}})`,
      ]) {
        const made = await addColumn(db, actorId, tableId, {
          label: `j${String(sources.size)}`,
          fieldType: "formula",
          formulaSource: source,
        });
        sources.set(made.name, source);
      }
    }
    const { engine: joined } = await loadEngine(db, tableId, () => true);
    const fields = new Map(
      describeColumns(joined).map((field) => [field.name, field]),
    );
    for (const [name, source] of sources) {
      const field = fields.get(name);
      if (!field || field.error) {
        refused.push(`${source}: ${String(field?.error)}`);
        continue;
      }
      const one = withFormulas(joined, [name]);
      const holding = (op: FilterOperator, value?: string): FilterGroup => ({
        conjunction: "and",
        conditions: [
          { column: name, op, ...(value === undefined ? {} : { value }) },
        ],
      });
      const plays: Array<[string, Partial<Parameters<typeof readPage>[2]>]> = [
        ["read", {}],
        ["is_not_empty", { filter: holding("is_not_empty") }],
        ["searched", { search: "a" }],
      ];
      if (!field.noCompare)
        plays.push(["sorted", { sort: [{ column: name, direction: "desc" }] }]);
      if (!field.noGroup)
        plays.push([
          "grouped",
          { groupBy: [{ column: name, direction: "asc" }] },
        ]);
      if (field.kind === "text")
        plays.push(["contains", { filter: holding("contains", "a") }]);
      for (const [what, more] of plays) {
        try {
          await readPage(
            db,
            one,
            { limit: 10, timeZone: "UTC", ...more },
            { total: false },
          );
        } catch (error) {
          if (!(error instanceof AppError && quiet.has(error.code)))
            refused.push(`${source} | ${what}: ${failed(error)}`);
        }
      }
    }
    return refused;
  };

  it("reads, sorts, groups, filters and counts links and what they bring", async () => {
    const counts = new Map<Engine, unknown[]>();
    for (const [engine, { sourceId, schema }] of declared) {
      const base = await insertBase(db, actorId, { name: `Links ${engine}` });
      const {
        tableIds: [teamsId = "", casesId = ""],
      } = await exposeTables({ db, key, settings }, actorId, {
        sourceId,
        baseId: base.id,
        tables: [
          { schema, name: "teams" },
          { schema, name: "cases" },
        ],
      });
      const figures: unknown[] = [];
      for (const [tableId, target] of [
        [casesId, "name"],
        [teamsId, "s"],
      ] as const) {
        const { engine: plain } = await loadEngine(db, tableId, () => true);
        const link = plain.table.columns.find((column) => column.relation);
        const linked = plain.tables.get(link?.relation?.targetTableId ?? "");
        const brought = linked?.columns.find(
          (column) => column.physical?.name.toLowerCase() === target,
        );
        if (!link || !brought) throw new Error(`${engine}: a link expected`);
        await insertComputed(
          db,
          actorId,
          {
            tableId,
            label: "Brought",
            relation: link.name,
            target: brought.name,
          },
          () => true,
        );
        const { engine: catalog } = await loadEngine(db, tableId, () => true);
        await playEveryField(engine, catalog);
        // The rows each one names, read in their own table and no other.
        const { engine: there } = await loadEngine(
          db,
          link.relation?.targetTableId ?? "",
          () => true,
        );
        const holders = await readPage(
          db,
          catalog,
          { limit: 20, timeZone: "UTC" },
          { total: false },
        );
        expect(holders.rows.length, engine).toBeGreaterThan(0);
        // The first rows of each group carry their links as any page does.
        const first = catalog.table.columns.find(
          (column) =>
            column.fieldType === "text" && column.physical?.missing !== true,
        );
        if (!first) throw new Error(`${engine}: a text expected`);
        const everyOne = await readPage(
          db,
          catalog,
          {
            limit: 20,
            timeZone: "UTC",
            groupBy: [{ column: first.name, direction: "asc" }],
            firstOfGroups: 1000,
          },
          { total: true, groups: "none" },
        );
        const byId = (a: RowRecord, b: RowRecord) => (a.id < b.id ? -1 : 1);
        expect([...everyOne.rows].sort(byId), engine).toEqual(
          [...holders.rows].sort(byId),
        );
        for (const row of holders.rows) {
          const cell = (row[link.name] ?? []) as Array<{ id: string }>;
          const opened = await readPage(
            db,
            there,
            {
              limit: 1000,
              timeZone: "UTC",
              linkedFrom: { from: catalog, column: link.name, rowId: row.id },
            },
            { total: true },
          );
          expect(opened.rows.map(({ id }) => id).sort(), engine).toEqual(
            cell.map(({ id }) => id).sort(),
          );
          expect(opened.total, engine).toBe(cell.length);
        }
        // A filter on the link keeps the rows whose cell says so.
        type Cell = Array<{ id: string; label: string }>;
        const cells = holders.rows.map(
          (row) => [row.id, (row[link.name] ?? []) as Cell] as const,
        );
        const some = cells.flatMap(([, cell]) => cell)[0];
        if (!some) throw new Error(`${engine}: a row linked expected`);
        const matches = (
          [
            ["is_empty", undefined, (cell) => cell.length === 0],
            ["is_not_empty", undefined, (cell) => cell.length > 0],
            [
              "has_any_of",
              [some.id],
              (cell) => cell.some((to) => to.id === some.id),
            ],
            [
              "has_any_of",
              [some.id, "zz"],
              (cell) => cell.some((to) => to.id === some.id),
            ],
            [
              "has_none_of",
              [some.id],
              (cell) => cell.every((to) => to.id !== some.id),
            ],
            ["has_none_of", ["zz"], () => true],
            [
              "contains",
              some.label.toUpperCase(),
              (cell) => cell.some((to) => to.label === some.label),
            ],
            [
              "not_contains",
              some.label,
              (cell) => cell.every((to) => to.label !== some.label),
            ],
          ] as Array<[FilterOperator, unknown, (cell: Cell) => boolean]>
        ).map(async ([op, value, keeps]) => {
          const page = await readPage(
            db,
            catalog,
            {
              limit: 20,
              timeZone: "UTC",
              filter: {
                conjunction: "and",
                conditions: [{ column: link.name, op, value: value as never }],
              },
            },
            { total: true },
          );
          const kept = cells.flatMap(([id, cell]) => (keeps(cell) ? [id] : []));
          expect(
            page.rows.map(({ id }) => id),
            `${engine} ${op}`,
          ).toEqual(kept);
          expect(page.total, `${engine} ${op}`).toBe(kept.length);
        });
        await Promise.all(matches);
        const counted = (["count_empty", "count_filled"] as const).map(
          (fn) => ({ column: link.name, fn }),
        );
        // A chart's bars, one per row's key.
        const id = catalog.table.columns.find(
          (column) => column.physical?.name.toLowerCase() === "id",
        );
        const bars = await readTransaction(db, catalog, (run) =>
          run(
            buildGroupAggregates(
              catalog,
              { timeZone: "UTC" },
              {
                groups: [id?.name ?? ""],
                item: { column: link.name, fn: "count_filled" },
              },
            ),
          ),
        );
        figures.push(
          (await aggregateRows(db, catalog, { timeZone: "UTC" }, counted)).map(
            Number,
          ),
          bars.map((bar) => Number(bar.a0)),
        );
      }
      counts.set(engine, figures);
    }
    const reference = counts.get("postgres");
    expect(reference).toHaveLength(4);
    for (const [engine, figures] of counts) {
      expect(figures, engine).toEqual(reference);
    }
  }, 300_000);

  it("finds rows by their key, whatever its type", async () => {
    for (const [engine, { sourceId, schema }] of declared) {
      const tables = [
        ...KEY_TYPES.flatMap((type) => keyTable(engine, type)),
        {
          name: "keyed_pair",
          statements: [
            "create table keyed_pair (a int, b varchar(10), v int, primary key (a, b))",
            "insert into keyed_pair values (1, 'x', 1)",
            "insert into keyed_pair values (1, 'y', 2)",
            "insert into keyed_pair values (2, 'x', 3)",
            // One value in both columns, whose types are not the same.
            "insert into keyed_pair values (1, '1', 4)",
            "insert into keyed_pair values (1, '2', 5)",
            "insert into keyed_pair values (2, '1', 6)",
            `grant select on keyed_pair to ${KEY_READER[engine]}`,
          ],
        },
      ];
      for (const { statements } of tables) {
        for (const statement of statements) await outside(engine, statement);
      }
      const names = tables.map(({ name }) => name);
      const base = await insertBase(db, actorId, { name: `Keys ${engine}` });
      const { tableIds } = await exposeTables({ db, key, settings }, actorId, {
        sourceId,
        baseId: base.id,
        tables: names.map((name) => ({
          schema,
          name: engine === "oracle" ? name.toUpperCase() : name,
        })),
      });
      for (const [index, tableId] of tableIds.entries()) {
        const { engine: catalog } = await loadEngine(db, tableId, () => true);
        const what = `${engine} ${names[index] ?? ""}`;
        const read = async (rowIds?: string[]) =>
          (
            await readPage(
              db,
              catalog,
              { limit: 100, timeZone: "UTC", ...(rowIds ? { rowIds } : {}) },
              { total: false },
            )
          ).rows.map(({ id }) => id);
        const all = await read();
        expect(all.length, what).toBeGreaterThan(0);
        expect(await read(all), what).toEqual(all);
        for (const id of all) expect(await read([id]), what).toEqual([id]);
        // What the column cannot hold names no row, and stops nothing.
        for (const id of [
          "zz",
          "0",
          "07",
          " 1",
          "1.0",
          "9".repeat(30),
          "\u{3a9}".repeat(20),
          '["1"]',
          "'",
        ]) {
          expect(await read([id]), `${what} ${id}`).toEqual([]);
          expect(await read([...all, id]), `${what} ${id}`).toEqual(all);
        }
      }
    }
  }, 300_000);

  it("reads, sorts, groups, filters and sums every native type", async () => {
    const deps = { db, key, settings };
    for (const [engine, { sourceId, schema }] of declared) {
      for (const statement of [
        ...NATIVE_TABLES[engine],
        NATIVE_LABEL[engine],
      ]) {
        await outside(engine, statement);
      }
      const base = await insertBase(db, actorId, { name: `Types ${engine}` });
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: base.id,
        tables: [{ schema, name: engine === "oracle" ? "NATIVE" : "native" }],
      });
      const { engine: catalog } = await loadEngine(db, tableId, () => true);
      const page = await readPage(
        db,
        catalog,
        { limit: 10, timeZone: "UTC" },
        { total: false },
      );
      expect(page.rows, engine).toHaveLength(3);
      await playEveryField(engine, catalog);
      expect(
        await joinedToEach(
          tableId,
          catalog,
          engine === "oracle" ? "T_LABEL" : "t_label",
        ),
        engine,
      ).toEqual([]);
      if (engine === "oracle") await nationalChoices(tableId);

      // A whole number's sum past its type, and a mean with a fraction.
      const whole = columnOf(
        catalog,
        engine === "oracle" ? "T_NUMBER" : "t_int",
      );
      const [sum, mean] = await aggregateRows(
        db,
        catalog,
        { timeZone: "UTC" },
        [
          { column: whole, fn: "sum" },
          { column: whole, fn: "avg" },
        ],
      );
      expect(Number(sum), engine).toBe(2_147_483_654);
      expect(Number(mean), engine).toBeCloseTo(1_073_741_827, 0);

      // A float no decimal holds: empty, and said beside it.
      if (engine === "sqlserver" || engine === "oracle") {
        const float = columnOf(
          catalog,
          engine === "oracle" ? "T_DOUBLE" : "t_float",
        );
        const huge = page.rows.find((row) => row.id === "2");
        expect(huge?.[float] ?? null, engine).toBeNull();
        expect(rowError(huge ?? {}, float), engine).toMatch(
          /^1\.[67].*e\+?308/i,
        );
        const fine = page.rows.find((row) => row.id === "1");
        expect(Number(fine?.[float]), engine).toBe(2.5);
        expect(rowError(fine ?? {}, float), engine).toBeNull();

        // A figure that needs it is empty, never one that leaves it out,
        // and its cell is not counted as an empty one.
        const figures = await aggregateRows(db, catalog, { timeZone: "UTC" }, [
          { column: float, fn: "sum" },
          { column: float, fn: "avg" },
          { column: float, fn: "min" },
          { column: float, fn: "max" },
          { column: float, fn: "median" },
          { column: float, fn: "count_unique" },
          { column: float, fn: "count_empty" },
          { column: float, fn: "count_filled" },
        ]);
        expect(figures.slice(0, 6), engine).toEqual([
          null,
          null,
          null,
          null,
          null,
          null,
        ]);
        expect(figures.slice(6).map(Number), engine).toEqual([1, 2]);
        // Without that row, the figure is the sum of what is left.
        const [without] = await aggregateRows(
          db,
          catalog,
          {
            timeZone: "UTC",
            excludeRowIds: ["2"],
          },
          [{ column: float, fn: "sum" }],
        );
        expect(Number(without), engine).toBe(2.5);
        const empties = await readPage(
          db,
          catalog,
          {
            limit: 10,
            timeZone: "UTC",
            filter: {
              conjunction: "and",
              conditions: [{ column: float, op: "is_empty" }],
            },
          },
          { total: false },
        );
        expect(
          empties.rows.map((row) => row.id),
          engine,
        ).toEqual(["3"]);
        // A comparison sees it, though its cell cannot show it.
        const compared = async (op: string, value: unknown) =>
          (
            await readPage(
              db,
              catalog,
              {
                limit: 10,
                timeZone: "UTC",
                filter: {
                  conjunction: "and",
                  conditions: [{ column: float, op, value }],
                },
              } as Parameters<typeof readPage>[2],
              { total: false },
            )
          ).rows
            .map((row) => row.id)
            .sort();
        expect(await compared("gt", "100"), engine).toEqual(["2"]);
        expect(await compared("gte", "2.5"), engine).toEqual(["1", "2"]);
        expect(await compared("lt", "100"), engine).toEqual(["1"]);
        expect(await compared("is", "2.5"), engine).toEqual(["1"]);
        expect(await compared("is_between", ["100", ""]), engine).toEqual([
          "2",
        ]);
        expect(await compared("is_between", ["1", "100"]), engine).toEqual([
          "1",
        ]);
        const groups = await readTransaction(db, catalog, (run) =>
          run(
            buildGroupAggregates(
              catalog,
              { timeZone: "UTC" },
              { groups: [whole], item: { column: float, fn: "sum" } },
            ),
          ),
        );
        expect(groups, engine).toHaveLength(3);
        expect(
          groups.flatMap((row) => (row.a0 === null ? [] : [Number(row.a0)])),
          engine,
        ).toEqual([2.5]);
      }
    }
  }, 600_000);

  it("compares no Oracle NaN, and an infinity as the number it is", async () => {
    const oracleSource = declared.get("oracle");
    if (!oracleSource) throw new Error("no Oracle source");
    for (const statement of [
      "create table native_nan (id number(10) primary key, T_D binary_double)",
      "insert into native_nan values (1, 5)",
      "insert into native_nan values (2, binary_double_nan)",
      "insert into native_nan values (3, binary_double_infinity)",
      "insert into native_nan values (4, -binary_double_infinity)",
      "grant select on native_nan to reader",
    ]) {
      await outside("oracle", statement);
    }
    const base = await insertBase(db, actorId, { name: "Not a number" });
    const {
      tableIds: [tableId = ""],
    } = await exposeTables({ db, key, settings }, actorId, {
      sourceId: oracleSource.sourceId,
      baseId: base.id,
      tables: [{ schema: oracleSource.schema, name: "NATIVE_NAN" }],
    });
    const { engine: catalog } = await loadEngine(db, tableId, () => true);
    const column = columnOf(catalog, "T_D");
    const ids = async (op: "gt" | "lt", value: string) =>
      (
        await readPage(
          db,
          catalog,
          {
            limit: 10,
            timeZone: "UTC",
            filter: {
              conjunction: "and",
              conditions: [{ column, op, value }],
            },
          },
          { total: false },
        )
      ).rows
        .map((row) => row.id)
        .sort();
    expect(await ids("gt", "1")).toEqual(["1", "3"]);
    expect(await ids("lt", "10")).toEqual(["1", "4"]);
  }, 120_000);

  it("compares no Oracle formula that gives a large text", async () => {
    const oracleSource = declared.get("oracle");
    if (!oracleSource) throw new Error("no Oracle source");
    for (const statement of [
      "create table native_notes (id number(10) primary key, NOTES clob)",
      "insert into native_notes values (1, 'short')",
      "insert into native_notes values (2, to_clob(rpad('x', 4000, 'x')) || rpad('y', 4000, 'y'))",
      "grant select on native_notes to reader",
    ]) {
      await outside("oracle", statement);
    }
    const base = await insertBase(db, actorId, { name: "Long notes" });
    const {
      tableIds: [tableId = ""],
    } = await exposeTables({ db, key, settings }, actorId, {
      sourceId: oracleSource.sourceId,
      baseId: base.id,
      tables: [{ schema: oracleSource.schema, name: "NATIVE_NOTES" }],
    });
    const formula = async (label: string, formulaSource: string) =>
      (
        await addColumn(db, actorId, tableId, {
          label,
          fieldType: "formula",
          formulaSource,
        })
      ).name;
    const large = [
      await formula("as_is", "{NOTES}"),
      await formula("shout", "UPPER({NOTES})"),
      await formula("joined", '{NOTES} & "!"'),
      await formula("chosen", 'IF(LEN({NOTES}) > 1, {NOTES}, "none")'),
      await formula("again", "{as_is}"),
    ];
    const plain = [
      await formula("size", "LEN({NOTES})"),
      await formula("flag", 'IF(LEN({NOTES}) > 1, "long", "short")'),
      await formula("same", '{NOTES} = "short"'),
      await formula("named", 'SWITCH({NOTES}, "short", "s", "other")'),
      await formula("after", '{NOTES} > "a"'),
      await formula("number", "{NOTES} > 5"),
      await formula("filled", 'IF({NOTES}, "y", "n")'),
    ];
    const { engine: catalog } = await loadEngine(db, tableId, () => true);
    const described = new Map(
      describeColumns(catalog).map((field) => [field.name, field]),
    );
    for (const name of large) {
      expect(described.get(name)?.noCompare, name).toBe(true);
    }
    for (const name of plain) {
      expect(described.get(name)?.noCompare, name).toBeUndefined();
    }
    // Whatever each field still offers, its engine answers.
    await playEveryField("oracle", catalog);
    const page = await readPage(
      db,
      catalog,
      {
        limit: 10,
        timeZone: "UTC",
        sort: [{ column: plain[1] ?? "", direction: "asc" }],
      },
      { total: false },
    );
    expect(page.rows).toHaveLength(2);
    const short = page.rows.find((row) => row.id === "1");
    const long = page.rows.find((row) => row.id === "2");
    expect(String(long?.[large[0] ?? ""]).length).toBe(8000);
    expect(short?.[plain[2] ?? ""]).toBeTruthy();
    expect(long?.[plain[2] ?? ""]).toBeFalsy();
    expect(short?.[plain[3] ?? ""]).toBe("s");
    expect(long?.[plain[3] ?? ""]).toBe("other");
    expect(short?.[large[3] ?? ""]).toBe("short");
  }, 180_000);

  it("opens an Oracle table whatever types it holds", async () => {
    const oracleSource = declared.get("oracle");
    if (!oracleSource) throw new Error("no Oracle source");
    for (const statement of ORACLE_ODD_TABLES) {
      await outside("oracle", statement);
    }
    const base = await insertBase(db, actorId, { name: "Odd types" });
    const { tableIds } = await exposeTables({ db, key, settings }, actorId, {
      sourceId: oracleSource.sourceId,
      baseId: base.id,
      tables: [
        { schema: oracleSource.schema, name: "NATIVE_ODD" },
        { schema: oracleSource.schema, name: "NATIVE_RAW" },
      ],
    });
    const [oddId = "", rawId = ""] = tableIds;
    const { engine: odd } = await loadEngine(db, oddId, () => true);
    const page = await readPage(
      db,
      odd,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    expect(page.rows).toHaveLength(2);
    const filled = page.rows.find((row) => row.id === "1");
    const blank = page.rows.find((row) => row.id === "2");
    if (!filled || !blank) throw new Error("two rows expected");
    // What no expression makes text of reads empty, and is said by its type.
    for (const [column, type] of [
      ["T_LONG", "LONG"],
      ["T_BFILE", "BFILE"],
      ["T_POINT", "NATIVE_POINT"],
    ] as const) {
      const name = columnOf(odd, column);
      expect(filled[name] ?? null, column).toBeNull();
      expect(rowError(filled, name), column).toBe(type);
      expect(rowError(blank, name), column).toBeNull();
    }
    // What a read can make text of is the value.
    expect(filled[columnOf(odd, "T_XML")]).toContain("<a>plain</a>");
    expect(filled[columnOf(odd, "T_ROWID")]).toMatch(/^[\w.+/]+$/);
    expect(filled[columnOf(odd, "T_UROWID")]).toMatch(/^[\w.+/]+$/);
    expect(String(filled[columnOf(odd, "T_VECTOR")])).toMatch(/^\[1/);
    // A document is its text, not a value inside the row's own.
    expect(filled[columnOf(odd, "T_JSON")]).toBe('{"a":1,"b":[null,"plain"]}');
    expect(blank[columnOf(odd, "T_JSON")] ?? null).toBeNull();
    await playEveryField("oracle", odd);

    const { engine: raw } = await loadEngine(db, rawId, () => true);
    const rows = await readPage(
      db,
      raw,
      { limit: 10, timeZone: "UTC" },
      { total: false },
    );
    expect(rowError(rows.rows[0] ?? {}, columnOf(raw, "T_LONG_RAW"))).toBe(
      "LONG RAW",
    );
    await playEveryField("oracle", raw);
  }, 300_000);

  // The last: it drops a table the others read.
  it("says a table is no longer there, which no refresh brings back", async () => {
    const deps = { db, key, settings };
    const gone = await insertBase(db, actorId, { name: "Gone" });
    for (const [engine, { sourceId, schema }] of declared) {
      const {
        tableIds: [tableId = ""],
      } = await exposeTables(deps, actorId, {
        sourceId,
        baseId: gone.id,
        tables: [{ schema, name: "pairs" }],
      });
      const { engine: pairs } = await loadEngine(db, tableId, () => true);
      const read = () =>
        readPage(db, pairs, { limit: 1, timeZone: "UTC" }, { total: false });
      await read();
      await outside(engine, "drop table pairs");
      await expect(read(), engine).rejects.toMatchObject({
        code: "source_table_missing",
      });
      await expect(
        refreshExposedTable(deps, actorId, tableId),
        engine,
      ).rejects.toMatchObject({ code: "source_table_missing" });
    }
  }, 120_000);
});
