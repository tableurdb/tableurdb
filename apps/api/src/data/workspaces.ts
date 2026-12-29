/**
 * Workspaces above bases (ADR 0209). Membership here does not grant a role
 * on a base: a base is still reached only by an attribution. A team is a
 * group of one workspace, given a role on a base the same way as any group.
 */
import { AppError } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { assertNoProgram } from "../auth/instance-roles.js";
import { liveAttribution, rolesInBase } from "./attributions.js";
import { type AuditTx, withAudit } from "./audit-context.js";
import {
  assertOwnersLeft,
  lockedOwners,
  ownedThroughGroups,
  ownerIds,
} from "./base-owners.js";
import { ERASED_USER_ID } from "./erasure.js";
import { type GroupBaseRole, rolesOfGroup } from "./group-roles.js";
import { postgresCode } from "./pg-error.js";

/** An id no team has: a list that must match nothing. */
const NO_TEAM = "00000000-0000-0000-0000-000000000000";

/**
 * The bases someone reaches: a role of theirs or of a group they are in,
 * on the base or on one of its tables, not ended. Read once for a whole
 * list: asked base by base, each base read every role again.
 */
function basesReachedBy(userId: string) {
  return sql<string>`
    select coalesce(t.base_id, a.scope_id)
    from attributions a
    left join data_tables t on a.scope = 'table' and t.id = a.scope_id
    where (a.user_id = ${userId}
      or a.group_id in (select group_id from group_members where user_id = ${userId}))
      and (a.ends_at is null or a.ends_at > now())
      and a.scope in ('base', 'table')`;
}

/** Where a new base goes: a workspace named, or the one another base is in. */
export type BasePlace = {
  /** One its maker is in; refused otherwise. */
  workspaceId?: string | undefined;
  /** The base it is read from: the same workspace, if its maker is in it. */
  besideBaseId?: string | undefined;
};

export async function workspaceForNewBase(
  tx: AuditTx,
  userId: string,
  place: BasePlace,
): Promise<string> {
  const { workspaceId, besideBaseId } = place;
  if (workspaceId !== undefined) {
    if (!(await heldForMember(tx, userId, workspaceId))) {
      throw new AppError("unknown_workspace");
    }
    return workspaceId;
  }
  if (besideBaseId !== undefined) {
    const beside = await tx
      .selectFrom("bases")
      .select("workspaceId")
      .where("id", "=", besideBaseId)
      .executeTakeFirst();
    if (beside && (await heldForMember(tx, userId, beside.workspaceId))) {
      return beside.workspaceId;
    }
  }
  // The oldest they own: a caller that names none, as every one did
  // before workspaces, keeps making bases where it made them.
  const owned = await tx
    .selectFrom("workspaceMembers as m")
    .innerJoin("workspaces as w", "w.id", "m.workspaceId")
    .select("m.workspaceId")
    .where("m.userId", "=", userId)
    .where("m.role", "=", "owner")
    .orderBy("w.createdAt")
    .orderBy("w.id")
    .forKeyShare("w")
    .executeTakeFirst();
  if (owned) return owned.workspaceId;
  // No name of its own: one taken from the base would tell whoever joins
  // the workspace later of a base they may not open.
  const created = await tx
    .insertInto("workspaces")
    .values({ name: null, createdBy: userId })
    .returning("id")
    .executeTakeFirstOrThrow();
  await tx
    .insertInto("workspaceMembers")
    .values({ workspaceId: created.id, userId, role: "owner" })
    .execute();
  return created.id;
}

/**
 * Whether the person is in the workspace, which is then held until the
 * base is in it: a deletion waits, then is refused.
 */
async function heldForMember(
  tx: AuditTx,
  userId: string,
  workspaceId: string,
): Promise<boolean> {
  const seat = await tx
    .selectFrom("workspaceMembers as m")
    .innerJoin("workspaces as w", "w.id", "m.workspaceId")
    .select("m.role")
    .where("m.workspaceId", "=", workspaceId)
    .where("m.userId", "=", userId)
    .forKeyShare("w")
    .executeTakeFirst();
  return seat !== undefined;
}

/** Makes someone an owner of the workspace, whether or not they were in it. */
async function makeOwner(
  tx: AuditTx,
  workspaceId: string,
  userId: string,
): Promise<void> {
  await tx
    .insertInto("workspaceMembers")
    .values({ workspaceId, userId, role: "owner" })
    .onConflict((conflict) =>
      conflict.columns(["workspaceId", "userId"]).doUpdateSet({
        role: "owner",
      }),
    )
    .execute();
}

/**
 * The workspace's owners who can still sign in: one whose account is
 * disabled runs it for nobody, as for a base, nor does a program.
 */
async function activeOwners(
  tx: AuditTx,
  workspaceId: string,
): Promise<string[]> {
  const rows = await tx
    .selectFrom("workspaceMembers as m")
    .innerJoin("users as u", "u.id", "m.userId")
    .select("m.userId")
    .where("m.workspaceId", "=", workspaceId)
    .where("m.role", "=", "owner")
    .where("u.disabledAt", "is", null)
    .where("u.program", "=", false)
    .execute();
  return rows.map((row) => row.userId);
}

/**
 * Whoever is given a role on a base joins its workspace, an owner of it
 * staying one. Whoever comes to own a base of a workspace nobody runs any
 * more runs it: `leaving` is an owner about to go, who no longer counts.
 */
export async function joinWorkspace(
  tx: AuditTx,
  input: {
    baseId: string;
    userId: string;
    ownsBase: boolean;
    leaving?: string;
  },
): Promise<void> {
  const { baseId, userId, ownsBase, leaving } = input;
  if (userId === ERASED_USER_ID) return;
  const base = await tx
    .selectFrom("bases")
    .select("workspaceId")
    .where("id", "=", baseId)
    .executeTakeFirst();
  if (!base) return;
  await tx
    .insertInto("workspaceMembers")
    .values({ workspaceId: base.workspaceId, userId, role: "member" })
    .onConflict((oc) => oc.columns(["workspaceId", "userId"]).doNothing())
    .execute();
  if (!ownsBase) return;
  const owners = await activeOwners(tx, base.workspaceId);
  if (owners.every((id) => id === leaving)) {
    await makeOwner(tx, base.workspaceId, userId);
  }
}

/**
 * Whoever holds a role of their own on the base, or on one of its tables
 * only, joins its workspace.
 */
export async function enrolHolders(tx: AuditTx, baseId: string): Promise<void> {
  await tx
    .insertInto("workspaceMembers")
    .columns(["workspaceId", "userId", "role"])
    .expression(
      rolesInBase(tx, baseId)
        .innerJoin("bases as b", (join) => join.on("b.id", "=", baseId))
        .select([
          "b.workspaceId",
          sql<string>`a.user_id`.as("userId"),
          sql<string>`'member'`.as("role"),
        ])
        .distinct()
        .where("a.userId", "is not", null)
        .where("a.userId", "<>", ERASED_USER_ID),
    )
    .onConflict((oc) => oc.columns(["workspaceId", "userId"]).doNothing())
    .execute();
}

/**
 * Holds the workspace until the transaction ends, so two changes of its
 * owners wait for each other. Says whether it is still there.
 */
async function holdWorkspace(
  tx: AuditTx,
  workspaceId: string,
): Promise<boolean> {
  const row = await tx
    .selectFrom("workspaces")
    .select("id")
    .where("id", "=", workspaceId)
    .forNoKeyUpdate()
    .executeTakeFirst();
  return row !== undefined;
}

/** The workspace held, for one of its owners: nobody else changes it. */
async function holdOwnWorkspace(
  tx: AuditTx,
  workspaceId: string,
  userId: string,
): Promise<void> {
  const there = await holdWorkspace(tx, workspaceId);
  const seat = await tx
    .selectFrom("workspaceMembers")
    .select("role")
    .where("workspaceId", "=", workspaceId)
    .where("userId", "=", userId)
    .executeTakeFirst();
  if (!there || seat?.role !== "owner") {
    throw new AppError("unknown_workspace");
  }
}

/** Refuses a workspace the person is not in, before a job is queued for it. */
export async function assertInWorkspace(
  db: Database,
  userId: string,
  workspaceId: string | undefined,
): Promise<void> {
  if (workspaceId === undefined) return;
  const seat = await db
    .selectFrom("workspaceMembers")
    .select("role")
    .where("workspaceId", "=", workspaceId)
    .where("userId", "=", userId)
    .executeTakeFirst();
  if (!seat) throw new AppError("unknown_workspace");
}

export async function listWorkspaces(db: Database, userId: string) {
  const rows = await db
    .selectFrom("workspaceMembers as m")
    .innerJoin("workspaces as w", "w.id", "m.workspaceId")
    // The bases of each they open: a role on one base tells nothing of
    // the others.
    .leftJoin(
      (eb) =>
        eb
          .selectFrom("bases")
          .select(["workspaceId", sql<string>`count(*)`.as("bases")])
          .where("deletedAt", "is", null)
          .where(sql<boolean>`id in (${basesReachedBy(userId)})`)
          .groupBy("workspaceId")
          .as("held"),
      (join) => join.onRef("held.workspaceId", "=", "w.id"),
    )
    .select(["w.id", "w.name", "w.description", "m.role", "held.bases"])
    .where("m.userId", "=", userId)
    .orderBy("w.createdAt")
    .orderBy("w.id")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    role: row.role,
    bases: Number(row.bases ?? 0),
  }));
}

export async function createWorkspace(
  db: Database,
  userId: string,
  input: { name: string; description?: string },
): Promise<{ id: string }> {
  return withAudit(db, { userId, source: "web" }, async (tx) => {
    const created = await tx
      .insertInto("workspaces")
      .values({
        name: input.name,
        description: input.description ?? null,
        createdBy: userId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await tx
      .insertInto("workspaceMembers")
      .values({ workspaceId: created.id, userId, role: "owner" })
      .execute();
    return { id: created.id };
  });
}

/**
 * A workspace as one of its people reads it. Its owners see who is in it
 * and every team, to manage them. A member sees themselves and the teams
 * they are in: a role on one base does not tell them who else works in
 * the workspace. Either sees only the bases they reach, and owners how
 * many others it holds, which keep it from being deleted.
 */
export async function readWorkspace(
  db: Database,
  userId: string,
  workspaceId: string,
) {
  const member = await db
    .selectFrom("workspaceMembers as m")
    .innerJoin("workspaces as w", "w.id", "m.workspaceId")
    .select(["w.id", "w.name", "w.description", "m.role"])
    .where("m.workspaceId", "=", workspaceId)
    .where("m.userId", "=", userId)
    .executeTakeFirst();
  if (!member) throw new AppError("unknown_workspace");
  const owner = member.role === "owner";
  const members = await db
    .selectFrom("workspaceMembers as m")
    .innerJoin("users as u", "u.id", "m.userId")
    .select(["u.id", "u.displayName", "u.program", "m.role"])
    .where("m.workspaceId", "=", workspaceId)
    .where("u.id", "<>", ERASED_USER_ID)
    .$if(!owner, (query) => query.where("u.id", "=", userId))
    .orderBy(sql`lower(u.display_name)`)
    .execute();
  const teamMembers = await db
    .selectFrom("groupMembers as gm")
    .innerJoin("groups as g", "g.id", "gm.groupId")
    .select(["gm.groupId", "gm.userId"])
    .where("g.workspaceId", "=", workspaceId)
    .$if(!owner, (query) => query.where("gm.userId", "=", userId))
    .execute();
  const teams = await db
    .selectFrom("groups as g")
    .select(["g.id", "g.displayName", "g.description"])
    .where("g.workspaceId", "=", workspaceId)
    .$if(!owner, (query) =>
      query.where(
        "g.id",
        "in",
        teamMembers.length === 0
          ? [NO_TEAM]
          : teamMembers.map((seat) => seat.groupId),
      ),
    )
    .orderBy(sql`lower(g.display_name)`)
    .execute();
  const held = await db
    .selectFrom("bases")
    .select([
      "id",
      "name",
      sql<boolean>`id in (${basesReachedBy(userId)})`.as("reached"),
    ])
    .where("workspaceId", "=", workspaceId)
    .where("deletedAt", "is", null)
    .orderBy("name")
    .execute();
  const bases = held
    .filter((base) => base.reached)
    .map((base) => ({ id: base.id, name: base.name }));
  return {
    id: member.id,
    name: member.name,
    description: member.description,
    role: member.role,
    members: members.map((row) => ({
      id: row.id,
      displayName: row.displayName,
      role: row.role,
      /** An account a program acts as: it runs nothing (ADR 0269). */
      program: row.program,
    })),
    teams: teams.map((row) => ({
      id: row.id,
      name: row.displayName,
      description: row.description,
      members: teamMembers
        .filter((seat) => seat.groupId === row.id)
        .map((seat) => seat.userId),
    })),
    bases,
    /** Bases of the workspace the reader does not reach: owners only. */
    otherBases: owner ? held.length - bases.length : 0,
  };
}

export async function updateWorkspace(
  db: Database,
  userId: string,
  input: {
    workspaceId: string;
    name?: string;
    description?: string | null;
  },
): Promise<void> {
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    await holdOwnWorkspace(tx, input.workspaceId, userId);
    const changes = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
    };
    if (Object.keys(changes).length === 0) return;
    await tx
      .updateTable("workspaces")
      .set(changes)
      .where("id", "=", input.workspaceId)
      .execute();
  });
}

/**
 * Deletes a workspace that holds no base, in the trash or not, and its
 * teams with it. The change trail keeps what it was.
 */
export async function deleteWorkspace(
  db: Database,
  userId: string,
  workspaceId: string,
): Promise<void> {
  try {
    await withAudit(db, { userId, source: "web" }, async (tx) => {
      await holdOwnWorkspace(tx, workspaceId, userId);
      await tx.deleteFrom("workspaces").where("id", "=", workspaceId).execute();
    });
  } catch (error) {
    // The bases name it: one made meanwhile refuses the deletion too.
    if (postgresCode(error) === "23503") {
      throw new AppError("workspace_has_bases");
    }
    throw error;
  }
}

/** Refuses a change that would leave the workspace with nobody to run it. */
async function assertOtherOwner(
  tx: AuditTx,
  workspaceId: string,
  userId: string,
): Promise<void> {
  const owners = await activeOwners(tx, workspaceId);
  if (owners.every((id) => id === userId)) {
    throw new AppError("workspace_keeps_owner");
  }
}

export async function setWorkspaceMember(
  db: Database,
  actorId: string,
  input: { workspaceId: string; userId: string; role: "owner" | "member" },
): Promise<void> {
  if (input.userId === ERASED_USER_ID) throw new AppError("unknown_account");
  await withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    await holdOwnWorkspace(tx, input.workspaceId, actorId);
    const member = await tx
      .selectFrom("workspaceMembers")
      .select("role")
      .where("workspaceId", "=", input.workspaceId)
      .where("userId", "=", input.userId)
      .executeTakeFirst();
    if (!member) throw new AppError("unknown_account");
    if (input.role === "owner") await assertNoProgram(tx, input.userId);
    if (member.role === "owner" && input.role !== "owner") {
      await assertOtherOwner(tx, input.workspaceId, input.userId);
    }
    await tx
      .updateTable("workspaceMembers")
      .set({ role: input.role })
      .where("workspaceId", "=", input.workspaceId)
      .where("userId", "=", input.userId)
      .execute();
  });
}

export async function removeWorkspaceMember(
  db: Database,
  actorId: string,
  input: { workspaceId: string; userId: string },
): Promise<void> {
  await withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    await holdOwnWorkspace(tx, input.workspaceId, actorId);
    const member = await tx
      .selectFrom("workspaceMembers")
      .select("role")
      .where("workspaceId", "=", input.workspaceId)
      .where("userId", "=", input.userId)
      .executeTakeFirst();
    if (!member) return;
    if (member.role === "owner") {
      await assertOtherOwner(tx, input.workspaceId, input.userId);
    }
    const teams = (
      await tx
        .selectFrom("groupMembers as gm")
        .innerJoin("groups as g", "g.id", "gm.groupId")
        .select("g.id")
        .where("g.workspaceId", "=", input.workspaceId)
        .where("gm.userId", "=", input.userId)
        .execute()
    ).map((team) => team.id);
    if (teams.length > 0) {
      const owned = await ownedThroughGroups(tx, teams);
      await tx
        .deleteFrom("groupMembers")
        .where("userId", "=", input.userId)
        .where("groupId", "in", teams)
        .execute();
      await assertOwnersLeft(tx, owned);
    }
    await tx
      .deleteFrom("workspaceMembers")
      .where("workspaceId", "=", input.workspaceId)
      .where("userId", "=", input.userId)
      .execute();
  });
}

function rethrowTeamName(error: unknown): never {
  if (postgresCode(error) === "23505") {
    throw new AppError("group_already_exists");
  }
  throw error;
}

export async function createTeam(
  db: Database,
  userId: string,
  input: { workspaceId: string; name: string; description?: string },
): Promise<{ id: string }> {
  try {
    return await withAudit(db, { userId, source: "web" }, async (tx) => {
      await holdOwnWorkspace(tx, input.workspaceId, userId);
      const created = await tx
        .insertInto("groups")
        .values({
          displayName: input.name,
          description: input.description ?? null,
          provider: null,
          externalId: null,
          workspaceId: input.workspaceId,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return { id: created.id };
    });
  } catch (error) {
    rethrowTeamName(error);
  }
}

async function teamOf(
  tx: AuditTx,
  workspaceId: string,
  teamId: string,
): Promise<void> {
  const team = await tx
    .selectFrom("groups")
    .select("id")
    .where("id", "=", teamId)
    .where("workspaceId", "=", workspaceId)
    .executeTakeFirst();
  if (!team) throw new AppError("unknown_group");
}

/** Renames a team, or changes what it says of itself. */
export async function updateTeam(
  db: Database,
  userId: string,
  input: {
    workspaceId: string;
    teamId: string;
    name?: string;
    description?: string | null;
  },
): Promise<void> {
  try {
    await withAudit(db, { userId, source: "web" }, async (tx) => {
      await holdOwnWorkspace(tx, input.workspaceId, userId);
      await teamOf(tx, input.workspaceId, input.teamId);
      await tx
        .updateTable("groups")
        .set({
          ...(input.name !== undefined ? { displayName: input.name } : {}),
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
          updatedAt: new Date(),
        })
        .where("id", "=", input.teamId)
        .execute();
    });
  } catch (error) {
    rethrowTeamName(error);
  }
}

/** Deletes a team: the roles it gave go with it, and a base keeps an owner. */
export async function deleteTeam(
  db: Database,
  userId: string,
  input: { workspaceId: string; teamId: string },
): Promise<void> {
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    await holdOwnWorkspace(tx, input.workspaceId, userId);
    await teamOf(tx, input.workspaceId, input.teamId);
    const owned = await ownedThroughGroups(tx, [input.teamId]);
    await tx.deleteFrom("groups").where("id", "=", input.teamId).execute();
    await assertOwnersLeft(tx, owned);
  });
}

/**
 * Adds someone of the workspace to one of its teams. Says which bases the
 * team opens to them, for those who answer for each to be told; none for
 * someone who was in it already.
 */
export async function addTeamMember(
  db: Database,
  actorId: string,
  input: { workspaceId: string; teamId: string; userId: string },
): Promise<{ roles: GroupBaseRole[] }> {
  return withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    await holdOwnWorkspace(tx, input.workspaceId, actorId);
    await teamOf(tx, input.workspaceId, input.teamId);
    const member = await tx
      .selectFrom("workspaceMembers")
      .select("userId")
      .where("workspaceId", "=", input.workspaceId)
      .where("userId", "=", input.userId)
      .where("userId", "<>", ERASED_USER_ID)
      .executeTakeFirst();
    if (!member) throw new AppError("unknown_account");
    const added = await tx
      .insertInto("groupMembers")
      .values({ groupId: input.teamId, userId: input.userId })
      .onConflict((oc) => oc.columns(["groupId", "userId"]).doNothing())
      .returning("userId")
      .executeTakeFirst();
    return { roles: added ? await rolesOfGroup(tx, input.teamId) : [] };
  });
}

export async function removeTeamMember(
  db: Database,
  actorId: string,
  input: { workspaceId: string; teamId: string; userId: string },
): Promise<void> {
  await withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    await holdOwnWorkspace(tx, input.workspaceId, actorId);
    await teamOf(tx, input.workspaceId, input.teamId);
    const owned = await ownedThroughGroups(tx, [input.teamId]);
    await tx
      .deleteFrom("groupMembers")
      .where("groupId", "=", input.teamId)
      .where("userId", "=", input.userId)
      .execute();
    await assertOwnersLeft(tx, owned);
  });
}

/**
 * The account is about to go. Each workspace it alone runs passes to
 * someone who owns a base there, those in use before those in the trash:
 * nobody else was trusted with more than what they were let into. One
 * that holds no base goes with it. One whose bases nobody owns waits for
 * whoever takes one (`joinWorkspace`): an account can always leave.
 */
export async function leaveWorkspaces(
  tx: AuditTx,
  userId: string,
): Promise<void> {
  const run = await tx
    .selectFrom("workspaceMembers")
    .select("workspaceId")
    .where("userId", "=", userId)
    .where("role", "=", "owner")
    .orderBy("workspaceId")
    .execute();
  for (const { workspaceId } of run) {
    if (!(await holdWorkspace(tx, workspaceId))) continue;
    const owners = await activeOwners(tx, workspaceId);
    if (owners.some((id) => id !== userId)) continue;
    const heir = await tx
      .selectFrom("attributions as a")
      .innerJoin("bases as b", "b.id", "a.scopeId")
      .leftJoin("groupMembers as gm", "gm.groupId", "a.groupId")
      .innerJoin("users as u", (join) =>
        join.on(sql<boolean>`u.id = coalesce(a.user_id, gm.user_id)`),
      )
      .select("u.id")
      .where("a.scope", "=", "base")
      .where("a.role", "=", "owner")
      .where("b.workspaceId", "=", workspaceId)
      .where("u.id", "<>", userId)
      .where("u.disabledAt", "is", null)
      .where("u.program", "=", false)
      .where(liveAttribution)
      .orderBy(sql`b.deleted_at is not null`)
      .orderBy("a.createdAt")
      .orderBy("u.id")
      .executeTakeFirst();
    if (heir) {
      await makeOwner(tx, workspaceId, heir.id);
      continue;
    }
    await tx
      .deleteFrom("workspaces as w")
      .where("w.id", "=", workspaceId)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("bases as b")
              .select("b.id")
              .whereRef("b.workspaceId", "=", "w.id"),
          ),
        ),
      )
      .execute();
  }
}

/**
 * Moves a base into a workspace its owner also runs. The teams of the one
 * it leaves lose their roles on it and on its tables, since a team reaches
 * the bases of its own workspace only; an instance's group keeps its own.
 * Whoever holds a role on the base or on one of its tables joins where it
 * goes.
 */
export async function moveBaseToWorkspace(
  db: Database,
  userId: string,
  input: { baseId: string; workspaceId: string },
): Promise<void> {
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    // The workspace, then its bases, as a change to a team holds them: two
    // such changes wait for each other, and neither for a cycle.
    await holdOwnWorkspace(tx, input.workspaceId, userId);
    const owners = await lockedOwners(tx, input.baseId);
    const base = await tx
      .selectFrom("bases")
      .select("workspaceId")
      .where("id", "=", input.baseId)
      .where("deletedAt", "is", null)
      .executeTakeFirst();
    if (!base || !owners.includes(userId)) throw new AppError("unknown_base");
    if (base.workspaceId === input.workspaceId) return;
    await tx
      .deleteFrom("attributions")
      .where("groupId", "in", (eb) =>
        eb
          .selectFrom("groups")
          .select("id")
          .where("workspaceId", "=", base.workspaceId),
      )
      .where((eb) =>
        eb.or([
          eb.and([eb("scope", "=", "base"), eb("scopeId", "=", input.baseId)]),
          eb.and([
            eb("scope", "=", "table"),
            eb(
              "scopeId",
              "in",
              eb
                .selectFrom("dataTables")
                .select("id")
                .where("baseId", "=", input.baseId),
            ),
          ]),
        ]),
      )
      .execute();
    if ((await ownerIds(tx, input.baseId)).length === 0) {
      throw new AppError("invalid_owner");
    }
    await tx
      .updateTable("bases")
      .set({ workspaceId: input.workspaceId })
      .where("id", "=", input.baseId)
      .execute();
    await enrolHolders(tx, input.baseId);
  });
}
