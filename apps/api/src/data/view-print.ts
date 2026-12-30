/**
 * A view printed (ADR 0153): its rows whole, read once, as its reader may
 * read them, with the totals its footer shows over the same rows. On
 * TableurDB's own database the count, the rows and the totals are read in
 * one snapshot; a client's database, one statement after another. A view
 * past `print.rows` is refused whole: a print short of its last rows would
 * read as whole.
 */
import {
  type AggregateItem,
  aggregatesByGroup,
  AppError,
  type Binding,
  describeColumns,
  type EngineCatalog,
  fieldsHolding,
  filterColumnNames,
  type FilterGroup,
  MAX_PRINT_ROWS,
  type PageSettings,
  type RowSort,
  type RowsKept,
  viewConfigForReader,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { enrichAttachments } from "../attachments.js";
import { readAll } from "./data-ops.js";
import { peopleNamed, type PersonNamed } from "./people-named.js";
import type { ReadBudget } from "../read-budget.js";
import {
  aggregateByGroup,
  aggregateRows,
  type GroupFigures,
  type GroupRow,
  inOneSnapshot,
  readPage,
  type RowRecord,
} from "./rows.js";
import { keptReading, viewReading } from "./view-read.js";

export type ViewPrint = {
  /** The fields printed, in the view's order. */
  fields: string[];
  /** What the rows were read under, for the print to say. */
  filter: FilterGroup | null;
  sort: RowSort[];
  search: string | null;
  /** What the rows are grouped by, outermost first. */
  groupBy: RowSort[];
  /** Each group, with its rows' count and where they start. */
  groups: GroupRow[];
  rows: RowRecord[];
  /** Whom the rows name. */
  named: PersonNamed[];
  /** The view's footer: each field's figure, over every row printed. */
  totals: Array<{ column: string; fn: string; value: unknown }>;
  /** The same of each group, at every level, but what no group tells. */
  groupTotals: {
    items: AggregateItem[];
    groups: GroupFigures[];
  };
  /** When the rows were read. */
  readAt: string;
};

export async function readViewPrint(
  db: Database,
  engine: EngineCatalog,
  userId: string,
  query: {
    viewId?: string | undefined;
    search?: string | undefined;
    timeZone?: string | undefined;
    settings?: PageSettings | undefined;
    /** The reader's, for the table its rows are linked from: none by default. */
    bindings?: readonly Binding[];
  } & RowsKept,
  /** What the request may hold of the rows it reads (ADR 0110). */
  budget?: ReadBudget,
): Promise<ViewPrint> {
  const { spec, config, columns, groupBy } = await viewReading(
    db,
    engine,
    userId,
    query,
  );
  const reader = { userId, bindings: query.bindings ?? [] };
  const kept = await keptReading(db, engine, spec, query, reader);
  // A button acts on its row: there is nothing of it to print.
  const printed = columns.filter((column) => column.fieldType !== "button");
  if (printed.length === 0) throw new AppError("export_no_columns");
  const names = printed.map((column) => column.name);
  const hidden = new Set(
    engine.table.columns
      .filter((column) => engine.access?.hidden(engine.table.id, column.name))
      .map((column) => column.name),
  );
  const seen = (name: string) =>
    engine.table.columns.some((column) => column.name === name) &&
    !hidden.has(name);
  // What the print says it was read under names no field hidden from its
  // reader, nor a value a condition on one holds.
  const said = viewConfigForReader(
    {
      ...((spec.filter ?? spec.within)
        ? { filter: spec.filter ?? spec.within }
        : {}),
      sort: [...(spec.sort ?? [])],
    },
    hidden,
  );
  const totals = Object.entries(config?.aggregations ?? {})
    .filter(([column]) => names.includes(column))
    .map(([column, fn]) => ({ column, fn }));
  const searched = [
    ...new Set([...names, ...groupBy.map((group) => group.column)]),
  ];
  // A format rule may read a field the view does not show: the rows hold it
  // for the rule, as a page's do, and a search does not look in it.
  const painting = (config?.format ?? []).flatMap((rule) =>
    filterColumnNames(rule.filter).filter(seen),
  );
  const fields = [...new Set([...searched, ...painting])];
  const read = { ...kept, searched };
  // Counted first, exactly, as it is read (a search looks in the fields
  // printed): a view too large is refused before a row of it is read. Out
  // of the snapshot: a count stopped by its time limit falls back to an
  // estimate, and would have ended the transaction it ran in.
  const counted = await readPage(
    db,
    engine,
    { ...read, limit: 1, fields },
    { total: true, countUpTo: Infinity, groups: "none" },
  );
  if ((counted.total ?? 0) > MAX_PRINT_ROWS) {
    throw new AppError("print_too_large");
  }
  const held = budget ? { budget } : {};
  return inOneSnapshot(db, engine, async (within) => {
    const rows: RowRecord[] = [];
    await readAll(
      within,
      engine,
      fields,
      (page) => {
        rows.push(...page);
      },
      { ...read, groupBy },
      MAX_PRINT_ROWS,
      "print_too_large",
      budget,
    );
    // Where each group starts, as a grouped grid places its headers.
    const groups =
      groupBy.length > 0
        ? (
            await readPage(
              within,
              engine,
              { ...read, groupBy, limit: 1, fields },
              { total: false, groups: "starts", ...held },
            )
          ).groups
        : [];
    await enrichAttachments(within, fieldsHolding(engine, "files"), rows);
    const named = await peopleNamed(within, engine, rows);
    const values =
      totals.length > 0
        ? await aggregateRows(within, engine, { ...read, fields }, totals)
        : [];
    const told = totals.filter(({ column, fn }) =>
      describeColumns(engine).some(
        (field) =>
          field.name === column && aggregatesByGroup(field).includes(fn),
      ),
    );
    return {
      fields: names,
      filter: said.filter ?? null,
      sort: said.sort ?? [],
      search: spec.search ?? null,
      groupBy,
      groups,
      rows,
      named,
      totals: totals.map((item, index) => ({
        ...item,
        value: values[index] ?? null,
      })),
      groupTotals: {
        items: told,
        groups:
          told.length > 0
            ? await aggregateByGroup(
                within,
                engine,
                { ...read, fields },
                groupBy,
                told,
                budget,
              )
            : [],
      },
      readAt: new Date().toISOString(),
    };
  });
}
