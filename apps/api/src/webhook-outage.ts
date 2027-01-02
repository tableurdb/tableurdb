import { ceilingOf, quietAfter } from "@tableurdb/core";
import type { Database, DB, DeliveryRow, WebhookRow } from "@tableurdb/db";
import type { Expression, ExpressionBuilder, SqlBool } from "kysely";
import { withAudit } from "./data/audit-context.js";
import { ERASED_USER_ID } from "./data/erasure.js";
import { hostOf } from "./data/outbound.js";
import type { NotificationInput } from "./notifications.js";
import { wakeDeliveries } from "./outbound/deliveries.js";
import { HttpRefused } from "./outbound/index.js";

/*
 * What a webhook does while its address is out of order (ADR 0283). It is
 * left alone between two tries, and one call at a time asks whether it is
 * back: a dead address holds one worker, never all of them. The deliveries
 * that wait spend none of their attempts. Its maker is told after two hours,
 * and it is switched off once nothing has gone through for days.
 */

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const TOLD_AFTER_MS = 2 * HOUR_MS;
const OFF_AFTER_MS = ceilingOf("webhook.failing_days_before_off") * DAY_MS;
/** Past it, what failed says more of the address than of what it was sent. */
const LONG_MS = HOUR_MS;
/** Longer than a call may take: past it, whoever was asking was lost. */
const ASKING_MS = 60_000;

/** Answers that speak of the address, and not of what it was sent. */
const OUT_OF_ORDER: readonly number[] = [429, 502, 503, 504];

export type OutageDeps = {
  db: Database;
  /** Tells the maker of a webhook what becomes of it. */
  notify?: (items: NotificationInput[]) => Promise<unknown>;
};

/** Whether a call that failed says that the others would fail too. */
function outOfOrder(cause: unknown): boolean {
  return !(cause instanceof HttpRefused) || OUT_OF_ORDER.includes(cause.status);
}

/** Whether an address said that it is gone for good. */
export function goneForGood(cause: unknown): boolean {
  return cause instanceof HttpRefused && cause.status === 410;
}

/**
 * Until when a webhook is left alone, or null when it may be called now. Of
 * those that ask once the time has passed, one is let through.
 */
export async function quietUntil(
  db: Database,
  hook: WebhookRow,
): Promise<Date | null> {
  if (hook.quietUntil === null) return null;
  const now = new Date();
  if (hook.quietUntil > now) return hook.quietUntil;
  const asking = new Date(now.getTime() + ASKING_MS);
  const mine = await db
    .updateTable("webhooks")
    .set({ quietUntil: asking })
    .where("id", "=", hook.id)
    .where("quietUntil", "<=", now)
    .returning("id")
    .executeTakeFirst();
  return mine ? null : asking;
}

/**
 * A call went through: whatever was held against the address is forgotten,
 * and what waited for it leaves. A delivery that failed keeps its own time
 * unless the address was away for long: refused on its own account while the
 * others go through, it would spend its tries at each of them.
 */
export async function noteAnswered(
  db: Database,
  webhookId: string,
): Promise<void> {
  const held = await db
    .selectFrom("webhooks")
    .select(["failingSince", "quietUntil"])
    .where("id", "=", webhookId)
    .where("failingSince", "is not", null)
    .executeTakeFirst();
  if (!held?.failingSince) return;
  const back = await db
    .updateTable("webhooks")
    .set({ failingSince: null, failingToldAt: null, quietUntil: null })
    .where("id", "=", webhookId)
    .where("failingSince", "=", held.failingSince)
    .returning("id")
    .executeTakeFirst();
  if (!back) return;
  const failingMs = Date.now() - held.failingSince.getTime();
  await wakeDeliveries(db, webhookId, {
    tried: held.quietUntil !== null && failingMs >= LONG_MS,
  });
}

/** A call failed: how long the address is left alone, and who is told. */
export async function noteFailed(
  deps: OutageDeps,
  hook: WebhookRow,
  delivery: Pick<DeliveryRow, "createdAt">,
  cause: unknown,
  /** The wait the address asked for. */
  askedMs = 0,
): Promise<void> {
  const now = Date.now();
  const failingMs = now - (hook.failingSince?.getTime() ?? now);
  if (goneForGood(cause)) {
    await switchOff(deps, hook, "gone");
    return;
  }
  // The one that fails has had a day of its own: after a quiet week, a first
  // failure is not the last of a long series.
  if (
    failingMs >= OFF_AFTER_MS &&
    now - delivery.createdAt.getTime() >= DAY_MS
  ) {
    await switchOff(deps, hook, "failing");
    return;
  }
  const noted = await deps.db
    .updateTable("webhooks")
    .set({
      failingSince: hook.failingSince ?? new Date(now),
      quietUntil: outOfOrder(cause)
        ? new Date(now + Math.max(quietAfter(failingMs), askedMs))
        : null,
    })
    .where("id", "=", hook.id)
    .where((eb) => asCalled(eb, hook))
    .returning("id")
    .executeTakeFirst();
  if (noted && failingMs >= TOLD_AFTER_MS) await tellFailing(deps, hook);
}

/**
 * Whether a webhook is still the one that was called: given another address
 * or other headers meanwhile, it has failed nothing; and once another call
 * went through, or failed first, that one says how it fares.
 */
function asCalled(
  eb: ExpressionBuilder<DB, "webhooks">,
  hook: WebhookRow,
): Expression<SqlBool> {
  return eb.and([
    eb("target", "=", hook.target),
    eb("headersCiphertext", "is not distinct from", hook.headersCiphertext),
    eb("failingSince", "is not distinct from", hook.failingSince),
  ]);
}

/** Tells the maker, once until a call goes through. */
async function tellFailing(deps: OutageDeps, hook: WebhookRow): Promise<void> {
  const first = await deps.db
    .updateTable("webhooks")
    .set({ failingToldAt: new Date() })
    .where("id", "=", hook.id)
    .where("failingSince", "is not", null)
    .where("failingToldAt", "is", null)
    .returning("id")
    .executeTakeFirst();
  if (first) await tell(deps, hook, "webhook_failing", {});
}

/** Once, whatever else was on its way and fails after. */
async function switchOff(
  deps: OutageDeps,
  hook: WebhookRow,
  reason: "failing" | "gone",
): Promise<void> {
  // The worker disables it under the maker's name, or the tombstone.
  const switchedOff = await withAudit(
    deps.db,
    {
      userId: hook.createdBy ?? ERASED_USER_ID,
      tableId: hook.tableId,
      source: "worker",
    },
    (tx) =>
      tx
        .updateTable("webhooks")
        .set({ active: false, disabledReason: reason, quietUntil: null })
        .where("id", "=", hook.id)
        .where("active", "=", true)
        .where((eb) => asCalled(eb, hook))
        .returning("id")
        .execute(),
  );
  if (switchedOff.length > 0) {
    await tell(deps, hook, "webhook_disabled", { reason });
  }
}

/** The bell, and a mail to makers who chose that. */
async function tell(
  deps: OutageDeps,
  hook: WebhookRow,
  kind: "webhook_failing" | "webhook_disabled",
  data: Record<string, string>,
): Promise<void> {
  if (!hook.createdBy) return;
  await deps.notify?.([
    {
      userId: hook.createdBy,
      kind,
      tableId: hook.tableId,
      data: {
        webhookId: hook.id,
        // By its host without a name, and an email address as it is: a path
        // or a query can carry a secret.
        name: hook.name || (hostOf(hook.target) ?? hook.target),
        ...data,
      },
    },
  ]);
}
