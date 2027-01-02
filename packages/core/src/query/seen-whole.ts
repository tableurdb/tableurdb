/**
 * Whether a reader reads all that a field's values are worked out from. A
 * lookup, a rollup or a formula over what is kept from them is compiled to
 * empty for them, and still names it: a condition the server reads whole
 * would tell them its value, a try at a time.
 */
import type { ColumnConfig } from "../field-config";
import { filterColumnNames } from "../filter";
import { formulaReferences } from "../formula";
import type { EngineCatalog, EngineColumn, EngineTable } from "./engine";
import { findColumn } from "./engine";

/** What a field is worked out from: its settings and the rows it links to. */
type Definition = Pick<EngineColumn, "config" | "relation">;

/**
 * How much of a field its reader must read: its value on every row, or on
 * those they read, however few.
 */
type Reading = "whole" | "shown";

/** Whether nothing at all is kept from the reader, in any table reached. */
export function readsAll(engine: EngineCatalog): boolean {
  return !engine.access && [...engine.tables.keys()].every(engine.readable);
}

/** A table whose rows the reader reads: each of them, or some. */
function rowsSeen(engine: EngineCatalog, tableId: string, reading: Reading) {
  return engine.readable(tableId) &&
    (reading === "shown" || !engine.access?.rowFilter(tableId))
    ? engine.tables.get(tableId)
    : undefined;
}

function isShown(
  engine: EngineCatalog,
  tableId: string,
  name: string,
  reading: Reading,
) {
  return !(
    engine.access?.hidden(tableId, name) ||
    (reading === "whole" && engine.access?.shownOn?.(tableId, name))
  );
}

/** What a definition names, by table; undefined where rows are kept back. */
function inputsOf(
  engine: EngineCatalog,
  table: EngineTable,
  { config, relation }: Definition,
  reading: Reading,
): Array<{ table: EngineTable; names: readonly string[] }> | undefined {
  const inputs = [];
  if (config.expr) {
    inputs.push({ table, names: formulaReferences(config.expr) });
  }
  if (config.watch) inputs.push({ table, names: config.watch });
  const link =
    config.relation === undefined
      ? undefined
      : findColumn(table, config.relation);
  if (config.relation !== undefined) {
    // The link is read for the rows it reaches, not for the names it shows.
    if (!link?.relation || !isShown(engine, table.id, link.name, reading))
      return;
    const linked = rowsSeen(engine, link.relation.targetTableId, reading);
    if (!linked) return;
    inputs.push({ table: linked, names: throughLink(config) });
  }
  if (relation) {
    const linked = rowsSeen(engine, relation.targetTableId, reading);
    if (!linked) return;
    inputs.push({
      table: linked,
      names: linked.primaryColumn === undefined ? [] : [linked.primaryColumn],
    });
  }
  return inputs;
}

function throughLink({ target, filter }: ColumnConfig): string[] {
  return [
    ...(target === undefined ? [] : [target]),
    ...(filter ? filterColumnNames(filter) : []),
  ];
}

/** Whether the reader reads all a definition on the engine's table names. */
export function definitionSeenWhole(
  engine: EngineCatalog,
  definition: Definition,
): boolean {
  return readsAll(engine) || definitionRead(engine, definition, "whole");
}

function definitionRead(
  engine: EngineCatalog,
  definition: Definition,
  reading: Reading,
): boolean {
  const waiting = [{ table: engine.table, definition }];
  const visited = new Set<string>();
  // A list rather than a call in a call: a chain of formulas may be as long
  // as a table is wide.
  for (const next of waiting) {
    const inputs = inputsOf(engine, next.table, next.definition, reading);
    if (!inputs) return false;
    for (const { table, names } of inputs) {
      for (const name of names) {
        const key = `${table.id}:${name}`;
        if (visited.has(key)) continue;
        visited.add(key);
        const column = findColumn(table, name);
        // One that is gone may have been hidden: nothing says it was not.
        if (!column || !isShown(engine, table.id, name, reading)) return false;
        waiting.push({ table, definition: column });
      }
    }
  }
  return true;
}

/**
 * Whether the reader reads, on every row of the engine's table they reach,
 * these fields and all they are worked out from, here or through links.
 */
export function fieldsSeenWhole(
  engine: EngineCatalog,
  names: readonly string[],
): boolean {
  return readsAll(engine) || fieldsRead(engine, names, "whole");
}

/**
 * Whether none of these fields, nor anything they are worked out from, is kept
 * from the reader altogether, or gone: what they read of them is then of their
 * own rows and values, never of an empty field that stands for one unseen.
 */
export function fieldsShown(
  engine: EngineCatalog,
  names: readonly string[],
): boolean {
  return fieldsRead(engine, names, "shown");
}

/**
 * Whether one of these fields, or something one of them is worked out from, is
 * kept from the reader altogether: to them it reads as empty on every row, and
 * a figure of it says nothing. One that is gone is kept from nobody.
 */
export function fieldsKept(
  engine: EngineCatalog,
  names: readonly string[],
): boolean {
  if (readsAll(engine)) return false;
  const everyone: EngineCatalog = {
    ...engine,
    access: undefined,
    readable: () => true,
  };
  return names.some(
    (name) =>
      !fieldsRead(engine, [name], "shown") &&
      fieldsRead(everyone, [name], "shown"),
  );
}

function fieldsRead(
  engine: EngineCatalog,
  names: readonly string[],
  reading: Reading,
): boolean {
  return names.every((name) => {
    const column = findColumn(engine.table, name);
    return (
      column !== undefined &&
      isShown(engine, engine.table.id, name, reading) &&
      definitionRead(engine, column, reading)
    );
  });
}
