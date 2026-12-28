import {
  type EngineCatalog,
  fieldsHolding,
  keysIn,
  ownValue,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";

/** Someone rows name, whether or not they still hold a role on the base. */
export type PersonNamed = { id: string; displayName: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The names of these accounts, of those there are, in one statement. */
async function namesOf(
  db: Database,
  ids: Iterable<string>,
): Promise<PersonNamed[]> {
  // A client's field may hold anything where an account is expected.
  const asked = [...new Set(ids)].filter((id) => UUID.test(id));
  if (asked.length === 0) return [];
  return db
    .selectFrom("users")
    .select(["id", "displayName"])
    .where("id", "in", asked)
    .execute();
}

/** The accounts rows name in their fields of people, as they were read. */
function namedIn(
  engine: EngineCatalog,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
): string[] {
  const held = [...fieldsHolding(engine, "people").keys()];
  if (held.length === 0) return [];
  return rows.flatMap((row) =>
    held.flatMap((name) => keysIn(ownValue(row, name))),
  );
}

/** The groups of a read, and the fields it groups by, outermost first. */
type Grouped = {
  by: ReadonlyArray<{ column: string }>;
  groups: ReadonlyArray<{ keys: readonly unknown[] }>;
};

/** The accounts a read's groups are of: their rows may not be read yet. */
function grouping(engine: EngineCatalog, { by, groups }: Grouped): string[] {
  if (groups.length === 0) return [];
  const held = fieldsHolding(engine, "people");
  return by.flatMap(({ column }, level) =>
    held.has(column) ? groups.flatMap(({ keys }) => keysIn(keys[level])) : [],
  );
}

/**
 * Whom rows name, by their names: whoever left the base since, or never
 * had a role on it (an answer to a form), is named as the row's history
 * names them. The names of the base's people alone would leave them out.
 *
 * Asked of rows as their reader reads them: a field hidden from them is
 * not there, and so names nobody.
 */
export async function peopleNamed(
  db: Database,
  engine: EngineCatalog,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  grouped?: Grouped,
): Promise<PersonNamed[]> {
  return namesOf(db, [
    ...namedIn(engine, rows),
    ...(grouped ? grouping(engine, grouped) : []),
  ]);
}

/** Adds to `people` the names of those it does not hold yet. */
export async function addNames(
  db: Database,
  people: Map<string, string>,
  ids: Iterable<string>,
): Promise<void> {
  const missing = [...ids].filter((id) => !people.has(id));
  for (const { id, displayName } of await namesOf(db, missing)) {
    people.set(id, displayName);
  }
}

/** Adds to `people` the names of those rows name and it does not hold yet. */
export async function addNamesOf(
  db: Database,
  people: Map<string, string>,
  engine: EngineCatalog,
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
): Promise<void> {
  await addNames(db, people, namedIn(engine, rows));
}
