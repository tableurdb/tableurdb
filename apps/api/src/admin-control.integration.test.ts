/**
 * The instance controls of ADR 0042, through the real tRPC router on a
 * migrated database: the sign-in trail, maintenance, a required second
 * factor, what an administrator does to an account, the trail's retention,
 * and erasure.
 */
import { isAdminOf } from "./auth/instance-roles.js";
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyRing } from "./auth/key-ring.js";
import { csvField } from "./admin-control.js";
import { requestActor } from "./auth/access.js";
import { purgeAuthEvents } from "./auth/auth-events.js";
import { SESSION_COOKIE } from "./auth/session.js";
import { createApiToken } from "./auth/tokens.js";
import { createMadeRole } from "./data/made-roles.js";
import { createInvitation } from "./data/sharing.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import type { Env } from "./env.js";
import { createTestDatabase } from "./test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  signUpProved,
  TEST_IP as IP,
} from "./trpc/caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("instance controls", () => {
  let db: Database;
  let ownerDb: Database;
  let close: (() => Promise<void>) | undefined;
  const hub = {
    closeUser: vi.fn(() => 0),
    closeAllBut: vi.fn(() => 0),
    closeSession: vi.fn(() => 0),
  };
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;

  const browser = browserFactory({ db: () => db, env, hub });
  const code = errorCode;

  async function events(userId?: string) {
    return db
      .selectFrom("authEvents")
      .selectAll()
      .$if(userId !== undefined, (q) => q.where("userId", "=", userId ?? ""))
      .orderBy("occurredAt")
      .orderBy("id")
      .execute();
  }

  const admin = browser();
  const member = browser();
  let adminId = "";
  let memberId = "";
  const memberEmail = `member-${suffix}@example.org`;

  beforeAll(async () => {
    const created = await createTestDatabase("control");
    db = created.db;
    ownerDb = created.owner.db;
    close = created.close;
    // The first account administers the instance.
    await admin.signUpFirst({
      email: `admin-${suffix}@example.org`,
      displayName: "Ada Admin",
      password: PASSWORD,
    });
    // Administration asks for a second factor (ADR 0043).
    await enrollTotp(admin);
    // A sensitive action asks for a proof again (ROADMAP #28): given
    // once here, it stands for the five minutes these tests take.
    await admin.call().admin.stepUp({ password: PASSWORD });
    await signUpProved(member, db, {
      email: memberEmail,
      displayName: "Max Member",
      password: PASSWORD,
    });
    const users = await db
      .selectFrom("users")
      .select(["id", "email", isAdminOf("users.id").as("isAdmin")])
      .execute();
    adminId = users.find((user) => user.isAdmin)?.id ?? "";
    // By its address: the account erased people become is no administrator
    // either.
    memberId = users.find((user) => user.email === memberEmail)?.id ?? "";
    // A name a spreadsheet would run as a formula, as an identity provider
    // may send one (sign-up refuses it).
    await db
      .updateTable("users")
      .set({ displayName: "=HYPERLINK(1)" })
      .where("id", "=", memberId)
      .execute();
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("keeps sign-ins, failures, and sign-outs, with the address", async () => {
    const someone = browser();
    expect(
      await code(
        someone.call().auth.login({ email: memberEmail, password: "wrong" }),
      ),
    ).toBe("invalid_credentials");
    await someone.call().auth.login({ email: memberEmail, password: PASSWORD });
    await someone.call().auth.logout();
    const trail = await events(memberId);
    expect(
      trail.map((event) => [event.action, event.method, event.detail]),
    ).toEqual([
      ["login_success", "password", null],
      ["login_failure", "password", "invalid_credentials"],
      ["login_success", "password", null],
      ["logout", null, null],
    ]);
    expect(trail.every((event) => event.ip === IP)).toBe(true);
    expect(trail.every((event) => event.actorId === null)).toBe(true);
  });

  it("is append-only, but for events past their year", async () => {
    const [first] = await events(memberId);
    await expect(
      db
        .updateTable("authEvents")
        .set({ detail: "forged" })
        .where("id", "=", first?.id ?? "")
        .execute(),
    ).rejects.toThrow(/permission denied/);
    await expect(
      ownerDb
        .updateTable("authEvents")
        .set({ detail: "forged" })
        .where("id", "=", first?.id ?? "")
        .execute(),
    ).rejects.toThrow(/append-only/);
    // The application deletes nothing from it: only the owner's purge does.
    await expect(
      db
        .deleteFrom("authEvents")
        .where("id", "=", first?.id ?? "")
        .execute(),
    ).rejects.toThrow(/permission denied/);
    await expect(
      ownerDb
        .deleteFrom("authEvents")
        .where("id", "=", first?.id ?? "")
        .execute(),
    ).rejects.toThrow(/append-only/);
    await db
      .insertInto("authEvents")
      .values({
        action: "login_success",
        userId: memberId,
        occurredAt: sql<Date>`now() - interval '400 days'`,
      })
      .execute();
    expect(await purgeAuthEvents(db, 365)).toBe(1);
    expect(await purgeAuthEvents(db, 365)).toBe(0);
    // The purge is on the trail itself: what it took, under who chose
    // how long the trail is kept (nobody here: the instance's default).
    const purges = await db
      .selectFrom("authEvents")
      .select(["actorId", "userId", "detail"])
      .where("action", "=", "trail_purged")
      .execute();
    expect(purges).toEqual([{ actorId: null, userId: null, detail: "1" }]);
  });

  it("lets only administrators in during maintenance", async () => {
    const memberToken = (await createApiToken(db, memberId, "script")).token;
    await member.call().auth.login({ email: memberEmail, password: PASSWORD });
    expect(member.jar[SESSION_COOKIE]).toBeTruthy();

    await admin.call().admin.updateSettings({ maintenance: true });
    // The member's session ended, and their sockets were told.
    expect(hub.closeUser).toHaveBeenCalledWith(memberId);
    expect(await code(member.call().catalog.list())).toBe("UNAUTHORIZED");
    expect(
      await code(
        member.call().auth.login({ email: memberEmail, password: PASSWORD }),
      ),
    ).toBe("instance_maintenance");
    // A token works no more than a session.
    expect(
      await code(
        member.call({ authorization: `Bearer ${memberToken}` }).catalog.list(),
      ),
    ).toBe("instance_maintenance");
    expect(
      await code(
        requestActor(db, { authorization: `Bearer ${memberToken}` }, undefined),
      ),
    ).toBe("instance_maintenance");
    // The administrator works on.
    expect(await code(admin.call().catalog.list())).toBe("ok");
    const swept = (await events()).filter(
      (event) =>
        event.action === "session_revoked" && event.detail === "maintenance",
    );
    expect(swept).toHaveLength(1);
    expect(swept[0]?.actorId).toBe(adminId);
    const refused = (await events(memberId)).at(-1);
    expect([refused?.action, refused?.detail]).toEqual([
      "login_failure",
      "instance_maintenance",
    ]);

    await admin.call().admin.updateSettings({ maintenance: false });
    await member.call().auth.login({ email: memberEmail, password: PASSWORD });
    expect(await code(member.call().catalog.list())).toBe("ok");
  });

  it("can require a second factor of every account", async () => {
    const token = (await createApiToken(db, memberId, "required")).token;
    const asMember = () =>
      requestActor(db, { authorization: `Bearer ${token}` }, undefined);
    // What is the person's own asks for the factor too.
    const own = member.call({ authorization: `Bearer ${token}` });
    expect(await code(asMember())).toBe("ok");
    expect(await code(own.notifications.list({}))).toBe("ok");
    expect(await code(own.shortcuts.list())).toBe("ok");
    await admin.call().admin.updateSettings({ mfaScope: "everyone" });
    expect(await code(asMember())).toBe("mfa_enrollment_required");
    expect(await code(own.notifications.list({}))).toBe(
      "mfa_enrollment_required",
    );
    expect(await code(own.shortcuts.list())).toBe("mfa_enrollment_required");
    await admin.call().admin.updateSettings({ mfaScope: "owners" });
    expect(await code(asMember())).toBe("ok");
    expect(await code(own.notifications.list({}))).toBe("ok");
  });

  it("keeps a setting written as text", async () => {
    await admin.call().admin.updateSettings({
      signup: "invite",
      defaultLocale: "fr",
    });
    expect(await member.call().auth.instance()).toMatchObject({
      signup: "invite",
      defaultLocale: "fr",
    });
    await admin.call().admin.updateSettings({
      signup: "open",
      defaultLocale: "en",
    });
  });

  it("shows and clears the banner", async () => {
    await admin.call().admin.updateSettings({ banner: "  Upgrade at 18:00  " });
    expect((await member.call().auth.instance()).banner).toBe(
      "Upgrade at 18:00",
    );
    await admin.call().admin.updateSettings({ banner: null });
    expect((await member.call().auth.instance()).banner).toBeNull();
  });

  it("acts on an account, and names the administrator who did", async () => {
    await member.call().auth.login({ email: memberEmail, password: PASSWORD });
    const sessions = await admin.call().admin.sessions({});
    const theirs = sessions.sessions.find((s) => s.userId === memberId);
    expect(theirs?.mine).toBe(false);
    expect(sessions.sessions.some((s) => s.mine)).toBe(true);
    await admin.call().admin.endSession({ sessionId: theirs?.id ?? "" });
    expect(await code(member.call().catalog.list())).toBe("UNAUTHORIZED");

    await createApiToken(db, memberId, "leaked");
    expect(
      (await admin.call().admin.revokeTokens({ userId: memberId })).count,
    ).toBeGreaterThan(0);
    expect(
      await code(admin.call().admin.clearFactors({ userId: adminId })),
    ).toBe("invalid_account");
    await admin.call().admin.clearFactors({ userId: memberId });
    expect(
      await code(admin.call().admin.endUserSessions({ userId: adminId })),
    ).toBe("invalid_account");

    // Bound to a provider's subject, the account is listed so, and an
    // administrator lets it bind again (an account made again there).
    await db
      .insertInto("ssoIdentities")
      .values({
        provider: "oidc",
        issuer: "https://idp.example.org",
        subject: "member-1",
        userId: memberId,
      })
      .execute();
    const signOn = async () =>
      (await admin.call().admin.users({ offset: 0, limit: 100 })).users.find(
        (user) => user.id === memberId,
      )?.signOn;
    expect(await signOn()).toBe(true);
    expect(
      await code(admin.call().admin.unlinkSignOn({ userId: adminId })),
    ).toBe("invalid_account");
    expect(
      (await admin.call().admin.unlinkSignOn({ userId: memberId })).count,
    ).toBe(1);
    expect(await signOn()).toBe(false);

    const page = await admin.call().admin.authAudit({ userId: memberId });
    const byAdmin = page.events.filter((event) => event.actorId === adminId);
    expect(byAdmin.map((event) => event.action).sort()).toEqual([
      "factors_cleared",
      "session_revoked",
      "sso_unlinked",
      "tokens_revoked",
    ]);
    expect(byAdmin.every((event) => event.actorName === "Ada Admin")).toBe(
      true,
    );
    expect(page.retentionDays).toBe(365);
  });

  it("ends every session of one account, and says so only when there was one", async () => {
    const first = browser();
    const second = browser();
    for (const session of [first, second]) {
      await session
        .call()
        .auth.login({ email: memberEmail, password: PASSWORD });
    }
    const ended = async () =>
      (await events(memberId)).filter(
        (event) => event.detail === "admin_revoke_user",
      );
    const before = (await ended()).length;
    expect(
      (await admin.call().admin.endUserSessions({ userId: memberId })).count,
    ).toBe(2);
    expect([
      await code(first.call().catalog.list()),
      await code(second.call().catalog.list()),
      await code(admin.call().catalog.list()),
    ]).toEqual(["UNAUTHORIZED", "UNAUTHORIZED", "ok"]);
    const written = await ended();
    expect(written.slice(before)).toEqual([
      expect.objectContaining({
        action: "session_revoked",
        actorId: adminId,
        method: "admin",
      }),
    ]);
    expect(
      (await admin.call().admin.endUserSessions({ userId: memberId })).count,
    ).toBe(0);
    expect(await ended()).toHaveLength(written.length);
  });

  it("walks both trails page by page, each event once either way, past events of one instant", async () => {
    type Page = { events: { id: string }[]; next: string | null };
    const walk = async (read: (cursor?: string) => Promise<Page>) => {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 100; page += 1) {
        const got = await read(cursor);
        seen.push(...got.events.map((event) => event.id));
        if (!got.next) return seen;
        cursor = got.next;
      }
      throw new Error("the walk does not end");
    };
    // Every event a transaction writes shares its instant.
    const baseId = (await insertBase(db, adminId, { name: `Pages ${suffix}` }))
      .id;
    const tableId = (
      await insertTable(db, adminId, {
        baseId,
        name: "Pages",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    await admin.call().rows.insertMany({
      tableId,
      rows: [{ title: "one" }, { title: "two" }, { title: "three" }],
    });
    await db
      .insertInto("authEvents")
      .values(
        ["one", "two", "three"].map((detail) => ({
          action: "login_failure" as const,
          userId: memberId,
          method: "password",
          detail,
        })),
      )
      .execute();
    const changes = (direction: "asc" | "desc") => (cursor?: string) =>
      admin.call().admin.audit({
        tableId,
        action: "insert",
        direction,
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
    const signIns = (direction: "asc" | "desc") => (cursor?: string) =>
      admin.call().admin.authAudit({
        userId: memberId,
        direction,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
    const whole = {
      changes: (
        await admin
          .call()
          .admin.audit({ tableId, action: "insert", limit: 200 })
      ).events.map((event) => event.id),
      signIns: (
        await admin.call().admin.authAudit({ userId: memberId, limit: 200 })
      ).events.map((event) => event.id),
    };
    expect(whole.changes).toHaveLength(3);
    expect(whole.signIns.length).toBeGreaterThan(3);
    expect({
      changes: [await walk(changes("desc")), await walk(changes("asc"))],
      signIns: [await walk(signIns("desc")), await walk(signIns("asc"))],
    }).toEqual({
      changes: [whole.changes, [...whole.changes].reverse()],
      signIns: [whole.signIns, [...whole.signIns].reverse()],
    });
    expect(
      await code(
        admin.call().admin.authAudit({ cursor: "2026-12-09T10:00:00.000Z" }),
      ),
    ).toBe("BAD_REQUEST");
  });

  it("reads the sign-in trail by kind and by time", async () => {
    const all = (
      await admin.call().admin.authAudit({ userId: memberId, limit: 200 })
    ).events;
    const failures = await admin.call().admin.authAudit({
      userId: memberId,
      action: "login_failure",
      limit: 200,
    });
    expect(failures.events.map((event) => event.id)).toEqual(
      all
        .filter((event) => event.action === "login_failure")
        .map((event) => event.id),
    );
    // The page says an instant to the millisecond, the trail keeps the
    // microsecond: the window ends just before the last millisecond.
    const times = [...new Set(all.map((event) => event.occurredAt))].sort();
    expect(times.length).toBeGreaterThan(3);
    const from = times[1] ?? "";
    const last = times.at(-1) ?? "";
    const to = `${new Date(Date.parse(last) - 1).toISOString().slice(0, -1)}999Z`;
    const within = await admin
      .call()
      .admin.authAudit({ userId: memberId, from, to, limit: 200 });
    expect(within.events.map((event) => event.id)).toEqual(
      all
        .filter((event) => event.occurredAt >= from && event.occurredAt < last)
        .map((event) => event.id),
    );
  });

  it("revokes every API token of the instance at once", async () => {
    const theirs = (await createApiToken(db, memberId, "script")).token;
    const mine = (await createApiToken(db, adminId, "mine")).token;
    // Who a request carrying the token acts as: no one once revoked.
    const asToken = async (token: string) =>
      (await requestActor(db, { authorization: `Bearer ${token}` }, undefined))
        ?.user.id;
    expect(await asToken(theirs)).toBe(memberId);
    // An administrator's action alone.
    await member.call().auth.login({ email: memberEmail, password: PASSWORD });
    expect(await code(member.call().admin.revokeAllTokens())).toBe(
      "access_denied",
    );
    expect(await asToken(theirs)).toBe(memberId);

    expect(
      (await admin.call().admin.revokeAllTokens()).count,
    ).toBeGreaterThanOrEqual(2);
    expect(await asToken(theirs)).toBeUndefined();
    expect(await asToken(mine)).toBeUndefined();
    // Each account that had one is told, with who did it.
    for (const userId of [memberId, adminId]) {
      const revoked = (await events(userId)).filter(
        (event) =>
          event.action === "tokens_revoked" && event.detail === "every_token",
      );
      expect(revoked).toHaveLength(1);
      expect(revoked[0]?.actorId).toBe(adminId);
    }
  });

  it("exports the trail and access as CSV a spreadsheet cannot run", async () => {
    const trail = await admin
      .call()
      .admin.exportAuthAudit({ userId: memberId });
    expect(trail.csv.startsWith("\ufeffoccurredAt,action,method")).toBe(true);
    expect(trail.csv).toContain(IP);
    const access = await admin.call().admin.accessReport();
    const line = access.csv
      .split("\r\n")
      .find((row) => row.startsWith(memberEmail));
    expect(line).toContain("'=HYPERLINK(1)");
    // The last sign-in comes from the trail; the roles of Administration
    // come after it, none here.
    expect(line).toMatch(/,\d{4}-\d{2}-\d{2}T[^,]+,$/);
    expect(csvField('a "quote", here')).toBe('"a ""quote"", here"');
    expect(csvField("-1")).toBe("'-1");
  });

  it("says of a file shorter than its trail that it is, and goes on from there", async () => {
    // One transaction's events share their instant: no date parts them.
    const at = new Date("2001-02-03T04:05:06.000Z");
    const span = { from: at.toISOString(), to: at.toISOString(), limit: 2 };
    await db
      .insertInto("authEvents")
      .values(
        ["a", "b", "c"].map((detail) => ({
          action: "login_failure" as const,
          detail,
          occurredAt: at,
        })),
      )
      .execute();
    await db
      .insertInto("auditEvents")
      .values(
        ["a", "b", "c"].map((reason) => ({
          action: "update" as const,
          userId: memberId,
          reason,
          occurredAt: at,
        })),
      )
      .execute();
    const cut = `${at.toISOString()},cut,`;
    for (const part of [
      (cursor?: string) =>
        admin.call().admin.exportAuthAudit({ ...span, cursor }),
      (cursor?: string) => admin.call().admin.exportAudit({ ...span, cursor }),
    ]) {
      const first = await part();
      expect(first.more).toMatchObject({ at: at.toISOString(), events: 2 });
      const lines = first.csv.split("\r\n");
      expect(lines).toHaveLength(4);
      // Under the same columns as the events, and the last.
      expect(lines[3]?.split(",")).toHaveLength(
        lines[0]?.split(",").length ?? 0,
      );
      expect(lines[3]).toContain(cut);
      expect(lines[3]).toContain(
        "This file ends after 2 events: the trail goes on.",
      );
      const rest = await part(first.more?.next);
      expect(rest.more).toBeNull();
      expect(rest.csv).not.toContain(",cut,");
      expect(rest.csv.split("\r\n")).toHaveLength(2);
      const held = [...lines.slice(1, 3), ...rest.csv.split("\r\n").slice(1)];
      expect(held.map((line) => /,([abc]),/.exec(line)?.[1]).sort()).toEqual([
        "a",
        "b",
        "c",
      ]);
    }
  });

  it("keeps one live invitation per base and address", async () => {
    const base = await insertBase(db, adminId, { name: "Sales" });
    for (const role of ["viewer", "editor"] as const) {
      await createInvitation(db, {
        baseId: base.id,
        email: "Guest@Example.org",
        role,
        invitedBy: adminId,
      });
    }
    const pending = await admin.call().admin.invitations();
    const theirs = pending.invitations.filter(
      (invitation) => invitation.email === "guest@example.org",
    );
    expect(theirs.map((invitation) => invitation.role)).toEqual(["editor"]);
    await admin
      .call()
      .admin.withdrawInvitation({ invitationId: theirs[0]?.id ?? "" });
    expect((await admin.call().admin.invitations()).invitations).toHaveLength(
      0,
    );
  });

  it("names a role made here in the list of invitations", async () => {
    const base = await insertBase(db, adminId, { name: "Care" });
    const nurse = await createMadeRole(db, adminId, {
      name: `Nurse ${suffix}`,
      permissions: ["rows.read", "rows.write"],
    });
    for (const role of ["viewer", nurse] as const) {
      await createInvitation(db, {
        baseId: base.id,
        email: `${typeof role === "string" ? role : "nurse"}@example.org`,
        role,
        invitedBy: adminId,
      });
    }
    const { invitations } = await admin.call().admin.invitations();
    expect(
      invitations
        .filter((invitation) => invitation.baseId === base.id)
        .map(({ email, role, madeName }) => [email, role, madeName]),
    ).toEqual([
      ["nurse@example.org", null, nurse.name],
      ["viewer@example.org", "viewer", null],
    ]);
  });

  it("forgets who and where when the account is erased", async () => {
    await member.call().auth.login({ email: memberEmail, password: PASSWORD });
    const before = await events(memberId);
    expect(before.length).toBeGreaterThan(0);
    await member.call().auth.erase({ password: PASSWORD });
    const ids = before.map((event) => event.id);
    const after = await db
      .selectFrom("authEvents")
      .selectAll()
      .where("id", "in", ids)
      .execute();
    expect(after).toHaveLength(before.length);
    expect(after.every((event) => event.userId === null)).toBe(true);
    expect(after.every((event) => event.ip === null)).toBe(true);
  });
});
