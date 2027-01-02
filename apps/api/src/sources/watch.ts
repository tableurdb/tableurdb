/**
 * Changes other applications make in a client's tables (ADRs 0006, 0031).
 *
 * An administrator chooses how a table is watched: a column the client's
 * database sets on every change, or SQL Server's Change Tracking. A job
 * checks each watched table on its interval, from a cursor kept in
 * TableurDB's database, and tells what changed:
 *
 * - open grids, which read those rows again with their own rights;
 * - webhooks and automations, through the same row events as TableurDB's
 *   own writes, from the source `external`.
 *
 * A check moves its cursor and queues its events in one transaction of
 * TableurDB's database, guarded by a version: two checks of one table
 * never both count. A row TableurDB itself wrote meanwhile already sent
 * its events, and is left out: its write read the row's column again
 * before it committed, or left its mark in Change Tracking. Any other change
 * of that row is told, be a write of it refused or under way just then.
 */
import {
  AppError,
  buildChangeTracking,
  buildChangeVersion,
  buildWatchClock,
  buildWatchFuture,
  buildWatchPage,
  buildWatchStart,
  buildWatchWindow,
  type EngineCatalog,
  type RowEvent,
  watchKind,
  type WatchColumn,
} from "@tableurdb/core";
import type { Database, ExternalWatchMethod, Tx } from "@tableurdb/db";
import { withAudit } from "../data/audit-context.js";
import { announceRows } from "../data/announce.js";
import { loadEngine, sourceDialect } from "../data/engine.js";
import { addJob, TASKS, type SqlExecutor } from "../queue/jobs.js";
import type { Bus } from "../realtime/bus.js";
import { publishRows } from "../realtime/channels.js";
import { sql } from "kysely";
import { sourcePools, type Run } from "./pools.js";
import { namedSourceTables, type SourceDeps } from "./sources.js";
import { checkSeals, type SealDeps } from "./statuses.js";
import type { SourceTable } from "./types.js";

/** Rows a check reads past its cursor; more wait for the next check, soon. */
const PAGE = 1_000;
/** How far behind a date and time a check reads again, for late commits. */
export const LOOKBACK_SECONDS = 120;
/** Rows in that window a check compares; past it, the window is skipped. */
export const WINDOW_LIMIT = 2_000;
/** Rows dated past the engine's clock a check keeps apart, to tell them once. */
export const FUTURE_LIMIT = 2_000;
/** Row events one check sends; past it, one event per kind with a count. */
const EVENT_LIMIT = 200;
/** A check that left rows behind runs again after this. */
const CATCH_UP_SECONDS = 1;
/** A write asked for this long before a check may still have ended after it. */
const OWN_WRITES_MARGIN_MS = 15 * 60_000;
/** A check that left a change undecided runs again after this, or sooner. */
const UNDECIDED_SECONDS = 5;

type WatchMethod = ExternalWatchMethod;

/** What is left out stays as it is set (ADR 0311). */
type WatchInput = {
  tableId: string;
  /** Null stops watching. */
  method?: WatchMethod | null | undefined;
  /** With the method `column`: the one that tells. */
  column?: string | undefined;
  intervalSeconds?: number | undefined;
};

type Change = {
  op: "insert" | "update" | "delete";
  id: string;
  /** The column's value the check read, for a column's check. */
  mark?: string;
  /** Change Tracking says TableurDB made the row's last change. */
  own?: boolean;
};

/** Where a check of a column stands. */
type ColumnCursor = {
  /** The column's value at the last row read, as the engine writes it. */
  at: string | null;
  /** That row's key, to page past rows sharing the value. */
  key: string[] | null;
  /** The highest key, when it is one whole number: a row past it is new. */
  top: string | null;
  /** Rows read within the look-back window: their id and value. */
  seen: Record<string, string>;
  /**
   * Rows dated past the engine's clock, already told: their id and value.
   * The cursor never follows them, or it would see nothing below them.
   */
  future?: Record<string, string>;
  /**
   * Changes found while TableurDB was writing the same rows, which may be
   * that write's: told, or left out, by the check that finds it ended.
   */
  undecided?: Change[];
};

/** Where a Change Tracking check stands. */
type VersionCursor = {
  version: string;
  /** Inside the changes since `version`, when one check could not read them all. */
  resume: { version: string; key: string[] } | null;
};

function watchJobKey(tableId: string): string {
  return `external_watch:${tableId}`;
}

/** Queues the table's next check, replacing a queued one. */
export async function queueWatch(
  executor: SqlExecutor,
  tableId: string,
  delaySeconds: number,
  mode: "replace" | "preserve_run_at" = "replace",
): Promise<void> {
  await addJob(
    executor,
    TASKS.externalWatch,
    { tableId },
    {
      runAt: new Date(Date.now() + delaySeconds * 1000),
      jobKey: watchJobKey(tableId),
      jobKeyMode: mode,
    },
  );
}

/** The columns a table's changes can be told by, as the admin page offers them. */
export function watchColumns(
  engine: string,
  table: Pick<SourceTable, "columns">,
): Array<{ name: string; type: string }> {
  const dialect = engine as Parameters<typeof watchKind>[0];
  return table.columns
    .filter((column) => watchKind(dialect, column.type) !== null)
    .map((column) => ({ name: column.name, type: column.type }));
}

/**
 * Held until the end: of two people who set how a client's table is read or
 * watched, the second goes on from what the first left (ADR 0311).
 */
export async function holdReading(tx: Tx, tableId: string): Promise<void> {
  await tx
    .selectFrom("dataTables")
    .select("id")
    .where("id", "=", tableId)
    .forNoKeyUpdate()
    .execute();
}

/** A synced table's refreshes tell its changes (ADR 0034). */
async function assertReadLive(
  db: Pick<Database, "selectFrom">,
  tableId: string,
): Promise<void> {
  const synced = await db
    .selectFrom("externalSyncs")
    .select("tableId")
    .where("tableId", "=", tableId)
    .executeTakeFirst();
  if (synced) throw new AppError("external_table_synced");
}

/**
 * Sets how a client's table is watched, after reading again what its
 * source's account sees: the column must tell changes, Change Tracking
 * must be on and readable. Null stops watching.
 */
export async function setTableWatch(
  deps: SourceDeps,
  actorId: string,
  input: WatchInput,
): Promise<void> {
  const table = await deps.db
    .selectFrom("dataTables as t")
    .innerJoin("sources as s", "s.id", "t.sourceId")
    .select([
      "t.id",
      "t.sourceId",
      "t.externalSchema",
      "t.externalName",
      "s.engine",
    ])
    .where("t.id", "=", input.tableId)
    .where("t.storage", "=", "external")
    .where("t.deletedAt", "is", null)
    .executeTakeFirst();
  if (!table?.sourceId) throw new AppError("unknown_table");
  const { method } = input;
  if (method) {
    await assertReadLive(deps.db, table.id);
    if (!table.externalSchema || !table.externalName) {
      throw new AppError("unknown_table");
    }
    const [found] = await namedSourceTables(deps, table.sourceId, [
      { schema: table.externalSchema, name: table.externalName },
    ]);
    if (!found) throw new AppError("source_table_missing");
    if (found.primaryKey.length === 0) {
      throw new AppError("external_table_no_key");
    }
    if (method === "column") {
      const column = found.columns.find((item) => item.name === input.column);
      if (
        !column ||
        watchKind(sourceDialect(table.engine), column.type) === null
      ) {
        throw new AppError("source_watch_column", input.column);
      }
    } else if (table.engine !== "sqlserver" || !found.changeTracking) {
      throw new AppError("source_watch_unavailable");
    }
  }
  await withAudit(
    deps.db,
    { userId: actorId, tableId: table.id, source: "web" },
    async (tx) => {
      await holdReading(tx, table.id);
      if (method === null) {
        await tx
          .deleteFrom("externalWatches")
          .where("tableId", "=", table.id)
          .execute();
        return;
      }
      const { intervalSeconds } = input;
      const written = {
        ...(intervalSeconds === undefined ? {} : { intervalSeconds }),
        updatedBy: actorId,
        updatedAt: new Date(),
      };
      if (method === undefined) {
        const held = await tx
          .updateTable("externalWatches")
          .set(written)
          .where("tableId", "=", table.id)
          .returning("tableId")
          .executeTakeFirst();
        // Someone else stopped it, or the table is read from a copy since.
        if (!held) throw new AppError("saved_meanwhile");
      } else {
        // The source was asked since, which takes its time.
        await assertReadLive(tx, table.id);
        const told = {
          method,
          columnName: method === "column" ? (input.column ?? null) : null,
        };
        await tx
          .insertInto("externalWatches")
          .values({ tableId: table.id, ...told, ...written })
          .onConflict((conflict) =>
            conflict.column("tableId").doUpdateSet((eb) => ({
              ...told,
              ...written,
              // Another method or column starts again from where it is now.
              cursor: null,
              version: eb("externalWatches.version", "+", 1),
              errorCode: null,
              errorAt: null,
            })),
          )
          .execute();
      }
      await queueWatch(tx, table.id, 0);
    },
  );
}

/** A value an engine gave as text, or a number. */
function text(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint")
    return String(value);
  return null;
}

/** The key's columns of a row the watch builders read, as text. */
export function keyOf(row: Record<string, unknown>, size: number): string[] {
  return Array.from(
    { length: size },
    (_, index) => text(row[`k${String(index)}`]) ?? "",
  );
}

/** True when `id` names a whole number past `top`: a row added since. */
function pastTop(id: string, top: string | null): boolean {
  if (top === null || !/^-?\d{1,30}$/.test(id) || !/^-?\d{1,30}$/.test(top)) {
    return false;
  }
  return BigInt(id) > BigInt(top);
}

function higher(left: string | null, right: string): string | null {
  if (!/^-?\d{1,30}$/.test(right)) return left;
  if (left === null || !/^-?\d{1,30}$/.test(left)) return right;
  return BigInt(right) > BigInt(left) ? right : left;
}

type CheckResult<C> = {
  cursor: C;
  changes: Change[];
  /** Rows left past this check's page: check again soon. */
  more: boolean;
  /** Changes were lost: open grids read the table again. */
  refresh: boolean;
  /** Something to tell administrators, not an error of the check. */
  note: string | null;
};

async function checkColumn(
  run: Run,
  engine: EngineCatalog,
  column: WatchColumn,
  stored: ColumnCursor | null,
): Promise<CheckResult<ColumnCursor>> {
  const table = engine.table;
  const kind = watchKind(table.external?.dialect ?? "postgres", column.type);
  const keySize = table.external?.key.length ?? 0;
  const window = async (at: string) => {
    if (kind !== "time") return null;
    const rows = await run(
      buildWatchWindow(table, column, at, LOOKBACK_SECONDS, WINDOW_LIMIT + 1),
    );
    return rows.length > WINDOW_LIMIT ? null : rows;
  };
  // The engine's clock bounds the cursor: a date and time only.
  const [reading] =
    kind === "time"
      ? await run(buildWatchClock(table, column, stored?.at))
      : [];
  const clock = typeof reading?.clock === "string" ? reading.clock : null;
  const dated = async () => {
    const found: Record<string, string> = {};
    if (clock === null) return { found, far: false };
    const rows = await run(
      buildWatchFuture(table, column, clock, FUTURE_LIMIT + 1),
    );
    for (const row of rows.slice(0, FUTURE_LIMIT)) {
      found[String(row.id)] = String(row.m);
    }
    return { found, far: rows.some((row) => Number(row.far) === 1) };
  };
  if (!stored) {
    // The first check takes its bearings: what is there is not a change.
    const [start] = await run(
      buildWatchStart(table, column, clock ?? undefined),
    );
    const at = typeof start?.m === "string" ? start.m : null;
    const seen: Record<string, string> = {};
    for (const row of (at ? await window(at) : null) ?? []) {
      seen[String(row.id)] = String(row.m);
    }
    const ahead = await dated();
    return {
      cursor: {
        at,
        key: null,
        top: typeof start?.top === "string" ? start.top : null,
        seen,
        future: ahead.found,
      },
      changes: [],
      more: false,
      refresh: false,
      note: ahead.far ? "source_watch_future" : null,
    };
  }
  // A cursor an earlier version moved past the clock comes back to it: what
  // it hid cannot be told, so open grids read the table again.
  const repaired = clock !== null && Number(reading?.ahead) === 1;
  const from = repaired ? clock : stored.at;
  const paging = repaired ? null : stored.key;
  const told = stored.future ?? {};
  const page = await run(
    buildWatchPage(
      table,
      column,
      from === null ? null : { value: from, key: paging },
      PAGE,
      clock ?? undefined,
    ),
  );
  const more = page.length >= PAGE;
  // Late commits land behind the cursor; not while catching up.
  const late = from !== null && paging === null ? await window(from) : null;
  const changes: Change[] = [];
  // The window, read again, holds every row it still has to compare; while
  // paging or past its limit, the rows already told stay known instead.
  const seen: Record<string, string> =
    late === null && Object.keys(stored.seen).length <= WINDOW_LIMIT * 2
      ? { ...stored.seen }
      : {};
  let top = stored.top;
  const changed = (id: string, mark: string) => {
    changes.push({
      op: pastTop(id, stored.top) ? "insert" : "update",
      id,
      mark,
    });
  };
  for (const row of late ?? []) {
    const id = String(row.id);
    const value = String(row.m);
    seen[id] = value;
    if (stored.seen[id] !== value && told[id] !== value) changed(id, value);
  }
  for (const row of page) {
    const id = String(row.id);
    const value = String(row.m);
    seen[id] = value;
    // A row told while it was dated ahead, which the clock has reached.
    if (told[id] !== value) changed(id, value);
    top = higher(top, id);
  }
  let future = told;
  let far = false;
  if (clock !== null && !more) {
    const ahead = await dated();
    future = ahead.found;
    far = ahead.far;
    for (const [id, value] of Object.entries(future)) {
      // Past a repaired cursor, these rows were already read once.
      if (!repaired && told[id] !== value) changed(id, value);
      top = higher(top, id);
    }
  }
  const last = page.at(-1);
  return {
    cursor: {
      at: last ? String(last.m) : from,
      // Paging inside a value: the next check goes on from this key.
      key: more && last ? keyOf(last, keySize) : null,
      top,
      seen,
      future,
    },
    changes: unique(changes),
    more,
    refresh: repaired,
    note: far || repaired ? "source_watch_future" : null,
  };
}

async function checkChangeTracking(
  run: Run,
  engine: EngineCatalog,
  stored: VersionCursor | null,
): Promise<CheckResult<VersionCursor>> {
  const table = engine.table;
  const keySize = table.external?.key.length ?? 0;
  const [now] = await run(buildChangeVersion(table));
  const current = text(now?.v);
  if (current === null) throw new AppError("source_watch_unavailable");
  if (!stored) {
    return {
      cursor: { version: current, resume: null },
      changes: [],
      more: false,
      refresh: false,
      note: null,
    };
  }
  const oldest = text(now?.min);
  if (oldest !== null && BigInt(stored.version) < BigInt(oldest)) {
    // SQL Server dropped changes it no longer keeps: start again from now.
    return {
      cursor: { version: current, resume: null },
      changes: [],
      more: false,
      refresh: true,
      note: "source_changes_expired",
    };
  }
  const rows = await run(
    buildChangeTracking(table, stored.version, current, stored.resume, PAGE),
  );
  const more = rows.length >= PAGE;
  const last = rows.at(-1);
  const changes = rows.map((row): Change => ({
    op: row.op === "I" ? "insert" : row.op === "D" ? "delete" : "update",
    id: String(row.id),
    own: Number(row.own) === 1,
  }));
  return {
    cursor:
      more && last
        ? {
            version: stored.version,
            resume: { version: String(last.v), key: keyOf(last, keySize) },
          }
        : { version: current, resume: null },
    changes: unique(changes),
    more,
    refresh: false,
    note: null,
  };
}

/** One change per row: the last one read. */
function unique(changes: readonly Change[]): Change[] {
  const byId = new Map<string, Change>();
  for (const change of changes) {
    const before = byId.get(change.id);
    // Added then changed within one check is still an addition, as the
    // row now stands.
    byId.set(
      change.id,
      before?.op === "insert" && change.op === "update"
        ? { ...change, op: "insert" }
        : change,
    );
  }
  return [...byId.values()];
}

/** Row events for webhooks and automations: one per row, or a count past the limit. */
function eventsOf(
  tableId: string,
  key: string[] | null,
  changes: readonly Change[],
): RowEvent[] {
  const at = new Date().toISOString();
  if (changes.length <= EVENT_LIMIT) {
    return changes.map((change) => ({
      tableId,
      event: change.op,
      rowId: change.id,
      key: key ?? undefined,
      source: "external",
      at,
    }));
  }
  const counts = new Map<Change["op"], number>();
  for (const change of changes) {
    counts.set(change.op, (counts.get(change.op) ?? 0) + 1);
  }
  return [...counts].map(([op, count]) => ({
    tableId,
    event: op,
    count,
    source: "external",
    at,
  }));
}

type WatchDeps = {
  db: Database;
  bus: Bus;
  log: (error: unknown, message: string) => void;
  /** Compares at once the sealed rows a check found changed (ADR 0033). */
  seals?: SealDeps;
};

/**
 * Checks one table, and says in how many seconds the next check runs, or
 * null when the table is no longer watched.
 */
export async function runWatch(
  deps: WatchDeps,
  tableId: string,
): Promise<number | null> {
  const watch = await deps.db
    .selectFrom("externalWatches as w")
    .innerJoin("dataTables as t", "t.id", "w.tableId")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .select([
      "w.method",
      "w.columnName",
      "w.intervalSeconds",
      "w.cursor",
      "w.version",
      "w.checkedAt",
      "t.sourceId",
      "t.externalKey as key",
      "t.deletedAt",
      "b.deletedAt as baseDeletedAt",
    ])
    .where("w.tableId", "=", tableId)
    .executeTakeFirst();
  // In the trash, the table or its base, or no longer watched: no next
  // check. A change seen there would be sent by the table's webhooks;
  // put back, the table is queued again within the minute.
  if (
    !watch?.sourceId ||
    watch.deletedAt !== null ||
    watch.baseDeletedAt !== null
  ) {
    return null;
  }
  const started = new Date();
  const interval = watch.intervalSeconds;
  let result: CheckResult<ColumnCursor | VersionCursor>;
  try {
    const { engine } = await loadEngine(deps.db, tableId, () => true);
    const column =
      watch.method === "column" && watch.columnName
        ? await watchColumnOf(deps.db, engine, watch.columnName)
        : null;
    result = await sourcePools().read<
      CheckResult<ColumnCursor | VersionCursor>
    >(watch.sourceId, (run) =>
      column
        ? checkColumn(run, engine, column, watch.cursor as ColumnCursor | null)
        : checkChangeTracking(
            run,
            engine,
            watch.cursor as VersionCursor | null,
          ),
    );
  } catch (error) {
    const code = error instanceof AppError ? error.code : "internal_error";
    if (!(error instanceof AppError)) deps.log(error, "external watch failed");
    await deps.db
      .updateTable("externalWatches")
      .set({ errorCode: code, errorAt: new Date() })
      .where("tableId", "=", tableId)
      .execute();
    // A source that is down is asked again, less often.
    return Math.min(interval * 4, 600);
  }

  // Rows TableurDB wrote meanwhile already sent their own events.
  const since = new Date(
    (watch.checkedAt ?? started).getTime() - OWN_WRITES_MARGIN_MS,
  );
  const before = (watch.cursor as ColumnCursor | null)?.undecided ?? [];
  const found = [...before, ...result.changes];
  const written = await writtenSince(
    deps.db,
    tableId,
    since,
    found
      .filter((change) => change.own === undefined)
      .map((change) => change.id),
  );
  const changes = unique(
    found.filter((change) => isOwn(change, written) === false),
  );
  const undecided = found.filter(
    (change) => isOwn(change, written) === undefined,
  );

  const counted = await deps.db.transaction().execute(async (tx) => {
    const moved = await tx
      .updateTable("externalWatches")
      .set({
        cursor:
          undecided.length > 0
            ? { ...result.cursor, undecided }
            : result.cursor,
        version: watch.version + 1,
        checkedAt: started,
        changes: changes.length,
        ...(changes.length > 0 ? { changedAt: started } : {}),
        errorCode: result.note,
        errorAt: result.note ? started : null,
      })
      .where("tableId", "=", tableId)
      .where("version", "=", watch.version)
      .executeTakeFirst();
    // Another check of this table counted first, or the settings changed.
    if (moved.numUpdatedRows === 0n) return false;
    for (const event of eventsOf(tableId, watch.key, changes)) {
      await addJob(tx, TASKS.rowEvents, { event });
    }
    return true;
  });
  if (!counted) return interval;

  const log = (error: unknown, message: string) => deps.log(error, message);
  if (result.refresh) {
    await publishRows(deps.bus, tableId, "refresh", [], (error) =>
      log(error, "realtime publish failed"),
    );
  }
  for (const op of ["insert", "update", "delete"] as const) {
    const rowIds = changes
      .filter((change) => change.op === op)
      .map((change) => change.id);
    if (rowIds.length > 0) {
      await announceRows(
        { db: deps.db, bus: deps.bus, log },
        tableId,
        op,
        rowIds,
      );
    }
  }
  if (deps.seals && changes.length > 0) {
    try {
      await checkSeals(deps.seals, {
        tableId,
        rowIds: changes.map((change) => change.id),
      });
    } catch (error) {
      log(error, "seal check failed");
    }
  }
  if (result.more) return CATCH_UP_SECONDS;
  return undecided.length > 0
    ? Math.min(interval, UNDECIDED_SECONDS)
    : interval;
}

/** What TableurDB wrote of a row lately. */
type Written = {
  /** The column's value each write that was kept left, as it read it again. */
  marks: Set<string>;
  /** Whether one has yet to end: nothing says if it was kept, nor its value. */
  open: boolean;
};

/** TableurDB's writes of these rows since `since`, by the row's id. */
async function writtenSince(
  db: Database,
  tableId: string,
  since: Date,
  ids: readonly string[],
): Promise<Map<string, Written>> {
  const found = new Map<string, Written>();
  // An added row has its id in the step that applied it only.
  const rowId = sql<string>`coalesce(w.row_id, a.detail ->> 'rowId')`;
  for (let start = 0; start < ids.length; start += 500) {
    const chunk = ids.slice(start, start + 500);
    const written = await db
      .selectFrom("externalWrites as w")
      .leftJoin("externalWriteSteps as a", (join) =>
        join.onRef("a.writeId", "=", "w.id").on("a.step", "=", "applied"),
      )
      .select([
        rowId.as("rowId"),
        sql<string | null>`a.detail ->> 'mark'`.as("mark"),
        sql<boolean>`not exists (
          select from external_write_steps s where s.write_id = w.id)`.as(
          "open",
        ),
      ])
      .where("w.tableId", "=", tableId)
      .where("w.requestedAt", ">=", since)
      .where(rowId, "in", chunk)
      .execute();
    for (const row of written) {
      const kept = found.get(row.rowId) ?? { marks: new Set(), open: false };
      if (row.mark !== null) kept.marks.add(row.mark);
      kept.open ||= row.open;
      found.set(row.rowId, kept);
    }
  }
  return found;
}

/**
 * Whether TableurDB made a change: by Change Tracking's word, or by the value
 * its write read. One that was refused, or that left the client's row as it
 * was, made none. Undefined while a write of the row has yet to end.
 */
function isOwn(
  change: Change,
  written: ReadonlyMap<string, Written>,
): boolean | undefined {
  if (change.own !== undefined) return change.own;
  const row = written.get(change.id);
  if (!row) return false;
  if (change.mark !== undefined && row.marks.has(change.mark)) return true;
  return row.open ? undefined : false;
}

/** The column a table is watched by, in its declared type. */
async function watchColumnOf(
  db: Database,
  engine: EngineCatalog,
  name: string,
): Promise<WatchColumn> {
  const physical = engine.table.columns.find(
    (item) => item.physical?.name === name,
  )?.physical;
  return {
    name,
    type: physical?.type ?? (await columnType(db, engine.table.id, name)),
  };
}

/**
 * How a write to a client's table leaves its mark for the checks that
 * watch it: the column they read, which the write reads again before it
 * commits, or Change Tracking, which keeps the write's context.
 */
export async function watchForWrites(
  db: Database,
  engine: EngineCatalog,
): Promise<{ column: WatchColumn | null; tracked: boolean }> {
  const watch = await db
    .selectFrom("externalWatches")
    .select(["method", "columnName"])
    .where("tableId", "=", engine.table.id)
    .executeTakeFirst();
  if (watch?.method === "change_tracking") {
    return { column: null, tracked: true };
  }
  return {
    column:
      watch?.method === "column" && watch.columnName
        ? await watchColumnOf(db, engine, watch.columnName)
        : null,
    tracked: false,
  };
}

async function columnType(
  db: Database,
  tableId: string,
  physicalName: string,
): Promise<string> {
  const row = await db
    .selectFrom("dataColumns")
    .select("externalType")
    .where("tableId", "=", tableId)
    .where("physicalName", "=", physicalName)
    .executeTakeFirst();
  if (!row?.externalType) throw new AppError("source_watch_column");
  return row.externalType;
}

/** Every watched table has a check queued: after a restart, or a failed job. */
export async function ensureWatches(db: Database): Promise<void> {
  const watched = await db
    .selectFrom("externalWatches as w")
    .innerJoin("dataTables as t", "t.id", "w.tableId")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .select("w.tableId")
    .where("t.deletedAt", "is", null)
    .where("b.deletedAt", "is", null)
    .execute();
  for (const { tableId } of watched) {
    await queueWatch(db, tableId, 0, "preserve_run_at");
  }
}
