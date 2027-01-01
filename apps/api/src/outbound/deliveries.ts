import { AppError, nextRetryDelay, ceilingOf } from "@tableurdb/core";
import type { Database, DB, DeliveryRow, NewRow } from "@tableurdb/db";
import {
  type Expression,
  type ExpressionBuilder,
  type RawBuilder,
  sql,
  type SqlBool,
} from "kysely";
import { setTimeout as pause } from "node:timers/promises";
import { addJob, TASKS, type SqlExecutor } from "../queue/jobs.js";

/**
 * The instance's one journal of what it delivers outside (ADR 0125): a
 * table's webhooks and the notification channels. An emitter adds a
 * delivery and its first attempt together; the attempt, its retries on one
 * schedule, the sweep of attempts lost with a worker, a new try asked by a
 * person, and the purge are this module's. Each origin says how it sends a
 * delivery, and hears how it went.
 *
 * A webhook's deliveries that wait for its address, or are sent again
 * together, stand in its line (ADR 0283): one job takes them from it, one
 * after the other in the order things happened, and holds one worker for a few
 * seconds at a time however many they are.
 */

export type DeliveryOrigin = DeliveryRow["origin"];

/** What one attempt came to. */
export type AttemptOutcome =
  | { sent: true; status: number | null }
  | {
      sent: false;
      status: number | null;
      error: string;
      /** The least the destination asked to wait. */
      waitMs?: number;
      /** It would be refused again: no other attempt is made. */
      final?: boolean;
    }
  /** Nothing was tried: the destination is gone or switched off. */
  | { refused: string }
  /** Nothing was tried: the destination is left alone until then. */
  | { later: Date };

/** How an origin sends its deliveries, and what it does with the outcome. */
export type Destination = {
  attempt: (delivery: DeliveryRow) => Promise<AttemptOutcome>;
  delivered?: (delivery: DeliveryRow) => Promise<void>;
  /** A failed attempt that will be tried again. */
  retrying?: (delivery: DeliveryRow, error: string) => Promise<void>;
  /** The last attempt failed: the delivery gave up. */
  gaveUp?: (delivery: DeliveryRow, error: string) => Promise<void>;
};

export type Destinations = Record<DeliveryOrigin, Destination>;

const RETENTION_DAYS = ceilingOf("retention.deliveries_days");
/** Attempts due together are spread, by a tenth of their wait. */
const SPREAD = 0.1;
/** An address that has just come back is not given all that waited at once. */
const LINE_EVERY_MS = 100;
/** How long a line holds its worker before whatever else waits has its turn. */
const LINE_TURN_MS = 10_000;
/** Past the end of a quiet, so that it is over by every clock. */
const LINE_MARGIN_MS = 1_000;
/** A pending delivery whose attempt is this late lost its job: queue it again. */
const STALE_ATTEMPT_MS = 15 * 60_000;

/**
 * Names the attempt that follows `attempts` earlier ones: queued again, it
 * takes the place of the one that waits, whose time may be of before it was
 * sent again from its first; and the attempt that schedules the next one never
 * collides with its own job.
 */
function attemptKey(delivery: { id: string; attempts: number }): string {
  return `delivery:${delivery.id}:${String(delivery.attempts)}`;
}

/** Queues the attempt that follows `attempts` earlier ones. */
function queueAttempt(
  executor: SqlExecutor,
  delivery: { id: string; attempts: number },
  runAt?: Date,
): Promise<void> {
  return addJob(
    executor,
    TASKS.deliveryAttempt,
    { deliveryId: delivery.id, attempts: delivery.attempts },
    {
      runAt,
      // A destination's failures follow the delivery's own schedule; these
      // retries only cover the database being unreachable.
      jobKey: attemptKey(delivery),
    },
  );
}

const lineKey = (webhookId: string) => `webhook_line:${webhookId}`;

/** Holds a webhook until the end of the transaction: who writes of its deliveries takes it first. */
function heldHook(tx: SqlExecutor, webhookId: string) {
  return tx
    .selectFrom("webhooks")
    .select(["active", "quietUntil"])
    .where("id", "=", webhookId)
    .forNoKeyUpdate()
    .executeTakeFirst();
}

/**
 * Has a webhook's line move on, at the end of its quiet when it is left
 * alone. One job at a time, whoever asks: its key keeps one waiting, its queue
 * one running.
 */
async function moveLine(tx: SqlExecutor, webhookId: string): Promise<void> {
  const hook = await heldHook(tx, webhookId);
  await addJob(
    tx,
    TASKS.webhookLine,
    { webhookId },
    {
      runAt: hook?.quietUntil
        ? new Date(hook.quietUntil.getTime() + LINE_MARGIN_MS)
        : undefined,
      jobKey: lineKey(webhookId),
      queueName: lineKey(webhookId),
    },
  );
}

/**
 * Adds deliveries and their first attempts, in the caller's transaction so
 * that they exist together or not at all. An event a channel was already
 * given is not given again. Returns the ids added.
 */
export async function addDeliveries(
  executor: SqlExecutor,
  rows: ReadonlyArray<NewRow<"deliveries">>,
): Promise<string[]> {
  if (rows.length === 0) return [];
  const now = new Date();
  const added = await executor
    .insertInto("deliveries")
    .values(rows.map((row) => ({ nextAttemptAt: now, ...row })))
    .onConflict((conflict) =>
      conflict
        .columns(["integrationId", "eventId"])
        .where("integrationId", "is not", null)
        .doNothing(),
    )
    .returning("id")
    .execute();
  for (const { id } of added) {
    await queueAttempt(executor, { id, attempts: 0 });
  }
  return added.map(({ id }) => id);
}

/** Writes down a delivery made and finished in a request: a test, a heartbeat. */
export async function noteDelivery(
  db: Database,
  row: NewRow<"deliveries"> & { status: "success" | "failed" },
): Promise<void> {
  await db
    .insertInto("deliveries")
    .values({ attempts: 1, finishedAt: new Date(), ...row })
    .execute();
}

/**
 * One attempt: sends the delivery unless it is no longer pending, or stands in
 * its webhook's line, or was tried since this attempt was queued. One whose
 * origin the caller cannot send is left to the queue's worker, which has
 * them all.
 */
export async function runDelivery(
  db: Database,
  destinations: Partial<Destinations>,
  deliveryId: string,
  /** How many attempts it had had. A job of the version before does not say. */
  attempts?: number,
): Promise<void> {
  const delivery = await db
    .selectFrom("deliveries")
    .selectAll()
    .where("id", "=", deliveryId)
    .where("status", "=", "pending")
    .executeTakeFirst();
  if (!delivery || delivery.inLine) return;
  if (attempts !== undefined && attempts !== delivery.attempts) return;
  const destination = destinations[delivery.origin];
  if (!destination) return;
  const outcome = await destination.attempt(delivery);
  await recordOutcome(db, destination, delivery, outcome);
}

/**
 * Sends what stands in a webhook's line, one after the other, until none is
 * left or its address is to be left alone. After some seconds it asks for
 * another turn, so that the rest of the queue has its own.
 */
export async function runLine(
  db: Database,
  destination: Destination,
  webhookId: string,
  turnMs = LINE_TURN_MS,
): Promise<void> {
  const until = Date.now() + turnMs;
  for (;;) {
    const delivery = await db
      .selectFrom("deliveries")
      .selectAll()
      .where("webhookId", "=", webhookId)
      .where("inLine", "=", true)
      .orderBy("createdAt")
      .orderBy("id")
      .limit(1)
      .executeTakeFirst();
    if (!delivery) return;
    const outcome = await destination.attempt(delivery);
    await recordOutcome(db, destination, delivery, outcome);
    if ("later" in outcome) return;
    if (Date.now() >= until) break;
    // Nothing was sent: there is nobody to spare.
    if (!("refused" in outcome)) await pause(LINE_EVERY_MS);
  }
  await db.transaction().execute((tx) => moveLine(tx, webhookId));
}

async function recordOutcome(
  db: Database,
  destination: Destination,
  delivery: DeliveryRow,
  outcome: AttemptOutcome,
): Promise<void> {
  const now = new Date();
  /** Ends it, or has it wait: no longer in line, unless it is said. */
  const settle = (
    executor: SqlExecutor,
    patch: Partial<NewRow<"deliveries">>,
  ): Promise<unknown> =>
    executor
      .updateTable("deliveries")
      .set({
        ...(delivery.inLine ? { inLine: false } : {}),
        nextAttemptAt: null,
        ...patch,
      })
      .where("id", "=", delivery.id)
      .where("status", "=", "pending")
      .execute();
  if ("refused" in outcome) {
    const error = outcome.refused;
    await settle(db, { status: "failed", error, finishedAt: now });
    return;
  }
  if ("later" in outcome) {
    const { webhookId } = delivery;
    // Only a webhook is left alone. No attempt was spent.
    if (webhookId === null) return;
    await db.transaction().execute(async (tx) => {
      await moveLine(tx, webhookId);
      await settle(tx, { inLine: true });
    });
    return;
  }
  const attempts = delivery.attempts + 1;
  if (outcome.sent) {
    // What was sent is not kept once delivered.
    await settle(db, {
      status: "success",
      attempts,
      responseStatus: outcome.status,
      error: null,
      payload: null,
      finishedAt: now,
    });
    await destination.delivered?.(delivery);
    return;
  }
  const delay = outcome.final
    ? null
    : nextRetryDelay(delivery.origin, attempts);
  if (delay !== null) {
    const waitMs = Math.max(delay * 1000, outcome.waitMs ?? 0);
    const next = new Date(
      now.getTime() + waitMs * (1 + Math.random() * SPREAD),
    );
    await db.transaction().execute(async (tx) => {
      await settle(tx, {
        attempts,
        responseStatus: outcome.status,
        error: outcome.error,
        nextAttemptAt: next,
      });
      await queueAttempt(tx, { id: delivery.id, attempts }, next);
    });
    await destination.retrying?.(delivery, outcome.error);
    return;
  }
  await settle(db, {
    status: "failed",
    attempts,
    responseStatus: outcome.status,
    error: outcome.error,
    finishedAt: now,
  });
  await destination.gaveUp?.(delivery, outcome.error);
}

/**
 * Whoever asks to send again says that the other end is back: what it failed
 * before is forgotten, and what stands in line leaves. Refused while the
 * webhook is off, where each would be given up again without a word.
 */
async function takenAsBack(tx: SqlExecutor, webhookId: string): Promise<void> {
  const hook = await heldHook(tx, webhookId);
  if (!hook) throw new AppError("no_row");
  if (!hook.active) throw new AppError("webhook_switched_off");
  await tx
    .updateTable("webhooks")
    .set({ failingSince: null, failingToldAt: null, quietUntil: null })
    .where("id", "=", webhookId)
    .execute();
  await moveLine(tx, webhookId);
}

/**
 * Queues a delivery that gave up again, from its first attempt, if what it
 * sends is still kept. `scope` narrows it to one webhook's deliveries.
 */
export async function retryDelivery(
  db: Database,
  deliveryId: string,
  scope: { webhookId?: string } = {},
): Promise<void> {
  await db.transaction().execute(async (tx) => {
    const found = await tx
      .selectFrom("deliveries as d")
      .leftJoin("instanceIntegrations as i", "i.id", "d.integrationId")
      .select(["d.webhookId", "i.enabled as channelOn"])
      .where("d.id", "=", deliveryId)
      .executeTakeFirst();
    if (
      !found ||
      (scope.webhookId !== undefined && scope.webhookId !== found.webhookId)
    ) {
      throw new AppError("invalid_delivery");
    }
    if (found.webhookId !== null) await takenAsBack(tx, found.webhookId);
    if (found.channelOn === false) throw new AppError("channel_switched_off");
    const updated = await tx
      .updateTable("deliveries")
      .set({
        status: "pending",
        attempts: 0,
        nextAttemptAt: new Date(),
        finishedAt: null,
      })
      .where("id", "=", deliveryId)
      .where("status", "=", "failed")
      .where("payload", "is not", null)
      .returning("id")
      .executeTakeFirst();
    if (!updated) throw new AppError("invalid_delivery");
    await queueAttempt(tx, { id: deliveryId, attempts: 0 });
  });
}

/**
 * The deliveries webhooks gave up and may send again: what they send is still
 * kept. A test was for whoever asked for it.
 */
export function givenUp(
  eb: ExpressionBuilder<DB, "deliveries">,
): Expression<SqlBool> {
  return eb.and([
    eb("status", "=", "failed"),
    eb("payload", "is not", null),
    eb("event", "<>", "test"),
  ]);
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

/** How many a webhook gave up and may send again, of what happened in each of these spans. */
export async function countGivenUp<Days extends number>(
  db: Database,
  webhookId: string,
  spans: readonly Days[],
): Promise<Array<{ days: Days; count: number }>> {
  const byAge = await db
    .selectFrom("deliveries")
    .select([
      sql<number>`floor(extract(epoch from now() - created_at) / 86400)::int`.as(
        "age",
      ),
      (eb) => eb.fn.countAll<string>().as("count"),
    ])
    .where("webhookId", "=", webhookId)
    .where(givenUp)
    .groupBy("age")
    .execute();
  return spans.map((days) => ({
    days,
    count: byAge
      .filter(({ age }) => age < days)
      .reduce((sum, { count }) => sum + Number(count), 0),
  }));
}

/** What each webhook gave up and may send again, and what stands in its line. */
export async function deliveriesLeft(
  db: Database,
  webhookIds: readonly string[],
): Promise<ReadonlyMap<string, { failed: number; waiting: number }>> {
  const left = new Map<string, { failed: number; waiting: number }>(
    webhookIds.map((id) => [id, { failed: 0, waiting: 0 }]),
  );
  if (webhookIds.length === 0) return left;
  const counted = (
    which: (eb: ExpressionBuilder<DB, "deliveries">) => Expression<SqlBool>,
  ) =>
    db
      .selectFrom("deliveries")
      .select(["webhookId", (eb) => eb.fn.countAll<string>().as("count")])
      .where("webhookId", "in", webhookIds)
      .where(which)
      .groupBy("webhookId")
      .execute();
  const [failed, waiting] = await Promise.all([
    counted(givenUp),
    counted((eb) => eb("inLine", "=", true)),
  ]);
  for (const [key, counts] of [
    ["failed", failed],
    ["waiting", waiting],
  ] as const) {
    for (const { webhookId, count } of counts) {
      const mine = left.get(webhookId ?? "");
      if (mine) mine[key] = Number(count);
    }
  }
  return left;
}

/**
 * Puts what a webhook gave up of what happened these last days in its line,
 * from their first attempt. Answers how many.
 */
export async function retryGivenUp(
  db: Database,
  webhookId: string,
  days: number,
): Promise<number> {
  return db.transaction().execute(async (tx) => {
    await takenAsBack(tx, webhookId);
    const { numUpdatedRows } = await tx
      .updateTable("deliveries")
      .set({
        status: "pending",
        attempts: 0,
        inLine: true,
        nextAttemptAt: null,
        finishedAt: null,
      })
      .where("webhookId", "=", webhookId)
      .where(givenUp)
      .where("createdAt", ">=", daysAgo(days))
      .executeTakeFirstOrThrow();
    return Number(numUpdatedRows);
  });
}

/**
 * Has what waits for a webhook whose address is back leave now, and with
 * `tried` what failed too, whose next try may be hours away: it joins the line.
 */
export async function wakeDeliveries(
  db: Database,
  webhookId: string,
  { tried }: { tried: boolean },
): Promise<void> {
  await db.transaction().execute(async (tx) => {
    await moveLine(tx, webhookId);
    if (!tried) return;
    // One whose time has come is on its way: it is not sent a second time.
    await tx
      .updateTable("deliveries")
      .set({ inLine: true, nextAttemptAt: null })
      .where("webhookId", "=", webhookId)
      .where("status", "=", "pending")
      .where("nextAttemptAt", ">", sql<Date>`now()`)
      .execute();
  });
}

/** Whether a job that has this key waits or runs: one that failed for good does neither. */
function hasJob(key: RawBuilder<string>): RawBuilder<SqlBool> {
  return sql<SqlBool>`exists (
    select from graphile_worker.jobs as j
     where j.key = ${key}
       and (j.attempts < j.max_attempts or j.locked_at is not null)
  )`;
}

/**
 * Queues again what lost its job with a crashed worker: a pending delivery
 * whose attempt is long overdue, and a line that nothing moves. One whose job
 * only waits for a worker keeps its place.
 */
export async function sweepDeliveries(db: Database): Promise<number> {
  const stale = await db
    .selectFrom("deliveries as d")
    .select(["d.id", "d.attempts"])
    .where("d.status", "=", "pending")
    .where("d.nextAttemptAt", "<", new Date(Date.now() - STALE_ATTEMPT_MS))
    .where((eb) =>
      eb.not(hasJob(sql`'delivery:' || d.id::text || ':' || d.attempts::text`)),
    )
    .orderBy("d.nextAttemptAt")
    .limit(500)
    .execute();
  for (const delivery of stale) {
    await queueAttempt(db, delivery);
  }
  const stopped = await db
    .selectFrom("webhooks as w")
    .select("w.id")
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("deliveries as d")
          .select("d.id")
          .whereRef("d.webhookId", "=", "w.id")
          .where("d.inLine", "=", true),
      ),
    )
    .where((eb) => eb.not(hasJob(sql`'webhook_line:' || w.id::text`)))
    .execute();
  for (const { id } of stopped) {
    await db.transaction().execute((tx) => moveLine(tx, id));
  }
  return stale.length + stopped.length;
}

/**
 * Deliveries are kept 30 days, then removed with what they sent. One that is
 * still to leave, sent again on its last day, stays until it has.
 */
export async function purgeDeliveries(db: Database): Promise<void> {
  await db
    .deleteFrom("deliveries")
    .where("createdAt", "<", daysAgo(RETENTION_DAYS))
    .where("status", "<>", "pending")
    .execute();
}
