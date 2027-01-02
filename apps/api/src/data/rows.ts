import {
  cutTo,
  type AggregateItem,
  AppError,
  type AuditRole,
  type Permission,
  assertProved,
  findAllowedTransition,
  type TransitionSignature,
  isBlankCell,
  transitionKeyForStatus,
  buildAggregates,
  buildNextRowNumber,
  aggregateOfNothing,
  buildSummary,
  buildCountRows,
  buildDelete,
  buildExistingIds,
  buildGroupCounts,
  buildInserts,
  buildMoveRows,
  type FieldStamp,
  type KeptRowStamp,
  buildOrderLock,
  buildReadCells,
  buildReadRows,
  buildReadStatus,
  buildReadStatuses,
  buildLockForRowWrite,
  buildMatchKeys,
  buildReadFileHolders,
  buildFindLaterWrite,
  buildFindOthersMoves,
  buildFindOthersWork,
  buildReadHeldCells,
  buildReadHolders,
  buildReadWrites,
  buildRestoreRow,
  readUnderNamesNow,
  restoredCell,
  buildSetLink,
  buildRowPlaces,
  buildSetStatus,
  buildUpdate,
  cellText,
  type CellValue,
  type ColumnConfig,
  compareCodeUnits,
  eachRecord,
  ofRecord,
  type EngineCatalog,
  type EngineColumn,
  hasLiveDefault,
  isListType,
  isTimeZone,
  liveDefaults,
  isStampColumn,
  isWritableType,
  describeColumns,
  MAX_GROUPS,
  MAX_READ_LIMIT,
  MAX_SUMMARY_FIGURES,
  type NamedBy,
  type ParameterizedSql,
  readsComputedText,
  type ReadSpec,
  type RowPlace,
  sameAsSeen,
  sameCell,
  selectOptionNames,
  placeTarget,
  rowAfter,
  type WriteColumn,
  withExactNumbers,
  type FilterGroup,
  keysIn,
  ownValue,
  rowChecks,
  rowHidden,
  buildRowOrder,
  buildRowPlace,
  rowCursor,
} from "@tableurdb/core";
import { type RawBuilder, sql } from "kysely";
import { reachersOf } from "./attributions.js";
import {
  inSnapshot,
  ReaderLeft,
  readWithin,
  runStatement,
  type Database,
  type StatementStream,
} from "@tableurdb/db";
import { noteExactTotal } from "../observability.js";
import { rowsBytes, rowsWithin, type ReadBudget } from "../read-budget.js";
import {
  applyControlPlaneReadSpec,
  type ShownAmong,
} from "../sources/control-plane-read-filter.js";
import { loadEnrichmentValues } from "../sources/enrichment-values.js";
import type { SummaryEvent } from "../queue/jobs.js";
import {
  runRows,
  withAudit,
  type AuditContext,
  type AuditTx,
} from "./audit-context.js";
import {
  CIRCUIT_SOURCE,
  closedStates,
  loadTableCircuit,
} from "./status-circuits.js";
import { replacedSince } from "../sources/kept-rows.js";
import { sourcePools } from "../sources/pools.js";
import {
  assertOpen,
  detachLinks,
  hasLinks,
  isLinkMarker,
  JUNCTIONS_KEPT,
  LinkLists,
  type LinkMap,
  linkMapOf,
  linkMarker,
  linksForRestore,
  namedByRows,
  planOwnKeys,
  reattachLinks,
  recordKeyReturns,
} from "./row-links.js";
import { everRenamed, renamesSince } from "./option-renames.js";
import { postgresCode } from "./pg-error.js";
import { keepingStamps, stampsOf } from "./field-stamps.js";
import { liveColumn } from "./live.js";
import { exactInstant, HISTORY_PAGE } from "../trail-cursor.js";
import { claimStagedAttachments } from "./staged-attachments.js";
import { readGateSettings } from "../settings.js";

const READ_TIMEOUT = "15s";

/** The same for a whole table put in order: once, for all of its pages. */
const ORDER_TIMEOUT = "60s";

/**
 * What a scroll to a row waits for its place: past it, it stays unknown. A
 * client's live table is held to its source's own limit.
 */
const PLACE_TIMEOUT = "2s";

export type RowRecord = Record<string, unknown> & { id: string };

/**
 * The sequence number and the place rows keep from where they came from (a
 * snapshot): one each per row, in the rows' order.
 */
export type KeptOrder = {
  seqs?: readonly string[];
  positions?: readonly string[];
  /** Their dates and authors, from a copy the instance made (ADR 0117). */
  stamps?: readonly KeptRowStamp[];
  /** The table's columns that keep the last change of chosen fields. */
  followed?: readonly FieldStamp[];
};

export type WriteContext = {
  userId: string;
  tableId: string;
  physicalName: string;
  baseId: string;
  reason: string | null;
  source: string;
  /** How many automations led to this write. */
  depth?: number;
  /**
   * New rows are written as any other, checked by the database and by their
   * rules, then taken back: nothing of them stays, and none is returned.
   */
  trial?: boolean;
  /**
   * One event for the whole operation, such as an import, instead of one
   * event per row; false for none at all.
   */
  events?: false | { summary: SummaryEvent };
  /**
   * Files a public form's link sent before the answer (ADR 0062), made the
   * table's own in the transaction that writes the row.
   */
  claim?: { shareId: string; keys: readonly string[] };
  /**
   * What the transaction that writes these rows writes too, once they are
   * written: their links; where an import stands in its file (ADR 0149), so
   * that it says exactly what was kept. A new row is held to its checks and
   * to its writer's rule after it.
   */
  also?: (tx: AuditTx, rowIds: readonly string[]) => Promise<void>;
  /** The link fields `also` writes on new rows. */
  linked?: readonly string[];
  /**
   * What the transaction that updates rows does once they are locked and
   * found as their writer saw them, before any is written; that deletes
   * rows, before any is locked.
   */
  first?: ((tx: AuditTx) => Promise<void>) | undefined;
  /** Told by what number the trail knows the write (`AuditContext`). */
  changed?: ((change: string) => void) | undefined;
  /**
   * The change these rows are deleted or put back to undo: refused when
   * another write has touched one of them since.
   */
  undoes?: string | undefined;
  /**
   * What a new row takes in the fields its writer says nothing of
   * (`bornValues`). It is the field's setting, not the writer's word: no
   * rule on what they may write is asked of it.
   */
  born?: Readonly<Record<string, CellValue>>;
};

export function writeColumns(engine: EngineCatalog): WriteColumn[] {
  return engine.table.columns
    .filter((column) => isWritableType(column.fieldType))
    .map((column) => ({
      name: column.name,
      fieldType: column.fieldType,
      config: column.config,
      ...(column.givesBack ? { givesBack: true } : {}),
    }));
}

export function safeTimeZone(value: string | undefined): string {
  return value && isTimeZone(value) ? value : "UTC";
}

/**
 * Runs read statements in one transaction with a statement timeout: in
 * TableurDB's database, or in the client's for an external table, which
 * its source's pool reads read-only.
 */
export async function readTransaction<T>(
  db: Database,
  engine: EngineCatalog,
  body: (
    run: (statement: ParameterizedSql) => Promise<Record<string, unknown>[]>,
    /** On TableurDB's own database, where a read can stop part way. */
    stream?: StatementStream,
  ) => Promise<T>,
  timeout: string = READ_TIMEOUT,
): Promise<T> {
  const external = engine.table.external;
  // A synced table's copy is in TableurDB's database (ADR 0034).
  if (external && !external.synced) {
    return sourcePools().read(external.sourceId, body, {
      primary: engine.primary === true,
    });
  }
  return readWithin(db, timeout, body).catch((error: unknown) => {
    if (error instanceof ReaderLeft) {
      throw new AppError("request_closed", { cause: error });
    }
    // Stopped by its time limit: said as such, with a code a client can
    // act on, and not as a fault of the server.
    throw isStatementTimeout(error)
      ? new AppError("read_timeout", { cause: error })
      : error;
  });
}

/**
 * A read of a table's rows. Oracle raises on texts joined past what its
 * text holds, and stops the whole statement for one row: the read is then
 * done again with each join tested first, which leaves that row's join
 * blank and tells why in its cell. The test writes every joined text
 * again, so no first read carries it.
 */
export async function guardingLongJoins<T>(
  engine: EngineCatalog,
  read: (engine: EngineCatalog) => Promise<T>,
): Promise<T> {
  try {
    return await read(engine);
  } catch (error) {
    if (engine.guardedJoins || !isTextTooLong(error)) throw error;
  }
  return read({ ...engine, guardedJoins: true });
}

function isTextTooLong(error: unknown): boolean {
  return error instanceof AppError && error.code === "source_text_too_long";
}

/** Rows taken from the server at a time, each lot counted before the next. */
const BUDGET_CHUNK_ROWS = 16;

/** Times a count only when the caller asked for every row, not a cap. */
async function counted<T>(exact: boolean, run: () => Promise<T>): Promise<T> {
  if (!exact) return run();
  const started = performance.now();
  try {
    return await run();
  } finally {
    noteExactTotal((performance.now() - started) / 1000);
  }
}

/** A row at a time where a formula's text can make one row long. */
function chunkFor(page: Parameters<typeof readsComputedText>[0]): number {
  return readsComputedText(page) ? 1 : BUDGET_CHUNK_ROWS;
}

/**
 * A page under what the request may hold (ADR 0110). On TableurDB's own
 * database it is read a few rows at a time, and the rows past the limit
 * never reach memory. A client's database answers whole: its rows are
 * counted once read, before anything is built from them.
 */
async function pageRows(
  statement: ParameterizedSql,
  run: (statement: ParameterizedSql) => Promise<Record<string, unknown>[]>,
  stream: StatementStream | undefined,
  budget: ReadBudget | undefined,
  chunkRows: number = BUDGET_CHUNK_ROWS,
): Promise<Record<string, unknown>[]> {
  if (!budget) return run(statement);
  if (!stream) {
    const whole = await run(statement);
    budget.take(rowsBytes(whole));
    return whole;
  }
  const rows: Record<string, unknown>[] = [];
  for await (const chunk of stream(statement, chunkRows)) {
    budget.take(rowsBytes(chunk));
    for (const row of chunk) rows.push(row);
  }
  return rows;
}

export type GroupRow = {
  keys: unknown[];
  depth: number;
  count: number;
  /** Where the group's rows start in the read's order, from 0. */
  start?: number;
};

type GroupsWanted = "none" | "counts" | "starts";

/**
 * The groups as a read returns them. Starts are kept only when every
 * group's rows follow each other: otherwise a grid could not place its
 * headers from them, and lays them out from the rows it reads.
 */
function groupRows(
  rows: readonly Record<string, unknown>[],
  levels: number,
  starts: boolean,
): GroupRow[] {
  const groups = rows.map((row) => ({
    keys: Array.from(
      { length: levels },
      (_, index) => row[`k${index}`] ?? null,
    ),
    depth: Number(row.depth),
    count: Number(row.count),
    start: Number(row.start),
    span: Number(row.span),
  }));
  const placed =
    starts &&
    groups.every(
      (group) =>
        Number.isSafeInteger(group.start) && group.span === group.count,
    );
  return groups.map(({ keys, depth, count, start }) =>
    placed ? { keys, depth, count, start } : { keys, depth, count },
  );
}

/**
 * A table read whole is counted up to this many rows, by its statistics,
 * and its total estimated past it, unless its reader asks for another
 * number (`countUpTo`): a screen draws its first page sooner, and says
 * "about".
 */
const COUNTED_UP_TO = 10_000;

/**
 * A page's total where nothing counted it: the statistics', which may be
 * old. The page knows better on one side: there are at least the rows it
 * has passed, and no more than those it skipped once it finds none.
 */
export function likelyTotal(
  estimate: number | null,
  seen: number,
  read: number,
): number {
  return read > 0
    ? Math.max(estimate ?? 0, seen)
    : Math.min(estimate ?? seen, seen);
}

function parseEstimate(
  row: Record<string, unknown> | undefined,
): number | null {
  const rows = Number(row?.rows ?? Number.NaN);
  return Number.isFinite(rows) && rows >= 0 ? rows : null;
}

/**
 * A native TableurDB table's row count from PostgreSQL's statistics:
 * cheap once the table has been analyzed. Null when the relation is
 * missing from the catalog (should not happen for a live table).
 */
async function estimateNativeRows(
  db: Database,
  engine: EngineCatalog,
): Promise<number | null> {
  const [row] = await runStatement(db, {
    text: `select c.reltuples::bigint as "rows" from pg_class c where c.oid = to_regclass($1) and c.relkind in ('r', 'p')`,
    values: [engine.table.physicalName],
  });
  return parseEstimate(row);
}

/**
 * A client table's row count from its engine's statistics: cheap, and
 * close once the engine has analyzed the table. Null when it has none (a
 * view, a table never analyzed).
 */
async function estimateRows(
  db: Database,
  engine: EngineCatalog,
): Promise<number | null> {
  const external = engine.table.external;
  if (!external) return estimateNativeRows(db, engine);
  const values = [external.schema, external.name];
  const text =
    external.dialect === "postgres"
      ? `select c.reltuples::bigint as "rows" from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relname = $2 and c.relkind in ('r', 'p')`
      : external.dialect === "sqlserver"
        ? `select sum(p.rows) as "rows" from sys.partitions p where p.object_id = object_id(quotename($1) + '.' + quotename($2)) and p.index_id in (0, 1)`
        : external.dialect === "oracle"
          ? `select num_rows as "rows" from all_tables where owner = $1 and table_name = $2`
          : `select table_rows as "rows" from information_schema.tables where table_schema = $1 and table_name = $2 and table_type = 'BASE TABLE'`;
  const [row] = await readTransaction(db, engine, (run) =>
    run({ text, values }),
  );
  return parseEstimate(row);
}

/**
 * Runs `body`'s reads in one snapshot of TableurDB's database, so a row
 * written meanwhile is in all of them or none, or in the transaction it is
 * already in. A client's live rows are read where they live, one statement
 * after another. Like any read, they stop once their reader has left.
 */
export function inOneSnapshot<T>(
  db: Database,
  engine: EngineCatalog,
  body: (within: Database) => Promise<T>,
): Promise<T> {
  const live = engine.table.external && !engine.table.external.synced;
  if (live || db.isTransaction) return body(db);
  return inSnapshot(db, body);
}

/** Tells apart the cursors of whole reads made in one transaction. */
let wholeReads = 0;

/**
 * The ids of every row a read keeps, in its order, a page at a time: the rows
 * are put in order once, by the server, and stay so for each page asked.
 * Inside a transaction (`inOneSnapshot`), of a table kept in TableurDB's own
 * database.
 */
export async function* idsInOrder(
  db: Database,
  engine: EngineCatalog,
  spec: Parameters<typeof buildRowOrder>[1],
): AsyncGenerator<string[]> {
  // A copy's filter on a field TableurDB keeps beside it names rows, as a
  // page's does.
  const kept = engine.table.external
    ? await applyControlPlaneReadSpec(
        db,
        engine,
        { ...spec, limit: 1 },
        shownAmong(db, engine),
      )
    : spec;
  if (kept === null) return;
  wholeReads += 1;
  const cursor = rowCursor(`tableurdb_whole_read_${String(wholeReads)}`);
  const ask = (statement: ParameterizedSql) =>
    readTransaction(db, engine, (run) => run(statement), ORDER_TIMEOUT);
  await ask(cursor.open(buildRowOrder(engine, kept)));
  try {
    for (;;) {
      const page = await ask(cursor.next);
      if (page.length > 0) yield page.map((row) => String(row.id));
      if (page.length < MAX_READ_LIMIT) return;
    }
  } finally {
    // After a failure the transaction ends, and its cursor with it.
    await ask(cursor.close).catch(() => undefined);
  }
}

/**
 * How many rows a read gives before one of them, or null where it does not
 * keep it. Undefined when that is not known: finding out would take longer
 * than a scroll waits. It numbers every row, which a client's database is not
 * asked of a large table: one of unknown size (a view, a table never
 * analyzed) is counted first.
 */
export async function rowPlace(
  db: Database,
  engine: EngineCatalog,
  spec: ReadSpec,
  rowId: string,
): Promise<number | null | undefined> {
  const { external } = engine.table;
  const live = external !== undefined && !external.synced;
  try {
    const estimate = live ? await estimateRows(db, engine) : null;
    if (estimate !== null && estimate > COUNTED_UP_TO) return undefined;
    const kept = external
      ? await applyControlPlaneReadSpec(
          db,
          engine,
          spec,
          shownAmong(db, engine),
        )
      : spec;
    if (kept === null) return null;
    return await guardingLongJoins(engine, (guarded) =>
      readTransaction(
        db,
        guarded,
        async (run) => {
          if (live && estimate === null) {
            const [all] = await run(buildCountRows(guarded, kept));
            if (Number(all?.total ?? 0) > COUNTED_UP_TO) return undefined;
          }
          const [row] = await run(buildRowPlace(guarded, kept, rowId));
          const before = row?.before ?? null;
          return before === null ? null : Number(before);
        },
        PLACE_TIMEOUT,
      ),
    );
  } catch (error) {
    if (ranOutOfTime(error)) return undefined;
    throw error;
  }
}

/** True when a read keeps every row of its table: no filter, search, or rule. */
function readsEveryRow(engine: EngineCatalog, spec: ReadSpec): boolean {
  return (
    !spec.filter?.conditions.length &&
    !spec.within &&
    !spec.search &&
    !spec.rowIds &&
    !spec.linkedFrom &&
    !spec.behind &&
    !spec.excludeRowIds?.length &&
    spec.firstOfGroups === undefined &&
    !engine.access?.rowFilter(engine.table.id)
  );
}

export async function readPage(
  db: Database,
  engine: EngineCatalog,
  spec: ReadSpec,
  options: {
    total: boolean;
    /** Rows past which a whole table's total is estimated; none if infinite. */
    countUpTo?: number;
    groups?: GroupsWanted;
    /**
     * Groups only if they are counted within the time limit: past it, the
     * page answers its rows and none.
     */
    groupsInTime?: boolean;
    budget?: ReadBudget;
  },
): Promise<{
  rows: RowRecord[];
  total: number | null;
  totalEstimated: boolean;
  groups: GroupRow[];
}> {
  if (engine.table.external) {
    return guardingLongJoins(engine, (guarded) =>
      readExternalPage(db, guarded, spec, options),
    );
  }
  const page = buildReadRows(engine, spec);
  const wanted = options.groups ?? "counts";
  const starts = wanted === "starts";
  const grouped =
    wanted === "none" ? null : buildGroupCounts(engine, spec, { starts });
  // The page and its total share one transaction: a second one paid for
  // its own beginning and end. A count that times out leaves the page its
  // answer, with the estimate. In a transaction that holds other reads
  // (`inOneSnapshot`) it runs under a savepoint and rolls back to it, so
  // the next read still answers; in the page's own nothing follows it.
  const shared = db.isTransaction;
  const { countUpTo = COUNTED_UP_TO } = options;
  return readTransaction(db, engine, async (run, stream) => {
    const rows = (await pageRows(
      page,
      run,
      stream,
      options.budget,
      chunkFor(page),
    )) as RowRecord[];
    let groups: GroupRow[] = [];
    if (grouped) {
      const { groupsInTime = false } = options;
      // The total is read after them: the transaction must outlive a stop.
      if (groupsInTime)
        await run({ text: "savepoint page_groups", values: [] });
      try {
        groups = groupRows(
          await pageRows(grouped, run, stream, options.budget, chunkFor(page)),
          spec.groupBy?.length ?? 0,
          starts,
        );
      } catch (error) {
        if (!groupsInTime || !isStatementTimeout(error)) throw error;
        await run({ text: "rollback to savepoint page_groups", values: [] });
      }
    }
    if (!options.total) {
      return { rows, total: null, totalEstimated: false, groups };
    }
    const seen = (spec.offset ?? 0) + rows.length;
    // A page shorter than its limit read the last of its rows: with those
    // before it, they are the count, and nothing is asked again. An empty
    // page past an offset says nothing of how many rows came before it.
    if (rows.length < spec.limit && (rows.length > 0 || seen === 0)) {
      return { rows, total: seen, totalEstimated: false, groups };
    }
    const estimate = readsEveryRow(engine, spec)
      ? parseEstimate(
          (
            await run({
              text: `select c.reltuples::bigint as "rows" from pg_class c where c.oid = to_regclass($1) and c.relkind in ('r', 'p')`,
              values: [engine.table.physicalName],
            })
          )[0],
        )
      : null;
    if (estimate !== null && estimate >= countUpTo) {
      return {
        rows,
        total: likelyTotal(estimate, seen, rows.length),
        totalEstimated: true,
        groups,
      };
    }
    if (shared) await run({ text: "savepoint page_total", values: [] });
    try {
      const [row] = await counted(countUpTo === Infinity, () =>
        run(buildCountRows(engine, spec)),
      );
      return {
        rows,
        total: Number(row?.total ?? 0),
        totalEstimated: false,
        groups,
      };
    } catch (error) {
      if (!isStatementTimeout(error)) throw error;
      if (shared) {
        await run({ text: "rollback to savepoint page_total", values: [] });
      }
      return {
        rows,
        total: likelyTotal(estimate, seen, rows.length),
        totalEstimated: true,
        groups,
      };
    }
  });
}

/**
 * How many rows of a native table a read keeps. Same rule as external
 * tables: an unfiltered large table gives the planner's estimate instead
 * of paying for COUNT(*) each time, up to the number `countUpTo` gives.
 */
async function nativeTotal(
  db: Database,
  engine: EngineCatalog,
  spec: ReadSpec,
  options: { seen: number; countUpTo: number },
): Promise<{ total: number; estimated: boolean }> {
  const estimate = readsEveryRow(engine, spec)
    ? await estimateNativeRows(db, engine)
    : null;
  if (estimate !== null && estimate >= options.countUpTo) {
    // Statistics taken before the table grew may say fewer rows than the
    // page has passed: never fewer than those.
    return { total: Math.max(estimate, options.seen), estimated: true };
  }
  try {
    const [row] = await readTransaction(db, engine, (run) =>
      run(buildCountRows(engine, spec)),
    );
    return { total: Number(row?.total ?? 0), estimated: false };
  } catch (error) {
    // A count stopped by the read's time limit falls back to the
    // estimate (or at least the rows already seen) rather than failing
    // the whole read.
    if (!isReadTimeout(error)) throw error;
    return { total: Math.max(estimate ?? 0, options.seen), estimated: true };
  }
}

/**
 * How many rows of a native table its reader sees, every one of them
 * (their row rules applied): estimated past `COUNTED_UP_TO`.
 */
export function countVisibleRows(
  db: Database,
  engine: EngineCatalog,
): Promise<{ total: number; estimated: boolean }> {
  return nativeTotal(
    db,
    engine,
    { limit: 1 },
    { seen: 0, countUpTo: COUNTED_UP_TO },
  );
}

function isReadTimeout(error: unknown): boolean {
  return error instanceof AppError && error.code === "read_timeout";
}

/** The same of a client's database, at its source's limit. */
function isSourceTimeout(error: unknown): boolean {
  return error instanceof AppError && error.code === "source_timeout";
}

/** Either: a client's table may be read there or from its copy. */
export function ranOutOfTime(error: unknown): boolean {
  return isReadTimeout(error) || isSourceTimeout(error);
}

/** PostgreSQL's 57014: the statement ran past its `statement_timeout`. */
function isStatementTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String(error.code) : "";
  const message = "message" in error ? String(error.message) : "";
  return code === "57014" || /statement timeout/i.test(message);
}

/**
 * Fields TableurDB keeps for a client's rows in its own database (ADR
 * 0046), merged into a page read from the client. Only the fields the read
 * asked for, and never one the reader may not see.
 */
async function mergeControlPlane(
  db: Database,
  engine: EngineCatalog,
  rows: RowRecord[],
  fields: readonly string[] | undefined,
): Promise<RowRecord[]> {
  const asked = fields ? new Set(fields) : null;
  const control = engine.table.columns.filter(
    (column) =>
      column.physical?.controlPlane === true &&
      (asked === null || asked.has(column.name)) &&
      !engine.access?.hidden(engine.table.id, column.name),
  );
  if (control.length === 0 || rows.length === 0) return rows;
  const bags = await loadEnrichmentValues(
    db,
    engine.table.id,
    rows.map((row) => row.id),
  );
  return rows.map((row) => {
    const bag = bags.get(row.id);
    if (!bag) return row;
    const next: RowRecord = { ...row };
    for (const column of control) {
      // A field shown on some rows reads empty on the others (ADR 0144).
      if (Object.hasOwn(bag, column.id) && !rowHidden(row, column.name)) {
        next[column.name] = bag[column.id];
      }
    }
    return next;
  });
}

/**
 * A page of a client table (ADR 0005). Its count runs apart from the
 * page: a large table read whole shows the total its engine's statistics
 * estimate, and a count that runs past the source's time limit falls back
 * to that estimate rather than failing the page.
 */
async function readExternalPage(
  db: Database,
  engine: EngineCatalog,
  spec: ReadSpec,
  options: {
    total: boolean;
    /** Rows past which a whole table's total is estimated; none if infinite. */
    countUpTo?: number;
    groups?: GroupsWanted;
    groupsInTime?: boolean;
    budget?: ReadBudget;
  },
): Promise<{
  rows: RowRecord[];
  total: number | null;
  totalEstimated: boolean;
  groups: GroupRow[];
}> {
  const clientSpec = await applyControlPlaneReadSpec(
    db,
    engine,
    spec,
    shownAmong(db, engine),
  );
  if (clientSpec === null) {
    return {
      rows: [],
      total: options.total ? 0 : null,
      totalEstimated: false,
      groups: [],
    };
  }
  const page = buildReadRows(engine, clientSpec);
  const wanted = options.groups ?? "counts";
  const starts = wanted === "starts";
  const grouped =
    wanted === "none" ? null : buildGroupCounts(engine, clientSpec, { starts });
  let read: RowRecord[] | undefined;
  const { rows, groups } = await readTransaction(
    db,
    engine,
    async (run, stream) => {
      read = (await pageRows(
        page,
        run,
        stream,
        options.budget,
        chunkFor(page),
      )) as RowRecord[];
      return {
        rows: read,
        groups: grouped
          ? groupRows(
              await pageRows(
                grouped,
                run,
                stream,
                options.budget,
                chunkFor(page),
              ),
              clientSpec.groupBy?.length ?? 0,
              starts,
            )
          : [],
      };
    },
  ).catch((error: unknown) => {
    // The rows were read, and only their groups stopped.
    if (!options.groupsInTime || !read || !ranOutOfTime(error)) throw error;
    return { rows: read, groups: [] };
  });
  const merged = await mergeControlPlane(db, engine, rows, clientSpec.fields);
  if (!options.total)
    return { rows: merged, total: null, totalEstimated: false, groups };
  const seen = (clientSpec.offset ?? 0) + merged.length;
  // As for a native table: a page shorter than its limit read the last row.
  if (merged.length < clientSpec.limit && (merged.length > 0 || seen === 0)) {
    return { rows: merged, total: seen, totalEstimated: false, groups };
  }
  const estimate = readsEveryRow(engine, clientSpec)
    ? await estimateRows(db, engine)
    : null;
  if (estimate !== null && estimate >= (options.countUpTo ?? COUNTED_UP_TO)) {
    return {
      rows: merged,
      total: likelyTotal(estimate, seen, merged.length),
      totalEstimated: true,
      groups,
    };
  }
  try {
    const exact = (options.countUpTo ?? COUNTED_UP_TO) === Infinity;
    const [row] = await readTransaction(db, engine, (run) =>
      counted(exact, () => run(buildCountRows(engine, clientSpec))),
    );
    return {
      rows: merged,
      total: Number(row?.total ?? 0),
      totalEstimated: false,
      groups,
    };
  } catch (error) {
    if (!isSourceTimeout(error)) throw error;
    return {
      rows: merged,
      total: likelyTotal(estimate, seen, merged.length),
      totalEstimated: true,
      groups,
    };
  }
}

export async function readByIds(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
  timeZone: string,
  fields: readonly string[] | undefined = visibleFields(engine),
  budget?: ReadBudget,
): Promise<RowRecord[]> {
  const rows = await guardingLongJoins(engine, (guarded) => {
    const statement = buildReadRows(guarded, {
      rowIds,
      limit: Math.min(Math.max(rowIds.length, 1), 1000),
      timeZone,
      ...(fields ? { fields } : {}),
    });
    return readTransaction(
      db,
      guarded,
      async (run, stream) =>
        (await pageRows(
          statement,
          run,
          stream,
          budget,
          chunkFor(statement),
        )) as RowRecord[],
    );
  });
  return mergeControlPlane(db, engine, rows, fields);
}

/** The most a list says of a row by its title. */
const TITLE_CHARS = 200;

/**
 * What a list names a row by: its primary field, or its identifier when
 * that is empty, as the engine gives it to a reader who is not shown it.
 */
export function rowTitle(
  engine: EngineCatalog,
  row: Readonly<Record<string, unknown>> & { id: string },
): string {
  const named = engine.table.primaryColumn;
  const title = named ? cellText(ownValue(row, named)) : "";
  return cutTo(title, TITLE_CHARS) || row.id;
}

/** Of these rows, those this engine's reader reads, each with its title. */
export async function rowTitles(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
): Promise<Map<string, string>> {
  const named = engine.table.primaryColumn;
  const titles = new Map<string, string>();
  // As many as a read gives at once: a history may name more.
  for (let from = 0; from < rowIds.length; from += MAX_READ_LIMIT) {
    const some = rowIds.slice(from, from + MAX_READ_LIMIT);
    const rows = await readByIds(db, engine, some, "UTC", named ? [named] : []);
    for (const row of rows) titles.set(row.id, rowTitle(engine, row));
  }
  return titles;
}

/**
 * The fields of the engine's table the reader may see, in order, or
 * `requested` unchanged when no field rule applies. Responses leave hidden
 * fields out entirely; the engine compiles them to empty as well.
 */
export function visibleFields(
  engine: EngineCatalog,
  requested?: readonly string[],
): readonly string[] | undefined {
  const access = engine.access;
  if (!access) return requested;
  const names = requested ?? engine.table.columns.map((column) => column.name);
  return names.filter((name) => !access.hidden(engine.table.id, name));
}

/**
 * Of these files, those that sit in an attachment field the reader may see,
 * on a row where they see it. Rows are found on the physical table, then
 * read through the engine so the row rules apply.
 */
export async function filesShown(
  db: Database,
  engine: EngineCatalog,
  keys: readonly string[],
  /** Only this field, when the caller names one. */
  only?: string,
): Promise<ReadonlySet<string>> {
  const access = engine.access;
  const id = engine.table.id;
  // A field shown on some rows only holds the file there (ADR 0144): each
  // field is asked on the rows that show it.
  const byRule = new Map<
    string,
    { rule: FilterGroup | undefined; names: string[] }
  >();
  for (const column of engine.table.columns) {
    if (
      column.fieldType !== "attachment" ||
      (only !== undefined && column.name !== only) ||
      access?.hidden(id, column.name)
    ) {
      continue;
    }
    const rule = access?.shownOn?.(id, column.name);
    const ruleKey = rule ? JSON.stringify(rule) : "";
    const entry = byRule.get(ruleKey) ?? { rule, names: [] };
    entry.names.push(column.name);
    byRule.set(ruleKey, entry);
  }
  const shown = new Set<string>();
  for (const { rule, names } of byRule.values()) {
    const left = [...new Set(keys)].filter((key) => !shown.has(key));
    if (left.length === 0) break;
    const holders = await runStatement<{ key: string; id: string }>(
      db,
      buildReadFileHolders({
        table: engine.table.physicalName,
        columns: names,
        keys: left,
      }),
    );
    const scoped = rule ? keptBy(engine, rule) : engine;
    const rowIds = [...new Set(holders.map((holder) => holder.id))];
    const seen = new Set<string>();
    for (let start = 0; start < rowIds.length; start += MAX_READ_LIMIT) {
      const chunk = rowIds.slice(start, start + MAX_READ_LIMIT);
      for (const row of await rowsInScope(db, scoped, chunk, "rows.read")) {
        seen.add(row);
      }
    }
    for (const holder of holders) {
      if (seen.has(holder.id)) shown.add(holder.key);
    }
  }
  return shown;
}

/** True when a field or row rule restricts the reader on the engine's table. */
export function hasRules(engine: EngineCatalog): boolean {
  const access = engine.access;
  if (!access) return false;
  const id = engine.table.id;
  return (
    access.rowFilter(id) !== undefined ||
    engine.table.columns.some(
      (column) =>
        access.hidden(id, column.name) ||
        access.readOnly(id, column.name) ||
        access.shownOn?.(id, column.name) !== undefined,
    )
  );
}

/** Refuses a write naming a field the writer may only read, or not see. */
export function assertFieldsWritable(
  engine: EngineCatalog,
  names: Iterable<string>,
): void {
  const access = engine.access;
  if (!access) return;
  const id = engine.table.id;
  for (const name of names) {
    if (access.hidden(id, name) || access.readOnly(id, name)) {
      throw new AppError("access_denied");
    }
  }
}

/**
 * Whether a refusal may say of a field that a row holds nothing in it: to
 * whom reads that field on every row.
 */
export function namesField(engine: EngineCatalog, name: string): boolean {
  const { access, table } = engine;
  return !(access?.hidden(table.id, name) || access?.shownOn?.(table.id, name));
}

/**
 * The engine whose table's rows are those its reader may act on (ADR
 * 0131): the attributions that give the act decide, as those that give
 * reading decide what is read.
 */
function actingOn(engine: EngineCatalog, act: Permission): EngineCatalog {
  const access = engine.access;
  if (!access) return engine;
  const own = engine.table.id;
  return {
    ...engine,
    access: {
      ...access,
      rowFilter: (tableId, asked) =>
        access.rowFilter(tableId, tableId === own ? (asked ?? act) : asked),
    },
  };
}

/** The engine whose table's rows are those `rule` keeps, its other rules as they are. */
function keptBy(engine: EngineCatalog, rule: FilterGroup): EngineCatalog {
  const access = engine.access;
  if (!access) return engine;
  const own = engine.table.id;
  return {
    ...engine,
    access: {
      ...access,
      rowFilter: (tableId, asked) =>
        tableId === own ? rule : access.rowFilter(tableId, asked),
    },
  };
}

/** Of a page's rows, those `rule` keeps: what a kept field's filter asks. */
export function shownAmong(db: Database, engine: EngineCatalog): ShownAmong {
  return (rule, rowIds) =>
    rowsInScope(db, keptBy(engine, rule), rowIds, "rows.read");
}

/**
 * The rules a write of these fields asks of its rows (ADR 0144), each once:
 * a field is written only on the rows of the attributions that let it be.
 */
function fieldRules(
  engine: EngineCatalog,
  names: Iterable<string>,
): FilterGroup[] {
  const access = engine.access;
  if (!access?.writableOn) return [];
  const rules = new Map<string, FilterGroup>();
  for (const name of new Set(names)) {
    const rule = access.writableOn(engine.table.id, name);
    if (rule) rules.set(JSON.stringify(rule), rule);
  }
  return [...rules.values()];
}

/** Whether every one of these rows is among those the engine's table keeps. */
async function allKept(
  run: (statement: ParameterizedSql) => Promise<Record<string, unknown>[]>,
  engine: EngineCatalog,
  rowIds: readonly string[],
): Promise<boolean> {
  const unique = [...new Set(rowIds)];
  for (let start = 0; start < unique.length; start += MAX_READ_LIMIT) {
    const chunk = unique.slice(start, start + MAX_READ_LIMIT);
    const [row] = await run(buildCountRows(engine, { rowIds: chunk }));
    if (Number(row?.total ?? 0) !== chunk.length) return false;
  }
  return true;
}

/**
 * Refuses a write of a field on rows where no attribution that lets the
 * writer write it reaches (ADR 0144): another attribution's rows are not
 * the field's.
 */
export async function assertFieldsInScope(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
  names: Iterable<string>,
): Promise<void> {
  for (const rule of fieldRules(engine, names)) {
    const kept = keptBy(engine, rule);
    const all = await readTransaction(db, kept, (run) =>
      allKept(run, kept, rowIds),
    );
    if (!all) throw new AppError("access_denied");
  }
}

/**
 * Of these fields, those the reader sees on some rows and not on this one
 * (ADR 0144).
 */
export async function fieldsHiddenOnRow(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
  fields: Iterable<string> = engine.table.columns.map((column) => column.name),
): Promise<ReadonlySet<string>> {
  const access = engine.access;
  const hidden = new Set<string>();
  if (!access?.shownOn) return hidden;
  const id = engine.table.id;
  const byRule = new Map<string, { rule: FilterGroup; names: string[] }>();
  for (const name of fields) {
    if (access.hidden(id, name)) continue;
    const rule = access.shownOn(id, name);
    if (!rule) continue;
    const key = JSON.stringify(rule);
    const entry = byRule.get(key) ?? { rule, names: [] };
    entry.names.push(name);
    byRule.set(key, entry);
  }
  for (const { rule, names } of byRule.values()) {
    const kept = keptBy(engine, rule);
    const shown = await readTransaction(db, kept, (run) =>
      allKept(run, kept, [rowId]),
    );
    if (!shown) for (const name of names) hidden.add(name);
  }
  return hidden;
}

/** The fields of one row that this engine's reader is shown. */
export async function fieldsShownOnRow(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
): Promise<EngineColumn[]> {
  const visible = new Set(
    visibleFields(engine) ?? engine.table.columns.map((column) => column.name),
  );
  const hidden = await fieldsHiddenOnRow(db, engine, rowId);
  return engine.table.columns.filter(
    (column) => visible.has(column.name) && !hidden.has(column.name),
  );
}

/**
 * Whether the reader's rules keep a field of this row's past from them, as
 * the row's page does: one hidden from them, or shown on other rows only. A
 * field in the trash is held to what they say of it still. One deleted for
 * good, of which they say nothing any more, is told only to a reader whose
 * rules keep no field from them, and who is not `limited` to some views
 * (ADR 0211): what one hid is forgotten with the field. When chosen fields
 * last changed is no one's to read there (ADR 0274): the fields say it.
 */
export async function hiddenInPast(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
  limited = false,
): Promise<(name: string) => boolean> {
  const { access, table } = engine;
  if (!limited && !access?.narrowsFields?.(table.id)) return isStampColumn;
  const fields = await db
    .selectFrom("dataColumns")
    .select("name")
    .where("tableId", "=", table.id)
    .execute();
  const known = new Set(fields.map((field) => field.name));
  const onRow = await fieldsHiddenOnRow(db, engine, rowId, known);
  return (name) =>
    isStampColumn(name) ||
    (name !== "id" &&
      !name.startsWith("tableurdb_") &&
      (!known.has(name) ||
        access?.hidden(table.id, name) === true ||
        onRow.has(name)));
}

/** Refuses an act on rows outside what the actor's rules let them act on. */
export async function assertRowsInScope(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
  act: Permission,
): Promise<void> {
  const scoped = actingOn(engine, act);
  if (!scoped.access?.rowFilter(scoped.table.id)) return;
  const unique = [...new Set(rowIds)];
  await readTransaction(db, scoped, async (run) => {
    for (let start = 0; start < unique.length; start += MAX_READ_LIMIT) {
      const chunk = unique.slice(start, start + MAX_READ_LIMIT);
      const [row] = await run(buildCountRows(scoped, { rowIds: chunk }));
      if (Number(row?.total ?? 0) !== chunk.length) {
        throw new AppError("access_denied");
      }
    }
  });
}

/**
 * Of these rows, those the person's rule lets them `act` on: all of them,
 * without a read, when no rule narrows the table.
 */
export async function rowsInScope(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
  act: Permission,
): Promise<readonly string[]> {
  const scoped = actingOn(engine, act);
  if (!scoped.access?.rowFilter(scoped.table.id)) return rowIds;
  const rows = await readByIds(db, scoped, [...new Set(rowIds)], "UTC", []);
  return rows.map((row) => row.id);
}

/**
 * `assertRowsInScope` for the records a batch names: the refusal says which
 * one is out of their reach, and only then are they read one by one.
 */
export async function assertRecordsInScope(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
  act: Permission,
): Promise<void> {
  try {
    await assertRowsInScope(db, engine, rowIds, act);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const reached = new Set(await rowsInScope(db, engine, rowIds, act));
    const place = rowIds.findIndex(
      (id) => !reached.has(id) && !reached.has(id.toLowerCase()),
    );
    if (place >= 0) error.record = place;
    throw error;
  }
}

/**
 * Of these writes, the rows their writer may not write so: outside the rows
 * their rules let them change, or naming a field that no role of theirs
 * lets them write on that row (ADR 0144). What `assertRowsInScope` and
 * `assertFieldsInScope` refuse whole, for who answers row by row.
 */
export async function rowsNotWritable(
  db: Database,
  engine: EngineCatalog,
  writes: ReadonlyArray<{ rowId: string; fields: readonly string[] }>,
): Promise<Set<string>> {
  if (!engine.access) return new Set();
  const refused = new Set<string>();
  const refuseOutside = async (
    scoped: EngineCatalog,
    rowIds: readonly string[],
  ) => {
    const inside = new Set<string>();
    for (let start = 0; start < rowIds.length; start += MAX_READ_LIMIT) {
      const chunk = rowIds.slice(start, start + MAX_READ_LIMIT);
      for (const id of await rowsInScope(db, scoped, chunk, "rows.write")) {
        inside.add(id);
      }
    }
    for (const id of rowIds) if (!inside.has(id)) refused.add(id);
  };
  await refuseOutside(
    engine,
    writes.map((write) => write.rowId),
  );
  const named = new Set(writes.flatMap((write) => write.fields));
  const byRule = new Map<string, { rule: FilterGroup; fields: Set<string> }>();
  for (const field of named) {
    for (const rule of fieldRules(engine, [field])) {
      const key = JSON.stringify(rule);
      const held = byRule.get(key) ?? { rule, fields: new Set<string>() };
      held.fields.add(field);
      byRule.set(key, held);
    }
  }
  for (const { rule, fields } of byRule.values()) {
    await refuseOutside(
      keptBy(engine, rule),
      writes.flatMap((write) =>
        write.fields.some((field) => fields.has(field)) ? [write.rowId] : [],
      ),
    );
  }
  return refused;
}

/**
 * Refuses what is said of a row the table does not hold, or cannot name for
 * now.
 */
export async function assertRowExists(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
): Promise<void> {
  if (engine.table.external?.held) throw new AppError("external_table_no_key");
  const total = await readTransaction(db, engine, async (run) => {
    const [row] = await run(buildCountRows(engine, { rowIds: [rowId] }));
    return Number(row?.total ?? 0);
  });
  if (total === 0) throw new AppError("no_row");
}

/**
 * Refuses a write that would leave a row outside its writer's row rule,
 * before it commits: the rule holds for what a row becomes, as for what it
 * was (ADR 0112). `run` is the write's own transaction.
 */
export async function assertRowsStayInRule(
  run: (statement: ParameterizedSql) => Promise<Record<string, unknown>[]>,
  engine: EngineCatalog,
  rowIds: readonly string[],
  /** The fields written: each stays on rows its writer may write it on. */
  fields: Iterable<string> = [],
): Promise<void> {
  for (const rule of fieldRules(engine, fields)) {
    if (!(await allKept(run, keptBy(engine, rule), rowIds))) {
      throw new AppError("access_denied");
    }
  }
  const scoped = actingOn(engine, "rows.write");
  if (!scoped.access?.rowFilter(scoped.table.id)) return;
  const unique = [...new Set(rowIds)];
  for (let start = 0; start < unique.length; start += MAX_READ_LIMIT) {
    const chunk = unique.slice(start, start + MAX_READ_LIMIT);
    const [row] = await run(buildCountRows(scoped, { rowIds: chunk }));
    if (Number(row?.total ?? 0) !== chunk.length) {
      throw new AppError("row_outside_rule");
    }
  }
}

/**
 * Refuses a write that leaves a row where a rule of its table reads false
 * (ADR 0233), before it commits. The rows are read as the table holds them,
 * whoever writes: a rule may read a field its writer does not see. A rule
 * that reads nothing, for an empty field or a formula that no longer
 * compiles, refuses nothing. `written` names the fields an update set, and
 * only the rules that read one of them are asked; absent, the rows are new
 * and every rule is. A copy's rows are written before its formulas are made
 * again: they come as they were, those a rule would refuse today too. The
 * refusal names the first row at fault, by the place in its batch that
 * `placeOf` gives for its place here.
 */
async function assertChecksHold(
  tx: AuditTx,
  engine: EngineCatalog,
  rowIds: readonly string[],
  placeOf: (index: number) => number,
  written?: readonly string[],
): Promise<void> {
  if (rowIds.length === 0) return;
  const asked = rowChecks(engine.table.columns).filter(
    ({ reads }) =>
      written === undefined || written.some((name) => reads.has(name)),
  );
  if (asked.length === 0) return;
  const { access, ...whole } = engine;
  // As the database writes an id, whatever the case it was given in.
  const places = new Map<unknown, number>();
  for (const [index, id] of rowIds.entries()) {
    if (!places.has(id.toLowerCase())) places.set(id.toLowerCase(), index);
  }
  // The day is the instance's, whoever writes.
  const { defaultTimeZone: timeZone } = await readGateSettings(tx);
  const unique = [...new Set(rowIds)];
  for (let start = 0; start < unique.length; start += MAX_READ_LIMIT) {
    const chunk = unique.slice(start, start + MAX_READ_LIMIT);
    const rows = await runRows(
      tx,
      buildReadRows(whole, {
        rowIds: chunk,
        limit: chunk.length,
        timeZone,
        fields: asked.map(({ field }) => field.name),
      }),
    );
    const broken = rows.flatMap((row) => {
      const rule = asked.find(
        ({ field }) => ownValue(row, field.name) === false,
      );
      return rule
        ? [{ field: rule.field, index: places.get(row.id) ?? 0 }]
        : [];
    });
    const [first] = broken.sort((one, other) => one.index - other.index);
    if (!first) continue;
    // Named to whoever may see it; to the others, a rule refuses.
    const { name, label } = first.field;
    const refusal = access?.hidden(engine.table.id, name)
      ? new AppError("row_check_failed")
      : new AppError("row_check_failed", label);
    refusal.record = placeOf(first.index);
    throw refusal;
  }
}

/** The same in a write to TableurDB's own table. */
export async function assertOwnRowsStayInRule(
  tx: AuditTx,
  engine: EngineCatalog,
  rowIds: readonly string[],
  fields: readonly string[] = [],
): Promise<void> {
  if (
    !actingOn(engine, "rows.write").access?.rowFilter(engine.table.id) &&
    fieldRules(engine, fields).length === 0
  ) {
    return;
  }
  await assertRowsStayInRule(
    (statement) => runRows(tx, statement),
    engine,
    rowIds,
    fields,
  );
}

export async function aggregateRows(
  db: Database,
  engine: EngineCatalog,
  spec: Omit<ReadSpec, "limit">,
  items: readonly AggregateItem[],
): Promise<unknown[]> {
  const withoutLimit = await summedSpec(db, engine, spec);
  if (withoutLimit === null) {
    return items.map(({ fn }) => aggregateOfNothing(fn));
  }
  const read = (asked: readonly AggregateItem[]) =>
    guardingLongJoins(engine, (guarded) => {
      const statement = buildAggregates(guarded, withoutLimit, asked);
      return readTransaction(db, guarded, async (run) => {
        const row = (await run(statement))[0] ?? {};
        return asked.map((_, index) => row[`a${index}`] ?? null);
      });
    });
  try {
    return await read(items);
  } catch (error) {
    if (!isNumberOverflow(error)) throw error;
  }
  // A figure past what the engine computes stops its whole statement: each
  // is then read alone, and that one reads empty beside the others.
  const figures: unknown[] = [];
  for (const item of items) {
    try {
      figures.push(...(await read([item])));
    } catch (error) {
      if (!isNumberOverflow(error)) throw error;
      figures.push(null);
    }
  }
  return figures;
}

/** Kinds of values that stay short, however many a page holds. */
const SHORT: ReadonlySet<string> = new Set([
  "boolean",
  "date",
  "datetime",
  "user",
]);

/** Whether no value of these fields can be long (`readSummary`). */
export function keepsShortValues(
  engine: EngineCatalog,
  names: readonly string[],
): boolean {
  const kinds = new Map(
    describeColumns(engine).map(({ name, kind }) => [name, kind]),
  );
  return names.every((name) =>
    engine.table.columns.some(
      (column) =>
        column.name === name &&
        (column.fieldType === "single_select" ||
          SHORT.has(kinds.get(name) ?? "")),
    ),
  );
}

/** The fields of a view's groups, the outermost first. */
type GroupSpecs = NonNullable<ReadSpec["groupBy"]>;

/** A group's values from the first level down, and its figures as asked. */
export type GroupFigures = { keys: unknown[]; values: unknown[] };

/**
 * The figures of each group, at every level: as a kanban's stacks show them,
 * by one field, and a grouped grid's headers, by up to five. A level reads as
 * many groups as a grid lays out, in the order it shows them, and as many
 * figures at a time as one statement gives. The levels are read together
 * (`inOneSnapshot`), so that one's figures add up to those of the one above.
 */
export async function aggregateByGroup(
  db: Database,
  engine: EngineCatalog,
  spec: Omit<ReadSpec, "limit">,
  by: GroupSpecs,
  items: readonly AggregateItem[],
  budget: ReadBudget | undefined,
): Promise<GroupFigures[]> {
  return inOneSnapshot(db, engine, async (within) => {
    const figures: GroupFigures[] = [];
    for (const depth of by.keys()) {
      figures.push(
        ...(await figuresOfLevel(
          within,
          engine,
          spec,
          by.slice(0, depth + 1),
          items,
          budget,
        )),
      );
    }
    return figures;
  });
}

/**
 * The figures of the groups of one level. One past what the engine computes
 * reads empty, as in `aggregateRows`, and the others stay.
 */
async function figuresOfLevel(
  db: Database,
  engine: EngineCatalog,
  spec: Omit<ReadSpec, "limit">,
  by: GroupSpecs,
  items: readonly AggregateItem[],
  budget: ReadBudget | undefined,
): Promise<GroupFigures[]> {
  const names = by.map(({ column }) => column);
  const short = keepsShortValues(engine, names);
  const groups = new Map<string, GroupFigures>();
  // Reads some of the figures asked, `from` the place of the first.
  const read = async (from: number, asked: readonly AggregateItem[]) => {
    for (let offset = 0; offset < MAX_GROUPS; offset += MAX_READ_LIMIT) {
      const { rows, total } = await readSummary(
        db,
        engine,
        spec,
        {
          groups: names,
          items: asked,
          order: by.map(({ direction, emptyFirst }, index) => ({
            of: "group",
            index,
            direction,
            emptyFirst,
          })),
          limit: MAX_READ_LIMIT,
          offset,
        },
        { short, budget },
      );
      for (const row of rows) {
        const keys = names.map((_, index) => row[`k${String(index)}`] ?? null);
        const name = JSON.stringify(keys);
        const group = groups.get(name) ?? {
          keys,
          values: items.map(() => null),
        };
        asked.forEach((_, index) => {
          group.values[from + index] = row[`a${String(index)}`] ?? null;
        });
        groups.set(name, group);
      }
      if (offset + rows.length >= total) return;
    }
  };
  for (let from = 0; from < items.length; from += MAX_SUMMARY_FIGURES) {
    const asked = items.slice(from, from + MAX_SUMMARY_FIGURES);
    try {
      await read(from, asked);
      continue;
    } catch (error) {
      if (!isNumberOverflow(error)) throw error;
    }
    for (const [index, item] of asked.entries()) {
      try {
        await read(from + index, [item]);
      } catch (error) {
        if (!isNumberOverflow(error)) throw error;
      }
    }
  }
  return [...groups.values()];
}

/**
 * A page of a summary's groups (`buildSummary`), and how many groups there
 * are: a page past the last one counts them from the first.
 *
 * Short values are read at once and counted then: PostgreSQL shares no work
 * among its processes for a statement read a few rows at a time, and a
 * large table's figures take twice as long.
 */
export async function readSummary(
  db: Database,
  engine: EngineCatalog,
  spec: Omit<ReadSpec, "limit">,
  input: Parameters<typeof buildSummary>[2],
  options?: { short: boolean; budget?: ReadBudget | undefined },
): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const scoped = await summedSpec(db, engine, spec);
  if (scoped === null) return { rows: [], total: 0 };
  return guardingLongJoins(engine, (guarded) =>
    readTransaction(db, guarded, async (run, stream) => {
      const rows = await pageRows(
        buildSummary(guarded, scoped, input),
        run,
        options?.short ? undefined : stream,
        options?.budget,
      );
      const [first] =
        rows.length > 0 || input.offset === 0
          ? rows
          : await run(
              buildSummary(guarded, scoped, { ...input, limit: 1, offset: 0 }),
            );
      return { rows, total: Number(first?.n ?? 0) };
    }),
  );
}

/**
 * What a figure is read over; null when a filter on fields TableurDB keeps
 * beside a client's table keeps none of its rows.
 */
async function summedSpec(
  db: Database,
  engine: EngineCatalog,
  spec: Omit<ReadSpec, "limit">,
): Promise<Omit<ReadSpec, "limit"> | null> {
  if (!engine.table.external) return spec;
  const read = await applyControlPlaneReadSpec(
    db,
    engine,
    { ...spec, limit: 1 },
    shownAmong(db, engine),
  );
  if (read === null) return null;
  const { limit: _limit, ...within } = read;
  return within;
}

function isNumberOverflow(error: unknown): boolean {
  return error instanceof AppError && error.code === "source_number_overflow";
}

/** Ids of everyone with a role on the base or one of its tables. */
export async function baseCollaboratorIds(
  db: Database,
  baseId: string,
): Promise<Set<string>> {
  return reachersOf(db, baseId);
}

export async function listCollaborators(db: Database, baseId: string) {
  const ids = [...(await baseCollaboratorIds(db, baseId))];
  if (ids.length === 0) {
    return [];
  }
  return db
    .selectFrom("users")
    .select(["id", "displayName"])
    .where("id", "in", ids)
    .execute();
}

/**
 * What a new row takes of the day and of who makes it (ADR 0254). A maker
 * with no role on the base is nobody a field of its people may hold; one who
 * does not say where they read the day takes the instance's (ADR 0273).
 */
export async function bornValues(
  db: Database,
  engine: EngineCatalog,
  baseId: string,
  maker: { me: string | null; timeZone: string | undefined },
): Promise<Record<string, CellValue>> {
  const columns = writeColumns(engine).filter(hasLiveDefault);
  if (columns.length === 0) return {};
  const named =
    maker.me !== null &&
    columns.some((column) => column.fieldType === "user") &&
    (await baseCollaboratorIds(db, baseId)).has(maker.me);
  return liveDefaults(columns, {
    me: named ? maker.me : null,
    timeZone:
      maker.timeZone !== undefined && isTimeZone(maker.timeZone)
        ? maker.timeZone
        : (await readGateSettings(db)).defaultTimeZone,
  });
}

/** Each new row, with what it takes where its writer said nothing. */
function withBorn(
  context: WriteContext,
  rows: ReadonlyArray<Readonly<Record<string, CellValue>>>,
): ReadonlyArray<Readonly<Record<string, CellValue>>> {
  const { born } = context;
  return born && Object.keys(born).length > 0
    ? rows.map((row) => ({ ...born, ...row }))
    : rows;
}

/**
 * Refuses a record that names someone with no role on the base. Someone a
 * row already names in that field stays there (`rowIds`, the row each
 * record changes): they left since, and what is written beside them, or
 * takes them out, is not their coming in.
 */
async function assertUserValues(
  db: Database,
  engine: EngineCatalog,
  baseId: string,
  columns: readonly WriteColumn[],
  rows: ReadonlyArray<Readonly<Record<string, CellValue>>>,
  rowIds: ReadonlyArray<string | undefined> = [],
): Promise<void> {
  const userColumns = columns.filter((column) => column.fieldType === "user");
  const named = rows.flatMap((values, record) =>
    userColumns.flatMap(({ name: field }) => {
      const value = ownValue(values, field);
      return Array.isArray(value)
        ? value.map((id) => ({ id: id.toLowerCase(), record, field }))
        : [];
    }),
  );
  if (named.length === 0) return;
  const members = await baseCollaboratorIds(db, baseId);
  const outside = named.filter(({ id }) => !members.has(id));
  if (outside.length === 0) return;
  const held = await heldPeople(
    db,
    engine,
    outside.flatMap(({ record }) => rowIds[record] ?? []),
    [...new Set(outside.map(({ field }) => field))],
  );
  for (const { id, record, field } of outside) {
    const rowId = rowIds[record]?.toLowerCase();
    if (rowId !== undefined && held.get(rowId)?.[field]?.includes(id)) continue;
    const refused = new AppError("invalid_cell", field);
    throw Object.assign(refused, { record, field });
  }
}

/** Whom these rows name in these fields, as the writer reads them. */
async function heldPeople(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
  fields: readonly string[],
): Promise<ReadonlyMap<string, Readonly<Record<string, string[]>>>> {
  const held = new Map<string, Record<string, string[]>>();
  const ids = [...new Set(rowIds)];
  for (let at = 0; at < ids.length; at += MAX_READ_LIMIT) {
    const page = ids.slice(at, at + MAX_READ_LIMIT);
    for (const row of await readByIds(db, engine, page, "UTC", fields)) {
      held.set(
        row.id.toLowerCase(),
        Object.fromEntries(
          fields.map((name) => [name, keysIn(ownValue(row, name))]),
        ),
      );
    }
  }
  return held;
}

/** The state a row is in, once the writes of it under way have ended. */
export function rowState(
  db: Database,
  physicalName: string,
  rowId: string,
): Promise<string> {
  return db.transaction().execute((tx) => lockRow(tx, physicalName, rowId));
}

async function lockRow(
  tx: AuditTx,
  physicalName: string,
  rowId: string,
): Promise<string> {
  const rows = await runRows(
    tx,
    buildReadStatus({ table: physicalName, id: rowId }),
  );
  const status = rows[0]?.tableurdb_status;
  if (typeof status !== "string") {
    throw new AppError("no_row");
  }
  return status;
}

/** Locks rows together and gives each one's status, by id. */
async function lockRows(
  tx: AuditTx,
  physicalName: string,
  rowIds: readonly string[],
): Promise<Map<string, string>> {
  const statuses = new Map<string, string>();
  if (rowIds.length === 0) return statuses;
  const rows = await runRows(
    tx,
    buildReadStatuses({ table: physicalName, ids: [...new Set(rowIds)] }),
  );
  for (const row of rows) {
    if (
      typeof row.id === "string" &&
      typeof row.tableurdb_status === "string"
    ) {
      statuses.set(row.id.toLowerCase(), row.tableurdb_status);
    }
  }
  return statuses;
}

/**
 * Refuses a write of the rows a read chose once one of them is no longer
 * chosen (ADR 0277): they are locked, so that what is read here stands until
 * they are written.
 */
export async function assertStillMatch(
  tx: AuditTx,
  engine: EngineCatalog,
  physicalName: string,
  rowIds: readonly string[],
  chosen: Omit<ReadSpec, "limit" | "rowIds">,
): Promise<void> {
  await lockRows(tx, physicalName, rowIds);
  const [row] = await runRows(
    tx,
    buildCountRows(engine, { ...chosen, rowIds }),
  );
  const left = Number(row?.total ?? 0);
  if (left !== rowIds.length) {
    throw new AppError("matches_differ", String(left));
  }
}

/** The row's time of last change against what the screen still shows. */
function sameMoment(current: unknown, seen: unknown): boolean {
  if (sameCell(current, seen)) return true;
  const left = epoch(current);
  const right = epoch(seen);
  return left !== null && right !== null && left === right;
}

function epoch(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== "string") return null;
  if (!/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) return null;
  const parsed = Date.parse(
    value.length === 10 ? `${value}T00:00:00.000Z` : value,
  );
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Refuses to put a row back when it no longer holds what the screen shows
 * (ADR 0089). A field is read as a page reads it and compared by its type;
 * the row's time of last change is read from its column.
 */
async function assertStoredNow(
  tx: AuditTx,
  engine: EngineCatalog,
  physicalName: string,
  updates: ReadonlyArray<{
    rowId: string;
    storedNow?: Readonly<Record<string, unknown>> | undefined;
  }>,
): Promise<void> {
  for (const update of updates) {
    if (!update.storedNow) continue;
    const names = Object.keys(update.storedNow);
    if (names.length === 0) continue;
    const fields = names.filter((name) => name !== "tableurdb_updated_at");
    if (fields.length < names.length) {
      const [row] = await runRows(
        tx,
        buildReadCells({
          table: physicalName,
          id: update.rowId,
          columns: ["tableurdb_updated_at"],
        }),
      );
      if (!row) throw new AppError("no_row");
      if (
        !sameMoment(
          row.tableurdb_updated_at,
          update.storedNow.tableurdb_updated_at,
        )
      ) {
        throw new AppError("revert_stale");
      }
    }
    if (fields.length === 0) continue;
    const [row] = (await runRows(
      tx,
      buildReadRows(engine, {
        rowIds: [update.rowId],
        limit: 1,
        timeZone: "UTC",
        fields,
      }),
    )) as RowRecord[];
    if (!row) throw new AppError("no_row");
    for (const name of fields) {
      const column = engine.table.columns.find((item) => item.name === name);
      if (!column) throw new AppError("unknown_column", name);
      if (
        !sameAsSeen(
          column.fieldType,
          ownValue(row, name),
          ownValue(update.storedNow, name),
        )
      ) {
        throw new AppError("revert_stale");
      }
    }
  }
}

function readId(result: readonly Record<string, unknown>[]): string {
  const id = result[0]?.id;
  if (typeof id !== "string") {
    throw new AppError("no_row");
  }
  return id;
}

function auditContext(context: WriteContext): AuditContext {
  return {
    userId: context.userId,
    tableId: context.tableId,
    reason: context.reason,
    source: context.source,
    ...(context.events === false
      ? {}
      : { events: context.events ?? { depth: context.depth ?? 0 } }),
    changed: context.changed,
  };
}

/**
 * Refuses to undo what another write has touched since (ADR 0255): asked
 * once the rows are this transaction's, so that none is still on its way.
 * `namedBy` is how other rows may name them, where they still do.
 */
async function assertUntouchedSince(
  tx: AuditTx,
  context: WriteContext,
  rowIds: readonly string[],
  namedBy: readonly NamedBy[] = [],
): Promise<void> {
  if (context.undoes === undefined || rowIds.length === 0) return;
  const later = await runRows(
    tx,
    buildFindLaterWrite({
      tableId: context.tableId,
      rowIds,
      change: context.undoes,
      note: JUNCTIONS_KEPT,
      namedBy,
    }),
  );
  if (later.length > 0) throw new AppError("revert_stale");
}

/** A write as the trail holds it, each cell as `buildReadWrites` gives it. */
export type TrailWrite = {
  event: string;
  row: string;
  action: string;
  before: Readonly<Record<string, unknown>> | null;
  after: Readonly<Record<string, unknown>> | null;
};

/** What `of` names of a table's writes, in the order they were made. */
export async function readWrites(
  db: Database,
  tableId: string,
  of: Parameters<typeof buildReadWrites>[0]["of"],
): Promise<TrailWrite[]> {
  const statement = buildReadWrites({
    tableId,
    of,
  });
  return runStatement<TrailWrite>(db, statement);
}

/**
 * Places for `count` rows beside the row `place` names, the table's order
 * held until the transaction ends (`row-order.ts`).
 */
async function placesBeside(
  tx: AuditTx,
  physicalName: string,
  place: RowPlace,
  count: number,
): Promise<string[]> {
  await runRows(tx, buildOrderLock(physicalName));
  const [found] = await runRows(
    tx,
    buildRowPlaces({ table: physicalName, place, count }),
  );
  const positions = found?.positions;
  if (
    !Array.isArray(positions) ||
    positions.length !== count ||
    positions.some((value) => typeof value !== "string")
  ) {
    throw new AppError("no_row");
  }
  return positions as string[];
}

/**
 * A write was checked and built against the fields its engine read, which
 * a conversion or a renamed option may have changed since. With the table's
 * lock held, none can change until it commits: a field no longer of that
 * type refuses it, and so does a value of `written` whose option is not
 * there any more under that name. So does any renamed option, from someone
 * a rule of rows narrows: the rule they were read by may name it.
 */
async function holdFields(
  tx: AuditTx,
  engine: EngineCatalog,
  context: { tableId: string; physicalName: string },
  fields: readonly string[],
  written: ReadonlyArray<Readonly<Record<string, CellValue>>>,
): Promise<void> {
  const ruled = engine.access?.rowFilter(engine.table.id) !== undefined;
  const lists = engine.table.columns.filter(
    (column) => ruled && isListType(column.fieldType),
  );
  const names = [...new Set([...fields, ...lists.map(({ name }) => name)])];
  if (names.length === 0) return;
  await runRows(tx, buildLockForRowWrite(context.physicalName));
  const now = await tx
    .selectFrom("dataColumns")
    .select(["id", "name", "fieldType", "config"])
    .where("tableId", "=", context.tableId)
    .where("name", "in", names)
    .where(liveColumn())
    .execute();
  const read = new Map(engine.table.columns.map((c) => [c.name, c]));
  for (const column of now) {
    const before = read.get(column.name);
    if (before?.fieldType !== column.fieldType) {
      throw new AppError("field_changed", column.name);
    }
    if (!isListType(column.fieldType)) continue;
    const was = selectOptionNames(before.config);
    const is = selectOptionNames(column.config as ColumnConfig);
    const named = new Set(
      written.flatMap((values) => {
        const value = ownValue(values, column.name);
        return Array.isArray(value) ? value : [value];
      }),
    );
    const moved = was.filter((name, at) => is[at] !== name);
    const said = moved.filter((name) => named.has(name));
    if (
      said.some((name) => !is.includes(name)) ||
      // Still there, elsewhere: put in another order, or another's name now.
      (await everRenamed(tx, column.id, ruled ? moved : said))
    ) {
      throw new AppError("field_changed", column.name);
    }
  }
}

/** Writes new rows in the caller's transaction, and answers their ids. */
async function insertIn(
  tx: AuditTx,
  input: Parameters<typeof buildInserts>[0],
): Promise<string[]> {
  const ids: string[] = [];
  // Rows that set the same fields go in one statement, not one each.
  for (const { statement, rows: expected } of buildInserts(input)) {
    const inserted = await runRows(tx, statement);
    if (inserted.length !== expected) {
      throw new AppError("no_row");
    }
    for (const row of inserted) {
      ids.push(readId([row]));
    }
  }
  return ids;
}

/** Thrown once new rows have passed all that is asked, to take them back. */
class TriedOut extends Error {}

/** How many times a trial asks for the next number, when one is taken. */
const NUMBERS_ASKED = 5;

/**
 * The numbers the table's next rows would take: read, for a trial. One drawn
 * is never given back, and would leave a hole.
 */
async function nextNumbers(
  tx: AuditTx,
  table: string,
  count: number,
): Promise<string[]> {
  const [row] = await runRows(tx, buildNextRowNumber(table));
  const first = Number(row?.n);
  return Array.from({ length: count }, (_, index) => String(first + index));
}

/** Writes that end by being taken back: whatever they are refused for shows. */
async function tryOut(write: () => Promise<unknown>): Promise<void> {
  for (let asked = 1; ; asked += 1) {
    try {
      await write();
    } catch (error) {
      if (error instanceof TriedOut) return;
      // Perhaps a row that stays, which took the number meanwhile.
      if (asked === NUMBERS_ASKED || postgresCode(error) !== "23505") {
        throw error;
      }
    }
  }
}

export async function insertRows(
  db: Database,
  engine: EngineCatalog,
  context: WriteContext,
  rows: ReadonlyArray<Readonly<Record<string, CellValue>>>,
  place?: RowPlace,
  kept?: KeptOrder,
): Promise<string[]> {
  const columns = writeColumns(engine);
  const made = withBorn(context, rows);
  await assertUserValues(db, engine, context.baseId, columns, made);
  const audit = {
    ...auditContext(context),
    ...(kept?.stamps ? { keepRowState: true } : {}),
  };
  const write = async (tx: AuditTx): Promise<string[]> => {
    await holdFields(
      tx,
      engine,
      context,
      made.flatMap((row) => Object.keys(row)),
      made,
    );
    if (context.claim) {
      await claimStagedAttachments(
        tx,
        context.claim.shareId,
        context.claim.keys,
      );
    }
    const positions =
      kept?.positions ??
      (place
        ? await placesBeside(tx, context.physicalName, place, rows.length)
        : undefined);
    const ids = await insertIn(tx, {
      table: context.physicalName,
      columns,
      rows: made,
      positions,
      seqs: context.trial
        ? await nextNumbers(tx, context.physicalName, rows.length)
        : kept?.seqs,
      stamps: kept?.stamps,
      followed: kept?.followed,
    });
    await context.also?.(tx, ids);
    await assertChecksHold(tx, engine, ids, (index) => index);
    await assertOwnRowsStayInRule(tx, engine, ids, [
      ...rows.flatMap((row) => Object.keys(row)),
      ...(context.linked ?? []),
    ]);
    if (context.trial) throw new TriedOut();
    return ids;
  };
  if (!context.trial) return withAudit(db, audit, write);
  await tryOut(() => withAudit(db, audit, write));
  return [];
}

/**
 * Locks every row whose values a batch changes, in one statement, then
 * checks them in the order asked: the first one missing or locked refuses
 * the write, and says which record of the batch it is.
 */
async function lockOpenRows(
  tx: AuditTx,
  context: { tableId: string; physicalName: string },
  updates: ReadonlyArray<{
    rowId: string;
    values: object;
    linked?: readonly string[];
  }>,
): Promise<void> {
  const written = (update: { values: object }) =>
    Object.keys(update.values).length > 0;
  const touched = updates.filter(
    (update) => written(update) || (update.linked?.length ?? 0) > 0,
  );
  const statuses = await lockRows(
    tx,
    context.physicalName,
    touched.map((update) => update.rowId),
  );
  const closed = await closedStates(tx, context.tableId, { fields: [] });
  const locked = new Set(touched);
  eachRecord(updates, (update) => {
    if (!locked.has(update)) return;
    const status = statuses.get(update.rowId.toLowerCase());
    if (status === undefined) {
      throw new AppError("no_row");
    }
    // A link alone is asked of its own field, as it is written.
    if (written(update)) assertOpen(status, closed);
  });
}

export async function updateRows(
  db: Database,
  engine: EngineCatalog,
  context: WriteContext,
  updates: ReadonlyArray<{
    rowId: string;
    values: Readonly<Record<string, CellValue>>;
    /**
     * What the writer saw in the fields they change, as a read gave them:
     * the locked row must still read the same, or nothing is written
     * (ADR 0103).
     */
    expected?: Readonly<Record<string, CellValue>> | undefined;
    /**
     * What the row must still hold, set by the server when a value is put
     * back: the locked row must match, or nothing is written (ADR 0089).
     */
    storedNow?: Readonly<Record<string, unknown>>;
    /** The link fields `context.also` writes: compared as the values are. */
    linked?: readonly string[];
  }>,
): Promise<string[]> {
  const columns = writeColumns(engine);
  await assertUserValues(
    db,
    engine,
    context.baseId,
    columns,
    updates.map((update) => update.values),
    updates.map((update) => update.rowId),
  );
  const statements = updates.flatMap((update, record) =>
    Object.keys(update.values).length > 0
      ? [
          {
            rowId: update.rowId,
            record,
            statement: buildUpdate({
              table: context.physicalName,
              columns,
              id: update.rowId,
              values: update.values,
            }),
          },
        ]
      : [],
  );
  await withAudit(db, auditContext(context), async (tx) => {
    await holdFields(
      tx,
      engine,
      context,
      updates.flatMap((update) => Object.keys(update.values)),
      updates.map((update) => update.values),
    );
    await lockOpenRows(tx, context, updates);
    await assertStoredNow(tx, engine, context.physicalName, updates);
    await assertAsSeen(tx, engine, updates);
    await context.first?.(tx);
    for (const item of statements) {
      readId(await runRows(tx, item.statement));
    }
    await assertChecksHold(
      tx,
      engine,
      statements.map((item) => item.rowId),
      (index) => statements[index]?.record ?? index,
      updates.flatMap((update) => Object.keys(update.values)),
    );
    await assertOwnRowsStayInRule(
      tx,
      engine,
      statements.map((item) => item.rowId),
      updates.flatMap((update) => Object.keys(update.values)),
    );
    await context.also?.(
      tx,
      statements.map((item) => item.rowId),
    );
  });
  return statements.map((item) => item.rowId);
}

/** A field of unique values and what some records hold in it. */
export type RowKeys = {
  column: WriteColumn;
  values: ReadonlyArray<string | number>;
};

/** What holds a value of a field of unique values, as its index compares. */
export type KeyMatch = {
  /** The row that holds it, or null. */
  rowId: string | null;
  /** The first value of the batch equal to it: itself, or it is given twice. */
  first: number;
};

function readMatches(
  rows: readonly Record<string, unknown>[],
  count: number,
): KeyMatch[] {
  if (rows.length !== count) throw new AppError("no_row");
  return rows.map((row) => ({
    rowId: typeof row.id === "string" ? row.id : null,
    first: Number(row.first) - 1,
  }));
}

/** The row that holds each value, whoever may see it: the caller asks. */
export async function matchKeys(
  db: Database,
  engine: EngineCatalog,
  keys: RowKeys,
): Promise<KeyMatch[]> {
  const statement = buildMatchKeys({
    table: engine.table.physicalName,
    ...keys,
  });
  return readTransaction(db, engine, async (run) =>
    readMatches(await run(statement), keys.values.length),
  );
}

/**
 * Changes some rows and adds others in one transaction: every one is
 * written, or none is. `keys` says which rows hold which values, one line a
 * record: with the rows to change locked, each value must still be held by
 * the same row, and a value no row held by none, or nothing is written
 * (`row_conflict`). A row added meanwhile with a value of these is refused
 * by the field's index. `then` writes what goes with the rows, their links,
 * before the writer's rules are asked of what the rows have become. A refusal
 * names a record by its place among the changes, then the rows added.
 */
export async function saveRows(
  db: Database,
  engine: EngineCatalog,
  context: WriteContext,
  save: {
    keys: RowKeys & { label: string; matches: readonly KeyMatch[] };
    updates: ReadonlyArray<{
      rowId: string;
      values: Readonly<Record<string, CellValue>>;
    }>;
    inserts: ReadonlyArray<Readonly<Record<string, CellValue>>>;
    /** The fields the rows and their links write, on each side. */
    fields: { updates: readonly string[]; inserts: readonly string[] };
  },
  then: (tx: AuditTx, inserted: readonly string[]) => Promise<void>,
): Promise<string[]> {
  const { keys, updates, fields } = save;
  const inserts = withBorn(context, save.inserts);
  const columns = writeColumns(engine);
  const changed = updates.filter(
    (update) => Object.keys(update.values).length > 0,
  );
  const written = [...changed.map((update) => update.values), ...inserts];
  await assertUserValues(
    db,
    engine,
    context.baseId,
    columns,
    written,
    changed.map((update) => update.rowId),
  );
  return withAudit(db, auditContext(context), async (tx) => {
    await holdFields(
      tx,
      engine,
      context,
      [keys.column.name, ...written.flatMap((values) => Object.keys(values))],
      written,
    );
    await lockOpenRows(tx, context, updates);
    const statement = buildMatchKeys({ table: context.physicalName, ...keys });
    const now = readMatches(await runRows(tx, statement), keys.values.length);
    if (now.some((match, i) => match.rowId !== keys.matches[i]?.rowId)) {
      throw new AppError("row_conflict", keys.label);
    }
    for (const { rowId, values } of changed) {
      readId(
        await runRows(
          tx,
          buildUpdate({
            table: context.physicalName,
            columns,
            id: rowId,
            values,
          }),
        ),
      );
    }
    const ids = await insertIn(tx, {
      table: context.physicalName,
      columns,
      rows: inserts,
    });
    await then(tx, ids);
    await assertChecksHold(
      tx,
      engine,
      updates.map((update) => update.rowId),
      (index) => index,
      fields.updates,
    );
    await assertChecksHold(tx, engine, ids, (index) => updates.length + index);
    await assertOwnRowsStayInRule(
      tx,
      engine,
      updates.map((update) => update.rowId),
      fields.updates,
    );
    await assertOwnRowsStayInRule(tx, engine, ids, fields.inserts);
    return ids;
  });
}

/**
 * Refuses a write whose author saw something else in a field they change.
 * The rows are locked: they are read again through the read engine, as the
 * author's page read them, and compared field by field. Two writers of
 * different fields of one row do not meet. Only the fields written are
 * compared, which the author may read: what they claim to have seen in
 * another field is not looked at, so a guess learns nothing.
 */
async function assertAsSeen(
  tx: AuditTx,
  engine: EngineCatalog,
  updates: ReadonlyArray<{
    rowId: string;
    values: Readonly<Record<string, CellValue>>;
    expected?: Readonly<Record<string, CellValue>> | undefined;
    linked?: readonly string[];
  }>,
): Promise<void> {
  const compared = updates.map((update) => {
    const seen = update.expected ?? {};
    const names = [
      ...Object.keys(update.values),
      ...(update.linked ?? []),
    ].filter((name) => Object.hasOwn(seen, name));
    return { rowId: update.rowId, seen, names };
  });
  const fields = [...new Set(compared.flatMap((item) => item.names))];
  if (fields.length === 0) return;
  const rowIds = [
    ...new Set(
      compared.flatMap((item) => (item.names.length > 0 ? [item.rowId] : [])),
    ),
  ];
  const current = new Map<string, RowRecord>();
  for (let index = 0; index < rowIds.length; index += MAX_READ_LIMIT) {
    const chunk = rowIds.slice(index, index + MAX_READ_LIMIT);
    const rows = (await runRows(
      tx,
      buildReadRows(engine, {
        rowIds: chunk,
        limit: chunk.length,
        timeZone: "UTC",
        fields,
      }),
    )) as RowRecord[];
    for (const row of rows) current.set(row.id.toLowerCase(), row);
  }
  eachRecord(compared, (item) => {
    if (item.names.length === 0) return;
    const row = current.get(item.rowId.toLowerCase());
    if (!row) throw new AppError("no_row");
    for (const name of item.names) {
      const column = engine.table.columns.find((entry) => entry.name === name);
      if (!column) throw new AppError("unknown_column", name);
      if (
        sameAsSeen(
          column.fieldType,
          ownValue(row, name),
          ownValue(item.seen, name),
        )
      )
        continue;
      throw new AppError("row_conflict", column.label);
    }
  });
}

/** Linked rows, and the row each must still point to, or none, in `column`. */
export type KeysHeld = {
  /** The field that lists them, shown from its other side. */
  column: EngineColumn;
  keys: ReadonlyMap<string, string | null>;
};

/**
 * Refuses to take a linked row from where another write has put it since:
 * the key is read on the rows locked, in the order of their ids.
 */
export async function assertKeysHeld(
  tx: AuditTx,
  engine: EngineCatalog,
  held: KeysHeld,
): Promise<void> {
  const { fkColumn, targetTableId } = held.column.relation ?? {};
  const target = engine.tables.get(targetTableId ?? "");
  if (!fkColumn || !target) throw new AppError("invalid_relation");
  const ids = [...held.keys.keys()].sort(compareCodeUnits);
  for (let index = 0; index < ids.length; index += MAX_READ_LIMIT) {
    const chunk = ids.slice(index, index + MAX_READ_LIMIT);
    const rows = await runRows(
      tx,
      buildReadHolders({
        table: target.physicalName,
        column: fkColumn,
        ids: chunk,
      }),
    );
    const now = new Map(rows.map((row) => [String(row.id), row.key]));
    if (chunk.some((id) => now.get(id) !== held.keys.get(id))) {
      throw new AppError("row_conflict", held.column.label);
    }
  }
}

/**
 * The place that puts rows back where the first of them stands: just after
 * the nearest row above it, else just before the nearest below, among those
 * that stay and that who moves them may write beside.
 */
async function placeHeld(
  tx: AuditTx,
  engine: EngineCatalog,
  rowIds: readonly string[],
): Promise<RowPlace> {
  const [first] = await runRows(
    tx,
    buildReadRows(engine, { rowIds, fields: [], place: true, limit: 1 }),
  );
  if (!first) throw new AppError("no_row");
  const nearest = async (newestFirst: boolean) => {
    const [row] = await runRows(
      tx,
      buildReadRows(actingOn(engine, "rows.write"), {
        after: rowAfter(first),
        newestFirst,
        excludeRowIds: rowIds,
        fields: [],
        limit: 1,
      }),
    );
    return row && readId([row]);
  };
  const above = await nearest(true);
  if (above) return { after: above };
  const below = await nearest(false);
  if (below) return { before: below };
  throw new AppError("no_row");
}

/**
 * Puts rows just before or just after another, keeping the order they had
 * among themselves, and answers with the place that puts them back. Only
 * their place changes: the trail records the move, their last change stays
 * as it was, and a locked or signed row stays where it is. A move taken back,
 * or made again, says which `change` first made it (`since`): a row that
 * someone else has moved since stays (`kept`), and one that is gone is passed
 * over.
 */
export async function moveRows(
  db: Database,
  context: WriteContext,
  engine: EngineCatalog,
  rowIds: readonly string[],
  place: RowPlace,
  since?: string,
): Promise<{ ids: string[]; former: RowPlace; kept: string[] }> {
  const target = placeTarget(place).rowId.toLowerCase();
  if (rowIds.some((id) => id.toLowerCase() === target)) {
    throw new AppError("invalid_place");
  }
  return withAudit(db, auditContext(context), async (tx) => {
    // The order, then the rows: every move takes them so.
    await runRows(tx, buildOrderLock(context.physicalName));
    const statuses = await lockRows(tx, context.physicalName, rowIds);
    let moving = rowIds;
    let kept: string[] = [];
    if (since !== undefined) {
      const there = [...statuses.keys()];
      kept = await movedByOthers(tx, context, there, since);
      moving = there.filter((id) => !kept.includes(id));
      if (moving.length === 0) return { ids: [], former: place, kept };
    }
    const positions = await placesBeside(
      tx,
      context.physicalName,
      place,
      moving.length,
    );
    const closed = await closedStates(tx, context.tableId, { fields: [] });
    for (const rowId of moving) {
      const status = statuses.get(rowId.toLowerCase());
      if (status === undefined) {
        throw new AppError("no_row");
      }
      assertOpen(status, closed);
    }
    const former = await placeHeld(tx, engine, moving);
    const moved = await runRows(
      tx,
      buildMoveRows({
        table: context.physicalName,
        rowIds: moving,
        positions,
      }),
    );
    return { ids: moved.map((row) => readId([row])), former, kept };
  });
}

/** Of these rows, those someone else has moved since a change that moved them. */
async function movedByOthers(
  tx: AuditTx,
  context: WriteContext,
  rowIds: readonly string[],
  change: string,
): Promise<string[]> {
  if (rowIds.length === 0) return [];
  const rows = await runRows(
    tx,
    buildFindOthersMoves({
      tableId: context.tableId,
      rowIds,
      change,
      userId: context.userId,
    }),
  );
  return rows.map((row) => String(row.id));
}

/**
 * Deletes rows. What they were linked to is changed here, under each linked
 * row's own table and refused in a state that closes it (`row-links.ts`),
 * and kept in the same transaction for a restore.
 */
export async function deleteRows(
  db: Database,
  context: WriteContext,
  rowIds: readonly string[],
): Promise<{ ids: string[]; touchedTables: string[] }> {
  const map = await linkMapOf(db, context.tableId);
  const touchedTables = await withAudit(
    db,
    auditContext(context),
    async (tx) => {
      await context.first?.(tx);
      return deleteRowsIn(tx, context, map, rowIds);
    },
  );
  return { ids: [...rowIds], touchedTables };
}

/**
 * Deletes rows their writer had added, or put back: those of `reached`, and
 * that nobody else has worked on since, asked once they are locked. The
 * others stay (`kept`); one that is gone already is in neither list.
 */
export async function takeBackRows(
  db: Database,
  context: WriteContext,
  rowIds: readonly string[],
  reached: readonly string[],
): Promise<{ ids: string[]; kept: string[]; touchedTables: string[] }> {
  const map = await linkMapOf(db, context.tableId);
  const mayGo = new Set(reached.map((id) => id.toLowerCase()));
  return withAudit(db, auditContext(context), async (tx) => {
    const there = await lockRows(tx, context.physicalName, rowIds);
    const left = [...there.keys()];
    const theirs =
      left.length > 0
        ? await runRows(
            tx,
            buildFindOthersWork({
              tableId: context.tableId,
              rowIds: left,
              userId: context.userId,
              namedBy: namedByRows(map),
            }),
          )
        : [];
    const worked = new Set(theirs.map((row) => String(row.id)));
    const goes = (id: string) => mayGo.has(id) && !worked.has(id);
    const ids = left.filter(goes);
    const touchedTables = await deleteRowsIn(tx, context, map, ids);
    return { ids, kept: left.filter((id) => !goes(id)), touchedTables };
  });
}

/**
 * Deletes rows in a transaction another write opened, and answers the
 * tables their links touched.
 */
export async function deleteRowsIn(
  tx: AuditTx,
  context: WriteContext,
  map: LinkMap,
  rowIds: readonly string[],
): Promise<string[]> {
  const touched = new Set<string>();
  const closed = await closedStates(tx, context.tableId, { delete: true });
  // A row that many of these list loses them in one event.
  const lists = new LinkLists();
  const statuses = await lockRows(tx, context.physicalName, rowIds);
  eachRecord(rowIds, (rowId) => {
    const status = statuses.get(rowId.toLowerCase());
    if (status === undefined) throw new AppError("no_row");
    assertOpen(status, closed);
  });
  // Before their links go, and once no other can be made.
  await assertUntouchedSince(tx, context, rowIds, namedByRows(map));
  for (const [place, rowId] of rowIds.entries()) {
    const detached = await ofRecord(place, async () => {
      const links = await detachLinks(tx, context, map, rowId, lists);
      readId(
        await runRows(
          tx,
          buildDelete({ table: context.physicalName, id: rowId }),
        ),
      );
      return links;
    });
    for (const id of detached.touched) touched.add(id);
    // In the same transaction, so the event shares the delete's timestamp.
    if (hasLinks(detached.kept)) {
      await tx
        .insertInto("auditEvents")
        .values({
          userId: context.userId,
          action: "update",
          tableId: context.tableId,
          recordId: rowId,
          ...linkMarker(detached.kept),
          reason: context.reason,
          source: context.source,
        })
        .execute();
    }
  }
  await lists.write(tx);
  return [...touched];
}

type LastDelete = {
  id: string;
  recordId: string | null;
  oldValue: unknown;
  occurredAt: Date;
  userId: string;
  displayName: string;
};

/**
 * The source of the delete that took back a new row its writer was refused,
 * up to 0.37.0 (ADR 0246): the row waits in the trash, where its writer does
 * not reach it.
 */
const REFUSED_SOURCE = "refused";

/**
 * The last `delete` of each row of a table, newest first: one event a
 * row, however often the row was deleted and put back. A collaborator's
 * own (`deletedBy`) leave out the rows a refusal took back.
 */
function lastDeletes(
  db: Database,
  tableId: string,
  input: {
    rowIds: readonly string[] | null;
    deletedBy: string | undefined;
    limit: number;
    offset: number;
  },
): Promise<LastDelete[]> {
  let each = db
    .selectFrom("auditEvents as e")
    .distinctOn("e.recordId")
    .select(["e.id", "e.recordId", "e.oldValue", "e.occurredAt", "e.userId"])
    .where("e.tableId", "=", tableId)
    .where("e.action", "=", "delete")
    .where("e.recordId", "is not", null);
  if (input.rowIds) each = each.where("e.recordId", "in", [...input.rowIds]);
  if (input.deletedBy) {
    each = each.where((eb) =>
      eb.or([eb("e.source", "is", null), eb("e.source", "<>", REFUSED_SOURCE)]),
    );
  }
  let last = db
    .selectFrom(
      each
        .orderBy("e.recordId")
        .orderBy("e.writeOrder", (order) => order.desc().nullsLast())
        .orderBy("e.occurredAt", "desc")
        .orderBy("e.id", "desc")
        .as("d"),
    )
    .innerJoin("users as u", "u.id", "d.userId")
    .select([
      "d.id",
      "d.recordId",
      "d.oldValue",
      "d.occurredAt",
      "d.userId",
      "u.displayName",
    ]);
  // Only the rows whose last delete is this account's.
  if (input.deletedBy) last = last.where("d.userId", "=", input.deletedBy);
  return last
    .orderBy("d.occurredAt", "desc")
    .orderBy("d.id", "desc")
    .limit(input.limit)
    .offset(input.offset)
    .execute();
}

/**
 * Latest `delete` snapshot of each row, for rows that do not exist now,
 * newest first. It reads rows, not a window of events: a row deleted and
 * put back many times filled such a window alone, and hid every other row
 * of the trash, or made a restore of several rows miss one of them.
 */
async function deletedSnapshots(
  db: Database,
  context: { tableId: string; physicalName: string },
  rowIds: readonly string[] | null,
  limit: number,
  /** Only the rows this account deleted last. */
  deletedBy?: string,
  /** How many still-deleted rows to pass over, newest first. */
  skip = 0,
): Promise<
  Array<{
    recordId: string;
    /** The `delete` event of the trail that holds the row. */
    eventId: string;
    snapshot: Record<string, unknown>;
    deletedAt: string;
    deletedBy: string;
  }>
> {
  if (rowIds?.length === 0) return [];
  const result: Array<{
    recordId: string;
    eventId: string;
    snapshot: Record<string, unknown>;
    deletedAt: string;
    deletedBy: string;
  }> = [];
  let passed = 0;
  // Rows put back since are passed over: read on until the page is full.
  const page = rowIds ? rowIds.length : Math.max(limit * 2, 50);
  for (let offset = 0; result.length < limit; offset += page) {
    const events = await lastDeletes(db, context.tableId, {
      rowIds,
      deletedBy,
      limit: page,
      offset,
    });
    const ids = events.flatMap((event) => event.recordId ?? []);
    if (ids.length === 0) break;
    const present = await runStatement(
      db,
      buildExistingIds({ table: context.physicalName, ids }),
    );
    const alive = new Set(present.map((row) => String(row.id)));
    for (const event of events) {
      if (
        !event.recordId ||
        alive.has(event.recordId) ||
        !event.oldValue ||
        typeof event.oldValue !== "object"
      ) {
        continue;
      }
      if (passed < skip) {
        passed += 1;
        continue;
      }
      result.push({
        recordId: event.recordId,
        eventId: event.id,
        snapshot: event.oldValue as Record<string, unknown>,
        deletedAt: event.occurredAt.toISOString(),
        deletedBy: event.displayName,
      });
      if (result.length >= limit) break;
    }
    if (events.length < page) break;
  }
  return result;
}

export async function listTrash(
  db: Database,
  engine: EngineCatalog,
  context: { tableId: string; physicalName: string },
  limit: number,
  /**
   * A collaborator with field or row rules: only the rows they deleted,
   * named by their primary field when they see it on every row. A deleted
   * row is compared with no rule any more.
   */
  deletedBy?: string,
  offset = 0,
) {
  const { access, table } = engine;
  const primary = table.primaryColumn;
  const named =
    primary &&
    !access?.hidden(table.id, primary) &&
    access?.shownOn?.(table.id, primary) === undefined
      ? primary
      : undefined;
  const deleted = await deletedSnapshots(
    db,
    context,
    null,
    limit,
    deletedBy,
    offset,
  );
  return deleted.map((item) => ({
    rowId: item.recordId,
    label:
      cellText(named ? ownValue(item.snapshot, named) : item.recordId) ||
      item.recordId,
    deletedAt: item.deletedAt,
    deletedBy: item.deletedBy,
  }));
}

/**
 * A row as its table stores it, by field, as the trail keeps one deleted:
 * no formula nor lookup, and a link by its key. Empty once it is gone.
 */
export async function storedRow(
  db: Database | AuditTx,
  physicalName: string,
  rowId: string,
): Promise<Record<string, unknown>> {
  const { rows } = await sql<{ row: Record<string, unknown> }>`
    select to_jsonb(t) as row from ${sql.table(physicalName)} t
     where t.id = ${rowId}
  `.execute(db);
  return rows[0]?.row ?? {};
}

/**
 * Of rows an account deleted, those it still may bring back (`mine`), and
 * those that stay deleted (`left`): someone else has deleted them since, or
 * the trash holds them no more. One that is there already is in neither list.
 */
export async function deletedStill(
  db: Database,
  context: { tableId: string; physicalName: string },
  rowIds: readonly string[],
  userId: string,
): Promise<{ mine: string[]; left: string[] }> {
  const asked = [...new Set(rowIds.map((id) => id.toLowerCase()))];
  const mine = (
    await deletedSnapshots(db, context, asked, asked.length, userId)
  ).map((item) => item.recordId);
  const others = asked.filter((id) => !mine.includes(id));
  if (others.length === 0) return { mine, left: [] };
  const present = await runStatement(
    db,
    buildExistingIds({ table: context.physicalName, ids: others }),
  );
  const there = new Set(present.map((row) => String(row.id)));
  return { mine, left: others.filter((id) => !there.has(id)) };
}

/**
 * Brings deleted rows back from their audit snapshot, as drafts, then their
 * links. `linksNotRestored` counts those left out because the row on the
 * other side was locked or signed meanwhile.
 */
export async function restoreRows(
  db: Database,
  engine: EngineCatalog,
  context: WriteContext,
  rowIds: readonly string[],
  /** Only rows this account deleted last: a collaborator with rules. */
  deletedBy?: string,
): Promise<{
  ids: string[];
  linksNotRestored: number;
  /** Values that no longer fit their field, since converted: left empty. */
  valuesCleared: number;
  touchedTables: string[];
}> {
  const snapshots = await deletedSnapshots(
    db,
    context,
    rowIds,
    rowIds.length,
    deletedBy,
  );
  if (snapshots.length !== rowIds.length) {
    throw new AppError("unknown_row");
  }
  const saved = await linksForRestore(db, context.tableId, snapshots);
  const map = await linkMapOf(db, context.tableId);
  const physical = engine.table.columns
    .filter(
      (column) =>
        isWritableType(column.fieldType) ||
        column.fieldType === "relation_one_to_many",
    )
    .filter((column) => column.relation?.direction !== "inverse")
    .map(({ name, fieldType, config }) => ({ name, fieldType, config }));
  const restoring = { ...context, source: "restore" };
  const stamps = await stampsOf(db, context.tableId);
  const outcome = await withAudit(
    db,
    { ...auditContext(context), source: "restore" },
    async (tx) => {
      const keys = await planOwnKeys(
        tx,
        restoring,
        map,
        snapshots,
        saved,
        new Set(physical.map((column) => column.name)),
      );
      let refused = keys.refused;
      let cleared = 0;
      const touched = new Set<string>();
      // What comes back takes the names its options have now (below).
      await holdFields(
        tx,
        engine,
        context,
        physical.map((column) => column.name),
        [],
      );
      const heldRows = await runRows(
        tx,
        buildReadHeldCells({
          events: snapshots.map((item) => item.eventId),
          columns: physical.map((column) => column.name),
        }),
      );
      const heldBy = new Map(
        heldRows.map((row) => [
          String(row.event),
          (row.held ?? {}) as Record<
            string,
            string | boolean | string[] | null
          >,
        ]),
      );
      const renames = await renamesSince(
        tx,
        snapshots.map((item) => item.eventId),
      );
      // No row takes a place while these look whether theirs is free.
      await runRows(tx, buildOrderLock(context.physicalName));
      for (const item of snapshots) {
        const left = keys.left.get(item.recordId);
        const columns = left
          ? physical.filter((column) => !left.has(column.name))
          : physical;
        const held = heldBy.get(item.eventId) ?? {};
        const values: Record<string, unknown> = {};
        for (const column of columns) {
          const value = ownValue(held, column.name) ?? null;
          if (value === null) continue;
          const back = readUnderNamesNow(
            column,
            value,
            renames(item.eventId, column.name),
            (cell) => restoredCell(column, cell),
          );
          if (back === undefined) cleared += 1;
          values[column.name] = back ?? null;
        }
        readId(
          await runRows(
            tx,
            buildRestoreRow({
              table: context.physicalName,
              columns,
              stamps,
              values,
              id: item.recordId,
              event: item.eventId,
            }),
          ),
        );
      }
      // Every row is back: a key between two of them can be written.
      await keepingStamps(tx, async () => {
        for (const { rowId, column, targetId } of keys.later) {
          readId(
            await runRows(
              tx,
              buildSetLink({
                table: context.physicalName,
                column,
                rowId,
                targetId,
              }),
            ),
          );
        }
      });
      // A key that came back shows again on the row it points to.
      const lists = new LinkLists();
      await recordKeyReturns(tx, restoring, keys.back, lists);
      for (const { key } of keys.back) {
        if (key.inverseField !== null) touched.add(key.tableId);
      }
      for (const item of snapshots) {
        const links = saved.get(item.recordId);
        if (!links) continue;
        const back = await reattachLinks(
          tx,
          restoring,
          map,
          item.recordId,
          links,
          lists,
        );
        refused += back.refused;
        for (const id of back.touched) touched.add(id);
      }
      await lists.write(tx);
      // A row comes back inside the row rule of whoever restores it, its
      // links included (ADR 0112): theirs may have narrowed since. What it
      // holds is its own, as it was deleted.
      const returned = snapshots.map((item) => item.recordId);
      await assertOwnRowsStayInRule(tx, engine, returned);
      await assertUntouchedSince(tx, context, returned);
      return { refused, cleared, touched: [...touched] };
    },
  );
  return {
    ids: snapshots.map((item) => item.recordId),
    linksNotRestored: outcome.refused,
    valuesCleared: outcome.cleared,
    touchedTables: outcome.touched,
  };
}

export async function setRowStatus(
  db: Database,
  input: {
    userId: string;
    role: AuditRole;
    table: { id: string; physicalName: string };
    rowId: string;
    status: "submitted" | "locked" | "draft";
    source?: string;
    depth?: number;
    names?: (field: string) => boolean;
  },
): Promise<void> {
  await transitionRow(db, {
    userId: input.userId,
    role: input.role,
    table: input.table,
    rowId: input.rowId,
    transitionKey: transitionKeyForStatus(input.status),
    source: input.source,
    depth: input.depth,
    names: input.names,
  });
}

/**
 * Where a row's last step comes from when a copy put it in its state: it
 * names whoever made the copy, not who took the step in the table copied
 * (ADR 0167).
 */
const COPY_SOURCES: ReadonlySet<string> = new Set(["snapshot", "duplicate"]);

export async function transitionRow(
  db: Database,
  input: {
    userId: string;
    role: AuditRole;
    table: { id: string; physicalName: string };
    rowId: string;
    transitionKey: string;
    reason?: string;
    meaning?: string;
    /** What whoever takes the step was asked to prove; absent, nothing. */
    proved?: TransitionSignature;
    source?: string;
    depth?: number;
    /** The fields whoever takes the step may be told are empty; none unsaid. */
    names?: (field: string) => boolean;
  },
): Promise<{ from: string; to: string; transitionKey: string }> {
  let outcome = { from: "", to: "", transitionKey: input.transitionKey };

  await withAudit(
    db,
    {
      userId: input.userId,
      tableId: input.table.id,
      action: input.transitionKey,
      unlock: input.transitionKey === "unlock",
      reason: input.reason ?? null,
      source: input.source ?? "web",
      events: { depth: input.depth ?? 0 },
    },
    async (tx) => {
      // The row held, no circuit is saved until the step is taken.
      const current = await lockRow(tx, input.table.physicalName, input.rowId);
      const circuit = await loadTableCircuit(tx, input.table.id);
      const transition = findAllowedTransition(
        circuit,
        current,
        input.transitionKey,
        input.role,
      );
      if (transition.requireReason) {
        if (!input.reason || input.reason.trim() === "") {
          throw new AppError("reason_required");
        }
      }
      if (transition.requireFields.length > 0) {
        // What the row holds now, under its lock: the step's fields are
        // filled there, or the step waits for them. One in the trash, which
        // nobody can fill, is not waited for until it is put back.
        const values = await storedRow(
          tx,
          input.table.physicalName,
          input.rowId,
        );
        const blank = transition.requireFields.filter((field) =>
          isBlankCell(ownValue(values, field)),
        );
        if (blank.length > 0) {
          const named = await tx
            .selectFrom("dataColumns")
            .select(["name", "label"])
            .where("tableId", "=", input.table.id)
            .where("name", "in", blank)
            .where(liveColumn())
            .execute();
          const waited = blank.flatMap(
            (field) => named.find((column) => column.name === field) ?? [],
          );
          if (waited.length > 0) {
            const told = waited.find(({ name }) => input.names?.(name));
            throw new AppError("value_required", told?.label);
          }
        }
      }
      if (transition.fourEyes) {
        const previous = await tx
          .selectFrom("auditEvents")
          .select(["userId", "source"])
          .where("tableId", "=", input.table.id)
          .where("recordId", "=", input.rowId)
          .where("action", "in", [
            "submit",
            "lock",
            "unlock",
            "sign",
            "transition",
          ])
          // A row the circuit's change moved took no step: whoever took
          // the last one is still the one to differ from.
          .where((eb) =>
            eb.or([
              eb("source", "is", null),
              eb("source", "<>", CIRCUIT_SOURCE),
            ]),
          )
          .orderBy("id", "desc")
          .executeTakeFirst();
        if (previous?.source && COPY_SOURCES.has(previous.source)) {
          throw new AppError("four_eyes_copied");
        }
        if (previous && previous.userId === input.userId) {
          throw new AppError("four_eyes");
        }
      }
      if (transition.signature !== "none") {
        if (!input.meaning || input.meaning.trim() === "") {
          throw new AppError("meaning_required");
        }
        assertProved(transition, input.proved);
        const named = await tx
          .selectFrom("users")
          .select("displayName")
          .where("id", "=", input.userId)
          .executeTakeFirst();
        const displayName = named?.displayName;
        if (!displayName) {
          throw new AppError("no_row");
        }
        await tx
          .insertInto("rowSignatures")
          .values({
            userId: input.userId,
            tableId: input.table.id,
            recordId: input.rowId,
            displayName,
            meaning: input.meaning.trim(),
          })
          .execute();
      }
      readId(
        await runRows(
          tx,
          buildSetStatus({
            table: input.table.physicalName,
            id: input.rowId,
            status: transition.toStateKey,
          }),
        ),
      );
      outcome = {
        from: current,
        to: transition.toStateKey,
        transitionKey: transition.key,
      };
    },
  );
  return outcome;
}

export async function signRow(
  db: Database,
  input: {
    userId: string;
    table: { id: string; physicalName: string };
    rowId: string;
    meaning: string;
    source?: string;
    depth?: number;
    role?: AuditRole;
  },
): Promise<void> {
  await transitionRow(db, {
    userId: input.userId,
    role: input.role ?? "owner",
    table: input.table,
    rowId: input.rowId,
    transitionKey: "sign",
    meaning: input.meaning,
    proved: "password",
    source: input.source,
    depth: input.depth,
  });
}

/** The numbers of a trail payload, each as the text the database writes. */
export function trailNumbers(payload: RawBuilder<unknown>) {
  return sql<Record<
    string,
    string
  > | null>`(case when jsonb_typeof(${payload}) = 'object' then (select jsonb_object_agg(n.key, n.value #>> '{}') from jsonb_each(${payload}) n where jsonb_typeof(n.value) = 'number') end)`;
}

/**
 * The documents a trail payload holds in these JSON fields, each as the text
 * the database writes, which is what their cells read. Parsed, a document
 * would lose the digits of its long numbers.
 */
function trailDocuments(
  payload: RawBuilder<unknown>,
  fields: readonly string[],
) {
  return sql<Record<
    string,
    string
  > | null>`(case when jsonb_typeof(${payload}) = 'object' then (select jsonb_object_agg(f.name, (${payload} -> f.name)::text) from unnest(${[...fields]}::text[]) f(name) where jsonb_typeof(${payload} -> f.name) in ('object', 'array')) end)`;
}

/**
 * The events of a row's history before the place a page ended (a cursor
 * as `auditReadInputSchema` takes it), in the list's own order: the
 * trail's write order, then, for the events from before that order was
 * kept, their instant and their id.
 */
function beforePlace(cursor: string | undefined) {
  if (!cursor) return sql<boolean>`true`;
  if (cursor.startsWith("w")) {
    return sql<boolean>`(e.write_order < ${cursor.slice(1)}::bigint or e.write_order is null)`;
  }
  const [at = "", id = ""] = cursor.slice(1).split("~");
  return sql<boolean>`(e.write_order is null and (e.occurred_at < ${at}::timestamptz or (e.occurred_at = ${at}::timestamptz and e.id < ${id}::uuid)))`;
}

/**
 * Whether an event of a trail changed this field, whatever it did to the row:
 * a row made with a value in it, deleted with one, or put back. Nothing and
 * an empty value are the same. `event` keeps the row before and after in
 * `old_value` and `new_value`.
 */
export function changedField(
  event: RawBuilder<unknown>,
  field: string | undefined,
) {
  if (field === undefined) return sql<boolean>`true`;
  return sql<boolean>`(nullif(${event}.old_value -> ${field}, 'null'::jsonb) is distinct from nullif(${event}.new_value -> ${field}, 'null'::jsonb))`;
}

/**
 * A row's events before a place, in the history's order, `limit` at most.
 * The events are chosen first, by their columns alone, and only those are
 * joined to their authors and given what is computed: asked of the row's
 * every event before the sort, an instant's text alone cost a long history
 * more than its read.
 */
function historyRows(
  db: Database,
  tableId: string,
  recordId: string,
  cursor: string | undefined,
  limit: number,
  field: string | undefined,
  documents: readonly string[],
) {
  return db
    .selectFrom(
      db
        .selectFrom("auditEvents as e")
        .select([
          "e.id",
          "e.occurredAt",
          "e.userId",
          "e.impersonatedUserId",
          "e.action",
          "e.oldValue",
          "e.newValue",
          "e.reason",
          "e.source",
          "e.writeOrder",
        ])
        .where("e.tableId", "=", tableId)
        .where("e.recordId", "=", recordId)
        .where(beforePlace(cursor))
        .where(changedField(sql.ref("e"), field))
        .orderBy("e.writeOrder", (order) => order.desc().nullsLast())
        .orderBy("e.occurredAt", "desc")
        .orderBy("e.id", "desc")
        .limit(limit)
        .as("e"),
    )
    .innerJoin("users as u", "u.id", "e.userId")
    .leftJoin("users as p", "p.id", "e.impersonatedUserId")
    .select([
      "e.id",
      "e.occurredAt",
      "e.userId",
      "u.displayName",
      "p.displayName as actingName",
      "e.action",
      "e.oldValue",
      "e.newValue",
      "e.reason",
      "e.source",
      "e.writeOrder",
      // To the microsecond: a cursor of a date read here would lose it.
      exactInstant("e.occurredAt").as("occurredExact"),
    ])
    .select([
      trailNumbers(sql.ref("e.old_value")).as("oldNumbers"),
      trailNumbers(sql.ref("e.new_value")).as("newNumbers"),
      trailDocuments(sql.ref("e.old_value"), documents).as("oldDocuments"),
      trailDocuments(sql.ref("e.new_value"), documents).as("newDocuments"),
    ])
    .orderBy("e.writeOrder", (order) => order.desc().nullsLast())
    .orderBy("e.occurredAt", "desc")
    .orderBy("e.id", "desc");
}

type HistoryRow = Awaited<
  ReturnType<ReturnType<typeof historyRows>["execute"]>
>[number];

/** Where an event stands in its row's history, as `beforePlace` reads it. */
function placeOf(event: HistoryRow): string {
  return event.writeOrder === null
    ? `t${event.occurredExact}~${event.id}`
    : `w${event.writeOrder}`;
}

/**
 * A page of a row's history, newest first: the latest events, or those
 * before `page.cursor`; `next` is where this page ends when earlier events
 * exist, and null at the row's first.
 */
export async function readAudit(
  db: Database,
  tableId: string,
  recordId: string,
  hidden: (column: string) => boolean = () => false,
  budget?: ReadBudget,
  page: {
    cursor?: string | undefined;
    size?: number;
    /** Only the events that changed this field. */
    field?: string | undefined;
    /** The table's JSON fields, whose documents come as their text. */
    documents?: readonly string[];
  } = {},
) {
  const size = page.size ?? HISTORY_PAGE;
  // One more than the page: whether an earlier event exists.
  const wanted = size + 1;
  const kept: HistoryRow[] = [];
  let from = page.cursor;
  for (;;) {
    const read = await rowsWithin(
      historyRows(
        db,
        tableId,
        recordId,
        from,
        wanted,
        page.field,
        page.documents ?? [],
      ),
      budget,
    );
    // The event that keeps a deleted row's links is the trash's own. Left
    // out here and not by the statement, which would have to open every
    // value the row ever held to find those few; what they took of the
    // page is read again from where it stopped.
    kept.push(...read.filter((row) => !isLinkMarker(row.oldValue)));
    const last = read.at(-1);
    if (!last || read.length < wanted || kept.length >= wanted) break;
    from = placeOf(last);
  }
  const rows = kept.slice(0, size);
  const last = rows.at(-1);
  const visible = (
    payload: unknown,
    numbers: unknown,
    documents: Record<string, string> | null,
  ): unknown => {
    const value = withExactNumbers(payload, numbers);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return value ?? null;
    }
    return Object.fromEntries(
      Object.entries({ ...value, ...documents }).filter(
        ([name]) => !hidden(name),
      ),
    );
  };
  return {
    events: rows.map((row) => ({
      id: row.id,
      occurredAt: row.occurredAt.toISOString(),
      userId: row.userId,
      displayName: row.displayName,
      actingName: row.actingName,
      action: row.action,
      oldValue: visible(row.oldValue, row.oldNumbers, row.oldDocuments),
      newValue: visible(row.newValue, row.newNumbers, row.newDocuments),
      reason: row.reason,
      source: row.source,
    })),
    next: kept.length > size && last ? placeOf(last) : null,
  };
}

/**
 * Each row's last signature, whatever state its circuit names, while the
 * row still holds the values it signed: a change since, of a value or a
 * link, leaves it to the row's history. On TableurDB's own rows a change
 * is an update in the trail written after the step that signed, by its
 * write order where both have one; on a client's, a write TableurDB
 * applied there since (a change made outside is the seal's to tell).
 */
export async function attachSignatures(
  db: Database,
  table: { id: string; external: boolean },
  rows: RowRecord[],
): Promise<
  Array<
    RowRecord & {
      tableurdb_signature: {
        displayName: string;
        meaning: string;
        signedAt: string;
      } | null;
    }
  >
> {
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return [];
  const tableId = table.id;
  // A signature's record is text, a client's key; a row of TableurDB's is
  // named by its uuid on the trail.
  const changedSince = table.external
    ? sql<boolean>`(exists (
        select 1 from external_writes w
          join external_write_steps a on a.write_id = w.id and a.step = 'applied'
         where w.table_id = s.table_id and w.row_id = s.record_id
           and a.at > s.signed_at) or ${replacedSince("s")})`
    : sql<boolean>`exists (
        select 1 from audit_events e
         where e.table_id = s.table_id and e.record_id = s.record_id::uuid
           and e.action = 'update'
           and coalesce(
             e.write_order > (
               select max(g.write_order) from audit_events g
                where g.table_id = s.table_id and g.record_id = s.record_id::uuid
                  and g.action in ('submit', 'lock', 'unlock', 'sign', 'transition')
                  and g.occurred_at = s.signed_at),
             e.occurred_at > s.signed_at))`;
  const signatures = await db
    .selectFrom("rowSignatures as s")
    .select(["s.recordId", "s.displayName", "s.meaning", "s.signedAt"])
    .where("s.tableId", "=", tableId)
    .where("s.recordId", "in", ids)
    .where(sql<boolean>`not ${changedSince}`)
    .orderBy("s.signedAt", "desc")
    .execute();
  const latest = new Map<
    string,
    { displayName: string; meaning: string; signedAt: string }
  >();
  for (const signature of signatures) {
    if (!latest.has(signature.recordId)) {
      latest.set(signature.recordId, {
        displayName: signature.displayName,
        meaning: signature.meaning,
        signedAt: signature.signedAt.toISOString(),
      });
    }
  }
  return rows.map((row) => ({
    ...row,
    tableurdb_signature: latest.get(row.id) ?? null,
  }));
}
