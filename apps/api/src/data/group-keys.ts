import {
  cellText,
  type EngineCatalog,
  fieldsHolding,
  isDecimalString,
  keysIn,
  selectOptionNames,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { addNames, type PersonNamed } from "./people-named.js";

/** A field of the table a chart or a pivot table groups by. */
export type GroupedColumn = {
  name: string;
  fieldType: string;
  config: Parameters<typeof selectOptionNames>[0];
  /** When its values are people: their names, by account (`nameGroups`). */
  people?: Map<string, string>;
  /** When it is the row's state: the keys of its circuit, in its order. */
  states?: readonly string[];
};

/**
 * The table's fields as a chart or a pivot table groups by `names`: one of
 * people holds the names of those its groups are of, once they are read
 * (`nameGroups`).
 */
export function groupedColumns(
  engine: EngineCatalog,
  names: ReadonlyArray<string | undefined>,
): readonly GroupedColumn[] {
  const held = fieldsHolding(engine, "people");
  const asked = (name: string) => held.has(name) && names.includes(name);
  const states = engine.table.states?.map(({ key }) => key);
  const people = new Map<string, string>();
  return engine.table.columns.map((column) => {
    const known =
      column.fieldType === "row_state" && states
        ? { ...column, states }
        : column;
    return asked(column.name) ? { ...known, people } : known;
  });
}

/**
 * Names the people the groups read of a field are of, so that they are put
 * in the order their reader reads: whoever left the base is among them.
 */
export async function nameGroups(
  db: Database,
  columns: readonly GroupedColumn[],
  name: string | undefined,
  keys: Iterable<unknown>,
): Promise<void> {
  const people = columns.find((item) => item.name === name)?.people;
  if (!people) return;
  const held = [...keys].flatMap((key) => keysIn(key));
  await addNames(db, people, held);
}

/** Everyone the groups of these fields are of, once named. */
export function groupedPeople(
  columns: readonly GroupedColumn[],
): PersonNamed[] {
  const named = new Map(
    columns.flatMap((column) => [...(column.people ?? [])]),
  );
  return [...named].map(([id, displayName]) => ({ id, displayName }));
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
