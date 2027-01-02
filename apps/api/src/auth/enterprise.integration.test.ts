import { giveInstanceRole } from "./instance-roles.test-helpers.js";
import { randomBytes } from "node:crypto";
import cookie from "@fastify/cookie";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { SignJWT, exportJWK, generateKeyPair, type JWK } from "jose";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { keyRing } from "./key-ring.js";
import { registry } from "../observability.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import { writeSettings } from "../settings.js";
import { registerEnterpriseAuth, SSO_BROWSER_COOKIES } from "./enterprise.js";
import { createSession, SESSION_COOKIE } from "./session.js";
import { saveTotpSecret } from "./totp.js";
import {
  accountAttributes,
  createAttribute,
  setAccountAttributes,
} from "../data/person-attributes.js";
import { generateTotpSecret } from "./totp-code.js";

const suffix = randomBytes(6).toString("hex");
const ISSUER = `http://idp-${suffix}.test`;
const CLIENT_ID = "tableurdb";
const REDIRECT = "http://localhost:4000/auth/oidc/callback";
const WEB = "http://localhost:3000";

type Claims = Record<string, unknown>;

/**
 * A minimal identity provider behind openid-client's fetch hook: discovery,
 * keys, and a token endpoint that signs the claims the test asks for.
 */
async function fakeProvider() {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  const state = {
    claims: {} as Claims,
    nonce: "",
    codes: [] as string[],
    /** What a path answers in place of the provider's own, if set. */
    instead: {} as Record<string, () => Response>,
  };
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    });
  const fetch = async (
    url: string,
    options: RequestInit,
  ): Promise<Response> => {
    const target = new URL(url);
    const instead = state.instead[target.pathname];
    if (instead) return instead();
    if (target.pathname === "/.well-known/openid-configuration") {
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (target.pathname === "/jwks") return json({ keys: [jwk] });
    if (target.pathname === "/token" && options.method === "POST") {
      const body = new URLSearchParams(options.body as URLSearchParams);
      state.codes.push(body.get("code") ?? "");
      const now = Math.floor(Date.now() / 1000);
      const idToken = await new SignJWT({
        nonce: state.nonce,
        ...state.claims,
      })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(ISSUER)
        .setAudience(CLIENT_ID)
        // The provider's own name for the person: one per address unless
        // a test says otherwise.
        .setSubject(
          typeof state.claims.sub === "string"
            ? state.claims.sub
            : `sub-${String(state.claims.email)}`,
        )
        .setIssuedAt(now)
        .setExpirationTime(now + 300)
        .sign(privateKey);
      return json({
        access_token: "at",
        token_type: "Bearer",
        expires_in: 300,
        id_token: idToken,
      });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch, state };
}

describe("OIDC sign-in through openid-client", () => {
  let database: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let provider: Awaited<ReturnType<typeof fakeProvider>>;
  const key = keyRing(randomBytes(32));

  beforeAll(async () => {
    const created = await createTestDatabase("oidc");
    database = created.db;
    close = created.close;
    // An instance that is set up: its first account, which only a token
    // of its operator makes (ADR 0080), is there before anyone signs on
    // through the provider.
    const operator = await database
      .insertInto("users")
      .values({
        email: "operator@example.org",
        displayName: "Olga Operator",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await giveInstanceRole(database, operator.id);
    provider = await fakeProvider();
    const env = {
      AUTH_ENCRYPTION_KEY: key,
      PUBLIC_URL: WEB,
      OIDC_ISSUER: ISSUER,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: "secret",
      OIDC_REDIRECT_URL: REDIRECT,
    } as unknown as Env;
    app = Fastify();
    await app.register(cookie);
    registerEnterpriseAuth(app, {
      env,
      db: database,
      oidcTesting: { fetch: provider.fetch },
    });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  const BROWSER = SSO_BROWSER_COOKIES.oidc;

  /**
   * Starts a sign-in, in a browser that already holds `browser` if given,
   * and returns the state and nonce the app sent, and the browser's value.
   */
  async function start(browser?: string, next?: string) {
    const response = await app.inject({
      method: "GET",
      url: "/auth/oidc/start",
      ...(next === undefined ? {} : { query: { next } }),
      ...(browser ? { cookies: { [BROWSER]: browser } } : {}),
    });
    expect(response.statusCode).toBe(302);
    const location = new URL(String(response.headers.location));
    expect(location.origin + location.pathname).toBe(`${ISSUER}/authorize`);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("redirect_uri")).toBe(REDIRECT);
    const held = response.cookies.find((item) => item.name === BROWSER);
    expect(held).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      path: "/",
    });
    return {
      state: location.searchParams.get("state") ?? "",
      nonce: location.searchParams.get("nonce") ?? "",
      browser: held?.value ?? "",
    };
  }

  /** The provider sends the browser back, with or without its value. */
  async function callback(input: { state: string; browser?: string }) {
    return app.inject({
      method: "GET",
      url: `/auth/oidc/callback?code=c-${randomBytes(4).toString("hex")}&state=${encodeURIComponent(input.state)}`,
      ...(input.browser ? { cookies: { [BROWSER]: input.browser } } : {}),
    });
  }

  const session = (response: { headers: Record<string, unknown> }): string => {
    const raw = response.headers["set-cookie"];
    if (Array.isArray(raw)) return raw.join(";");
    return typeof raw === "string" ? raw : "";
  };

  it("signs in a verified address and creates the account", async () => {
    const { state, nonce, browser } = await start();
    provider.state.nonce = nonce;
    provider.state.claims = {
      email: `ada-${suffix}@example.com`,
      email_verified: true,
      name: "Ada",
    };
    const response = await callback({ state, browser });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/");
    expect(session(response)).toMatch(/=/);
    const user = await database
      .selectFrom("users")
      .select("displayName as name")
      .where("email", "=", `ada-${suffix}@example.com`)
      .executeTakeFirst();
    expect(user?.name).toBe("Ada");
  });

  it("goes back to the page asked for, signed in or refused, and never elsewhere", async () => {
    const claims = { email: `ada-${suffix}@example.com`, email_verified: true };
    const page = "/t/abc?row=1&x=2";
    const signIn = async (next: string, verified = true) => {
      const { state, nonce, browser } = await start(undefined, next);
      provider.state.nonce = nonce;
      provider.state.claims = verified
        ? claims
        : { ...claims, email_verified: false, sub: `page-${suffix}` };
      return (await callback({ state, browser })).headers.location;
    };
    expect(await signIn(page)).toBe(page);
    expect(await signIn(page, false)).toBe(
      `/login?refused=sso_address_unproved&next=${encodeURIComponent(page)}`,
    );
    for (const elsewhere of ["//evil.example", "/.//evil.example", "/login"]) {
      expect(await signIn(elsewhere), elsewhere).toBe("/");
    }
    // Cancelled at the provider: the state it brings back says the page,
    // to the browser that started it alone.
    const cancelled = async (own: boolean) => {
      const { state, browser } = await start(undefined, page);
      const response = await app.inject({
        method: "GET",
        url: "/auth/oidc/callback",
        query: { error: "access_denied", state },
        ...(own ? { cookies: { [BROWSER]: browser } } : {}),
      });
      return response.headers.location;
    };
    expect(await cancelled(true)).toBe(
      `/login?refused=sso_cancelled&next=${encodeURIComponent(page)}`,
    );
    expect(await cancelled(false)).toBe("/login?refused=sso_cancelled");
  });

  it("does not attach an unverified address to an account that exists", async () => {
    const email = `ada-${suffix}@example.com`;
    const { state, nonce, browser } = await start();
    provider.state.nonce = nonce;
    provider.state.claims = { email, name: "Ada", sub: `other-${suffix}` };
    const response = await callback({ state, browser });
    expect(response.headers.location).toBe(
      "/login?refused=sso_address_unproved",
    );
    expect(session(response)).toBe("");
  });

  it("makes no account when nothing says the address is verified", async () => {
    const email = `new-${suffix}@example.com`;
    const { state, nonce, browser } = await start();
    provider.state.nonce = nonce;
    provider.state.claims = { email, name: "New" };
    const response = await callback({ state, browser });
    expect(response.headers.location).toBe(
      "/login?refused=sso_address_unproved",
    );
    expect(session(response)).toBe("");
    const user = await database
      .selectFrom("users")
      .select("id")
      .where("email", "=", email)
      .executeTakeFirst();
    expect(user).toBeUndefined();
  });

  it("refuses an address the provider did not verify", async () => {
    const { state, nonce, browser } = await start();
    provider.state.nonce = nonce;
    provider.state.claims = {
      sub: `someone-else-${suffix}`,
      email: `ada-${suffix}@example.com`,
      email_verified: false,
    };
    const response = await callback({ state, browser });
    expect(response.headers.location).toBe(
      "/login?refused=sso_address_unproved",
    );
    expect(session(response)).toBe("");
  });

  describe("with an address that is none", () => {
    const signOn = async (claims: Claims) => {
      const { state, nonce, browser } = await start();
      provider.state.nonce = nonce;
      provider.state.claims = { email_verified: true, name: "Kate", ...claims };
      return callback({ state, browser });
    };
    const people = async () =>
      (
        await database
          .selectFrom("users")
          .leftJoin("ssoIdentities as s", "s.userId", "users.id")
          .select(["users.email", "s.subject"])
          .where("users.email", "like", `%-${suffix}%`)
          .orderBy("users.email")
          .execute()
      ).map(({ email, subject }) => `${email} ${subject ?? "unbound"}`);

    it("makes no account and reaches none, though the provider verified it", async () => {
      await database
        .insertInto("users")
        .values({ email: `kate-${suffix}@example.com`, displayName: "Kate" })
        .execute();
      const before = await people();
      for (const email of [
        `kate-${suffix}`,
        `kate x-${suffix}@example.com`,
        // U+212A, whose lower case is a k.
        `\u212aate-${suffix}@example.com`,
      ]) {
        const response = await signOn({ email, sub: `none-${suffix}` });
        expect(response.headers.location, email).toBe(
          "/login?refused=sso_address_invalid",
        );
        expect(session(response), email).toBe("");
      }
      expect(await people()).toEqual(before);
    });

    it("reaches the account of an address sent with a space at its end", async () => {
      const sub = `kate-${suffix}`;
      const response = await signOn({
        email: `Kate-${suffix}@example.com `,
        sub,
      });
      expect(response.headers.location).toBe("/");
      const email = `kate-${suffix}@example.com`;
      expect(
        (await people()).filter((person) => person.startsWith("kate")),
      ).toEqual([`${email} ${sub}`]);
    });

    it("signs in an account bound to its subject, whatever it sends", async () => {
      const response = await signOn({ email: "kate", sub: `kate-${suffix}` });
      expect(response.headers.location).toBe("/");
      expect(session(response)).toMatch(/=/);
    });
  });

  it("says on the sign-in page why it refused", async () => {
    const email = `told-${suffix}@example.com`;
    const first = await start();
    provider.state.nonce = first.nonce;
    provider.state.claims = {
      email,
      email_verified: true,
      name: "Told",
      sub: `told-${suffix}`,
    };
    await callback({ state: first.state, browser: first.browser });
    await database
      .updateTable("users")
      .set({ disabledAt: new Date() })
      .where("email", "=", email)
      .execute();
    const again = await start();
    provider.state.nonce = again.nonce;
    const response = await callback({
      state: again.state,
      browser: again.browser,
    });
    expect(response.headers.location).toBe("/login?refused=account_disabled");
    expect(session(response)).toBe("");
  });

  describe("when it stops at the provider", () => {
    const lastRefusal = async () =>
      (
        await database
          .selectFrom("authEvents")
          .select("detail")
          .where("action", "=", "login_failure")
          .orderBy("id", "desc")
          .executeTakeFirst()
      )?.detail;

    /** How many sign-ons the provider did not serve. */
    const unserved = async () =>
      (await registry.getSingleMetric("tableurdb_sso_unavailable_total")?.get())
        ?.values[0]?.value ?? 0;

    it("says what the provider sent the browser back with", async () => {
      const before = await unserved();
      for (const [error, refusal] of [
        ["access_denied", "sso_cancelled"],
        ["invalid_request", "sso_client_refused"],
        ["temporarily_unavailable", "sso_unavailable"],
      ]) {
        const { state, browser } = await start();
        const response = await app.inject({
          method: "GET",
          url: `/auth/oidc/callback?error=${error}&state=${encodeURIComponent(state)}`,
          cookies: { [BROWSER]: browser },
        });
        expect(response.headers.location).toBe(`/login?refused=${refusal}`);
        expect(await lastRefusal()).toBe(refusal);
      }
      // The provider's trouble only, not a person's no nor a refusal.
      expect(await unserved()).toBe(before + 1);
    });

    it("says the secret is refused, and keeps it in the trail", async () => {
      const { state, browser } = await start();
      provider.state.instead["/token"] = () =>
        Response.json({ error: "invalid_client" }, { status: 401 });
      try {
        const response = await callback({ state, browser });
        expect(response.headers.location).toBe(
          "/login?refused=sso_client_refused",
        );
        expect(await lastRefusal()).toBe("sso_client_refused");
        expect(session(response)).toBe("");
      } finally {
        provider.state.instead = {};
      }
    });

    it("sends the browser to a page when the provider does not answer the start", async () => {
      // Another process, which has asked the provider nothing yet.
      const late = new Date(Date.now() + 2 * 60 * 60 * 1000);
      vi.useFakeTimers({ now: late, toFake: ["Date"] });
      provider.state.instead["/.well-known/openid-configuration"] = () =>
        new Response("down", { status: 503 });
      try {
        const before = await unserved();
        const response = await app.inject({
          method: "GET",
          url: "/auth/oidc/start",
        });
        expect(response.statusCode).toBe(302);
        expect(response.headers.location).toBe(
          "/login?refused=sso_unavailable",
        );
        expect(await lastRefusal()).toBe("sso_unavailable");
        expect(await unserved()).toBe(before + 1);
      } finally {
        vi.useRealTimers();
        provider.state.instead = {};
      }
    });
  });

  it("refuses a token minted for another sign-in", async () => {
    const { state, browser } = await start();
    provider.state.nonce = "someone-else";
    provider.state.claims = {
      email: `ada-${suffix}@example.com`,
      email_verified: true,
    };
    expect(session(await callback({ state, browser }))).toBe("");
  });

  it("uses a state once", async () => {
    const { state, nonce, browser } = await start();
    provider.state.nonce = nonce;
    provider.state.claims = {
      email: `ada-${suffix}@example.com`,
      email_verified: true,
    };
    expect(session(await callback({ state, browser }))).toMatch(/=/);
    const again = await callback({ state, browser });
    expect(session(again)).toBe("");
    expect(again.headers.location).toBe("/login?refused=challenge_expired");
  });

  it("takes the answer only in the browser that started the sign-in", async () => {
    const claims = {
      email: `ada-${suffix}@example.com`,
      email_verified: true,
    };
    // Brought to another browser, or to one with no value: refused, and
    // the state is spent, so the right browser cannot use it either.
    const mine = await start();
    const theirs = await start();
    expect(theirs.browser).not.toBe(mine.browser);
    provider.state.nonce = mine.nonce;
    provider.state.claims = claims;
    // Each refused as a sign-in that has run out, not as a failure.
    for (const refused of [
      await callback({ state: mine.state, browser: theirs.browser }),
      await callback(mine),
      await callback({ state: mine.state, browser: "not-a-browser-value" }),
    ]) {
      expect(session(refused)).toBe("");
      expect(refused.headers.location).toBe("/login?refused=challenge_expired");
    }
    const bare = await start();
    provider.state.nonce = bare.nonce;
    const unmarked = await callback({ state: bare.state });
    expect(session(unmarked)).toBe("");
    expect(unmarked.headers.location).toBe("/login?refused=challenge_expired");
    const unknown = await callback({
      state: "no-such-state",
      browser: bare.browser,
    });
    expect(unknown.headers.location).toBe("/login?refused=challenge_expired");

    // Two sign-ins started in two tabs of one browser both come back.
    const first = await start();
    const second = await start(first.browser);
    expect(second.browser).toBe(first.browser);
    provider.state.nonce = second.nonce;
    expect(session(await callback(second))).toMatch(
      /__Host-tableurdb_session=/,
    );
    provider.state.nonce = first.nonce;
    expect(session(await callback(first))).toMatch(/__Host-tableurdb_session=/);
  });

  describe("an account bound to the provider's subject", () => {
    const email = `bo-${suffix}@example.com`;
    const userIdOf = async (address: string) =>
      (
        await database
          .selectFrom("users")
          .select("id")
          .where("email", "=", address)
          .executeTakeFirst()
      )?.id;

    async function signInAs(claims: Claims) {
      const { state, nonce, browser } = await start();
      provider.state.nonce = nonce;
      provider.state.claims = { email_verified: true, ...claims };
      return callback({ state, browser });
    }

    it("binds the first sign-in, then finds the account by its subject", async () => {
      expect(
        session(await signInAs({ sub: `bo-${suffix}`, email, name: "Bo" })),
      ).toMatch(/=/);
      const id = await userIdOf(email);
      const binding = await database
        .selectFrom("ssoIdentities")
        .select(["provider", "issuer", "userId"])
        .where("subject", "=", `bo-${suffix}`)
        .executeTakeFirst();
      expect(binding).toEqual({ provider: "oidc", issuer: ISSUER, userId: id });
      // The address changed at the provider: the same account signs in,
      // and no other account is made.
      const moved = `bo-new-${suffix}@example.com`;
      expect(
        session(await signInAs({ sub: `bo-${suffix}`, email: moved })),
      ).toMatch(/=/);
      expect(await userIdOf(moved)).toBeUndefined();
    });

    it("refuses another subject that brings a bound account's address", async () => {
      const response = await signInAs({ sub: `intruder-${suffix}`, email });
      expect(session(response)).toBe("");
      expect(response.headers.location).toBe(
        "/login?refused=sso_account_linked",
      );
      const bindings = await database
        .selectFrom("ssoIdentities")
        .select("subject")
        .where("userId", "=", (await userIdOf(email)) ?? "")
        .execute();
      expect(bindings).toEqual([{ subject: `bo-${suffix}` }]);
    });
  });

  describe("with a second factor of TableurDB's own (ADR 0043)", () => {
    const email = `mfa-${suffix}@example.com`;

    async function signIn(next?: string) {
      const { state, nonce, browser } = await start(undefined, next);
      provider.state.nonce = nonce;
      provider.state.claims = { email, email_verified: true, name: "Mo" };
      return callback({ state, browser });
    }

    beforeAll(async () => {
      await signIn();
      const user = await database
        .selectFrom("users")
        .select("id")
        .where("email", "=", email)
        .executeTakeFirstOrThrow();
      await saveTotpSecret(database, user.id, generateTotpSecret(), key, 0);
    });

    it("asks for it after the provider, before any session", async () => {
      const response = await signIn();
      expect(response.headers.location).toBe("/login?mfa=1");
      expect(session(response)).toMatch(
        /__Host-tableurdb_mfa=[A-Za-z0-9_-]{43}/,
      );
      expect(session(response)).not.toMatch(/__Host-tableurdb_session=/);
      const asked = await signIn("/t/abc");
      expect(asked.headers.location).toBe("/login?mfa=1&next=%2Ft%2Fabc");
    });

    it("trusts the provider's when the instance says so", async () => {
      const admin = await database
        .selectFrom("users")
        .select("id")
        .where("email", "=", `ada-${suffix}@example.com`)
        .executeTakeFirstOrThrow();
      await writeSettings(database, admin.id, { ssoMfa: "provider" });
      try {
        const response = await signIn();
        expect(response.headers.location).toBe("/");
        expect(session(response)).toMatch(/__Host-tableurdb_session=/);
      } finally {
        await writeSettings(database, admin.id, { ssoMfa: "local" });
      }
    });
  });

  describe("over a session the browser has", () => {
    const person = `eli-${suffix}@example.com`;
    const withFactor = `fay-${suffix}@example.com`;
    const idOf = async (email: string) =>
      (
        await database
          .selectFrom("users")
          .select("id")
          .where("email", "=", email)
          .executeTakeFirstOrThrow()
      ).id;
    /** A session of whoever used this browser before. */
    const openBefore = async () =>
      (await createSession(database, await idOf("operator@example.org"))).token;
    const openSessions = async () =>
      (
        await database
          .selectFrom("sessions as s")
          .innerJoin("users as u", "u.id", "s.userId")
          .select("u.email")
          .execute()
      ).map(({ email }) => email);

    /**
     * Signs in from a browser that shows its session where it starts, where
     * it comes back, or both: back from another site it may send none.
     */
    async function signIn(
      email: string,
      shown: { start?: string; back?: string },
      verified = true,
    ) {
      const started = await app.inject({
        method: "GET",
        url: "/auth/oidc/start",
        cookies: shown.start ? { [SESSION_COOKIE]: shown.start } : {},
      });
      const to = new URL(String(started.headers.location)).searchParams;
      provider.state.nonce = to.get("nonce") ?? "";
      provider.state.claims = { email, email_verified: verified, name: "Eli" };
      const held = started.cookies.find(({ name }) => name === BROWSER);
      const answered = await app.inject({
        method: "GET",
        url: `/auth/oidc/callback?code=c&state=${to.get("state") ?? ""}`,
        cookies: {
          [BROWSER]: held?.value ?? "",
          ...(shown.back ? { [SESSION_COOKIE]: shown.back } : {}),
        },
      });
      return {
        to: answered.headers.location,
        session: answered.cookies.find(({ name }) => name === SESSION_COOKIE),
      };
    }

    beforeAll(async () => {
      await signIn(withFactor, {});
      await saveTotpSecret(
        database,
        await idOf(withFactor),
        generateTotpSecret(),
        key,
        0,
      );
    });

    beforeEach(async () => {
      await database.deleteFrom("sessions").execute();
    });

    it("ends the one it replaces", async () => {
      const first = await openBefore();
      const { session } = await signIn(person, { start: first });
      expect(await openSessions()).toEqual([person]);
      const second = await signIn(person, { back: session?.value ?? "" });
      expect(second.to).toBe("/");
      expect(await openSessions()).toEqual([person]);
    });

    it("ends it before the second step, as a password does", async () => {
      const answered = await signIn(withFactor, { start: await openBefore() });
      expect(answered.to).toBe("/login?mfa=1");
      expect(answered.session?.value).toBe("");
      expect(await openSessions()).toEqual([]);
    });

    it("keeps it when the sign-in is refused, or never comes back", async () => {
      const held = await openBefore();
      const unproved = `gil-${suffix}@example.com`;
      const refused = await signIn(
        unproved,
        { start: held, back: held },
        false,
      );
      expect(refused.to).toContain("refused=");
      expect(refused.session).toBeUndefined();
      // Nor by someone who was found, and may not come in.
      const shut = `hal-${suffix}@example.com`;
      await database
        .insertInto("users")
        .values({ email: shut, displayName: "Hal", disabledAt: new Date() })
        .execute();
      const disabled = await signIn(shut, { start: held, back: held });
      expect(disabled.to).toBe("/login?refused=account_disabled");
      expect(disabled.session).toBeUndefined();
      await app.inject({
        method: "GET",
        url: "/auth/oidc/start",
        cookies: { [SESSION_COOKIE]: held },
      });
      expect(await openSessions()).toEqual(["operator@example.org"]);
    });
  });

  describe("what the provider says of a person, as their attributes", () => {
    const SITE = "https://example.org/claims/site";
    const email = `carol-${suffix}@example.com`;
    let operator = "";

    async function signIn(claims: Claims) {
      const { state, nonce, browser } = await start();
      provider.state.nonce = nonce;
      provider.state.claims = { email_verified: true, ...claims };
      return callback({ state, browser });
    }
    const idOf = async (address: string) =>
      (
        await database
          .selectFrom("users")
          .select("id")
          .where("email", "=", address)
          .executeTakeFirstOrThrow()
      ).id;
    const held = async (address: string) =>
      accountAttributes(database, await idOf(address));

    beforeAll(async () => {
      operator = await idOf("operator@example.org");
      const attribute = (key: string, claim: string | null) =>
        createAttribute(database, operator, {
          key,
          label: key,
          scimField: null,
          claim,
        });
      await attribute("ward", "wards");
      await attribute("site", SITE);
      await attribute("team", null);
    });

    it("gives the account the values sent at its sign-in", async () => {
      const response = await signIn({
        email,
        name: "Carol",
        wards: ["South", " North ", "South"],
        [SITE]: "Lyon",
        team: "Night",
      });
      expect(response.headers.location).toBe("/");
      // Each once, in one order; a claim no attribute is bound to is not read.
      expect(await held(email)).toEqual({
        ward: ["North", "South"],
        site: ["Lyon"],
      });
      const written = await database
        .selectFrom("accountAttributes")
        .select(["key", "updatedBy"])
        .where("userId", "=", await idOf(email))
        .execute();
      // The account's own sign-in wrote them: nobody else is named.
      expect(new Set(written.map((row) => row.updatedBy))).toEqual(
        new Set([await idOf(email)]),
      );
    });

    it("writes nothing when the provider says the same again", async () => {
      const before = await database
        .selectFrom("accountAttributes")
        .select(["key", "updatedAt"])
        .where("userId", "=", await idOf(email))
        .orderBy("key")
        .execute();
      await signIn({ email, wards: ["North", "South"], [SITE]: "Lyon" });
      // In another order too.
      await signIn({ email, wards: ["South", "North"], [SITE]: ["Lyon"] });
      expect(
        await database
          .selectFrom("accountAttributes")
          .select(["key", "updatedAt"])
          .where("userId", "=", await idOf(email))
          .orderBy("key")
          .execute(),
      ).toEqual(before);
    });

    it("takes away a value the provider no longer sends, and keeps what is set by hand", async () => {
      await setAccountAttributes(database, operator, {
        userId: await idOf(email),
        values: { team: ["Night"] },
      });
      await signIn({ email, wards: "East", [SITE]: { city: "Lyon" } });
      // A claim that is no text says nothing, as one that is not sent.
      expect(await held(email)).toEqual({ ward: ["East"], team: ["Night"] });
      await signIn({ email });
      expect(await held(email)).toEqual({ team: ["Night"] });
    });

    it("leaves to the provider what it says of an account it signs in", async () => {
      await signIn({ email, wards: "East" });
      const set = (address: string, values: Record<string, string[]>) =>
        idOf(address).then((userId) =>
          setAccountAttributes(database, operator, { userId, values }),
        );
      await expect(set(email, { ward: ["West"] })).rejects.toMatchObject({
        code: "attribute_provisioned",
      });
      expect(await held(email)).toEqual({ ward: ["East"], team: ["Night"] });
      // An account no provider signs in takes it from whoever gives access.
      const local = `local-${suffix}@example.com`;
      await database
        .insertInto("users")
        .values({ email: local, displayName: "Local" })
        .execute();
      await set(local, { ward: ["West"] });
      expect(await held(local)).toEqual({ ward: ["West"] });
      // GitHub's sign-in says nothing of a ward: the value stays a person's to set.
      await database
        .insertInto("ssoIdentities")
        .values({
          provider: "github",
          issuer: "https://github.com",
          subject: `local-${suffix}`,
          userId: await idOf(local),
        })
        .execute();
      await set(local, { ward: ["North"] });
      expect(await held(local)).toEqual({ ward: ["North"] });
    });

    it("reads nothing while the address alone reached the account", async () => {
      // An account with a factor of its own, that no provider has signed
      // in yet: the provider's word is not its own until that factor says so.
      const address = `pat-${suffix}@example.com`;
      const pat = await database
        .insertInto("users")
        .values({ email: address, displayName: "Pat" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await saveTotpSecret(database, pat.id, generateTotpSecret(), key, 0);
      const response = await signIn({ email: address, wards: "North" });
      expect(response.headers.location).toBe("/login?mfa=1");
      expect(await held(address)).toEqual({});
    });
  });
});
