/**
 * Sign-in with a GitHub account, set in Administration (ADR 0230). GitHub
 * speaks OAuth 2 and not OpenID Connect for people: who signed in is asked
 * of its API, with a token used once and never kept. The client secret is
 * sealed; the callback URL is derived from PUBLIC_URL.
 */
import { AppError, ceilingOf, trimEndRun } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { z } from "zod";
import { recordAuthEvent } from "../auth/auth-events.js";
import { decryptSecret, encryptSecret } from "../auth/crypto.js";
import type { KeyRing } from "../auth/key-ring.js";
import {
  assertProviderRemains,
  type ProviderEnvironment,
} from "../auth/sso-only.js";
import { outboundFetch } from "../outbound/index.js";
import { assertOpenedAt, openedAtSchema } from "../data/over-others.js";
import { writeConnection } from "./connection.js";

/** Who names the accounts: the issuer their bindings carry. */
export const GITHUB = "https://github.com";
const GITHUB_API = "https://api.github.com";

type GithubRow = {
  clientId: string;
  clientSecretCiphertext: Buffer;
  clientSecretNonce: Buffer;
  organization: string | null;
  organizationId: string | null;
  updatedAt: Date;
};

export type GithubConfig = {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  /** Only its active members sign in; the number is what identifies it. */
  organization: { login: string; id: string } | null;
};

type GithubEnv = { AUTH_ENCRYPTION_KEY: KeyRing; PUBLIC_URL: string };

type PublicGithub = {
  configured: boolean;
  clientId: string | null;
  hasClientSecret: boolean;
  organization: string | null;
  callbackUrl: string;
  updatedAt: string | null;
};

export const githubUpdateSchema = z
  .object({
    clientId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._-]{1,100}$/),
    /** Omitted keeps the stored secret. Required on first save. */
    clientSecret: z.string().min(1).max(2048).optional(),
    /** The organization's name in its address; null asks for none. */
    organization: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/)
      .nullable(),
    opened: openedAtSchema,
  })
  .strict();

type GithubUpdate = z.infer<typeof githubUpdateSchema>;

const PROVIDER_TIMEOUT_MS = ceilingOf("timeout.provider_ms");

const reachGithub = outboundFetch({
  allowPrivate: false,
  maxBytes: 1024 * 1024,
  timeoutMs: PROVIDER_TIMEOUT_MS,
});

/** One call to GitHub's API, as a person's token or as the application. */
export async function askGithub(
  path: string,
  authorization: string,
  options: { fetch?: typeof fetch; body?: unknown } = {},
): Promise<Response> {
  const { fetch: reach = reachGithub, body } = options;
  return reach(`${GITHUB_API}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      accept: "application/vnd.github+json",
      authorization,
      "user-agent": "TableurDB",
      "x-github-api-version": "2022-11-28",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Trades the code a browser brought back for a token, with its proof. */
export async function redeemGithubCode(
  config: GithubConfig,
  grant: { code: string; verifier: string },
  reach: typeof fetch = reachGithub,
): Promise<Response> {
  return reach(`${GITHUB}/login/oauth/access_token`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": "TableurDB",
    },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code: grant.code,
      redirect_uri: config.callbackUrl,
      code_verifier: grant.verifier,
    }).toString(),
  });
}

const organizationSchema = z.object({
  id: z.int().positive(),
  login: z.string().min(1).max(100),
});

/**
 * Asks GitHub whether it knows this application by this secret, and the
 * number of the organization. The application's own check of a token
 * answers 401 to a wrong secret, and 404 to a right one that asks about a
 * token nobody has.
 */
async function proveGithub(
  input: {
    clientId: string;
    clientSecret: string;
    organization: string | null;
  },
  reach?: typeof fetch,
): Promise<GithubConfig["organization"]> {
  const application = `Basic ${Buffer.from(
    `${input.clientId}:${input.clientSecret}`,
  ).toString("base64")}`;
  const ask = (path: string, body?: unknown) =>
    askGithub(path, application, { fetch: reach, body }).catch(
      (error: unknown) => {
        throw new AppError("github_unreachable", { cause: error });
      },
    );
  const known = await ask(
    `/applications/${encodeURIComponent(input.clientId)}/token`,
    { access_token: "none" },
  );
  if (known.status === 401) throw new AppError("github_client_unknown");
  if (known.status !== 404 && known.status !== 422) {
    throw new AppError("github_unreachable");
  }
  if (input.organization === null) return null;
  const answer = await ask(`/orgs/${encodeURIComponent(input.organization)}`);
  if (answer.status === 404) throw new AppError("github_no_organization");
  const found = organizationSchema.safeParse(
    answer.ok ? await answer.json().catch(() => null) : null,
  );
  if (!found.success) throw new AppError("github_unreachable");
  return { login: found.data.login, id: String(found.data.id) };
}

export async function loadGithubRow(db: Database): Promise<GithubRow | null> {
  const row = await db
    .selectFrom("instanceGithub")
    .selectAll()
    .where("id", "=", true)
    .executeTakeFirst();
  return row ?? null;
}

function githubCallbackUrl(publicUrl: string): string {
  return `${trimEndRun(publicUrl, "/")}/auth/github/callback`;
}

export function publicGithub(
  row: GithubRow | null,
  publicUrl: string,
): PublicGithub {
  return {
    configured: row !== null,
    clientId: row?.clientId ?? null,
    hasClientSecret: row !== null,
    organization: row?.organization ?? null,
    callbackUrl: githubCallbackUrl(publicUrl),
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

export async function resolveGithub(
  db: Database,
  env: GithubEnv,
): Promise<GithubConfig | null> {
  const row = await loadGithubRow(db);
  return row && configOf(row, env);
}

function configOf(row: GithubRow, env: GithubEnv): GithubConfig {
  return {
    clientId: row.clientId,
    clientSecret: decryptSecret(
      row.clientSecretCiphertext,
      row.clientSecretNonce,
      env.AUTH_ENCRYPTION_KEY,
      "github",
    ),
    callbackUrl: githubCallbackUrl(env.PUBLIC_URL),
    organization:
      row.organization !== null && row.organizationId !== null
        ? { login: row.organization, id: row.organizationId }
        : null,
  };
}

export async function saveGithub(
  db: Database,
  env: GithubEnv,
  userId: string,
  input: GithubUpdate,
  options: {
    ip?: string;
    /** Test seam for GitHub's answers. */
    fetch?: typeof fetch;
  } = {},
): Promise<PublicGithub> {
  const existing = await loadGithubRow(db);
  const held = () => existing && configOf(existing, env);
  const clientSecret = input.clientSecret ?? held()?.clientSecret;
  if (clientSecret === undefined) throw new AppError("github_client_unknown");
  await assertOpenedAt(existing, input.opened, () => {
    const now = held();
    return (
      now?.clientId === input.clientId &&
      now.clientSecret === clientSecret &&
      now.organization?.login.toLowerCase() ===
        input.organization?.toLowerCase()
    );
  });
  const organization = await proveGithub(
    { ...input, clientSecret },
    options.fetch,
  );
  const sealed = encryptSecret(clientSecret, env.AUTH_ENCRYPTION_KEY, "github");
  const values = {
    clientId: input.clientId,
    clientSecretCiphertext: sealed.ciphertext,
    clientSecretNonce: sealed.nonce,
    organization: organization?.login ?? null,
    organizationId: organization?.id ?? null,
    updatedBy: userId,
    updatedAt: new Date(),
  };
  const saved = await writeConnection(db, "instanceGithub", existing, (tx) =>
    tx
      .insertInto("instanceGithub")
      .values({ id: true, ...values })
      .onConflict((conflict) => conflict.column("id").doUpdateSet(values))
      .returningAll()
      .executeTakeFirstOrThrow(),
  );
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "github",
    ip: options.ip,
  });
  return publicGithub(saved, env.PUBLIC_URL);
}

export async function clearGithub(
  db: Database,
  env: ProviderEnvironment,
  userId: string,
  ip?: string,
): Promise<void> {
  await db.transaction().execute(async (tx) => {
    await assertProviderRemains(tx, env, "github");
    await tx.deleteFrom("instanceGithub").where("id", "=", true).execute();
  });
  await recordAuthEvent(db, {
    action: "settings_changed",
    actorId: userId,
    method: "admin",
    detail: "github",
    ip,
  });
}
