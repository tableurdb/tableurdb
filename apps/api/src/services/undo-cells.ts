/**
 * What an undo of the grid writes back, asked of the trail. The page sends
 * the values it held, and says that it undoes: one that its own cell held
 * before a write is given back as it was, past a limit its field was given
 * since (`givingBack`), under the name its option has now (ADR 0311). Any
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

type Held = { rowId: string; field: string; event: string; held: unknown };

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
  // The write each value was there before: the last one, where several were.
  const from = new Map(
    asked.flatMap(({ rowId, field, column, value }) => {
      const before = held
        .get(cellKey(rowId, field))
        ?.find((cell) =>
          sameAsSeen(
            column.fieldType,
            cellFromAudit(column, cell.held) ?? null,
            value,
          ),
        );
      return before ? [[cellKey(rowId, field), before.event] as const] : [];
    }),
  );
  const renames = external
    ? () => []
    : await renamesSince(db, [...from.values()]);
  const named = (rowId: string, values: Readonly<Record<string, CellValue>>) =>
    Object.fromEntries(
      Object.entries(values).map(([field, value]) => {
        const event = from.get(cellKey(rowId, field));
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
  const there = limited.every(({ rowId, field }) =>
    from.has(cellKey(rowId, field)),
  );
  return {
    scope: there && limited.length > 0 ? scopeGivingBack(scope) : scope,
    updates: given.map((update) => ({
      ...update,
      values: named(update.rowId, update.values),
      ...(update.expected
        ? { expected: named(update.rowId, update.expected) }
        : {}),
    })),
  };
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
