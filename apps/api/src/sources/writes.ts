/**
 * Writes to a client's tables (ADRs 0006, 0007). An administrator enables
 * them per table: editing, adding, and deleting apart.
 *
 * A change is compared, not imposed: the rows are locked in the client's
 * database, read again, and each value the person changes must still be
 * the one they saw. Otherwise nothing is written and they are told.
 *
 * No transaction spans TableurDB's database and the client's, so every
 * write is recorded in three steps: its intent, committed before the
 * client's transaction commits; `applied` once it committed; `confirmed`
 * once the row read again shows it. A job settles what a crash left open
 * by reading the row again.
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  AppError,
  assertCellValue,
  instantDigitsOf,
  isRowKey,
  rowError,
  rowHidden,
  buildExternalDelete,
  buildExternalInsert,
  buildExternalLock,
  buildFormerKeys,
  buildExternalUpdate,
  buildInsertedId,
  buildReadRows,
  buildSideDelete,
  buildSideEnsure,
  buildSideLock,
  buildSideUpsert,
  buildExactValues,
  buildUntakenColumns,
  buildTriggerCheck,
  buildWatchMarks,
  type CellValue,
  eachRecord,
  FIELD_SQL,
  givenBack,
  givingBack,
  type EngineCatalog,
  type EngineColumn,
  type EngineTable,
  type ExternalValue,
  MAX_READ_LIMIT,
  purgeCutoff,
  refusedAt,
  type RowEvent,
  sameCell,
  sameFieldValue,
  type StoredColumn,
  type WatchColumn,
  ownValue,
} from "@tableurdb/core";
import type { Database, DB } from "@tableurdb/db";
import { sql, type ControlledTransaction } from "kysely";
import type { CatalogRows, TableRow } from "../data/engine.js";
import {
  addJob,
  queueSummaryEvent,
  type SummaryEvent,
  TASKS,
} from "../queue/jobs.js";
import {
  assertRowsStayInRule,
  changedField,
  hasRules,
  readByIds,
} from "../data/rows.js";
import { chunks } from "../chunks.js";
import { lostToCodePage } from "./kept-text.js";
import { rowsWithin, type ReadBudget } from "../read-budget.js";
import { HISTORY_PAGE } from "../trail-cursor.js";
import {
  enrichmentRow,
  forgetEnrichmentValues,
  loadEnrichmentValues,
  lockEnrichmentValues,
  upsertEnrichmentValues,
} from "./enrichment-values.js";
import { engineGivingBack, loadEngine } from "../data/engine.js";
import { rowFingerprint, storedNames } from "./row-fingerprint.js";
import {
  sourcePools,
  wasRolledBack,
  type Change,
  type Run,
  type Statement,
  type WriteBody,
} from "./pools.js";
import { watchForWrites } from "./watch.js";
import { beginAnew, type Arriving } from "./kept-rows.js";
import { holdKey, keyStands } from "./row-key.js";
import { assertWritable, forgetStatuses } from "./statuses.js";
import { changedColumns } from "../queue/row-events.js";
import { readSettings } from "../settings.js";

export type ExternalWriteContext = {
  userId: string;
  table: TableRow;
  /** The table as the writer reads it: their field and row rules apply. */
  engine: EngineCatalog;
  catalog: CatalogRows;
  reason: string | null;
  source: string;
  depth: number;
  /**
   * One event for the whole operation, such as an import, instead of one
   * per row: each batch brings its count up to date.
   */
  summary?: SummaryEvent;
  /**
   * Called in the client's transaction once its rows are added, just
   * before it commits, with the writes the trail holds for them: what the
   * caller notes then, it can settle later by `writesOutcome` (ADR 0236).
   * A refusal here takes the rows back.
   */
  committing?: (
    writeIds: readonly string[],
    rowIds: readonly string[],
  ) => Promise<void>;
  /** New rows are checked up to the client's database, which is not asked. */
  trial?: boolean;
};

type ExternalUpdate = {
  rowId: string;
  values: Readonly<Record<string, CellValue>>;
  /** What the person saw in each field they change; compared under lock. */
  expected?: Readonly<Record<string, CellValue>> | undefined;
};

type Action = "insert" | "update" | "delete";

/** Rows locked and read at a time. */
const CHUNK = 100;

/** A synced table is a copy (ADR 0034): it is changed in its source. */
function assertLive(context: ExternalWriteContext): void {
  if (context.engine.table.external?.synced) {
    throw new AppError("external_table_synced");
  }
}

/** Refuses what the administrator did not enable on this table. */
function assertEnabled(context: ExternalWriteContext, action: Action): string {
  const { table } = context;
  if (table.storage !== "external" || !table.sourceId) {
    throw new AppError("internal_error", "native table");
  }
  assertLive(context);
  if ((table.externalKey ?? []).length === 0) {
    throw new AppError("external_table_no_key");
  }
  const enabled =
    action === "update"
      ? table.externalUpdate
      : action === "insert"
        ? table.externalInsert
        : table.externalDelete;
  if (!enabled) {
    throw new AppError(
      action === "update"
        ? "external_table_read_only"
        : action === "insert"
          ? "external_insert_off"
          : "external_delete_off",
    );
  }
  return table.sourceId;
}

/**
 * A write of TableurDB's own fields only (ADR 0032): the client's table is
 * not changed, so its switches do not apply; a row still needs a key.
 */
function assertSideWrite(context: ExternalWriteContext): string {
  const { table } = context;
  if (table.storage !== "external" || !table.sourceId) {
    throw new AppError("internal_error", "native table");
  }
  assertLive(context);
  if ((table.externalKey ?? []).length === 0) {
    throw new AppError("external_table_no_key");
  }
  return table.sourceId;
}

/** A row's values for the client's table, and for the side table. */
function splitSide(values: readonly ExternalValue[]): {
  own: ExternalValue[];
  side: ExternalValue[];
  controlPlane: ExternalValue[];
} {
  return {
    own: values.filter(
      (item) =>
        !item.column.physical.side && !item.column.physical.controlPlane,
    ),
    side: values.filter((item) => item.column.physical.side === true),
    controlPlane: values.filter(
      (item) => item.column.physical.controlPlane === true,
    ),
  };
}

/**
 * The client columns behind `names`, each one TableurDB writes back
 * exactly, and for a change one the account may update. A link writes the
 * client's own foreign key.
 */
function storedColumns(
  context: ExternalWriteContext,
  names: Iterable<string>,
  action: "insert" | "update",
): Map<string, StoredColumn> {
  const found = new Map<string, StoredColumn>();
  for (const name of names) {
    const column = context.engine.table.columns.find(
      (item) => item.name === name,
    );
    if (!column) throw new AppError("unknown_column", name);
    const row = context.catalog.columns.find((item) => item.id === column.id);
    const forward =
      column.relation?.kind === "one_to_many" &&
      column.relation.direction === "forward";
    const allowed =
      action === "insert" ? row?.externalInsertable : row?.externalWritable;
    if (!column.physical || !allowed) {
      throw new AppError("column_is_read_only", column.label);
    }
    if (column.relation && !forward) {
      throw new AppError("column_is_read_only", column.label);
    }
    found.set(name, { ...column, physical: column.physical });
  }
  return found;
}

/** A text in a field of texts: there already, it goes back whatever it is. */
function isTextOf(column: EngineColumn, value: unknown): value is string {
  return (
    typeof value === "string" && FIELD_SQL[column.fieldType].holds === "text"
  );
}

/** Whether a field takes back the value it was read with. */
function takesBack(
  table: EngineTable,
  column: StoredColumn,
  value: unknown,
): boolean {
  if (value === null || column.relation || isTextOf(column, value)) return true;
  const instantDigits = instantDigitsOf(
    column.physical,
    table.external?.dialect,
  );
  try {
    assertCellValue({ ...givingBack(column), instantDigits }, value);
    return true;
  } catch (error) {
    if (error instanceof AppError) return false;
    throw error;
  }
}

function externalValues(
  table: EngineTable,
  columns: ReadonlyMap<string, StoredColumn>,
  values: Readonly<Record<string, CellValue>>,
): ExternalValue[] {
  const dialect = table.external?.dialect;
  return Object.entries(values).map(([name, value]) => {
    const column = columns.get(name);
    if (!column) throw new AppError("unknown_column", name);
    if (!column.relation) {
      if (!(column.givesBack && isTextOf(column, value))) {
        assertCellValue(
          {
            ...column,
            instantDigits: instantDigitsOf(column.physical, dialect),
          },
          value,
        );
      }
      return { column, value };
    }
    return { column, value: oneLink(value) };
  });
}

/**
 * The target a client's foreign key holds: one id, as a link cell or a
 * list of ids gives it (a new row, a duplicate, a paste), or none.
 */
export function oneLink(value: CellValue): CellValue {
  if (!Array.isArray(value)) return value;
  if (value.length > 1) throw new AppError("invalid_relation");
  const [first] = value as unknown[];
  if (first === undefined) return null;
  if (typeof first === "string") return first;
  if (first && typeof first === "object" && "id" in first) {
    return String(first.id);
  }
  throw new AppError("invalid_relation");
}

/** The fields of rows read under lock, by id. */
async function readRows(
  context: Pick<ExternalWriteContext, "engine">,
  run: Run,
  ids: readonly string[],
  fields: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
  const found = new Map<string, Record<string, unknown>>();
  for (const chunk of chunks(ids, CHUNK)) {
    const rows = await run(
      buildReadRows(context.engine, {
        rowIds: chunk,
        fields,
        limit: Math.min(chunk.length, MAX_READ_LIMIT),
        timeZone: "UTC",
      }),
    );
    for (const row of rows) found.set(String(row.id), row);
  }
  return found;
}

function pick(
  row: Record<string, unknown> | undefined,
  names: readonly string[],
): Record<string, unknown> | null {
  if (!row) return null;
  return Object.fromEntries(
    names.map((name) => [name, ownValue(row, name) ?? null]),
  );
}

/**
 * A link's value is the target's key, of a cell as it is read or of a list
 * of ids as a page sends it; anything else is the cell.
 */
function linkKey(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const [first] = value as unknown[];
  if (first === null || typeof first !== "object") return first ?? null;
  return "id" in first ? first.id : null;
}

function fieldTypeOf(
  context: ExternalWriteContext,
  name: string,
): string | undefined {
  return context.engine.table.columns.find((column) => column.name === name)
    ?.fieldType;
}

/** The fields whose text a client column may keep in another code page. */
const CODE_PAGE_FIELDS: ReadonlySet<string> = new Set([
  "text",
  "long_text",
  "email",
  "url",
  "phone",
  "single_select",
]);

/**
 * Refuses a write whose text the column kept with characters replaced: its
 * engine says nothing of it. Thrown in the write's transaction, it undoes it.
 */
function assertTextKept(
  context: ExternalWriteContext,
  written: ReadonlyArray<{
    rowId: string;
    values: Readonly<Record<string, CellValue>>;
    place: number | undefined;
  }>,
  read: ReadonlyMap<string, Record<string, unknown>>,
): void {
  for (const { rowId, values, place } of written) {
    const row = read.get(rowId);
    if (!row) continue;
    for (const [name, value] of Object.entries(values)) {
      if (typeof value !== "string") continue;
      if (!CODE_PAGE_FIELDS.has(fieldTypeOf(context, name) ?? "")) continue;
      if (lostToCodePage(value, ownValue(row, name))) {
        throw refusedAt(
          "source_value_unrepresentable",
          place,
          labelOf(context, name),
        );
      }
    }
  }
}

function labelOf(context: ExternalWriteContext, name: string): string {
  return (
    context.engine.table.columns.find((column) => column.name === name)
      ?.label ?? name
  );
}

/**
 * A client's error names its own column: tell the person the field's
 * label instead.
 */
function withLabel(context: ExternalWriteContext, error: unknown): unknown {
  if (!(error instanceof AppError) || !error.detail) return error;
  const column = context.engine.table.columns.find(
    (item) => item.physical?.name === error.detail,
  );
  if (!column || column.label === error.detail) return error;
  const named = new AppError(error.code, column.label, { cause: error });
  named.record = error.record;
  return named;
}

/** The record a write is at, by its place in the batch it was given. */
type At = { record?: number | undefined };

/** What a client's database refuses of one row, not of the whole write. */
const ROW_REFUSED =
  /^source_(value_|row_busy|row_key_unknown|write_(refused|ignored))/;

/** Writes one statement or more for each record, and says which it is at. */
async function eachWritten<Item>(
  at: At,
  items: Iterable<Item>,
  placeOf: (item: Item, index: number) => number | undefined,
  write: (item: Item, index: number) => Promise<void>,
): Promise<void> {
  let index = 0;
  for (const item of items) {
    at.record = placeOf(item, index);
    await write(item, index);
    index += 1;
  }
  // What comes after is asked for all of them at once.
  at.record = undefined;
}

type Intent = {
  id: string;
  rowId: string | null;
  action: Action;
  oldValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
  /** The delete this insert puts back, from the row trash. */
  restores?: string;
};

/**
 * Step one: the intent, committed before the client's transaction is. A table
 * that takes another key waits for the writes recorded before, which keep
 * what they have to under the one they were read by; none is recorded after.
 */
async function recordIntents(
  db: Database,
  context: ExternalWriteContext,
  sourceId: string,
  intents: readonly Intent[],
): Promise<void> {
  const { table } = context.engine;
  await db.transaction().execute(async (tx) => {
    await holdKey(tx, table.id, table.external?.key);
    for (const chunk of chunks(intents, CHUNK)) {
      await tx
        .insertInto("externalWrites")
        .values(
          chunk.map((intent) => ({
            id: intent.id,
            userId: context.userId,
            tableId: table.id,
            sourceId,
            rowId: intent.rowId,
            action: intent.action,
            oldValue: intent.oldValue,
            newValue: intent.newValue,
            reason: context.reason,
            source: context.source,
            restores: intent.restores ?? null,
          })),
        )
        .execute();
    }
  });
}

type Step = "applied" | "confirmed" | "abandoned" | "unverified";

/**
 * What became of writes made in one transaction of the client's database,
 * as their trail says: `kept` once one of them is applied, `undone` once
 * one is abandoned, and `unknown` while nothing says, which is the case of
 * a transaction that stopped as it committed.
 */
export async function writesOutcome(
  db: Database,
  writeIds: readonly string[],
): Promise<"kept" | "undone" | "unknown"> {
  const steps = new Set<string>();
  for (const chunk of chunks(writeIds, CHUNK)) {
    const rows = await db
      .selectFrom("externalWriteSteps")
      .select("step")
      .distinct()
      .where("writeId", "in", chunk)
      .execute();
    for (const row of rows) steps.add(row.step);
  }
  if (steps.has("applied") || steps.has("confirmed")) return "kept";
  return steps.has("abandoned") ? "undone" : "unknown";
}

/** Records steps; a step already recorded stays as it was. */
async function recordSteps(
  db: Pick<Database, "insertInto">,
  steps: ReadonlyArray<{ writeId: string; step: Step; detail: unknown }>,
): Promise<void> {
  for (const chunk of chunks(steps, CHUNK)) {
    await db
      .insertInto("externalWriteSteps")
      .values(
        chunk.map((item) => ({
          writeId: item.writeId,
          step: item.step,
          detail: item.detail ?? null,
        })),
      )
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }
}

/** When the job reads applied rows again: soon after the write. */
const CONFIRM_AFTER_MS = 2_000;

/**
 * Step two, once the client's transaction committed: `applied` with the
 * row as the write's transaction read it back, the row events webhooks and
 * automations wait for, and the job that confirms it. One transaction:
 * the events go out if and only if the write is recorded as applied.
 */
async function recordApplied(
  db: Database,
  context: ExternalWriteContext,
  applied: ReadonlyArray<{
    intent: Intent;
    rowId: string;
    row: Record<string, unknown> | null;
    columns?: readonly string[];
    /** The watched column's value the write left (`readMarks`). */
    mark?: string | undefined;
    /** The fingerprint of the whole row the write left (`wholeOf`). */
    whole?: string | undefined;
    beside?: HeldBeside;
  }>,
): Promise<void> {
  if (applied.length === 0) return;
  const at = new Date().toISOString();
  const key = context.engine.table.external?.key;
  await db.transaction().execute(async (tx) => {
    await recordSteps(
      tx,
      applied.map((item) => ({
        writeId: item.intent.id,
        step: "applied" as const,
        detail: {
          rowId: item.rowId,
          row: item.row,
          ...(item.mark === undefined ? {} : { mark: item.mark }),
          ...(item.whole === undefined ? {} : { whole: item.whole }),
          ...(item.beside?.exact ? { exact: item.beside.exact } : {}),
          ...(item.beside?.unheld?.length
            ? { unheld: item.beside.unheld }
            : {}),
        },
      })),
    );
    if (context.summary) {
      await queueSummaryEvent(tx, context.summary);
    }
    // A write that left every field as it was is no event, as on a table
    // TableurDB keeps (`transactionEvents`).
    const told = context.summary
      ? []
      : applied.filter(
          (item) =>
            item.intent.action !== "update" || item.columns?.length !== 0,
        );
    const events = told.map((item): RowEvent => ({
      tableId: context.table.id,
      event: item.intent.action,
      rowId: item.rowId,
      key,
      ...(item.columns ? { columns: item.columns.slice(0, 500) } : {}),
      actorId: context.userId,
      source: context.source.slice(0, 100),
      ...(context.depth > 0 ? { depth: context.depth } : {}),
      at,
    }));
    if (events.length > 0) await addJob(tx, TASKS.rowEvents, { events });
    await addJob(
      tx,
      TASKS.externalSettle,
      {},
      {
        runAt: new Date(Date.now() + CONFIRM_AFTER_MS),
        jobKey: "external_settle",
        jobKeyMode: "preserve_run_at",
      },
    );
  });
}

/**
 * Runs a statement that must change the row it names. A client's rule or
 * trigger that keeps the row as it was (an `UPDATE 0`, a trigger that
 * returns NULL) refuses the write: read again, the row as it stayed would
 * be taken for the write done, and confirmed.
 */
async function changeRow(
  change: Change,
  statement: Statement,
): ReturnType<Change> {
  const done = await change(statement);
  if (done.affected === 0) throw new AppError("source_write_ignored");
  return done;
}

/**
 * Refuses a write a trigger set aside while its engine counted it as done
 * (`buildTriggerCheck`). `kept` says whether a row reads as it was before.
 */
async function assertNotSetAside(
  run: Run,
  table: EngineTable,
  action: "insert" | "update" | "delete",
  kept: () => boolean | Promise<boolean>,
): Promise<void> {
  const check = buildTriggerCheck(table, action);
  if (!check || !(await kept())) return;
  const [triggers] = await run(check);
  if (Number(triggers?.found ?? 0) > 0) {
    throw new AppError("source_write_ignored");
  }
}

/**
 * The table as its writes are built, and the column a check of it reads
 * (ADR 0031): TableurDB's own changes are known for its own there.
 */
async function writeTarget(
  db: Database,
  context: ExternalWriteContext,
): Promise<{ table: EngineTable; watched: WatchColumn | null }> {
  const { column, tracked } = await watchForWrites(db, context.engine);
  const table = context.engine.table;
  return {
    table:
      tracked && table.external
        ? { ...table, external: { ...table.external, tracked: true } }
        : table,
    watched: column,
  };
}

/**
 * The watched column's value on rows just written, read before the write
 * commits: a check that finds that value later knows the change for this
 * write, and one that finds another for a change made after it.
 */
async function readMarks(
  run: Run,
  table: EngineTable,
  watched: WatchColumn | null,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const marks = new Map<string, string>();
  if (!watched) return marks;
  for (const chunk of chunks(ids, CHUNK)) {
    for (const row of await run(buildWatchMarks(table, watched, chunk))) {
      marks.set(String(row.id), String(row.m));
    }
  }
  return marks;
}

/**
 * Runs a write in the client's database, and settles its intents when it
 * failed: `abandoned` when the client rolled it back. A failure while it
 * committed leaves them open: only reading the rows again can tell.
 */
async function written<T>(
  db: Database,
  context: ExternalWriteContext,
  sourceId: string,
  intents: Intent[],
  at: At,
  body: WriteBody<T>,
): Promise<T> {
  try {
    return await sourcePools().write(sourceId, body);
  } catch (error) {
    if (error instanceof AppError && ROW_REFUSED.test(error.code)) {
      error.record ??= at.record;
    }
    if (wasRolledBack(error) && intents.length > 0) {
      // Recorded intents only; when this fails too, the job settles them.
      await recordSteps(
        db,
        intents.map((intent) => ({
          writeId: intent.id,
          step: "abandoned" as const,
          detail: {
            error: error instanceof AppError ? error.code : "internal_error",
          },
        })),
      ).catch(() => undefined);
    }
    throw withLabel(context, error);
  }
}

/**
 * Runs a write to a client's rows that also changes what TableurDB keeps
 * for them. None of TableurDB's connections waits on the client's database
 * (ADR 0182): `held.tx` is opened by the write once the client's part is
 * done, just before it commits, to lock the kept values, and is committed
 * after what `body` then does with it.
 */
async function withHeld<T>(
  db: Database,
  body: (held: { tx?: ControlledTransaction<DB> }) => Promise<T>,
): Promise<T> {
  const held: { tx?: ControlledTransaction<DB> } = {};
  try {
    const result = await body(held);
    await held.tx?.commit().execute();
    delete held.tx;
    return result;
  } finally {
    await held.tx
      ?.rollback()
      .execute()
      .catch(() => undefined);
  }
}

/**
 * A kept value this write changes or takes away, which another write
 * changed since it was read, refuses the write: the person did not see it,
 * and the trail would say it held what it no longer did.
 */
function assertKeptAsSeen(
  context: ExternalWriteContext,
  rows: ReadonlyArray<{
    rowId: string;
    columns: ReadonlyArray<{ id: string; name: string }>;
  }>,
  seen: ReadonlyMap<string, Record<string, unknown>>,
  locked: ReadonlyMap<string, Record<string, unknown>>,
  places: ReadonlyMap<string, number>,
): void {
  for (const { rowId, columns } of rows) {
    for (const column of columns) {
      const before = seen.get(rowId)?.[column.id] ?? null;
      const now = locked.get(rowId)?.[column.id] ?? null;
      if (!isDeepStrictEqual(before, now)) {
        throw refusedAt(
          "source_conflict",
          places.get(rowId),
          labelOf(context, column.name),
        );
      }
    }
  }
}

/**
 * Updates without the key of their rows, where they give it: an import by key
 * and a program that sends a record whole name it, and change nothing of it.
 * Another key is refused: all that is kept for a row is kept under its own,
 * here and wherever else the client's table is shown, and the rows that the
 * client's database leads to it may go by it too.
 */
async function withoutKey(
  db: Database,
  context: ExternalWriteContext,
  updates: readonly ExternalUpdate[],
): Promise<readonly ExternalUpdate[]> {
  const { table } = context.engine;
  const key = table.columns.filter(
    (column) =>
      isRowKey(table, column) &&
      updates.some(({ values }) => Object.hasOwn(values, column.name)),
  );
  if (key.length === 0) return updates;
  const names = key.map((column) => column.name);
  const ids = rowsGiven(updates);
  const rows = new Map(
    (await readByIds(db, context.engine, ids, "UTC", names)).map((row) => [
      row.id,
      row,
    ]),
  );
  return eachRecord(updates, (update) => {
    if (Object.keys(update.values).length === 0) return update;
    const row = rows.get(update.rowId);
    if (!row) throw new AppError("source_row_missing");
    assertKeyKept(table, row, update.values);
    const values = Object.fromEntries(
      Object.entries(update.values).filter(([name]) => !names.includes(name)),
    );
    return { ...update, values };
  });
}

/** The rows that updates give a value, each once. */
function rowsGiven(updates: readonly ExternalUpdate[]): string[] {
  return [
    ...new Set(
      updates
        .filter(({ values }) => Object.keys(values).length > 0)
        .map(({ rowId }) => rowId),
    ),
  ];
}

/**
 * Refuses values that would give a client's row another key than its own.
 * Spaces around one make no other: a column of a fixed length adds them, and
 * an import finds its rows without.
 */
export function assertKeyKept(
  table: EngineTable,
  row: Record<string, unknown>,
  values: Readonly<Record<string, unknown>>,
): void {
  for (const column of table.columns) {
    const { name, label, fieldType, relation } = column;
    if (!isRowKey(table, column) || !Object.hasOwn(values, name)) continue;
    const [held, given] = [ownValue(row, name), ownValue(values, name)].map(
      (value) => (typeof value === "string" ? value.trim() : value),
    );
    const same = relation
      ? sameCell(linkKey(held), linkKey(given))
      : sameFieldValue(fieldType, held, given);
    if (!same) throw new AppError("column_is_read_only", label);
  }
}

/**
 * Whether a write keeps the whole of each row it leaves, as a fingerprint:
 * where the row can be taken back, to tell it from one that another program
 * has worked on since. Nobody takes back an import by its rows, nor what
 * someone under a rule wrote.
 */
function keepsWhole(context: ExternalWriteContext): boolean {
  const { table, engine, summary } = context;
  return (
    table.externalInsert &&
    table.externalDelete &&
    summary === undefined &&
    !hasRules(engine)
  );
}

/** Changes cells of rows, each compared with what the person saw. */
export async function updateExternalRows(
  db: Database,
  context: ExternalWriteContext,
  updates: readonly ExternalUpdate[],
): Promise<string[]> {
  const given = rowsGiven(updates);
  // One change per row: several for the same row merge, in order.
  const merged = new Map<string, ExternalUpdate>();
  const places = new Map<string, number>();
  const unkeyed = await withoutKey(db, context, updates);
  for (const [place, update] of unkeyed.entries()) {
    if (Object.keys(update.values).length === 0) continue;
    places.set(update.rowId, place);
    const before = merged.get(update.rowId);
    merged.set(update.rowId, {
      rowId: update.rowId,
      values: { ...before?.values, ...update.values },
      expected: { ...update.expected, ...before?.expected },
    });
  }
  const work = [...merged.values()];
  if (work.length === 0) return given;
  const ids = work.map((update) => update.rowId);
  const fields = [
    ...new Set(work.flatMap((update) => Object.keys(update.values))),
  ];
  // Only TableurDB's own fields: the client's table is not written, its
  // side rows are locked instead. Otherwise the table's switch comes
  // first: it is what an administrator can change.
  const enrichmentOnly = fields.every((name) => {
    const physical = context.engine.table.columns.find(
      (column) => column.name === name,
    )?.physical;
    return physical?.controlPlane === true;
  });
  const sideOnly = fields.every((name) => {
    const physical = context.engine.table.columns.find(
      (column) => column.name === name,
    )?.physical;
    return physical?.side === true || physical?.controlPlane === true;
  });
  const sourceId = sideOnly
    ? assertSideWrite(context)
    : assertEnabled(context, "update");
  const columns = storedColumns(context, fields, "update");
  const { table, watched } = await writeTarget(db, context);
  // A row whose state does not let these fields change is refused before
  // anything (ADR 0137).
  await assertWritable(db, context.table.id, ids, { fields }, places);

  const patches = work.map((update) => {
    const { own, side, controlPlane } = splitSide(
      externalValues(table, columns, update.values),
    );
    return { update, own, side, controlPlane };
  });
  // Fields kept in TableurDB's database (ADR 0046) are compared and written
  // under a lock of their rows there, held across the client's write.
  const keptIds = patches
    .filter((patch) => patch.controlPlane.length > 0)
    .map((patch) => patch.update.rowId);
  const keptNames = new Set(
    patches.flatMap((patch) =>
      patch.controlPlane.map((item) => item.column.name),
    ),
  );

  if (enrichmentOnly) {
    // The client's rows must exist; their own table is not touched.
    const present = new Set(
      (await readByIds(db, context.engine, ids, "UTC", [])).map(
        (row) => row.id,
      ),
    );
    const missing = ids.find((id) => !present.has(id));
    if (missing !== undefined) {
      throw refusedAt("source_row_missing", places.get(missing));
    }
  }
  const statements = patches.map(({ update, own, side }) => ({
    update,
    own: own.length > 0 ? buildExternalUpdate(table, update.rowId, own) : null,
    side: side.length > 0 ? buildSideUpsert(table, update.rowId, side) : null,
  }));
  /** Whether a row holds a value in a field, a link by its key. */
  const sameIn = (
    name: string,
    row: Record<string, unknown> | undefined,
    value: unknown,
  ): boolean =>
    columns.get(name)?.relation
      ? sameCell(linkKey(ownValue(row, name)), linkKey(value))
      : sameFieldValue(fieldTypeOf(context, name), ownValue(row, name), value);
  const intents: Intent[] = [];
  const whole = !sideOnly && keepsWhole(context);
  const readBack = whole
    ? [...new Set([...fields, ...storedNames(context.engine.table)])]
    : fields;
  let marks: ReadonlyMap<string, string> = new Map();
  // Compares what the person saw, records the intents, then fences
  // against a lock that committed meanwhile (ADR 0033).
  const plan = async (
    kept: ReadonlyMap<string, Record<string, unknown>>,
    current: ReadonlyMap<string, Record<string, unknown>>,
  ) => {
    const keptRow = (rowId: string) =>
      enrichmentRow(kept.get(rowId), table.columns, keptNames);
    for (const { update } of statements) {
      const row = { ...current.get(update.rowId), ...keptRow(update.rowId) };
      // A checkbox over another code shows no state to change from.
      for (const name of Object.keys(update.values)) {
        if (
          fieldTypeOf(context, name) === "boolean" &&
          rowError(row, name) !== null
        ) {
          throw refusedAt(
            "source_flag_holds_code",
            places.get(update.rowId),
            labelOf(context, name),
          );
        }
      }
      for (const [name, value] of Object.entries(update.expected ?? {})) {
        if (!Object.hasOwn(update.values, name)) continue;
        if (!sameIn(name, row, value)) {
          throw refusedAt(
            "source_conflict",
            places.get(update.rowId),
            labelOf(context, name),
          );
        }
      }
    }
    const planned = statements.map(({ update }): Intent => ({
      id: randomUUID(),
      rowId: update.rowId,
      action: "update",
      oldValue: pick(
        { ...current.get(update.rowId), ...keptRow(update.rowId) },
        Object.keys(update.values),
      ),
      newValue: { ...update.values },
    }));
    await recordIntents(db, context, sourceId, planned);
    intents.push(...planned);
    // Again once the intents are recorded: a step into a sealed state that
    // committed since refuses the write, and one that did not waits for it.
    await assertWritable(db, context.table.id, ids, { fields }, places);
  };
  // TableurDB's own values, written once the client's part committed.
  const writeKept = async (tx: Database) => {
    for (const { update, controlPlane } of patches) {
      if (controlPlane.length === 0) continue;
      await upsertEnrichmentValues(tx, {
        tableId: context.table.id,
        rowId: update.rowId,
        userId: context.userId,
        patch: Object.fromEntries(
          controlPlane.map((item) => [item.column.id, item.value]),
        ),
      });
    }
  };
  let stored: ReadonlyMap<string, Record<string, unknown>>;
  if (enrichmentOnly) {
    // Nothing waits on the client: locked, compared and written here.
    stored = await db.transaction().execute(async (tx) => {
      await plan(
        await lockEnrichmentValues(tx, context.table.id, keptIds),
        new Map(),
      );
      await writeKept(tx);
      return new Map();
    });
  } else {
    // The kept values are read once the client's rows are locked, and
    // locked only when the client's part is done. One that another write
    // changed in between refuses this one.
    stored = await withHeld(db, async (held) => {
      const at: At = {};
      const after = await written(
        db,
        context,
        sourceId,
        intents,
        at,
        async (run, change) => {
          for (const chunk of chunks(ids, CHUNK)) {
            if (sideOnly) {
              const ensure = buildSideEnsure(table, chunk);
              if (ensure) await change(ensure);
              await run(buildSideLock(table, chunk));
            } else {
              await run(buildExternalLock(table, chunk));
            }
          }
          const current = await readRows(context, run, ids, fields);
          for (const { update } of statements) {
            if (!current.get(update.rowId)) {
              throw refusedAt("source_row_missing", places.get(update.rowId));
            }
          }
          const seen = await loadEnrichmentValues(
            db,
            context.table.id,
            keptIds,
          );
          await plan(seen, current);
          await eachWritten(
            at,
            statements,
            ({ update }) => places.get(update.rowId),
            async ({ own, side }) => {
              if (own) await changeRow(change, own);
              if (side) await change(side);
            },
          );
          await assertRowsStayInRule(run, context.engine, ids, fields);
          if (!sideOnly) marks = await readMarks(run, table, watched, ids);
          const read = await readRows(context, run, ids, readBack);
          // The client's own rules may make the key of what the row holds.
          const rekeyed = ids.find((id) => !read.has(id));
          if (rekeyed !== undefined) {
            throw refusedAt("source_key_changed", places.get(rekeyed));
          }
          // A row that reads as it did, though it was asked otherwise.
          await assertNotSetAside(run, table, "update", () =>
            patches.some(({ update: { rowId, values }, own }) => {
              const [before, after] = [current.get(rowId), read.get(rowId)];
              const names = own.map((item) => item.column.name);
              return (
                names.some((name) => !sameIn(name, before, values[name])) &&
                names.every((name) =>
                  sameIn(name, after, ownValue(before, name) ?? null),
                )
              );
            }),
          );
          assertTextKept(
            context,
            statements.map(({ update: { rowId, values } }) => ({
              rowId,
              values,
              place: places.get(rowId),
            })),
            read,
          );
          if (keptIds.length > 0) {
            held.tx = await db.startTransaction().execute();
            assertKeptAsSeen(
              context,
              patches.map(({ update, controlPlane }) => ({
                rowId: update.rowId,
                columns: controlPlane.map((item) => item.column),
              })),
              seen,
              await lockEnrichmentValues(held.tx, context.table.id, keptIds),
              places,
            );
          }
          return read;
        },
      );
      if (held.tx) await writeKept(held.tx);
      return after;
    });
  }
  const keptAfter = await loadEnrichmentValues(db, context.table.id, keptIds);
  await recordApplied(
    db,
    context,
    intents.map((intent) => {
      const rowId = intent.rowId ?? "";
      const row = pick(
        {
          ...stored.get(rowId),
          ...enrichmentRow(keptAfter.get(rowId), table.columns, keptNames),
        },
        Object.keys(intent.newValue ?? {}),
      );
      return {
        intent,
        rowId,
        row,
        columns: changedColumns(intent.oldValue, row),
        mark: marks.get(rowId),
        whole: whole
          ? rowFingerprint(context.engine.table, stored.get(rowId))
          : undefined,
      };
    }),
  );
  return given;
}

/** The fields TableurDB keeps for a client's table (ADR 0046). */
function keptColumns(
  context: Pick<ExternalWriteContext, "engine">,
): readonly EngineColumn[] {
  return context.engine.table.columns.filter(
    (column) => column.physical?.controlPlane,
  );
}

/**
 * Rows as a client's query gave them, with what TableurDB keeps of `fields`
 * beside them (ADR 0046), which that query reads as empty.
 */
function withKept(
  context: Pick<ExternalWriteContext, "engine">,
  rows: ReadonlyMap<string, Record<string, unknown>>,
  bags: ReadonlyMap<string, Record<string, unknown>>,
  fields: readonly string[],
): Map<string, Record<string, unknown>> {
  const kept = keptColumns(context);
  const names = new Set(fields);
  return new Map(
    [...rows].map(([id, row]) => [
      id,
      { ...row, ...enrichmentRow(bags.get(id), kept, names) },
    ]),
  );
}

/**
 * The same client's table as other bases show it, with what these rows are
 * called there: by another key, where one has yet to follow the client's.
 */
async function shownElsewhere(
  db: Database,
  run: Run,
  table: EngineTable,
  rowIds: readonly string[],
): Promise<Array<{ table: EngineTable; called: ReadonlyMap<string, string> }>> {
  const { external } = table;
  if (!external) return [];
  const others = await db
    .selectFrom("dataTables as o")
    .innerJoin("dataTables as t", (join) =>
      join
        .onRef("t.sourceId", "=", "o.sourceId")
        .onRef("t.externalSchema", "=", "o.externalSchema")
        .onRef("t.externalName", "=", "o.externalName"),
    )
    .innerJoin("sources as s", "s.id", "o.sourceId")
    .select(["o.id", "o.externalKey", "o.externalFormerKey", "o.externalSide"])
    .select("s.sideSchema")
    .where("t.id", "=", table.id)
    .where("o.id", "<>", table.id)
    .execute();
  const known = new Set(table.columns.map((column) => column.physical?.name));
  const shown = [];
  for (const other of others) {
    const key =
      other.externalFormerKey?.map(({ name }) => name) ??
      other.externalKey ??
      [];
    // Nothing is kept there, or under a column that is there no more.
    if (key.length === 0 || key.some((name) => !known.has(name))) continue;
    const { side: _own, ...relation } = external;
    const there: EngineTable = {
      ...table,
      id: other.id,
      external: {
        ...relation,
        key,
        ...(other.externalSide && other.sideSchema
          ? { side: { schema: other.sideSchema, name: other.externalSide } }
          : {}),
      },
    };
    const called = new Map<string, string>();
    if (JSON.stringify(key) === JSON.stringify(external.key)) {
      for (const id of rowIds) called.set(id, id);
    } else {
      for (const chunk of chunks(rowIds, CHUNK)) {
        for (const row of await run(buildFormerKeys(table, there, chunk))) {
          called.set(String(row.former), String(row.row_id));
        }
      }
    }
    shown.push({ table: there, called });
  }
  return shown;
}

/**
 * Has rows just added start with nothing that was kept under their keys,
 * wherever their client's table is shown. A row put back under its own takes
 * up what was kept for it until it was deleted, and no more.
 */
async function startAnew(
  db: Database,
  context: ExternalWriteContext,
  { run, change }: { run: Run; change: Change },
  table: EngineTable,
  rows: readonly Arriving[],
): Promise<void> {
  const { userId, source } = context;
  await beginAnew(db, { userId, tableId: table.id, source, rows });
  const ids = rows.map(({ rowId }) => rowId);
  for (const shown of await shownElsewhere(db, run, table, ids)) {
    const there = rows.flatMap(({ rowId, since }) => {
      const id = shown.called.get(rowId);
      return id === undefined ? [] : [{ rowId: id, since }];
    });
    const added = there.flatMap(({ rowId, since }) => (since ? [] : [rowId]));
    if (shown.table.external?.side) {
      for (const chunk of chunks(added, CHUNK)) {
        await change(buildSideDelete(shown.table, chunk));
      }
    }
    await beginAnew(db, {
      userId,
      tableId: shown.table.id,
      source,
      rows: there,
    });
  }
}

/** Adds rows; returns their ids, as the client's keys name them. */
export async function insertExternalRows(
  db: Database,
  context: ExternalWriteContext,
  rows: ReadonlyArray<Readonly<Record<string, CellValue>>>,
  /** Per row, the delete it puts back from the trash. */
  restores?: readonly GivenBackRow[],
): Promise<string[]> {
  const sourceId = assertEnabled(context, "insert");
  if (rows.length === 0) return [];
  const typed = [...new Set(rows.flatMap((values) => Object.keys(values)))];
  const columns = storedColumns(context, typed, "insert");
  const given = (restores ?? []).flatMap(({ asRead }) =>
    asRead.map(({ column }) => column.name),
  );
  const fields = [...new Set([...typed, ...given])];
  const { table, watched } = await writeTarget(db, context);
  const mysqlLike =
    table.external?.dialect === "mysql" ||
    table.external?.dialect === "mariadb";
  const statements = rows.map((sent, index) => {
    const asRead = restores?.[index]?.asRead ?? [];
    const exact = new Set(asRead.map(({ column }) => column.name));
    // TableurDB's own fields go in the side row, once the key is known.
    const { own, side, controlPlane } = splitSide([
      ...externalValues(table, columns, sent).filter(
        ({ column }) => !exact.has(column.name),
      ),
      ...asRead,
    ]);
    const values = { ...restores?.[index]?.shown, ...sent };
    // MySQL and MariaDB name the new row apart: by its key or AUTO_INCREMENT.
    const inserted = mysqlLike ? buildInsertedId(table, own) : null;
    if (mysqlLike && !inserted) throw new AppError("source_row_key_unknown");
    return {
      values,
      sql: buildExternalInsert(table, own),
      inserted,
      side,
      controlPlane,
    };
  });
  if (context.trial) return [];
  const planned: Intent[] = statements.map((statement, index) => ({
    id: randomUUID(),
    rowId: null,
    action: "insert",
    oldValue: null,
    newValue: { ...statement.values },
    ...(restores?.[index] ? { restores: restores[index].deleted.id } : {}),
  }));
  const intents: Intent[] = [];
  const whole = keepsWhole(context);
  const at: At = {};
  const placed = (_item: unknown, index: number) => index;
  const result = await written(
    db,
    context,
    sourceId,
    intents,
    at,
    async (run, change) => {
      await recordIntents(db, context, sourceId, planned);
      intents.push(...planned);
      const ids: string[] = [];
      await eachWritten(at, statements, placed, async (statement) => {
        const added = await change(statement.sql);
        // A row the client's database set aside gives no key back where
        // the insert returns it, and is counted as none on MySQL, which
        // reads the key apart (a block of Oracle's counts no row at all).
        if (
          statement.inserted ? added.affected === 0 : added.rows.length === 0
        ) {
          throw new AppError("source_write_ignored");
        }
        const id = statement.inserted
          ? (await run(statement.inserted))[0]?.id
          : added.rows[0]?.id;
        if (typeof id !== "string" && typeof id !== "number") {
          throw new AppError("source_row_key_unknown");
        }
        ids.push(String(id));
      });
      // Another program that deletes a row leaves what is kept beside it, and
      // a new row of that key starts with none of it.
      if (table.external?.side) {
        for (const chunk of chunks(ids, CHUNK)) {
          await change(buildSideDelete(table, chunk));
        }
      }
      await eachWritten(at, statements, placed, async ({ side }, index) => {
        const id = ids[index];
        if (id === undefined || side.length === 0) return;
        await change(buildSideUpsert(table, id, side));
      });
      await assertRowsStayInRule(run, context.engine, ids, fields);
      const marks = await readMarks(run, table, watched, ids);
      const read = await readRows(
        context,
        run,
        ids,
        whole
          ? [...new Set([...fields, ...storedNames(context.engine.table)])]
          : fields,
      );
      await assertNotSetAside(run, table, "insert", () =>
        ids.some((id) => !read.has(id)),
      );
      assertTextKept(
        context,
        statements.map(({ values }, index) => ({
          rowId: ids[index] ?? "",
          values,
          place: index,
        })),
        read,
      );
      // Before the client's database keeps the row: stopped in between, no
      // row is left with what was another's.
      await startAnew(
        db,
        context,
        { run, change },
        table,
        ids.map((rowId, index) => {
          const deleted = restores?.[index]?.deleted;
          const own = deleted?.rowId === rowId;
          return { rowId, since: own ? deleted.requestedAt : undefined };
        }),
      );
      await context.committing?.(
        planned.map((intent) => intent.id),
        ids,
      );
      return { ids, read, marks };
    },
  );
  for (let index = 0; index < statements.length; index += 1) {
    const statement = statements[index];
    const rowId = result.ids[index];
    if (!statement || rowId === undefined) continue;
    if (statement.controlPlane.length === 0) continue;
    const bag: Record<string, unknown> = {};
    for (const item of statement.controlPlane) bag[item.column.id] = item.value;
    await upsertEnrichmentValues(db, {
      tableId: context.table.id,
      rowId,
      userId: context.userId,
      patch: bag,
    });
  }
  const read = withKept(
    context,
    result.read,
    await loadEnrichmentValues(db, context.table.id, result.ids),
    fields,
  );
  await recordApplied(
    db,
    context,
    intents.map((intent, index) => {
      const rowId = result.ids[index] ?? "";
      return {
        intent,
        rowId,
        row: pick(read.get(rowId), fields),
        mark: result.marks.get(rowId),
        whole: whole
          ? rowFingerprint(context.engine.table, result.read.get(rowId))
          : undefined,
      };
    }),
  );
  return result.ids;
}

/**
 * Deletes rows; the trail keeps what they held of `fields`, and of every
 * field TableurDB keeps: taken away with the row, it is nowhere else.
 */
export async function deleteExternalRows(
  db: Database,
  context: ExternalWriteContext,
  rowIds: readonly string[],
  fields: readonly string[],
  /**
   * What each row must still hold once locked (`rowFingerprint`): one that
   * holds something else is passed over, and not among the ids answered.
   */
  still?: ReadonlyMap<string, string>,
): Promise<string[]> {
  const sourceId = assertEnabled(context, "delete");
  const places = new Map(rowIds.map((id, place) => [id, place]));
  const asked = [...places.keys()];
  let ids = asked;
  if (ids.length === 0) return [];
  const { table } = await writeTarget(db, context);
  await assertWritable(db, context.table.id, ids, { delete: true }, places);
  const kept = keptColumns(context);
  const recorded = [
    ...new Set([...fields, ...kept.map((column) => column.name)]),
  ];
  const intents: Intent[] = [];
  let beside: ReadonlyMap<string, HeldBeside> = new Map();
  const at: At = {};
  await withHeld(db, async (held) => {
    await written(db, context, sourceId, intents, at, async (run, change) => {
      for (const chunk of chunks(ids, CHUNK)) {
        await run(buildExternalLock(table, chunk));
      }
      const seen = await loadEnrichmentValues(db, context.table.id, ids);
      const current = withKept(
        context,
        await readRows(context, run, ids, fields),
        seen,
        recorded,
      );
      if (still) {
        ids = asked.filter(
          (id) =>
            rowFingerprint(context.engine.table, current.get(id)) ===
            still.get(id),
        );
        if (ids.length === 0) return;
      }
      beside = await heldBeside(run, context, ids, current, recorded);
      const planned = ids.map((id): Intent => {
        if (!current.has(id)) {
          throw refusedAt("source_row_missing", places.get(id));
        }
        return {
          id: randomUUID(),
          rowId: id,
          action: "delete",
          oldValue: pick(current.get(id), recorded),
          newValue: null,
        };
      });
      await recordIntents(db, context, sourceId, planned);
      intents.push(...planned);
      await assertWritable(db, context.table.id, ids, { delete: true }, places);
      await eachWritten(
        at,
        ids,
        (id) => places.get(id),
        async (id) => {
          await changeRow(change, buildExternalDelete(table, id));
        },
      );
      await assertNotSetAside(
        run,
        table,
        "delete",
        async () => (await readRows(context, run, ids, [])).size > 0,
      );
      // The side values of a deleted row go with it, if it had any.
      if (table.external?.side) {
        for (const chunk of chunks(ids, CHUNK)) {
          await change(buildSideDelete(table, chunk));
        }
      }
      if (seen.size > 0) {
        held.tx = await db.startTransaction().execute();
        assertKeptAsSeen(
          context,
          ids.map((rowId) => ({ rowId, columns: kept })),
          seen,
          await lockEnrichmentValues(held.tx, context.table.id, [
            ...seen.keys(),
          ]),
          places,
        );
      }
    });
    if (held.tx) await forgetEnrichmentValues(held.tx, context.table.id, ids);
  });
  // Before the write is said to be done: nothing of it is left to do then.
  await forgetStatuses(db, context.table.id, ids);
  await recordApplied(
    db,
    context,
    intents.map((intent) => ({
      intent,
      rowId: intent.rowId ?? "",
      row: null,
      beside: beside.get(intent.rowId ?? ""),
    })),
  );
  return ids;
}

/** What a deleted row held that the trail of its fields does not say. */
type HeldBeside = {
  /** By field, the whole of a value it shows a part of (`buildExactValues`). */
  exact?: Readonly<Record<string, string>> | undefined;
  /**
   * The fields that held a value nobody gives back: one no page reads, or one
   * the person who deleted the row is not shown.
   */
  unheld?: readonly string[] | undefined;
};

async function heldBeside(
  run: Run,
  context: ExternalWriteContext,
  ids: readonly string[],
  rows: ReadonlyMap<string, Record<string, unknown>>,
  recorded: readonly string[],
): Promise<ReadonlyMap<string, HeldBeside>> {
  const { table } = context.engine;
  const columns = table.columns.filter(
    (column): column is StoredColumn =>
      column.physical !== undefined &&
      !column.physical.side &&
      !column.physical.controlPlane,
  );
  const shown = new Set(recorded);
  /** Of a row, whether a field's value is not in what was read, or not whole. */
  const lacks = (row: Record<string, unknown>, column: StoredColumn) =>
    rowError(row, column.name) !== null ||
    !takesBack(table, column, ownValue(row, column.name) ?? null);
  const among = (holds: (row: Record<string, unknown>) => boolean) =>
    ids.some((id) => {
      const row = rows.get(id);
      return row !== undefined && holds(row);
    });
  const named = (list: readonly StoredColumn[]) =>
    new Set(list.map(({ name }) => name));
  const hidden = named(
    columns.filter(
      ({ name }) => !shown.has(name) || among((row) => rowHidden(row, name)),
    ),
  );
  const refused = named(
    columns.filter((column) => among((row) => lacks(row, column))),
  );
  const found = new Map<string, HeldBeside>();
  for (const chunk of chunks(ids, CHUNK)) {
    const asked = buildExactValues(table, chunk, { refused, hidden });
    const answers = new Map(
      asked
        ? (await run(asked)).map((answer) => [String(answer.id), answer])
        : [],
    );
    for (const id of chunk) {
      const row = rows.get(id);
      if (!row) continue;
      const answer = answers.get(id) ?? {};
      const exact: Record<string, string> = {};
      const unheld = new Set<string>();
      for (const [index, name] of (asked?.names ?? []).entries()) {
        const held = answer[`e${String(index)}`];
        if (typeof held !== "string") continue;
        if (!hidden.has(name)) exact[name] = held;
        else if (!shown.has(name) || rowHidden(row, name)) unheld.add(name);
      }
      for (const { name } of columns) {
        const unread = shown.has(name) && rowError(row, name) !== null;
        if (unread && !Object.hasOwn(exact, name)) unheld.add(name);
      }
      found.set(id, {
        ...(Object.keys(exact).length > 0 ? { exact } : {}),
        ...(unheld.size > 0 ? { unheld: [...unheld] } : {}),
      });
    }
  }
  return found;
}

/** Intents with no outcome this long after were cut short: read the row. */
const STALE_AFTER_MS = 15 * 60_000;
/** Older entries are left as they are: the job ran on them long ago. */
const SETTLE_WINDOW_MS = 7 * 86_400_000;
const SETTLE_BATCH = 200;

/** A field the row no longer has: it equals nothing. */
const GONE = Symbol("gone");

/** What a row held in each field just after a write. */
type ValueAfter = (name: string) => unknown;

/** The row held these values, links compared by the key they point to. */
function holds(valueOf: ValueAfter, values: unknown): boolean {
  if (!values || typeof values !== "object") return false;
  return Object.entries(values as Record<string, unknown>).every(
    ([name, value]) => {
      const found = valueOf(name);
      return found !== GONE && sameCell(linkKey(found), linkKey(value));
    },
  );
}

type OpenWrite = {
  id: string;
  tableId: string;
  rowId: string | null;
  action: string;
  oldValue: unknown;
  newValue: unknown;
  requestedAt: Date;
  applied: unknown;
  /** The key its table goes by, which its row is named by. */
  key: string[] | null;
};

type Later = { rowId: string | null; requestedAt: Date; oldValue: unknown };

/**
 * What the row held in each field just after `write`: what the next write
 * through TableurDB that changed the field read there under lock, else
 * what the row holds now. A write since does not make an earlier one
 * unverifiable: the later one saw it.
 */
function valueAfter(
  write: OpenWrite,
  row: Record<string, unknown> | undefined,
  later: readonly Later[],
): ValueAfter {
  return (name) => {
    for (const next of later) {
      if (next.requestedAt <= write.requestedAt) continue;
      const old = next.oldValue;
      if (old && typeof old === "object" && Object.hasOwn(old, name)) {
        return ownValue(old as Record<string, unknown>, name);
      }
    }
    return row && Object.hasOwn(row, name) ? row[name] : GONE;
  };
}

/** What reading the row again says about one open write. */
function outcome(
  write: OpenWrite,
  rowId: string | null,
  row: Record<string, unknown> | undefined,
  later: readonly Later[],
): Array<{ step: Step; detail: unknown }> {
  const applied =
    write.applied && typeof write.applied === "object"
      ? (write.applied as { row?: unknown })
      : null;
  const now = { row: row ?? null };
  const valueOf = valueAfter(write, row, later);
  const after = later.some((next) => next.requestedAt > write.requestedAt);
  if (applied) {
    const shown =
      write.action === "delete"
        ? row === undefined || after
        : holds(valueOf, applied.row ?? write.newValue);
    return [
      { step: shown ? "confirmed" : "unverified", detail: shown ? null : now },
    ];
  }
  // The client's transaction may or may not have committed.
  if (write.action === "insert" || rowId === null) {
    return [{ step: "unverified", detail: { reason: "key_unknown" } }];
  }
  const done =
    write.action === "delete"
      ? row === undefined
      : holds(valueOf, write.newValue);
  if (done) {
    return [
      { step: "applied", detail: { rowId, row: row ?? null, settled: true } },
      { step: "confirmed", detail: null },
    ];
  }
  if (holds(valueOf, write.oldValue)) {
    return [{ step: "abandoned", detail: null }];
  }
  return [{ step: "unverified", detail: now }];
}

/**
 * Settles open writes by reading their rows again: confirms the ones
 * applied, and decides the intents a crash or a lost connection left
 * without an outcome. A source it cannot reach is tried again next time.
 */
export async function settleExternalWrites(
  db: Database,
  log: (error: unknown, message: string) => void,
): Promise<number> {
  const now = Date.now();
  const open: OpenWrite[] = await db
    .selectFrom("externalWrites as w")
    .leftJoin("dataTables as t", "t.id", "w.tableId")
    .leftJoin("externalWriteSteps as a", (join) =>
      join.onRef("a.writeId", "=", "w.id").on("a.step", "=", "applied"),
    )
    .select([
      "w.id",
      "w.tableId",
      "w.rowId",
      "w.action",
      "w.oldValue",
      "w.newValue",
      "w.requestedAt",
      "a.detail as applied",
      "t.externalKey as key",
    ])
    .where("w.requestedAt", ">", new Date(now - SETTLE_WINDOW_MS))
    // A table held without a key finds none of its rows by theirs.
    .where("t.externalFormerKey", "is", null)
    .where((eb) =>
      eb.and([
        eb.not(
          eb.exists(
            eb
              .selectFrom("externalWriteSteps as s")
              .select("s.writeId")
              .whereRef("s.writeId", "=", "w.id")
              .where("s.step", "in", ["confirmed", "abandoned", "unverified"]),
          ),
        ),
        eb.or([
          eb("a.writeId", "is not", null),
          eb("w.requestedAt", "<", new Date(now - STALE_AFTER_MS)),
        ]),
      ]),
    )
    .orderBy("w.requestedAt")
    .limit(SETTLE_BATCH)
    .execute();
  const byTable = new Map<string, OpenWrite[]>();
  for (const write of open) {
    byTable.set(write.tableId, [...(byTable.get(write.tableId) ?? []), write]);
  }
  let settled = 0;
  for (const [tableId, writes] of byTable) {
    const rowIdOf = (write: OpenWrite): string | null => {
      if (write.rowId !== null) return write.rowId;
      const applied = write.applied as { rowId?: unknown } | null;
      return typeof applied?.rowId === "string" ? applied.rowId : null;
    };
    const ids = [
      ...new Set(writes.map(rowIdOf).filter((id): id is string => id !== null)),
    ];
    // Writes through TableurDB on the same rows since, oldest first.
    const since = writes.reduce(
      (first, write) => (write.requestedAt < first ? write.requestedAt : first),
      new Date(now),
    );
    const later: Later[] =
      ids.length === 0
        ? []
        : await db
            .selectFrom("externalWrites")
            .select(["rowId", "requestedAt", "oldValue"])
            .where("tableId", "=", tableId)
            .where("rowId", "in", ids)
            .where("requestedAt", ">", since)
            .orderBy("requestedAt")
            .execute();
    let rows: Map<string, Record<string, unknown>>;
    try {
      const { engine } = await loadEngine(db, tableId, () => true, {
        primary: true,
      });
      rows = new Map();
      for (const chunk of chunks(ids, CHUNK)) {
        for (const row of await readByIds(db, engine, chunk, "UTC")) {
          rows.set(row.id, row);
        }
      }
    } catch (error) {
      if (error instanceof AppError && error.code === "unknown_table") {
        // The table left TableurDB: nothing can be read again.
        await recordSteps(
          db,
          writes.map((write) => ({
            writeId: write.id,
            step: "unverified" as const,
            detail: { reason: "table_gone" },
          })),
        );
        settled += writes.length;
      } else {
        log(error, "external write settle failed");
      }
      continue;
    }
    const steps = writes.flatMap((write) => {
      const rowId = rowIdOf(write);
      return outcome(
        write,
        rowId,
        rowId === null ? undefined : rows.get(rowId),
        later.filter((next) => next.rowId === rowId),
      ).map((step) => ({ writeId: write.id, ...step }));
    });
    const key = writes[0]?.key ?? [];
    settled += await db.transaction().execute(async (tx) => {
      // Read by another key meanwhile, they wait for the next turn.
      if (!(await keyStands(tx, tableId, key))) return 0;
      await recordSteps(tx, steps);
      return writes.length;
    });
  }
  return settled;
}

/** Where a write through TableurDB stands, as the row history shows it. */
type WriteState = "pending" | "applied" | "confirmed" | "unverified";

/**
 * A client row's history: the writes made through TableurDB, newest
 * first, with where each stands. Abandoned ones changed nothing and are
 * left out; writes made by other applications are not known here.
 */
export async function readExternalAudit(
  db: Database,
  tableId: string,
  rowId: string,
  hidden: (column: string) => boolean = () => false,
  budget?: ReadBudget,
  /** Only the writes that changed this field. */
  field?: string,
) {
  const trail = db
    .selectFrom("externalWrites as w")
    .innerJoin("users as u", "u.id", "w.userId")
    .leftJoin("externalWriteSteps as a", (join) =>
      join.onRef("a.writeId", "=", "w.id").on("a.step", "=", "applied"),
    )
    .select([
      "w.id",
      "w.requestedAt",
      "w.userId",
      "u.displayName",
      "w.action",
      "w.oldValue",
      "w.newValue",
      "w.reason",
      "w.source",
      "a.writeId as applied",
    ])
    .where("w.tableId", "=", tableId)
    .where((eb) =>
      eb.or([
        eb("w.rowId", "=", rowId),
        eb(sql<string>`a.detail ->> 'rowId'`, "=", rowId),
      ]),
    )
    .where(changedField(sql.ref("w"), field))
    // An abandoned write changed nothing: left out here, where it takes no
    // place among those read.
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("externalWriteSteps as x")
            .select("x.writeId")
            .whereRef("x.writeId", "=", "w.id")
            .where("x.step", "=", "abandoned"),
        ),
      ),
    )
    .orderBy("w.requestedAt", "desc")
    // One more than the history shows: whether an earlier one exists.
    .limit(HISTORY_PAGE + 1);
  const writes = await rowsWithin(trail, budget);
  const steps =
    writes.length === 0
      ? []
      : await db
          .selectFrom("externalWriteSteps")
          .select(["writeId", "step"])
          .where(
            "writeId",
            "in",
            writes.map((write) => write.id),
          )
          .execute();
  const stepsOf = (id: string) =>
    new Set(
      steps.filter((step) => step.writeId === id).map((step) => step.step),
    );
  const visible = (value: unknown): unknown => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value ?? null;
    }
    return Object.fromEntries(
      Object.entries(value).filter(([name]) => !hidden(name)),
    );
  };
  return writes.map((write) => {
    const done = stepsOf(write.id);
    const state: WriteState = done.has("confirmed")
      ? "confirmed"
      : done.has("unverified")
        ? "unverified"
        : write.applied
          ? "applied"
          : "pending";
    return {
      id: write.id,
      occurredAt: write.requestedAt.toISOString(),
      userId: write.userId,
      displayName: write.displayName,
      action: write.action,
      oldValue: visible(write.oldValue),
      newValue: visible(write.newValue),
      reason: write.reason,
      source: write.source,
      state,
    };
  });
}

type DeletedRow = {
  id: string;
  rowId: string;
  userId: string;
  oldValue: unknown;
  /** None of a row an older version deleted. */
  beside: HeldBeside;
  requestedAt: Date;
  displayName: string;
};

/** A row put back from the trash, beside the values its fields take. */
type GivenBackRow = {
  deleted: DeletedRow;
  /** What goes back as it was read, whatever its field takes (`givenBack`). */
  asRead: ExternalValue[];
  /** The same as a page shows it, for the trail. */
  shown: Readonly<Record<string, CellValue>>;
};

/**
 * Rows of a client's table deleted through TableurDB within the days the
 * trash keeps things (`trashDays`), and not put back since: each one's
 * last delete, newest first (ADR 0007).
 */
async function deletedRows(
  db: Database,
  tableId: string,
  rowIds: readonly string[] | null,
  limit: number,
  offset = 0,
): Promise<DeletedRow[]> {
  const since = purgeCutoff(new Date(), (await readSettings(db)).trashDays);
  let query = db
    .selectFrom("externalWrites as w")
    .innerJoin("externalWriteSteps as a", (join) =>
      join.onRef("a.writeId", "=", "w.id").on("a.step", "=", "applied"),
    )
    .innerJoin("users as u", "u.id", "w.userId")
    .select([
      "w.id",
      "w.rowId",
      "w.userId",
      "w.oldValue",
      "w.requestedAt",
      "u.displayName",
      sql<HeldBeside>`jsonb_build_object('exact', a.detail -> 'exact', 'unheld', a.detail -> 'unheld')`.as(
        "beside",
      ),
    ])
    .where("w.tableId", "=", tableId)
    .where("w.action", "=", "delete")
    .where("w.rowId", "is not", null)
    .where("w.requestedAt", ">", since)
    // Put back from the trash, under any key: no longer in it.
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("externalWrites as r")
            .innerJoin("externalWriteSteps as t", (join) =>
              join.onRef("t.writeId", "=", "r.id").on("t.step", "=", "applied"),
            )
            .select("r.id")
            .whereRef("r.restores", "=", "w.id"),
        ),
      ),
    )
    // Added again under its key since: no longer in the trash either.
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("externalWrites as i")
            .innerJoin("externalWriteSteps as s", (join) =>
              join.onRef("s.writeId", "=", "i.id").on("s.step", "=", "applied"),
            )
            .select("i.id")
            .whereRef("i.tableId", "=", "w.tableId")
            .where("i.action", "=", "insert")
            .whereRef("i.requestedAt", ">", "w.requestedAt")
            .where(sql<boolean>`s.detail ->> 'rowId' = w.row_id`),
        ),
      ),
    )
    // A row deleted twice shows once, by its last delete.
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("externalWrites as l")
            .innerJoin("externalWriteSteps as e", (join) =>
              join.onRef("e.writeId", "=", "l.id").on("e.step", "=", "applied"),
            )
            .select("l.id")
            .whereRef("l.tableId", "=", "w.tableId")
            .whereRef("l.rowId", "=", "w.rowId")
            .where("l.action", "=", "delete")
            .whereRef("l.requestedAt", ">", "w.requestedAt"),
        ),
      ),
    )
    .orderBy("w.requestedAt", "desc")
    .orderBy("w.id", "desc")
    .offset(offset)
    .limit(limit);
  if (rowIds) query = query.where("w.rowId", "in", [...rowIds]);
  const rows = await query.execute();
  return rows.flatMap(({ rowId, ...row }) =>
    rowId === null ? [] : [{ ...row, rowId }],
  );
}

/** A client table's row trash, as the trash dialog lists it. */
export async function listExternalTrash(
  db: Database,
  engine: EngineCatalog,
  limit: number,
  offset = 0,
) {
  const primary = engine.table.primaryColumn;
  const rows = await deletedRows(db, engine.table.id, null, limit, offset);
  return rows.map((row) => {
    const values = (row.oldValue ?? {}) as Record<string, unknown>;
    const label = primary ? linkKey(ownValue(values, primary)) : null;
    return {
      rowId: row.rowId,
      label:
        typeof label === "string" || typeof label === "number"
          ? String(label)
          : row.rowId,
      deletedAt: row.requestedAt.toISOString(),
      deletedBy: row.displayName,
    };
  });
}

/**
 * Puts rows deleted through TableurDB back, best effort (ADR 0007): each
 * one is added again with the stored values its delete recorded, through
 * the compared, recorded write path. A value of a type TableurDB only reads
 * goes back too, where its text says it whole; those that cannot are counted
 * (`valuesCleared`). What the client's database fills by itself is left to
 * it: a key it makes again gives the row another id (`became`).
 */
export async function restoreExternalRows(
  db: Database,
  context: ExternalWriteContext,
  rowIds: readonly string[],
): Promise<{
  ids: string[];
  valuesCleared: number;
  became: Array<{ was: string; is: string }>;
}> {
  const sourceId = assertEnabled(context, "insert");
  const deleted = await deletedRows(
    db,
    context.table.id,
    [...new Set(rowIds)],
    rowIds.length,
  );
  if (deleted.length !== new Set(rowIds).size) {
    throw new AppError("no_row");
  }
  const { table } = context.engine;
  const insertable = new Set(
    context.catalog.columns
      .filter(
        (column) =>
          column.tableId === context.table.id && column.externalInsertable,
      )
      .map((column) => column.name),
  );
  const stored = table.columns.filter(
    (column): column is StoredColumn => column.physical !== undefined,
  );
  const untaken = new Map(
    (
      await sourcePools().read(sourceId, (run) =>
        run(buildUntakenColumns(table)),
      )
    ).map((row) => [String(row.name), String(row.why)]),
  );
  const dialect = table.external?.dialect;
  let valuesCleared = 0;
  const rows: Array<Record<string, CellValue>> = [];
  const back = deleted.map((row): GivenBackRow => {
    const old = (row.oldValue ?? {}) as Record<string, unknown>;
    const values: Record<string, CellValue> = {};
    const asRead: ExternalValue[] = [];
    const shown: Record<string, CellValue> = {};
    valuesCleared += row.beside.unheld?.length ?? 0;
    const unheld = new Set(row.beside.unheld);
    for (const column of stored) {
      const { name, physical } = column;
      if (!Object.hasOwn(old, name) || unheld.has(name)) continue;
      const held = ownValue(old, name) ?? null;
      const ours = physical.side === true || physical.controlPlane === true;
      const exact = ownValue(row.beside.exact ?? {}, name);
      const why = ours ? undefined : untaken.get(physical.name);
      if (why !== undefined) {
        // What the database makes by itself, it makes again.
        if (why === "denied" && (held !== null || exact)) valuesCleared += 1;
        continue;
      }
      // A kept field recorded empty clears nothing: a delete made by an
      // older version did not see what was kept, which is still there.
      if (physical.controlPlane && held === null) continue;
      const writes = ours || insertable.has(name);
      const takes = writes && takesBack(table, column, held);
      if (takes) {
        values[name] = (column.relation ? linkKey(held) : held) as CellValue;
      }
      const text = exact ?? held;
      if (takes && exact === undefined) continue;
      if (ours) {
        valuesCleared += 1;
      } else if (text === null) {
        // Said, or the column would take the value it has by default.
        asRead.push({ column, value: null });
      } else if (
        typeof text === "string" &&
        dialect &&
        givenBack(dialect, physical, text)
      ) {
        asRead.push({ column, value: text, asRead: true });
        if (!takes) shown[name] = (held ?? text) as CellValue;
      } else {
        valuesCleared += 1;
      }
    }
    rows.push(values);
    return { deleted: row, asRead, shown };
  });
  const ids = await insertExternalRows(
    db,
    { ...context, engine: engineGivingBack(context.engine) },
    rows,
    back,
  );
  const became = deleted.flatMap(({ rowId: was }, index) => {
    const is = ids[index];
    return is === undefined || is === was ? [] : [{ was, is }];
  });
  return { ids, valuesCleared, became };
}

/**
 * Of rows an account deleted in a client's table, those it may still bring
 * back (`mine`) and those that stay deleted (`left`), as `deletedStill` says
 * of TableurDB's own. One that is there already is in neither list, but one
 * whose key another program has given to a row of its own stays deleted.
 */
export async function externalDeletedStill(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
  userId: string,
): Promise<{ mine: string[]; left: string[] }> {
  const asked = [...new Set(rowIds)];
  if (asked.length === 0) return { mine: [], left: [] };
  const deleted = new Map(
    (await deletedRows(db, engine.table.id, asked, asked.length)).map((row) => [
      row.rowId,
      row.userId,
    ]),
  );
  const there = new Set(await idsThere(db, engine, asked));
  const isMine = (id: string) => deleted.get(id) === userId && !there.has(id);
  return {
    mine: asked.filter(isMine),
    left: asked.filter(
      (id) => !isMine(id) && (deleted.has(id) || !there.has(id)),
    ),
  };
}

/** Of these rows, those the client's table holds now. */
async function idsThere(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
): Promise<string[]> {
  const there: string[] = [];
  for (const chunk of chunks(rowIds, CHUNK)) {
    const rows = await readByIds(db, engine, chunk, "UTC", []);
    there.push(...rows.map((row) => row.id));
  }
  return there;
}

/** Whether someone made this write, and not an automation. */
const byHand = (source: string | null): boolean =>
  source?.startsWith("automation:") !== true;

/**
 * Deletes rows an account added to a client's table, or put back there, where
 * nobody else has worked on them since (`goes`), and names those that are
 * there and stay (`kept`): another account wrote one through TableurDB, took
 * a step of its circuit or commented on it, or the row no longer holds what
 * TableurDB last left in it, which another program changed. What an automation
 * wrote is nobody's work, as on a table of TableurDB's own. The rows are
 * compared once more under their lock.
 */
export async function takeBackExternalRows(
  db: Database,
  context: ExternalWriteContext,
  rowIds: readonly string[],
): Promise<{ ids: string[]; kept: string[] }> {
  const { goes, kept } = await externalStillMine(db, context, rowIds);
  if (goes.size === 0) return { ids: [], kept };
  const ids = await deleteExternalRows(
    db,
    context,
    [...goes.keys()],
    context.engine.table.columns.map((column) => column.name),
    goes,
  );
  const gone = new Set(ids);
  return {
    ids,
    kept: [...kept, ...[...goes.keys()].filter((id) => !gone.has(id))],
  };
}

/** What a row was last left as by TableurDB, since it came in the table. */
type LeftAs = {
  came: Date;
  /** Its fingerprint, unless the last write of it kept none. */
  whole: string | undefined;
  /** What TableurDB keeps for it, as each write left it. */
  kept: Record<string, unknown>;
  worked: boolean;
};

/** The rows nobody else has worked on, each by what it holds, and the others. */
async function externalStillMine(
  db: Database,
  context: ExternalWriteContext,
  rowIds: readonly string[],
): Promise<{ goes: Map<string, string>; kept: string[] }> {
  const { userId, engine } = context;
  const sourceId = assertEnabled(context, "delete");
  const tableId = engine.table.id;
  const asked = [...new Set(rowIds)];
  const ours = engine.table.columns.flatMap(({ name, physical }) =>
    physical?.side || physical?.controlPlane ? [name] : [],
  );
  const own = new Set(storedNames(engine.table));
  const names = [...own, ...ours];
  const read = await sourcePools().read(sourceId, (run) =>
    readRows(context, run, asked, names),
  );
  const there = [...read.keys()];
  if (there.length === 0) return { goes: new Map(), kept: [] };
  const now = withKept(
    context,
    read,
    await loadEnrichmentValues(db, tableId, there),
    names,
  );
  const writes = await db
    .selectFrom("externalWrites as w")
    .innerJoin("externalWriteSteps as a", (join) =>
      join.onRef("a.writeId", "=", "w.id").on("a.step", "=", "applied"),
    )
    .select([
      "w.userId",
      "w.action",
      "w.source",
      "w.requestedAt",
      sql<string>`a.detail ->> 'rowId'`.as("rowId"),
      sql<Record<string, unknown> | null>`a.detail -> 'row'`.as("row"),
      sql<string | null>`a.detail ->> 'whole'`.as("whole"),
    ])
    .where("w.tableId", "=", tableId)
    .where((eb) =>
      eb.or([
        eb("w.rowId", "in", there),
        eb(sql<string>`a.detail ->> 'rowId'`, "in", there),
      ]),
    )
    .orderBy("w.requestedAt")
    .orderBy("w.id")
    .execute();
  const left = new Map<string, LeftAs>();
  for (const { rowId, action, row, whole, ...write } of writes) {
    // A row under the key of one deleted is another program's, until one is
    // added here.
    if (action === "delete") left.delete(rowId);
    if (action === "insert") {
      left.set(rowId, {
        came: write.requestedAt,
        whole: undefined,
        kept: {},
        worked: false,
      });
    }
    const last = left.get(rowId);
    if (!last) continue;
    const written = Object.entries(row ?? {});
    if (action === "insert" || written.some(([name]) => own.has(name))) {
      last.whole = whole ?? undefined;
    }
    for (const [name, value] of written) {
      if (!own.has(name)) last.kept[name] = value;
    }
    const visitor = write.source?.startsWith("form:") === true;
    if (visitor || (write.userId !== userId && byHand(write.source))) {
      last.worked = true;
    }
  }
  const comments = await db
    .selectFrom("comments")
    .select(["rowId", "createdAt as at"])
    .where("tableId", "=", tableId)
    .where("rowId", "in", there)
    .where("authorId", "<>", userId)
    .where("deletedAt", "is", null)
    .execute();
  const steps = await db
    .selectFrom("externalStatusEvents")
    .select(["rowId", "at", "source"])
    .where("tableId", "=", tableId)
    .where("rowId", "in", there)
    .where("userId", "<>", userId)
    .execute();
  const since = [...comments, ...steps.filter(({ source }) => byHand(source))];
  for (const { rowId, at } of since) {
    const last = left.get(rowId);
    if (last && at > last.came) last.worked = true;
  }
  const goes = new Map<string, string>();
  for (const [id, row] of now) {
    const last = left.get(id);
    const whole = rowFingerprint(engine.table, row);
    if (
      last &&
      !last.worked &&
      whole !== undefined &&
      whole === last.whole &&
      holds((name) => ownValue(row, name) ?? null, last.kept)
    ) {
      goes.set(id, whole);
    }
  }
  return { goes, kept: there.filter((id) => !goes.has(id)) };
}
