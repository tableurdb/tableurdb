/**
 * Sign-in trail events sent to a syslog collector (ADR 0084): the events
 * the HTTPS collector gets (ADR 0056), from the queue, tried again when
 * the collector is away, over TLS with its certificate verified (RFC
 * 5425). Never in clear text, never from the request that made the event.
 *
 * The collector is the one the instance's environment names (`SYSLOG_HOST`),
 * else the one saved in Administration (ADR 0105). One an administrator
 * saved is held to what a notification channel is: an address checked
 * before and at the connection, a private one only where an administrator
 * allowed private networks.
 */
import { isIP, type LookupFunction } from "node:net";
import { AppError, ceilingOf, sameDocument } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { z } from "zod";
import { recordAuthEvent } from "../auth/auth-events.js";
import type { Env, SyslogCollector } from "../env.js";
import {
  assertOutboundTarget,
  outboundLookup,
  type OutboundResolve,
} from "../outbound/index.js";
import { sendTlsFrame } from "../outbound/tls-frame.js";
import { type CollectorPayload } from "./siem.js";
import { relaxationAllows } from "../relaxations.js";
import { assertOpenedAt, openedAtSchema } from "../data/over-others.js";
import { writeConnection } from "./connection.js";

/** Connecting, the handshake and the write, together. */
const SEND_TIMEOUT_MS = ceilingOf("timeout.syslog_ms");

/** What the environment says of the collector, and of the instance. */
export type SyslogEnv = Pick<Env, "PUBLIC_URL" | "SYSLOG">;

/**
 * The name a line's header gives its sender: the instance's, as people open
 * it. The machine's own is a container's identifier, another one after each
 * update, which tells a collector of several instances nothing.
 */
export function senderOf(env: Pick<Env, "PUBLIC_URL">): string {
  return new URL(env.PUBLIC_URL).hostname.replace(/^\[|\]$/g, "");
}

/** One RFC 5424 line: facility local0, severity notice, a JSON message. */
export function formatSyslogLine(
  payload: CollectorPayload,
  host: string,
): string {
  const body = JSON.stringify({ source: "tableurdb", ...payload });
  return syslogLine("auth", payload.occurredAt, body, host);
}

/** One RFC 5424 line of this message id, its message a JSON text. */
function syslogLine(
  messageId: "auth" | "trail",
  at: string,
  body: string,
  host: string,
): string {
  // A header field holds no space: a host name never should, but is given.
  const name = host.replace(/[^\x21-\x7e]/g, "_").slice(0, 255) || "-";
  return `<133>1 ${at} ${name} tableurdb - ${messageId} - ${body}`;
}

/** A batch of the change trail as one syslog line (ADR 0120). */
export function formatTrailLine(
  body: string,
  at: string,
  host: string,
): string {
  return syslogLine("trail", at, body, host);
}

/**
 * Sends one line, counted in octets (RFC 6587), once the collector's
 * certificate is verified for its name against the system's authorities
 * and the operator's (`outbound/tls-frame.ts`). Any failure rejects, and
 * nothing was sent in clear.
 */
export function sendSyslogLine(
  collector: SyslogCollector,
  line: string,
  timeoutMs: number = SEND_TIMEOUT_MS,
  lookup?: LookupFunction,
): Promise<void> {
  return sendTlsFrame(
    collector,
    `${String(Buffer.byteLength(line))} ${line}`,
    timeoutMs,
    lookup,
  );
}

/** A host name or an address, as the environment's own is read. */
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.:-]{0,251}[A-Za-z0-9])?$/;
const PEM = /^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/;

export const syslogUpdateSchema = z
  .object({
    host: z
      .string()
      .trim()
      .regex(HOST)
      .transform((host) => host.toLowerCase()),
    port: z.number().int().min(1).max(65_535).default(6514),
    /**
     * The authority that signed the collector's certificate, when it is
     * not one the system knows. Left out, the one saved is kept; null
     * forgets it.
     */
    ca: z.string().trim().max(65_536).regex(PEM).nullable().optional(),
    opened: openedAtSchema,
  })
  .strict();

type SyslogUpdate = z.infer<typeof syslogUpdateSchema>;

/** The collector in force, and who named it. */
type NamedCollector = {
  collector: SyslogCollector;
  source: "environment" | "administration";
};

type PublicSyslog = { updatedAt: string | null } & (
  | { configured: false; saved: boolean }
  | {
      configured: true;
      source: NamedCollector["source"];
      host: string;
      port: number;
      /** That an authority was given, never the certificate itself. */
      ownAuthority: boolean;
      /** A collector is saved in Administration, in force or not. */
      saved: boolean;
    }
);

type SavedSyslog = { collector: SyslogCollector; updatedAt: Date };

async function loadSyslogRow(db: Database): Promise<SavedSyslog | null> {
  const row = await db
    .selectFrom("instanceSyslog")
    .select(["host", "port", "ca", "updatedAt"])
    .where("id", "=", true)
    .executeTakeFirst();
  if (!row) return null;
  return {
    collector: {
      host: row.host,
      port: row.port,
      ...(row.ca ? { ca: row.ca } : {}),
    },
    updatedAt: row.updatedAt,
  };
}

/**
 * The environment's collector when it names one (ADR 0083), else the one
 * saved in Administration, else none.
 */
async function resolveSyslog(
  db: Database,
  env: SyslogEnv,
): Promise<NamedCollector | null> {
  if (env.SYSLOG) {
    return { collector: env.SYSLOG, source: "environment" };
  }
  const saved = await loadSyslogRow(db);
  return saved
    ? { collector: saved.collector, source: "administration" }
    : null;
}

/** What Administration shows of the collector: never a certificate. */
export async function publicSyslog(
  db: Database,
  env: SyslogEnv,
): Promise<PublicSyslog> {
  const row = await loadSyslogRow(db);
  const saved = row !== null;
  const updatedAt = row?.updatedAt.toISOString() ?? null;
  const named = await resolveSyslog(db, env);
  if (!named) return { configured: false, saved, updatedAt };
  return {
    updatedAt: named.source === "environment" ? null : updatedAt,
    configured: true,
    source: named.source,
    host: named.collector.host,
    port: named.collector.port,
    ownAuthority: named.collector.ca !== undefined,
    saved,
  };
}

/**
 * Refuses a collector an administrator may not name: an address of the
 * machine itself or of a cloud's metadata, ever, and one of a private
 * network unless an administrator allowed those (ADR 0092).
 */
export async function assertCollectorAllowed(
  collector: SyslogCollector,
  allowPrivate: boolean,
  resolve?: OutboundResolve,
): Promise<void> {
  const host =
    isIP(collector.host) === 6 ? `[${collector.host}]` : collector.host;
  try {
    await assertOutboundTarget(`https://${host}:${String(collector.port)}/`, {
      allowPrivate,
      direct: true,
      ...(resolve ? { resolve } : {}),
    });
  } catch (error) {
    throw new AppError("invalid_syslog_target", { cause: error });
  }
}

/**
 * How a collector is reached: the network's own way, or a stand-in in
 * tests, whose collector listens on the loopback no administrator may
 * name.
 */
export type SyslogReach = {
  resolve?: OutboundResolve;
  send?: typeof sendSyslogLine;
};

/**
 * Sends a line to the collector in force. The environment's is the
 * operator's word and is reached as named; one saved in Administration is
 * checked again, and the connection goes to the address that was checked.
 */
async function sendToCollector(
  db: Database,
  named: NamedCollector,
  line: string,
  reach: SyslogReach = {},
): Promise<void> {
  const send = reach.send ?? sendSyslogLine;
  if (named.source === "environment") {
    await send(named.collector, line);
    return;
  }
  const allowPrivate = await relaxationAllows(db, "notify.private_networks");
  await assertCollectorAllowed(named.collector, allowPrivate, reach.resolve);
  await send(
    named.collector,
    line,
    SEND_TIMEOUT_MS,
    outboundLookup(allowPrivate),
  );
}

function testLine(env: SyslogEnv, actorId: string): string {
  return formatSyslogLine(
    {
      id: null,
      action: "settings_changed",
      userId: null,
      actorId,
      method: "admin",
      detail: "syslog",
      ip: null,
      occurredAt: new Date().toISOString(),
    },
    senderOf(env),
  );
}

/**
 * Saves the collector, once it took an event sent with these settings: a
 * mistyped host or a certificate it cannot verify is said now, not at the
 * first event lost. Refused while the environment names one.
 */
export async function saveSyslog(
  db: Database,
  env: SyslogEnv,
  userId: string,
  input: SyslogUpdate,
  options: { ip?: string; reach?: SyslogReach } = {},
): Promise<PublicSyslog> {
  if (env.SYSLOG) throw new AppError("set_by_environment");
  const existing = await loadSyslogRow(db);
  const ca = input.ca === undefined ? existing?.collector.ca : input.ca;
  const collector: SyslogCollector = {
    host: input.host,
    port: input.port,
    ...(ca ? { ca } : {}),
  };
  await assertOpenedAt(existing, input.opened, () =>
    sameDocument(existing?.collector, collector),
  );
  try {
    await sendToCollector(
      db,
      { collector, source: "administration" },
      testLine(env, userId),
      options.reach,
    );
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("syslog_unreachable", { cause: error });
  }
  const row = {
    id: true as const,
    host: collector.host,
    port: collector.port,
    ca: collector.ca ?? null,
    updatedBy: userId,
    updatedAt: new Date(),
  };
  await writeConnection(db, "instanceSyslog", existing, (tx) =>
    tx
      .insertInto("instanceSyslog")
      .values(row)
      .onConflict((conflict) =>
        conflict.column("id").doUpdateSet({
          host: row.host,
          port: row.port,
          ca: row.ca,
          updatedBy: row.updatedBy,
          updatedAt: row.updatedAt,
        }),
      )
      .execute(),
  );
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "syslog",
    ip: options.ip,
  });
  return publicSyslog(db, env);
}

/** Forgets the collector saved in Administration, in force or not. */
export async function clearSyslog(
  db: Database,
  userId: string,
  ip?: string,
): Promise<void> {
  await db.deleteFrom("instanceSyslog").where("id", "=", true).execute();
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "syslog",
    ip,
  });
}

/**
 * Sends one event of the sign-in trail to the collector in force (ADR
 * 0175). Answers false when none is named; a failure is thrown, naming no
 * host: the collector's address is not the log's to keep.
 */
export async function sendSignInToSyslog(
  db: Database,
  env: SyslogEnv,
  payload: CollectorPayload,
  reach?: SyslogReach,
): Promise<boolean> {
  const named = await resolveSyslog(db, env);
  if (!named) return false;
  try {
    await sendToCollector(
      db,
      named,
      formatSyslogLine(payload, senderOf(env)),
      reach,
    );
  } catch (error) {
    throw new AppError("invalid_delivery", "syslog", { cause: error });
  }
  return true;
}

/**
 * Sends a batch of the change trail to the collector in force (ADR 0120).
 * Answers false when none is named; a failure is thrown, naming no host.
 */
export async function sendTrailToSyslog(
  db: Database,
  env: SyslogEnv,
  body: string,
  reach?: SyslogReach,
): Promise<boolean> {
  const named = await resolveSyslog(db, env);
  if (!named) return false;
  const line = formatTrailLine(body, new Date().toISOString(), senderOf(env));
  try {
    await sendToCollector(db, named, line, reach);
  } catch (error) {
    throw new AppError("invalid_delivery", "syslog", { cause: error });
  }
  return true;
}

/** Whether a syslog collector is named, by the environment or here. */
export async function syslogNamed(
  db: Database,
  env: SyslogEnv,
): Promise<boolean> {
  return (await resolveSyslog(db, env)) !== null;
}

/** One event sent now, for Administration's test: refused when it fails. */
export async function sendSyslogTest(
  db: Database,
  env: SyslogEnv,
  actorId: string,
  reach?: SyslogReach,
): Promise<void> {
  const named = await resolveSyslog(db, env);
  if (!named) throw new AppError("not_found");
  try {
    await sendToCollector(db, named, testLine(env, actorId), reach);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("syslog_unreachable", { cause: error });
  }
}
