/**
 * Undoes one call of the API or of an assistant, whole or not at all
 * (ADR 0255): the rows it changed take their values back, those it added go
 * to the trash, those it deleted come back. The trail says what the call
 * did, and the writes are the ordinary ones, with their checks.
 */
import {
  AppError,
  type CellValue,
  isWritableType,
  ownValue,
  readLongList,
  type RenamesSince,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { renamesSince } from "../data/option-renames.js";
import { type KeysHeld, readWrites, type TrailWrite } from "../data/rows.js";
import { assertFiles, pastCell } from "./revert-row.js";
import {
  holdsOneKey,
  restoreRows,
  type RowScope,
  type RowServiceDeps,
  type RowUpdate,
  scopeGivingBack,
  updateAndDeleteRows,
  writesOtherKey,
} from "./rows.js";

/** A row a call wrote, and what undoing the call made of it. */
export type Undone = {
  id: string;
  result: "changed_back" | "deleted" | "restored";
};

export async function undoWrite(
  deps: RowServiceDeps,
  scope: RowScope,
  input: { change: string; reason?: string | undefined },
): Promise<{
  records: Undone[];
  linksNotRestored: number;
  valuesCleared: number;
}> {
  // A client's rows are written in its own database, one by one: there is
  // no transaction to take back whole.
  if (scope.table.storage === "external") {
    throw new AppError("revert_unavailable", "a client's table");
  }
  const writes = await readWrites(deps.db, scope.table.id, {
    change: input.change,
    userId: scope.actorId,
  });
  if (writes.length === 0) {
    throw new AppError(
      "not_found",
      "no write of yours through the API has this change id in this table",
    );
  }
  if (writes.some(({ action }) => !UNDONE.has(action))) {
    throw new AppError(
      "revert_unavailable",
      "a step of a circuit is taken back by another step",
    );
  }
  const meta = {
    source: "revert",
    undoes: input.change,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  };
  const deleted = rowsOf(writes, "delete");
  if (deleted.length > 0) {
    // What else the deletion wrote is the links of other rows, which come
    // back with the rows.
    const back = await restoreRows(deps, scope, deleted, meta);
    return {
      records: back.ids.map((id) => ({ id, result: "restored" })),
      linksNotRestored: back.linksNotRestored,
      valuesCleared: back.valuesCleared,
    };
  }
  const added = rowsOf(writes, "insert");
  // One call is one transaction: no field changed in the middle of it.
  const event = writes[0]?.event ?? "";
  const renames = await renamesSince(deps.db, [event]);
  const updates = changesBack(scope, writes, new Set(added), (field) =>
    renames(event, field),
  );
  for (const { values } of updates) await assertFiles(deps.db, scope, values);
  const held = keysLeft(scope, writes, updates);
  await updateAndDeleteRows(
    deps,
    scopeGivingBack(scope),
    { updates, deletes: added, held },
    meta,
  );
  return {
    records: [
      ...added.map((id) => ({ id, result: "deleted" as const })),
      ...updates.map(({ rowId }) => ({
        id: rowId,
        result: "changed_back" as const,
      })),
    ],
    linksNotRestored: 0,
    valuesCleared: 0,
  };
}

/**
 * The change by which someone made these rows in one call, for the program
 * that asks again what that call answered. None on a client's table, nor
 * once the trail no longer holds it, or once a later write of the table has
 * its number (`CHANGE_ID`).
 */
export async function changeThatMade(
  db: Database,
  table: { id: string; storage: string },
  userId: string,
  rowIds: readonly string[],
): Promise<string | undefined> {
  const [first] = rowIds;
  if (first === undefined || table.storage === "external") return undefined;
  const made = await db
    .selectFrom("auditEvents as made")
    .select("made.xactId")
    .where("made.tableId", "=", table.id)
    .where("made.recordId", "=", first)
    .where("made.userId", "=", userId)
    .where("made.action", "=", "insert")
    .where("made.source", "=", "api")
    .where("made.writeOrder", "is not", null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("auditEvents as later")
            .select("later.id")
            .whereRef("later.tableId", "=", "made.tableId")
            .whereRef("later.xactId", "=", "made.xactId")
            .whereRef("later.writeOrder", ">", "made.writeOrder")
            .whereRef("later.occurredAt", "<>", "made.occurredAt"),
        ),
      ),
    )
    .executeTakeFirst();
  return made?.xactId ?? undefined;
}

const UNDONE = new Set(["insert", "update", "delete"]);

function rowsOf(writes: readonly TrailWrite[], action: string): string[] {
  return [
    ...new Set(
      writes.filter((write) => write.action === action).map(({ row }) => row),
    ),
  ];
}

/**
 * What puts the rows a call changed back as they were, the last changed
 * first: a value one row left to another goes back once the other has given
 * it up.
 */
function changesBack(
  scope: RowScope,
  writes: readonly TrailWrite[],
  added: ReadonlySet<string>,
  renamed: (field: string) => RenamesSince,
): RowUpdate[] {
  const rows = new Map<
    string,
    { before: Record<string, unknown>; after: Record<string, unknown> }
  >();
  for (const { row, before, after } of writes) {
    if (added.has(row)) continue;
    const seen = rows.get(row) ?? { before: {}, after: {} };
    // One call may write a row more than once: its values, then its links.
    rows.delete(row);
    rows.set(row, {
      before: { ...before, ...seen.before },
      after: { ...seen.after, ...after },
    });
  }
  return [...rows].reverse().flatMap(([rowId, { before, after }]) => {
    const back = rowBack(scope, before, after, renamed);
    return back ? [{ rowId, ...back }] : [];
  });
}

/** What changes one row back, or undefined when the call left it as it was. */
function rowBack(
  scope: RowScope,
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  renamed: (field: string) => RenamesSince,
): Omit<RowUpdate, "rowId"> | undefined {
  const values: Record<string, CellValue> = {};
  const expected: Record<string, CellValue> = {};
  const links: Array<NonNullable<RowUpdate["links"]>[number]> = [];
  for (const name of Object.keys(after)) {
    if (name === "id" || name.startsWith("tableurdb_")) continue;
    const was = ownValue(before, name) ?? null;
    const left = ownValue(after, name) ?? null;
    if (JSON.stringify(was) === JSON.stringify(left)) continue;
    const column = scope.engine.table.columns.find(
      (item) => item.name === name,
    );
    if (!column) {
      throw new AppError("revert_unavailable", "a field it wrote is gone");
    }
    if (column.relation) {
      if (holdsOneKey(column)) {
        links.push({ column: name, targetIds: idsOf(was) });
        expected[name] = idsOf(left);
        continue;
      }
      // What the call put in and took out, and no more: the links others
      // made since stay, and so do the rows they moved (`keysLeft`).
      const [had, has] = [linksIn(was), linksIn(left)];
      links.push({
        column: name,
        add: had.filter((id) => !has.includes(id)),
        remove: has.filter((id) => !had.includes(id)),
      });
      continue;
    }
    if (!isWritableType(column.fieldType)) continue;
    values[name] = pastCell(column, was, renamed(name));
    expected[name] = pastCell(column, left, renamed(name));
  }
  if (Object.keys(values).length + links.length === 0) return undefined;
  return { values, links, expected };
}

/**
 * Where the call left the linked rows an undo takes back into a list. A row
 * is in one list at most: it is in the one that gained it, or in none.
 */
function keysLeft(
  scope: RowScope,
  writes: readonly TrailWrite[],
  updates: readonly RowUpdate[],
): KeysHeld[] {
  return scope.engine.table.columns.flatMap((column): KeysHeld[] => {
    if (!writesOtherKey(column)) return [];
    const taken = updates.flatMap(({ links }) =>
      (links ?? []).flatMap((link) =>
        link.column === column.name && "add" in link ? link.add : [],
      ),
    );
    if (taken.length === 0) return [];
    const gained = new Map<string, string>();
    for (const { row, before, after } of writes) {
      const had = new Set(linksIn(ownValue(before ?? {}, column.name)));
      for (const id of linksIn(ownValue(after ?? {}, column.name))) {
        if (!had.has(id)) gained.set(id, row);
      }
    }
    const keys = new Map(taken.map((id) => [id, gained.get(id) ?? null]));
    return [{ column, keys }];
  });
}

function idsOf(value: unknown): string[] {
  if (typeof value === "string" && value !== "") return [value];
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : [];
}

/**
 * The links a side of a change names: its whole list, or what a long list's
 * change took out of it or put in it (`linkChange`).
 */
function linksIn(value: unknown): string[] {
  if (typeof value !== "string") return idsOf(value);
  const long = readLongList(JSON.parse(value) as unknown);
  if (!long) throw new AppError("revert_unavailable");
  return [...long.removed, ...long.added];
}
