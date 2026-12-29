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

/** Whether nothing at all is kept from the reader, in any table reached. */
function readsAll(engine: EngineCatalog): boolean {
  return !engine.access && [...engine.tables.keys()].every(engine.readable);
}

/** Every row of a table, when the reader reads each of them. */
function rowsSeen(engine: EngineCatalog, tableId: string) {
  return engine.readable(tableId) && !engine.access?.rowFilter(tableId)
    ? engine.tables.get(tableId)
    : undefined;
}

function isShown(engine: EngineCatalog, tableId: string, name: string) {
  return !(
    engine.access?.hidden(tableId, name) ||
    engine.access?.shownOn?.(tableId, name)
  );
}

/** What a definition names, by table; undefined where rows are kept back. */
function inputsOf(
  engine: EngineCatalog,
  table: EngineTable,
  { config, relation }: Definition,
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
    if (!link?.relation || !isShown(engine, table.id, link.name)) return;
    const linked = rowsSeen(engine, link.relation.targetTableId);
    if (!linked) return;
    inputs.push({ table: linked, names: throughLink(config) });
  }
  if (relation) {
    const linked = rowsSeen(engine, relation.targetTableId);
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
  if (readsAll(engine)) return true;
  const waiting = [{ table: engine.table, definition }];
  const visited = new Set<string>();
  // A list rather than a call in a call: a chain of formulas may be as long
  // as a table is wide.
  for (const next of waiting) {
    const inputs = inputsOf(engine, next.table, next.definition);
    if (!inputs) return false;
    for (const { table, names } of inputs) {
      for (const name of names) {
        const key = `${table.id}:${name}`;
        if (visited.has(key)) continue;
        visited.add(key);
        const column = findColumn(table, name);
        // One that is gone may have been hidden: nothing says it was not.
        if (!column || !isShown(engine, table.id, name)) return false;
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
  return (
    readsAll(engine) ||
    names.every((name) => {
      const column = findColumn(engine.table, name);
      return (
        column !== undefined &&
        isShown(engine, engine.table.id, name) &&
        definitionSeenWhole(engine, column)
      );
    })
  );
}
