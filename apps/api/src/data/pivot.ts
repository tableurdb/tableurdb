/**
 * A pivot table on a dashboard (ADR 0152): the rows of a table grouped
 * by a field down its side and, when it has one, by another across its
 * top. Every figure is computed by the engine the rows live in: each
 * cell, each line's total, each column's, and the whole table's. A total
 * is never added up from the cells shown: a mean is no sum of means, a
 * row with two options counts once, and the lines or columns left out
 * still count in it.
 */
import {
  type AggregateFn,
  buildAggregates,
  buildGroupAggregates,
  type ChartPeriod,
  describeColumns,
  type EngineCatalog,
  MAX_GROUPS,
  MAX_PIVOT_COLUMNS,
  type ReadSpec,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import {
  type GroupedColumn,
  keyNumber,
  keyText,
  nameGroups,
  optionRank,
  readAs,
} from "./group-keys.js";
import { guardingLongJoins, inOneSnapshot, readTransaction } from "./rows.js";

/** What a pivot table reads: its fields, their periods, its measure. */
export type PivotConfig = {
  rowsBy: string;
  rowsPeriod?: ChartPeriod | undefined;
  columnsBy?: string | undefined;
  columnsPeriod?: ChartPeriod | undefined;
  column?: string | undefined;
  fn: AggregateFn;
};

/** A group as the engine gave it: its key and its aggregate. */
type Group = { key: unknown; value: unknown };

/** What the engine gave for a pivot table, in the order it gave it. */
export type PivotRead = {
  rowTotals: readonly Group[];
  columnTotals: readonly Group[];
  cells: ReadonlyArray<{ row: unknown; column: unknown; value: unknown }>;
  /** The cells come column by column, where they would come line by line. */
  byColumn: boolean;
  total: unknown;
};

/** A pivot table as its reader is given it. */
export type PivotTable = {
  /** Each line's key as text, `null` for the rows that hold nothing. */
  rows: Array<string | null>;
  /** Each column's key the same way; none when the table has no columns. */
  columns: Array<string | null>;
  /** A line's cells, a column's place each: `null` where no row falls. */
  cells: unknown[][];
  rowTotals: unknown[];
  columnTotals: unknown[];
  total: unknown;
  /**
   * The lines and columns not shown. `more`: there are more than a read
   * holds, and not all of them are counted.
   */
  omitted: { rows: number; columns: number; more: boolean };
  /**
   * The names several lines, or several columns, are read under: two clients
   * called alike. A name does not say which of them it is of.
   */
  alike: { rows: Array<string | null>; columns: Array<string | null> };
};

/** The names more than one of `keys` is read under, `shown` among them. */
function sharedNames(
  keys: readonly Key[],
  shown: readonly Key[],
): Array<string | null> {
  const seen = new Set<string | null>();
  const twice = new Set<string | null>();
  for (const { label } of keys) (seen.has(label) ? twice : seen).add(label);
  return [...new Set(shown.map(({ label }) => label))].filter((label) =>
    twice.has(label),
  );
}

/** A date grouped by more than a day is named by the first day it covers. */
function spanOf(period: ChartPeriod | undefined) {
  return period === undefined || period === "day" ? undefined : period;
}

/** What tells two keys apart: the value the engine gave, as JSON. */
function identity(key: unknown): string {
  return JSON.stringify(key ?? null);
}

/** A key of the totals' read: its order there, and its figure. */
type Key = {
  id: string;
  loose: string;
  label: string | null;
  raw: unknown;
  /** Where the engine gave it, in its own order. */
  place: number;
  value: unknown;
};

/**
 * A key as two statements may spell one group: a collation that ignores
 * case or trailing spaces groups "North" and "north " together, and
 * gives either spelling, one statement one, the next the other.
 */
function looseIdentity(key: unknown): string {
  return typeof key === "string" ? key.toLowerCase().trimEnd() : identity(key);
}

/**
 * Two keys of one field in their natural order, the same on every
 * engine: numbers as numbers, an exact one written as text among them,
 * a checkbox's no before its yes, dates and texts as a reader sorts
 * them, digits inside a text by their value. Each engine's own order of
 * texts is its collation's, and differs from the next one's.
 */
function natural(left: Key, right: Key, read: (key: string) => string): number {
  const a = left.raw;
  const b = right.raw;
  if (typeof a === "boolean" && typeof b === "boolean") {
    return Number(a) - Number(b);
  }
  const x = keyNumber(a);
  const y = keyNumber(b);
  if (x !== null && y !== null && x !== y) return x - y;
  return read(left.label ?? "").localeCompare(read(right.label ?? ""), "en", {
    numeric: true,
  });
}

/**
 * Keys in the order a table shows them: a single select's in the order
 * of its options, then naturally. What holds nothing comes last,
 * whichever end the engine puts it at.
 */
function ordered(
  groups: readonly Group[],
  columns: readonly GroupedColumn[],
  field: string | undefined,
): Key[] {
  const seen = new Set<string>();
  const keys: Key[] = [];
  for (const [place, group] of groups.entries()) {
    const id = identity(group.key);
    if (seen.has(id)) continue;
    seen.add(id);
    keys.push({
      id,
      loose: looseIdentity(group.key),
      label: keyText(group.key),
      raw: group.key,
      place,
      value: group.value,
    });
  }
  const rank = optionRank(columns, field);
  const read = readAs(columns, field);
  return keys.sort((left, right) => {
    if (left.label === null || right.label === null) {
      return left.label === right.label ? 0 : left.label === null ? 1 : -1;
    }
    return (
      (rank?.(left.label) ?? 0) - (rank?.(right.label) ?? 0) ||
      natural(left, right, read)
    );
  });
}

/**
 * The key a group read by another statement belongs to: the one of its
 * exact value, else the only one spelled alike but for case and trailing
 * spaces. An engine that tells such spellings apart gives each exactly.
 */
function finder(keys: readonly Key[]): (raw: unknown) => Key | undefined {
  const exact = new Map(keys.map((key) => [key.id, key]));
  const alike = new Map<string, Key[]>();
  for (const key of keys) {
    alike.set(key.loose, [...(alike.get(key.loose) ?? []), key]);
  }
  return (raw) => {
    const found = exact.get(identity(raw));
    if (found) return found;
    const near = alike.get(looseIdentity(raw)) ?? [];
    return near.length === 1 ? near[0] : undefined;
  };
}

/** Caps when the caller does not set them: shared, never written. */
const DEFAULT_LIMITS = {
  cells: MAX_GROUPS,
  groups: MAX_GROUPS,
  columns: MAX_PIVOT_COLUMNS,
};

/**
 * The table from what the engine gave. The cells come in the engine's
 * order of lines then columns, or of columns then lines (`byColumn`). One
 * past `limits.cells` says there are more: the line (or column) it is of may
 * lack some, and only those before it are shown, whole. Lines and columns are
 * read one past `limits.groups` too: that one says there are others, and is
 * the line of such a cell where each holds a single one.
 * The columns are the first `limits.columns` of their order, the latest
 * ones when they are dates.
 */
export function pivotTable(
  columns: readonly GroupedColumn[],
  config: Pick<PivotConfig, "rowsBy" | "columnsBy"> & {
    /** Whether the columns are dates. */
    latestColumns?: boolean;
  },
  read: PivotRead,
  limits: { cells: number; groups: number; columns: number } = DEFAULT_LIMITS,
): PivotTable {
  const lines = ordered(read.rowTotals, columns, config.rowsBy);
  const across =
    config.columnsBy === undefined
      ? []
      : ordered(read.columnTotals, columns, config.columnsBy);
  const lineOf = finder(lines);
  const columnOf = finder(across);
  const past = read.cells[limits.cells];
  // A key the totals do not hold cuts everything: no line is shown as
  // whole that might not be.
  const end = (cuts: boolean, key: Key | undefined) =>
    past && cuts ? (key?.place ?? 0) : limits.groups;
  const lineEnd = end(!read.byColumn, lineOf(past?.row));
  const columnEnd = end(read.byColumn, columnOf(past?.column));
  const shown = lines.filter((line) => line.place < lineEnd);
  // The engine gives the latest dates first: those a table keeps, in the
  // order of time. Any other field's columns are the first of theirs.
  const whole = across.filter((key) => key.place < columnEnd);
  const kept = config.latestColumns
    ? whole.slice(-limits.columns)
    : whole.slice(0, limits.columns);
  const cellOf = new Map<string, unknown>();
  for (const cell of read.cells) {
    const line = lineOf(cell.row);
    const column = columnOf(cell.column);
    if (line && column) cellOf.set(`${line.id}\u0000${column.id}`, cell.value);
  }
  return {
    rows: shown.map((line) => line.label),
    columns: kept.map((key) => key.label),
    cells: shown.map((line) =>
      kept.map((key) => cellOf.get(`${line.id}\u0000${key.id}`) ?? null),
    ),
    rowTotals: shown.map((line) => line.value ?? null),
    columnTotals: kept.map((key) => key.value ?? null),
    total: read.total ?? null,
    omitted: {
      rows: lines.length - shown.length,
      columns: across.length - kept.length,
      more:
        read.rowTotals.length > limits.groups ||
        read.columnTotals.length > limits.groups,
    },
    alike: {
      rows: sharedNames(lines, shown),
      columns: sharedNames(across, kept),
    },
  };
}

/**
 * Reads a pivot table over the rows `scoped` keeps, `null` for none: the
 * lines' totals, the whole table's, the columns', then the cells. On
 * TableurDB's own database they are read in one snapshot, so a row
 * written meanwhile counts in all or none; a client's database is read
 * one statement after another. With more columns than a table shows, the
 * cells are read column by column: the read is spent on the columns
 * shown, and every line is. `columns` are the table's, as `groupedColumns`
 * gives them.
 */
export async function readPivot(
  db: Database,
  engine: EngineCatalog,
  scoped: ReadSpec | null,
  config: PivotConfig,
  columns: readonly GroupedColumn[] = engine.table.columns,
): Promise<PivotTable> {
  if (scoped === null) {
    return pivotTable(columns, config, {
      rowTotals: [],
      columnTotals: [],
      cells: [],
      byColumn: false,
      total: null,
    });
  }
  // Counting rows reads no field: any of the table's stands for it.
  const item = { column: config.column ?? config.rowsBy, fn: config.fn };
  const rowSpan = spanOf(config.rowsPeriod);
  const columnSpan = spanOf(config.columnsPeriod);
  const read = await guardingLongJoins(engine, (guarded) =>
    inOneSnapshot(db, engine, (within) =>
      readTransaction(within, guarded, async (run): Promise<PivotRead> => {
        const { limit: _limit, ...spec } = scoped;
        // One past what the table holds says whether there are others.
        const groups = async (names: string[], spans: (typeof rowSpan)[]) =>
          (
            await run(
              buildGroupAggregates(guarded, spec, {
                groups: names,
                item,
                spans,
                limit: MAX_GROUPS + 1,
              }),
            )
          ).map((row) => ({ k0: row.k0, k1: row.k1, value: row.a0 }));
        const rowTotals = await groups([config.rowsBy], [rowSpan]);
        const [whole] = await run(buildAggregates(guarded, spec, [item]));
        const by = config.columnsBy;
        if (by === undefined) {
          return {
            rowTotals: rowTotals.map((row) => ({
              key: row.k0,
              value: row.value,
            })),
            columnTotals: [],
            cells: [],
            byColumn: false,
            total: whole?.a0 ?? null,
          };
        }
        const columnTotals = await groups([by], [columnSpan]);
        const byColumn = columnTotals.length > MAX_PIVOT_COLUMNS;
        const cells = byColumn
          ? (await groups([by, config.rowsBy], [columnSpan, rowSpan])).map(
              (row) => ({ row: row.k1, column: row.k0, value: row.value }),
            )
          : (await groups([config.rowsBy, by], [rowSpan, columnSpan])).map(
              (row) => ({ row: row.k0, column: row.k1, value: row.value }),
            );
        return {
          rowTotals: rowTotals.map((row) => ({
            key: row.k0,
            value: row.value,
          })),
          columnTotals: columnTotals.map((row) => ({
            key: row.k0,
            value: row.value,
          })),
          cells,
          byColumn,
          total: whole?.a0 ?? null,
        };
      }),
    ),
  );
  await nameGroups(
    db,
    columns,
    config.rowsBy,
    read.rowTotals.map(({ key }) => key),
  );
  await nameGroups(
    db,
    columns,
    config.columnsBy,
    read.columnTotals.map(({ key }) => key),
  );
  const across = describeColumns(engine).find(
    (column) => column.name === config.columnsBy,
  );
  return pivotTable(
    columns,
    {
      ...config,
      latestColumns: across?.kind === "date" || across?.kind === "datetime",
    },
    read,
  );
}
