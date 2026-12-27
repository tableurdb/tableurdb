import { randomUUID } from "node:crypto";
import { cutTo, heartbeatSecretsSchema, trimEndRun } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { KeyRing } from "../auth/key-ring.js";
import { decryptSecret } from "../auth/crypto.js";
import {
  notifyFailureText,
  sendOutbound,
  type Outbound,
  type OutboundResponse,
} from "./outbound.js";
import { noteDelivery } from "../outbound/deliveries.js";
import { relaxationAllows } from "../relaxations.js";

export type PulsePhase = "start" | "success" | "fail";

type Secrets = {
  pingUrl?: string;
  pushUrl?: string;
  startUrl?: string;
  successUrl?: string;
  failUrl?: string;
};

/** The address to call for this phase; null when the monitor has none. */
export function heartbeatTarget(
  provider: string,
  secrets: Secrets,
  phase: PulsePhase,
): string | null {
  if (provider === "healthchecks" && secrets.pingUrl) {
    // The phase ends the path: a check named by its slug has a query after.
    const url = new URL(secrets.pingUrl);
    const path = trimEndRun(url.pathname, "/");
    url.pathname = phase === "success" ? path : `${path}/${phase}`;
    return url.href;
  }
  if (provider === "uptime-kuma" && secrets.pushUrl) {
    // It knows up and down, not started: "up" at the start would pass a job
    // that never ends for one that succeeded.
    if (phase === "start") return null;
    const url = new URL(secrets.pushUrl);
    url.searchParams.set("status", phase === "fail" ? "down" : "up");
    url.searchParams.set("msg", phase === "fail" ? "failed" : "ok");
    return url.href;
  }
  if (provider === "heartbeat") {
    if (phase === "start") return secrets.startUrl ?? null;
    if (phase === "fail") return secrets.failUrl ?? null;
    return secrets.successUrl ?? null;
  }
  return null;
}

export function heartbeatAccepted(
  provider: string,
  response: OutboundResponse,
): boolean {
  if (response.status < 200 || response.status >= 300) return false;
  if (provider === "healthchecks" && /not found/i.test(response.body))
    return false;
  return true;
}

type PulseDeps = {
  db: Database;
  key: KeyRing;
  log: (error: unknown, message: string) => void;
  send?: Outbound;
};

/**
 * Runs a watched schedule's work between its beats: its start, then its
 * success or its failure. Work that fails without throwing says so by
 * `failed`, read on what it answered.
 */
export async function withPulse<T>(
  deps: PulseDeps,
  schedule: string,
  work: () => Promise<T>,
  failed: (result: T) => boolean = () => false,
): Promise<T> {
  await pulse(deps, schedule, "start");
  let result: T;
  try {
    result = await work();
  } catch (error) {
    await pulse(deps, schedule, "fail");
    throw error;
  }
  await pulse(deps, schedule, failed(result) ? "fail" : "success");
  return result;
}

/**
 * Tells the monitors bound to this schedule. A failure here is recorded
 * and does not fail the job that just ran.
 */
export async function pulse(
  deps: PulseDeps,
  schedule: string,
  phase: PulsePhase,
): Promise<void> {
  const rows = await deps.db
    .selectFrom("integrationSchedules as s")
    .innerJoin("instanceIntegrations as i", "i.id", "s.integrationId")
    .select([
      "i.id",
      "i.provider",
      "i.secretsCiphertext",
      "i.secretsNonce",
      "i.enabled",
      "i.status",
    ])
    .where("s.schedule", "=", schedule)
    .where("i.enabled", "=", true)
    .where("i.status", "=", "active")
    .execute();
  if (rows.length === 0) return;
  const allowPrivate = await relaxationAllows(
    deps.db,
    "notify.private_networks",
  );
  const send = deps.send ?? sendOutbound;
  for (const row of rows) {
    let failure: string | null = null;
    let status: number | null = null;
    try {
      if (!row.secretsCiphertext || !row.secretsNonce) {
        failure = "Network error";
      } else {
        const secrets = heartbeatSecretsSchema.parse(
          JSON.parse(
            decryptSecret(
              row.secretsCiphertext,
              row.secretsNonce,
              deps.key,
              "notify",
            ),
          ),
        );
        const url = heartbeatTarget(row.provider, secrets, phase);
        if (!url) continue;
        const response = await send({ url, method: "GET" }, allowPrivate);
        status = response.status;
        if (!heartbeatAccepted(row.provider, response))
          failure = `HTTP ${String(response.status)}`;
      }
    } catch (error) {
      failure = notifyFailureText(error);
      deps.log(error, "heartbeat failed");
    }
    const error = failure ? cutTo(failure, 200) : null;
    await noteDelivery(deps.db, {
      integrationId: row.id,
      eventId: randomUUID(),
      event: `heartbeat.${phase}`,
      subject: schedule,
      status: failure ? "failed" : "success",
      responseStatus: status,
      error,
    });
    // Told on its line, and not counted towards a pause: a monitor that
    // hears nothing raises its own alarm.
    const now = new Date();
    await deps.db
      .updateTable("instanceIntegrations")
      .set({ lastDeliveryAt: now, lastError: error, updatedAt: now })
      .where("id", "=", row.id)
      .execute();
  }
}
