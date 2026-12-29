/**
 * "Single sign-on only" past the moment it is turned on: what a password
 * still opens, what stays open, and what can no longer be taken away.
 */
import { giveInstanceRole } from "./instance-roles.test-helpers.js";
import { isAdminOf } from "./instance-roles.js";
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { setUserAdmin, setUserDisabled } from "../admin.js";
import type { Env } from "../env.js";
import { clearOidc, clearOidcCache } from "../integrations/oidc.js";
import { clearSaml, clearSamlCache } from "../integrations/saml.js";
import { saveInstanceSettings } from "../instance-settings.js";
import { deleteScimUser, patchScimUserById } from "../scim/store.js";
import { readSettings, writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import type { Context } from "../trpc/context.js";
import { hashPassword } from "./argon2.js";
import { createLoginChallenge, MFA_COOKIE } from "./challenge.js";
import { keyRing } from "./key-ring.js";
import { createSession, SESSION_COOKIE } from "./session.js";
import { saveTotpSecret } from "./totp.js";
import { decodeBase32, generateTotpSecret, totpCode } from "./totp-code.js";

const suffix = randomBytes(5).toString("hex");
const PASSWORD = "correct horse battery";
const CERT_ROW = {
  id: true as const,
  entryPoint: "https://idp.example.org/sso",
  issuer: "urn:grid:test",
  idpCert: "unused",
};

const address = (label: string) =>
  `${label}-${randomBytes(3).toString("hex")}-${suffix}@example.org`;

describe("single sign-on only", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let browser: () => TestBrowser;
  let administrator: TestBrowser;
  let adminId = "";
  const key = keyRing(randomBytes(32));
  const env = {
    AUTH_ENCRYPTION_KEY: key,
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: vi.fn(),
    closeSession: vi.fn(() => 0),
    closeAllBut: vi.fn(),
    publishLocal: vi.fn(),
  } as unknown as Context["hub"];

  const deps = () => ({ db, env, closeUser: vi.fn() });
  const actor = () => ({
    id: adminId,
    ip: "203.0.113.7",
    method: "admin" as const,
  });

  const person = async (label: string, isAdmin = false) => {
    const email = address(label);
    const row = await db
      .insertInto("users")
      .values({ email, displayName: label })
      .returning("id")
      .executeTakeFirstOrThrow();
    if (isAdmin) await giveInstanceRole(db, row.id);
    await db
      .insertInto("passwordHashes")
      .values({ userId: row.id, hash: await hashPassword(PASSWORD) })
      .execute();
    return { email, id: row.id };
  };

  const provider = async () => {
    await db
      .insertInto("instanceSaml")
      .values(CERT_ROW)
      .onConflict((conflict) => conflict.column("id").doNothing())
      .execute();
    clearSamlCache(db);
  };

  const refusal = async (call: Promise<unknown>) => {
    try {
      await call;
      return "accepted";
    } catch (error) {
      return (
        (error as { code?: string; cause?: { code?: string } }).cause?.code ??
        (error as { code?: string }).code
      );
    }
  };

  const signIn = async (email: string, password = PASSWORD) => {
    const page = browser();
    const answer = await refusal(page.call().auth.login({ email, password }));
    return { page, answer };
  };

  beforeAll(async () => {
    const created = await createTestDatabase("sso_only");
    db = created.db;
    close = created.close;
    browser = browserFactory({ db: () => db, env, hub });
    administrator = browser();
    await administrator.signUpFirst({
      email: `first-${suffix}@example.org`,
      displayName: "First",
      password: PASSWORD,
    });
    adminId = (await administrator.call().session.current())?.id ?? "";
    await saveTotpSecret(db, adminId, generateTotpSecret(), key, 0);
    await provider();
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  afterEach(async () => {
    await writeSettings(db, adminId, { ssoOnly: false });
    await provider();
  });

  describe("what the sign-in answers", () => {
    it("says the same of a right password, a wrong one, and no account", async () => {
      const someone = await person("oracle");
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      const right = await signIn(someone.email);
      const wrong = await signIn(someone.email, "another password!");
      const none = await signIn(address("nobody"));
      expect(right.answer).toBe("password_sign_in_disabled");
      expect(wrong.answer).toBe(right.answer);
      expect(none.answer).toBe(right.answer);
    });

    it("counts no failure against a person it refuses", async () => {
      const someone = await person("uncounted");
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      await signIn(someone.email, "another password!");
      const row = await db
        .selectFrom("users")
        .select("failedSignIns")
        .where("id", "=", someone.id)
        .executeTakeFirstOrThrow();
      expect(row.failedSignIns).toBe(0);
    });

    it("gives an administrator's wrong password the same answer", async () => {
      const second = await person("admin-typo", true);
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      const { answer } = await signIn(second.email, "another password!");
      expect(answer).toBe("password_sign_in_disabled");
      const row = await db
        .selectFrom("users")
        .select("failedSignIns")
        .where("id", "=", second.id)
        .executeTakeFirstOrThrow();
      expect(row.failedSignIns).toBe(1);
    });

    it("gives a locked administrator the same answer, and keeps the lock on the trail", async () => {
      const locked = await person("admin-locked", true);
      await db
        .updateTable("users")
        .set({ lockedAt: new Date(), failedSignIns: 10 })
        .where("id", "=", locked.id)
        .execute();
      const typo = await person("admin-typo-twin", true);
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      const right = await signIn(locked.email);
      const wrong = await signIn(locked.email, "another password!");
      const unlocked = await signIn(typo.email, "another password!");
      expect(right.answer).toBe("password_sign_in_disabled");
      expect(wrong.answer).toBe(right.answer);
      expect(unlocked.answer).toBe(right.answer);
      expect(right.page.jar[SESSION_COOKIE]).toBeFalsy();
      const trail = await db
        .selectFrom("authEvents")
        .select("detail")
        .where("userId", "=", locked.id)
        .where("action", "=", "login_failure")
        .execute();
      expect(trail.map((row) => row.detail)).toEqual([
        "account_locked",
        "account_locked",
      ]);
      // Without single sign-on only, the lock says what it is.
      await writeSettings(db, adminId, { ssoOnly: false });
      expect((await signIn(locked.email)).answer).toBe("account_locked");
    });

    it("still lets an administrator in", async () => {
      const second = await person("admin-in", true);
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      const { page } = await signIn(second.email);
      expect((await page.call().session.current())?.id).toBe(second.id);
    });
  });

  describe("a sign-in begun before it was turned on", () => {
    const code = (secret: string) => totpCode(decodeBase32(secret), Date.now());

    const begun = async (label: string, isAdmin = false) => {
      const someone = await person(label, isAdmin);
      const secret = generateTotpSecret();
      await saveTotpSecret(db, someone.id, secret, key, 0);
      const { page, answer } = await signIn(someone.email);
      expect(answer).toBe("accepted");
      expect(page.jar[MFA_COOKIE]).toBeTruthy();
      return { ...someone, page, secret };
    };

    it("does not finish with a code", async () => {
      const someone = await begun("late-totp");
      const challenge = page(someone.page);
      // Written straight in the settings: the sign-in's own check is what
      // this asks, past the one that clears what is under way.
      await writeSettings(db, adminId, { ssoOnly: true });
      expect(
        await refusal(
          challenge.auth.totp.verify({ code: code(someone.secret) }),
        ),
      ).toBe("password_sign_in_disabled");
      expect(someone.page.jar[SESSION_COOKIE]).toBeFalsy();
    });

    it("does not finish with a backup code", async () => {
      const someone = await begun("late-backup");
      await db
        .insertInto("backupCodes")
        .values({
          userId: someone.id,
          codeHash: (await import("./backup-code.js")).hashBackupCode(
            "AAAA-BBBB-CCCC",
            key,
          ),
        })
        .execute();
      await writeSettings(db, adminId, { ssoOnly: true });
      expect(
        await refusal(
          page(someone.page).auth.backup.verify({ code: "AAAA-BBBB-CCCC" }),
        ),
      ).toBe("password_sign_in_disabled");
    });

    it("is cleared when the setting is saved", async () => {
      const someone = await begun("late-cleared");
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      const left = await db
        .selectFrom("loginChallenges")
        .select("id")
        .where("userId", "=", someone.id)
        .execute();
      expect(left).toEqual([]);
    });

    it("lets an administrator finish", async () => {
      const someone = await begun("late-admin", true);
      await writeSettings(db, adminId, { ssoOnly: true });
      await page(someone.page).auth.totp.verify({ code: code(someone.secret) });
      expect(someone.page.jar[SESSION_COOKIE]).toBeTruthy();
    });

    it("lets a sign-in that came through the provider finish", async () => {
      const someone = await person("late-sso");
      const secret = generateTotpSecret();
      await saveTotpSecret(db, someone.id, secret, key, 0);
      const made = await createLoginChallenge(db, someone.id, {
        provider: "oidc",
      });
      const tab = browser();
      tab.jar[MFA_COOKIE] = made.token;
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      await tab.call().auth.totp.verify({ code: code(secret) });
      expect(tab.jar[SESSION_COOKIE]).toBeTruthy();
    });

    const page = (tab: TestBrowser) => tab.call();
  });

  describe("what was open when it was turned on", () => {
    it("ends password sessions and tokens of others, on request", async () => {
      const local = await person("open-local");
      const viaProvider = await person("open-sso");
      const second = await person("open-admin", true);
      const localTab = (await signIn(local.email)).page;
      const token = (await localTab.call().auth.createToken({ name: "t" }))
        .token;
      const ssoSession = await createSession(db, viaProvider.id, {
        provider: "oidc",
      });
      const adminTab = (await signIn(second.email)).page;
      await administrator.call().admin.stepUp({ password: PASSWORD });
      // No password ever opened a program: an administrator made its token.
      const program = await administrator
        .call()
        .admin.createProgram({ displayName: "Nightly", memberships: [] });
      await administrator
        .call()
        .admin.createProgramToken({ userId: program.userId, name: "Feed" });
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });

      const ended = await administrator.call().admin.endPasswordAccess();
      expect(ended.sessions).toBeGreaterThanOrEqual(1);
      expect(ended.tokens).toBeGreaterThanOrEqual(1);

      expect(await localTab.call().session.current()).toBeNull();
      // Revoked, they stay, and act on nothing.
      const tokens = await db
        .selectFrom("delegatedAccesses")
        .select("id")
        .where("authorId", "=", local.id)
        .where("revokedAt", "is", null)
        .execute();
      expect(tokens).toEqual([]);
      expect(token).toBeTruthy();
      expect(
        await db
          .selectFrom("delegatedAccesses")
          .select("name")
          .where("authorId", "=", program.userId)
          .where("revokedAt", "is", null)
          .execute(),
      ).toEqual([{ name: "Feed" }]);
      const kept = await db
        .selectFrom("sessions")
        .select("id")
        .where("userId", "=", viaProvider.id)
        .execute();
      expect(kept).toHaveLength(1);
      expect(ssoSession.token).toBeTruthy();
      expect((await adminTab.call().session.current())?.id).toBe(second.id);
    });

    it("is refused while the setting is off", async () => {
      await administrator.call().admin.stepUp({ password: PASSWORD });
      expect(
        await refusal(administrator.call().admin.endPasswordAccess()),
      ).toBe("sso_required");
    });
  });

  describe("what can no longer be taken away", () => {
    it("keeps the last provider, and lets one of two go", async () => {
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      expect(await refusal(clearSaml(db, env, adminId))).toBe(
        "sso_last_provider",
      );
      await db
        .insertInto("instanceOidc")
        .values({
          id: true,
          issuer: "https://idp.example.org",
          clientId: "c",
          clientSecretCiphertext: Buffer.from("x"),
          clientSecretNonce: Buffer.from("y"),
        })
        .execute();
      clearOidcCache(db);
      await clearOidc(db, env, adminId);
      expect(await refusal(clearSaml(db, env, adminId))).toBe(
        "sso_last_provider",
      );
    });

    it("counts a provider the environment holds whole, and only whole", async () => {
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      const oidcVariables = {
        OIDC_ISSUER: "https://idp.example.org",
        OIDC_CLIENT_ID: "c",
        OIDC_CLIENT_SECRET: "s",
        OIDC_REDIRECT_URL: "https://grid.example.org/auth/oidc/callback",
      };
      const samlVariables = {
        SAML_ENTRY_POINT: "https://idp.example.org/sso",
        SAML_ISSUER: "urn:grid:test",
        SAML_CERT: "unused",
        SAML_CALLBACK_URL: "https://grid.example.org/auth/saml/acs",
      };
      const holding = (variables: Record<string, string>): Env => ({
        ...env,
        ...variables,
      });
      // Each provider with one of its variables left out.
      const halves = [oidcVariables, samlVariables].flatMap((whole) =>
        Object.keys(whole).map((left) =>
          Object.fromEntries(
            Object.entries(whole).filter(([name]) => name !== left),
          ),
        ),
      );
      const refused: unknown[] = [];
      for (const half of halves) {
        refused.push(await refusal(clearSaml(db, holding(half), adminId)));
      }
      expect(refused).toEqual(halves.map(() => "sso_last_provider"));
      expect(
        await refusal(clearSaml(db, holding(oidcVariables), adminId)),
      ).toBe("accepted");
      await provider();
      expect(
        await refusal(clearSaml(db, holding(samlVariables), adminId)),
      ).toBe("accepted");
    });

    it("lets the last provider go once the setting is off", async () => {
      await writeSettings(db, adminId, { ssoOnly: false });
      await clearSaml(db, env, adminId);
      expect(
        await db.selectFrom("instanceSaml").select("id").execute(),
      ).toEqual([]);
    });

    it("keeps the last administrator who has a password", async () => {
      const ssoAdmin = (
        await db
          .insertInto("users")
          .values({
            email: address("sso-admin"),
            displayName: "SSO admin",
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
      await giveInstanceRole(db, ssoAdmin, "administrator");
      const others = await db
        .selectFrom("users as u")
        .innerJoin("passwordHashes as p", "p.userId", "u.id")
        .select("u.id")
        .where(isAdminOf("u.id"))
        .where("u.id", "<>", adminId)
        .execute();
      for (const other of others) {
        await giveInstanceRole(db, other.id, "administrator", false);
      }
      await writeSettings(db, adminId, { ssoOnly: true });
      expect(
        await refusal(setUserAdmin(db, ssoAdmin, adminId, false, undefined)),
      ).toBe("sso_last_password_admin");
      expect(await refusal(setUserDisabled(db, ssoAdmin, adminId, true))).toBe(
        "sso_last_password_admin",
      );
      await writeSettings(db, adminId, { ssoOnly: false });
      await setUserAdmin(db, ssoAdmin, adminId, false, undefined);
      await setUserAdmin(db, ssoAdmin, adminId, true, undefined);
      expect((await readSettings(db)).ssoOnly).toBe(false);
    });

    it("turns on only with an administrator who has a password, and keeps them from the provider", async () => {
      // Another administrator signs in through the provider only: the
      // instance is not left without one, it is left without a way in.
      const ssoAdmin = await db
        .insertInto("users")
        .values({ email: address("provided-admin"), displayName: "Provided" })
        .returning("id")
        .executeTakeFirstOrThrow();
      await giveInstanceRole(db, ssoAdmin.id, "administrator");
      const others = await db
        .selectFrom("users as u")
        .innerJoin("passwordHashes as p", "p.userId", "u.id")
        .select("u.id")
        .where(isAdminOf("u.id"))
        .where("u.id", "<>", adminId)
        .execute();
      for (const other of others) {
        await giveInstanceRole(db, other.id, "administrator", false);
      }
      const { hash } = await db
        .selectFrom("passwordHashes")
        .select("hash")
        .where("userId", "=", adminId)
        .executeTakeFirstOrThrow();
      await db
        .deleteFrom("passwordHashes")
        .where("userId", "=", adminId)
        .execute();
      const none = await refusal(
        saveInstanceSettings(deps(), actor(), { ssoOnly: true }),
      );
      await db
        .insertInto("passwordHashes")
        .values({ userId: adminId, hash })
        .execute();
      await saveInstanceSettings(deps(), actor(), { ssoOnly: true });
      const provider = {
        db,
        actorId: adminId,
        baseUrl: "https://grid.example.org/scim/v2",
        adminEmails: undefined,
      };
      const scimType = (call: Promise<unknown>) =>
        call.then(
          () => "accepted",
          (error: unknown) => (error as { scimType?: string }).scimType,
        );
      const deactivated = await scimType(
        patchScimUserById(provider, adminId, [
          { op: "replace", path: "active", value: false },
        ]),
      );
      const removed = await scimType(deleteScimUser(provider, adminId));
      const left = await db
        .selectFrom("users")
        .select(["disabledAt", "deprovisionedAt"])
        .where("id", "=", adminId)
        .executeTakeFirstOrThrow();
      // Once on, saved again (a script that applies a whole
      // configuration), it is not asked again.
      await db
        .deleteFrom("passwordHashes")
        .where("userId", "=", adminId)
        .execute();
      const again = await refusal(
        saveInstanceSettings(deps(), actor(), { ssoOnly: true }),
      );
      await db
        .insertInto("passwordHashes")
        .values({ userId: adminId, hash })
        .execute();
      expect({ none, deactivated, removed, left, again }).toEqual({
        none: "sso_password_admin_required",
        deactivated: "mutability",
        removed: "mutability",
        left: { disabledAt: null, deprovisionedAt: null },
        again: "accepted",
      });
    });

    it("lets one of two administrators with a password go", async () => {
      const second = await person("second-admin", true);
      await writeSettings(db, adminId, { ssoOnly: true });
      await setUserAdmin(db, adminId, second.id, false, undefined);
      const row = await db
        .selectFrom("users")
        .select(isAdminOf("users.id").as("isAdmin"))
        .where("id", "=", second.id)
        .executeTakeFirstOrThrow();
      expect(row.isAdmin).toBe(false);
    });
  });
});
