/**
 * A sign-on against two real protocols: which account it reaches, what it
 * proves, how long its session lasts, and what ends it.
 */
import { giveInstanceRole } from "./instance-roles.test-helpers.js";
import { isAdminOf } from "./instance-roles.js";
import { fakeSmtp, mailHolding } from "../mail.test-helpers.js";
import { queuedMailOf } from "../notify/person-mail.test-helpers.js";
import { randomBytes } from "node:crypto";
import cookie from "@fastify/cookie";
import type { Database } from "@tableurdb/db";
import Fastify, { type FastifyInstance } from "fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Env } from "../env.js";
import { acceptFormBodies } from "../http.js";
import { clearSamlCache } from "../integrations/saml.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import { browserFactory, errorCode } from "../trpc/caller.test-helpers.js";
import { assertEnrolled, loadBindings } from "./access.js";
import {
  registerEnterpriseAuth,
  SAML_UNASKED_COOKIE,
  SSO_BROWSER_COOKIES,
} from "./enterprise.js";
import { keyRing } from "./key-ring.js";
import { hashSessionToken, SESSION_COOKIE } from "./session.js";
import {
  oidcProvider,
  samlIdentity,
  samlRequestOf,
  samlResponse,
  type AssertionInput,
  type SamlIdentity,
} from "./sso-providers.test-helpers.js";
import { hashBackupCode } from "./backup-code.js";
import { MFA_COOKIE } from "./challenge.js";
import { saveTotpSecret } from "./totp.js";
import { decodeBase32, generateTotpSecret, totpCode } from "./totp-code.js";
import { purgeExpiredSignIns } from "./expired.js";
import {
  accountAttributes,
  createAttribute,
} from "../data/person-attributes.js";

const suffix = randomBytes(6).toString("hex");
const OIDC_ISSUER = `http://idp-${suffix}.test`;
const MOVED_ISSUER = `http://idp-moved-${suffix}.test`;
const SAML_ISSUER = `https://saml-idp-${suffix}.example.org`;
const CLIENT = "tableurdb";
const APP = "http://localhost:4000";
const ACS = `${APP}/auth/saml/acs`;
const SP = `urn:grid:${suffix}`;

const address = (label: string) =>
  `${label}-${randomBytes(4).toString("hex")}-${suffix}@example.org`;

describe("single sign-on, end to end", () => {
  let db: Database;
  let url = "";
  let close: (() => Promise<void>) | undefined;
  let app: FastifyInstance;
  let oidc: Awaited<ReturnType<typeof oidcProvider>>;
  let moved: Awaited<ReturnType<typeof oidcProvider>>;
  let current: SamlIdentity;
  let next: SamlIdentity;
  let stranger: SamlIdentity;
  let operator = "";
  const closed: string[] = [];
  const key = keyRing(randomBytes(32));
  const env = {
    AUTH_ENCRYPTION_KEY: key,
    PUBLIC_URL: APP,
    OIDC_ISSUER,
    OIDC_CLIENT_ID: CLIENT,
    OIDC_CLIENT_SECRET: "secret",
    OIDC_REDIRECT_URL: `${APP}/auth/oidc/callback`,
    SAML_ENTRY_POINT: "https://idp.example.org/sso",
    SAML_ISSUER: SP,
    SAML_CERT: "",
    SAML_CALLBACK_URL: ACS,
    SAML_TRUST_ADDRESSES: false,
    OIDC_TRUST_ADDRESSES: false,
  } as unknown as Env;

  beforeAll(async () => {
    const created = await createTestDatabase("sso_sessions");
    db = created.db;
    url = created.url;
    close = created.close;
    operator = (
      await db
        .insertInto("users")
        .values({
          email: `operator-${suffix}@example.org`,
          displayName: "Olga Operator",
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await giveInstanceRole(db, operator);
    await writeSettings(db, operator, { signup: "open" });
    oidc = await oidcProvider(OIDC_ISSUER, CLIENT);
    moved = await oidcProvider(MOVED_ISSUER, CLIENT);
    [current, next, stranger] = await Promise.all([
      samlIdentity(),
      samlIdentity(),
      samlIdentity(),
    ]);
    env.SAML_CERT = current.cert;
    app = Fastify();
    await app.register(cookie);
    acceptFormBodies(app);
    registerEnterpriseAuth(app, {
      env,
      db,
      oidcTesting: {
        fetch: (url, options) =>
          (url.startsWith(MOVED_ISSUER) ? moved : oidc).fetch(url, options),
      },
      closeSession: (hash) => closed.push(hash),
    });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await close?.();
  });

  beforeEach(() => {
    oidc.reset();
    env.SAML_CERT = current.cert;
    env.SAML_TRUST_ADDRESSES = false;
    env.OIDC_TRUST_ADDRESSES = false;
    delete env.ADMIN_EMAILS;
    clearSamlCache(db);
  });

  const cookies = (response: {
    cookies: Array<{ name: string; value: string }>;
  }) =>
    Object.fromEntries(
      response.cookies
        .filter((item) => item.value !== "")
        .map((item) => [item.name, item.value]),
    );

  async function oidcSignIn(
    claims: Record<string, unknown>,
    jar: Record<string, string> = {},
  ) {
    const started = await app.inject({
      method: "GET",
      url: "/auth/oidc/start",
      cookies: jar,
    });
    const location = new URL(String(started.headers.location));
    const state = location.searchParams.get("state") ?? "";
    oidc.state.nonce = location.searchParams.get("nonce") ?? "";
    oidc.state.claims = claims;
    const back = await app.inject({
      method: "GET",
      url: `/auth/oidc/callback?code=c-${randomBytes(4).toString("hex")}&state=${encodeURIComponent(state)}`,
      cookies: { ...jar, ...cookies(started) },
    });
    return { back, prompt: location.searchParams.get("prompt") };
  }

  async function samlSignIn(
    input: Partial<AssertionInput> & { nameId: string },
    jar: Record<string, string> = {},
    next = "/",
  ) {
    const started = await app.inject({
      method: "GET",
      url: "/auth/saml/start",
      query: { next },
      cookies: jar,
    });
    const asked = samlRequestOf(String(started.headers.location));
    const back = await app.inject({
      method: "POST",
      url: "/auth/saml/acs",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      cookies: {
        ...jar,
        // Strict: no browser sends it with a form another site posts.
        [SESSION_COOKIE]: "",
        [SSO_BROWSER_COOKIES.saml]:
          cookies(started)[SSO_BROWSER_COOKIES.saml] ?? "",
      },
      payload: new URLSearchParams({
        SAMLResponse: samlResponse({
          identity: current,
          issuer: SAML_ISSUER,
          audience: SP,
          acs: ACS,
          inResponseTo: asked.id,
          ...input,
        }),
        RelayState: asked.relayState,
      }).toString(),
    });
    return { back, forceAuthn: asked.forceAuthn };
  }

  const opened = (response: {
    cookies: Array<{ name: string; value: string }>;
  }) => cookies(response)[SESSION_COOKIE] ?? null;

  const account = async (label: string, isAdmin = false) => {
    const email = address(label);
    const row = await db
      .insertInto("users")
      .values({ email, displayName: label })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (isAdmin) await giveInstanceRole(db, row.id);
    return { email, id: row.id };
  };

  const idOf = async (email: string) =>
    (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", email)
        .executeTakeFirst()
    )?.id;

  const sessionRow = (token: string) =>
    db
      .selectFrom("sessions")
      .selectAll()
      .where("tokenHash", "=", hashSessionToken(token))
      .executeTakeFirst();

  const giveFactor = (userId: string) =>
    saveTotpSecret(db, userId, generateTotpSecret(), key, 0);

  describe("the OIDC provider's configuration", () => {
    const authorizeAt = async () => {
      const started = await app.inject({
        method: "GET",
        url: "/auth/oidc/start",
      });
      return new URL(String(started.headers.location));
    };

    it("is read again as soon as the issuer, the client or its secret changes", async () => {
      const claims = { email: address("config"), email_verified: true };
      expect(opened((await oidcSignIn(claims)).back)).not.toBeNull();
      expect(oidc.state.secrets).toEqual(["secret"]);
      const asked = await authorizeAt();
      expect(asked.origin).toBe(OIDC_ISSUER);
      expect(asked.searchParams.get("client_id")).toBe(CLIENT);
      expect(asked.searchParams.get("scope")).toBe("openid email profile");
      try {
        // A secret rotated after a leak is the one sent from then on.
        env.OIDC_CLIENT_SECRET = "rotated";
        oidc.state.secrets = [];
        expect(opened((await oidcSignIn(claims)).back)).not.toBeNull();
        expect(oidc.state.secrets).toEqual(["rotated"]);
        env.OIDC_CLIENT_ID = "another-client";
        expect((await authorizeAt()).searchParams.get("client_id")).toBe(
          "another-client",
        );
        env.OIDC_ISSUER = MOVED_ISSUER;
        expect((await authorizeAt()).origin).toBe(MOVED_ISSUER);
      } finally {
        env.OIDC_CLIENT_SECRET = "secret";
        env.OIDC_CLIENT_ID = CLIENT;
        env.OIDC_ISSUER = OIDC_ISSUER;
      }
    });

    it("is read once an hour", async () => {
      const claims = { email: address("hourly"), email_verified: true };
      // Read two hours ago, under a secret of its own so that the cache
      // holds that reading and no later one.
      env.OIDC_CLIENT_SECRET = "earlier";
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() - 2 * 60 * 60 * 1000);
        const read = oidc.state.discoveries;
        expect(opened((await oidcSignIn(claims)).back)).not.toBeNull();
        expect(opened((await oidcSignIn(claims)).back)).not.toBeNull();
        expect(oidc.state.discoveries).toBe(read + 1);
        vi.useRealTimers();
        expect(opened((await oidcSignIn(claims)).back)).not.toBeNull();
        expect(oidc.state.discoveries).toBe(read + 2);
      } finally {
        vi.useRealTimers();
        env.OIDC_CLIENT_SECRET = "secret";
      }
    });
  });

  describe("the signature of an OIDC token", () => {
    const claims = () => ({ email: address("sig"), email_verified: true });

    it("takes a token signed by the published key", async () => {
      expect(opened((await oidcSignIn(claims())).back)).not.toBeNull();
    });

    it("refuses a key it does not publish, under a name it knows", async () => {
      oidc.state.signer = await oidc.newKey("k1");
      expect(opened((await oidcSignIn(claims())).back)).toBeNull();
    });

    it("refuses a key under a name it does not know", async () => {
      oidc.state.signer = await oidc.newKey("unknown");
      oidc.state.headerKid = "unknown";
      expect(opened((await oidcSignIn(claims())).back)).toBeNull();
    });

    it("refuses a damaged signature", async () => {
      oidc.state.flipSignature = true;
      expect(opened((await oidcSignIn(claims())).back)).toBeNull();
    });

    it("follows the provider through a rotation of its key", async () => {
      const rotated = await oidc.newKey("k2");
      oidc.state.keys = [rotated];
      oidc.state.signer = rotated;
      oidc.state.headerKid = "k2";
      // The library asks for the keys again at most once a minute.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
      try {
        expect(opened((await oidcSignIn(claims())).back)).not.toBeNull();
      } finally {
        // Back to the first key, read again, for the tests after this one.
        oidc.reset();
        vi.setSystemTime(Date.now() + 61_000);
        await oidcSignIn(claims());
        vi.useRealTimers();
      }
    });
  });

  describe("an account made or reached through a provider", () => {
    let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
    let mails: ReturnType<typeof queuedMailOf>;
    const LINKED = mailHolding(/linked to an identity provider/);
    const verified = (label: string) => ({
      sub: `${label}-${randomBytes(4).toString("hex")}`,
      email: address(label),
      email_verified: true,
    });

    beforeAll(async () => {
      smtp = await fakeSmtp();
      mails = queuedMailOf({ url, db }, env, smtp);
    });
    afterAll(async () => {
      await smtp.close();
      await mails.close();
    });

    it("is made only as the sign-up policy allows", async () => {
      try {
        await writeSettings(db, operator, { signup: "closed" });
        const closed = verified("closed");
        expect((await oidcSignIn(closed)).back.headers.location).toBe(
          "/login?refused=signup_closed",
        );
        expect(await idOf(closed.email)).toBeUndefined();
        await writeSettings(db, operator, {
          signup: "open",
          signupDomains: ["example.net"],
        });
        const elsewhere = verified("elsewhere");
        expect((await oidcSignIn(elsewhere)).back.headers.location).toBe(
          "/login?refused=signup_domain_not_allowed",
        );
        expect(await idOf(elsewhere.email)).toBeUndefined();
      } finally {
        await writeSettings(db, operator, {
          signup: "open",
          signupDomains: [],
        });
      }
      const open = verified("open");
      expect(opened((await oidcSignIn(open)).back)).not.toBeNull();
      expect(await idOf(open.email)).toBeDefined();
    });

    it("is an administrator when ADMIN_EMAILS lists its address, and only then", async () => {
      const listed = verified("listed");
      const unlisted = verified("unlisted");
      env.ADMIN_EMAILS = listed.email;
      await oidcSignIn(listed);
      await oidcSignIn(unlisted);
      const administrator = async (email: string) =>
        (
          await db
            .selectFrom("users")
            .select(isAdminOf("users.id").as("isAdmin"))
            .where("email", "=", email)
            .executeTakeFirst()
        )?.isAdmin;
      expect(await administrator(listed.email)).toBe(true);
      expect(await administrator(unlisted.email)).toBe(false);
    });

    it("tells the person when a provider is bound to their account, and only then", async () => {
      Object.assign(env, {
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT: smtp.port,
        SMTP_FROM: "grid@example.org",
      });
      try {
        const made = verified("made-quiet");
        expect(opened((await oidcSignIn(made)).back)).not.toBeNull();
        const person = await account("told");
        const bound = { ...verified("told"), email: person.email };
        expect(opened((await oidcSignIn(bound)).back)).not.toBeNull();
        await smtp.next(person.email, 5_000, LINKED);
        // Signing in again through the bound subject tells nothing new.
        expect(opened((await oidcSignIn(bound)).back)).not.toBeNull();
        // A binding told after it: whatever was sent before has arrived.
        const later = await account("told-later");
        await oidcSignIn({ ...verified("told-later"), email: later.email });
        await smtp.next(later.email, 5_000, LINKED);
        expect(
          smtp.received.filter(
            (mail) =>
              LINKED(mail) &&
              (mail.to.includes(person.email) || mail.to.includes(made.email)),
          ),
        ).toEqual([]);
      } finally {
        Object.assign(env, {
          SMTP_HOST: undefined,
          SMTP_PORT: undefined,
          SMTP_FROM: undefined,
        });
      }
    });
  });

  describe("the subject first, the address for a first binding only", () => {
    it("lets a bound subject in though its address is no longer verified", async () => {
      const email = address("bound");
      const sub = `bound-${randomBytes(4).toString("hex")}`;
      await oidcSignIn({ sub, email, email_verified: true });
      const id = await idOf(email);
      const { back } = await oidcSignIn({ sub, email, email_verified: false });
      const token = opened(back);
      expect(token).not.toBeNull();
      expect((await sessionRow(token ?? ""))?.userId).toBe(id);
    });

    it("lets a bound subject in with no address at all", async () => {
      const email = address("noaddress");
      const sub = `noaddress-${randomBytes(4).toString("hex")}`;
      await oidcSignIn({ sub, email, email_verified: true });
      const { back } = await oidcSignIn({ sub });
      expect(opened(back)).not.toBeNull();
    });

    it("refuses a new subject with an unverified address, and makes nothing", async () => {
      const taken = await account("taken");
      const sub = `new-${randomBytes(4).toString("hex")}`;
      const first = await oidcSignIn({
        sub,
        email: taken.email,
        email_verified: false,
      });
      expect(first.back.headers.location).toBe(
        "/login?refused=sso_address_unproved",
      );
      const fresh = address("fresh");
      const second = await oidcSignIn({
        sub,
        email: fresh,
        email_verified: false,
      });
      expect(opened(second.back)).toBeNull();
      expect(await idOf(fresh)).toBeUndefined();
    });

    it("makes no account for an address nobody says is verified", async () => {
      const oidcAddress = address("unsaid-oidc");
      const samlAddress = address("unsaid-saml");
      env.ADMIN_EMAILS = `${oidcAddress}, ${samlAddress}`;
      const { back } = await oidcSignIn({
        sub: `unsaid-${randomBytes(4).toString("hex")}`,
        email: oidcAddress,
      });
      expect(back.headers.location).toBe("/login?refused=sso_address_unproved");
      const saml = await samlSignIn({
        nameId: `unsaid-${randomBytes(4).toString("hex")}`,
        email: samlAddress,
      });
      expect(saml.back.headers.location).toBe(
        "/login?refused=sso_address_unproved",
      );
      expect(await idOf(oidcAddress)).toBeUndefined();
      expect(await idOf(samlAddress)).toBeUndefined();
    });

    it("takes what an OIDC provider leaves unsaid as verified once it is trusted", async () => {
      env.OIDC_TRUST_ADDRESSES = true;
      const fresh = address("trusted-oidc");
      const made = await oidcSignIn({
        sub: `trusted-${randomBytes(4).toString("hex")}`,
        email: fresh,
      });
      expect(opened(made.back)).not.toBeNull();
      expect(await idOf(fresh)).toBeDefined();
      // What it does say stands.
      const denied = address("denied-oidc");
      const { back } = await oidcSignIn({
        sub: `denied-${randomBytes(4).toString("hex")}`,
        email: denied,
        email_verified: false,
      });
      expect(opened(back)).toBeNull();
      expect(await idOf(denied)).toBeUndefined();
    });

    it("reads the mailbox's address beside a login that looks like one", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const person = await account("mailbox");
      const claim =
        "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress";
      const login = {
        nameId: "mailbox@corp",
        nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
      };
      const alone = await samlSignIn(login);
      expect(alone.back.headers.location).toBe(
        "/login?refused=sso_address_invalid",
      );
      const { back } = await samlSignIn({
        ...login,
        attributes: { [claim]: person.email },
      });
      const token = opened(back);
      expect((await sessionRow(token ?? ""))?.userId).toBe(person.id);
    });

    it("takes a provider's assertion once, even answering another request", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const person = await account("replayed");
      const nameId = `replayed-${randomBytes(4).toString("hex")}`;
      const assertionId = `_a${randomBytes(16).toString("hex")}`;
      const first = await samlSignIn({
        nameId,
        email: person.email,
        assertionId,
      });
      expect(opened(first.back)).not.toBeNull();
      const again = await samlSignIn({
        nameId,
        email: person.email,
        assertionId,
      });
      expect(opened(again.back)).toBeNull();
      expect(again.back.headers.location).toBe("/login?refused=sso_refused");
      // A new assertion for the same person is taken, and leads where the
      // person was going.
      const { back } = await samlSignIn(
        { nameId, email: person.email },
        {},
        "/t/abc",
      );
      expect(opened(back)).not.toBeNull();
      expect(back.headers.location).toBe("/t/abc");
    });

    it("keeps out an address the instance does not list, and anyone but an administrator during maintenance", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const person = await account("kept-out");
      const admin = await account("kept-in", true);
      const guarded = await account("kept-out-factor");
      await giveFactor(guarded.id);
      const signIn = async (who: { email: string }) =>
        (await samlSignIn({ nameId: `n-${who.email}`, email: who.email })).back;
      await writeSettings(db, operator, { signInAllowlist: ["192.0.2.0/24"] });
      try {
        const refused = await signIn(person);
        expect(opened(refused)).toBeNull();
        expect(refused.headers.location).toBe(
          "/login?refused=sign_in_address_denied",
        );
      } finally {
        await writeSettings(db, operator, { signInAllowlist: [] });
      }
      expect(opened(await signIn(person))).not.toBeNull();
      await writeSettings(db, operator, { maintenance: true });
      try {
        const refused = await signIn(person);
        expect(opened(refused)).toBeNull();
        expect(refused.headers.location).toBe(
          "/login?refused=instance_maintenance",
        );
        // Refused before a code is asked, not after.
        expect((await signIn(guarded)).headers.location).toBe(
          "/login?refused=instance_maintenance",
        );
        const admitted = await signIn(admin);
        expect(admitted.headers.location).not.toMatch(/refused=/);
      } finally {
        await writeSettings(db, operator, { maintenance: false });
      }
    });

    it("binds a first SAML sign-in when the provider is trusted", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const person = await account("first-saml");
      const nameId = `first-${randomBytes(4).toString("hex")}`;
      const { back } = await samlSignIn({ nameId, email: person.email });
      const token = opened(back);
      expect(token).not.toBeNull();
      expect((await sessionRow(token ?? ""))?.userId).toBe(person.id);
    });

    it("keeps an account bound through OIDC from another SAML subject, trusted or not", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const email = address("oidc-bound");
      await oidcSignIn({
        sub: `owner-${randomBytes(4).toString("hex")}`,
        email,
        email_verified: true,
      });
      const persistent = await samlSignIn({
        nameId: `intruder-${randomBytes(4).toString("hex")}`,
        email,
      });
      expect(opened(persistent.back)).toBeNull();
      const transient = await samlSignIn({
        nameId: email,
        nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
        email,
      });
      expect(opened(transient.back)).toBeNull();
    });

    it("ends the session its browser showed where it started", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const who = { nameId: address("again"), email: address("again") };
      const first = opened((await samlSignIn(who)).back) ?? "";
      const second = opened(
        (await samlSignIn(who, { [SESSION_COOKIE]: first })).back,
      );
      const open = await db
        .selectFrom("sessions as s")
        .innerJoin("users as u", "u.id", "s.userId")
        .select("s.tokenHash")
        .where("u.email", "=", who.email)
        .execute();
      expect(open).toEqual([{ tokenHash: hashSessionToken(second ?? "") }]);
    });

    it("keeps an account bound through SAML from another OIDC subject while SAML is set up", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const email = address("saml-bound");
      const nameId = `holder-${randomBytes(4).toString("hex")}`;
      expect(opened((await samlSignIn({ nameId, email })).back)).not.toBeNull();
      const owner = await idOf(email);
      const other = {
        sub: `other-${randomBytes(4).toString("hex")}`,
        email,
        email_verified: true,
      };
      expect(opened((await oidcSignIn(other)).back)).toBeNull();
      // SAML taken away, its binding no longer keeps the account.
      env.SAML_CERT = "";
      clearSamlCache(db);
      const token = opened((await oidcSignIn(other)).back);
      expect((await sessionRow(token ?? ""))?.userId).toBe(owner);
    });

    it("lets SAML bind an account bound through OIDC once OIDC is taken away", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const email = address("oidc-gone");
      await oidcSignIn({
        sub: `gone-${randomBytes(4).toString("hex")}`,
        email,
        email_verified: true,
      });
      const owner = await idOf(email);
      const nameId = `next-${randomBytes(4).toString("hex")}`;
      expect(opened((await samlSignIn({ nameId, email })).back)).toBeNull();
      env.OIDC_ISSUER = "";
      try {
        const token = opened((await samlSignIn({ nameId, email })).back);
        expect((await sessionRow(token ?? ""))?.userId).toBe(owner);
      } finally {
        env.OIDC_ISSUER = OIDC_ISSUER;
      }
    });

    it("takes a NameID for an address only when it is one", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const nameId = `opaque-${randomBytes(4).toString("hex")}`;
      const opaque = await samlSignIn({ nameId });
      expect(opened(opaque.back)).toBeNull();
      expect(await idOf(nameId)).toBeUndefined();
      const person = await account("named");
      const token = opened(
        (
          await samlSignIn({
            nameId: person.email,
            nameIdFormat:
              "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
          })
        ).back,
      );
      expect((await sessionRow(token ?? ""))?.userId).toBe(person.id);
    });

    it("lets a provider replaced by another bind the account anew", async () => {
      const email = address("moved");
      const id = (await account("moved-account")).id;
      await db
        .updateTable("users")
        .set({ email })
        .where("id", "=", id)
        .execute();
      await db
        .insertInto("ssoIdentities")
        .values({
          provider: "oidc",
          issuer: "https://retired.example.org",
          subject: "old",
          userId: id,
        })
        .execute();
      const { back } = await oidcSignIn({
        sub: `new-${randomBytes(4).toString("hex")}`,
        email,
        email_verified: true,
      });
      const token = opened(back);
      expect((await sessionRow(token ?? ""))?.userId).toBe(id);
    });
  });

  describe("what a provider's second factor is worth", () => {
    const person = async (label: string, isAdmin = false) => {
      const email = address(label);
      const sub = `${label}-${randomBytes(4).toString("hex")}`;
      await oidcSignIn({ sub, email, email_verified: true });
      const id = (await idOf(email)) ?? "";
      if (isAdmin) {
        await giveInstanceRole(db, id, "administrator", true);
      }
      return { email, sub, id };
    };

    beforeAll(async () => {
      await writeSettings(db, operator, { ssoMfa: "provider" });
    });
    afterAll(async () => {
      await writeSettings(db, operator, { ssoMfa: "local" });
    });

    it("keeps an administrator's own factor, whatever the provider says", async () => {
      const admin = await person("mfa-admin", true);
      await giveFactor(admin.id);
      const { back } = await oidcSignIn({
        sub: admin.sub,
        email: admin.email,
        email_verified: true,
        amr: ["pwd", "otp"],
      });
      expect(back.headers.location).toBe("/login?mfa=1");
      expect(opened(back)).toBeNull();
    });

    it.each([
      "support",
      "auditor",
      "account_manager",
      "source_manager",
    ] as const)(
      "keeps the own factor of %s, whatever the provider says",
      async (role) => {
        const holder = await person(`mfa-${role}`);
        await giveInstanceRole(db, holder.id, role);
        await giveFactor(holder.id);
        const { back } = await oidcSignIn({
          sub: holder.sub,
          email: holder.email,
          email_verified: true,
          amr: ["pwd", "otp"],
        });
        expect(back.headers.location).toBe("/login?mfa=1");
        expect(opened(back)).toBeNull();
      },
    );

    it("asks an administrator with no factor to enrol one", async () => {
      const admin = await person("mfa-noadmin", true);
      await expect(
        assertEnrolled(db, admin, await loadBindings(db, admin.id)),
      ).rejects.toMatchObject({ code: "mfa_enrollment_required" });
    });

    it("keeps a person's own factor when the provider says it asked one", async () => {
      const someone = await person("mfa-pwd");
      await giveFactor(someone.id);
      const { back } = await oidcSignIn({
        sub: someone.sub,
        email: someone.email,
        email_verified: true,
        amr: ["pwd"],
      });
      expect(back.headers.location).toBe("/login?mfa=1");
    });

    it("trusts a provider that says it asked two", async () => {
      const someone = await person("mfa-two");
      await giveFactor(someone.id);
      const { back } = await oidcSignIn({
        sub: someone.sub,
        email: someone.email,
        email_verified: true,
        amr: ["pwd", "otp"],
      });
      expect(opened(back)).not.toBeNull();
    });

    it("keeps the instance's choice when the provider says nothing", async () => {
      const someone = await person("mfa-silent");
      await giveFactor(someone.id);
      const { back } = await oidcSignIn({
        sub: someone.sub,
        email: someone.email,
        email_verified: true,
      });
      expect(opened(back)).not.toBeNull();
    });

    it("keeps a SAML person's own factor on a password assertion", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const nameId = `saml-pwd-${randomBytes(4).toString("hex")}`;
      const email = address("saml-pwd");
      await samlSignIn({ nameId, email });
      const id = (await idOf(email)) ?? "";
      await giveFactor(id);
      const { back } = await samlSignIn({
        nameId,
        email,
        classRef: "urn:oasis:names:tc:SAML:2.0:ac:classes:Password",
      });
      expect(back.headers.location).toBe("/login?mfa=1");
    });
  });

  describe("a SAML assertion's own limits", () => {
    // Its people are new here: their addresses have to be vouched for.
    beforeEach(() => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
    });
    const signIn = (input: Partial<AssertionInput> = {}) =>
      samlSignIn({
        nameId: `limits-${randomBytes(4).toString("hex")}`,
        email: address("limits"),
        ...input,
      });

    it("takes the address of this service as recipient", async () => {
      expect(opened((await signIn()).back)).not.toBeNull();
    });

    it("refuses an assertion meant for another service", async () => {
      const { back } = await signIn({
        recipient: "https://other.example.org/acs",
      });
      expect(back.headers.location).toBe("/login?refused=sso_answer_invalid");
      expect(opened(back)).toBeNull();
    });

    it("takes an assertion that names no recipient", async () => {
      expect(opened((await signIn({ recipient: null })).back)).not.toBeNull();
    });

    it("ends the session when the provider says", async () => {
      const end = new Date(Date.now() + 120_000);
      const token = opened((await signIn({ sessionNotOnOrAfter: end })).back);
      const row = await sessionRow(token ?? "");
      expect(row?.mustEndAt?.getTime()).toBe(end.getTime());
      expect(row?.expiresAt.getTime()).toBeLessThanOrEqual(end.getTime());
    });

    it("refuses a session the provider already ended", async () => {
      const { back } = await signIn({
        sessionNotOnOrAfter: new Date(Date.now() - 1_000),
      });
      expect(opened(back)).toBeNull();
    });

    it("keeps the instance's lifetime when the provider sets none", async () => {
      const token = opened((await signIn()).back);
      expect((await sessionRow(token ?? ""))?.mustEndAt).toBeNull();
    });

    it("keeps the end through the second step", async () => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
      const nameId = `step-${randomBytes(4).toString("hex")}`;
      const email = address("step");
      await signIn({ nameId, email });
      const id = (await idOf(email)) ?? "";
      await giveFactor(id);
      const end = new Date(Date.now() + 120_000);
      const { back } = await signIn({
        nameId,
        email,
        sessionNotOnOrAfter: end,
      });
      expect(back.headers.location).toBe("/login?mfa=1");
      const challenge = await db
        .selectFrom("loginChallenges")
        .selectAll()
        .where("userId", "=", id)
        .executeTakeFirstOrThrow();
      expect(challenge.signOn).toBe("saml");
      expect(challenge.mustEndAt?.getTime()).toBe(end.getTime());
    });
  });

  describe("what a SAML provider signs (ADR 0194)", () => {
    beforeEach(() => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
    });
    const signIn = (input: Partial<AssertionInput> = {}) =>
      samlSignIn({
        nameId: `signs-${randomBytes(4).toString("hex")}`,
        email: address("signs"),
        ...input,
      });

    it("takes the assertion signed, or the response around it", async () => {
      expect(
        opened((await signIn({ signs: "assertion" })).back),
      ).not.toBeNull();
      expect(opened((await signIn({ signs: "response" })).back)).not.toBeNull();
    });

    it("refuses a response nothing signs", async () => {
      const { back } = await signIn({ signs: "nothing" });
      expect(back.headers.location).toBe("/login?refused=sso_answer_invalid");
      expect(opened(back)).toBeNull();
    });

    it("refuses an unsigned assertion put before the signed one", async () => {
      const { back } = await signIn({
        signs: "assertion",
        forgedBefore:
          `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_forged" IssueInstant="${new Date().toISOString()}" Version="2.0">` +
          `<saml:Issuer>${SAML_ISSUER}</saml:Issuer>` +
          `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">someone-else</saml:NameID></saml:Subject>` +
          `</saml:Assertion>`,
      });
      expect(back.headers.location).toBe("/login?refused=sso_answer_invalid");
      expect(opened(back)).toBeNull();
    });
  });

  describe("a SAML sign-in begun on the provider's own page", () => {
    beforeEach(() => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
    });
    /** What a provider posts unasked: no request, and a state of its own. */
    const unasked = (relayState?: string, jar: Record<string, string> = {}) =>
      app.inject({
        method: "POST",
        url: "/auth/saml/acs",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        cookies: jar,
        payload: new URLSearchParams({
          SAMLResponse: samlResponse({
            identity: current,
            issuer: SAML_ISSUER,
            audience: SP,
            acs: ACS,
            inResponseTo: "",
            nameId: `unasked-${suffix}`,
            email: address("unasked"),
          }),
          ...(relayState === undefined ? {} : { RelayState: relayState }),
        }).toString(),
      });

    it("asks the provider from here, and reads nothing of what came", async () => {
      for (const relayState of [undefined, "", "https://app.example.org/"]) {
        const back = await unasked(relayState);
        expect(back.statusCode).toBe(303);
        expect(back.headers.location).toBe("/auth/saml/start");
        expect(opened(back)).toBeNull();
        expect(cookies(back)[SAML_UNASKED_COOKIE]).toBe("1");
      }
    });

    it("stops there when the provider's answer still names no request", async () => {
      const back = await unasked(undefined, { [SAML_UNASKED_COOKIE]: "1" });
      expect(back.headers.location).toBe("/login?refused=challenge_expired");
      expect(opened(back)).toBeNull();
      expect(cookies(back)[SAML_UNASKED_COOKIE]).toBeFalsy();
    });

    it("signs in with the answer to what was asked, and can begin again", async () => {
      const { back } = await samlSignIn(
        { nameId: `asked-${suffix}`, email: address("asked") },
        { [SAML_UNASKED_COOKIE]: "1" },
      );
      expect(opened(back)).not.toBeNull();
      const set = back.cookies.find(
        (item) => item.name === SAML_UNASKED_COOKIE,
      );
      expect(set?.maxAge).toBe(0);
    });
  });

  describe("what a SAML provider calls a person", () => {
    beforeEach(() => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
    });
    const CLAIMS = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims";

    it("takes the address and the name from the claims named by a URI", async () => {
      const email = address("claims");
      const { back } = await samlSignIn({
        nameId: `claims-${suffix}`,
        attributes: {
          [`${CLAIMS}/emailaddress`]: email,
          [`${CLAIMS}/givenname`]: "Ada",
          [`${CLAIMS}/surname`]: "Example",
          [`${CLAIMS}/name`]: email,
        },
      });
      expect(opened(back)).not.toBeNull();
      const made = await db
        .selectFrom("users")
        .select("displayName")
        .where("email", "=", email)
        .executeTakeFirst();
      expect(made?.displayName).toBe("Ada Example");
    });

    it("takes the attributes bound to what an assertion says, and nothing the library adds", async () => {
      const bind = (key: string, claim: string) =>
        createAttribute(db, operator, {
          key,
          label: key,
          scimField: null,
          claim,
        });
      await bind("saml_ward", `${CLAIMS}/ward`);
      await bind("saml_site", "site");
      // Not an attribute of the assertion: the library's own word.
      await bind("saml_issuer", "issuer");
      const email = address("said");
      const signIn = (attributes: AssertionInput["attributes"]) =>
        samlSignIn({ nameId: `said-${suffix}`, email, attributes });
      const first = await signIn({
        [`${CLAIMS}/ward`]: ["South", "North"],
        site: "Lyon",
      });
      expect(opened(first.back)).not.toBeNull();
      const held = async () => accountAttributes(db, (await idOf(email)) ?? "");
      expect(await held()).toEqual({
        saml_ward: ["North", "South"],
        saml_site: ["Lyon"],
      });
      // An attribute it no longer sends takes the value away.
      await signIn({ [`${CLAIMS}/ward`]: "East" });
      expect(await held()).toEqual({ saml_ward: ["East"] });
    });

    it("finds an account by its NameID's address before a claim's", async () => {
      const person = await account("by-nameid");
      const other = address("by-claim");
      const { back } = await samlSignIn({
        nameId: person.email,
        nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
        attributes: { [`${CLAIMS}/emailaddress`]: other },
      });
      expect((await sessionRow(opened(back) ?? ""))?.userId).toBe(person.id);
      expect(await idOf(other)).toBeUndefined();
    });
  });

  describe("a certificate's rotation", () => {
    // Its people are new here: their addresses have to be vouched for.
    beforeEach(() => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
    });
    const signedBy = (identity: SamlIdentity) =>
      samlSignIn({
        identity,
        nameId: `rotate-${randomBytes(4).toString("hex")}`,
        email: address("rotate"),
      });

    it("takes either of two certificates, in either order", async () => {
      for (const field of [
        `${current.cert}\n${next.cert}`,
        `${next.cert}\n${current.cert}`,
      ]) {
        env.SAML_CERT = field;
        clearSamlCache(db);
        expect(opened((await signedBy(current)).back)).not.toBeNull();
        expect(opened((await signedBy(next)).back)).not.toBeNull();
      }
    });

    it("refuses a signature by a key the field does not hold", async () => {
      env.SAML_CERT = `${current.cert}\n${next.cert}`;
      clearSamlCache(db);
      expect(opened((await signedBy(stranger)).back)).toBeNull();
    });
  });

  describe("signing in again after signing out", () => {
    it("asks the provider for the password again, once", async () => {
      const again = { "__Host-tableurdb_sso_again": "1" };
      const claims = { email: address("again"), email_verified: true };
      const first = await oidcSignIn(claims, again);
      expect(first.prompt).toBe("login");
      const cleared = first.back.cookies.find(
        (item) => item.name === "__Host-tableurdb_sso_again",
      );
      expect(cleared?.value).toBe("");
      expect((await oidcSignIn(claims)).prompt).toBeNull();
    });

    it("asks a SAML provider the same", async () => {
      const nameId = `again-${randomBytes(4).toString("hex")}`;
      const email = address("again-saml");
      const forced = await samlSignIn(
        { nameId, email },
        { "__Host-tableurdb_sso_again": "1" },
      );
      expect(forced.forceAuthn).toBe(true);
      expect((await samlSignIn({ nameId, email })).forceAuthn).toBe(false);
    });
  });

  describe("a first binding to an account with a factor of its own", () => {
    const tabs = browserFactory({
      db: () => db,
      env,
      hub: { closeUser: () => 0, closeAllBut: () => 0, closeSession: () => 0 },
    });
    const newSubject = (label: string) =>
      `${label}-${randomBytes(4).toString("hex")}`;
    const bindingsOf = (userId: string) =>
      db
        .selectFrom("ssoIdentities")
        .select("subject")
        .where("userId", "=", userId)
        .execute();
    const guarded = async (label: string, isAdmin = false) => {
      const person = await account(label, isAdmin);
      const secret = generateTotpSecret();
      await saveTotpSecret(db, person.id, secret, key, 0);
      return { ...person, secret };
    };
    const rightCode = (secret: string) =>
      totpCode(decodeBase32(secret), Date.now());
    /** The browser that came back from the provider, at its second step. */
    const atSecondStep = (back: {
      cookies: Array<{ name: string; value: string }>;
    }) => {
      const tab = tabs();
      tab.jar[MFA_COOKIE] = cookies(back)[MFA_COOKIE] ?? "";
      return tab;
    };
    const protocols = [
      [
        "OIDC",
        (email: string, subject: string) =>
          oidcSignIn({ sub: subject, email, email_verified: true }),
      ],
      [
        "SAML",
        (email: string, subject: string) =>
          samlSignIn({ nameId: subject, email }),
      ],
    ] as const;

    beforeAll(async () => {
      await writeSettings(db, operator, { ssoMfa: "provider" });
    });
    afterAll(async () => {
      await writeSettings(db, operator, { ssoMfa: "local" });
    });
    beforeEach(() => {
      env.SAML_TRUST_ADDRESSES = true;
      clearSamlCache(db);
    });

    describe.each(protocols)("through %s", (_name, signIn) => {
      it("stops at the second step, and binds nothing", async () => {
        const person = await guarded("stops");
        const { back } = await signIn(person.email, newSubject("stops"));
        expect(back.headers.location).toBe("/login?mfa=1");
        expect(opened(back)).toBeNull();
        expect(await bindingsOf(person.id)).toEqual([]);
      });

      it("binds once the factor is proved, and not on a wrong code", async () => {
        const person = await guarded("proved");
        const subject = newSubject("proved");
        const { back } = await signIn(person.email, subject);
        const tab = atSecondStep(back);
        const wrong =
          rightCode(person.secret) === "000000" ? "000001" : "000000";
        expect(
          await errorCode(tab.call().auth.totp.verify({ code: wrong })),
        ).toBe("invalid_code");
        expect(await bindingsOf(person.id)).toEqual([]);
        await tab.call().auth.totp.verify({ code: rightCode(person.secret) });
        const token = tab.jar[SESSION_COOKIE] ?? "";
        expect((await sessionRow(token))?.userId).toBe(person.id);
        expect(await bindingsOf(person.id)).toEqual([{ subject }]);
        // Bound now: the subject signs in as any bound subject does.
        const again = await signIn(person.email, subject);
        expect(opened(again.back)).not.toBeNull();
      });

      it("leaves nothing a later attempt can use", async () => {
        const person = await guarded("later");
        const first = newSubject("first");
        const stopped = atSecondStep((await signIn(person.email, first)).back);
        const retry = await signIn(person.email, first);
        expect(retry.back.headers.location).toBe("/login?mfa=1");
        expect(opened(retry.back)).toBeNull();
        // The newer attempt replaced the one that stopped.
        expect(
          await errorCode(
            stopped.call().auth.totp.verify({ code: rightCode(person.secret) }),
          ),
        ).toBe("UNAUTHORIZED");
        expect(await bindingsOf(person.id)).toEqual([]);
      });

      it("refuses a proof given after another subject took the account", async () => {
        const person = await guarded("raced");
        const { back } = await signIn(person.email, newSubject("raced"));
        const tab = atSecondStep(back);
        await db
          .insertInto("ssoIdentities")
          .values({
            provider: _name === "OIDC" ? "oidc" : "saml",
            issuer: _name === "OIDC" ? OIDC_ISSUER : SAML_ISSUER,
            subject: "the-other",
            userId: person.id,
          })
          .execute();
        expect(
          await errorCode(
            tab.call().auth.totp.verify({ code: rightCode(person.secret) }),
          ),
        ).toBe("sso_account_linked");
        expect(tab.jar[SESSION_COOKIE]).toBeFalsy();
        expect(await bindingsOf(person.id)).toEqual([{ subject: "the-other" }]);
      });

      it("refuses a proof given after its subject was bound to another account", async () => {
        const person = await guarded("taken");
        const other = await account("taker");
        const subject = newSubject("taken");
        const { back } = await signIn(person.email, subject);
        const tab = atSecondStep(back);
        await db
          .insertInto("ssoIdentities")
          .values({
            provider: _name === "OIDC" ? "oidc" : "saml",
            issuer: _name === "OIDC" ? OIDC_ISSUER : SAML_ISSUER,
            subject,
            userId: other.id,
          })
          .execute();
        expect(
          await errorCode(
            tab.call().auth.totp.verify({ code: rightCode(person.secret) }),
          ),
        ).toBe("sso_account_linked");
        expect(tab.jar[SESSION_COOKIE]).toBeFalsy();
        expect(await bindingsOf(person.id)).toEqual([]);
      });

      it("binds an account with no factor at once", async () => {
        const person = await account("no-factor");
        const subject = newSubject("no-factor");
        const { back } = await signIn(person.email, subject);
        expect((await sessionRow(opened(back) ?? ""))?.userId).toBe(person.id);
        expect(await bindingsOf(person.id)).toEqual([{ subject }]);
      });

      it("refuses an account whose only factor cannot be asked", async () => {
        const person = await account("email-admin", true);
        await db
          .insertInto("emailFactors")
          .values({ userId: person.id })
          .execute();
        const { back } = await signIn(person.email, newSubject("email-admin"));
        expect(back.headers.location).toBe("/login?refused=sso_refused");
        expect(await bindingsOf(person.id)).toEqual([]);
      });
    });

    it("holds when the instance asks its own factor too", async () => {
      await writeSettings(db, operator, { ssoMfa: "local" });
      try {
        const person = await guarded("local-policy");
        const { back } = await samlSignIn({
          nameId: newSubject("local-policy"),
          email: person.email,
        });
        expect(back.headers.location).toBe("/login?mfa=1");
        expect(await bindingsOf(person.id)).toEqual([]);
      } finally {
        await writeSettings(db, operator, { ssoMfa: "provider" });
      }
    });

    it("asks for the factor every time when no lasting subject is sent", async () => {
      const person = await guarded("address-only");
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { back } = await samlSignIn({
          nameId: person.email,
          nameIdFormat:
            "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
          email: person.email,
        });
        expect(back.headers.location).toBe("/login?mfa=1");
        expect(opened(back)).toBeNull();
      }
      expect(await bindingsOf(person.id)).toEqual([]);
    });

    it("binds through a backup code as through a code", async () => {
      const person = await guarded("backup");
      await db
        .insertInto("backupCodes")
        .values({
          userId: person.id,
          codeHash: hashBackupCode("AAAA-BBBB-CCCC", key),
        })
        .execute();
      const subject = newSubject("backup");
      const { back } = await oidcSignIn({
        sub: subject,
        email: person.email,
        email_verified: true,
      });
      const tab = atSecondStep(back);
      await tab.call().auth.backup.verify({ code: "AAAA-BBBB-CCCC" });
      expect(tab.jar[SESSION_COOKIE]).toBeTruthy();
      expect(await bindingsOf(person.id)).toEqual([{ subject }]);
    });
  });

  describe("a sign-out the provider sends", () => {
    const post = (token: string) =>
      app.inject({
        method: "POST",
        url: "/auth/oidc/backchannel-logout",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({ logout_token: token }).toString(),
      });

    const signedIn = async (claims: Record<string, unknown> = {}) => {
      const email = address("logout");
      const sub = `logout-${randomBytes(4).toString("hex")}`;
      const { back } = await oidcSignIn({
        sub,
        email,
        email_verified: true,
        ...claims,
      });
      const token = opened(back) ?? "";
      expect(token).not.toBe("");
      return { sub, email, token };
    };

    it("ends every session of the subject", async () => {
      const person = await signedIn();
      const other = opened(
        (
          await oidcSignIn({
            sub: person.sub,
            email: person.email,
            email_verified: true,
          })
        ).back,
      );
      const answer = await post(await oidc.logoutToken({ sub: person.sub }));
      expect(answer.statusCode).toBe(200);
      expect(answer.headers["cache-control"]).toBe("no-store");
      expect(await sessionRow(person.token)).toBeUndefined();
      expect(await sessionRow(other ?? "")).toBeUndefined();
      expect(closed).toContain(hashSessionToken(person.token));
    });

    it("ends only the session the provider names", async () => {
      const person = await signedIn({ sid: "one" });
      const kept = opened(
        (
          await oidcSignIn({
            sub: person.sub,
            email: person.email,
            email_verified: true,
            sid: "two",
          })
        ).back,
      );
      const answer = await post(await oidc.logoutToken({ sid: "one" }));
      expect(answer.statusCode).toBe(200);
      expect(await sessionRow(person.token)).toBeUndefined();
      expect(await sessionRow(kept ?? "")).toBeDefined();
    });

    it("ends a first sign-in still waiting for its factor", async () => {
      const person = await account("logout-pending");
      await giveFactor(person.id);
      const sub = `pending-${randomBytes(4).toString("hex")}`;
      const { back } = await oidcSignIn({
        sub,
        email: person.email,
        email_verified: true,
      });
      expect(back.headers.location).toBe("/login?mfa=1");
      const waiting = () =>
        db
          .selectFrom("loginChallenges")
          .select("id")
          .where("userId", "=", person.id)
          .execute();
      expect(await waiting()).toHaveLength(1);
      expect((await post(await oidc.logoutToken({ sub }))).statusCode).toBe(
        200,
      );
      expect(await waiting()).toEqual([]);
    });

    it("ends a sign-in waiting for its factor of a person it signed in before, by session or by subject", async () => {
      const person = await signedIn();
      const id = (await idOf(person.email)) ?? "";
      await giveFactor(id);
      const pending = async (sid: string) => {
        const { back } = await oidcSignIn({
          sub: person.sub,
          email: person.email,
          email_verified: true,
          sid,
        });
        expect(back.headers.location).toBe("/login?mfa=1");
      };
      const waiting = () =>
        db
          .selectFrom("loginChallenges")
          .select("id")
          .where("userId", "=", id)
          .execute();
      // One sign-in waits at a time: another session's logout leaves it.
      await pending("waiting-one");
      const logout = async (claims: Record<string, unknown>) =>
        (await post(await oidc.logoutToken(claims))).statusCode;
      expect(await logout({ sid: "waiting-two" })).toBe(200);
      expect(await waiting()).toHaveLength(1);
      expect(await logout({ sid: "waiting-one" })).toBe(200);
      expect(await waiting()).toEqual([]);
      await pending("waiting-three");
      expect(await waiting()).toHaveLength(1);
      expect(await logout({ sub: person.sub })).toBe(200);
      expect(await waiting()).toEqual([]);
    });

    it("takes a token once, still after the hourly purge", async () => {
      const person = await signedIn();
      const token = await oidc.logoutToken({ sub: person.sub });
      expect((await post(token)).statusCode).toBe(200);
      expect((await post(token)).statusCode).toBe(400);
      // What says it was spent outlives the token itself.
      await purgeExpiredSignIns(db);
      expect((await post(token)).statusCode).toBe(400);
    });

    it("ends no one else's sessions, and nothing for a subject or session it does not know", async () => {
      const person = await signedIn();
      const other = await signedIn();
      const waiting = await account("logout-other-pending");
      await giveFactor(waiting.id);
      const { back } = await oidcSignIn({
        sub: `pending-${randomBytes(4).toString("hex")}`,
        email: waiting.email,
        email_verified: true,
      });
      expect(back.headers.location).toBe("/login?mfa=1");
      const closedBefore = closed.length;
      const challenges = () =>
        db
          .selectFrom("loginChallenges")
          .select("id")
          .where("userId", "=", waiting.id)
          .execute();
      const answers = {
        unknownSubject: (
          await post(
            await oidc.logoutToken({
              sub: `nobody-${randomBytes(4).toString("hex")}`,
            }),
          )
        ).statusCode,
        unknownSession: (
          await post(await oidc.logoutToken({ sid: "no-such-session" }))
        ).statusCode,
        person: (await post(await oidc.logoutToken({ sub: person.sub })))
          .statusCode,
      };
      expect(answers).toEqual({
        unknownSubject: 200,
        unknownSession: 200,
        person: 200,
      });
      // The open connections closed: the person's, and no other.
      expect(closed.slice(closedBefore)).toEqual([
        hashSessionToken(person.token),
      ]);
      expect(await sessionRow(person.token)).toBeUndefined();
      expect(await sessionRow(other.token)).toBeDefined();
      expect(await challenges()).toHaveLength(1);
      const revoked = async (email: string) =>
        db
          .selectFrom("authEvents")
          .select(["method", "detail"])
          .where("userId", "=", (await idOf(email)) ?? "")
          .where("action", "=", "session_revoked")
          .execute();
      expect(await revoked(person.email)).toEqual([
        { method: "oidc", detail: "provider_logout" },
      ]);
      expect(await revoked(other.email)).toEqual([]);
    });

    it("refuses what the provider did not sign, or not for this client", async () => {
      const person = await signedIn();
      const refused = [
        await oidc.logoutToken(
          { sub: person.sub },
          { key: await oidc.newKey("k1") },
        ),
        await oidc.logoutToken({ sub: person.sub }, { audience: "another" }),
        await oidc.logoutToken({ sub: person.sub, nonce: "n" }),
        await oidc.logoutToken({ sub: person.sub, events: {} }),
        await oidc.logoutToken({}),
        "not-a-token",
      ];
      for (const token of refused) {
        expect((await post(token)).statusCode).toBe(400);
      }
      expect(await sessionRow(person.token)).toBeDefined();
    });
  });
});
