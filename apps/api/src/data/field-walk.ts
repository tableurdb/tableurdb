/**
 * What a base's fields are worked out from, and what is worked out from them,
 * here or through links: read from the catalog alone.
 */
import {
  fieldStampOf,
  filterColumnNames,
  followsFields,
  formulaChildren,
  type FormulaExpr,
  formulaReferences,
  isRelationType,
} from "@tableurdb/core";
import { type CatalogRows, columnConfig, type ColumnRow } from "./engine.js";
import { dependents } from "./schema-ops.js";

/**
 * Fields first, then those worked out from them, here or through a link. A
 * field that names its table's rows reaches the links that lead to them, of
 * which `named` are given: their names change, and not where they lead. What is
 * in the trash is read as well (`loadBaseRowsKept`): put there, a field would
 * leave out what comes back with it.
 */
export function workedOutFrom(
  rows: CatalogRows,
  fields: readonly ColumnRow[],
  { names, named = [] }: { names: boolean; named?: readonly ColumnRow[] },
): ColumnRow[] {
  const reached = [...fields, ...named];
  const byName = new Set(named.map((link) => link.id));
  const reach = (field: ColumnRow) => {
    if (reached.some((item) => item.id === field.id)) return false;
    reached.push(field);
    return true;
  };
  for (const from of reached) {
    const next = byName.has(from.id)
      ? readingNames(rows, from)
      : dependents(rows, from.tableId, from);
    for (const field of [...next, ...choosingBy(rows, from)]) reach(field);
    if (!names || !from.isPrimary) continue;
    for (const link of linksTo(rows, from.tableId)) {
      if (reach(link)) byName.add(link.id);
    }
  }
  return reached;
}

/** The links that lead to a table's rows, and name them by its primary field. */
export function linksTo(rows: CatalogRows, tableId: string): ColumnRow[] {
  // Each side of a link has its own.
  const links = new Set(
    rows.relations
      .filter((relation) => relation.toTableId === tableId)
      .map((relation) => relation.fromColumnId),
  );
  return rows.columns.filter((column) => links.has(column.id));
}

/**
 * What reads the names a link shows: not what a lookup brings through it, which
 * is a field of the rows it leads to, whatever names them.
 */
function readingNames(rows: CatalogRows, link: ColumnRow): ColumnRow[] {
  return dependents(rows, link.tableId, link).filter(
    (item) =>
      item.tableId !== link.tableId ||
      columnConfig(item).relation !== link.name,
  );
}

/** The lookups and rollups that choose their linked rows by a field. */
function choosingBy(rows: CatalogRows, field: ColumnRow): ColumnRow[] {
  const into = new Set(
    rows.relations
      .filter((relation) => relation.toTableId === field.tableId)
      .map((relation) => relation.fromColumnId),
  );
  const links = rows.columns.filter((column) => into.has(column.id));
  return rows.columns.filter((column) => {
    if (column.fieldType !== "lookup" && column.fieldType !== "rollup") {
      return false;
    }
    const { relation, filter } = columnConfig(column);
    return (
      filter !== undefined &&
      filterColumnNames(filter).includes(field.name) &&
      links.some(
        (link) => link.tableId === column.tableId && link.name === relation,
      )
    );
  });
}

/** What a write of a row may change besides what it writes. */
export type FieldsChanged = {
  /** Fields of that row, by name: those written, and those that follow them. */
  own: ReadonlySet<string>;
  /** Fields that read it through a link, by identifier: on any row, its own too. */
  linked: ReadonlySet<string>;
};

/** What may no longer hold what it did once these fields of a row are written. */
export function changedWith(
  rows: CatalogRows,
  tableId: string,
  written: readonly string[],
): FieldsChanged {
  const table = rows.tables.find(({ id }) => id === tableId);
  const fields = rows.columns.filter((field) => field.tableId === tableId);
  const names = new Set(written);
  const wrote = fields.filter(({ name }) => names.has(name));
  const byClient = wrote.some(isClients);
  const own = new Set([
    ...wrote,
    ...fields.filter(
      (field) =>
        saysLastChange(field) ||
        (byClient &&
          isFilledByClient(field) &&
          table?.externalKey?.includes(field.physicalName) !== true),
    ),
  ]);
  const through = wrote.flatMap((link) => otherSides(rows, link));
  // A set gives what is added to it on the way too.
  for (const from of own) {
    for (const field of [
      ...dependents(rows, tableId, from),
      ...choosingBy(rows, from),
    ]) {
      if (onSameRow(field, from)) own.add(field);
      else through.push(field);
    }
  }
  const named = [...own].some(({ isPrimary }) => isPrimary)
    ? linksTo(rows, tableId)
    : [];
  return {
    own: new Set([...own].map(({ name }) => name)),
    linked: idsOf(workedOutFrom(rows, through, { names: true, named })),
  };
}

/** The fields that may no longer hold what they did once a row of a table is deleted, by identifier. */
export function changedWithout(
  rows: CatalogRows,
  tableId: string,
): FieldsChanged["linked"] {
  return idsOf(workedOutFrom(rows, linksTo(rows, tableId), { names: true }));
}

const idsOf = (fields: readonly ColumnRow[]) =>
  new Set(fields.map(({ id }) => id));

/** Whether a field that reads another reads it on its own row, and not on those its link leads to. */
function onSameRow(field: ColumnRow, read: ColumnRow): boolean {
  if (field.tableId !== read.tableId) return false;
  const { relation } = columnConfig(field);
  return relation === undefined || relation === read.name;
}

/** The field that shows a link from the rows it leads to, if it has one. */
function otherSides(rows: CatalogRows, link: ColumnRow): ColumnRow[] {
  const { inverseOf } = columnConfig(link);
  return rows.columns.filter(
    (field) =>
      field.id === inverseOf || columnConfig(field).inverseOf === link.id,
  );
}

/** Whether a field says when, or by whom, its row last changed, whatever did. */
function saysLastChange(field: ColumnRow): boolean {
  const { expr, watch = [] } = columnConfig(field);
  const says = (part: FormulaExpr): boolean =>
    (part.op === "call" && part.fn === "last_modified_time") ||
    formulaChildren(part).some(says);
  return (
    (followsFields(field.fieldType) && watch.length === 0) ||
    (expr !== undefined && says(expr))
  );
}

/** Whether a field is a column of a client's own table. */
function isClients(field: ColumnRow): boolean {
  return (
    field.externalType !== null &&
    !field.externalSide &&
    !field.externalControlPlane
  );
}

/** Whether a client's database fills a column by itself: one it computes takes no value of ours. */
function isFilledByClient(field: ColumnRow): boolean {
  return (
    isClients(field) && !field.externalWritable && !field.externalInsertable
  );
}

/** A field a value is drawn from, by the table that holds it. */
type Source = { tableId: string; name: string };

/**
 * The fields that hold what a field shows: itself where the row keeps its
 * value, else those its definition ends at. A link leads to them and is not
 * one: which rows it joins, its own readers know. One that is gone is given by
 * its name.
 */
export function drawnFrom(
  rows: CatalogRows,
): (field: ColumnRow) => readonly Source[] {
  const key = (tableId: string, name: string) => `${tableId}:${name}`;
  const byName = new Map(
    rows.columns.map((column) => [key(column.tableId, column.name), column]),
  );
  const primaries = new Map(
    rows.columns
      .filter((column) => column.isPrimary)
      .map((column) => [column.tableId, column.name]),
  );
  const leadsTo = new Map(
    rows.relations.map((link) => [link.fromColumnId, link.toTableId]),
  );
  const inputs = (column: ColumnRow): Source[] | undefined => {
    const { tableId } = column;
    const config = columnConfig(column);
    const here = (names: readonly string[]) =>
      names.map((name) => ({ tableId, name }));
    if (config.expr) return here(formulaReferences(config.expr));
    const stamp = fieldStampOf({ ...column, config });
    if (stamp) return here(stamp.fields);
    if (isRelationType(column.fieldType)) {
      const to = leadsTo.get(column.id);
      const name = to === undefined ? undefined : primaries.get(to);
      return to === undefined || name === undefined
        ? undefined
        : [{ tableId: to, name }];
    }
    if (config.relation === undefined) return undefined;
    const link = byName.get(key(tableId, config.relation));
    const to = link && leadsTo.get(link.id);
    if (to === undefined) return undefined;
    return [
      ...(config.target === undefined ? [] : [config.target]),
      ...(config.filter ? filterColumnNames(config.filter) : []),
    ].map((name) => ({ tableId: to, name }));
  };
  return (field) => {
    const held: Source[] = [];
    const met = new Set([field.id]);
    // As this catalog defines it, whichever one the field was read from. A
    // list rather than a call in a call: a chain of formulas may be as long as
    // a table is wide.
    const waiting = [byName.get(key(field.tableId, field.name)) ?? field];
    for (const column of waiting) {
      const from = inputs(column);
      if (!from) {
        held.push({ tableId: column.tableId, name: column.name });
        continue;
      }
      for (const source of from) {
        const next = byName.get(key(source.tableId, source.name));
        if (!next) held.push(source);
        else if (!met.has(next.id)) {
          met.add(next.id);
          waiting.push(next);
        }
      }
    }
    return held;
  };
}
