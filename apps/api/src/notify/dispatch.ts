import { randomUUID } from "node:crypto";
import {
  cutTo,
  AppError,
  heartbeatSecretsSchema,
  NOTIFY_DEDUPE_MS,
  NOTIFY_FAILURE_LIMIT,
  OUTBOUND_FAILURES,
  failureEndedBy,
  failureEndOf,
  failureSubject,
  instanceEventPage,
  jobEventType,
  notifyProvider,
  ownValue,
  rateDecision,
  trimEndRun,
  type InstanceEventType,
} from "@tableurdb/core";
import type { Database, DeliveryRow } from "@tableurdb/db";
import { sql } from "kysely";
import type { KeyRing } from "../auth/key-ring.js";
import { decryptSecret } from "../auth/crypto.js";
import type { SqlExecutor } from "../queue/jobs.js";
import {
  addDeliveries,
  noteDelivery,
  runDelivery,
  type Destination,
} from "../outbound/deliveries.js";
import type { Env } from "../env.js";
import { resolveSmtp } from "../integrations/smtp.js";
import { sendMail, smtpReady } from "../mail.js";
import { readMailVoice } from "../settings.js";
import { redactSecrets, secretStrings } from "../outbound/index.js";
import {
  notifyFailureText,
  sendOutbound,
  type Outbound,
  type OutboundResponse,
} from "./outbound.js";
import { sendApprise } from "./providers/apprise.js";
import { sendGotify } from "./providers/gotify.js";
import { sendNtfy } from "./providers/ntfy.js";
import {
  sendAlertmanager,
  sendIncomingText,
  sendMatrix,
} from "./providers/rooms.js";
import { sendSmtpChannel } from "./providers/smtp.js";
import { sendWebhook, type NotifyPayload } from "./providers/webhook.js";
import { heartbeatAccepted, heartbeatTarget } from "./pulse.js";
import { sendSentry } from "./sentry.js";
import { asFields } from "./store.js";
import { relaxationAllows } from "../relaxations.js";

type Log = (error: unknown, message: string) => void;

export type NotifyRuntime = {
  db: Database;
  key: KeyRing;
  log: Log;
  send?: Outbound;
  env?: Env;
};

type StoredEvent = {
  id: string;
  type: InstanceEventType;
  at: string;
  subject: string;
  fields: Record<string, string | number | boolean>;
};

type MailSender = (message: {
  to: string;
  subject: string;
  text: string;
}) => Promise<void>;

const SENDERS = {
  webhook: sendWebhook,
  ntfy: sendNtfy,
  gotify: sendGotify,
  apprise: sendApprise,
  smtp: sendSmtpChannel,
  matrix: sendMatrix,
  mattermost: sendIncomingText,
  rocketchat: sendIncomingText,
  zulip: sendIncomingText,
  alertmanager: sendAlertmanager,
  sentry: sendSentry,
} as const;

async function mailFor(deps: NotifyRuntime): Promise<MailSender | undefined> {
  if (!deps.env) return undefined;
  const { config } = await resolveSmtp(deps.db, deps.env);
  if (!smtpReady(config)) return undefined;
  const voice = await readMailVoice(deps.db);
  // To the addresses a channel names: an on-call tool's, often.
  return async (message) => {
    await sendMail(config, voice, { ...message, unmarked: true });
  };
}

function senderFor(provider: string) {
  return ownValue(SENDERS, provider);
}

/**
 * Tells every active channel subscribed to this event. A failure here is
 * logged and swallowed: the operation that emitted the event already
 * succeeded, and must not fail because a channel is down.
 */
export async function emitInstanceEvent(
  db: Database,
  log: Log,
  event: Omit<StoredEvent, "id" | "at"> & { id?: string; at?: string },
): Promise<void> {
  const stored: StoredEvent = {
    id: event.id ?? randomUUID(),
    type: event.type,
    at: event.at ?? new Date().toISOString(),
    subject: event.subject,
    fields: event.fields,
  };
  try {
    // In the caller's transaction (an account made, or erased), the event
    // is queued there and goes if it rolls back: Kysely opens none inside.
    if (db.isTransaction) await queueWithin(db, stored);
    else await db.transaction().execute((tx) => queueEvent(tx, stored));
  } catch (error) {
    log(error, "notification was not queued");
  }
}

/**
 * Queues an event in a transaction already open, under a savepoint: a
 * failure to queue it leaves the caller's work whole, never an aborted
 * transaction.
 */
async function queueWithin(tx: Database, event: StoredEvent): Promise<void> {
  await sql`savepoint queue_event`.execute(tx);
  try {
    await queueEvent(tx, event);
  } catch (error) {
    await sql`rollback to savepoint queue_event`.execute(tx);
    throw error;
  }
  await sql`release savepoint queue_event`.execute(tx);
}

async function queueEvent(tx: SqlExecutor, event: StoredEvent): Promise<void> {
  const channels = await tx
    .selectFrom("instanceIntegrations")
    .select("id")
    .where("enabled", "=", true)
    .where("status", "=", "active")
    .orderBy("id", "asc")
    .execute();
  const now = Date.now();
  for (const channel of channels) {
    const row = await tx
      .selectFrom("instanceIntegrations")
      .selectAll()
      .where("id", "=", channel.id)
      .where("enabled", "=", true)
      .where("status", "=", "active")
      .forUpdate()
      .executeTakeFirst();
    if (!row) continue;
    const provider = notifyProvider(row.provider);
    if (!provider?.subscribes) continue;
    const events = Array.isArray(row.events) ? row.events : [];
    // The lasting failure this event starts or ends, for a tool that keeps it.
    const lasting = !provider.keepsFailures
      ? undefined
      : failureEndOf(event.type)
        ? event.type
        : failureEndedBy(event.type);
    if (
      !events.includes(event.type) &&
      !(lasting !== undefined && events.includes(lasting))
    ) {
      continue;
    }
    if (event.type === "integration.failing" && event.subject === row.id) {
      continue;
    }
    if (lasting === undefined && !(await withinPace(tx, row, event, now))) {
      continue;
    }
    await addDeliveries(tx, [
      {
        integrationId: row.id,
        eventId: event.id,
        event: event.type,
        subject: event.subject,
        payload: event.fields,
      },
    ]);
  }
}

/** Whether the channel's pace lets this event go; held back, it is counted. */
async function withinPace(
  tx: SqlExecutor,
  row: {
    id: string;
    rateWindowStartedAt: Date | null;
    rateSent: number;
    suppressedCount: number;
  },
  event: StoredEvent,
  now: number,
): Promise<boolean> {
  const recent = await tx
    .selectFrom("deliveries")
    .select("createdAt")
    .where("integrationId", "=", row.id)
    .where("event", "=", event.type)
    .where("subject", "=", event.subject)
    .where("createdAt", ">", new Date(now - NOTIFY_DEDUPE_MS))
    .orderBy("createdAt", "desc")
    .limit(1)
    .executeTakeFirst();
  const decision = rateDecision(
    {
      now,
      windowStartedAt: row.rateWindowStartedAt?.getTime() ?? null,
      sent: row.rateSent,
      lastSameAt: recent?.createdAt.getTime() ?? null,
    },
    row.suppressedCount,
  );
  await tx
    .updateTable("instanceIntegrations")
    .set({
      rateWindowStartedAt: new Date(decision.windowStartedAt),
      rateSent: decision.sent,
      suppressedCount: decision.suppressed,
    })
    .where("id", "=", row.id)
    .execute();
  return decision.action !== "suppress";
}

type Channel = {
  id: string;
  provider: string;
  config: unknown;
  secretsCiphertext: Buffer | null;
  secretsNonce: Buffer | null;
};

function payloadOf(delivery: DeliveryRow): NotifyPayload {
  return {
    id: delivery.eventId ?? delivery.id,
    type: delivery.event,
    at: delivery.createdAt.toISOString(),
    subject: delivery.subject,
    fields: asFields(delivery.payload),
  };
}

/**
 * When the failure a delivery tells was over, if it already is: one tried
 * again may reach the channel after its end did, and would stay up.
 */
async function endedAt(
  db: Database,
  channel: Channel,
  delivery: DeliveryRow,
): Promise<string | undefined> {
  if (!notifyProvider(channel.provider)?.keepsFailures) return undefined;
  const end = failureEndOf(delivery.event);
  if (!end) return undefined;
  const subject = failureSubject({
    type: delivery.event,
    subject: delivery.subject,
  });
  const row = await db
    .selectFrom("deliveries")
    .select("createdAt")
    .where("integrationId", "=", channel.id)
    .where("event", "=", end)
    .$if(subject !== null, (query) =>
      query.where("subject", "=", subject ?? ""),
    )
    .where("createdAt", ">", delivery.createdAt)
    .orderBy("createdAt", "asc")
    .limit(1)
    .executeTakeFirst();
  return row?.createdAt.toISOString();
}

/** The event, with the address of its page where this process knows its own. */
function withPage(env: Env | undefined, event: NotifyPayload): NotifyPayload {
  const path = instanceEventPage(event);
  if (!env || path === null) return event;
  return { ...event, page: `${trimEndRun(env.PUBLIC_URL, "/")}${path}` };
}

function openedSecrets(
  sealed: { secretsCiphertext: Buffer | null; secretsNonce: Buffer | null },
  key: KeyRing,
): unknown {
  if (!sealed.secretsCiphertext || !sealed.secretsNonce) return {};
  return JSON.parse(
    decryptSecret(sealed.secretsCiphertext, sealed.secretsNonce, key, "notify"),
  ) as unknown;
}

/** One attempt to a channel: what it answered, or why it did not. */
async function sendToChannel(
  deps: NotifyRuntime,
  channel: Channel,
  delivery: DeliveryRow,
): Promise<{ status: number | null; failure?: string }> {
  const send = senderFor(channel.provider);
  const outbound = deps.send ?? sendOutbound;
  let response: OutboundResponse | undefined;
  try {
    if (!send) throw new Error("Unknown provider");
    const allowPrivate = await relaxationAllows(
      deps.db,
      "notify.private_networks",
    );
    const over = await endedAt(deps.db, channel, delivery);
    response = await send({
      config: channel.config,
      secrets: openedSecrets(channel, deps.key),
      event: {
        ...withPage(deps.env, payloadOf(delivery)),
        ...(over === undefined ? {} : { endedAt: over }),
      },
      send: outbound,
      allowPrivate,
      mail: await mailFor(deps),
    });
  } catch (error) {
    const failure = notifyFailureText(error);
    if (failure === "Network error") {
      deps.log(error, "notification delivery failed");
    }
    return { status: null, failure: cutTo(failure, 200) };
  }
  return response.status < 200 || response.status >= 300
    ? { status: response.status, failure: `HTTP ${String(response.status)}` }
    : { status: response.status };
}

/**
 * Sends now, side by side, what the channels were given of one event, for
 * a process that ends with no worker after it to send what it queued: a
 * start whose migration failed. What fails stays queued, on its schedule.
 */
export async function deliverNow(
  deps: NotifyRuntime,
  eventId: string,
): Promise<void> {
  const pending = await deps.db
    .selectFrom("deliveries")
    .select("id")
    .where("eventId", "=", eventId)
    .where("origin", "=", "integration")
    .where("status", "=", "pending")
    .execute();
  const destinations = { integration: channelDestination(deps) };
  const outcomes = await Promise.allSettled(
    pending.map(({ id }) => runDelivery(deps.db, destinations, id)),
  );
  for (const outcome of outcomes) {
    if (outcome.status === "rejected") {
      deps.log(outcome.reason, "notification was not sent");
    }
  }
}

/**
 * How the journal sends a channel's deliveries. Its failures are retried
 * on the journal's schedule; the channel pauses once too many gave up in a
 * row, and says so on the others.
 */
export function channelDestination(deps: NotifyRuntime): Destination {
  return {
    attempt: async (delivery) => {
      const channel =
        delivery.integrationId === null
          ? undefined
          : await deps.db
              .selectFrom("instanceIntegrations")
              .select([
                "id",
                "provider",
                "enabled",
                "config",
                "secretsCiphertext",
                "secretsNonce",
              ])
              .where("id", "=", delivery.integrationId)
              .executeTakeFirst();
      if (!channel) return { refused: "Unknown provider" };
      // Switched off since this try was queued: its address is called no more.
      if (!channel.enabled) return { refused: OUTBOUND_FAILURES.channelOff };
      const { status, failure } = await sendToChannel(deps, channel, delivery);
      return failure === undefined
        ? { sent: true, status }
        : { sent: false, status, error: failure };
    },
    delivered: async (delivery) => {
      if (delivery.integrationId !== null) {
        await noteSuccess(deps.db, delivery.integrationId);
      }
    },
    retrying: async (delivery, error) => {
      if (delivery.integrationId === null) return;
      await deps.db
        .updateTable("instanceIntegrations")
        .set({ lastError: error, updatedAt: new Date() })
        .where("id", "=", delivery.integrationId)
        .execute();
    },
    gaveUp: async (delivery, error) => {
      if (delivery.integrationId === null) return;
      const paused = await noteFailure(deps.db, delivery.integrationId, error);
      if (!paused) return;
      const channel = await deps.db
        .selectFrom("instanceIntegrations")
        .select("provider")
        .where("id", "=", delivery.integrationId)
        .executeTakeFirst();
      await emitInstanceEvent(deps.db, deps.log, {
        type: "integration.failing",
        subject: delivery.integrationId,
        fields: { provider: channel?.provider ?? "" },
      });
    },
  };
}

async function noteSuccess(db: Database, integrationId: string): Promise<void> {
  await db
    .updateTable("instanceIntegrations")
    .set({
      consecutiveFailures: 0,
      status: sql`case when status = 'disabled' then status else 'active' end`,
      lastError: null,
      lastDeliveryAt: new Date(),
      updatedAt: new Date(),
    })
    .where("id", "=", integrationId)
    .execute();
}

/** True when this failure is the one that pauses the channel. */
async function noteFailure(
  db: Database,
  integrationId: string,
  errorText: string,
): Promise<boolean> {
  const updated = await db
    .updateTable("instanceIntegrations")
    .set({
      consecutiveFailures: sql`consecutive_failures + 1`,
      status: sql`case when status = 'disabled' then status when consecutive_failures + 1 >= ${NOTIFY_FAILURE_LIMIT} then 'error' else status end`,
      lastError: errorText,
      lastDeliveryAt: new Date(),
      updatedAt: new Date(),
    })
    .where("id", "=", integrationId)
    .returning("consecutiveFailures")
    .executeTakeFirst();
  return Number(updated?.consecutiveFailures) === NOTIFY_FAILURE_LIMIT;
}

export type TestResult = {
  ok: boolean;
  status: number | null;
  error: string | null;
  body: string;
};

/** Sends once, in the request, so the screen can show what came back. */
export async function testIntegration(
  deps: NotifyRuntime,
  integrationId: string,
): Promise<TestResult> {
  const row = await deps.db
    .selectFrom("instanceIntegrations")
    .selectAll()
    .where("id", "=", integrationId)
    .executeTakeFirst();
  if (!row) throw new AppError("unknown_integration");
  const provider = notifyProvider(row.provider);
  if (!provider) throw new AppError("unknown_integration");
  // Traces and metrics have no event to send: said, and no failure noted.
  if (provider.family !== "heartbeat" && !senderFor(row.provider)) {
    throw new AppError("integration_untestable");
  }
  const outbound = deps.send ?? sendOutbound;
  const event: NotifyPayload = {
    id: randomUUID(),
    type: "test",
    at: new Date().toISOString(),
    subject: "test",
    fields: {},
  };
  let secrets: unknown = {};
  let response: OutboundResponse | undefined;
  let failure: string | undefined;
  try {
    secrets = openedSecrets(row, deps.key);
    const allowPrivate = await relaxationAllows(
      deps.db,
      "notify.private_networks",
    );
    if (provider.family === "heartbeat") {
      // A heartbeat has no event sender: the test is one success ping.
      const parsed = heartbeatSecretsSchema.parse(secrets);
      const url = heartbeatTarget(row.provider, parsed, "success");
      if (!url) throw new AppError("invalid_integration");
      response = await outbound({ url, method: "GET" }, allowPrivate);
      if (!heartbeatAccepted(row.provider, response)) {
        failure = `HTTP ${String(response.status)}`;
      }
    } else {
      const send = senderFor(row.provider);
      if (!send) throw new AppError("integration_untestable");
      response = await send({
        config: row.config,
        secrets,
        mail: await mailFor(deps),
        event: withPage(deps.env, event),
        send: outbound,
        allowPrivate,
      });
      if (response.status < 200 || response.status >= 300) {
        failure = `HTTP ${String(response.status)}`;
      }
    }
  } catch (error) {
    failure = notifyFailureText(error);
  }
  const errorText = failure ? cutTo(failure, 200) : null;
  await noteDelivery(deps.db, {
    integrationId: row.id,
    eventId: event.id,
    event: "test",
    subject: "test",
    status: failure ? "failed" : "success",
    responseStatus: response?.status ?? null,
    error: errorText,
  });
  if (!failure) await noteSuccess(deps.db, row.id);
  else if (await noteFailure(deps.db, row.id, errorText ?? "Network error")) {
    await emitInstanceEvent(deps.db, deps.log, {
      type: "integration.failing",
      subject: row.id,
      fields: { provider: row.provider },
    });
  }
  const body = redactSecrets(response?.body ?? "", secretStrings(secrets));
  return {
    ok: !failure,
    status: response?.status ?? null,
    error: errorText,
    body,
  };
}

/** A finished product job. An import failure is `import.failed`, not both. */
export async function notifyJobOutcome(
  db: Database,
  log: Log,
  job: {
    id: string;
    kind: string;
    status: "done" | "failed";
    errorCode: string | null;
  },
): Promise<void> {
  const type = jobEventType(job.kind, job.status);
  if (!type) return;
  await emitInstanceEvent(db, log, {
    type,
    subject: job.id,
    fields: {
      kind: job.kind,
      ...(job.errorCode ? { code: job.errorCode } : {}),
    },
  });
}
