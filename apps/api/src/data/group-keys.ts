import {
  cellText,
  type EngineCatalog,
  fieldsHolding,
  isDecimalString,
  keysIn,
  selectOptionNames,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { listCollaborators } from "./rows.js";

/** A field of the table a chart or a pivot table groups by. */
export type GroupedColumn = {
  name: string;
  fieldType: string;
  config: Parameters<typeof selectOptionNames>[0];
  /** When its values are people: their names, by account. */
  people?: ReadonlyMap<string, string>;
  /** When it is the row's state: the keys of its circuit, in its order. */
  states?: readonly string[];
};

/**
 * The table's fields as a chart or a pivot table groups by `names`: with
 * the names of the base's people where one of them holds people, so that
 * its groups are put in the order their reader reads.
 */
export async function groupedColumns(
  db: Database,
  engine: EngineCatalog,
  baseId: string,
  names: ReadonlyArray<string | undefined>,
): Promise<readonly GroupedColumn[]> {
  const held = fieldsHolding(engine, "people");
  const asked = (name: string) => held.has(name) && names.includes(name);
  const { states } = engine.table;
  const columns = engine.table.columns.map((column) =>
    column.fieldType === "row_state" && states ? { ...column, states } : column,
  );
  if (!columns.some((column) => asked(column.name))) return columns;
  const people = new Map(
    (await listCollaborators(db, baseId)).map((person) => [
      person.id,
      person.displayName,
    ]),
  );
  return columns.map((column) =>
    asked(column.name) ? { ...column, people } : column,
  );
}

/** A group's key as text, `null` for the rows that hold nothing. */
export function keyText(value: unknown): string | null {
  return value === null || value === undefined || value === ""
    ? null
    : cellText(value) || null;
}

/**
 * A single select's options, or the states of the rows' circuit, in their
 * order. Any other field has none.
 */
export function orderedOptions(
  columns: readonly GroupedColumn[],
  name: string | undefined,
): readonly string[] | null {
  const column = columns.find((item) => item.name === name);
  if (column?.fieldType !== "single_select" && !column?.states) return null;
  return column.states ?? selectOptionNames(column.config);
}

/**
 * Where a key stands among its field's options (`orderedOptions`); past
 * them for a key that is none of them.
 */
export function optionRank(
  columns: readonly GroupedColumn[],
  name: string | undefined,
): ((key: string) => number) | null {
  const options = orderedOptions(columns, name);
  if (!options) return null;
  return (key) => {
    const at = options.indexOf(key);
    return at === -1 ? options.length : at;
  };
}

/** What a key is put in order by: people by their names, not their ids. */
export function readAs(
  columns: readonly GroupedColumn[],
  name: string | undefined,
): (key: string) => string {
  const people = columns.find((item) => item.name === name)?.people;
  if (!people) return (key) => key;
  return (key) =>
    keysIn(key)
      .map((id) => people.get(id) ?? "")
      .join(", ");
}

/** The number a key is, an exact one written as text among them. */
export function keyNumber(key: unknown): number | null {
  return typeof key === "number" || isDecimalString(key) ? Number(key) : null;
}

/**
 * Two keys as a reader sorts them: numbers by their value, texts by the
 * alphabet, digits inside a text by theirs.
 */
function naturally(left: string, right: string): number {
  const a = keyNumber(left);
  const b = keyNumber(right);
  return a !== null && b !== null && a !== b
    ? a - b
    : left.localeCompare(right, undefined, { numeric: true });
}

/**
 * Keys in the field's own order: a select's options, else naturally. The
 * rows that hold nothing come last.
 */
export function keyOrder(
  columns: readonly GroupedColumn[],
  name: string | undefined,
) {
  const rank = optionRank(columns, name) ?? (() => 0);
  const read = readAs(columns, name);
  return (left: string | null, right: string | null) => {
    if (left === null || right === null) {
      return left === right ? 0 : left === null ? 1 : -1;
    }
    return (
      rank(left) - rank(right) ||
      naturally(read(left), read(right)) ||
      left.localeCompare(right)
    );
  };
}
