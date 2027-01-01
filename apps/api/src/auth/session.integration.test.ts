/**
 * Every way of signing in ends by opening a session: what it refuses
 * there, and what a token of no live session is given, against a real
 * database.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import {
  enrollTotp,
  nextTotp,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { hashPassword } from "./argon2.js";
import { createResetLink } from "./password-reset.js";
import {
  createSession,
  findSession,
  hashSessionToken,
  findSessionUser,
  renewSession,
  revokeSession,
  SESSION_COOKIE,
} from "./session.js";
import { createSignupRequest } from "./signup-requests.js";

const suffix = randomBytes(6).toString("hex");

describe("opening a session", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let userId = "";
  let disabledId = "";

  const account = async (name: string, disabledAt: Date | null) =>
    (
      await db
        .insertInto("users")
        .values({
          email: `${name}-${suffix}@example.org`,
          displayName: name,
          disabledAt,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  const sessionsOf = (id: string) =>
    db.selectFrom("sessions").select("id").where("userId", "=", id).execute();

  beforeAll(async () => {
    const created = await createTestDatabase("session_open");
    db = created.db;
    close = created.close;
    userId = await account("ada", null);
    disabledId = await account("bo", new Date());
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("refuses a disabled account, and one that is not there", async () => {
    await expect(createSession(db, disabledId)).rejects.toMatchObject({
      code: "account_disabled",
    });
    await expect(
      createSession(db, disabledId, { provider: "oidc" }),
    ).rejects.toMatchObject({ code: "account_disabled" });
    await expect(
      createSession(db, "00000000-0000-4000-8000-00000000abcd"),
    ).rejects.toMatchObject({ code: "account_disabled" });
    expect(await sessionsOf(disabledId)).toEqual([]);
  });

  it("refuses a sign-on whose provider's session has ended, and ends with it", async () => {
    await expect(
      createSession(db, userId, {
        provider: "oidc",
        mustEndAt: new Date(Date.now() - 1_000),
      }),
    ).rejects.toMatchObject({ code: "challenge_expired" });
    expect(await sessionsOf(userId)).toEqual([]);
    const end = new Date(Date.now() + 60_000);
    const opened = await createSession(db, userId, {
      provider: "oidc",
      mustEndAt: end,
    });
    expect(opened.expiresAt.getTime()).toBe(end.getTime());
    expect((await findSessionUser(db, opened.token))?.id).toBe(userId);
  });

  it("renews and drops nothing for a token of no live session", async () => {
    const opened = await createSession(db, userId);
    const unknown = randomBytes(32).toString("base64url");
    for (const token of [undefined, "short", unknown]) {
      expect(await findSession(db, token)).toBeNull();
      expect(await revokeSession(db, token)).toBeNull();
      expect(await findSessionUser(db, token)).toBeNull();
    }
    expect((await findSessionUser(db, opened.token))?.id).toBe(userId);
    expect(await revokeSession(db, opened.token)).toMatchObject({ userId });
    expect(await findSessionUser(db, opened.token)).toBeNull();
  });

  it("renews from the call's own read, never lowering an end nor reviving one", async () => {
    const endOf = async (id: string) =>
      (
        await db
          .selectFrom("sessions")
          .select("expiresAt")
          .where("id", "=", id)
          .executeTakeFirst()
      )?.expiresAt;
    const nearEnd = async () => {
      const opened = await createSession(db, userId);
      await db
        .updateTable("sessions")
        .set({ expiresAt: new Date(Date.now() + 60_000) })
        .where("tokenHash", "=", hashSessionToken(opened.token))
        .execute();
      const found = await findSession(db, opened.token);
      if (!found) throw new Error("no session");
      return found;
    };

    // Far from its end, a session is left as it is.
    const fresh = await createSession(db, userId);
    const far = await findSession(db, fresh.token);
    expect(far?.expiresAt.getTime()).toBe(fresh.expiresAt.getTime());
    expect(far && (await renewSession(db, far))).toBeNull();

    // Near it, its end moves on, and to no earlier one than another call
    // set meanwhile.
    const found = await nearEnd();
    const now = new Date();
    const next = await renewSession(db, found, now);
    expect(next?.getTime()).toBeGreaterThan(found.expiresAt.getTime());
    expect((await endOf(found.id))?.getTime()).toBe(next?.getTime());
    expect(
      await renewSession(db, found, new Date(now.getTime() - 10_000)),
    ).toBeNull();
    expect((await endOf(found.id))?.getTime()).toBe(next?.getTime());

    // One that ended, or was ended, after the read stays so.
    const lapsed = await nearEnd();
    const past = new Date(Date.now() - 1_000);
    await db
      .updateTable("sessions")
      .set({ expiresAt: past })
      .where("id", "=", lapsed.id)
      .execute();
    expect(await renewSession(db, lapsed)).toBeNull();
    expect((await endOf(lapsed.id))?.getTime()).toBe(past.getTime());
    const revoked = await nearEnd();
    await db.deleteFrom("sessions").where("id", "=", revoked.id).execute();
    expect(await renewSession(db, revoked)).toBeNull();
    expect(await endOf(revoked.id)).toBeUndefined();
  });
});

describe("a browser that signs in over a session it has", () => {
  const PASSWORD = "correct horse battery staple";
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  /** Who was signed in there before, and is no more. */
  let before = "";
  const browser = plainBrowsers(() => db);
  const address = (name: string) => `${name}-${suffix}@example.org`;

  /** Opens a session of who was there before, as this browser's own. */
  const signedInBefore = async (page: TestBrowser) => {
    page.jar[SESSION_COOKIE] = (await createSession(db, before)).token;
  };
  const openSessions = async () =>
    (await db.selectFrom("sessions").select("userId").execute()).map(
      ({ userId }) => userId,
    );

  beforeAll(async () => {
    const created = await createTestDatabase("session_replaced");
    db = created.db;
    close = created.close;
    before = (
      await db
        .insertInto("users")
        .values({ email: address("before"), displayName: "Before" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  }, 120_000);

  beforeEach(async () => {
    await db.deleteFrom("sessions").execute();
  });

  afterAll(async () => {
    await close?.();
  });

  it("ends it with a password, and with the second step", async () => {
    const page = browser();
    const account = { email: address("cora"), password: PASSWORD };
    await signedInBefore(page);
    const id = await signUpProved(page, db, {
      ...account,
      displayName: "Cora",
    });
    expect(await openSessions()).toEqual([id]);

    const secret = await enrollTotp(page);
    expect(await page.call().auth.login(account)).toMatchObject({
      status: "mfa",
    });
    expect(await openSessions()).toEqual([]);
    expect(page.jar[SESSION_COOKIE]).toBe("");
    // Signed in meanwhile from another tab.
    await signedInBefore(page);
    await page.call().auth.totp.verify({ code: nextTotp(secret) });
    expect(await openSessions()).toEqual([id]);
  });

  it("ends it with a sign-up's link, and with a link for a new password", async () => {
    const page = browser();
    const email = address("dina");
    const request = await createSignupRequest(db, {
      email,
      displayName: "Dina",
      passwordHash: await hashPassword(PASSWORD),
    });
    await signedInBefore(page);
    await page
      .call()
      .auth.confirmSignup({ token: request?.token ?? "", password: PASSWORD });
    const { id } = await db
      .selectFrom("users")
      .select("id")
      .where("email", "=", email)
      .executeTakeFirstOrThrow();
    expect(await openSessions()).toEqual([id]);

    // The browser is left signed out: nobody's session stays behind it.
    await signedInBefore(page);
    const link = await createResetLink(db, {
      userId: id,
      createdBy: null,
      ttlMs: 60_000,
    });
    await page
      .call()
      .auth.resetPassword({ token: link.token, password: `${PASSWORD} two` });
    expect(page.jar[SESSION_COOKIE]).toBe("");
    expect(await openSessions()).toEqual([]);
  });

  it("keeps it when the sign-in is refused", async () => {
    const page = browser();
    await signedInBefore(page);
    await expect(
      page
        .call()
        .auth.login({ email: address("cora"), password: "not the password" }),
    ).rejects.toThrow();
    expect(await openSessions()).toEqual([before]);
    expect((await page.call().session.current())?.id).toBe(before);
  });
});
