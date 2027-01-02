/**
 * Who owns a workspace once someone leaves (ADR 0213): an account can
 * always go, its workspace passes to an owner of one of its bases and
 * never to someone who was only let into one, and one that holds nothing
 * goes with its last owner. A base keeps an owner whatever a team loses.
 */
import { randomBytes } from "node:crypto";
import { programAddress } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addLocalGroupMember,
  createLocalGroup,
  setGroupRole,
} from "../scim/groups.js";
import { type BaseWorld, baseWorld } from "../trpc/base-world.test-helpers.js";
import { errorCode } from "../trpc/caller.test-helpers.js";
import { withAudit } from "./audit-context.js";
import { ownerIds } from "./base-owners.js";
import { eraseAccount } from "./erasure.js";
import { handOver } from "./handoff.js";
import { bindRole } from "./members.js";
import { insertBase } from "./schema-ops.js";
import { trashBase } from "./trash.js";
import { moveBaseToWorkspace } from "./workspaces.js";

const suffix = randomBytes(4).toString("hex");

describe("a workspace's owners", () => {
  let world: BaseWorld;
  let db: Database;
  let made = 0;

  beforeAll(async () => {
    world = await baseWorld(`workspace_owners_${suffix}`, "Library");
    db = world.db;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  async function person(name: string) {
    made += 1;
    const email = `person-${made}-${suffix}@example.org`;
    const { id } = await db
      .insertInto("users")
      .values({ email, displayName: name })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { id, email };
  }

  /** An account a program acts as; its id comes before any person's. */
  async function program(name: string) {
    made += 1;
    const { id } = await db
      .insertInto("users")
      .values({
        id: `00000000-0000-4000-8000-${String(made).padStart(12, "0")}`,
        email: programAddress(name, `${made}-${suffix}`),
        displayName: name,
        program: true,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { id };
  }

  async function ownBase(userId: string, name: string) {
    const { id } = await insertBase(db, userId, { name });
    const { workspaceId } = await db
      .selectFrom("bases")
      .select("workspaceId")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    return { id, workspaceId };
  }

  const give = (
    actorId: string,
    userId: string,
    role: "owner" | "editor" | "viewer",
    baseId: string,
  ) =>
    withAudit(db, { userId: actorId, source: "web" }, (tx) =>
      bindRole(tx, userId, role, baseId),
    );

  async function seats(workspaceId: string) {
    const rows = await db
      .selectFrom("workspaceMembers")
      .select(["userId", "role"])
      .where("workspaceId", "=", workspaceId)
      .execute();
    return new Map(rows.map((row) => [row.userId, row.role]));
  }

  const workspaceThere = async (workspaceId: string) =>
    (await db
      .selectFrom("workspaces")
      .select("id")
      .where("id", "=", workspaceId)
      .executeTakeFirst()) !== undefined;

  it("lets someone alone leave once their base is in the trash", async () => {
    const alone = await person("Alone");
    const { id, workspaceId } = await ownBase(alone.id, "Notes");
    expect(await errorCode(eraseAccount(db, alone.id, undefined))).toBe(
      "invalid_owner",
    );
    await trashBase(db, alone.id, id);
    expect(await errorCode(eraseAccount(db, alone.id, undefined))).toBe("ok");
    expect((await seats(workspaceId)).size).toBe(0);
  });

  it("removes with its last owner a workspace that holds nothing", async () => {
    const alone = await person("Alone");
    const { id, workspaceId } = await ownBase(alone.id, "Notes");
    await withAudit(db, { userId: alone.id, source: "web" }, async (tx) => {
      await tx.deleteFrom("attributions").where("scopeId", "=", id).execute();
      await tx.deleteFrom("bases").where("id", "=", id).execute();
    });
    expect(await errorCode(eraseAccount(db, alone.id, undefined))).toBe("ok");
    expect(await workspaceThere(workspaceId)).toBe(false);
  });

  it("lets an administrator erase an account whose workspace holds nothing", async () => {
    const gone = await person("Gone");
    const { id } = await ownBase(gone.id, "Notes");
    await trashBase(db, gone.id, id);
    expect(
      await errorCode(
        eraseAccount(db, gone.id, undefined, {
          actorId: world.ownerId,
          email: gone.email,
        }),
      ),
    ).toBe("ok");
  });

  it("passes to an owner of one of its bases, not to whoever joined first", async () => {
    const leaving = await person("Leaving");
    const reader = await person("Reader");
    const second = await person("Second");
    const { id, workspaceId } = await ownBase(leaving.id, "Plant");
    await give(leaving.id, reader.id, "viewer", id);
    await give(leaving.id, second.id, "owner", id);
    await eraseAccount(db, leaving.id, undefined);
    const left = await seats(workspaceId);
    expect(left.get(second.id)).toBe("owner");
    expect(left.get(reader.id)).toBe("member");
  });

  it("goes to whoever an administrator gives its bases to", async () => {
    const leaving = await person("Leaving");
    const reader = await person("Reader");
    const next = await person("Next");
    const { id, workspaceId } = await ownBase(leaving.id, "Plant");
    await give(leaving.id, reader.id, "viewer", id);
    await eraseAccount(db, leaving.id, undefined, {
      actorId: world.ownerId,
      email: leaving.email,
      successorEmail: next.email,
    });
    const left = await seats(workspaceId);
    expect(left.get(next.id)).toBe("owner");
    expect(left.get(reader.id)).toBe("member");
  });

  it("follows the bases an administrator hands over", async () => {
    const leaving = await person("Leaving");
    const next = await person("Next");
    const { workspaceId } = await ownBase(leaving.id, "Plant");
    await handOver(db, world.ownerId, {
      fromUserId: leaving.id,
      toUserId: next.id,
      revokeTokens: false,
    });
    expect((await seats(workspaceId)).get(next.id)).toBe("owner");
  });

  it("enrols the people of a base it receives", async () => {
    const owner = world.owner.call();
    const { id } = await owner.catalog.createWorkspace({ name: "Annex" });
    const base = await ownBase(world.ownerId, "Moved");
    const reader = await person("Reader");
    await give(world.ownerId, reader.id, "viewer", base.id);
    await owner.catalog.moveBase({ baseId: base.id, workspaceId: id });
    expect((await seats(id)).get(reader.id)).toBe("member");
  });

  it("keeps an owner on a base its team owns", async () => {
    const owner = world.owner.call();
    const base = await ownBase(world.ownerId, "Rota");
    const other = await person("Other");
    await give(world.ownerId, other.id, "owner", base.id);
    const team = await owner.catalog.createTeam({
      workspaceId: base.workspaceId,
      name: "Keepers",
    });
    await owner.catalog.addTeamMember({
      workspaceId: base.workspaceId,
      teamId: team.id,
      userId: other.id,
    });
    await owner.catalog.setGroupRole({
      baseId: base.id,
      groupId: team.id,
      role: "owner",
    });
    // The team alone owns it now.
    await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx
        .deleteFrom("attributions")
        .where("scopeId", "=", base.id)
        .where("userId", "is not", null)
        .execute(),
    );
    expect(
      await errorCode(
        owner.catalog.removeTeamMember({
          workspaceId: base.workspaceId,
          teamId: team.id,
          userId: other.id,
        }),
      ),
    ).toBe("invalid_owner");
    expect(
      await errorCode(
        owner.catalog.removeWorkspaceMember({
          workspaceId: base.workspaceId,
          userId: other.id,
        }),
      ),
    ).toBe("invalid_owner");
    expect(await ownerIds(db, base.id)).toEqual([other.id]);
  });

  it("is run by whoever takes a base nobody runs any more", async () => {
    const ada = await person("Ada");
    const bob = await person("Bob");
    const { id, workspaceId } = await ownBase(ada.id, "Ledger");
    await give(ada.id, bob.id, "editor", id);
    const disable = (disabledAt: Date | null) =>
      db
        .updateTable("users")
        .set({ disabledAt })
        .where("id", "=", ada.id)
        .execute();
    // Someone runs it: a second owner of the base stays a member.
    await give(ada.id, bob.id, "owner", id);
    expect((await seats(workspaceId)).get(bob.id)).toBe("member");
    await disable(new Date());
    await give(world.ownerId, bob.id, "viewer", id);
    expect((await seats(workspaceId)).get(bob.id)).toBe("member");
    await give(world.ownerId, bob.id, "owner", id);
    expect((await seats(workspaceId)).get(bob.id)).toBe("owner");
  });

  it("counts no disabled account among those who run it", async () => {
    const owner = world.owner.call();
    const { workspaceId, id } = await ownBase(world.ownerId, "Roster");
    const asleep = await person("Asleep");
    await give(world.ownerId, asleep.id, "viewer", id);
    await owner.catalog.setWorkspaceMember({
      workspaceId,
      userId: asleep.id,
      role: "owner",
    });
    await db
      .updateTable("users")
      .set({ disabledAt: new Date() })
      .where("id", "=", asleep.id)
      .execute();
    const step = { workspaceId, userId: world.ownerId };
    expect(
      await errorCode(
        owner.catalog.setWorkspaceMember({ ...step, role: "member" }),
      ),
    ).toBe("workspace_keeps_owner");
    expect(await errorCode(owner.catalog.removeWorkspaceMember(step))).toBe(
      "workspace_keeps_owner",
    );
    expect(
      await errorCode(
        owner.catalog.removeWorkspaceMember({
          workspaceId,
          userId: asleep.id,
        }),
      ),
    ).toBe("ok");
  });

  it("is run by no program, made an owner or left as one", async () => {
    const owner = world.owner.call();
    const { workspaceId, id } = await ownBase(world.ownerId, "Feeds");
    const feed = await program("Feed");
    await give(world.ownerId, feed.id, "editor", id);
    const seat = { workspaceId, userId: feed.id };
    expect(
      await errorCode(
        owner.catalog.setWorkspaceMember({ ...seat, role: "owner" }),
      ),
    ).toBe("program_account");
    // Were it one all the same, nobody would be there to run it.
    await withAudit(db, { userId: world.ownerId, source: "test" }, (tx) =>
      tx
        .updateTable("workspaceMembers")
        .set({ role: "owner" })
        .where("workspaceId", "=", workspaceId)
        .where("userId", "=", feed.id)
        .execute(),
    );
    expect(
      await errorCode(
        owner.catalog.setWorkspaceMember({
          workspaceId,
          userId: world.ownerId,
          role: "member",
        }),
      ),
    ).toBe("workspace_keeps_owner");
  });

  it("passes to a person of the group that owns its base, not to its program", async () => {
    const leaving = await person("Departing");
    const { id, workspaceId } = await ownBase(leaving.id, "Depot");
    const staying = await person("Staying");
    const { id: groupId } = await createLocalGroup(db, world.ownerId, {
      displayName: `Depot ${suffix}`,
      description: null,
    });
    for (const { id: userId } of [await program("Depot feed"), staying]) {
      await addLocalGroupMember(db, world.ownerId, { groupId, userId });
    }
    await setGroupRole(db, leaving.id, { baseId: id, groupId, role: "owner" });
    await eraseAccount(db, leaving.id, undefined);
    expect(await seats(workspaceId)).toEqual(new Map([[staying.id, "owner"]]));
  });

  it("lets go a base its owner holds through a group, never one without an owner", async () => {
    const owner = world.owner.call();
    const base = await ownBase(world.ownerId, "Shared");
    const { id: target } = await owner.catalog.createWorkspace({
      name: "Target",
    });
    const own = async (groupId: string) => {
      await owner.catalog.setGroupRole({
        baseId: base.id,
        groupId,
        role: "owner",
      });
      await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
        tx
          .deleteFrom("attributions")
          .where("scopeId", "=", base.id)
          .where("userId", "is not", null)
          .execute(),
      );
    };
    const move = () =>
      errorCode(
        owner.catalog.moveBase({ baseId: base.id, workspaceId: target }),
      );
    const team = await owner.catalog.createTeam({
      workspaceId: base.workspaceId,
      name: "Holders",
    });
    await owner.catalog.addTeamMember({
      workspaceId: base.workspaceId,
      teamId: team.id,
      userId: world.ownerId,
    });
    await own(team.id);
    // The team stays behind: the base would have nobody. Nor does it go.
    expect(await move()).toBe("invalid_owner");
    expect(
      await errorCode(
        owner.catalog.deleteTeam({
          workspaceId: base.workspaceId,
          teamId: team.id,
        }),
      ),
    ).toBe("invalid_owner");
    expect(await ownerIds(db, base.id)).toEqual([world.ownerId]);
    const { id: group } = await createLocalGroup(db, world.ownerId, {
      displayName: `Ops ${suffix}`,
      description: undefined,
    });
    await addLocalGroupMember(db, world.ownerId, {
      groupId: group,
      userId: world.ownerId,
    });
    await own(group);
    expect(await move()).toBe("ok");
    expect(await ownerIds(db, base.id)).toEqual([world.ownerId]);
  });

  it("tells whoever answers for a base who reaches it through a team", async () => {
    const owner = world.owner.call();
    const base = await ownBase(world.ownerId, "Told");
    const keeper = await person("Keeper");
    const reader = await person("Reader");
    await give(world.ownerId, keeper.id, "owner", base.id);
    await give(world.ownerId, reader.id, "viewer", base.id);
    const team = await owner.catalog.createTeam({
      workspaceId: base.workspaceId,
      name: "Crew",
    });
    await owner.catalog.setGroupRole({
      baseId: base.id,
      groupId: team.id,
      role: "editor",
    });
    const seat = {
      workspaceId: base.workspaceId,
      teamId: team.id,
      userId: reader.id,
    };
    await owner.catalog.addTeamMember(seat);
    await owner.catalog.addTeamMember(seat);
    const told = await db
      .selectFrom("notifications")
      .select(["kind", "data"])
      .where("userId", "=", keeper.id)
      .execute();
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      kind: "role_given",
      data: { base: "Told", name: "Reader", group: "Crew", role: "editor" },
    });
  });

  it("is read as the person acted as, and changed only in one's own name", async () => {
    const ada = await person("Ada");
    const { workspaceId } = await ownBase(ada.id, "Hers");
    await db
      .updateTable("sessions")
      .set({
        impersonatedUserId: ada.id,
        impersonateUntil: new Date(Date.now() + 600_000),
      })
      .where("userId", "=", world.ownerId)
      .execute();
    try {
      const { catalog } = world.owner.call();
      expect((await catalog.workspaces()).map((space) => space.id)).toEqual([
        workspaceId,
      ]);
      expect((await catalog.list()).map((base) => base.workspaceRole)).toEqual([
        "owner",
      ]);
      expect(
        await errorCode(
          catalog.updateWorkspace({ workspaceId, name: "Not hers" }),
        ),
      ).toBe("acting_as");
    } finally {
      await db
        .updateTable("sessions")
        .set({ impersonatedUserId: null, impersonateUntil: null })
        .where("userId", "=", world.ownerId)
        .execute();
    }
  });

  it("lets only an owner of the base move it, into a workspace they own", async () => {
    const ada = await person("Ada");
    const base = await ownBase(world.ownerId, "Kept here");
    await give(world.ownerId, ada.id, "editor", base.id);
    const adas = await ownBase(ada.id, "Adas");
    const move = (userId: string, workspaceId: string) =>
      errorCode(
        moveBaseToWorkspace(db, userId, { baseId: base.id, workspaceId }),
      );
    expect(await move(ada.id, adas.workspaceId)).toBe("unknown_base");
    expect(await move(world.ownerId, adas.workspaceId)).toBe(
      "unknown_workspace",
    );
    await give(world.ownerId, ada.id, "owner", base.id);
    expect(await move(ada.id, adas.workspaceId)).toBe("ok");
  });
});
