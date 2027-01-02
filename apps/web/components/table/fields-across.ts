import {
  fieldStampOf,
  filterColumnNames,
  formulaReferences,
  isComputedType,
  readsLastChange,
  SYSTEM_COLUMN,
} from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";

type Table = {
  id: string;
  columns: readonly Pick<
    CatalogColumn,
    "id" | "name" | "fieldType" | "isPrimary" | "config" | "relation"
  >[];
};

/** The fields of its own row that one is worked out from. */
const fieldsOf = (
  column: Pick<CatalogColumn, "name" | "fieldType" | "config">,
): readonly string[] =>
  column.config.expr
    ? formulaReferences(column.config.expr)
    : (fieldStampOf(column)?.fields ?? []);

/**
 * These fields, and those of the same row they are worked out from: what a
 * formula says is known once the row is read again, and what it is made of as
 * soon as it is changed.
 */
export function fieldsWithin(
  columns: Table["columns"],
  names: readonly string[],
): string[] {
  const within = new Set(names);
  // What is added as it is walked is walked too.
  for (const name of within) {
    const column = columns.find((item) => item.name === name);
    for (const field of column ? fieldsOf(column) : []) within.add(field);
  }
  return [...within];
}

/**
 * The fields of a table that its other rows are worked out from, through links
 * that come back to it: the name of the row one comes after, the hours of the
 * parts a whole adds up, those a project adds up for each of its tasks. A row
 * changed in one of them changes what other rows say.
 *
 * What is worked out is left out, for what it is worked out from: an age counted
 * from now changes with nobody changing its row.
 */
export function fieldsAcross(
  tables: readonly Table[],
  tableId: string,
): string[] {
  const home = tables.find(({ id }) => id === tableId);
  const across = new Set<string>();
  const met = new Set<string>();
  // A list rather than a call in a call: formulas may be a long chain.
  const waiting = (home?.columns ?? []).map(({ name }) => ({
    table: home,
    name,
    elsewhere: false,
  }));
  for (const { table, name, elsewhere } of waiting) {
    const column = table?.columns.find((item) => item.name === name);
    const key = JSON.stringify([table?.id, name, elsewhere]);
    if (!table || !column || met.has(key)) continue;
    met.add(key);
    const { config } = column;
    const from = fieldsOf(column);
    for (const field of from) waiting.push({ table, name: field, elsewhere });
    const link = column.relation
      ? column
      : table.columns.find((item) => item.name === config.relation);
    if (elsewhere && table === home) {
      if (config.expr && readsLastChange(config.expr))
        across.add(SYSTEM_COLUMN.last_modified_time);
      if (from.length === 0 && !isComputedType(column.fieldType))
        across.add(name);
      // Which rows it reads is what the link says.
      if (link) across.add(link.name);
    }
    const linked = tables.find(
      ({ id }) => id === link?.relation?.targetTableId,
    );
    if (!link || !linked) continue;
    // Or what the link's other side does, on the rows it leads to.
    if (linked === home) {
      for (const item of linked.columns)
        if (item.id === link.relation?.inverseColumnId) across.add(item.name);
    }
    const read = linked.columns.filter((item) =>
      link === column ? item.isPrimary : item.name === config.target,
    );
    const names = [
      ...read.map((item) => item.name),
      ...(config.filter ? filterColumnNames(config.filter) : []),
    ];
    for (const field of names)
      waiting.push({ table: linked, name: field, elsewhere: true });
  }
  return [...across];
}
