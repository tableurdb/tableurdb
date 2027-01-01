import { EventEmitter } from "node:events";
import { loggedFields, quietError } from "../logged-error.js";
import { databaseUnreachableCounted, measureJob } from "../observability.js";
import { holdLiveness } from "./liveness.js";
import {
  Logger,
  parseCronItems,
  run,
  runMigrations,
  type CronItem,
  type LogFunctionFactory,
  type Runner,
  type TaskList,
  type WorkerEvents,
} from "graphile-worker";
import {
  ANSWER_MS,
  KEEP_ALIVE,
  POOL_WAIT_MS,
  REQUEST_SESSION,
  type SessionLimits,
  sessionPool,
} from "@tableurdb/db";
import pg from "pg";

export type QueueLog = {
  error: (meta: Record<string, unknown>, message: string) => void;
  warn: (meta: Record<string, unknown>, message: string) => void;
  info: (meta: Record<string, unknown>, message: string) => void;
  debug: (meta: Record<string, unknown>, message: string) => void;
};

/** The task a line of the queue speaks of, from the job it holds. */
function taskNamed(
  meta: Readonly<Record<string, unknown>>,
): string | undefined {
  const { job } = meta;
  if (job === null || typeof job !== "object") return undefined;
  const name: unknown = Reflect.get(job, "task_identifier");
  return typeof name === "string" ? name : undefined;
}

/**
 * The words of a line, without what the failure it speaks of said: the
 * library quotes its message there, sometimes its whole stack. Its kind and
 * its code stand in their place, and `err` holds the rest.
 */
function worded(said: string, error: unknown): string {
  const quoted = error instanceof Error ? error.message : "";
  const words = quoted
    ? said.split(quoted).join(quietError(error).message)
    : said;
  return words.split("\n", 1).join().replace(/:$/, "");
}

/** graphile-worker's logs, in the API's structured log. */
export function queueLogger(log: QueueLog): Logger {
  const factory: LogFunctionFactory = (scope) => (level, said, meta) => {
    const message = worded(said, meta.error);
    // The queue's own fields hold the job, payload included, and the
    // error as it was thrown: a log line keeps neither, but the task's name.
    const task = taskNamed(meta);
    const fields = {
      queue: scope,
      ...loggedFields(meta),
      ...(task ? { task } : {}),
    };
    if (level === "error") log.error(fields, message);
    else if (level === "warning") log.warn(fields, message);
    else if (level === "info") log.info(fields, message);
    else log.debug(fields, message);
  };
  return new Logger(factory);
}

/**
 * Gives each statement of a connection the wait a request's has: past the
 * server's own limit and the grace, the connection is closed rather than
 * kept for a server that may never speak again, where `statement_timeout`
 * never fires. The statement then fails as one that timed out, whichever way
 * it was asked: graphile-worker sends such a one again, and no other.
 */
function giveUpUnanswered(client: pg.PoolClient): void {
  const send = client.query.bind(client) as (...args: unknown[]) => unknown;
  const query = (...args: unknown[]): unknown => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      databaseUnreachableCounted();
      // With a statement in flight the driver closes the socket at once,
      // and fails the statement.
      void client.end().catch(() => undefined);
    }, ANSWER_MS);
    const failure = (error: unknown): unknown =>
      late
        ? Object.assign(
            new Error("The database left a statement unanswered", {
              cause: error,
            }),
            { code: "ETIMEDOUT" },
          )
        : error;
    const callback = args.at(-1);
    if (typeof callback === "function") {
      return send(...args.slice(0, -1), (error: unknown, result: unknown) => {
        clearTimeout(timer);
        (callback as (error: unknown, result: unknown) => void)(
          error ? failure(error) : error,
          result,
        );
      });
    }
    return (send(...args) as Promise<unknown>)
      .catch((error: unknown) => {
        throw failure(error);
      })
      .finally(() => {
        clearTimeout(timer);
      });
  };
  client.query = query as typeof client.query;
}

/**
 * The pool the queue signs in with, its sessions as the application's own
 * (`sessionPool`), under the limits it is given. A server that accepts the
 * connection and never finishes signing in is given up, after the same wait
 * as a request: the start waits for this pool, and would otherwise wait for
 * as long as the server said nothing. The wait is set after the caller's
 * fields, so one of them cannot turn it off. A statement the server then
 * leaves unanswered is given up the same way a request's is.
 */
export function openQueuePool(
  connectionString: string,
  fields: pg.PoolConfig,
  limits?: SessionLimits,
  waitMs = POOL_WAIT_MS,
): pg.Pool {
  const pool = sessionPool(
    { ...fields, connectionString, connectionTimeoutMillis: waitMs },
    limits,
  );
  // Said of each connection once, before the pool gives it to anyone.
  pool.on("connect", giveUpUnanswered);
  return pool;
}

/**
 * The first table of graphile-worker's schema, as the library makes it in
 * a new database: its own three statements, each of which changes nothing
 * where it has run. One transaction, behind a lock of its own: two
 * instances started on the same new database make it one after the other.
 */
const QUEUE_FIRST_TABLE = `
select pg_advisory_xact_lock(hashtext('tableurdb_queue_install'));
create schema if not exists graphile_worker;
create table if not exists graphile_worker.migrations(
  id int primary key,
  ts timestamptz default now() not null
);
alter table graphile_worker.migrations add column if not exists breaking boolean not null default false;
`;

/**
 * Creates or upgrades graphile-worker's schema. It needs no extension and
 * no superuser: only the right to create a schema in the database.
 *
 * The library learns that a database is new by asking its first table and
 * being refused, and PostgreSQL writes a refused statement in its log as
 * an error: one at every new install, for an operator to wonder about.
 * The table is made here first, when it is not there, and the library
 * then finds it empty and installs everything else.
 */
export async function migrateQueue(
  connectionString: string,
  log: QueueLog,
): Promise<void> {
  const pool = openQueuePool(connectionString, { max: 1 });
  const failed = (error: Error) => {
    log.error({ err: error }, "queue migration connection failed");
  };
  pool.on("error", failed);
  pool.on("connect", (client) => client.on("error", failed));
  try {
    const { rows } = await pool.query<{ there: boolean }>(
      "select to_regclass('graphile_worker.migrations') is not null as there",
    );
    if (rows[0]?.there !== true) await pool.query(QUEUE_FIRST_TABLE);
    await runMigrations({ pgPool: pool, logger: queueLogger(log) });
  } finally {
    await pool.end();
  }
}

export type WorkerGroup = {
  /** Tasks this group runs; a group only takes jobs it knows. */
  tasks: TaskList;
  concurrency: number;
  cron?: CronItem[];
};

/** Each task timed and traced (ADR 0018), under its own name. */
function measured(tasks: TaskList): TaskList {
  const list: TaskList = {};
  for (const [name, task] of Object.entries(tasks)) {
    if (!task) continue;
    list[name] = (payload, helpers) =>
      measureJob(name, async () => {
        try {
          await task(payload, helpers);
        } catch (error) {
          // The queue writes a failed task's message into its log line
          // and its `last_error`: it gets the failure without its words.
          throw quietError(error);
        }
      });
  }
  return list;
}

/**
 * Starts one graphile-worker runner per group, on a pool of their own.
 * Separate groups keep long imports from holding up webhooks.
 */
export async function startQueue(options: {
  connectionString: string;
  groups: readonly WorkerGroup[];
  log: QueueLog;
}): Promise<{ stop: () => Promise<void> }> {
  const total = options.groups.reduce(
    (sum, group) => sum + group.concurrency,
    0,
  );
  // One connection per job, plus one to listen per runner.
  const pool = openQueuePool(
    options.connectionString,
    {
      max: total + options.groups.length + 2,
      application_name: "tableurdb-worker",
      // Idle, a server gone without a word is found by the system. A
      // statement already sent is given up by the pool's own wait.
      ...KEEP_ALIVE,
    },
    REQUEST_SESSION,
  );
  const failed = (error: Error) => {
    options.log.error({ err: error }, "queue connection failed");
  };
  pool.on("error", failed);
  // A connection the worker holds (to listen) reports its own errors.
  pool.on("connect", (client) => client.on("error", failed));
  const logger = queueLogger(options.log);
  // Each worker holds a lock while it runs: when this process stops,
  // another (or this one started again) releases what it held (ADR 0170).
  const liveness = await holdLiveness(options.connectionString, options.log);
  const events: WorkerEvents = new EventEmitter();
  events.on("worker:create", ({ worker }) => {
    liveness.hold(worker.workerId);
  });
  const runners: Runner[] = [];
  try {
    for (const group of options.groups) {
      runners.push(
        await run({
          pgPool: pool,
          logger,
          // Each task timed and traced (ADR 0018).
          taskList: measured(group.tasks),
          concurrency: group.concurrency,
          noHandleSignals: true,
          events,
          parsedCronItems: parseCronItems(group.cron ?? []),
        }),
      );
    }
  } catch (error) {
    await Promise.allSettled(runners.map((runner) => runner.stop()));
    await liveness.close();
    await pool.end();
    throw error;
  }
  return {
    stop: async () => {
      await Promise.allSettled(runners.map((runner) => runner.stop()));
      await liveness.close();
      await pool.end();
    },
  };
}
