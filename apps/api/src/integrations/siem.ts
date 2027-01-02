/**
 * Optional SIEM webhook (ADR 0056): posts selected auth_events to an
 * operator HTTPS URL. Secrets stay sealed; payloads never hold emails.
 */
import { randomUUID } from "node:crypto";
import type { KeyRing } from "../auth/key-ring.js";
import { AppError } from "@tableurdb/core";
import type { AuthAction, Database } from "@tableurdb/db";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "../auth/crypto.js";
import { recordAuthEvent } from "../auth/auth-events.js";
import {
  assertOutboundTarget,
  type OutboundReach,
  postOutbound,
  signedHeaders,
} from "../outbound/index.js";
import { relaxationAllows } from "../relaxations.js";
import { assertOpenedAt, openedAtSchema } from "../data/over-others.js";
import { writeConnection } from "./connection.js";

/**
 * How a test reaches the collector it names: the instance asks DNS, and
 * whether private networks are allowed is the administrators' (ADR 0140).
 */
export type SiemReach = Omit<OutboundReach, "allowPrivate">;

/**
 * The collector's address: public HTTPS, or on a private network once an
 * administrator has allowed those. The machine itself and a cloud's
 * metadata stay refused.
 */
async function siemReach(
  db: Database,
  reach: SiemReach,
): Promise<OutboundReach> {
  const allowPrivate = await relaxationAllows(db, "notify.private_networks");
  return { ...reach, allowPrivate };
}

/**
 * The actions of the sign-in trail the collectors are sent (ADR 0056,
 * 0084): one list for the HTTPS collector and for syslog.
 */
export const COLLECTED_ACTIONS: readonly AuthAction[] = [
  "login_failure",
  "proof_failed",
  "account_locked",
  "account_unlocked",
  "account_created",
  "account_updated",
  // The link `tableurdb admin recover` gives an operator (ADR 0082).
  "password_reset_requested",
  "settings_changed",
  "relaxation_enabled",
  "relaxation_disabled",
  "account_erased",
  "account_disabled",
  "session_revoked",
  "factors_cleared",
  "factor_added",
  "token_created",
  "install_token_issued",
  "install_token_used",
  "tokens_revoked",
  "sso_unlinked",
  "trail_purged",
];
export type SiemRow = {
  url: string;
  secretCiphertext: Buffer;
  secretNonce: Buffer;
  updatedAt: Date;
  updatedBy: string | null;
};

type PublicSiem = {
  configured: boolean;
  url: string | null;
  hasSecret: boolean;
  updatedAt: string | null;
};

export const siemUpdateSchema = z
  .object({
    url: z.url().max(2048),
    /** Omitted keeps the stored secret. Required on first save. */
    secret: z.string().min(16).max(2048).optional(),
    opened: openedAtSchema,
  })
  .strict();

type SiemUpdate = z.infer<typeof siemUpdateSchema>;

export function publicSiem(row: SiemRow | null): PublicSiem {
  if (!row) {
    return {
      configured: false,
      url: null,
      hasSecret: false,
      updatedAt: null,
    };
  }
  return {
    configured: true,
    url: row.url,
    hasSecret: true,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function loadSiemRow(db: Database): Promise<SiemRow | null> {
  const row = await db
    .selectFrom("instanceSiem")
    .selectAll()
    .where("id", "=", true)
    .executeTakeFirst();
  return row ?? null;
}

export async function saveSiem(
  db: Database,
  key: KeyRing,
  userId: string,
  input: SiemUpdate,
  options: { ip?: string; reach?: SiemReach } = {},
): Promise<PublicSiem> {
  const reach = await siemReach(db, options.reach ?? {});
  try {
    await assertOutboundTarget(input.url, {
      allowPrivate: reach.allowPrivate === true,
      resolve: reach.resolve,
    });
  } catch (error) {
    throw new AppError("invalid_webhook", { cause: error });
  }
  const existing = await loadSiemRow(db);
  let ciphertext = existing?.secretCiphertext;
  let nonce = existing?.secretNonce;
  if (input.secret !== undefined) {
    const sealed = encryptSecret(input.secret, key, "siem");
    ciphertext = sealed.ciphertext;
    nonce = sealed.nonce;
  }
  if (!ciphertext || !nonce) throw new AppError("invalid_webhook");
  await assertOpenedAt(
    existing,
    input.opened,
    () =>
      existing?.url === input.url &&
      (input.secret === undefined ||
        input.secret ===
          decryptSecret(
            existing.secretCiphertext,
            existing.secretNonce,
            key,
            "siem",
          )),
  );
  const row = {
    id: true as const,
    url: input.url,
    secretCiphertext: ciphertext,
    secretNonce: nonce,
    updatedBy: userId,
    updatedAt: new Date(),
  };
  const saved = await writeConnection(db, "instanceSiem", existing, (tx) =>
    tx
      .insertInto("instanceSiem")
      .values(row)
      .onConflict((conflict) =>
        conflict.column("id").doUpdateSet({
          url: row.url,
          secretCiphertext: row.secretCiphertext,
          secretNonce: row.secretNonce,
          updatedBy: row.updatedBy,
          updatedAt: row.updatedAt,
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow(),
  );
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "siem",
    ip: options.ip,
  });
  return publicSiem(saved);
}

export async function clearSiem(
  db: Database,
  userId: string,
  ip?: string,
): Promise<void> {
  await db.deleteFrom("instanceSiem").where("id", "=", true).execute();
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "siem",
    ip,
  });
}

/**
 * What a collector gets of an event of the sign-in trail: ids and codes,
 * never a person's address. `id` is the event's own, so that one sent twice
 * is known as such (ADR 0175); a test sent from Administration has none.
 */
export type CollectorPayload = {
  id: string | null;
  action: AuthAction;
  userId: string | null;
  actorId: string | null;
  method: string | null;
  detail: string | null;
  ip: string | null;
  occurredAt: string;
};

/**
 * What an HTTPS collector is sent for one event, under that event's id: one
 * sent again after a failure is the same call. A test is no event, and has
 * an id of its own.
 */
export function siemEvent(payload: CollectorPayload): {
  id: string;
  body: string;
} {
  return {
    id: payload.id ?? randomUUID(),
    body: JSON.stringify({ source: "tableurdb", ...payload }),
  };
}

/**
 * Posts a JSON body to the collector saved in Administration, signed with
 * its secret under the id of what it holds. Answers false when none is
 * saved; a refusal is thrown.
 */
export async function postToSiem(
  db: Database,
  key: KeyRing,
  sent: { id: string; body: string },
  reach: SiemReach = {},
): Promise<boolean> {
  const row = await loadSiemRow(db);
  if (!row) return false;
  const secret = decryptSecret(
    row.secretCiphertext,
    row.secretNonce,
    key,
    "siem",
  );
  const { status } = await postOutbound(
    row.url,
    sent.body,
    {
      "content-type": "application/json",
      ...signedHeaders({ secret, ...sent }),
    },
    await siemReach(db, reach),
  );
  if (status < 200 || status >= 300) {
    throw new AppError("invalid_delivery", `HTTP ${status}`);
  }
  return true;
}

/** Sends a test event to the saved URL. */
export async function sendSiemTest(
  db: Database,
  key: KeyRing,
  actorId: string,
): Promise<void> {
  const row = await loadSiemRow(db);
  if (!row) throw new AppError("invalid_webhook");
  await postToSiem(
    db,
    key,
    siemEvent({
      id: null,
      action: "settings_changed",
      userId: null,
      actorId,
      method: "admin",
      detail: "siem",
      ip: null,
      occurredAt: new Date().toISOString(),
    }),
  );
}
