/**
 * What an undo of the grid writes back. The page sends the values it held, and
 * says that it undoes: each is read under the name its option has now (ADR
 * 0313), and one that the trail says its own cell held before a write is given
 * back as it was, past a limit its field was given since (`givingBack`). Any
 * other is held to every limit, as a value typed anew.
 */
import {
  AppError,
  assertCellValue,
  buildReadCellsHeld,
  type CellValue,
  cellFromAudit,
  type EngineColumn,
  givingBack,
  instantDigitsOf,
  leavesEmpty,
  readUnderNamesNow,
  sameAsSeen,
} from "@tableurdb/core";
import { type Database, runStatement } from "@tableurdb/db";
import { renamesAfter } from "../data/option-renames.js";
import {
  assertFieldsInScope,
  assertFieldsWritable,
  assertRowsInScope,
} from "../data/rows.js";
import { type RowScope, type RowUpdate, scopeGivingBack } from "./rows.js";

/**
 * A row of an undo, and when its two values were written, as their write
 * answered it: nothing else says which option each names, once one of them
 * has taken the name of another. Not said, they name those of now.
 */
type RowUndone = RowUpdate & { asOf?: string | null | undefined };

/** What a cell held before a write, and the write's place among them all. */
type Held = {
  rowId: string;
  field: string;
  place: string | null;
  held: unknown;
};

const cellKey = (rowId: string, field: string) => `${rowId} ${field}`;

/** The scope and the values the rows of an undo are written with. */
export async function cellsUndone(
  db: Database,
  scope: RowScope,
  given: readonly RowUndone[],
): Promise<{ scope: RowScope; updates: RowUpdate[] }> {
  const external = scope.table.storage === "external";
  const columns = new Map(
    scope.engine.table.columns.map((column) => [
      column.name,
      {
        ...column,
        instantDigits: instantDigitsOf(
          column.physical,
          scope.engine.table.external?.dialect,
        ),
      },
    ]),
  );
  const required = new Map(
    scope.catalog.columns.flatMap((column) =>
      column.tableId === scope.table.id && column.required
        ? [[column.name, column] as const]
        : [],
    ),
  );
  // The options of a client's table are never renamed.
  const renames = external ? () => [] : await renamesAfter(db, scope.table.id);
  const named = (
    values: Readonly<Record<string, CellValue>>,
    asOf: string | null,
  ) =>
    Object.fromEntries(
      Object.entries(values).map(([field, value]) => {
        const column = columns.get(field);
        const since = renames(asOf, field);
        const now =
          column && readUnderNamesNow(column, value, since, (cell) => cell);
        return [field, now ?? value];
      }),
    );
  const updates = given.map(({ asOf, ...update }) =>
    asOf === undefined
      ? update
      : {
          ...update,
          values: named(update.values, asOf),
          ...(update.expected
            ? { expected: named(update.expected, asOf) }
            : {}),
        },
  );
  const limited = updates.flatMap(({ rowId, values }) =>
    Object.entries(values).flatMap(([field, value]) => {
      const column = columns.get(field);
      if (!column || column.relation) return [];
      const filled = required.get(field);
      return pastLimit(column, value) ||
        (filled !== undefined && leavesEmpty(filled, values))
        ? [{ rowId, field, column, value }]
        : [];
    }),
  );
  if (limited.length === 0) return { scope, updates };
  // What a cell held is told to nobody who may not write it.
  const fields = [...new Set(limited.map(({ field }) => field))];
  const rows = [...new Set(limited.map(({ rowId }) => rowId))];
  assertFieldsWritable(scope.engine, fields);
  await assertRowsInScope(db, scope.engine, rows, "rows.write");
  await assertFieldsInScope(db, scope.engine, rows, fields);
  const held = new Map<string, Held[]>();
  for (const cell of await runStatement<Held>(
    db,
    buildReadCellsHeld({
      tableId: scope.table.id,
      client: external,
      cells: limited.map(({ rowId, field }) => ({ rowId, field })),
    }),
  )) {
    const key = cellKey(cell.rowId, cell.field);
    held.set(key, [...(held.get(key) ?? []), cell]);
  }
  const there = limited.every(({ rowId, field, column, value }) =>
    held
      .get(cellKey(rowId, field))
      ?.some((cell) =>
        sameAsSeen(
          column.fieldType,
          readUnderNamesNow(
            column,
            cell.held,
            renames(cell.place, field),
            (was) => cellFromAudit(column, was) ?? null,
          ) ?? null,
          value,
        ),
      ),
  );
  return { scope: there ? scopeGivingBack(scope) : scope, updates };
}

/** Whether a value is refused for a limit of its field alone. */
function pastLimit(column: EngineColumn, value: CellValue): boolean {
  const refuses = (into: EngineColumn) => {
    try {
      assertCellValue(into, value);
      return false;
    } catch (error) {
      if (error instanceof AppError) return true;
      throw error;
    }
  };
  return refuses(column) && !refuses(givingBack(column));
}
