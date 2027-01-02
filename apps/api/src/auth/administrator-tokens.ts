/**
 * What the two tokens an administrator makes have in common: those of the
 * administration API (ADR 0086) and those an identity provider provisions
 * with (ADR 0038). One shows once, only its SHA-256 is kept, and it works
 * while its maker is an active administrator, whose acts are its own.
 */
import { randomBytes } from "node:crypto";
import { AppError } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { withAudit } from "../data/audit-context.js";
import { readGateSettings } from "../settings.js";
import { hashSecret, liveAccess, sqlArray, tokenEnd } from "./delegated.js";
import { isAdminOf } from "./instance-roles.js";

/**
 * How each kind begins, so that neither is read where the other is asked
 * for, and whether the policy of the day ends those made before it: an
 * identity provider's keeps the end it was made with.
 */
const KINDS = {
  admin_token: { prefix: "tdba_", heldToPolicy: true },
  scim_token: { prefix: "tdbscim_", heldToPolicy: false },
} as const;
type AdministratorTokenKind = keyof typeof KINDS;

const DAY = 86_400_000;

export async function makeAdministratorToken(
  db: Database,
  actorId: string,
  input: {
    kind: AdministratorTokenKind;
    name: string;
    days: number;
    permissions?: readonly string[];
  },
): Promise<{ id: string; token: string; expiresAt: Date }> {
  const token = `${KINDS[input.kind].prefix}${randomBytes(32).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + input.days * DAY);
  const { id } = await withAudit(db, { userId: actorId, source: "web" }, (tx) =>
    tx
      .insertInto("delegatedAccesses")
      .values({
        kind: input.kind,
        name: input.name,
        secretHash: hashSecret(token),
        ...(input.permissions
          ? { permissions: sqlArray(input.permissions, "text") }
          : {}),
        authorId: actorId,
        endsAt: expiresAt,
      })
      .returning("id")
      .executeTakeFirstOrThrow(),
  );
  return { id, token, expiresAt };
}

/** Every token of a kind not revoked, whoever made it, the latest first. */
export async function listAdministratorTokens(
  db: Database,
  kind: AdministratorTokenKind,
) {
  const { tokenMaxDays } = await readGateSettings(db);
  const rows = await db
    .selectFrom("delegatedAccesses as a")
    .innerJoin("users as u", "u.id", "a.authorId")
    .select([
      "a.id",
      "a.name",
      "a.permissions",
      "a.createdAt",
      "a.endsAt",
      "a.lastUsedAt",
      "u.displayName as createdBy",
      // False once its maker is no longer an active administrator.
      sql<boolean>`(${isAdminOf("u.id")} and u.disabled_at is null)`.as(
        "active",
      ),
    ])
    .where("a.kind", "=", kind)
    .where("a.revokedAt", "is", null)
    .orderBy("a.createdAt", "desc")
    .execute();
  return rows.map(({ endsAt, createdAt, lastUsedAt, ...row }) => {
    const end = tokenEnd(endsAt).getTime();
    const policy = createdAt.getTime() + tokenMaxDays * DAY;
    return {
      ...row,
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(
        KINDS[kind].heldToPolicy ? Math.min(end, policy) : end,
      ).toISOString(),
      lastUsedAt: lastUsedAt?.toISOString() ?? null,
    };
  });
}

/** Whether a token of a kind was made and not revoked, expired or not. */
export async function hasAdministratorToken(
  db: Database,
  kind: AdministratorTokenKind,
): Promise<boolean> {
  const token = await db
    .selectFrom("delegatedAccesses")
    .select("id")
    .where("kind", "=", kind)
    .where("revokedAt", "is", null)
    .limit(1)
    .executeTakeFirst();
  return token !== undefined;
}

/**
 * Any administrator may revoke one, whoever made it. One already revoked,
 * by someone else perhaps, is as it was asked to be.
 */
export async function revokeAdministratorToken(
  db: Database,
  actorId: string,
  kind: AdministratorTokenKind,
  tokenId: string,
): Promise<void> {
  const revoked = await withAudit(
    db,
    { userId: actorId, source: "web" },
    (tx) =>
      tx
        .updateTable("delegatedAccesses")
        .set({ revokedAt: new Date() })
        .where("id", "=", tokenId)
        .where("kind", "=", kind)
        .where("revokedAt", "is", null)
        .returning("id")
        .execute(),
  );
  if (revoked.length > 0) return;
  const already = await db
    .selectFrom("delegatedAccesses")
    .select("id")
    .where("id", "=", tokenId)
    .where("kind", "=", kind)
    .executeTakeFirst();
  if (!already) throw new AppError("not_found");
}

/**
 * The token of a kind a request carries, and the active administrator who
 * made it. Null for anything else, whatever the reason: no token, another
 * kind of token, one that expired or was revoked, a maker who is no longer
 * an administrator.
 */
export async function administratorTokenOf(
  db: Database,
  kind: AdministratorTokenKind,
  authorization: string | undefined,
) {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  const { prefix, heldToPolicy } = KINDS[kind];
  if (
    !token?.startsWith(prefix) ||
    !/^[A-Za-z0-9_-]{43}$/.test(token.slice(prefix.length))
  ) {
    return null;
  }
  const oldest = heldToPolicy
    ? new Date(Date.now() - (await readGateSettings(db)).tokenMaxDays * DAY)
    : null;
  const row = await db
    .selectFrom("delegatedAccesses as a")
    .innerJoin("users as u", "u.id", "a.authorId")
    .select(["a.id", "a.permissions", "a.authorId", "u.displayName"])
    .where("a.kind", "=", kind)
    .where("a.secretHash", "=", hashSecret(token))
    .where(liveAccess)
    .$if(oldest !== null, (query) => query.where("a.createdAt", ">", oldest))
    .where(isAdminOf("u.id"))
    .where("u.disabledAt", "is", null)
    .executeTakeFirst();
  if (!row) return null;
  // Its last use, at most once a minute.
  await db
    .updateTable("delegatedAccesses")
    .set({ lastUsedAt: new Date() })
    .where("id", "=", row.id)
    .where((eb) =>
      eb.or([
        eb("lastUsedAt", "is", null),
        eb("lastUsedAt", "<", new Date(Date.now() - 60_000)),
      ]),
    )
    .execute();
  return row;
}
