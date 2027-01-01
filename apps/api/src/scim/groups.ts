/**
 * Groups and the roles bases give them (ADR 0038, ADR 0070). A member's
 * access comes as a role binding of the group's: every check that reads
 * bindings sees it, and it follows the group's members and roles here, in
 * the same transaction. A null provider is a local group Administration
 * keeps; `scim` means an identity provider owns the membership.
 */
import { AppError, type Given, labelSchema } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type ExpressionBuilder, sql } from "kysely";
import { z } from "zod";
import { endOfChanged } from "../data/attributions.js";
import { type AuditTx, withAudit } from "../data/audit-context.js";
import { ERASED_USER_ID } from "../data/erasure.js";
import { assertOwnersLeft, ownedThroughGroups } from "../data/base-owners.js";
import { type GroupBaseRole, rolesOfGroup } from "../data/group-roles.js";
import { basesReached, liveBase, liveTable } from "../data/live.js";
import { givenColumns, givenOf, MADE_COLUMNS } from "../data/made-roles.js";
import { postgresCode } from "../data/pg-error.js";

const descriptionSchema = z.string().trim().max(500).nullable().optional();

function descriptionOf(
  value: string | null | undefined,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value.length === 0) return null;
  return value;
}

export const createLocalGroupInputSchema = z
  .object({
    displayName: labelSchema,
    description: descriptionSchema,
  })
  .strict()
  .transform((input) => ({
    ...input,
    description: descriptionOf(input.description),
  }));

export const updateLocalGroupInputSchema = z
  .object({
    groupId: z.uuid(),
    /** Left out, each stays as it is, whoever set it (ADR 0311). */
    displayName: labelSchema.optional(),
    description: descriptionSchema,
  })
  .strict()
  .transform((input) => ({
    ...input,
    description: descriptionOf(input.description),
  }));

export const localGroupMemberInputSchema = z
  .object({
    groupId: z.uuid(),
    userId: z.uuid(),
  })
  .strict();

type CreateLocalGroupInput = z.infer<typeof createLocalGroupInputSchema>;
type UpdateLocalGroupInput = z.infer<typeof updateLocalGroupInputSchema>;

/** True when Administration owns the group's membership. */
export function isLocalGroup(provider: string | null): boolean {
  return provider === null;
}

/** The instance's groups, for administrators and for sharing a base. */
export async function listGroups(db: Database, workspaceId?: string) {
  const query = db
    .selectFrom("groups as g")
    .select([
      "g.id",
      "g.displayName",
      "g.description",
      "g.externalId",
      "g.provider",
      sql<number>`(select count(*)::int from group_members m where m.group_id = g.id)`.as(
        "members",
      ),
      // The bases it reaches now, by a role on each or on some of its tables.
      basesReached(sql<boolean>`r.group_id = g.id`).as("bases"),
    ])
    .$if(workspaceId === undefined, (qb) =>
      qb.where("g.workspaceId", "is", null),
    )
    .$if(workspaceId !== undefined, (qb) =>
      qb.where((eb) =>
        eb.or([
          eb("g.workspaceId", "is", null),
          eb("g.workspaceId", "=", workspaceId ?? ""),
        ]),
      ),
    )
    .orderBy(sql`lower(g.display_name)`)
    .limit(1_000);
  return query.execute();
}

/**
 * One group with its members, the bases it has a role on, and the tables
 * it has one on, which those who manage each base give.
 */
export async function getGroup(db: Database, groupId: string) {
  const group = await db
    .selectFrom("groups")
    .select([
      "id",
      "displayName",
      "description",
      "externalId",
      "provider",
      "createdAt",
      "updatedAt",
    ])
    .where("id", "=", groupId)
    .where("workspaceId", "is", null)
    .executeTakeFirst();
  if (!group) throw new AppError("unknown_group");
  const [members, roles, tables] = await Promise.all([
    db
      .selectFrom("groupMembers as m")
      .innerJoin("users as u", "u.id", "m.userId")
      .select(["u.id as userId", "u.displayName", "u.email"])
      .where("m.groupId", "=", groupId)
      .where("u.id", "<>", ERASED_USER_ID)
      .orderBy(sql`lower(u.display_name)`)
      .execute(),
    db
      .selectFrom("attributions as r")
      .innerJoin("bases as b", "b.id", "r.scopeId")
      .leftJoin("madeRoles as made", "made.id", "r.madeRoleId")
      .select([
        "b.id as baseId",
        "b.name as baseName",
        "r.role",
        "r.endsAt",
        "made.id as madeId",
        "made.name as madeName",
        "made.permissions as madePermissions",
      ])
      .where("r.groupId", "=", groupId)
      .where("r.scope", "=", "base")
      .where(liveRole)
      .where(liveBase("b"))
      .orderBy(sql`lower(b.name)`)
      .execute(),
    db
      .selectFrom("attributions as r")
      .innerJoin("dataTables as t", "t.id", "r.scopeId")
      .innerJoin("bases as b", "b.id", "t.baseId")
      .leftJoin("madeRoles as made", "made.id", "r.madeRoleId")
      .select([
        "b.id as baseId",
        "b.name as baseName",
        "t.id as tableId",
        "t.name as tableName",
        "r.role",
        "r.rowFilter",
        "r.fieldAccess",
        "r.viewIds",
        "r.endsAt",
        "made.id as madeId",
        "made.name as madeName",
        "made.permissions as madePermissions",
      ])
      .where("r.groupId", "=", groupId)
      .where("r.scope", "=", "table")
      .where(liveRole)
      .where(liveBase("b"))
      .where(liveTable("t"))
      .orderBy(sql`lower(b.name)`)
      .orderBy(sql`lower(t.name)`)
      .execute(),
  ]);
  return {
    ...group,
    members,
    roles: roles.map((row) => ({
      baseId: row.baseId,
      baseName: row.baseName,
      role: givenOf(row),
      endsAt: row.endsAt?.toISOString() ?? null,
    })),
    tables: tables.map((row) => ({
      baseId: row.baseId,
      baseName: row.baseName,
      tableId: row.tableId,
      tableName: row.tableName,
      role: givenOf(row),
      ruled:
        row.rowFilter !== null ||
        row.fieldAccess !== null ||
        row.viewIds !== null,
      endsAt: row.endsAt?.toISOString() ?? null,
    })),
  };
}

/** A group's role that gives something now, read as `r`. */
function liveRole(eb: ExpressionBuilder<{ r: { endsAt: Date | null } }, "r">) {
  return eb.or([
    eb("r.endsAt", "is", null),
    eb("r.endsAt", ">", sql<Date>`now()`),
  ]);
}

/** The groups a base gives a role to, with their member counts. */
export async function listGroupRoles(db: Database, baseId: string) {
  const rows = await db
    .selectFrom("attributions as r")
    .innerJoin("groups as g", "g.id", "r.groupId")
    .leftJoin("madeRoles as m", "m.id", "r.madeRoleId")
    .select([
      "g.id as groupId",
      "g.displayName",
      "r.role",
      "r.endsAt",
      ...MADE_COLUMNS,
      sql<number>`(select count(*)::int from group_members gm where gm.group_id = g.id)`.as(
        "members",
      ),
    ])
    .where("r.scope", "=", "base")
    .where("r.scopeId", "=", baseId)
    // A role that has ended gives nothing, and is no longer listed.
    .where((eb) =>
      eb.or([
        eb("r.endsAt", "is", null),
        eb("r.endsAt", ">", sql<Date>`now()`),
      ]),
    )
    .orderBy(sql`lower(g.display_name)`)
    .execute();
  return rows.map((row) => ({
    groupId: row.groupId,
    displayName: row.displayName,
    members: row.members,
    role: givenOf(row),
    /** When the group's role on the base ends (ADR 0146), or null. */
    endsAt: row.endsAt ? new Date(row.endsAt).toISOString() : null,
  }));
}

/**
 * Gives a group a role on a base, changes it, or takes it back (`null`):
 * one attribution, which reaches its members as they are (ADR 0131).
 */
export async function setGroupRole(
  db: Database,
  actorId: string,
  input: { baseId: string; groupId: string; role: Given | null },
): Promise<{ previous: Given | null }> {
  return withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    // The base stays locked, so a move into another workspace cannot land
    // between the check and the role.
    const base = await tx
      .selectFrom("bases")
      .select(["id", "workspaceId"])
      .where("id", "=", input.baseId)
      .where(liveBase())
      .forUpdate()
      .executeTakeFirst();
    const group = await tx
      .selectFrom("groups")
      .select(["id", "workspaceId"])
      .where("id", "=", input.groupId)
      .executeTakeFirst();
    if (!base || !group) {
      throw new AppError(base ? "unknown_group" : "unknown_base");
    }
    // A team reaches only the bases of its own workspace.
    if (group.workspaceId !== null && group.workspaceId !== base.workspaceId) {
      throw new AppError("unknown_group");
    }
    const owned = await ownedThroughGroups(tx, [input.groupId]);
    const before = await tx
      .selectFrom("attributions as r")
      .leftJoin("madeRoles as m", "m.id", "r.madeRoleId")
      .select((eb) => [
        "r.id",
        "r.role",
        liveRole(eb).as("live"),
        ...MADE_COLUMNS,
      ])
      .where("r.groupId", "=", input.groupId)
      .where("r.scope", "=", "base")
      .where("r.scopeId", "=", input.baseId)
      .executeTakeFirst();
    if (input.role) {
      const given = givenColumns(input.role);
      if (before) {
        await tx
          .updateTable("attributions")
          .set({
            ...given,
            givenBy: actorId,
            endsAt: endOfChanged(input.role),
          })
          .where("id", "=", before.id)
          .execute();
      } else {
        await tx
          .insertInto("attributions")
          .values({
            groupId: input.groupId,
            scope: "base",
            scopeId: input.baseId,
            givenBy: actorId,
            ...given,
          })
          .execute();
      }
    } else if (before) {
      await tx.deleteFrom("attributions").where("id", "=", before.id).execute();
    }
    await assertOwnersLeft(tx, owned);
    // One that has ended gave nothing: given again, it is news.
    return { previous: before?.live ? givenOf(before) : null };
  });
}

async function requireLocalGroup(
  tx: AuditTx | Database,
  groupId: string,
): Promise<{ id: string }> {
  const group = await tx
    .selectFrom("groups")
    .select(["id", "provider", "workspaceId"])
    .where("id", "=", groupId)
    .executeTakeFirst();
  if (!group || group.workspaceId !== null) throw new AppError("unknown_group");
  if (!isLocalGroup(group.provider)) throw new AppError("group_provisioned");
  return { id: group.id };
}

function rethrowNameTaken(error: unknown): never {
  if (postgresCode(error) === "23505") {
    throw new AppError("group_already_exists");
  }
  throw error;
}

/** Makes a local group; membership starts empty. */
export async function createLocalGroup(
  db: Database,
  actorId: string,
  input: CreateLocalGroupInput,
): Promise<{ id: string }> {
  try {
    return await withAudit(
      db,
      { userId: actorId, source: "web" },
      async (tx) => {
        const created = await tx
          .insertInto("groups")
          .values({
            displayName: input.displayName,
            description: input.description ?? null,
            provider: null,
            externalId: null,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        return { id: created.id };
      },
    );
  } catch (error) {
    rethrowNameTaken(error);
  }
}

/** Renames or describes a local group. */
export async function updateLocalGroup(
  db: Database,
  actorId: string,
  input: UpdateLocalGroupInput,
): Promise<void> {
  try {
    await withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
      await requireLocalGroup(tx, input.groupId);
      await tx
        .updateTable("groups")
        .set({
          ...(input.displayName === undefined
            ? {}
            : { displayName: input.displayName }),
          ...(input.description === undefined
            ? {}
            : { description: input.description }),
          updatedAt: new Date(),
        })
        .where("id", "=", input.groupId)
        .execute();
    });
  } catch (error) {
    rethrowNameTaken(error);
  }
}

/** Deletes a local group; its roles and bindings go with it. */
export async function deleteLocalGroup(
  db: Database,
  actorId: string,
  groupId: string,
): Promise<void> {
  await withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    await requireLocalGroup(tx, groupId);
    const owned = await ownedThroughGroups(tx, [groupId]);
    await tx.deleteFrom("groups").where("id", "=", groupId).execute();
    await assertOwnersLeft(tx, owned);
  });
}

async function requireActiveAccount(
  tx: AuditTx,
  userId: string,
): Promise<void> {
  const account = await tx
    .selectFrom("users")
    .select("id")
    .where("id", "=", userId)
    .where("id", "<>", ERASED_USER_ID)
    .where("deprovisionedAt", "is", null)
    .where("disabledAt", "is", null)
    .executeTakeFirst();
  if (!account) throw new AppError("unknown_account");
}

/**
 * Adds an active account to a local group; bindings follow at once. Says
 * which bases the member now reaches: by the group's role on the base, or
 * (`role` null) by its roles on some of its tables only.
 */
export async function addLocalGroupMember(
  db: Database,
  actorId: string,
  input: { groupId: string; userId: string },
): Promise<{ roles: GroupBaseRole[] }> {
  return withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    await requireLocalGroup(tx, input.groupId);
    await requireActiveAccount(tx, input.userId);
    const added = await tx
      .insertInto("groupMembers")
      .values({ groupId: input.groupId, userId: input.userId })
      .onConflict((conflict) =>
        conflict.columns(["groupId", "userId"]).doNothing(),
      )
      .returning("userId")
      .executeTakeFirst();
    // None for someone who was a member already.
    return { roles: added ? await rolesOfGroup(tx, input.groupId) : [] };
  });
}

/** Removes a member from a local group: its roles stop reaching them. */
export async function removeLocalGroupMember(
  db: Database,
  actorId: string,
  input: { groupId: string; userId: string },
): Promise<void> {
  await withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    await requireLocalGroup(tx, input.groupId);
    const owned = await ownedThroughGroups(tx, [input.groupId]);
    await tx
      .deleteFrom("groupMembers")
      .where("groupId", "=", input.groupId)
      .where("userId", "=", input.userId)
      .execute();
    await assertOwnersLeft(tx, owned);
  });
}
