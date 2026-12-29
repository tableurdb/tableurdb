/**
 * Deleting one's own account asks the proof a sensitive action asks: the
 * password and the authenticator's code when the account has them, a
 * recent sign-in where neither can be asked, and never an API token.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "./key-ring.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  nextTotp,
  signUpProved,
} from "../trpc/caller.test-helpers.js";
import { FRESH_SIGN_IN_MS, proveOwnAccount } from "./own-account-proof.js";
import {
  accountWith,
  FACTOR_PASSWORD,
  type FactorShape,
} from "./factor-accounts.test-helpers.js";
import { SESSION_COOKIE, createSession } from "./session.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("deleting one's own account", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });

  const account = (email: string) =>
    db
      .selectFrom("users")
      .select(["id", "failedSignIns"])
      .where("email", "=", email)
      .executeTakeFirst();

  beforeAll(async () => {
    const created = await createTestDatabase("own-account-proof");
    db = created.db;
    close = created.close;
    // The instance's administrator: the accounts below are ordinary ones.
    await browser().signUpFirst({
      email: `admin-${suffix}@example.org`,
      displayName: "Admin",
      password: PASSWORD,
    });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("asks the password, counts a wrong one, and never takes a token", async () => {
    const email = `carol-${suffix}@example.org`;
    const carol = browser();
    await signUpProved(carol, db, {
      email,
      displayName: "Carol",
      password: PASSWORD,
    });
    // Nothing given: refused, and nothing was guessed.
    expect(await errorCode(carol.call().auth.erase({}))).toBe(
      "invalid_credentials",
    );
    expect((await account(email))?.failedSignIns).toBe(0);
    // A guess counts toward the lock, as one at sign-in does.
    expect(
      await errorCode(
        carol.call().auth.erase({ password: "not the password at all" }),
      ),
    ).toBe("invalid_credentials");
    expect((await account(email))?.failedSignIns).toBe(1);

    // Her token, with the right password: a token does not act on the account.
    const { token } = await carol.call().auth.createToken({ name: "script" });
    expect(
      await errorCode(
        browser()
          .call({ authorization: `Bearer ${token}` })
          .auth.erase({ password: PASSWORD }),
      ),
    ).toBe("access_denied");
    expect(await account(email)).toBeDefined();

    await carol.call().auth.erase({ password: PASSWORD });
    expect(await account(email)).toBeUndefined();
  });

  it("asks the authenticator's code too when the account has one", async () => {
    const email = `dave-${suffix}@example.org`;
    const dave = browser();
    await signUpProved(dave, db, {
      email,
      displayName: "Dave",
      password: PASSWORD,
    });
    const secret = await enrollTotp(dave);
    expect(
      await errorCode(dave.call().auth.erase({ password: PASSWORD })),
    ).toBe("invalid_credentials");
    expect((await account(email))?.failedSignIns).toBe(0);
    expect(
      await errorCode(
        dave.call().auth.erase({ password: PASSWORD, factorCode: "000000" }),
      ),
    ).toBe("invalid_credentials");
    expect((await account(email))?.failedSignIns).toBe(1);

    await dave
      .call()
      .auth.erase({ password: PASSWORD, factorCode: nextTotp(secret) });
    expect(await account(email)).toBeUndefined();
  });

  it("takes a recent sign-in for an account that has no password", async () => {
    // As an account its identity provider signs in: no password here.
    const email = `erin-${suffix}@example.org`;
    const { id } = await db
      .insertInto("users")
      .values({ email, displayName: "Erin" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const erin = browser();
    erin.jar[SESSION_COOKIE] = (await createSession(db, id)).token;

    // Signed in too long ago: sign in again.
    await db
      .updateTable("sessions")
      .set({ createdAt: new Date(Date.now() - FRESH_SIGN_IN_MS - 60_000) })
      .where("userId", "=", id)
      .execute();
    expect(await errorCode(erin.call().auth.erase({}))).toBe(
      "fresh_sign_in_required",
    );
    expect(await account(email)).toBeDefined();

    await db
      .updateTable("sessions")
      .set({ createdAt: new Date() })
      .where("userId", "=", id)
      .execute();
    await erin.call().auth.erase({});
    expect(await account(email)).toBeUndefined();
  });

  it("takes no guess from a locked account", async () => {
    const email = `frank-${suffix}@example.org`;
    const frank = browser();
    await signUpProved(frank, db, {
      email,
      displayName: "Frank",
      password: PASSWORD,
    });
    await db
      .updateTable("users")
      .set({ lockedAt: new Date(), failedSignIns: 10 })
      .where("email", "=", email)
      .execute();
    expect(
      await errorCode(frank.call().auth.erase({ password: PASSWORD })),
    ).toBe("account_locked");
    expect(await account(email)).toBeDefined();
  });
  describe("by what the account signs in with", () => {
    const now = new Date("2026-12-09T08:00:00.000Z");
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const stale = ago(FRESH_SIGN_IN_MS + 1);
    const prove = async (
      shape: FactorShape,
      startedAt: Date | null,
      proof: (account: { code: () => string }) => {
        password?: string;
        factorCode?: string;
      },
    ) => {
      const account = await accountWith(db, env.AUTH_ENCRYPTION_KEY, shape);
      return proveOwnAccount(db, env.AUTH_ENCRYPTION_KEY, {
        userId: account.id,
        startedAt,
        proof: proof(account),
        now,
      });
    };
    const typed = () => ({ password: FACTOR_PASSWORD });

    it("asks what the account has, and says which is missing", async () => {
      expect({
        password: await prove({ password: true }, now, () => ({})),
        code: await prove({ password: true, totp: true }, now, typed),
      }).toEqual({ password: "missing", code: "missing" });
    });

    it("takes the password and the code however old the sign-in", async () => {
      expect({
        password: await prove({ password: true }, stale, typed),
        both: await prove({ password: true, totp: true }, stale, (account) => ({
          ...typed(),
          factorCode: account.code(),
        })),
        withPasskey: await prove(
          { password: true, totp: true, passkey: true },
          stale,
          (account) => ({ ...typed(), factorCode: account.code() }),
        ),
      }).toEqual({ password: "ok", both: "ok", withPasskey: "ok" });
    });

    it("asks a recent sign-in where the second factor cannot be typed", async () => {
      // A passkey or a code by email: the sign-in alone checks them.
      expect({
        passkey: await prove({ password: true, passkey: true }, stale, typed),
        email: await prove({ password: true, email: true }, stale, typed),
        recentPasskey: await prove(
          { password: true, passkey: true },
          ago(FRESH_SIGN_IN_MS),
          typed,
        ),
      }).toEqual({ passkey: "stale", email: "stale", recentPasskey: "ok" });
    });

    it("asks a recent sign-in, and a known one, of an account with no password", async () => {
      expect({
        unknown: await prove({}, null, () => ({})),
        stale: await prove({}, stale, () => ({})),
        justInTime: await prove({}, ago(FRESH_SIGN_IN_MS), () => ({})),
      }).toEqual({ unknown: "stale", stale: "stale", justInTime: "ok" });
    });
  });
});
