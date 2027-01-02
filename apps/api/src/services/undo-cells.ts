/**
 * What an undo of the grid writes back, asked of the trail. The page sends
 * the values it held, and says that it undoes: one that its own cell held
 * before a write is given back as it was, past a limit its field was given
 * since (`givingBack`), under the name its option has now (ADR 0313). Any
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
  isListType,
  leavesEmpty,
  readUnderNamesNow,
  sameAsSeen,
} from "@tableurdb/core";
import { type Database, runStatement } from "@tableurdb/db";
import { renamesSince } from "../data/option-renames.js";
import {
  assertFieldsInScope,
  assertFieldsWritable,
  assertRowsInScope,
} from "../data/rows.js";
import { type RowScope, type RowUpdate, scopeGivingBack } from "./rows.js";

/** A write of a cell: what it held before, and what it was left. */
type Held = {
  rowId: string;
  field: string;
  event: string;
  held: unknown;
  left: unknown;
};

const cellKey = (rowId: string, field: string) => `${rowId} ${field}`;

/** The scope and the values the rows of an undo are written with. */
export async function cellsUndone(
  db: Database,
  scope: RowScope,
  given: readonly RowUpdate[],
): Promise<{ scope: RowScope; updates: RowUpdate[] }> {
  const external = scope.table.storage === "external";
  const columns = new Map(
    scope.engine.table.columns.map((column) => [
      column.name,
      { ...column, instantDigits: instantDigitsOf(column.physical) },
    ]),
  );
  const required = new Map(
    scope.catalog.columns.flatMap((column) =>
      column.tableId === scope.table.id && column.required
        ? [[column.name, column] as const]
        : [],
    ),
  );
  // What each cell is expected to hold: what the step undone left there.
  const shown = new Map(
    given.flatMap(({ rowId, expected = {} }) =>
      Object.entries(expected).map(
        ([field, value]) => [cellKey(rowId, field), value] as const,
      ),
    ),
  );
  const asked = given.flatMap(({ rowId, values }) =>
    Object.entries(values).flatMap(([field, value]) => {
      const column = columns.get(field);
      if (!column || column.relation) return [];
      const filled = required.get(field);
      const limited =
        pastLimit(column, value) ||
        (filled !== undefined && leavesEmpty(filled, values));
      return limited || (!external && isListType(column.fieldType))
        ? [{ rowId, field, column, value, limited }]
        : [];
    }),
  );
  if (asked.length === 0) return { scope, updates: [...given] };
  // What a cell held is told to nobody who may not write it.
  const fields = [...new Set(asked.map(({ field }) => field))];
  const rows = [...new Set(asked.map(({ rowId }) => rowId))];
  assertFieldsWritable(scope.engine, fields);
  await assertRowsInScope(db, scope.engine, rows, "rows.write");
  await assertFieldsInScope(db, scope.engine, rows, fields);
  const held = new Map<string, Held[]>();
  for (const cell of await runStatement<Held>(
    db,
    buildReadCellsHeld({
      tableId: scope.table.id,
      client: external,
      cells: asked.map(({ rowId, field }) => ({ rowId, field })),
    }),
  )) {
    const key = cellKey(cell.rowId, cell.field);
    held.set(key, [...(held.get(key) ?? []), cell]);
  }
  const from = new Map(
    asked.map(({ rowId, field, column, value }) => {
      const key = cellKey(rowId, field);
      return [
        key,
        eventsOf(column, held.get(key) ?? [], value, shown.get(key)),
      ] as const;
    }),
  );
  const renames = external
    ? () => []
    : await renamesSince(
        db,
        [...from.values()].flatMap(({ before, after }) =>
          [before, after].filter((event) => event !== undefined),
        ),
      );
  const named = (
    rowId: string,
    values: Readonly<Record<string, CellValue>>,
    side: keyof Events,
  ) =>
    Object.fromEntries(
      Object.entries(values).map(([field, value]) => {
        const event = from.get(cellKey(rowId, field))?.[side];
        const column = columns.get(field);
        return [
          field,
          event === undefined || !column
            ? value
            : readUnderNamesNow(
                column,
                value,
                renames(event, field),
                (cell) => cell,
              ),
        ];
      }),
    ) as Record<string, CellValue>;
  const limited = asked.filter((cell) => cell.limited);
  const there = limited.every(
    ({ rowId, field }) => from.get(cellKey(rowId, field))?.before !== undefined,
  );
  return {
    scope: there && limited.length > 0 ? scopeGivingBack(scope) : scope,
    updates: given.map((update) => ({
      ...update,
      values: named(update.rowId, update.values, "before"),
      ...(update.expected
        ? { expected: named(update.rowId, update.expected, "after") }
        : {}),
    })),
  };
}

/** The writes that the two values of a cell are read from. */
type Events = { before?: string | undefined; after?: string | undefined };

/**
 * Since which write the page names the two values of a cell: the one given
 * back (`before`), since the last that found it there; the one the cell is
 * expected to hold (`after`), since that same write where it left it. An undo
 * made once an option was renamed left the new name, which the page does not
 * know: what it expects is then as old as the last write that found it.
 */
function eventsOf(
  column: EngineColumn,
  writes: readonly Held[],
  value: CellValue,
  expected: CellValue | undefined,
): Events {
  const was = (cell: unknown, asked: CellValue) =>
    sameAsSeen(column.fieldType, cellFromAudit(column, cell) ?? null, asked);
  const found = (asked: CellValue) =>
    writes.find(({ held }) => was(held, asked));
  const before = found(value);
  if (expected === undefined) return { before: before?.event };
  const after = before && was(before.left, expected) ? before : found(expected);
  return { before: before?.event, after: after?.event };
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
