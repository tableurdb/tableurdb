/**
 * Who owns a base, and the rule that it keeps an owner who can still sign
 * in: read by the base's members, by the groups and teams that own one,
 * and by what an account leaves behind.
 */
import { AppError } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { liveAttribution } from "./attributions.js";
import type { AuditTx } from "./audit-context.js";
import { liveBase } from "./live.js";

/**
 * Who owns the base, by their own role or a group's, and can still sign
 * in: an owner whose account is disabled runs it for nobody, nor does a
 * program a group counts among its own (ADR 0269), and a base that had
 * someone to run it keeps them.
 */
export async function ownerIds(
  db: Pick<Database, "selectFrom">,
  baseId: string,
): Promise<string[]> {
  const rows = await db
    .selectFrom("attributions as a")
    .leftJoin("groupMembers as gm", "gm.groupId", "a.groupId")
    .innerJoin("users as u", (join) =>
      join.on(sql<boolean>`u.id = coalesce(a.user_id, gm.user_id)`),
    )
    .select("u.id")
    .distinct()
    .where("a.scope", "=", "base")
    .where("a.scopeId", "=", baseId)
    .where("a.role", "=", "owner")
    .where("u.disabledAt", "is", null)
    .where("u.program", "=", false)
    .where(liveAttribution)
    .execute();
  return rows.map((row) => row.id);
}

/**
 * Live bases this account owns, by its own role or a group's, and nobody
 * else who can still sign in owns: those its erasure or its hand-over gives
 * on.
 */
export async function soleOwnerBases(
  db: Database,
  userId: string,
): Promise<{ id: string; name: string }[]> {
  return db
    .selectFrom("bases as b")
    .select(["b.id", "b.name"])
    .where(liveBase("b"))
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("attributions as own")
          .leftJoin("groupMembers as gm", "gm.groupId", "own.groupId")
          .innerJoin("users as u", (join) =>
            join.on(sql<boolean>`u.id = coalesce(own.user_id, gm.user_id)`),
          )
          .select("own.id")
          .whereRef("own.scopeId", "=", "b.id")
          .where("own.scope", "=", "base")
          .where("own.role", "=", "owner")
          .where("u.id", "=", userId)
          .where("u.program", "=", false),
      ),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("attributions as other")
            .leftJoin("groupMembers as gm", "gm.groupId", "other.groupId")
            .innerJoin("users as u", (join) =>
              join.on(sql<boolean>`u.id = coalesce(other.user_id, gm.user_id)`),
            )
            .select("other.id")
            .whereRef("other.scopeId", "=", "b.id")
            .where("other.scope", "=", "base")
            .where("other.role", "=", "owner")
            .where("u.disabledAt", "is", null)
            .where("u.program", "=", false)
            .where("u.id", "<>", userId),
        ),
      ),
    )
    .orderBy("b.name", "asc")
    .execute();
}

/**
 * The base's owners, its row held until the transaction ends: two changes
 * to one base's members wait for each other, so neither can leave it
 * without an owner while each thought the other one stayed.
 */
export async function lockedOwners(
  tx: AuditTx,
  baseId: string,
): Promise<string[]> {
  await tx
    .selectFrom("bases")
    .select("id")
    .where("id", "=", baseId)
    .forUpdate()
    .execute();
  return ownerIds(tx, baseId);
}

/**
 * Which of these bases have an owner who can still sign in, by a role of
 * their own or a group's (as `ownerIds`).
 */
async function basesWithOwner(
  tx: AuditTx,
  baseIds: readonly string[],
): Promise<Set<string>> {
  if (baseIds.length === 0) return new Set();
  const rows = await tx
    .selectFrom("attributions as a")
    .leftJoin("groupMembers as gm", "gm.groupId", "a.groupId")
    .innerJoin("users as u", (join) =>
      join.on(sql<boolean>`u.id = coalesce(a.user_id, gm.user_id)`),
    )
    .select("a.scopeId")
    .distinct()
    .where("a.scope", "=", "base")
    .where("a.scopeId", "in", baseIds)
    .where("a.role", "=", "owner")
    .where("u.disabledAt", "is", null)
    .where("u.program", "=", false)
    .where(liveAttribution)
    .execute();
  return new Set(
    rows.flatMap((row) => (row.scopeId === null ? [] : [row.scopeId])),
  );
}

/**
 * The bases these groups own that have an owner now, their rows held until
 * the transaction ends, as a change to a base's members holds it: a change
 * to a group waits for any change to those bases' members, and sees it.
 */
export async function ownedThroughGroups(
  tx: AuditTx,
  groupIds: readonly string[],
): Promise<string[]> {
  if (groupIds.length === 0) return [];
  const bases = await tx
    .selectFrom("bases as b")
    .innerJoin("attributions as r", "r.scopeId", "b.id")
    .select("b.id")
    .where("r.groupId", "in", groupIds)
    .where("r.scope", "=", "base")
    .where("r.role", "=", "owner")
    .where(liveBase("b"))
    .orderBy("b.id")
    .forUpdate("b")
    .execute();
  return [
    ...(await basesWithOwner(
      tx,
      bases.map((base) => base.id),
    )),
  ];
}

/**
 * Refuses a change to a group that left one of these bases, which had an
 * owner, with none: nobody could then share it, change its structure or
 * delete it. A person keeps their base by a role of their own, or another
 * group's.
 */
export async function assertOwnersLeft(
  tx: AuditTx,
  baseIds: readonly string[],
): Promise<void> {
  const owned = await basesWithOwner(tx, baseIds);
  if (baseIds.some((id) => !owned.has(id))) {
    throw new AppError("invalid_owner");
  }
}
