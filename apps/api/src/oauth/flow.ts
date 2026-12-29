/**
 * Authorization code + PKCE + refresh for applications (ADR 0094). A
 * grant is one delegated access of the kind `application` (ADR 0131, §5),
 * whose secret each renewal replaces: REST and MCP read it as any token.
 */
import { randomBytes } from "node:crypto";
import {
  AppError,
  applicationHost,
  ceilingOf,
  isRegisteredRedirect,
} from "@tableurdb/core";
import type { Database, Tx } from "@tableurdb/db";
import { sql } from "kysely";
import { verifyPassword } from "../auth/argon2.js";
import { recordAuthEvent } from "../auth/auth-events.js";
import { hashSecret, liveAccess } from "../auth/delegated.js";
import { insertApiToken, revokeAccesses, tokenDays } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { readGateSettings } from "../settings.js";
import {
  findLiveOauthClient,
  holdLiveClient,
  keepApplication,
  previewOauthClient,
} from "./clients.js";
import { sha256Hex } from "./hash.js";
import { isCodeChallenge, verifyPkce } from "./pkce.js";
import { tokenReach } from "./reach.js";

const CODE_TTL_MS = ceilingOf("protocol.oauth_code_ms");
const REFRESH_DAYS = ceilingOf("protocol.oauth_refresh_days");

export type ConsentInput = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  baseIds: readonly string[];
  readOnly?: boolean;
  allowDelete?: boolean;
};

/** Issues a one-time authorization code after the person consents. */
export async function issueAuthorizationCode(
  db: Database,
  userId: string,
  input: ConsentInput,
): Promise<{ code: string; redirectUri: string }> {
  if (!isCodeChallenge(input.codeChallenge)) {
    throw new AppError("invalid_input");
  }
  const client = await previewOauthClient(db, userId, input.clientId);
  if (!client) throw new AppError("invalid_input");
  if (!isRegisteredRedirect(input.redirectUri, client.redirectUris)) {
    throw new AppError("invalid_input");
  }
  const baseIds = [...new Set(input.baseIds)];
  if (baseIds.length === 0) throw new AppError("invalid_input");
  // An application holds a token: it is given only bases a token reaches
  // something of, the whole base or some of its tables, as its page said.
  // Each use reads the roles again: it never reaches more than they give.
  const reached = new Set(
    (await tokenReach(db, userId)).map((base) => base.id),
  );
  if (baseIds.some((baseId) => !reached.has(baseId))) {
    throw new AppError("access_denied");
  }

  const clientRowId =
    applicationHost(input.clientId) === null
      ? (await findLiveOauthClient(db, input.clientId))?.id
      : await keepApplication(db, { ...client, clientId: input.clientId });
  if (!clientRowId) throw new AppError("invalid_input");
  const code = `tdbo_${randomBytes(32).toString("base64url")}`;
  await db
    .insertInto("oauthAuthorizationCodes")
    .values({
      codeHash: sha256Hex(code),
      clientId: clientRowId,
      userId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: "S256",
      baseIds: sql<string[]>`array[${sql.join(
        baseIds.map((id) => sql`${id}::uuid`),
      )}]::uuid[]`,
      readOnly: input.readOnly === true,
      // Not asked about is not allowed.
      allowDelete: input.readOnly === true || input.allowDelete === true,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    })
    .execute();
  return { code, redirectUri: input.redirectUri };
}

type OauthClient = NonNullable<Awaited<ReturnType<typeof findLiveOauthClient>>>;

/** What a refusal says when it is the client that did not prove itself. */
export const CLIENT_REFUSED = "client";

/**
 * The live client these credentials name. One that introduces itself by an
 * address has no secret to give, and one given with it is refused: what
 * binds a code to it is its verifier (PKCE), and a refresh token works
 * once. A refusal names the client, so that the token address answers
 * `invalid_client` rather than `invalid_grant`; but not of an application
 * that introduces itself, whose address anyone knows: its answer is the one
 * a wrong code has, so that nobody learns which are in use here.
 */
async function authenticClient(
  db: Database,
  input: { clientId: string; clientSecret: string },
): Promise<OauthClient> {
  const client = await findLiveOauthClient(db, input.clientId);
  if (
    client === null &&
    applicationHost(input.clientId) !== null &&
    input.clientSecret === ""
  ) {
    throw new AppError("invalid_input");
  }
  const proved =
    client !== null &&
    (client.secretHash === null
      ? input.clientSecret === ""
      : await verifyPassword(client.secretHash, input.clientSecret));
  if (!proved) throw new AppError("invalid_input", CLIENT_REFUSED);
  return client;
}

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
};

/**
 * An access token and the refresh token that renews it, in the caller's
 * transaction: with what they replace, or not at all. The grant's id goes
 * with them, for the code that gave it to name.
 */
async function issueTokens(
  tx: Tx,
  client: OauthClient,
  grant: {
    userId: string;
    baseIds: string[] | null;
    readOnly: boolean;
    allowDelete: boolean;
  },
  made: { days: number; detail: "oauth_grant" | "oauth_refresh" },
): Promise<{ accessId: string; tokens: TokenResponse }> {
  const { days } = made;
  const access = await insertApiToken(
    tx,
    grant.userId,
    `OAuth: ${client.name}`,
    {
      baseIds: grant.baseIds ?? undefined,
      readOnly: grant.readOnly,
      allowDelete: grant.allowDelete,
      days,
      oauthClientId: client.id,
      detail: made.detail,
    },
  );
  const refresh = `tdbr_${randomBytes(32).toString("base64url")}`;
  await tx
    .insertInto("oauthRefreshTokens")
    .values({
      tokenHash: sha256Hex(refresh),
      clientId: client.id,
      userId: grant.userId,
      accessId: access.id,
      expiresAt: new Date(Date.now() + REFRESH_DAYS * 86_400_000),
    })
    .execute();
  return {
    accessId: access.id,
    tokens: {
      access_token: access.token,
      token_type: "Bearer",
      expires_in: days * 86_400,
      refresh_token: refresh,
    },
  };
}

/**
 * A code or a refresh token given once more than it works (RFC 6749,
 * section 4.1.2; RFC 9700, section 4.14.2): one of those who hold it is
 * not the application, and nothing tells which. The grant it gave ends,
 * its renewals with it, and the person's sign-in trail says why: the
 * application asks the person again.
 */
async function endReplayedGrant(
  db: Database,
  accessId: string | null | undefined,
): Promise<void> {
  if (!accessId) return;
  const grant = await db
    .selectFrom("delegatedAccesses as a")
    .select(["a.id", "a.authorId"])
    .where("a.id", "=", accessId)
    .where(liveAccess)
    .executeTakeFirst();
  if (!grant) return;
  await withAudit(
    db,
    { userId: grant.authorId, source: "oauth" },
    async (tx) => {
      const ended = await revokeAccesses(tx, (query) =>
        query.where("id", "=", grant.id),
      );
      if (ended.length === 0) return;
      await recordAuthEvent(tx, {
        action: "tokens_revoked",
        userId: grant.authorId,
        detail: "oauth_replay",
      });
    },
  );
}

/** Exchanges a code for an access token and a refresh token. */
export async function exchangeAuthorizationCode(
  db: Database,
  input: {
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
    codeVerifier: string;
  },
): Promise<TokenResponse> {
  const client = await authenticClient(db, input);
  const row = await db
    .selectFrom("oauthAuthorizationCodes")
    .selectAll()
    .where("codeHash", "=", sha256Hex(input.code))
    .where("clientId", "=", client.id)
    .executeTakeFirst();
  if (!row) throw new AppError("invalid_input");
  if (row.usedAt) {
    await endReplayedGrant(db, row.accessId);
    throw new AppError("invalid_input");
  }
  if (
    row.expiresAt.getTime() <= Date.now() ||
    row.redirectUri !== input.redirectUri ||
    !verifyPkce(input.codeVerifier, row.codeChallenge)
  ) {
    throw new AppError("invalid_input");
  }
  const days = tokenDays(undefined, await readGateSettings(db));
  // The code is taken and its tokens made together: of two exchanges sent
  // at once one takes it, and a failure leaves it to be tried again. The
  // grant is the person's, and is on the change trail as theirs.
  const issued = await withAudit(
    db,
    { userId: row.userId, source: "oauth" },
    async (tx) => {
      if (!(await holdLiveClient(tx, client.id))) {
        throw new AppError("invalid_input");
      }
      const taken = await tx
        .updateTable("oauthAuthorizationCodes")
        .set({ usedAt: new Date() })
        .where("id", "=", row.id)
        .where("usedAt", "is", null)
        .returning("id")
        .executeTakeFirst();
      if (!taken) return null;
      const made = await issueTokens(tx, client, row, {
        days,
        detail: "oauth_grant",
      });
      await tx
        .updateTable("oauthAuthorizationCodes")
        .set({ accessId: made.accessId })
        .where("id", "=", row.id)
        .execute();
      return made.tokens;
    },
  );
  if (issued) return issued;
  // Another exchange took the code while this one read it: the code was
  // used twice all the same, and what it gave the other ends.
  const other = await db
    .selectFrom("oauthAuthorizationCodes")
    .select("accessId")
    .where("id", "=", row.id)
    .executeTakeFirst();
  await endReplayedGrant(db, other?.accessId);
  throw new AppError("invalid_input");
}

/**
 * Renews a grant: its secret and its refresh token are replaced by new
 * ones, in one transaction; the grant stays one access. A refresh token
 * works once: given again, it was taken by someone else or sent twice at
 * once, and the grant ends (`endReplayedGrant`). A grant revoked since is
 * refused. A grant lives what the instance gives a token from the
 * person's consent, its renewals with it: a renewal ends there, and none
 * is given past it, since no request would take its token.
 */
export async function refreshAccessToken(
  db: Database,
  input: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
  },
): Promise<TokenResponse> {
  const client = await authenticClient(db, input);
  const policy = await readGateSettings(db);
  const days = tokenDays(undefined, policy);
  const tokenHash = sha256Hex(input.refreshToken);
  const renewal = await db.transaction().execute(async (tx) => {
    const now = Date.now();
    const taken = await tx
      .updateTable("oauthRefreshTokens")
      .set({ revokedAt: new Date() })
      .where("tokenHash", "=", tokenHash)
      .where("clientId", "=", client.id)
      .where("revokedAt", "is", null)
      .where("expiresAt", ">", new Date())
      .returning(["userId", "accessId"])
      .executeTakeFirst();
    if (!taken) return null;
    // Neither a new secret nor its end is a change of what was granted:
    // the change trail does not follow a renewal.
    const access = `tdb_${randomBytes(32).toString("base64url")}`;
    const longest = policy.tokenMaxDays * 86_400_000;
    const renewed = await tx
      .updateTable("delegatedAccesses as a")
      .set({
        secretHash: hashSecret(access),
        endsAt: sql<Date>`least(${new Date(now + days * 86_400_000)}, a.created_at + ${longest} * interval '1 millisecond')`,
      })
      .where("a.id", "=", taken.accessId)
      .where("a.clientId", "=", client.id)
      .where("a.revokedAt", "is", null)
      .where("a.createdAt", ">", new Date(now - longest))
      .returning(["a.id", "a.endsAt"])
      .executeTakeFirst();
    if (!renewed?.endsAt) throw new AppError("invalid_input");
    const refresh = `tdbr_${randomBytes(32).toString("base64url")}`;
    await tx
      .insertInto("oauthRefreshTokens")
      .values({
        tokenHash: sha256Hex(refresh),
        clientId: client.id,
        userId: taken.userId,
        accessId: renewed.id,
        expiresAt: new Date(Date.now() + REFRESH_DAYS * 86_400_000),
      })
      .execute();
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: Math.floor((renewed.endsAt.getTime() - now) / 1_000),
      refresh_token: refresh,
    } satisfies TokenResponse;
  });
  if (renewal) return renewal;
  // Unknown, past its time, or used already: a token used already is kept
  // while its grant lives (`purgeOauthGrants`), so that this is seen.
  const used = await db
    .selectFrom("oauthRefreshTokens")
    .select("accessId")
    .where("tokenHash", "=", tokenHash)
    .where("clientId", "=", client.id)
    .where("revokedAt", "is not", null)
    .executeTakeFirst();
  await endReplayedGrant(db, used?.accessId);
  throw new AppError("invalid_input");
}

/**
 * Ends a grant of this client from either of its tokens (RFC 7009): a
 * client may hold only its access token when it signs someone out. The
 * grant stays, revoked, with its refresh tokens.
 */
export async function revokeGrantToken(
  db: Database,
  input: {
    clientId: string;
    clientSecret: string;
    token: string;
  },
): Promise<void> {
  const client = await authenticClient(db, input);
  const grant = await db
    .selectFrom("delegatedAccesses as a")
    .select(["a.id", "a.authorId"])
    .where("a.clientId", "=", client.id)
    .where(liveAccess)
    .where((eb) =>
      eb.or([
        eb("a.secretHash", "=", hashSecret(input.token)),
        eb("a.id", "in", (inner) =>
          inner
            .selectFrom("oauthRefreshTokens")
            .select("accessId")
            .where("tokenHash", "=", sha256Hex(input.token))
            .where("clientId", "=", client.id),
        ),
      ]),
    )
    .executeTakeFirst();
  // RFC 7009: an unknown token is answered alike.
  if (!grant) return;
  await withAudit(db, { userId: grant.authorId, source: "oauth" }, (tx) =>
    revokeAccesses(tx, (query) => query.where("id", "=", grant.id)),
  );
}

/**
 * Codes past their time, refresh tokens past theirs, and those of a grant
 * that ended: each is refused wherever it is read, and the hourly purge
 * deletes the rows, so that a table of secrets' hashes does not grow with
 * every grant. A code used, and a refresh token replaced, stay until then:
 * given again, each ends the grant it gave (`endReplayedGrant`).
 */
export async function purgeOauthGrants(db: Database): Promise<void> {
  const now = new Date();
  await db
    .deleteFrom("oauthAuthorizationCodes")
    .where("expiresAt", "<", now)
    .execute();
  await db
    .deleteFrom("oauthRefreshTokens")
    .where((eb) =>
      eb.or([
        eb("expiresAt", "<", now),
        eb.not(
          eb.exists(
            eb
              .selectFrom("delegatedAccesses as a")
              .select("a.id")
              .whereRef("a.id", "=", "oauthRefreshTokens.accessId")
              .where(liveAccess),
          ),
        ),
      ]),
    )
    .execute();
}
