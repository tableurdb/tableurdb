/**
 * What a summary is asked in a query (ADR 0243), read against its table: the
 * fields that make its groups, the figures told of each, and their order. A
 * list that keeps the first records of each group (ADR 0279) names them alike.
 * Whoever writes one by hand has only the refusal to learn from: it says
 * which term is wrong and what goes there.
 */
import {
  AGGREGATE_FNS,
  type AggregateFn,
  type AggregateItem,
  aggregatesOfField,
  AppError,
  type DateSpan,
  describeColumns,
  type EngineCatalog,
  MAX_SUMMARY_FIGURES,
  type ReadSpec,
  type SummaryOrder,
  trimEndRun,
} from "@tableurdb/core";
import { keepsShortValues } from "../data/rows.js";

/** The figure told when none is asked: how many records a group holds. */
export const COUNTS_RECORDS = "count_all";

/** What the groups of a date's field cover: its days unless said. */
const PERIODS = ["day", "week", "month", "quarter", "year"] as const;

export type SummaryAsked = {
  /** Each field grouped by, under the key the answer gives its value. */
  groups: Array<{ key: string; column: string; span: DateSpan | undefined }>;
  /** Each figure, under the key the answer gives it: as it was asked. */
  measures: Array<{ key: string; item: AggregateItem }>;
  order: SummaryOrder[];
  /** Whether no group's value can be long. */
  short: boolean;
};

type Column = ReturnType<typeof describeColumns>[number];

function refuse(parameter: string, why: string): AppError {
  return new AppError("invalid_query", `${parameter}: ${why}`);
}

/** The terms of a comma list, each once. */
function terms(raw: string | undefined): string[] {
  const read = (raw ?? "").split(",").map((term) => term.trim());
  return [...new Set(read.filter(Boolean))];
}

/** A term cut at a colon, or whole when it holds none. */
function cut(term: string, at: number): [string, string | undefined] {
  return at < 0 ? [term, undefined] : [term.slice(0, at), term.slice(at + 1)];
}

/** The field a key of the query names, as its table describes it. */
function namedColumns(
  engine: EngineCatalog,
  fromKey: ReadonlyMap<string, string>,
): (key: string) => Column {
  const columns = new Map(
    describeColumns(engine).map((column) => [column.name, column]),
  );
  return (key) => {
    const column = columns.get(fromKey.get(key) ?? "");
    if (!column) throw new AppError("unknown_column", key);
    return column;
  };
}

function readGroups(
  groupBy: string | undefined,
  fromKey: ReadonlyMap<string, string>,
  columnOf: (key: string) => Column,
): SummaryAsked["groups"] {
  const groups = terms(groupBy).map((term) =>
    readGroup(term, fromKey, columnOf),
  );
  // As many as the engine's statement has keys for.
  if (groups.length > 2) throw refuse("groupBy", "2 fields at most");
  if (new Set(groups.map((group) => group.column)).size < groups.length) {
    throw refuse("groupBy", "each field once");
  }
  return groups;
}

/**
 * The groups a list keeps the first records of (ADR 0279), as the read engine
 * takes them; none for a list that asks no such thing.
 */
export function readFirstOfGroups(
  engine: EngineCatalog,
  fromKey: ReadonlyMap<string, string>,
  query: { groupBy?: string | undefined; perGroup?: number | undefined },
): Pick<ReadSpec, "groupBy" | "firstOfGroups"> {
  const { perGroup } = query;
  if (!query.groupBy?.trim() && perGroup === undefined) return {};
  const groups = readGroups(
    query.groupBy,
    fromKey,
    namedColumns(engine, fromKey),
  );
  if (groups.length === 0) {
    throw refuse("groupBy", "the fields of the groups perGroup counts in");
  }
  if (perGroup === undefined) {
    throw refuse(
      "perGroup",
      "how many records of each group; to count or add them up, ask a summary",
    );
  }
  return {
    groupBy: groups.map(({ column, span }) => ({
      column,
      span,
      direction: "asc",
    })),
    firstOfGroups: perGroup,
  };
}

export function readSummaryQuery(
  engine: EngineCatalog,
  /** The caller's fields by the key a query names them with. */
  fromKey: ReadonlyMap<string, string>,
  query: {
    groupBy?: string | undefined;
    measures?: string | undefined;
    sort?: string | undefined;
  },
): SummaryAsked {
  const columnOf = namedColumns(engine, fromKey);
  const groups = readGroups(query.groupBy, fromKey, columnOf);
  const first = groups[0]?.column ?? engine.table.columns[0]?.name;
  if (first === undefined) throw new AppError("invalid_group");
  const measures = terms(query.measures ?? COUNTS_RECORDS).map((key) => ({
    key,
    item: readMeasure(key, first, groups.length > 0, columnOf),
  }));
  if (measures.length === 0 || measures.length > MAX_SUMMARY_FIGURES) {
    throw refuse("measures", `1 to ${String(MAX_SUMMARY_FIGURES)} figures`);
  }
  return {
    groups,
    measures,
    order: terms(query.sort).map((term) => readOrder(term, groups, measures)),
    short: keepsShortValues(
      engine,
      groups.map(({ column }) => column),
    ),
  };
}

function readGroup(
  term: string,
  fromKey: ReadonlyMap<string, string>,
  columnOf: (key: string) => Column,
): SummaryAsked["groups"][number] {
  // A label may hold a colon of its own: the whole term first.
  const [key, period] = fromKey.has(term)
    ? [term, undefined]
    : cut(term, term.lastIndexOf(":"));
  const column = columnOf(key);
  if (column.noGroup) {
    throw refuse("groupBy", `${key} holds a kind of value that makes no group`);
  }
  if (period === undefined)
    return { key, column: column.name, span: undefined };
  if (column.kind !== "date" && column.kind !== "datetime") {
    throw refuse("groupBy", `${key} is no date, and takes no period`);
  }
  const span = PERIODS.find((known) => known === period);
  if (span === undefined) {
    throw refuse(
      "groupBy",
      `${key} takes ${PERIODS.join(", ")} after its colon`,
    );
  }
  return { key, column: column.name, span: span === "day" ? undefined : span };
}

function readMeasure(
  term: string,
  /** A field to count records by, whatever it holds. */
  counted: string,
  grouped: boolean,
  columnOf: (key: string) => Column,
): AggregateItem {
  const [name, key] = cut(term, term.indexOf(":"));
  const fn = AGGREGATE_FNS.find((known) => known === name);
  if (fn === undefined) {
    throw refuse("measures", `a figure is one of ${AGGREGATE_FNS.join(", ")}`);
  }
  if (fn === COUNTS_RECORDS) {
    if (key !== undefined) throw refuse("measures", `${fn} names no field`);
    return { column: counted, fn };
  }
  if (key === undefined || key === "") {
    throw refuse(
      "measures",
      `${fn} names the field it reads, as ${fn}:<field>`,
    );
  }
  const column = columnOf(key);
  // The middle of each group would read its records again.
  const taken = aggregatesOfField(column).filter(
    (known: AggregateFn) =>
      known !== COUNTS_RECORDS && !(grouped && known === "median"),
  );
  if (!taken.includes(fn)) {
    throw refuse(
      "measures",
      fn === "median" && grouped
        ? "median is told of the whole table alone, without groupBy"
        : `${key}, of kind ${column.kind}, takes ${taken.join(", ")}`,
    );
  }
  return { column: column.name, fn };
}

function readOrder(
  term: string,
  groups: SummaryAsked["groups"],
  measures: SummaryAsked["measures"],
): SummaryOrder {
  const direction = term.startsWith("-") ? "desc" : "asc";
  const key = term.replace(/^[-+]/, "");
  const figure = measures.findIndex((measure) => measure.key === key);
  if (figure >= 0) return { of: "figure", index: figure, direction };
  const group = groups.findIndex((item) => item.key === key);
  if (group >= 0) return { of: "group", index: group, direction };
  throw refuse(
    "sort",
    `one of ${[...groups, ...measures].map((item) => item.key).join(", ")}, "-" before it for descending`,
  );
}

/**
 * A figure as a program is given it: an exact number without the zeros its
 * engine pads a mean or a sum with, so that each engine answers the same.
 */
export function plainFigure(value: unknown): unknown {
  if (typeof value !== "string" || !/^-?\d+\.\d+$/.test(value)) {
    return value ?? null;
  }
  return trimEndRun(trimEndRun(value, "0"), ".");
}
