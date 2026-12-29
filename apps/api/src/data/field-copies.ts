/**
 * The fields of a copied table that read others (lookups, rollups,
 * formulas), its links' settings, and its fields' order, for what copies
 * tables: a base's snapshot and a table's copy. A copy brings each field as
 * it is where it comes from, one that no longer reads included: refusing it
 * would refuse the whole base, a restore point's too.
 */
import {
  type ColumnDefinition,
  type EngineCatalog,
  type FilterGroup,
  filterColumnNames,
  formulaReading,
  formulaReferences,
  type LinkSelection,
  REMOVED_FIELD,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { withAudit } from "./audit-context.js";
import { lockColumnPositions } from "./column-lock.js";
import {
  type ComputedInput,
  insertComputed,
  insertComputedAsItWas,
} from "./computed.js";
import { loadEngines, sortColumns } from "./engine.js";
import { addColumn } from "./schema-ops.js";

/** A formula, or a lookup or a rollup, of the table `tableId`. */
export type ReadingField =
  { tableId: string; formula: ColumnDefinition } | ComputedInput;

const fieldKey = (tableId: string, name: string) => `${tableId}:${name}`;

const nameOf = (field: ReadingField) =>
  "formula" in field ? field.formula.name : field.name;

/** The fields it reads, its own table's or those of the one it is linked to. */
function readsOf(field: ReadingField, engine: EngineCatalog): string[] {
  if ("formula" in field) {
    const expr = field.formula.formula;
    return expr
      ? formulaReferences(expr).map((name) => fieldKey(field.tableId, name))
      : [];
  }
  const target = engine.table.columns.find(
    (column) => column.name === field.relation,
  )?.relation?.targetTableId;
  if (!target) return [];
  return [
    field.target,
    ...(field.filter ? filterColumnNames(field.filter) : []),
  ].map((name) => fieldKey(target, name));
}

/** The fields in the order given, but each after those of them it reads. */
function readFirst(
  fields: readonly ReadingField[],
  readsIn: (field: ReadingField) => string[],
): ReadingField[] {
  const byKey = new Map(
    fields.map((field) => [
      fieldKey(field.tableId, nameOf(field) ?? ""),
      field,
    ]),
  );
  const ordered = new Set<ReadingField>();
  const seen = new Set<ReadingField>();
  // A list to come back to rather than a call in a call: a chain of
  // formulas may be as long as a table is wide.
  for (const field of fields) {
    const waiting = [field];
    for (let next = waiting.at(-1); next; next = waiting.at(-1)) {
      const read = seen.has(next)
        ? []
        : readsIn(next).flatMap((key) => byKey.get(key) ?? []);
      seen.add(next);
      const first = read.filter((item) => !seen.has(item));
      if (first.length > 0) waiting.push(...first.reverse());
      else ordered.add(waiting.pop() as ReadingField);
    }
  }
  return [...ordered];
}

/**
 * The field, reading `REMOVED_FIELD` where it reads what its table does not
 * have: a link to a table in the trash is not copied, and one made later in
 * the copy, under its name, would give the field something to read.
 */
function withoutAbsent(
  field: ReadingField,
  known: ReadonlySet<string>,
): ReadingField {
  if (!("formula" in field)) {
    return known.has(field.relation)
      ? field
      : { ...field, relation: REMOVED_FIELD };
  }
  const expr = field.formula.formula;
  if (!expr) return field;
  const formula = formulaReferences(expr)
    .filter((name) => !known.has(name))
    .reduce((next, name) => formulaReading(next, name, REMOVED_FIELD), expr);
  return { ...field, formula: { ...field.formula, formula } };
}

/**
 * Adds the fields that read others, once the tables, their stored fields
 * and their links exist: each after those it reads, in whatever table they
 * are. What cannot be added then no longer reads where it comes from
 * either, and is added as it was. Gives each field's name, in the order
 * given.
 */
export async function addReadingFields(
  db: Database,
  userId: string,
  fields: readonly ReadingField[],
  onAdded: (field: ReadingField) => Promise<void> = () => Promise.resolve(),
): Promise<string[]> {
  if (fields.length === 0) return [];
  const { engineOf } = await loadEngines(
    db,
    [...new Set(fields.map((field) => field.tableId))],
    () => true,
  );
  const names = new Map<ReadingField, string>();
  /** Adds the field, or it `asItWas`, though it no longer reads. */
  const add = async (field: ReadingField, asItWas?: ReadingField) => {
    const made = asItWas ?? field;
    const added =
      "formula" in made
        ? await addColumn(
            db,
            userId,
            made.tableId,
            made.formula,
            undefined,
            asItWas !== undefined,
          )
        : asItWas
          ? await insertComputedAsItWas(db, userId, made)
          : await insertComputed(db, userId, made, () => true);
    names.set(field, added.name);
  };
  let pending = readFirst(fields, (field) =>
    readsOf(field, engineOf(field.tableId)),
  );
  while (pending.length > 0) {
    const left: ReadingField[] = [];
    for (const field of pending) {
      const added = await add(field).then(
        () => true,
        // Told by the second try, when it is not that the field no longer
        // reads: a name taken, too many fields, a database that fails.
        () => false,
      );
      if (added) await onAdded(field);
      else left.push(field);
    }
    if (left.length === pending.length) {
      for (const field of left) {
        const known = new Set([
          ...engineOf(field.tableId).table.columns.map((column) => column.name),
          ...fields
            .filter((other) => other.tableId === field.tableId)
            .flatMap((other) => nameOf(other) ?? []),
        ]);
        await add(field, withoutAbsent(field, known));
        await onAdded(field);
      }
      break;
    }
    pending = left;
  }
  return fields.map((field) => names.get(field) ?? "");
}

/** The selection of a link whose own no longer reads: it offers no row. */
export const OFFERS_NONE = {
  filter: {
    conjunction: "and",
    conditions: [{ column: REMOVED_FIELD, op: "is_not_empty" }],
  },
} satisfies LinkSelection;

/**
 * What a link field of a copy says of itself and the rows it offers, as
 * they were: a selection that no longer reads keeps every row out there,
 * as it did.
 */
export async function keepLinkSettings(
  db: Database,
  userId: string,
  field: { tableId: string; id: string },
  kept: { description?: string | null; selectFrom?: LinkSelection },
): Promise<void> {
  const { description, selectFrom } = kept;
  if (!description && !selectFrom) return;
  await withAudit(db, { userId, tableId: field.tableId, source: "web" }, (tx) =>
    tx
      .updateTable("dataColumns")
      .set({
        ...(description ? { description } : {}),
        ...(selectFrom
          ? {
              config: sql<
                Record<string, unknown>
              >`coalesce(config, '{}'::jsonb) || ${JSON.stringify({ selectFrom })}::jsonb`,
            }
          : {}),
      })
      .where("id", "=", field.id)
      .execute(),
  );
}

/** Gives a button copied with its table the condition it keeps there. */
export async function keepButtonCondition(
  db: Database,
  userId: string,
  field: { tableId: string; name: string },
  when: FilterGroup,
): Promise<void> {
  await withAudit(db, { userId, tableId: field.tableId, source: "web" }, (tx) =>
    tx
      .updateTable("dataColumns")
      .set({
        config: sql<
          Record<string, unknown>
        >`jsonb_set(config, '{button,when}', ${JSON.stringify(when)}::jsonb)`,
      })
      .where("tableId", "=", field.tableId)
      .where("name", "=", field.name)
      .execute(),
  );
}

/**
 * Puts a table's fields in the order of `names`, after those it does not
 * name, which keep theirs.
 */
export async function placeFields(
  db: Database,
  userId: string,
  tableId: string,
  names: readonly string[],
): Promise<void> {
  const ranks = new Map(names.map((name, rank) => [name, rank]));
  const rankOf = (name: string) => ranks.get(name) ?? -1;
  await withAudit(db, { userId, tableId, source: "web" }, async (tx) => {
    await lockColumnPositions(tx, tableId);
    const columns = sortColumns(
      await tx
        .selectFrom("dataColumns")
        .selectAll()
        .where("tableId", "=", tableId)
        .execute(),
    );
    const moved = columns
      .sort((left, right) => rankOf(left.name) - rankOf(right.name))
      .flatMap((column, position) =>
        column.position === position ? [] : [{ id: column.id, position }],
      );
    if (moved.length === 0) return;
    await sql`update data_columns c set position = m.position from jsonb_to_recordset(${JSON.stringify(moved)}::jsonb) as m(id uuid, position int) where c.id = m.id`.execute(
      tx,
    );
  });
}
