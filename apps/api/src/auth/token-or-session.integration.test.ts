/**
 * A request that names a token answers for that token, against a real
 * database: a browser's session never stands in for one that stopped.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { requestActor } from "./access.js";
import { createSession } from "./session.js";
import { INSTANCE_DEFAULTS } from "@tableurdb/core";
import { writeSettings } from "../settings.js";
import {
  createApiToken,
  listApiTokens,
  namesApiToken,
  revokeApiToken,
} from "./tokens.js";

const suffix = randomBytes(6).toString("hex");

describe("a token beside a session", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let userId = "";
  let cookie = "";

  beforeAll(async () => {
    const created = await createTestDatabase("token_or_session");
    db = created.db;
    close = created.close;
    userId = (
      await db
        .insertInto("users")
        .values({ email: `ada-${suffix}@example.org`, displayName: "Ada" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    cookie = (await createSession(db, userId)).token;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("acts for the token it names, in the token's scope", async () => {
    const { token } = await createApiToken(db, userId, "Reader", {
      readOnly: true,
      days: 1,
    });
    const actor = await requestActor(
      db,
      { authorization: `Bearer ${token}` },
      cookie,
    );
    expect(actor?.scope?.readOnly).toBe(true);
  });

  it("reads a token whatever the case of its scheme", async () => {
    const made = await createApiToken(db, userId, "Lower", {
      days: 1,
      readOnly: true,
    });
    const actor = await requestActor(
      db,
      { authorization: `bearer ${made.token}` },
      undefined,
    );
    expect(actor?.user.id).toBe(userId);
    expect(actor?.scope?.readOnly).toBe(true);
  });

  it("refuses a token that stopped, whatever session is beside it", async () => {
    const made = await createApiToken(db, userId, "Stopped", { days: 1 });
    await revokeApiToken(db, userId, made.id);
    for (const named of [made.token, "tdb_unknown", "not-a-token"]) {
      expect(
        await requestActor(db, { authorization: `Bearer ${named}` }, cookie),
      ).toBeNull();
      expect(
        await requestActor(db, { authorization: `bearer ${named}` }, cookie),
      ).toBeNull();
    }
  });

  it("keeps the session under another scheme, as a proxy's sign-in sends", async () => {
    const actor = await requestActor(
      db,
      { authorization: "Basic dXNlcjpwYXNz" },
      cookie,
    );
    expect(actor?.user.id).toBe(userId);
    expect(actor?.scope).toBeUndefined();
    expect(namesApiToken("Basic dXNlcjpwYXNz")).toBe(false);
    expect(namesApiToken(undefined)).toBe(false);
    expect(namesApiToken("Bearer x")).toBe(true);
  });

  it("keeps the session with no header at all", async () => {
    expect((await requestActor(db, {}, cookie))?.user.id).toBe(userId);
  });

  it("revokes only a token of its own, and takes one already revoked for done", async () => {
    const made = await createApiToken(db, userId, "Once", { days: 1 });
    const revocations = async () =>
      (
        await db
          .selectFrom("authEvents")
          .select("id")
          .where("userId", "=", userId)
          .where("action", "=", "tokens_revoked")
          .execute()
      ).length;
    await revokeApiToken(db, userId, made.id);
    const once = await revocations();
    // From another tab, which still lists it: done, and noted once.
    await revokeApiToken(db, userId, made.id);
    expect(await revocations()).toBe(once);
    // Another person's, named by its id: it stands.
    const otherId = (
      await db
        .insertInto("users")
        .values({ email: `bo-${suffix}@example.org`, displayName: "Bo" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const theirs = await createApiToken(db, otherId, "Theirs", { days: 1 });
    await expect(revokeApiToken(db, userId, theirs.id)).rejects.toMatchObject({
      code: "no_row",
    });
    const actor = await requestActor(
      db,
      { authorization: `Bearer ${theirs.token}` },
      undefined,
    );
    expect(actor?.user.id).toBe(otherId);
  });

  it("lists a token's end as the policy holds it, made shorter since or not", async () => {
    const made = await createApiToken(db, userId, "Long", { days: 30 });
    const { createdAt } = await db
      .selectFrom("delegatedAccesses")
      .select("createdAt")
      .where("id", "=", made.id)
      .executeTakeFirstOrThrow();
    const listed = async () =>
      new Date(
        (await listApiTokens(db, userId)).find((row) => row.id === made.id)
          ?.expiresAt ?? 0,
      ).getTime();
    const day = 86_400_000;
    expect(
      Math.abs((await listed()) - createdAt.getTime() - 30 * day),
    ).toBeLessThan(day);
    await writeSettings(db, userId, { tokenMaxDays: 7 });
    try {
      expect(await listed()).toBe(createdAt.getTime() + 7 * day);
    } finally {
      await writeSettings(db, userId, {
        tokenMaxDays: INSTANCE_DEFAULTS.tokenMaxDays,
      });
    }
  });
});
