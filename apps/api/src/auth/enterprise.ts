import { holdsAnyInstanceRole, isAdminOf } from "./instance-roles.js";
import { oidcFetch } from "../integrations/oidc.js";
import { declaredRoute } from "../access/routes.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createRemoteJWKSet, customFetch, type JWTVerifyGetKey } from "jose";
import * as oidc from "openid-client";
import { factorMethods } from "./access.js";
import { recordAuthEvent } from "./auth-events.js";
import { MFA_COOKIE, createLoginChallenge } from "./challenge.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import {
  endProviderSessions,
  hashProviderSession,
  spendLogoutToken,
  verifyLogoutToken,
} from "./oidc-logout.js";
import {
  oidcAnnouncesOneFactor,
  samlAddresses,
  samlAnnouncesOneFactor,
  samlDisplayName,
  samlRecipientHolds,
  samlSaid,
  samlSessionEnd,
} from "./saml-assertion.js";
import {
  SESSION_COOKIE,
  SSO_AGAIN_COOKIE,
  createSession,
  hashSessionToken,
  isSessionToken,
  revokeSessionHashed,
  sessionCookieOptions,
  ssoAgainOptions,
  type SignOn,
} from "./session.js";
import { samlRequestCache } from "./saml-cache.js";
import { oidcAnswered, oidcFailure, samlFailure } from "./sign-on-refusal.js";
import { sendSecurityNotice } from "./security-mail.js";
import { stableNameId, userForIdentity } from "./sso.js";
import { isUniqueViolation } from "../data/schema-ops.js";
import type { Env } from "../env.js";
import { resolveOidc, type OidcConfig } from "../integrations/oidc.js";
import {
  resolveSaml,
  samlCertificates,
  type SamlConfig,
} from "../integrations/saml.js";
import { GITHUB, resolveGithub } from "../integrations/github.js";
import { liveProviders } from "../integrations/sign-on.js";
import { githubAuthorizeUrl, githubPerson } from "./github.js";
import type { SignOnProvider } from "./sign-on-provider.js";
import { assertSignInAddressAllowed } from "./sign-in-allowlist.js";
import { readSettings } from "../settings.js";
import {
  AppError,
  ceilingOf,
  ownValue,
  returnPath,
  signInPage,
  signOnRefusal,
} from "@tableurdb/core";
import { signOnAttributes } from "../data/person-attributes.js";
import { logFault } from "../http.js";
import { ssoUnavailableCounted } from "../observability.js";

type Deps = {
  env: Env;
  db: Database;
  /** Ends the live connections of a session that ended. */
  closeSession?: (tokenHash: string) => void;
  /** Tests only: a fake identity provider, reached over plain HTTP. */
  oidcTesting?: { fetch: oidc.CustomFetch };
  /** Tests only: what GitHub answers. */
  githubTesting?: { fetch: typeof fetch };
};

/** How long a sign-in started at the provider may take to come back. */
const STATE_TTL_MS = ceilingOf("protocol.sign_on_state_ms");

/**
 * The browser that starts a single sign-on gets a random value of its own,
 * and the state of the sign-in keeps its hash: the provider's answer is
 * taken only from a browser that shows it. Without it, an answer the
 * provider gave one browser would sign another in, to the account of the
 * first. One cookie per provider: SAML returns by a cross-site POST, which
 * carries only a cookie marked `SameSite=None`; the others by a top-level
 * GET.
 */
export const SSO_BROWSER_COOKIES = {
  oidc: "__Host-tableurdb_sso_oidc",
  saml: "__Host-tableurdb_sso_saml",
  github: "__Host-tableurdb_sso_github",
} as const satisfies Record<SignOnProvider, string>;
const BROWSER_VALUE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Set while a SAML sign-in this instance did not ask for is asked again:
 * a provider whose answer to that still names no request is not asked a
 * third time.
 */
export const SAML_UNASKED_COOKIE = "__Host-tableurdb_sso_unasked";
const SAML_UNASKED_AGE_S = ceilingOf("protocol.sign_on_unasked_seconds");

function unaskedOptions(maxAge: number) {
  return {
    httpOnly: true as const,
    secure: true as const,
    // The provider posts its answer from its own site.
    sameSite: "none" as const,
    path: "/",
    maxAge,
  };
}

/**
 * The browser's value, kept if it has one: two sign-ins started in two
 * tabs both come back.
 */
function browserValue(
  request: FastifyRequest,
  reply: FastifyReply,
  kind: SignOnProvider,
): string {
  const name = SSO_BROWSER_COOKIES[kind];
  const held = request.cookies[name];
  const value =
    held && BROWSER_VALUE.test(held)
      ? held
      : randomBytes(32).toString("base64url");
  reply.setCookie(name, value, {
    httpOnly: true,
    secure: true,
    sameSite: kind === "saml" ? "none" : "lax",
    path: "/",
    maxAge: STATE_TTL_MS / 1000,
  });
  return value;
}

function sameBrowser(expected: unknown, shown: string | undefined): boolean {
  if (typeof expected !== "string" || !shown || !BROWSER_VALUE.test(shown)) {
    return false;
  }
  const given = Buffer.from(hashSessionToken(shown));
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** The page a person was going to when they chose to sign on (`next`). */
function wantedPage(request: FastifyRequest): string {
  return returnPath((request.query as { next?: unknown }).next);
}

/** The session a browser shows, by its token's hash; null for none. */
function shownSession(request: FastifyRequest): string | null {
  const token = request.cookies[SESSION_COOKIE];
  return isSessionToken(token) ? hashSessionToken(token) : null;
}

/**
 * Keeps a sign-in under way: its secrets, the browser that starts it, the
 * session open there and the page the person was going to, sealed under the
 * state the provider brings back.
 */
async function saveState(
  { db, env }: Deps,
  kind: SignOnProvider,
  { request, reply }: { request: FastifyRequest; reply: FastifyReply },
  secrets: { verifier: string; nonce: string },
): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  const sealed = encryptSecret(
    JSON.stringify({
      ...secrets,
      browser: hashSessionToken(browserValue(request, reply, kind)),
      session: shownSession(request),
      next: wantedPage(request),
    }),
    env.AUTH_ENCRYPTION_KEY,
    "sso-state",
  );
  await db
    .insertInto("oauthStates")
    .values({
      stateHash: hashSessionToken(state),
      kind,
      verifierCiphertext: sealed.ciphertext,
      verifierNonce: sealed.nonce,
      expiresAt: new Date(Date.now() + STATE_TTL_MS),
    })
    .execute();
  return state;
}

/**
 * Takes the state of a sign-in, once, for the browser that started it. A
 * state from another browser is spent all the same: it cannot be tried
 * again from the right one by whoever holds it.
 */
async function takeState(
  { db, env }: Deps,
  kind: SignOnProvider,
  state: string,
  request: FastifyRequest,
): Promise<{ verifier: string; nonce: string } & Trip> {
  // One statement takes the state: it is used once, even under a race.
  const row = await db
    .deleteFrom("oauthStates")
    .where("stateHash", "=", hashSessionToken(state))
    .where("kind", "=", kind)
    .where("expiresAt", ">", new Date())
    .returningAll()
    .executeTakeFirst();
  if (!row) {
    throw new AppError("challenge_expired");
  }
  const parsed = JSON.parse(
    decryptSecret(
      row.verifierCiphertext,
      row.verifierNonce,
      env.AUTH_ENCRYPTION_KEY,
      "sso-state",
    ),
  ) as {
    verifier?: unknown;
    nonce?: unknown;
    browser?: unknown;
    session?: unknown;
    next?: unknown;
  };
  if (
    typeof parsed.verifier !== "string" ||
    typeof parsed.nonce !== "string" ||
    !sameBrowser(parsed.browser, request.cookies[SSO_BROWSER_COOKIES[kind]])
  ) {
    throw new AppError("challenge_expired");
  }
  return {
    verifier: parsed.verifier,
    nonce: parsed.nonce,
    next: returnPath(parsed.next),
    session: typeof parsed.session === "string" ? parsed.session : null,
  };
}

/**
 * Where a sign-on under way leads, and the session its browser showed when
 * it started: known once its state is taken.
 */
type Trip = { next: string; session: string | null };

/**
 * What a provider brings back in the browser's address: its code, and the
 * state of the sign-in it answers, spent. A refusal spends it too, for the
 * page the person was going to; one that brings no state this browser
 * started leads home.
 */
async function answerBrought(
  deps: Deps,
  kind: SignOnProvider,
  request: FastifyRequest,
  trip: Trip,
): Promise<{ code: string; state: string; verifier: string; nonce: string }> {
  const { code, state, error } = request.query as {
    code?: unknown;
    state?: unknown;
    error?: unknown;
  };
  const take = async (held: string) => {
    const taken = await takeState(deps, kind, held, request);
    const { next, session, ...secrets } = taken;
    trip.next = next;
    trip.session = session;
    return secrets;
  };
  if (typeof error === "string") {
    if (typeof state === "string") {
      await take(state).catch((cause: unknown) => {
        if (!(cause instanceof AppError)) throw cause;
      });
    }
    throw oidcAnswered(error);
  }
  if (typeof code !== "string" || typeof state !== "string") {
    throw new AppError("challenge_expired");
  }
  return { code, state, ...(await take(state)) };
}

function samlClient(deps: Deps, config: SamlConfig, forceAuthn = false): SAML {
  return new SAML({
    entryPoint: config.SAML_ENTRY_POINT,
    issuer: config.SAML_ISSUER,
    idpCert: samlCertificates(config.SAML_CERT),
    forceAuthn,
    callbackUrl: config.SAML_CALLBACK_URL,
    // Each assertion is signed, or the response around it is: either is
    // what the Web Browser SSO profile asks, and what providers send by
    // default (ADR 0194). The library refuses a response with neither, a
    // second assertion, and an assertion outside what was signed.
    wantAssertionsSigned: false,
    wantAuthnResponseSigned: false,
    audience: config.SAML_ISSUER,
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: 10 * 60 * 1000,
    cacheProvider: samlRequestCache(deps.db, deps.env.AUTH_ENCRYPTION_KEY),
  });
}

/**
 * One assertion, once: its id is kept for a day, longer than any assertion
 * is valid, and a second response carrying it is refused. The id is read
 * from the assertion whose signature was checked, never from the text the
 * browser posted.
 */
async function spendSamlAssertion(
  deps: Deps,
  profile: { getAssertion?: () => Record<string, unknown> },
): Promise<void> {
  const assertionId = samlAssertionId(profile.getAssertion?.());
  if (!assertionId) throw new AppError("invalid_credentials");
  const sealed = encryptSecret(
    "seen",
    deps.env.AUTH_ENCRYPTION_KEY,
    "sso-state",
  );
  try {
    await deps.db
      .insertInto("oauthStates")
      .values({
        stateHash: hashSessionToken(`saml-assertion:${assertionId}`),
        kind: "saml-assertion",
        verifierCiphertext: sealed.ciphertext,
        verifierNonce: sealed.nonce,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      })
      .execute();
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("invalid_credentials");
    throw error;
  }
}

/** The `ID` attribute of a parsed `<Assertion>`, whatever its prefix. */
export function samlAssertionId(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== "object") return null;
  const assertion: unknown = Object.values(parsed)[0];
  if (!assertion || typeof assertion !== "object" || !("$" in assertion)) {
    return null;
  }
  const attributes = assertion.$;
  if (!attributes || typeof attributes !== "object" || !("ID" in attributes)) {
    return null;
  }
  return typeof attributes.ID === "string" && attributes.ID.length > 0
    ? attributes.ID
    : null;
}

/** The OpenID client's calls, through the outbound service (ADR 0135). */
function providerFetch(reach: typeof fetch): oidc.CustomFetch {
  return (url, options) =>
    reach(url, {
      ...options,
      // A copy that owns its buffer, as every fetch's typing accepts.
      body:
        options.body instanceof Uint8Array
          ? new Uint8Array(options.body)
          : options.body,
    });
}

const DISCOVERY_TTL_MS = ceilingOf("protocol.provider_discovery_ms");
let discovered:
  | {
      at: number;
      for: OidcConfig;
      config: oidc.Configuration;
      keys: JWTVerifyGetKey;
    }
  | undefined;

/**
 * The provider's configuration, discovered once an hour, and again as
 * soon as the issuer, the client, or its secret changes: each process
 * compares what it holds with what is configured now. openid-client
 * checks that the metadata names the configured issuer, then validates
 * every response: state, nonce, PKCE, audience, and expiry. The signature
 * of an ID token is checked too, against the keys the provider publishes:
 * keys it cannot fetch are a refused sign-in.
 */
async function oidcDiscovered(
  deps: Deps,
  env: OidcConfig,
): Promise<{ config: oidc.Configuration; keys: JWTVerifyGetKey }> {
  if (
    discovered &&
    discovered.for.OIDC_ISSUER === env.OIDC_ISSUER &&
    discovered.for.OIDC_CLIENT_ID === env.OIDC_CLIENT_ID &&
    discovered.for.OIDC_CLIENT_SECRET === env.OIDC_CLIENT_SECRET &&
    discovered.for.OIDC_TLS_CA === env.OIDC_TLS_CA &&
    Date.now() - discovered.at < DISCOVERY_TTL_MS
  ) {
    return discovered;
  }
  const testing = deps.oidcTesting;
  const reach = oidcFetch(env.OIDC_TLS_CA);
  const config = await oidc.discovery(
    new URL(env.OIDC_ISSUER),
    env.OIDC_CLIENT_ID,
    env.OIDC_CLIENT_SECRET,
    undefined,
    {
      timeout: 5,
      ...(testing
        ? {
            [oidc.customFetch]: testing.fetch,
            // Tests reach a fake provider over HTTP; production never sets
            // `oidcTesting`, so HTTPS stays required there.
            // eslint-disable-next-line @typescript-eslint/no-deprecated
            execute: [oidc.allowInsecureRequests],
          }
        : { [oidc.customFetch]: providerFetch(reach) }),
    },
  );
  // Every later call (the code's exchange, the user's claims) too.
  config[oidc.customFetch] = testing ? testing.fetch : providerFetch(reach);
  oidc.enableNonRepudiationChecks(config);
  const jwksUri = config.serverMetadata().jwks_uri;
  if (!jwksUri || (!testing && !jwksUri.startsWith("https://"))) {
    throw new AppError("sso_answer_invalid");
  }
  const keys = createRemoteJWKSet(new URL(jwksUri), {
    timeoutDuration: 5_000,
    [customFetch]: testing ? (testing.fetch as unknown as typeof fetch) : reach,
  });
  discovered = { at: Date.now(), for: env, config, keys };
  return discovered;
}

async function oidcConfig(
  deps: Deps,
  env: OidcConfig,
): Promise<oidc.Configuration> {
  try {
    return (await oidcDiscovered(deps, env)).config;
  } catch (error) {
    throw oidcFailure(error);
  }
}

async function signedIn(
  db: Database,
  request: FastifyRequest,
  userId: string,
  method: SignOnProvider,
): Promise<void> {
  await recordAuthEvent(db, {
    action: "login_success",
    userId,
    method,
    ip: request.ip,
  });
}

/** What a provider vouched for, past the account it names. */
type Vouched = SignOn & {
  /** The provider said one factor was asked. */
  oneFactor: boolean;
  /** Reached by its address: the account's own factor comes first. */
  proofFirst: boolean;
  /**
   * What the provider sent under a name, a claim or an assertion's
   * attribute; null for a provider that says nothing of a person (GitHub).
   */
  said: ((claim: string) => unknown) | null;
};

/**
 * Ends the session the browser had, as a sign-in with a password does, and
 * says whether it had one. Back from the provider's site a browser does not
 * send its session (`SameSite=Strict`): the one it showed at the start is
 * ended too.
 */
async function endReplaced(
  db: Database,
  request: FastifyRequest,
  trip: Trip,
): Promise<boolean> {
  const held = [trip.session, shownSession(request)].filter(
    (hash) => hash !== null,
  );
  for (const hash of held) await revokeSessionHashed(db, hash);
  return held.length > 0;
}

/**
 * After the identity provider vouched for the person: a session, or first
 * TableurDB's own second step, when the policy asks for it (ADR 0043), when
 * the person is an administrator, when the provider itself says it asked a
 * single factor, for an account that has one here, or when the address alone
 * reached that account. Returns where the browser goes.
 */
async function finishSignIn(
  deps: Deps,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  vouched: Vouched,
  trip: Trip,
): Promise<string> {
  const { oneFactor, proofFirst, said, ...signOn } = vouched;
  const policy = await readSettings(deps.db);
  assertSignInAddressAllowed(policy.signInAllowlist, request.ip);
  const account = await deps.db
    .selectFrom("users")
    .select([
      "disabledAt",
      isAdminOf("users.id").as("isAdmin"),
      holdsAnyInstanceRole("users.id").as("administration"),
    ])
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!account || account.disabledAt) throw new AppError("account_disabled");
  if (!account.isAdmin && policy.maintenance) {
    throw new AppError("instance_maintenance");
  }
  reply.setCookie(SSO_AGAIN_COOKIE, "", ssoAgainOptions(0));
  // What the provider says of the person, for the attributes bound to a
  // claim (ADR 0234): once it is known to speak of this account, so not
  // while its address alone reached it.
  if (said && !proofFirst) {
    const changed = await signOnAttributes(deps.db, userId, said);
    if (changed > 0) {
      request.log.info(
        { target: userId, attributes: changed },
        "person attributes set by sign-in",
      );
    }
  }
  if (
    proofFirst ||
    ((policy.ssoMfa === "local" || account.administration || oneFactor) &&
      (await factorMethods(deps.db, userId)).length > 0)
  ) {
    const challenge = await createLoginChallenge(deps.db, userId, signOn);
    reply.setCookie(
      MFA_COOKIE,
      challenge.token,
      sessionCookieOptions(challenge.expiresAt),
    );
    if (await endReplaced(deps.db, request, trip)) {
      reply.setCookie(SESSION_COOKIE, "", sessionCookieOptions(new Date(0)));
    }
    return signInPage({ mfa: 1 }, trip.next);
  }
  const session = await createSession(deps.db, userId, signOn);
  await endReplaced(deps.db, request, trip);
  reply.setCookie(
    SESSION_COOKIE,
    session.token,
    sessionCookieOptions(session.expiresAt),
  );
  await signedIn(deps.db, request, userId, signOn.provider);
  return trip.next;
}

/** The person hears of a new way into an account that already existed. */
function tellOfBinding(deps: Deps, request: FastifyRequest) {
  return (userId: string) => {
    void sendSecurityNotice(
      { db: deps.db, env: deps.env, log: request.log },
      userId,
      { kind: "sso_linked" },
    );
  };
}

/**
 * A sign-on that failed: the trail keeps why, without the provider's
 * account, as it may be anyone, and the browser goes back to the sign-in
 * page, which says the same.
 */
async function signInRefused(
  db: Database,
  request: FastifyRequest,
  method: SignOnProvider,
  error: unknown,
  page: string,
): Promise<string> {
  request.log.warn({ err: error }, "authentication failed");
  const refusal = signOnRefusal(error);
  if (refusal === "sso_unavailable") ssoUnavailableCounted();
  try {
    await recordAuthEvent(db, {
      action: "login_failure",
      method,
      detail: refusal,
      ip: request.ip,
    });
  } catch (cause) {
    logFault(request, cause, "sign-in trail write failed");
  }
  return signInPage({ refused: refusal }, page);
}

/**
 * Where a sign-on ends, whichever the provider: `reach` checks its answer
 * and says whom it names, and the browser goes back to the app, signed in or
 * told why not.
 */
async function endSignOn(
  deps: Deps,
  kind: SignOnProvider,
  { request, reply }: { request: FastifyRequest; reply: FastifyReply },
  reach: (trip: Trip) => Promise<{ userId: string } & Vouched>,
) {
  const trip: Trip = { next: "/", session: null };
  let to: string;
  try {
    const { userId, ...vouched } = await reach(trip);
    to = await finishSignIn(deps, request, reply, userId, vouched, trip);
  } catch (error) {
    to = await signInRefused(deps.db, request, kind, error, trip.next);
  }
  return reply.redirect(to);
}

export function registerEnterpriseAuth(app: FastifyInstance, deps: Deps): void {
  app.get(
    "/auth/oidc/start",
    declaredRoute({ exception: "provider" }),
    async (request, reply) => {
      const { config: oidcEnv } = await resolveOidc(deps.db, deps.env);
      if (!oidcEnv) {
        return reply.code(404).send({ error: "Not found" });
      }
      let config: oidc.Configuration;
      try {
        config = await oidcConfig(deps, oidcEnv);
      } catch (error) {
        // A person's browser is waiting: told on a page, never as JSON.
        return reply.redirect(
          await signInRefused(
            deps.db,
            request,
            "oidc",
            error,
            wantedPage(request),
          ),
        );
      }
      const verifier = oidc.randomPKCECodeVerifier();
      const nonce = oidc.randomNonce();
      const state = await saveState(
        deps,
        "oidc",
        { request, reply },
        { verifier, nonce },
      );
      const authorize = oidc.buildAuthorizationUrl(config, {
        redirect_uri: oidcEnv.OIDC_REDIRECT_URL,
        scope: "openid email profile",
        state,
        nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: "S256",
        ...(request.cookies[SSO_AGAIN_COOKIE] ? { prompt: "login" } : {}),
      });
      return reply.redirect(authorize.href);
    },
  );

  app.get(
    "/auth/oidc/callback",
    declaredRoute({ exception: "provider" }),
    async (request, reply) => {
      const { config: oidcEnv } = await resolveOidc(deps.db, deps.env);
      if (!oidcEnv) {
        return reply.code(404).send({ error: "Not found" });
      }
      return endSignOn(deps, "oidc", { request, reply }, async (trip) => {
        const brought = await answerBrought(deps, "oidc", request, trip);
        const config = await oidcConfig(deps, oidcEnv);
        // The callback as the provider called it: the registered redirect URL
        // with the query it appended (code, state, and maybe iss).
        const current = new URL(oidcEnv.OIDC_REDIRECT_URL);
        const raw = request.raw.url ?? "";
        current.search = raw.includes("?") ? raw.slice(raw.indexOf("?")) : "";
        const tokens = await oidc
          .authorizationCodeGrant(config, current, {
            pkceCodeVerifier: brought.verifier,
            expectedNonce: brought.nonce,
            expectedState: brought.state,
            idTokenExpected: true,
          })
          .catch((error: unknown) => {
            throw oidcFailure(error);
          });
        const claims = tokens.claims();
        if (!claims) throw new AppError("sso_answer_invalid");
        const email = typeof claims.email === "string" ? claims.email : null;
        // The subject finds a bound account, whatever the address says. A
        // first binding reads the address, proved by a boolean `true`, or
        // by the administrator's choice where the provider says nothing
        // (ADR 0164): what it does say stands.
        const reached = await userForIdentity(
          deps.db,
          { provider: "oidc", issuer: claims.iss, subject: claims.sub },
          email === null ? [] : [email],
          typeof claims.name === "string" ? claims.name : (email ?? ""),
          deps.env.ADMIN_EMAILS,
          {
            proved:
              claims.email_verified === true ||
              (claims.email_verified === undefined &&
                oidcEnv.OIDC_TRUST_ADDRESSES),
            live: await liveProviders(deps.db, deps.env),
            onBound: tellOfBinding(deps, request),
          },
        );
        return {
          ...reached,
          provider: "oidc",
          sidHash:
            typeof claims.sid === "string"
              ? hashProviderSession(claims.iss, claims.sid)
              : null,
          oneFactor: oidcAnnouncesOneFactor(claims),
          said: (name) => ownValue(claims, name),
        };
      });
    },
  );

  // The provider, not a browser: it is told plainly whether this counted.
  app.post(
    "/auth/oidc/backchannel-logout",
    declaredRoute({ exception: "provider" }),
    async (request, reply) => {
      const { config: oidcEnv } = await resolveOidc(deps.db, deps.env);
      if (!oidcEnv) {
        return reply.code(404).send({ error: "Not found" });
      }
      void reply.header("cache-control", "no-store");
      try {
        const { keys } = await oidcDiscovered(deps, oidcEnv);
        const body = request.body as { logout_token?: unknown } | null;
        const claims = await verifyLogoutToken(body?.logout_token, {
          issuer: oidcEnv.OIDC_ISSUER,
          clientId: oidcEnv.OIDC_CLIENT_ID,
          keys,
        });
        await spendLogoutToken(
          deps.db,
          deps.env.AUTH_ENCRYPTION_KEY,
          oidcEnv.OIDC_ISSUER,
          claims.jti,
        );
        const ended = await endProviderSessions(deps.db, {
          issuer: oidcEnv.OIDC_ISSUER,
          ...(claims.subject ? { subject: claims.subject } : {}),
          ...(claims.sid ? { sid: claims.sid } : {}),
        });
        for (const tokenHash of ended) deps.closeSession?.(tokenHash);
        return await reply.code(200).send({ ok: true });
      } catch (error) {
        request.log.warn({ err: error }, "provider sign-out refused");
        return reply.code(400).send({ error: "invalid_request" });
      }
    },
  );

  app.get(
    "/auth/saml/start",
    declaredRoute({ exception: "provider" }),
    async (request, reply) => {
      const { config: samlEnv } = await resolveSaml(deps.db, deps.env);
      if (!samlEnv) {
        return reply.code(404).send({ error: "Not found" });
      }
      const state = await saveState(
        deps,
        "saml",
        { request, reply },
        {
          verifier: randomBytes(16).toString("base64url"),
          nonce: randomBytes(16).toString("base64url"),
        },
      );
      const url = await samlClient(
        deps,
        samlEnv,
        Boolean(request.cookies[SSO_AGAIN_COOKIE]),
      ).getAuthorizeUrlAsync(state, undefined, {});
      return reply.redirect(url);
    },
  );

  app.post(
    "/auth/saml/acs",
    declaredRoute({ exception: "provider" }),
    async (request, reply) => {
      const { config: samlEnv } = await resolveSaml(deps.db, deps.env);
      if (!samlEnv) {
        return reply.code(404).send({ error: "Not found" });
      }
      const body = request.body as {
        SAMLResponse?: unknown;
        RelayState?: unknown;
      } | null;
      // Opened from the organization's own page of applications: the
      // response answers no request, so nothing in it is read. The sign-in
      // is asked from here instead, and the provider, where the person is
      // signed in, answers at once (ADR 0204).
      const unasked =
        typeof body?.SAMLResponse === "string" &&
        !(
          typeof body.RelayState === "string" &&
          BROWSER_VALUE.test(body.RelayState)
        );
      if (request.cookies[SAML_UNASKED_COOKIE] !== undefined) {
        reply.setCookie(SAML_UNASKED_COOKIE, "", unaskedOptions(0));
      } else if (unasked) {
        reply.setCookie(
          SAML_UNASKED_COOKIE,
          "1",
          unaskedOptions(SAML_UNASKED_AGE_S),
        );
        return reply.redirect("/auth/saml/start", 303);
      }
      return endSignOn(deps, "saml", { request, reply }, async (trip) => {
        if (
          typeof body?.SAMLResponse !== "string" ||
          typeof body.RelayState !== "string"
        ) {
          throw new AppError("challenge_expired");
        }
        const { next, session } = await takeState(
          deps,
          "saml",
          body.RelayState,
          request,
        );
        trip.next = next;
        trip.session = session;
        const { profile } = await samlClient(deps, samlEnv)
          .validatePostResponseAsync({ SAMLResponse: body.SAMLResponse })
          .catch((error: unknown) => {
            throw samlFailure(error);
          });
        if (!profile) throw new AppError("sso_answer_invalid");
        const assertion = profile.getAssertion?.();
        if (!samlRecipientHolds(assertion, samlEnv.SAML_CALLBACK_URL)) {
          throw new AppError("sso_answer_invalid");
        }
        const mustEndAt = samlSessionEnd(assertion);
        const addresses = samlAddresses(profile);
        await spendSamlAssertion(deps, profile);
        // A persistent NameID binds the account, and finds it from then on;
        // a transient or address-shaped one says nothing lasting. An
        // assertion does not say its address was verified: it makes or
        // reaches an account only when an administrator says this provider
        // verifies addresses (ADRs 0111, 0164).
        const reached = await userForIdentity(
          deps.db,
          {
            provider: "saml",
            issuer: profile.issuer,
            subject: stableNameId(profile.nameID, profile.nameIDFormat),
          },
          addresses,
          samlDisplayName(profile) ?? addresses[0] ?? "",
          deps.env.ADMIN_EMAILS,
          {
            proved: samlEnv.SAML_TRUST_ADDRESSES,
            live: await liveProviders(deps.db, deps.env),
            onBound: tellOfBinding(deps, request),
          },
        );
        return {
          ...reached,
          provider: "saml",
          mustEndAt,
          oneFactor: samlAnnouncesOneFactor(assertion),
          said: (name) => samlSaid(profile, name),
        };
      });
    },
  );

  app.get(
    "/auth/github/start",
    declaredRoute({ exception: "provider" }),
    async (request, reply) => {
      const config = await resolveGithub(deps.db, deps.env);
      if (!config) {
        return reply.code(404).send({ error: "Not found" });
      }
      const verifier = oidc.randomPKCECodeVerifier();
      const state = await saveState(
        deps,
        "github",
        { request, reply },
        { verifier, nonce: oidc.randomNonce() },
      );
      return reply.redirect(
        githubAuthorizeUrl(config, {
          state,
          challenge: await oidc.calculatePKCECodeChallenge(verifier),
          again: Boolean(request.cookies[SSO_AGAIN_COOKIE]),
        }),
      );
    },
  );

  app.get(
    "/auth/github/callback",
    declaredRoute({ exception: "provider" }),
    async (request, reply) => {
      const config = await resolveGithub(deps.db, deps.env);
      if (!config) {
        return reply.code(404).send({ error: "Not found" });
      }
      return endSignOn(deps, "github", { request, reply }, async (trip) => {
        const brought = await answerBrought(deps, "github", request, trip);
        const person = await githubPerson(
          config,
          brought,
          deps.githubTesting?.fetch,
        );
        const reached = await userForIdentity(
          deps.db,
          { provider: "github", issuer: GITHUB, subject: person.subject },
          person.email === null ? [] : [person.email],
          person.name,
          deps.env.ADMIN_EMAILS,
          {
            proved: person.email !== null,
            live: await liveProviders(deps.db, deps.env),
            onBound: tellOfBinding(deps, request),
          },
        ).catch((error: unknown) => {
          // Here the person can put it right, at GitHub: said so.
          throw error instanceof AppError &&
            error.code === "sso_address_unproved"
            ? new AppError("github_address_unverified")
            : error;
        });
        return {
          ...reached,
          provider: "github",
          oneFactor: person.oneFactor,
          said: null,
        };
      });
    },
  );
}
