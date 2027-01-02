/**
 * Handing a leaving person's work over (ROADMAP #21): the bases they alone
 * own, the automations and webhooks they made where the successor may
 * manage them, and their API tokens revoked when asked.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode as code,
  signUpProved,
} from "../trpc/caller.test-helpers.js";
import { withAudit } from "./audit-context.js";
import { ERASED_USER_ID } from "./erasure.js";
import {
  addLocalGroupMember,
  createLocalGroup,
  setGroupRole,
} from "../scim/groups.js";
import { ownerIds } from "./base-owners.js";
import { setMemberRole } from "./members.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";

describe("handing a leaving person's work over", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let adminId = "";
  let leaId = "";
  let samId = "";
  let ottoId = "";
  let solo = { baseId: "", tableId: "" };
  let ottos = { baseId: "", tableId: "" };
  let joint = "";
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
  const admin = browser();
  const lea = browser();
  const otto = browser();
  const at = (name: string) => `${name}-${suffix}@example.org`;
  const authorOf = async (kind: "automations" | "webhooks", name: string) =>
    kind === "automations"
      ? (
          await db
            .selectFrom("automations")
            .select("createdBy")
            .where("name", "=", name)
            .executeTakeFirstOrThrow()
        ).createdBy
      : (
          await db
            .selectFrom("webhooks")
            .select("createdBy")
            .where("name", "=", name)
            .executeTakeFirstOrThrow()
        ).createdBy;
  const ownersOf = async (baseId: string) =>
    (
      await db
        .selectFrom("attributions")
        .select("userId")
        .where("scope", "=", "base")
        .where("scopeId", "=", baseId)
        .where("role", "=", "owner")
        .execute()
    )
      .map((row) => row.userId)
      .sort();
  const automation = (tableId: string, name: string) =>
    withAudit(db, { userId: leaId, tableId, source: "web" }, (tx) =>
      tx
        .insertInto("automations")
        .values({
          tableId,
          name,
          trigger: JSON.stringify({ type: "manual" }),
          actions: JSON.stringify([]),
          createdBy: leaId,
        })
        .execute(),
    );
  const webhook = (tableId: string, name: string) =>
    withAudit(db, { userId: leaId, tableId, source: "web" }, (tx) =>
      tx
        .insertInto("webhooks")
        .values({
          tableId,
          name,
          kind: "http",
          target: "https://hooks.example.org/in",
          events: ["row.created"],
          secretCiphertext: Buffer.alloc(1),
          secretNonce: Buffer.alloc(1),
          createdBy: leaId,
        })
        .execute(),
    );
  const baseWithTable = async (
    page: ReturnType<typeof browser>,
    name: string,
  ) => {
    const baseId = (await page.call().catalog.createBase({ name })).id;
    const tableId = (
      await page.call().catalog.createTable({
        baseId,
        name: "Orders",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    return { baseId, tableId };
  };

  beforeAll(async () => {
    const created = await createTestDatabase("handoff");
    db = created.db;
    close = created.close;
    await admin.signUpFirst({
      email: at("admin"),
      displayName: "Ada Admin",
      password: PASSWORD,
    });
    await enrollTotp(admin);
    await admin.call().admin.stepUp({ password: PASSWORD });
    adminId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", at("admin"))
        .executeTakeFirstOrThrow()
    ).id;
    leaId = await signUpProved(lea, db, {
      email: at("lea"),
      displayName: "Lea Leaving",
      password: PASSWORD,
    });
    await enrollTotp(lea);
    ottoId = await signUpProved(otto, db, {
      email: at("otto"),
      displayName: "Otto Other",
      password: PASSWORD,
    });
    await enrollTotp(otto);
    samId = (
      await db
        .insertInto("users")
        .values({ email: at("sam"), displayName: "Sam Staying" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

    // Lea's own base; a base she owns with Otto; Otto's base, where she
    // once made an automation.
    solo = await baseWithTable(lea, "Solo");
    joint = (await lea.call().catalog.createBase({ name: "Joint" })).id;
    await setMemberRole(db, leaId, {
      baseId: joint,
      userId: ottoId,
      role: "owner",
    });
    ottos = await baseWithTable(otto, "Ottos");
    await automation(solo.tableId, `Remind ${suffix}`);
    await automation(ottos.tableId, `Archive ${suffix}`);
    await webhook(solo.tableId, `Notify ${suffix}`);
    await lea.call().auth.createToken({ name: "script" });
    await lea.call().auth.createToken({ name: "report" });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("says what there is to hand over, names only", async () => {
    expect(await admin.call().admin.handoffInfo({ userId: leaId })).toEqual({
      bases: [{ id: solo.baseId, name: "Solo" }],
      automations: [
        {
          id: expect.any(String) as string,
          name: `Archive ${suffix}`,
          table: "Orders",
          base: "Ottos",
        },
        {
          id: expect.any(String) as string,
          name: `Remind ${suffix}`,
          table: "Orders",
          base: "Solo",
        },
      ],
      webhooks: [
        {
          id: expect.any(String) as string,
          name: `Notify ${suffix}`,
          table: "Orders",
          base: "Solo",
        },
      ],
      tokens: 2,
    });
  });

  it("is an administrator's gesture, on someone else, for someone who stays", async () => {
    const hand = (page: ReturnType<typeof browser>, toUserId: string) =>
      page.call().admin.handOver({ fromUserId: leaId, toUserId });
    expect(await code(lea.call().admin.handoffInfo({ userId: ottoId }))).toBe(
      "access_denied",
    );
    expect(await code(hand(otto, samId))).toBe("access_denied");
    expect(await code(hand(admin, leaId))).toBe("invalid_account");
    expect(await code(hand(admin, ERASED_USER_ID))).toBe("unknown_account");
    expect(
      await code(
        admin.call().admin.handOver({ fromUserId: adminId, toUserId: samId }),
      ),
    ).toBe("invalid_account");
    await db
      .updateTable("users")
      .set({ disabledAt: new Date() })
      .where("id", "=", samId)
      .execute();
    expect(await code(hand(admin, samId))).toBe("unknown_account");
    await db
      .updateTable("users")
      .set({ disabledAt: null })
      .where("id", "=", samId)
      .execute();
    expect(await ownersOf(solo.baseId)).toEqual([leaId]);
  });

  it("hands over the bases they alone own and what the successor may manage", async () => {
    const result = await admin
      .call()
      .admin.handOver({ fromUserId: leaId, toUserId: samId });
    expect(result).toEqual({
      bases: 1,
      automations: {
        moved: 1,
        kept: [
          {
            id: expect.any(String) as string,
            name: `Archive ${suffix}`,
            table: "Orders",
            base: "Ottos",
          },
        ],
      },
      webhooks: { moved: 1, kept: [] },
      tokensRevoked: 0,
    });
    // The successor owns the base; the person's own role is left.
    expect(await ownersOf(solo.baseId)).toEqual([leaId, samId].sort());
    // A base owned with someone else already has an owner who stays.
    expect(await ownersOf(joint)).toEqual([leaId, ottoId].sort());
    expect(await authorOf("automations", `Remind ${suffix}`)).toBe(samId);
    expect(await authorOf("webhooks", `Notify ${suffix}`)).toBe(samId);
    // Sam has no role on Otto's base: that automation stays Lea's.
    expect(await authorOf("automations", `Archive ${suffix}`)).toBe(leaId);
    // Tokens are never moved, and stay until revoked.
    expect(
      await db
        .selectFrom("delegatedAccesses")
        .select("authorId as userId")
        .where("authorId", "in", [leaId, samId])
        .where("revokedAt", "is", null)
        .execute(),
    ).toEqual([{ userId: leaId }, { userId: leaId }]);
    // On the sign-in trail, under the administrator's name.
    expect(
      await db
        .selectFrom("authEvents")
        .select(["userId", "actorId", "method"])
        .where("action", "=", "account_updated")
        .where("detail", "=", "handed_over")
        .execute(),
    ).toEqual([{ userId: leaId, actorId: adminId, method: "admin" }]);
  });

  it("moves what was kept once the successor may manage it, and revokes tokens when asked", async () => {
    await setMemberRole(db, ottoId, {
      baseId: ottos.baseId,
      userId: samId,
      role: "owner",
    });
    const result = await admin.call().admin.handOver({
      fromUserId: leaId,
      toUserId: samId,
      revokeTokens: true,
    });
    expect(result).toEqual({
      // Solo has two owners now: nothing left to hand over there.
      bases: 0,
      automations: { moved: 1, kept: [] },
      webhooks: { moved: 0, kept: [] },
      tokensRevoked: 2,
    });
    expect(await authorOf("automations", `Archive ${suffix}`)).toBe(samId);
    expect(
      await db
        .selectFrom("delegatedAccesses")
        .select("id")
        .where("authorId", "=", leaId)
        .where("revokedAt", "is", null)
        .execute(),
    ).toEqual([]);
    expect(
      await db
        .selectFrom("authEvents")
        .select(["userId", "actorId"])
        .where("action", "=", "tokens_revoked")
        .execute(),
    ).toEqual([{ userId: leaId, actorId: adminId }]);
    // Nothing left: a third time changes nothing, and says so.
    expect(await admin.call().admin.handoffInfo({ userId: leaId })).toEqual({
      bases: [],
      automations: [],
      webhooks: [],
      tokens: 0,
    });
  });

  describe("when a group alone made them an owner", () => {
    /** A base whose owner is a group, and the people in it. */
    const stewarded = async (name: string, ...members: string[]) => {
      const { baseId } = await baseWithTable(otto, name);
      const { id: groupId } = await createLocalGroup(db, adminId, {
        displayName: `${name} ${suffix}`,
        description: null,
      });
      for (const userId of members) {
        await addLocalGroupMember(db, adminId, { groupId, userId });
      }
      await setGroupRole(db, ottoId, { baseId, groupId, role: "owner" });
      await setMemberRole(db, ottoId, {
        baseId,
        userId: ottoId,
        role: "viewer",
      });
      return baseId;
    };
    const member = async (name: string) => {
      const page = browser();
      const id = await signUpProved(page, db, {
        email: at(name),
        displayName: name,
        password: PASSWORD,
      });
      return { id, page };
    };

    it("finds the base as one they own themselves, and hands it over", async () => {
      const { id } = await member("gia");
      const baseId = await stewarded("Harbour", id);
      const harbour = [{ id: baseId, name: "Harbour" }];
      const { admin: asked } = admin.call();
      expect(await asked.eraseInfo({ userId: id })).toMatchObject({
        soleOwnerBases: harbour,
      });
      expect(await asked.handoffInfo({ userId: id })).toMatchObject({
        bases: harbour,
      });
      expect(
        await asked.handOver({ fromUserId: id, toUserId: samId }),
      ).toMatchObject({ bases: 1 });
      expect(await ownerIds(db, baseId)).toEqual([id, samId].sort());
      expect(await asked.eraseInfo({ userId: id })).toMatchObject({
        soleOwnerBases: [],
      });
    });

    it("asks who takes it before the account goes, by another's hand or their own", async () => {
      const { id, page } = await member("hal");
      const baseId = await stewarded("Quay", id);
      expect(await code(page.call().auth.erase({ password: PASSWORD }))).toBe(
        "invalid_owner",
      );
      const erase = (successorEmail?: string) =>
        admin.call().admin.erase({
          userId: id,
          email: at("hal"),
          ...(successorEmail ? { successorEmail } : {}),
        });
      expect(await code(erase())).toBe("invalid_owner");
      await erase(at("sam"));
      expect(await ownerIds(db, baseId)).toEqual([samId]);
    });

    it("finds nothing where someone else of the group stays", async () => {
      const { id } = await member("ivy");
      const other = await member("jon");
      await stewarded("Pier", id, other.id);
      expect(await admin.call().admin.eraseInfo({ userId: id })).toMatchObject({
        soleOwnerBases: [],
      });
    });
  });

  describe("to the administrator who does it", () => {
    const REASON = "Mia left, and nobody else knows the base.";
    const notices = (userId: string) =>
      db
        .selectFrom("notifications")
        .select(["kind", "actorId", "data"])
        .where("userId", "=", userId)
        .orderBy("createdAt", "asc")
        .execute();
    /** Why each role of owner was given on a base, as its trail says. */
    const reasonsOn = async (baseId: string) =>
      (
        await db
          .selectFrom("auditEvents")
          .select(["reason", "newValue"])
          .where("catalogTable", "=", "attributions")
          .where("userId", "=", adminId)
          .orderBy("id")
          .execute()
      )
        .filter(
          (event) =>
            (event.newValue as { scope_id?: string } | null)?.scope_id ===
            baseId,
        )
        .map((event) => event.reason);
    const leaver = async (name: string) => {
      const page = browser();
      const id = await signUpProved(page, db, {
        email: at(name),
        displayName: name,
        password: PASSWORD,
      });
      await enrollTotp(page);
      const { baseId } = await baseWithTable(page, `Base of ${name}`);
      return { id, baseId, base: `Base of ${name}` };
    };

    it("asks why, keeps it on the trail, and tells who owned the base", async () => {
      const mia = await leaver("mia");
      const take = (reason?: string) =>
        admin.call().admin.handOver({
          fromUserId: mia.id,
          toUserId: adminId,
          ...(reason ? { reason } : {}),
        });
      expect(await code(take())).toBe("reason_required");
      expect(await ownersOf(mia.baseId)).toEqual([mia.id]);
      expect(await notices(mia.id)).toEqual([]);

      expect((await take(REASON)).bases).toBe(1);
      expect(await ownersOf(mia.baseId)).toEqual([adminId, mia.id].sort());
      expect(await reasonsOn(mia.baseId)).toEqual([REASON]);
      expect(await notices(mia.id)).toEqual([
        {
          kind: "admin_access",
          actorId: adminId,
          data: {
            baseId: mia.baseId,
            base: mia.base,
            reason: REASON,
            role: "owner",
          },
        },
      ]);
    });

    it("asks why when it deletes the account whose bases it takes", async () => {
      const nia = await leaver("nia");
      const erase = (reason?: string) =>
        admin.call().admin.erase({
          userId: nia.id,
          email: at("nia"),
          successorEmail: at("admin"),
          ...(reason ? { reason } : {}),
        });
      expect(await code(erase())).toBe("reason_required");
      expect(await ownersOf(nia.baseId)).toEqual([nia.id]);
      await erase(REASON);
      expect(await ownersOf(nia.baseId)).toEqual([adminId]);
      expect(await reasonsOn(nia.baseId)).toContain(REASON);
    });

    it("asks nothing for someone else, whom the owner is told of", async () => {
      const ola = await leaver("ola");
      const result = await admin
        .call()
        .admin.handOver({ fromUserId: ola.id, toUserId: samId });
      expect(result.bases).toBe(1);
      expect(await notices(ola.id)).toEqual([
        {
          kind: "owner_named",
          actorId: adminId,
          data: {
            baseId: ola.baseId,
            base: ola.base,
            name: "Sam Staying",
            userId: samId,
          },
        },
      ]);
    });
  });
});
