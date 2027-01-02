/**
 * Operator SMTP stored in the database (ADR 0050). The password is sealed
 * with AUTH_ENCRYPTION_KEY and never returned to the client.
 */
import type { KeyRing } from "../auth/key-ring.js";
import {
  AppError,
  hostSchema,
  pemCertificateSchema,
  sameDocument,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "../auth/crypto.js";
import { recordAuthEvent } from "../auth/auth-events.js";
import type { SmtpConfig } from "../mail.js";
import { senderOf, smtpReady, verifySmtp } from "../mail.js";
import { assertCertificates } from "../tls/certificate.js";
import { assertOpenedAt, openedAtSchema } from "../data/over-others.js";
import { writeConnection } from "./connection.js";

const CACHE_TTL_MS = 5_000;

const smtpCache = new WeakMap<
  Database,
  { at: number; value: Promise<SmtpRow | null> }
>();

export type SmtpRow = {
  host: string;
  port: number;
  username: string | null;
  fromAddress: string;
  passwordCiphertext: Buffer | null;
  passwordNonce: Buffer | null;
  tlsCa: string | null;
  updatedAt: Date;
  updatedBy: string | null;
};

type PublicSmtp = {
  configured: boolean;
  host: string | null;
  port: number | null;
  username: string | null;
  fromAddress: string | null;
  hasPassword: boolean;
  /** That a CA was saved. */
  hasTlsCa: boolean;
  /** The CA itself, a public certificate, for the screen to show it. */
  tlsCa: string | null;
  updatedAt: string | null;
};

type SmtpSource = "database" | "env" | "none";

export const smtpUpdateSchema = z
  .object({
    host: hostSchema,
    port: z.int().min(1).max(65535).default(587),
    username: z.string().trim().min(1).max(320).nullable().optional(),
    fromAddress: z.string().trim().min(3).max(320),
    /** Omitted keeps the stored password; null clears it. */
    password: z.string().min(1).max(512).nullable().optional(),
    /**
     * Pasted CA for a private relay. Omitted keeps the one saved; null
     * forgets it. Verification stays on (ADR 0139).
     */
    tlsCa: pemCertificateSchema.nullable().optional(),
    opened: openedAtSchema,
  })
  .strict();

type SmtpUpdate = z.infer<typeof smtpUpdateSchema>;

export function clearSmtpCache(db: Database): void {
  smtpCache.delete(db);
}

export function loadSmtpRow(db: Database): Promise<SmtpRow | null> {
  const now = Date.now();
  const cached = smtpCache.get(db);
  if (cached && now - cached.at <= CACHE_TTL_MS) return cached.value;
  const value = db
    .selectFrom("instanceSmtp")
    .selectAll()
    .where("id", "=", true)
    .executeTakeFirst()
    .then((row) => row ?? null);
  smtpCache.set(db, { at: now, value });
  value.catch(() => {
    if (smtpCache.get(db)?.value === value) smtpCache.delete(db);
  });
  return value;
}

export function publicSmtp(row: SmtpRow | null): PublicSmtp {
  if (!row) {
    return {
      configured: false,
      host: null,
      port: null,
      username: null,
      fromAddress: null,
      hasPassword: false,
      hasTlsCa: false,
      tlsCa: null,
      updatedAt: null,
    };
  }
  return {
    configured: true,
    host: row.host,
    port: row.port,
    username: row.username,
    fromAddress: row.fromAddress,
    hasPassword: Boolean(row.passwordCiphertext && row.passwordNonce),
    hasTlsCa: Boolean(row.tlsCa),
    tlsCa: row.tlsCa ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function envSmtp(env: SmtpConfig): SmtpConfig {
  return {
    SMTP_HOST: env.SMTP_HOST,
    SMTP_PORT: env.SMTP_PORT,
    SMTP_USER: env.SMTP_USER,
    SMTP_PASSWORD: env.SMTP_PASSWORD,
    SMTP_FROM: env.SMTP_FROM,
    SMTP_TLS_CA: env.SMTP_TLS_CA,
  };
}

function rowToConfig(row: SmtpRow, key: KeyRing): SmtpConfig {
  const password =
    row.passwordCiphertext && row.passwordNonce
      ? decryptSecret(row.passwordCiphertext, row.passwordNonce, key, "smtp")
      : undefined;
  return {
    SMTP_HOST: row.host,
    SMTP_PORT: row.port,
    SMTP_USER: row.username ?? undefined,
    SMTP_PASSWORD: password,
    SMTP_FROM: row.fromAddress,
    SMTP_TLS_CA: row.tlsCa ?? undefined,
  };
}

/**
 * The environment when it names a relay: its operator set it, and
 * Administration cannot move it (ADR 0083). Otherwise the row saved in
 * Administration; otherwise none. Says which, for the page to show.
 */
export async function resolveSmtp(
  db: Database,
  env: SmtpConfig & { AUTH_ENCRYPTION_KEY: KeyRing },
): Promise<{ config: SmtpConfig; source: SmtpSource }> {
  const config = envSmtp(env);
  if (smtpReady(config)) return { config, source: "env" };
  const row = await loadSmtpRow(db);
  if (row) {
    return {
      config: rowToConfig(row, env.AUTH_ENCRYPTION_KEY),
      source: "database",
    };
  }
  return { config, source: "none" };
}

/**
 * What Administration shows of the relay the environment names: where
 * mail goes and under which name, never the password. `configured` still
 * says whether a row was saved, which the environment now keeps unused.
 */
export function environmentSmtp(
  config: SmtpConfig,
  row: SmtpRow | null,
): PublicSmtp {
  return {
    configured: row !== null,
    host: config.SMTP_HOST ?? null,
    port: config.SMTP_PORT ?? null,
    username: config.SMTP_USER ?? null,
    fromAddress: config.SMTP_FROM ?? null,
    hasPassword: Boolean(config.SMTP_PASSWORD),
    hasTlsCa: Boolean(config.SMTP_TLS_CA),
    tlsCa: config.SMTP_TLS_CA ?? null,
    updatedAt: null,
  };
}

export async function saveSmtp(
  db: Database,
  key: KeyRing,
  userId: string,
  input: SmtpUpdate,
  options: { ip?: string } = {},
): Promise<PublicSmtp> {
  if (input.tlsCa) assertCertificates(input.tlsCa);
  // The relay is not asked about it below: it would be told saved and
  // verified, and refuse every mail, or send them from an address nobody has.
  if (!senderOf(input.fromAddress)) throw new AppError("invalid_sender");
  const existing = await db
    .selectFrom("instanceSmtp")
    .selectAll()
    .where("id", "=", true)
    .executeTakeFirst();

  const username =
    input.username === undefined
      ? (existing?.username ?? null)
      : input.username;

  // A relay without a username takes no password: the one stored goes.
  let passwordCiphertext: Buffer | null = existing?.passwordCiphertext ?? null;
  let passwordNonce: Buffer | null = existing?.passwordNonce ?? null;
  if (input.password === null || username === null) {
    passwordCiphertext = null;
    passwordNonce = null;
  } else if (input.password !== undefined) {
    const sealed = encryptSecret(input.password, key, "smtp");
    passwordCiphertext = sealed.ciphertext;
    passwordNonce = sealed.nonce;
  }

  const tlsCa =
    input.tlsCa === undefined ? (existing?.tlsCa ?? null) : input.tlsCa;

  const config: SmtpConfig = {
    SMTP_HOST: input.host,
    SMTP_PORT: input.port,
    SMTP_USER: username ?? undefined,
    SMTP_PASSWORD:
      passwordCiphertext && passwordNonce
        ? decryptSecret(passwordCiphertext, passwordNonce, key, "smtp")
        : undefined,
    SMTP_FROM: input.fromAddress,
    SMTP_TLS_CA: tlsCa ?? undefined,
  };

  await assertOpenedAt(
    existing,
    input.opened,
    () =>
      existing !== undefined &&
      sameDocument(rowToConfig(existing, key), config),
  );
  // Nothing is saved that the relay refuses.
  await verifySmtp(config);

  const row = {
    id: true as const,
    host: input.host,
    port: input.port,
    username,
    fromAddress: input.fromAddress,
    passwordCiphertext,
    passwordNonce,
    tlsCa,
    updatedBy: userId,
    updatedAt: new Date(),
  };

  const saved = await writeConnection(db, "instanceSmtp", existing, (tx) =>
    tx
      .insertInto("instanceSmtp")
      .values(row)
      .onConflict((conflict) =>
        conflict.column("id").doUpdateSet({
          host: row.host,
          port: row.port,
          username: row.username,
          fromAddress: row.fromAddress,
          passwordCiphertext: row.passwordCiphertext,
          passwordNonce: row.passwordNonce,
          tlsCa: row.tlsCa,
          updatedBy: row.updatedBy,
          updatedAt: row.updatedAt,
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow(),
  );

  clearSmtpCache(db);
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "smtp",
    ip: options.ip,
  });
  return publicSmtp(saved);
}

export async function clearSmtp(
  db: Database,
  userId: string,
  ip?: string,
): Promise<void> {
  await db.deleteFrom("instanceSmtp").where("id", "=", true).execute();
  clearSmtpCache(db);
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "smtp",
    ip,
  });
}
