/**
 * A link that completes a row (ADR 0266): a form of its table, opened on what
 * the row holds, whose answer changes that row and adds none. It gives of the
 * row what the form asks, and nothing its maker does not read or may not
 * change there.
 */
import { AppError, type EngineCatalog } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import {
  assertFieldsInScope,
  fieldsHiddenOnRow,
  readByIds,
  type RowRecord,
  rowsInScope,
} from "./rows.js";
import { attachExternalStatuses } from "../sources/statuses.js";
import { fieldsHeld } from "./status-circuits.js";

/** A row as its link's visitor finds it: what the form asks, as it is now. */
export type RowToComplete = {
  row: RowRecord;
  /** The fields that may be answered: the others are not told. */
  fields: string[];
};

/** Among these fields, those whose rule lets `engine`'s writer change here. */
async function writableHere(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
  fields: readonly string[],
): Promise<string[]> {
  if (!engine.access?.writableOn) return [...fields];
  const writable: string[] = [];
  for (const name of fields) {
    try {
      await assertFieldsInScope(db, engine, [rowId], [name]);
      writable.push(name);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
    }
  }
  return writable;
}

/**
 * The row a link completes and, of the fields its form asks, those that can
 * be answered: read by its maker, shown to them on this row, and which they
 * and the row's state let change. Undefined when the row is not there for
 * them, or not theirs to change.
 */
export async function rowToComplete(
  db: Database,
  input: {
    /** The table as the maker writes in it, and as they may let it out. */
    engine: EngineCatalog;
    reading: EngineCatalog;
    rowId: string;
    fields: readonly string[];
  },
): Promise<RowToComplete | undefined> {
  const { engine, reading } = input;
  const seen = input.fields.filter(
    (name) => !reading.access?.hidden(reading.table.id, name),
  );
  const [row] = await readByIds(db, reading, [input.rowId], "UTC", seen);
  if (!row) return undefined;
  const [theirs] = await rowsInScope(db, engine, [row.id], "rows.write");
  if (theirs === undefined) return undefined;
  // A client's row keeps its state beside it, in TableurDB's database.
  await attachExternalStatuses(db, reading, [row]);
  const hidden = await fieldsHiddenOnRow(db, reading, row.id, seen);
  const held = await fieldsHeld(
    db,
    engine.table.id,
    row.tableurdb_status,
    seen,
  );
  return {
    row,
    fields: await writableHere(
      db,
      engine,
      row.id,
      seen.filter((name) => !hidden.has(name) && !held.has(name)),
    ),
  };
}
