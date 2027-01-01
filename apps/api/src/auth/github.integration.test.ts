/**
 * Sign-in with a GitHub account (ADR 0230), against a GitHub that answers as
 * the real one does: what it lets in, and all it keeps out.
 */
import { createHash, randomBytes } from "node:crypto";
import cookie from "@fastify/cookie";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../env.js";
import { clearGithub, saveGithub } from "../integrations/github.js";
import { saveInstanceSettings } from "../instance-settings.js";
import { readSettings, writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { registerEnterpriseAuth, SSO_BROWSER_COOKIES } from "./enterprise.js";
import { giveInstanceRole } from "./instance-roles.test-helpers.js";
import { keyRing } from "./key-ring.js";
import { MFA_COOKIE } from "./challenge.js";
import { SESSION_COOKIE, SSO_AGAIN_COOKIE } from "./session.js";
import { saveTotpSecret } from "./totp.js";
import { generateTotpSecret } from "./totp-code.js";

const CLIENT = "Iv1.madeup";
const SECRET = "made-up-secret";
const ORGANIZATION = { login: "example-org", id: 4242 };

type Address = { email: string; primary: boolean; verified: boolean };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** A GitHub in memory: one application, one person at a time. */
function fakeGithub() {
  const state = {
    account: {} as Record<string, unknown>,
    addresses: [] as Address[],
    membership: null as null | { state: string; id: number },
    /** What a path answers in place of GitHub's own, if set. */
    instead: {} as Record<string, () => Response>,
    challenge: "",
    calls: [] as { path: string; authorization: string }[],
  };
  const fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const authorization = request.headers.get("authorization") ?? "";
    state.calls.push({ path: pathname, authorization });
    return (async () => {
      const instead = state.instead[pathname];
      if (instead) return instead();
      const basic = `Basic ${Buffer.from(`${CLIENT}:${SECRET}`).toString("base64")}`;
      if (pathname === `/applications/${CLIENT}/token`) {
        return authorization === basic
          ? json({ message: "Not Found" }, 404)
          : json({ message: "Bad credentials" }, 401);
      }
      if (pathname.startsWith("/orgs/")) {
        return pathname === `/orgs/${ORGANIZATION.login}`
          ? json(ORGANIZATION)
          : json({ message: "Not Found" }, 404);
      }
      if (pathname === "/login/oauth/access_token") {
        const sent = new URLSearchParams(await request.text());
        if (sent.get("client_secret") !== SECRET) {
          return json({ error: "incorrect_client_credentials" });
        }
        const proof = createHash("sha256")
          .update(sent.get("code_verifier") ?? "")
          .digest("base64url");
        return proof === state.challenge
          ? json({ access_token: "gho_madeup", token_type: "bearer" })
          : json({ error: "bad_verification_code" });
      }
      if (authorization !== "Bearer gho_madeup") return json({}, 401);
      if (pathname === "/user") return json(state.account);
      if (pathname === "/user/emails") return json(state.addresses);
      if (pathname.startsWith("/user/memberships/orgs/") && state.membership) {
        const { id, state: place } = state.membership;
        return json({ state: place, organization: { id } });
      }
      return json({ message: "Not Found" }, 404);
    })();
  }) as typeof globalThis.fetch;
  return { state, fetch };
}

describe("sign-in with a GitHub account", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let adminId = "";
  let numbers = 1000;
  const github = fakeGithub();
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const BROWSER = SSO_BROWSER_COOKIES.github;

  const save = (organization: string | null) =>
    saveGithub(
      db,
      env,
      adminId,
      { clientId: CLIENT, clientSecret: SECRET, organization },
      { fetch: github.fetch },
    );

  const account = async (email: string) =>
    (
      await db
        .insertInto("users")
        .values({ email, displayName: "Someone" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

  /** The person at GitHub, new unless the test gives their number. */
  function person(email: string, more: { id?: number; name?: string } = {}) {
    numbers += 1;
    const id = more.id ?? numbers;
    github.state.account = {
      id,
      login: `login-${String(id)}`,
      name: more.name ?? null,
      two_factor_authentication: true,
    };
    github.state.addresses = [
      { email: `other-${email}`, primary: false, verified: true },
      { email, primary: true, verified: true },
    ];
    return id;
  }

  async function start(cookies: Record<string, string> = {}, next = "/") {
    const response = await app.inject({
      method: "GET",
      url: "/auth/github/start",
      query: { next },
      cookies,
    });
    expect(response.statusCode).toBe(302);
    const to = new URL(String(response.headers.location));
    github.state.challenge = to.searchParams.get("code_challenge") ?? "";
    return {
      to,
      state: to.searchParams.get("state") ?? "",
      browser: response.cookies.find((item) => item.name === BROWSER),
    };
  }

  async function comeBack(state: string, browser: string | undefined) {
    const response = await app.inject({
      method: "GET",
      url: `/auth/github/callback?code=made-up&state=${state}`,
      cookies: browser ? { [BROWSER]: browser } : {},
    });
    const given = (name: string) =>
      response.cookies.some((item) => item.name === name && item.value !== "");
    return {
      to: response.headers.location,
      session: given(SESSION_COOKIE),
      secondStep: given(MFA_COOKIE),
    };
  }

  async function signIn(next?: string) {
    const { state, browser } = await start({}, next);
    return comeBack(state, browser?.value);
  }

  const refused = (code: string) => ({
    to: `/login?refused=${code}`,
    session: false,
    secondStep: false,
  });
  const LET_IN = { to: "/", session: true, secondStep: false };

  const found = (email: string) =>
    db
      .selectFrom("users as u")
      .leftJoin("ssoIdentities as i", "i.userId", "u.id")
      .select(["u.id", "u.displayName", "i.provider", "i.issuer", "i.subject"])
      .where("u.email", "=", email)
      .executeTakeFirst();

  beforeAll(async () => {
    const created = await createTestDatabase("github");
    db = created.db;
    close = created.close;
    adminId = await account("operator@example.org");
    await giveInstanceRole(db, adminId);
    await writeSettings(db, adminId, { signup: "open" });
    app = Fastify();
    await app.register(cookie);
    registerEnterpriseAuth(app, {
      env,
      db,
      githubTesting: { fetch: github.fetch },
    });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  beforeEach(async () => {
    github.state.instead = {};
    github.state.membership = null;
    github.state.calls = [];
    await save(null);
  });

  it("answers nothing until it is set up", async () => {
    await clearGithub(db, env, adminId);
    for (const url of ["/auth/github/start", "/auth/github/callback?code=a"]) {
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
    }
  });

  it("asks GitHub for reading alone, with a proof of its own", async () => {
    const { to, browser } = await start();
    expect(to.origin + to.pathname).toBe(
      "https://github.com/login/oauth/authorize",
    );
    expect(to.searchParams.get("scope")).toBe("read:user user:email");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("redirect_uri")).toBe(
      "https://grid.example.org/auth/github/callback",
    );
    expect(to.searchParams.has("prompt")).toBe(false);
    expect(browser).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    });
    await save(ORGANIZATION.login);
    expect(
      (await start({ [SSO_AGAIN_COOKIE]: "1" })).to.searchParams,
    ).toSatisfy(
      (sent: URLSearchParams) =>
        sent.get("scope") === "read:user user:email read:org" &&
        sent.get("prompt") === "select_account",
    );
  });

  it("makes the account, then finds it by its number whatever changes", async () => {
    const id = person("ada@example.org", { name: "Ada Example" });
    expect(await signIn()).toEqual(LET_IN);
    const made = await found("ada@example.org");
    expect(made).toMatchObject({
      displayName: "Ada Example",
      provider: "github",
      issuer: "https://github.com",
      subject: String(id),
    });
    // Another name, another address, and that one not verified.
    person("ada-new@example.org", { id });
    github.state.addresses = [
      { email: "ada-new@example.org", primary: true, verified: false },
    ];
    expect(await signIn("/t/abc")).toEqual({ ...LET_IN, to: "/t/abc" });
    expect(await found("ada-new@example.org")).toBeUndefined();
    const sessions = await db
      .selectFrom("sessions")
      .select("signOn")
      .where("userId", "=", made?.id ?? "")
      .execute();
    expect(sessions).toEqual([{ signOn: "github" }, { signOn: "github" }]);
  });

  it("takes no address GitHub does not call main and verified", async () => {
    person("unproved@example.org");
    const lists: Address[][] = [
      [{ email: "unproved@example.org", primary: true, verified: false }],
      [{ email: "unproved@example.org", primary: false, verified: true }],
      [],
    ];
    for (const list of lists) {
      github.state.addresses = list;
      expect(await signIn()).toEqual(refused("github_address_unverified"));
    }
    // The person took the permission to read their addresses off.
    github.state.instead["/user/emails"] = () => json({}, 404);
    expect(await signIn()).toEqual(refused("github_address_unverified"));
    expect(await found("unproved@example.org")).toBeUndefined();
  });

  it("lets only the organization's active members in, at every sign-in", async () => {
    await save(ORGANIZATION.login);
    person("member@example.org");
    const { id } = ORGANIZATION;
    github.state.membership = { state: "active", id };
    expect(await signIn()).toEqual(LET_IN);
    // Bound from here on, and still asked: they left, were only invited, or
    // the organization's old name was taken by another one.
    for (const place of [
      null,
      { state: "pending", id },
      { state: "active", id: 666 },
    ]) {
      github.state.membership = place;
      expect(await signIn()).toEqual(refused("github_not_member"));
    }
    // The organization did not approve this application.
    github.state.instead[`/user/memberships/orgs/${ORGANIZATION.login}`] = () =>
      json({ message: "Forbidden" }, 403);
    expect(await signIn()).toEqual(refused("github_not_member"));
  });

  it("holds a sign-in to the browser that began it, once", async () => {
    person("browser@example.org");
    const { state, browser } = await start();
    expect(await comeBack(state, undefined)).toEqual(
      refused("challenge_expired"),
    );
    // Spent by the wrong browser, it is not good for the right one either.
    expect(await comeBack(state, browser?.value)).toEqual(
      refused("challenge_expired"),
    );
    const again = await start();
    expect(await comeBack(again.state, again.browser?.value)).toEqual(LET_IN);
    expect(await comeBack(again.state, again.browser?.value)).toEqual(
      refused("challenge_expired"),
    );
  });

  it("says what went wrong at GitHub", async () => {
    person("trouble@example.org");
    const TOKEN = "/login/oauth/access_token";
    const answers: [string, () => Response, string][] = [
      [
        TOKEN,
        () => json({ error: "bad_verification_code" }),
        "sso_answer_invalid",
      ],
      [TOKEN, () => json({ error: "constructor" }), "sso_answer_invalid"],
      [
        TOKEN,
        () => json({ error: "incorrect_client_credentials" }),
        "sso_client_refused",
      ],
      [TOKEN, () => json({ error: "Not Found" }, 404), "sso_client_refused"],
      [
        TOKEN,
        () => json({ error: "unverified_user_email" }),
        "github_address_unverified",
      ],
      [TOKEN, () => json({}), "sso_answer_invalid"],
      [TOKEN, () => json({}, 502), "sso_unavailable"],
      ["/user", () => json({}, 503), "sso_unavailable"],
      ["/user", () => json({ login: "nobody" }), "sso_answer_invalid"],
      [
        "/user/emails",
        () => {
          throw new Error("cut");
        },
        "sso_unavailable",
      ],
    ];
    for (const [path, answer, code] of answers) {
      github.state.instead = { [path]: answer };
      expect(await signIn()).toEqual(refused(code));
    }
    const cancelled = await app.inject({
      method: "GET",
      url: "/auth/github/callback?error=access_denied",
    });
    expect(cancelled.headers.location).toBe("/login?refused=sso_cancelled");
    expect(await found("trouble@example.org")).toBeUndefined();
  });

  it("asks an account's own factor before it is reached by its address", async () => {
    const userId = await account("factor@example.org");
    const secret = generateTotpSecret();
    await saveTotpSecret(db, userId, secret, env.AUTH_ENCRYPTION_KEY, 0);
    person("factor@example.org");
    expect(await signIn()).toEqual({
      to: "/login?mfa=1",
      session: false,
      secondStep: true,
    });
    expect((await found("factor@example.org"))?.subject).toBeNull();
    const waiting = await db
      .selectFrom("loginChallenges")
      .select(["signOn", "bindIssuer"])
      .where("userId", "=", userId)
      .execute();
    expect(waiting).toEqual([
      { signOn: "github", bindIssuer: "https://github.com" },
    ]);
  });

  it("takes GitHub's word for a second factor only when it gives it", async () => {
    await writeSettings(db, adminId, { ssoMfa: "provider" });
    try {
      person("word@example.org");
      expect(await signIn()).toEqual(LET_IN);
      const userId = (await found("word@example.org"))?.id ?? "";
      const secret = generateTotpSecret();
      await saveTotpSecret(db, userId, secret, env.AUTH_ENCRYPTION_KEY, 0);
      expect(await signIn()).toEqual(LET_IN);
      github.state.account.two_factor_authentication = false;
      expect(await signIn()).toEqual({
        to: "/login?mfa=1",
        session: false,
        secondStep: true,
      });
    } finally {
      await writeSettings(db, adminId, { ssoMfa: "local" });
    }
  });

  it("leaves an account another GitHub account or a live provider holds", async () => {
    person("held@example.org");
    expect(await signIn()).toEqual(LET_IN);
    person("held@example.org");
    expect(await signIn()).toEqual(refused("sso_account_linked"));

    const userId = await account("oidc@example.org");
    await db
      .insertInto("ssoIdentities")
      .values({
        provider: "oidc",
        issuer: "https://idp.example.org",
        subject: "s",
        userId,
      })
      .execute();
    person("oidc@example.org");
    const held = {
      OIDC_ISSUER: "https://idp.example.org",
      OIDC_CLIENT_ID: "c",
      OIDC_CLIENT_SECRET: "s",
      OIDC_REDIRECT_URL: "https://grid.example.org/auth/oidc/callback",
    };
    Object.assign(env, held);
    try {
      expect(await signIn()).toEqual(refused("sso_account_linked"));
    } finally {
      for (const name of Object.keys(held)) Reflect.deleteProperty(env, name);
    }
    // That provider is gone from here: its binding holds nobody back.
    expect(await signIn()).toEqual(LET_IN);
  });

  it("follows the instance's rule on who may sign up", async () => {
    await writeSettings(db, adminId, { signup: "closed" });
    try {
      person("closed@example.org");
      expect(await signIn()).toEqual(refused("signup_closed"));
    } finally {
      await writeSettings(db, adminId, { signup: "open" });
    }
  });

  it("saves only what GitHub knows, and never gives the secret back", async () => {
    const saved = await save(ORGANIZATION.login);
    expect(saved).toMatchObject({
      configured: true,
      hasClientSecret: true,
      organization: ORGANIZATION.login,
      callbackUrl: "https://grid.example.org/auth/github/callback",
    });
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    const row = await db
      .selectFrom("instanceGithub")
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(row.organizationId).toBe(String(ORGANIZATION.id));
    expect(row.clientSecretCiphertext.toString("latin1")).not.toContain(SECRET);

    const change = (input: {
      clientId?: string;
      clientSecret?: string;
      organization?: string;
      opened?: string | null;
    }) =>
      saveGithub(
        db,
        env,
        adminId,
        { clientId: CLIENT, organization: null, ...input },
        { fetch: github.fetch },
      );
    await expect(change({ clientSecret: "wrong" })).rejects.toMatchObject({
      code: "github_client_unknown",
    });
    await expect(
      change({ organization: "nobody-there" }),
    ).rejects.toMatchObject({ code: "github_no_organization" });
    github.state.instead[`/applications/${CLIENT}/token`] = () => json({}, 503);
    await expect(change({})).rejects.toMatchObject({
      code: "github_unreachable",
    });
    github.state.instead = {};
    expect(
      await db.selectFrom("instanceGithub").selectAll().executeTakeFirst(),
    ).toEqual(row);
    // The secret left out is the one kept.
    const { updatedAt: opened, ...left } = await change({});
    expect(left.organization).toBeNull();
    // A page opened before someone else named the organization keeps it.
    const { login } = ORGANIZATION;
    await change({ organization: login, opened });
    await expect(change({ opened })).rejects.toMatchObject({
      code: "saved_meanwhile",
    });
    expect((await change({ organization: login, opened })).organization).toBe(
      login,
    );
    await clearGithub(db, env, adminId);
    await expect(change({})).rejects.toMatchObject({
      code: "github_client_unknown",
    });
  });

  it("is enough for single sign-on only, and then stays", async () => {
    await db
      .insertInto("passwordHashes")
      .values({ userId: adminId, hash: "unused" })
      .execute();
    const deps = { db, env, closeUser: () => 0 } as unknown as Parameters<
      typeof saveInstanceSettings
    >[0];
    const actor = { id: adminId, ip: "203.0.113.7", method: "admin" as const };
    await clearGithub(db, env, adminId);
    await expect(
      saveInstanceSettings(deps, actor, { ssoOnly: true }),
    ).rejects.toMatchObject({ code: "sso_required" });
    await save(null);
    await saveInstanceSettings(deps, actor, { ssoOnly: true });
    await expect(clearGithub(db, env, adminId)).rejects.toMatchObject({
      code: "sso_last_provider",
    });
    expect((await readSettings(db)).ssoOnly).toBe(true);
    await writeSettings(db, adminId, { ssoOnly: false });
  });
});
