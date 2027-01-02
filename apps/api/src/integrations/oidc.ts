/**
 * Operator OIDC stored in the database (ADR 0050). The client secret is
 * sealed; the redirect URL is derived from PUBLIC_URL.
 */
import {
  isUnknownHost,
  isUnverified,
  outboundFetch,
} from "../outbound/index.js";
import type { KeyRing } from "../auth/key-ring.js";
import {
  AppError,
  ceilingOf,
  pemCertificateSchema,
  trimEndRun,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "../auth/crypto.js";
import { recordAuthEvent } from "../auth/auth-events.js";
import { assertCertificates } from "../tls/certificate.js";
import { assertOpenedAt, openedAtSchema } from "../data/over-others.js";
import { writeConnection } from "./connection.js";
import {
  assertProviderRemains,
  type ProviderEnvironment,
} from "../auth/sso-only.js";

const CACHE_TTL_MS = 5_000;

const oidcCache = new WeakMap<
  Database,
  { at: number; value: Promise<OidcRow | null> }
>();

type OidcRow = {
  issuer: string;
  clientId: string;
  clientSecretCiphertext: Buffer;
  clientSecretNonce: Buffer;
  trustsAddresses: boolean;
  tlsCa: string | null;
  updatedAt: Date;
  updatedBy: string | null;
};

/**
 * What the provider asks of this application: shown before anything is
 * saved, since it is what the provider wants before it gives a client.
 */
type OidcAddresses = {
  redirectUrl: string;
  /** Where the provider posts a sign-out. */
  logoutUrl: string;
  /** Where a sign-in begun on the provider's own page comes. */
  startUrl: string;
};

type PublicOidc = OidcAddresses & {
  configured: boolean;
  issuer: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  /** Whether an address it says nothing of is taken as verified. */
  trustsAddresses: boolean;
  /** The provider's private authority, a public certificate. */
  tlsCa: string | null;
  updatedAt: string | null;
};

export type OidcConfig = {
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
  OIDC_CLIENT_SECRET: string;
  OIDC_REDIRECT_URL: string;
  /** Whether an address the provider says nothing of is verified. */
  OIDC_TRUST_ADDRESSES: boolean;
  /** The authority that signed the provider's certificate, if private. */
  OIDC_TLS_CA?: string;
};

type OidcSource = "database" | "env" | "none";

export const oidcUpdateSchema = z
  .object({
    issuer: z.url().max(2048),
    clientId: z.string().trim().min(1).max(512),
    /** Omitted keeps the stored secret. Required on first save. */
    clientSecret: z.string().min(1).max(2048).optional(),
    /** Omitted keeps the choice, off for a new provider. */
    trustsAddresses: z.boolean().optional(),
    /**
     * The private authority that signed the provider's certificate. Omitted
     * keeps the one saved; null forgets it. Verification stays on.
     */
    tlsCa: pemCertificateSchema.nullable().optional(),
    opened: openedAtSchema,
  })
  .strict();

export const oidcTestSchema = oidcUpdateSchema.pick({
  issuer: true,
  tlsCa: true,
});

type OidcUpdate = z.infer<typeof oidcUpdateSchema>;

export function clearOidcCache(db: Database): void {
  oidcCache.delete(db);
}

export function loadOidcRow(db: Database): Promise<OidcRow | null> {
  const now = Date.now();
  const cached = oidcCache.get(db);
  if (cached && now - cached.at <= CACHE_TTL_MS) return cached.value;
  const value = db
    .selectFrom("instanceOidc")
    .selectAll()
    .where("id", "=", true)
    .executeTakeFirst()
    .then((row) => row ?? null);
  oidcCache.set(db, { at: now, value });
  value.catch(() => {
    if (oidcCache.get(db)?.value === value) oidcCache.delete(db);
  });
  return value;
}

export function oidcRedirectUrl(publicUrl: string): string {
  return `${trimEndRun(publicUrl, "/")}/auth/oidc/callback`;
}

function oidcAddresses(publicUrl: string): OidcAddresses {
  const base = trimEndRun(publicUrl, "/");
  return {
    redirectUrl: oidcRedirectUrl(publicUrl),
    logoutUrl: `${base}/auth/oidc/backchannel-logout`,
    startUrl: `${base}/auth/oidc/start`,
  };
}

export function publicOidc(row: OidcRow | null, publicUrl: string): PublicOidc {
  return {
    configured: row !== null,
    issuer: row?.issuer ?? null,
    clientId: row?.clientId ?? null,
    hasClientSecret: row !== null,
    ...oidcAddresses(publicUrl),
    trustsAddresses: row?.trustsAddresses ?? false,
    tlsCa: row?.tlsCa ?? null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

function envOidc(env: {
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_REDIRECT_URL?: string;
  OIDC_TRUST_ADDRESSES?: boolean;
  OIDC_TLS_CA?: string;
}): OidcConfig | null {
  if (
    !env.OIDC_ISSUER ||
    !env.OIDC_CLIENT_ID ||
    !env.OIDC_CLIENT_SECRET ||
    !env.OIDC_REDIRECT_URL
  ) {
    return null;
  }
  return {
    OIDC_ISSUER: env.OIDC_ISSUER,
    OIDC_CLIENT_ID: env.OIDC_CLIENT_ID,
    OIDC_CLIENT_SECRET: env.OIDC_CLIENT_SECRET,
    OIDC_REDIRECT_URL: env.OIDC_REDIRECT_URL,
    OIDC_TRUST_ADDRESSES: env.OIDC_TRUST_ADDRESSES === true,
    OIDC_TLS_CA: env.OIDC_TLS_CA,
  };
}

export async function resolveOidc(
  db: Database,
  env: {
    AUTH_ENCRYPTION_KEY: KeyRing;
    PUBLIC_URL: string;
    OIDC_ISSUER?: string;
    OIDC_CLIENT_ID?: string;
    OIDC_CLIENT_SECRET?: string;
    OIDC_REDIRECT_URL?: string;
    OIDC_TRUST_ADDRESSES?: boolean;
    OIDC_TLS_CA?: string;
  },
): Promise<{ config: OidcConfig | null; source: OidcSource }> {
  // The environment first: its operator set it (ADR 0083).
  const fromEnvironment = envOidc(env);
  if (fromEnvironment) return { config: fromEnvironment, source: "env" };
  const row = await loadOidcRow(db);
  if (row) {
    return {
      config: {
        OIDC_ISSUER: row.issuer,
        OIDC_CLIENT_ID: row.clientId,
        OIDC_CLIENT_SECRET: decryptSecret(
          row.clientSecretCiphertext,
          row.clientSecretNonce,
          env.AUTH_ENCRYPTION_KEY,
          "oidc",
        ),
        OIDC_REDIRECT_URL: oidcRedirectUrl(env.PUBLIC_URL),
        OIDC_TRUST_ADDRESSES: row.trustsAddresses,
        OIDC_TLS_CA: row.tlsCa ?? undefined,
      },
      source: "database",
    };
  }
  return { config: null, source: "none" };
}

/**
 * What Administration shows of the provider the environment names, never
 * its secret. `configured` still says whether a row was saved, which the
 * environment now keeps unused.
 */
export function environmentOidc(
  config: OidcConfig,
  row: OidcRow | null,
): PublicOidc {
  return {
    configured: row !== null,
    issuer: config.OIDC_ISSUER,
    clientId: config.OIDC_CLIENT_ID,
    hasClientSecret: true,
    ...oidcAddresses(new URL(config.OIDC_REDIRECT_URL).origin),
    redirectUrl: config.OIDC_REDIRECT_URL,
    trustsAddresses: config.OIDC_TRUST_ADDRESSES,
    tlsCa: config.OIDC_TLS_CA ?? null,
    updatedAt: null,
  };
}

const DISCOVERY_TIMEOUT_MS = ceilingOf("timeout.provider_ms");

/**
 * How the identity provider is reached: through the outbound service, its
 * answers capped and its addresses checked again at the socket. The
 * administrator named it, so a private address is allowed; a reserved one
 * (the cloud's metadata) never is. Its certificate is verified, by the
 * system's authorities and by the private one given for it (ADR 0204).
 */
export function oidcFetch(authority: string | null | undefined): typeof fetch {
  return outboundFetch({
    allowPrivate: true,
    maxBytes: 1024 * 1024,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    authority,
  });
}

/** What kept a provider's discovery from being read, as a code to act on. */
function discoveryFailure(error: unknown): AppError {
  if (error instanceof AppError && !isUnknownHost(error)) return error;
  return new AppError(isUnverified(error) ? "oidc_tls" : "oidc_unreachable", {
    cause: error,
  });
}

/**
 * Fetches the issuer's OpenID discovery document over HTTPS and checks it
 * names authorization and token endpoints, and itself by the address
 * asked (ADR 0053): a sign-in refuses a document that names another
 * issuer, as a provider's shared address does, and the save says so
 * first, with the name the provider gives. Inject `fetch` in tests;
 * production uses the outbound service's.
 */
export async function proveOidcIssuer(
  issuer: string,
  options: { fetch?: typeof fetch; ca?: string | null } = {},
): Promise<void> {
  const base = URL.canParse(issuer) ? new URL(issuer) : null;
  if (base?.protocol !== "https:" || base.username || base.password) {
    throw new AppError("invalid_oidc");
  }
  const discovery = new URL(
    ".well-known/openid-configuration",
    base.href.endsWith("/") ? base.href : `${base.href}/`,
  ).href;
  const reach = options.fetch ?? oidcFetch(options.ca);
  const response = await reach(discovery, {
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  }).catch((error: unknown) => {
    throw discoveryFailure(error);
  });
  if (response.status >= 500) throw new AppError("oidc_unreachable");
  const body: unknown = response.ok
    ? await response.json().catch(() => null)
    : null;
  if (
    !body ||
    typeof body !== "object" ||
    typeof (body as { issuer?: unknown }).issuer !== "string" ||
    typeof (body as { authorization_endpoint?: unknown })
      .authorization_endpoint !== "string" ||
    typeof (body as { token_endpoint?: unknown }).token_endpoint !== "string"
  ) {
    throw new AppError("oidc_no_discovery");
  }
  const { issuer: named } = body as { issuer: string };
  if (!URL.canParse(named) || new URL(named).href !== base.href) {
    throw new AppError("oidc_other_issuer", named.slice(0, 2_048));
  }
}

export async function saveOidc(
  db: Database,
  key: KeyRing,
  userId: string,
  input: OidcUpdate,
  publicUrl: string,
  options: {
    ip?: string;
    /** Test seam for OpenID discovery (ADR 0053). */
    fetch?: typeof fetch;
  } = {},
): Promise<PublicOidc> {
  const existing = await db
    .selectFrom("instanceOidc")
    .selectAll()
    .where("id", "=", true)
    .executeTakeFirst();

  // openid-client reaches a provider over HTTPS only: say so at the save.
  if (!input.issuer.startsWith("https://")) {
    throw new AppError("invalid_oidc");
  }
  if (input.tlsCa) assertCertificates(input.tlsCa);
  const tlsCa =
    input.tlsCa === undefined ? (existing?.tlsCa ?? null) : input.tlsCa;
  const trustsAddresses =
    input.trustsAddresses ?? existing?.trustsAddresses ?? false;
  const already = () =>
    existing !== undefined &&
    existing.issuer === input.issuer &&
    existing.clientId === input.clientId &&
    existing.trustsAddresses === trustsAddresses &&
    existing.tlsCa === tlsCa &&
    (input.clientSecret === undefined ||
      input.clientSecret ===
        decryptSecret(
          existing.clientSecretCiphertext,
          existing.clientSecretNonce,
          key,
          "oidc",
        ));
  await assertOpenedAt(existing, input.opened, already);
  await proveOidcIssuer(input.issuer, { fetch: options.fetch, ca: tlsCa });

  let ciphertext = existing?.clientSecretCiphertext;
  let nonce = existing?.clientSecretNonce;
  if (input.clientSecret !== undefined) {
    const sealed = encryptSecret(input.clientSecret, key, "oidc");
    ciphertext = sealed.ciphertext;
    nonce = sealed.nonce;
  }
  if (!ciphertext || !nonce) {
    throw new AppError("invalid_oidc");
  }

  const row = {
    id: true as const,
    issuer: input.issuer,
    clientId: input.clientId,
    clientSecretCiphertext: ciphertext,
    clientSecretNonce: nonce,
    trustsAddresses,
    tlsCa,
    updatedBy: userId,
    updatedAt: new Date(),
  };

  const saved = await writeConnection(db, "instanceOidc", existing, (tx) =>
    tx
      .insertInto("instanceOidc")
      .values(row)
      .onConflict((conflict) =>
        conflict.column("id").doUpdateSet({
          issuer: row.issuer,
          clientId: row.clientId,
          clientSecretCiphertext: row.clientSecretCiphertext,
          clientSecretNonce: row.clientSecretNonce,
          trustsAddresses: row.trustsAddresses,
          tlsCa: row.tlsCa,
          updatedBy: row.updatedBy,
          updatedAt: row.updatedAt,
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow(),
  );

  clearOidcCache(db);
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "oidc",
    ip: options.ip,
  });
  return publicOidc(saved, publicUrl);
}

export async function clearOidc(
  db: Database,
  env: ProviderEnvironment,
  userId: string,
  ip?: string,
): Promise<void> {
  await db.transaction().execute(async (tx) => {
    await assertProviderRemains(tx, env, "oidc");
    await tx.deleteFrom("instanceOidc").where("id", "=", true).execute();
  });
  clearOidcCache(db);
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "oidc",
    ip,
  });
}
