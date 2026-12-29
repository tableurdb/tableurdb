/**
 * Changing and resetting passwords (ADR 0043). A reset link sets a new
 * password once: the person asks for it by email, when the instance
 * allows it, or an administrator sends it. An account an administrator
 * creates has no password until its first link sets one. Only the link's
 * hash is kept.
 * A new password ends the account's sessions, its API tokens, and its
 * lock. Its second factors stay, so a reset alone never opens an account
 * that has them.
 */
import { withAudit } from "../data/audit-context.js";
import { dropAccountTokens } from "./tokens.js";
import { createHash, randomBytes } from "node:crypto";
import { AppError, type InstanceSettings, ceilingOf } from "@tableurdb/core";
import type { Database, Tx } from "@tableurdb/db";
import { sql } from "kysely";
import { hashPassword } from "./argon2.js";
import { assertPasswordPolicy } from "./password-policy.js";
import { clearFailures } from "./lockout.js";

/** Asked by the person: an hour. Sent by an administrator: a day. */
export const SELF_RESET_TTL_MS = ceilingOf("protocol.reset_link_ms");
export const ADMIN_RESET_TTL_MS = ceilingOf("protocol.admin_reset_link_ms");
/** The first link of an account an administrator creates: a week. */
export const ACCOUNT_LINK_TTL_MS = ceilingOf("protocol.account_link_ms");

/** Past this, a request answers the same and mails nothing. */
export const MAX_RESET_LINKS_PER_HOUR = ceilingOf("auth.reset_links_per_hour");

const RESET_TOKEN = /^[A-Za-z0-9_-]{43}$/;

function hashResetToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Whether the account has a password: one that signs in only by SSO has none. */
export async function hasPassword(
  db: Database,
  userId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("passwordHashes")
    .select("userId")
    .where("userId", "=", userId)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * How an account proves who it is: with its password (`set`), with the
 * password its first link will set (`unset`: an administrator made it),
 * or through an identity provider that binds or provisions it
 * (`provider`), which has no password to set. A program's account
 * (`program`) proves nothing: it signs in nowhere (ADR 0269).
 */
type PasswordState = "set" | "unset" | "provider" | "program";

export async function passwordState(
  db: Database,
  userId: string,
): Promise<PasswordState> {
  const row = await db
    .selectFrom("users as u")
    .select([
      sql<boolean>`exists (select 1 from password_hashes p where p.user_id = u.id)`.as(
        "hasPassword",
      ),
      sql<boolean>`exists (select 1 from sso_identities i where i.user_id = u.id)`.as(
        "signOn",
      ),
      "u.scimUserName",
      "u.program",
    ])
    .where("u.id", "=", userId)
    .executeTakeFirst();
  if (!row) throw new AppError("unknown_account");
  if (row.program) return "program";
  if (row.hasPassword) return "set";
  return row.signOn || row.scimUserName !== null ? "provider" : "unset";
}

/** Refuses to give a password to an account that keeps none here. */
async function assertKeepsPassword(db: Database, userId: string) {
  const state = await passwordState(db, userId);
  if (state === "provider") throw new AppError("sso_account");
  if (state === "program") throw new AppError("program_account");
}

type ResetLink = { token: string; expiresAt: Date };

/**
 * A new link for an account, replacing any other it had. An account that
 * signs in through its identity provider has no password to set: no link.
 */
export async function createResetLink(
  db: Database,
  input: { userId: string; createdBy: string | null; ttlMs: number },
): Promise<ResetLink> {
  await assertKeepsPassword(db, input.userId);
  return db.transaction().execute((tx) => writeResetLink(tx, input));
}

/**
 * The link a person asks for, by whoever types their address, or null:
 * nothing is mailed to an account that keeps no password here, nor past a
 * few links in an hour while the last one still works, so that nobody can
 * flood a mailbox, or go on ending the link its holder is about to open.
 */
export async function createAskedResetLink(
  db: Database,
  userId: string,
): Promise<ResetLink | null> {
  const state = await passwordState(db, userId);
  if (state === "provider" || state === "program") return null;
  return db.transaction().execute(async (tx) => {
    // Requests racing for one account wait for each other.
    await sql`select pg_advisory_xact_lock(hashtext(${`tableurdb_reset:${userId}`}))`.execute(
      tx,
    );
    const now = new Date();
    const asked = await tx
      .selectFrom("passwordResets")
      .select(["expiresAt", "usedAt"])
      .where("userId", "=", userId)
      .where("createdBy", "is", null)
      .where("createdAt", ">", new Date(now.getTime() - 3_600_000))
      .execute();
    const works = asked.some(
      (link) => link.usedAt === null && link.expiresAt > now,
    );
    if (works && asked.length >= MAX_RESET_LINKS_PER_HOUR) return null;
    return writeResetLink(tx, {
      userId,
      createdBy: null,
      ttlMs: SELF_RESET_TTL_MS,
    });
  });
}

/** Ends the links an account has: kept for the record, and counted still. */
export async function endResetLinks(
  db: Database,
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  await db
    .updateTable("passwordResets")
    .set({ expiresAt: now })
    .where("userId", "=", userId)
    .where("usedAt", "is", null)
    .where("expiresAt", ">", now)
    .execute();
}

/** Ends the links an account has, and writes one. */
async function writeResetLink(
  tx: Tx,
  input: { userId: string; createdBy: string | null; ttlMs: number },
): Promise<ResetLink> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + input.ttlMs);
  await endResetLinks(tx, input.userId, now);
  await tx
    .insertInto("passwordResets")
    .values({
      userId: input.userId,
      tokenHash: hashResetToken(token),
      createdBy: input.createdBy,
      expiresAt,
    })
    .execute();
  return { token, expiresAt };
}

/** Whether a link still works: unused, unexpired, for an enabled account. */
export async function findResetLink(
  db: Database,
  token: string,
): Promise<{
  id: string;
  userId: string;
  email: string;
  byAdmin: boolean;
  /** Whether the account has no password yet: the link gives its first. */
  first: boolean;
} | null> {
  if (!RESET_TOKEN.test(token)) return null;
  const row = await db
    .selectFrom("passwordResets as r")
    .innerJoin("users as u", "u.id", "r.userId")
    .leftJoin("passwordHashes as p", "p.userId", "r.userId")
    .select(["r.id", "r.userId", "r.createdBy", "u.email"])
    .select("p.userId as withPassword")
    .where("r.tokenHash", "=", hashResetToken(token))
    .where("r.usedAt", "is", null)
    .where("r.expiresAt", ">", new Date())
    .where("u.disabledAt", "is", null)
    .executeTakeFirst();
  return row
    ? {
        id: row.id,
        userId: row.userId,
        email: row.email,
        byAdmin: row.createdBy !== null,
        first: row.withPassword === null,
      }
    : null;
}

/**
 * Sets the new password a link allows, once: the link is spent first, so
 * two tabs cannot both use it. An account's first password is written the
 * same way. Every session and sign-in step of the account ends, and so
 * does its lock.
 */
export async function resetPassword(
  db: Database,
  token: string,
  password: string,
  policy: Pick<InstanceSettings, "passwordMinLength" | "instanceName">,
): Promise<{ userId: string; byAdmin: boolean }> {
  const link = await findResetLink(db, token);
  if (!link) throw new AppError("invalid_reset_link");
  assertPasswordPolicy(password, policy, link.email);
  // Bound to a provider since the link was made: it keeps no password.
  await assertKeepsPassword(db, link.userId);
  const hash = await hashPassword(password);
  // Its tokens are revoked on the change trail, in the person's name.
  await withAudit(db, { userId: link.userId, source: "web" }, async (tx) => {
    const spent = await tx
      .updateTable("passwordResets")
      .set({ usedAt: new Date() })
      .where("id", "=", link.id)
      .where("usedAt", "is", null)
      .returning("id")
      .executeTakeFirst();
    if (!spent) throw new AppError("invalid_reset_link");
    await tx
      .insertInto("passwordHashes")
      .values({ userId: link.userId, hash })
      .onConflict((conflict) =>
        conflict.column("userId").doUpdateSet({ hash, updatedAt: new Date() }),
      )
      .execute();
    await tx.deleteFrom("sessions").where("userId", "=", link.userId).execute();
    await dropAccountTokens(tx, link.userId);
    await tx
      .deleteFrom("loginChallenges")
      .where("userId", "=", link.userId)
      .execute();
  });
  await clearFailures(db, link.userId);
  return { userId: link.userId, byAdmin: link.byAdmin };
}

/**
 * The person changes their own password: every other session of theirs
 * ends, every API token of theirs ends, and so does any link sent to
 * reset it, and any sign-in the old one began, waiting for its second
 * factor.
 */
export async function changePassword(
  db: Database,
  input: { userId: string; password: string; keepSessionHash?: string },
): Promise<void> {
  const hash = await hashPassword(input.password);
  await withAudit(db, { userId: input.userId, source: "web" }, async (tx) => {
    const updated = await tx
      .updateTable("passwordHashes")
      .set({ hash, updatedAt: new Date() })
      .where("userId", "=", input.userId)
      .returning("userId")
      .executeTakeFirst();
    if (!updated) throw new AppError("sso_account");
    await tx
      .deleteFrom("sessions")
      .where("userId", "=", input.userId)
      .$if(input.keepSessionHash !== undefined, (query) =>
        query.where("tokenHash", "!=", input.keepSessionHash ?? ""),
      )
      .execute();
    await dropAccountTokens(tx, input.userId);
    await tx
      .deleteFrom("loginChallenges")
      .where("userId", "=", input.userId)
      .execute();
    await tx
      .deleteFrom("passwordResets")
      .where("userId", "=", input.userId)
      .where("usedAt", "is", null)
      .execute();
  });
}

/** Spent and expired links, kept a week for the record, then deleted. */
export async function purgeResetLinks(db: Database): Promise<number> {
  const cutoff = new Date(Date.now() - 7 * 86_400_000);
  const deleted = await db
    .deleteFrom("passwordResets")
    .where("expiresAt", "<", cutoff)
    .returning("id")
    .execute();
  return deleted.length;
}
