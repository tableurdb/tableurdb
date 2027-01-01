import type { SignOnProvider } from "./sign-on-provider.js";
import { createHash, randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import {
  AppError,
  type InstanceRole,
  PAGE_PERSON_HEADER,
  personOfSession,
  sessionWindows,
  ceilingOf,
} from "@tableurdb/core";
import { recordAuthEvent } from "./auth-events.js";
import { factorColumns, type Factors, factorsIn } from "./factors.js";
import {
  holdsInstanceRole,
  instanceRolesOf,
  isAdminOf,
  isAuditorOf,
  isSupportOf,
  knownInstanceRoles,
} from "./instance-roles.js";
import { assertLocalSignInAllowed } from "./sso-only.js";
import { ERASED_USER_ID } from "../data/erasure.js";
import { readGateSettings, readSettings } from "../settings.js";

export const SESSION_COOKIE = "__Host-tableurdb_session";

/**
 * A session ends after an idle window, renewed while it is used, and at an
 * absolute lifetime in any case. Both are the instance's (ADR 0043): 15
 * minutes and 12 hours by default.
 */
type SessionWindows = { idleMs: number; maxMs: number };

/**
 * Session cookies are HttpOnly, SameSite=Strict, and always Secure: the
 * browser sends them over HTTPS only (ADR 0029). The `__Host-` prefix
 * makes the browser refuse one set without Secure, for another path, or
 * for a parent domain.
 */
export function sessionCookieOptions(expiresAt: Date) {
  return {
    httpOnly: true as const,
    secure: true as const,
    sameSite: "strict" as const,
    path: "/",
    expires: expiresAt,
  };
}

/**
 * Left in a browser that signed out of a session a provider opened: the
 * next sign-on from it asks the provider to authenticate the person again,
 * though the provider's own session is still open. A shared computer does
 * not sign the last person back in with one click.
 */
export const SSO_AGAIN_COOKIE = "__Host-tableurdb_sso_again";
const SSO_AGAIN_MAX_AGE_S = ceilingOf("protocol.sign_on_again_seconds");

export function ssoAgainOptions(maxAge: number = SSO_AGAIN_MAX_AGE_S) {
  return {
    httpOnly: true as const,
    secure: true as const,
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

const SESSION_TOKEN = /^[A-Za-z0-9_-]{43,128}$/;

/**
 * What an identity provider said of a sign-in it vouched for: which
 * protocol, its own session (as a hash), and when it says that one ends.
 * A session without it was opened with a password.
 */
export type SignOn = {
  provider: SignOnProvider;
  sidHash?: string | null;
  mustEndAt?: Date | null;
  /** A first binding, written only once the account's factor is proved. */
  binding?: { issuer: string; subject: string } | null;
};

export type SessionUser = {
  id: string;
  email: string;
  displayName: string;
  isAdmin: boolean;
  isSupport: boolean;
  /** Reads Administration and changes nothing (ADR 0071). */
  isAuditor: boolean;
  /** The parts of Administration given to this account (ADR 0126). */
  instanceRoles: InstanceRole[];
  /** This cookie's session, when the lookup has one. */
  sessionId?: string;
  /**
   * Set while this administrator uses another person's rights (ADR 0091).
   * The id above stays the administrator.
   */
  actingAs?: {
    id: string;
    displayName: string;
    until: string;
  } | null;
};

/**
 * Whose session a call came with, when its page was drawn for someone else:
 * what its refusal says, under the header the page named itself by.
 */
export function metByAnother(
  headers: Record<string, string | string[] | undefined>,
  user: SessionUser,
): string | undefined {
  const page = headers[PAGE_PERSON_HEADER];
  const person = personOfSession(user);
  return page === undefined || page === person ? undefined : person;
}

export function isSessionToken(token: string | undefined): token is string {
  return typeof token === "string" && SESSION_TOKEN.test(token);
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

type ActingRow = {
  impersonatedUserId: string | null;
  impersonateUntil: Date | null;
  isAdmin: boolean;
  personDisabled: Date | null;
  personAdmin: boolean | null;
  personSupport: boolean | null;
  personAuditor: boolean | null;
  personRoles: boolean;
};

/** Whether this session still acts as its person (ADR 0091). */
function holdsActing(row: ActingRow): boolean {
  return (
    row.impersonatedUserId !== null &&
    row.impersonateUntil !== null &&
    row.impersonateUntil.getTime() > Date.now() &&
    row.isAdmin &&
    row.personDisabled === null &&
    row.personAdmin !== true &&
    row.personSupport !== true &&
    row.personAuditor !== true &&
    !row.personRoles &&
    row.impersonatedUserId !== ERASED_USER_ID
  );
}

/**
 * The account as its rights stand in a request: while an administrator
 * acts as someone, what only an administrator may do is set aside.
 */
export function withActingRights(user: SessionUser): SessionUser {
  return user.actingAs
    ? {
        ...user,
        isAdmin: false,
        isSupport: false,
        isAuditor: false,
        instanceRoles: [],
      }
    : user;
}

/**
 * A live session as one read finds it: its account, the account's second
 * factors, and when it ends.
 */
export type FoundSession = {
  user: SessionUser;
  factors: Factors;
  id: string;
  createdAt: Date;
  expiresAt: Date;
  mustEndAt: Date | null;
};

export async function findSessionUser(
  db: Database,
  token: string | undefined,
): Promise<SessionUser | null> {
  return (await findSession(db, token))?.user ?? null;
}

/**
 * The session a cookie names, with what its renewal reads (`renewSession`):
 * a call reads it once.
 */
export async function findSession(
  db: Database,
  token: string | undefined,
): Promise<FoundSession | null> {
  if (!isSessionToken(token)) {
    return null;
  }
  const row = await db
    .selectFrom("sessions as s")
    .innerJoin("users as u", "u.id", "s.userId")
    .leftJoin("users as p", "p.id", "s.impersonatedUserId")
    .select([
      "s.id as sessionId",
      "s.createdAt",
      "s.expiresAt",
      "s.mustEndAt",
      "s.impersonatedUserId",
      "s.impersonateUntil",
      "u.id",
      "u.email",
      "u.displayName",
      isAdminOf("u.id").as("isAdmin"),
      isSupportOf("u.id").as("isSupport"),
      isAuditorOf("u.id").as("isAuditor"),
      instanceRolesOf("u.id").as("instanceRoles"),
      ...factorColumns("u.id"),
      "p.displayName as personName",
      "p.disabledAt as personDisabled",
      isAdminOf("p.id").as("personAdmin"),
      isSupportOf("p.id").as("personSupport"),
      isAuditorOf("p.id").as("personAuditor"),
      holdsInstanceRole("p.id").as("personRoles"),
    ])
    .where("s.tokenHash", "=", hashSessionToken(token))
    .where("s.expiresAt", ">", new Date())
    .where("u.disabledAt", "is", null)
    .executeTakeFirst();
  if (!row) return null;
  const until = row.impersonateUntil;
  const personId = row.impersonatedUserId;
  const allowed = holdsActing(row);
  if (personId !== null && !allowed) {
    await db
      .updateTable("sessions")
      .set({ impersonatedUserId: null, impersonateUntil: null })
      .where("id", "=", row.sessionId)
      .execute();
    await recordAuthEvent(db, {
      action: "acting_as_ended",
      userId: personId,
      actorId: row.id,
      method: "admin",
      detail: "expired",
    });
  }
  return {
    user: {
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      isAdmin: row.isAdmin,
      isSupport: row.isSupport,
      isAuditor: row.isAuditor,
      instanceRoles: knownInstanceRoles(row.instanceRoles),
      sessionId: row.sessionId,
      actingAs:
        personId !== null && until !== null && allowed
          ? {
              id: personId,
              displayName: row.personName ?? "",
              until: until.toISOString(),
            }
          : null,
    },
    factors: factorsIn(row),
    id: row.sessionId,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    mustEndAt: row.mustEndAt,
  };
}

/**
 * Of these session hashes, those of a live, enabled account, each with
 * whose rights it holds now: the person it acts as, or its own account.
 * A socket opened as one of them is closed once it is the other's.
 */
export async function sessionIdentities(
  db: Database,
  tokenHashes: readonly string[],
): Promise<Map<string, string>> {
  if (tokenHashes.length === 0) return new Map();
  const rows = await db
    .selectFrom("sessions as s")
    .innerJoin("users as u", "u.id", "s.userId")
    .leftJoin("users as p", "p.id", "s.impersonatedUserId")
    .select([
      "s.tokenHash",
      "s.userId",
      "s.impersonatedUserId",
      "s.impersonateUntil",
      isAdminOf("u.id").as("isAdmin"),
      "p.disabledAt as personDisabled",
      isAdminOf("p.id").as("personAdmin"),
      isSupportOf("p.id").as("personSupport"),
      isAuditorOf("p.id").as("personAuditor"),
      holdsInstanceRole("p.id").as("personRoles"),
    ])
    .where("s.tokenHash", "in", tokenHashes)
    .where("s.expiresAt", ">", new Date())
    .where("u.disabledAt", "is", null)
    .execute();
  return new Map(
    rows.map((row) => [
      row.tokenHash,
      holdsActing(row) ? (row.impersonatedUserId ?? row.userId) : row.userId,
    ]),
  );
}

/**
 * Idle-timeout renewal. Returns the new expiry when less than half of the
 * idle window is left and neither the absolute lifetime nor the end an
 * identity provider set is in the way, else null.
 */
export function planSessionRenewal(
  createdAt: Date,
  expiresAt: Date,
  now: Date,
  windows: SessionWindows,
  mustEndAt?: Date | null,
): Date | null {
  const remaining = expiresAt.getTime() - now.getTime();
  if (remaining <= 0 || remaining > windows.idleMs / 2) {
    return null;
  }
  const ceiling = Math.min(
    createdAt.getTime() + windows.maxMs,
    mustEndAt?.getTime() ?? Number.POSITIVE_INFINITY,
  );
  const next = Math.min(now.getTime() + windows.idleMs, ceiling);
  if (next <= expiresAt.getTime()) {
    return null;
  }
  return new Date(next);
}

/** Extends a live session when `planSessionRenewal` allows it. */
export async function renewSession(
  db: Database,
  session: FoundSession,
  now: Date = new Date(),
): Promise<Date | null> {
  const next = planSessionRenewal(
    session.createdAt,
    session.expiresAt,
    now,
    sessionWindows(await readGateSettings(db)),
    session.mustEndAt,
  );
  if (!next) {
    return null;
  }
  // Read at the call's start: another call may have renewed it since, or
  // ended it. An ended session stays ended, and a later end stays later.
  const renewed = await db
    .updateTable("sessions")
    .set({ expiresAt: next })
    .where("id", "=", session.id)
    .where("expiresAt", ">", now)
    .where("expiresAt", "<", next)
    .executeTakeFirst();
  return renewed.numUpdatedRows > 0n ? next : null;
}

/**
 * Brings the sessions already open within the windows set: each is left the
 * idle time from now, and never past its lifetime. A session whose end comes
 * sooner keeps it.
 */
export async function shortenSessions(db: Database): Promise<void> {
  const { idleMs, maxMs } = sessionWindows(await readGateSettings(db));
  const end = sql<Date>`least(
    now() + ${idleMs} * interval '1 millisecond',
    created_at + ${maxMs} * interval '1 millisecond'
  )`;
  await db
    .updateTable("sessions")
    .set({ expiresAt: end })
    .where("expiresAt", ">", sql<Date>`now()`)
    .where("expiresAt", ">", end)
    .execute();
}

/**
 * Drops the presented session so login always continues with a new id.
 * Returns whose session it was, when one was live.
 */
export async function revokeSession(
  db: Database,
  token: string | undefined,
): Promise<{ userId: string; signOn: string | null } | null> {
  return isSessionToken(token)
    ? revokeSessionHashed(db, hashSessionToken(token))
    : null;
}

/** The same, of a session known by the hash of its token alone. */
export async function revokeSessionHashed(
  db: Database,
  tokenHash: string,
): Promise<{ userId: string; signOn: string | null } | null> {
  const removed = await db
    .deleteFrom("sessions")
    .where("tokenHash", "=", tokenHash)
    .returning(["userId", "signOn"])
    .executeTakeFirst();
  return removed ?? null;
}

export async function createSession(
  db: Database,
  userId: string,
  signOn?: SignOn | null,
): Promise<{ token: string; expiresAt: Date }> {
  // Every sign-in path ends here, so a disabled account, anyone but an
  // administrator during maintenance, a password under single sign-on
  // only, whenever that sign-in began, and a program's account (ADR 0269)
  // are stopped here.
  const account = await db
    .selectFrom("users")
    .select(["disabledAt", "program", isAdminOf("users.id").as("isAdmin")])
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!account || account.disabledAt) {
    throw new AppError("account_disabled");
  }
  if (account.program) throw new AppError("program_account");
  const settings = await readSettings(db);
  if (!account.isAdmin && settings.maintenance) {
    throw new AppError("instance_maintenance");
  }
  if (!signOn) assertLocalSignInAllowed(settings, account);
  const mustEndAt = signOn?.mustEndAt ?? null;
  if (mustEndAt && mustEndAt.getTime() <= Date.now()) {
    throw new AppError("challenge_expired");
  }
  const token = randomBytes(32).toString("base64url");
  const idleEnd = Date.now() + sessionWindows(settings).idleMs;
  const expiresAt = new Date(
    mustEndAt ? Math.min(idleEnd, mustEndAt.getTime()) : idleEnd,
  );
  await db
    .insertInto("sessions")
    .values({
      userId,
      tokenHash: hashSessionToken(token),
      expiresAt,
      signOn: signOn?.provider ?? null,
      signOnSid: signOn?.sidHash ?? null,
      mustEndAt,
    })
    .execute();
  // Active again: an inactive account's count starts over (ADR 0044).
  // The sign-in's date stays on the account: its session will not.
  const now = new Date();
  await db
    .updateTable("users")
    .set({ activeAt: now, lastSignInAt: now, inactivityWarnedAt: null })
    .where("id", "=", userId)
    .execute();
  return { token, expiresAt };
}
