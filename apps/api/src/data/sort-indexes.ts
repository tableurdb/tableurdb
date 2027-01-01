/**
 * The indexes a view's sort is read by (ADR 0195): for each TableurDB table,
 * one per field and direction that one of its live views orders its rows by
 * first, so that a page of the view is read in the index's order instead of
 * sorting the whole table at every page. The task `sort_indexes` keeps them
 * in step with the views through the owner's functions, on tables small
 * enough to wait while one is built; the tables' owner builds the others
 * beside the writes, at the start or with `tableurdb database indexes`.
 */
import {
  buildDropIndexConcurrently,
  buildDropSortIndex,
  buildSortIndex,
  buildSortIndexConcurrently,
  buildSortIndexStates,
  buildSortIndexTarget,
  buildTableBytes,
  ceilingOf,
  firstOrderTerm,
  normalizeViewConfig,
  sortIndexName,
  sortIndexOf,
  type RowSort,
  type SortIndex,
} from "@tableurdb/core";
import {
  connectSession,
  type Database,
  type Executor,
  KEEP_ALIVE,
  runStatement,
} from "@tableurdb/db";
import { sql } from "kysely";
import pg from "pg";
import { addJob, TASKS, type SqlExecutor } from "../queue/jobs.js";
import { loadEngines } from "./engine.js";
import { liveView } from "./live.js";

/** At most this many on a table: each is one more to write at every change of a row. */
export const MAX_SORT_INDEXES = ceilingOf("view.sort_indexes");

/**
 * The largest table, in bytes of rows, the application indexes while its
 * writes wait: some 300,000 rows of a few fields, built in half a second on
 * one core. A larger one waits for the tables' owner, who builds it beside
 * the writes.
 */
const INLINE_BYTES = 64 * 1024 * 1024;

/** One run at a time, the owner's build included: neither drops what the other builds. */
const LOCK = "tableurdb.sort_indexes";

/** A burst of changes to a table's views makes one run, this long after the last. */
const SETTLE_MS = 5_000;

/** Opening the connection the owner's build has to itself. */
const CONNECT_MS = 30_000;

/** One index on a very large table, waits for running writes included. */
const BUILD_MS = 2 * 60 * 60 * 1000;

/** The owner's build waits this long for a run of the task to end, then leaves. */
const LOCK_TRIES = 12;
const LOCK_WAIT_MS = 5_000;

export type SortIndexLog = {
  info: (fields: object, message: string) => void;
  error: (fields: object, message: string) => void;
};

type TablePlan = {
  /** The table's name in PostgreSQL. */
  table: string;
  /** The indexes its views order by, by name. */
  wanted: Map<string, SortIndex>;
  /** The sort indexes it has, by name: whether each is usable. */
  has: Map<string, boolean>;
};

export type SortIndexOutcome = {
  /** Another run held them: this one did nothing. */
  busy: boolean;
  built: number;
  dropped: number;
  /** Indexes of tables too large to build while their writes wait. */
  waiting: number;
  failed: number;
};

/**
 * Queues the task for a table whose views changed, or for every table at the
 * start. It joins the caller's transaction, so it exists only if the change
 * was saved; a second change before it runs puts it off rather than adding
 * another.
 */
export async function queueSortIndexes(
  executor: SqlExecutor,
  tableId?: string,
): Promise<void> {
  await addJob(executor, TASKS.sortIndexes, tableId ? { tableId } : {}, {
    jobKey: `sort_indexes:${tableId ?? "all"}`,
    jobKeyMode: "replace",
    runAt: new Date(Date.now() + SETTLE_MS),
    queueName: TASKS.sortIndexes,
  });
}

/**
 * What each table should have and has: the tables named, or every table
 * whose views order by a field or that has a sort index.
 */
async function planSortIndexes(
  db: Executor,
  tableIds?: readonly string[],
  onError?: (error: unknown, tableId: string) => void,
): Promise<TablePlan[]> {
  if (tableIds?.length === 0) return [];
  let views = db
    .selectFrom("views")
    .innerJoin("dataTables", "dataTables.id", "views.tableId")
    .select([
      "views.tableId as tableId",
      "views.viewType as viewType",
      "views.config as config",
      "dataTables.physicalName as table",
    ])
    .where(liveView())
    .where("dataTables.storage", "=", "native");
  if (tableIds) views = views.where("views.tableId", "in", tableIds);
  const ordered: Array<{ tableId: string; table: string; term: RowSort }> = [];
  for (const view of await views.execute()) {
    const term = firstOrderTerm(
      normalizeViewConfig(view.config, view.viewType),
    );
    if (term) ordered.push({ tableId: view.tableId, table: view.table, term });
  }
  const plans = new Map<string, TablePlan>();
  const plan = (table: string): TablePlan => {
    let found = plans.get(table);
    if (!found) {
      found = { table, wanted: new Map(), has: new Map() };
      plans.set(table, found);
    }
    return found;
  };
  // Each index a table's views order by, and how many of them do.
  const uses = new Map<
    string,
    Map<string, { index: SortIndex; views: number }>
  >();
  if (ordered.length > 0) {
    const { engineOf } = await loadEngines(
      db,
      [...new Set(ordered.map((view) => view.tableId))],
      () => true,
    );
    for (const view of ordered) {
      let index: SortIndex | undefined;
      try {
        index = sortIndexOf(engineOf(view.tableId), view.term);
      } catch (error) {
        onError?.(error, view.tableId);
        continue;
      }
      if (!index) continue;
      const name = sortIndexName(view.table, index);
      let counted = uses.get(view.table);
      if (!counted) {
        counted = new Map();
        uses.set(view.table, counted);
      }
      counted.set(name, { index, views: (counted.get(name)?.views ?? 0) + 1 });
    }
  }
  // The most used first, then by name, so that the same views keep the
  // same indexes from one run to the next.
  for (const [table, counted] of uses) {
    const into = plan(table);
    for (const [name, { index }] of [...counted.entries()]
      .sort(
        ([a, left], [b, right]) =>
          right.views - left.views || a.localeCompare(b),
      )
      .slice(0, MAX_SORT_INDEXES)) {
      into.wanted.set(name, index);
    }
  }
  const named = tableIds
    ? new Set(
        (
          await db
            .selectFrom("dataTables")
            .select("physicalName")
            .where("id", "in", tableIds)
            .execute()
        ).map((row) => row.physicalName),
      )
    : undefined;
  const states = await runStatement<{
    table: string;
    name: string;
    valid: boolean;
  }>(db, buildSortIndexStates());
  for (const state of states) {
    if (named && !named.has(state.table)) continue;
    plan(state.table).has.set(state.name, state.valid);
  }
  return [...plans.values()];
}

/** Bytes of rows of each table, as PostgreSQL counts its pages. */
async function tableBytes(
  db: Executor,
  tables: readonly string[],
): Promise<Map<string, number>> {
  if (tables.length === 0) return new Map();
  const rows = await runStatement<{ table: string; bytes: string }>(
    db,
    buildTableBytes(tables),
  );
  return new Map(rows.map((row) => [row.table, Number(row.bytes)]));
}

/** The indexes a plan lacks, or has unusable. */
function missing(plan: TablePlan): Array<[string, SortIndex]> {
  return [...plan.wanted.entries()].filter(
    ([name]) => plan.has.get(name) !== true,
  );
}

/**
 * Brings the sort indexes of the tables named, or of every table, in step
 * with their views: drops those no view orders by, or left unusable by a
 * build that stopped, and builds those missing on tables of at most
 * `inlineBytes`. A failure leaves that index for the next run; a run that
 * finds another under way leaves the work to it.
 */
export async function syncSortIndexes(
  db: Database,
  options: {
    tableIds?: readonly string[];
    inlineBytes?: number;
    log: (error: unknown, message: string) => void;
  },
): Promise<SortIndexOutcome> {
  const outcome: SortIndexOutcome = {
    busy: false,
    built: 0,
    dropped: 0,
    waiting: 0,
    failed: 0,
  };
  const inline = options.inlineBytes ?? INLINE_BYTES;
  await db.connection().execute(async (conn) => {
    const { rows } = await sql<{
      got: boolean;
    }>`select pg_try_advisory_lock(hashtext(${LOCK})) as got`.execute(conn);
    if (!rows[0]?.got) {
      outcome.busy = true;
      return;
    }
    try {
      const plans = await planSortIndexes(conn, options.tableIds, (error) => {
        options.log(error, "sort indexes of a table not read");
      });
      const bytes = await tableBytes(
        conn,
        plans.filter((plan) => missing(plan).length > 0).map((p) => p.table),
      );
      for (const plan of plans) {
        for (const [name, usable] of plan.has) {
          if (usable && plan.wanted.has(name)) continue;
          try {
            await runStatement(conn, buildDropSortIndex(plan.table, name));
            plan.has.delete(name);
            outcome.dropped += 1;
          } catch (error) {
            outcome.failed += 1;
            options.log(error, "sort index not dropped");
          }
        }
        for (const [name, index] of missing(plan)) {
          if (plan.has.has(name)) continue;
          if ((bytes.get(plan.table) ?? 0) > inline) {
            outcome.waiting += 1;
            continue;
          }
          try {
            await runStatement(conn, buildSortIndex(plan.table, index));
            outcome.built += 1;
          } catch (error) {
            outcome.failed += 1;
            options.log(error, "sort index not built");
          }
        }
      }
    } finally {
      await sql`select pg_advisory_unlock(hashtext(${LOCK}))`.execute(conn);
    }
  });
  return outcome;
}

/**
 * One run of the task: a table's indexes, or every table's from the
 * crontab. A table's run that finds another under way comes again once it
 * has ended; the hour's waits for the next hour.
 */
export async function runSortIndexes(
  db: Database,
  tableId: string | undefined,
  log: (error: unknown, message: string) => void,
  info?: (fields: object, message: string) => void,
): Promise<SortIndexOutcome> {
  const outcome = await syncSortIndexes(db, {
    ...(tableId ? { tableIds: [tableId] } : {}),
    log,
  });
  if (outcome.busy && tableId) await queueSortIndexes(db, tableId);
  if (outcome.built + outcome.dropped + outcome.waiting > 0) {
    info?.(outcome, "sort indexes in step with the views");
  }
  return outcome;
}

/**
 * How many sort indexes wait for the tables' owner: those of tables too
 * large to build while their writes wait. What a role that cannot build
 * them beside the writes tells its operator, at the start and in an alert.
 * Only the tables past the ceiling are planned: the alerts ask every few
 * minutes.
 */
export async function sortIndexesWaiting(
  db: Database,
  inlineBytes = INLINE_BYTES,
): Promise<number> {
  const viewed = await db
    .selectFrom("views")
    .innerJoin("dataTables", "dataTables.id", "views.tableId")
    .select(["dataTables.id as id", "dataTables.physicalName as table"])
    .where(liveView())
    .where("dataTables.storage", "=", "native")
    .distinct()
    .execute();
  const bytes = await tableBytes(
    db,
    viewed.map((table) => table.table),
  );
  const large = viewed
    .filter((table) => (bytes.get(table.table) ?? 0) > inlineBytes)
    .map((table) => table.id);
  const plans = await planSortIndexes(db, large);
  return plans.reduce((count, plan) => count + missing(plan).length, 0);
}

/**
 * Builds every sort index the views ask for and the tables lack, whatever
 * their size, beside the writes, on a connection of its own as the tables'
 * owner: the pool's limits are for requests. A run of the task under way
 * is waited for a minute; another build under way gets the work.
 */
export async function buildSortIndexes(
  db: Database,
  connectionString: string,
  log: SortIndexLog,
): Promise<void> {
  const plans = (await planSortIndexes(db)).filter(
    (plan) => missing(plan).length > 0,
  );
  if (plans.length === 0) return;
  const client = new pg.Client({
    connectionString,
    application_name: "tableurdb-sort-indexes",
    connectionTimeoutMillis: CONNECT_MS,
    // A build says nothing until it ends: the system checks meanwhile
    // that its server is still there.
    ...KEEP_ALIVE,
  });
  client.on("error", (error: Error) => {
    log.error({ err: error }, "sort index connection failed");
  });
  await connectSession(client, { statementMs: BUILD_MS });
  try {
    let got = false;
    for (let tries = 0; tries < LOCK_TRIES && !got; tries += 1) {
      if (tries > 0) {
        await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_MS));
      }
      const { rows } = await client.query<{ got: boolean }>(
        `select pg_try_advisory_lock(hashtext($1)) as got`,
        [LOCK],
      );
      got = rows[0]?.got === true;
    }
    if (!got) return;
    // Read again under the lock: a run of the task may have built some.
    for (const plan of await planSortIndexes(db)) {
      for (const [name, index] of missing(plan)) {
        try {
          if (plan.has.has(name)) {
            await client.query(buildDropIndexConcurrently(name).text);
          }
          const target = buildSortIndexTarget(plan.table, index);
          const { rows } = await client.query<{ target: string }>(
            target.text,
            target.values,
          );
          const on = rows[0]?.target;
          if (!on) continue;
          await client.query(buildSortIndexConcurrently(name, on).text);
          log.info({ table: plan.table }, "sort index built");
        } catch (error) {
          log.error({ err: error, table: plan.table }, "sort index failed");
        }
      }
    }
  } finally {
    await client.end();
  }
}
