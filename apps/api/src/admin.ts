import { purgeRecordOf } from "./data/audit-purge.js";
import { accessRecordOf } from "./data/emergency-access.js";
import { exportRecordOf } from "./data/export-audit.js";
import { randomBytes } from "node:crypto";
import {
  lockMinutes,
  AppError,
  assertPersonAddress,
  createApiTokenInputSchema,
  emailDomainAllowed,
  type InstanceCaller,
  type SignInDetail,
  type InstanceRole,
  labelSchema,
  lockState,
  memberDomainAllowed,
  givenRoleSchema,
  programAddress,
  signupAllowed,
} from "@tableurdb/core";
import type { AuditAction, Database } from "@tableurdb/db";
import { sql as sqlTag } from "kysely";
import { z } from "zod";
import {
  exactInstant,
  lastCursor,
  pastCursor,
  type TrailCursor,
} from "./trail-cursor.js";
import type { Bus } from "./realtime/bus.js";
import { factorMethods } from "./auth/access.js";
import { assertKeepsPasswordAdmin } from "./auth/sso-only.js";
import { createApiToken, listApiTokens, tokenDays } from "./auth/tokens.js";
import { type AuditTx, withAudit } from "./data/audit-context.js";
import { ERASED_USER_ID } from "./data/erasure.js";
import { basesReached, liveBase, liveTable } from "./data/live.js";
import { bindRole } from "./data/members.js";
import { givenOf, MADE_COLUMNS, resolveGiven } from "./data/made-roles.js";
import { assertMemberDomain } from "./data/sharing.js";
import { closeDisabled, recordAuthEvent } from "./auth/auth-events.js";
import {
  type AddressGiver,
  bringsAdmin,
  giveListedRole,
  isListedAdmin,
} from "./auth/listed-administrators.js";
import { leaveAddress } from "./auth/own-address.js";
import {
  holdsAnyInstanceRole,
  instanceRolesOf,
  isAdminOf,
  isAuditorOf,
  isSupportOf,
  knownInstanceRoles,
  setInstanceAttribution,
} from "./auth/instance-roles.js";
import { diskSpace } from "./alerts.js";
import { BUILD } from "./build-info.js";
import { isUniqueViolation } from "./data/schema-ops.js";
import {
  storeTrouble,
  type FileStore,
  type StoreTrouble,
} from "./files/index.js";
import { storeIsShared } from "./files/marks.js";
import { readSettings } from "./settings.js";
import { changedKeys } from "./data/audit-keys.js";

/**
 * An account an administrator creates (ROADMAP #67): who, whether they
 * administer the instance, and the bases they reach from the start, with
 * their role on each, one base at most once.
 */
const membershipsSchema = z
  .array(z.object({ baseId: z.uuid(), role: givenRoleSchema }).strict())
  .max(20)
  .default([])
  .refine(
    (rows) => new Set(rows.map((row) => row.baseId)).size === rows.length,
    "A base appears once",
  );

export const createAccountInputSchema = z
  .object({
    email: z.email().max(254),
    displayName: labelSchema,
    admin: z.boolean().default(false),
    memberships: membershipsSchema,
  })
  .strict();

/** A token made for a program: what a person asks for theirs, and whose. */
export const programTokenInputSchema = createApiTokenInputSchema
  .extend({ userId: z.uuid() })
  .strict();

/** An account a program acts as (ADR 0269): its name, and its first roles. */
export const createProgramInputSchema = z
  .object({ displayName: labelSchema, memberships: membershipsSchema })
  .strict();

/* ------------------------------------------------------------------ */
/* Settings and sign-up                                                */
/* ------------------------------------------------------------------ */

/**
 * Decides whether an email may create an account, and whether it starts
 * as an administrator: the first account, or one listed in ADMIN_EMAILS.
 */
/** Whether the instance has an account: the first sets it up (ADR 0058). */
export async function hasAccounts(db: Database): Promise<boolean> {
  const existing = await db
    .selectFrom("users")
    .select("id")
    .where("id", "<>", ERASED_USER_ID)
    .limit(1)
    .executeTakeFirst();
  return existing !== undefined;
}

export async function signupDecision(
  db: Database,
  email: string,
  adminEmails: string | undefined,
): Promise<{
  allowed: boolean;
  isAdmin: boolean;
  /** The instance has no account yet: this one sets it up, at once. */
  firstAccount: boolean;
  /** Why not: the sign-up policy, or an address outside the domains. */
  refusal?: "signup_closed" | "signup_domain_not_allowed";
}> {
  const firstAccount = !(await hasAccounts(db));
  const invitation = await db
    .selectFrom("invitations")
    .select("id")
    .where("email", "=", email)
    .where("acceptedAt", "is", null)
    .where("expiresAt", ">", new Date())
    .executeTakeFirst();
  const settings = await readSettings(db);
  const listedAdmin = isListedAdmin(email, adminEmails);
  const isAdmin = firstAccount || listedAdmin;
  // An invitation counts only while invitations may reach this address.
  const invited = Boolean(invitation) && memberDomainAllowed(email, settings);
  if (!signupAllowed(settings.signup, { firstAccount, invited })) {
    return { allowed: false, isAdmin, firstAccount, refusal: "signup_closed" };
  }
  // The domains hold for anyone who comes on their own: an owner's
  // invitation, the operator's ADMIN_EMAILS, and the first account pass.
  if (
    !firstAccount &&
    !listedAdmin &&
    !invited &&
    !emailDomainAllowed(email, settings.signupDomains)
  ) {
    return {
      allowed: false,
      isAdmin,
      firstAccount,
      refusal: "signup_domain_not_allowed",
    };
  }
  return { allowed: true, isAdmin, firstAccount };
}

/* ------------------------------------------------------------------ */
/* Accounts                                                            */
/* ------------------------------------------------------------------ */

/** What the accounts list filters and sorts by (ROADMAP #18). */
export const listUsersInputSchema = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(["active", "disabled", "locked"]).optional(),
  admin: z.boolean().optional(),
  /** Whether the account has a second factor of TableurDB's own. */
  mfa: z.boolean().optional(),
  origin: z.enum(["local", "sso", "scim", "program"]).optional(),
  sort: z
    .enum(["name", "email", "created", "lastSeen", "mfa", "bases", "status"])
    .default("created"),
  direction: z.enum(["asc", "desc"]).default("asc"),
  offset: z.int().min(0).max(1_000_000).default(0),
  limit: z.int().min(1).max(100).default(50),
});

/**
 * Accounts, filtered and sorted in SQL, a page at a time with the total.
 * A lock counts while it runs: by the policy's duration, or until an
 * administrator lifts it when the policy keeps it.
 */
export async function listUsers(
  db: Database,
  input: z.input<typeof listUsersInputSchema>,
) {
  const query = listUsersInputSchema.parse(input);
  const policy = await readSettings(db);
  const pattern = query.search
    ? `%${query.search.replace(/[%_\\]/g, "\\$&")}%`
    : undefined;
  // As `factorMethods` counts them: a code by email is one for anyone but
  // who holds a role of Administration (ADRs 0085, 0163).
  const hasFactor = sqlTag<boolean>`(exists (select 1 from totp_secrets t where t.user_id = u.id and t.confirmed_at is not null) or exists (select 1 from webauthn_credentials w where w.user_id = u.id) or (not ${holdsAnyInstanceRole("u.id")} and exists (select 1 from email_factors e where e.user_id = u.id)))`;
  const signOn = sqlTag<boolean>`exists (select 1 from sso_identities i where i.user_id = u.id)`;
  // Kept on the account: sessions go once expired, the trail in time.
  const lastSeen = sqlTag<Date | null>`u.last_sign_in_at`;
  // As `lockState`: a lock runs for the policy's minutes; with none, it
  // waits for an administrator, except an administrator's own.
  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000);
  // What `lockState` says of one account, for the list.
  const stillLocked = (isAdmin: boolean) => {
    const minutes = lockMinutes(policy, isAdmin);
    return minutes === 0
      ? sqlTag`u.locked_at is not null`
      : sqlTag`u.locked_at > ${minutesAgo(minutes)}`;
  };
  const lockedNow = sqlTag<boolean>`(case when ${isAdminOf("u.id")} then ${stillLocked(true)} else ${stillLocked(false)} end)`;
  // Shown and sorted by alike: the bases its own roles and its groups'
  // reach now.
  const basesOfAccount = basesReached(
    sqlTag<boolean>`coalesce(r.user_id, gm.user_id) = u.id`,
  );
  const matching = () =>
    db
      .selectFrom("users as u")
      .where("u.id", "<>", ERASED_USER_ID)
      .$if(pattern !== undefined, (q) =>
        q.where((eb) =>
          eb.or([
            eb("u.email", "ilike", pattern ?? ""),
            eb("u.displayName", "ilike", pattern ?? ""),
          ]),
        ),
      )
      .$if(query.status === "active", (q) =>
        q.where("u.disabledAt", "is", null),
      )
      .$if(query.status === "disabled", (q) =>
        q.where("u.disabledAt", "is not", null),
      )
      .$if(query.status === "locked", (q) => q.where(lockedNow))
      .$if(query.admin !== undefined, (q) =>
        q.where((eb) =>
          query.admin ? isAdminOf("u.id") : eb.not(isAdminOf("u.id")),
        ),
      )
      .$if(query.mfa === true, (q) => q.where(hasFactor))
      .$if(query.mfa === false, (q) =>
        // A program signs in nowhere: it lacks no factor.
        q
          .where("u.program", "=", false)
          .where(sqlTag<boolean>`not ${hasFactor}`),
      )
      .$if(query.origin === "scim", (q) =>
        q.where("u.scimUserName", "is not", null),
      )
      .$if(query.origin === "sso", (q) =>
        q.where("u.scimUserName", "is", null).where(signOn),
      )
      .$if(query.origin === "local", (q) =>
        q
          .where("u.scimUserName", "is", null)
          .where("u.program", "=", false)
          .where(sqlTag<boolean>`not ${signOn}`),
      )
      .$if(query.origin === "program", (q) => q.where("u.program", "=", true));
  const order = {
    name: sqlTag`lower(u.display_name)`,
    email: sqlTag`lower(u.email)`,
    created: sqlTag`u.created_at`,
    lastSeen,
    mfa: hasFactor,
    bases: basesOfAccount,
    status: sqlTag`(case when u.disabled_at is not null then 2 when ${lockedNow} then 1 else 0 end)`,
  }[query.sort];
  const direction = query.direction === "desc" ? sqlTag`desc` : sqlTag`asc`;
  const rows = await matching()
    .select([
      "u.id",
      "u.email",
      "u.displayName",
      isAdminOf("u.id").as("isAdmin"),
      isSupportOf("u.id").as("isSupport"),
      isAuditorOf("u.id").as("isAuditor"),
      instanceRolesOf("u.id").as("instanceRoles"),
      "u.disabledAt",
      "u.createdAt",
      "u.scimUserName",
      "u.deprovisionedAt",
      "u.lockedAt",
      "u.program",
      "u.disabledReason",
      sqlTag<boolean>`exists (select 1 from password_hashes p where p.user_id = u.id)`.as(
        "hasPassword",
      ),
      // Bound to a sign-on provider's subject (OIDC, SAML, GitHub).
      signOn.as("signOn"),
      hasFactor.as("mfa"),
      lastSeen.as("lastSeen"),
      basesOfAccount.as("bases"),
    ])
    // Never signed in comes first, whichever way the dates go: the
    // accounts an administrator looks for when sorting by it.
    .orderBy(
      query.sort === "lastSeen"
        ? sqlTag`${order} ${direction} nulls first`
        : sqlTag`${order} ${direction}`,
    )
    .orderBy("u.id", "asc")
    .offset(query.offset)
    .limit(query.limit)
    .execute();
  const total = await matching()
    .select(sqlTag<number>`count(*)::int`.as("value"))
    .executeTakeFirst();
  const users = rows.map(
    ({ scimUserName, deprovisionedAt, lockedAt, program, ...row }) => ({
      ...row,
      instanceRoles: knownInstanceRoles(row.instanceRoles),
      // Locked by failed sign-ins (ADR 0043); `until: null` waits for an
      // administrator.
      lock: (() => {
        const state = lockState(lockedAt, policy, row.isAdmin);
        return state.locked
          ? { until: state.until?.toISOString() ?? null }
          : null;
      })(),
      // Managed by an identity provider (SCIM), or removed by it.
      provisioned: scimUserName !== null,
      deprovisioned: deprovisionedAt !== null,
      origin: originOf({ program, scimUserName, signOn: row.signOn }),
      createdAt: row.createdAt.toISOString(),
      disabledAt: row.disabledAt?.toISOString() ?? null,
      lastSeen: row.lastSeen ? new Date(row.lastSeen).toISOString() : null,
    }),
  );
  return { users, total: total?.value ?? 0 };
}

/**
 * Disabling an account also ends its sessions; its API tokens stop working.
 * The sign-in trail says who disabled it, or enabled it again, and that
 * sessions ended only where some were open.
 */
export async function setUserDisabled(
  db: Database,
  actorId: string,
  userId: string,
  disabled: boolean,
): Promise<void> {
  if (actorId === userId || userId === ERASED_USER_ID) {
    throw new AppError("invalid_account");
  }
  await db.transaction().execute(async (tx) => {
    if (disabled) await assertKeepsPasswordAdmin(tx, userId);
    const account = await tx
      .selectFrom("users")
      .select("disabledAt")
      .where("id", "=", userId)
      .forUpdate()
      .executeTakeFirst();
    if (!account) throw new AppError("unknown_account");
    if (disabled === (account.disabledAt !== null)) return;
    await tx
      .updateTable("users")
      .set(
        disabled
          ? { disabledAt: new Date(), disabledReason: "admin" }
          : // Enabled again: the time without activity starts over.
            {
              disabledAt: null,
              disabledReason: null,
              activeAt: new Date(),
              inactivityWarnedAt: null,
            },
      )
      .where("id", "=", userId)
      .execute();
    if (disabled) {
      await closeDisabled(tx, userId, actorId);
    } else {
      await recordAuthEvent(tx, {
        action: "account_updated",
        userId,
        actorId,
        method: "admin",
        detail: "enabled",
      });
    }
  });
}

export const updateAccountInputSchema = z
  .object({
    userId: z.uuid(),
    /** Left out, each stays as it is, whoever set it (ADR 0311). */
    displayName: labelSchema.optional(),
    email: z.email().max(254).optional(),
  })
  .strict();

type UpdateAccountInput = z.infer<typeof updateAccountInputSchema>;

/**
 * Corrects an account's name or address, the administrator's own included.
 * An identity provider keeps the accounts it provisions: it would write
 * its values back. A link mailed to the old address stops working, so the
 * mailbox left behind cannot open the account, and is told so. An address
 * `ADMIN_EMAILS` lists brings administration (ADR 0165), and is not left
 * while it is listed. The sign-in trail names what changed, never the values.
 */
export async function updateAccount(
  db: Database,
  actorId: string,
  input: UpdateAccountInput,
  giver: AddressGiver,
): Promise<{ displayName: boolean; email: boolean }> {
  if (input.userId === ERASED_USER_ID) {
    throw new AppError("invalid_account");
  }
  try {
    return await withAudit(
      db,
      { userId: actorId, source: "web" },
      async (tx) => {
        const account = await tx
          .selectFrom("users")
          .select([
            "email",
            "displayName",
            "scimUserName",
            "deprovisionedAt",
            "program",
          ])
          .where("id", "=", input.userId)
          .forUpdate()
          .executeTakeFirst();
        if (!account) throw new AppError("unknown_account");
        if (account.scimUserName !== null && account.deprovisionedAt === null) {
          throw new AppError("invalid_account");
        }
        const displayName = input.displayName ?? account.displayName;
        const email = input.email?.toLowerCase() ?? account.email;
        const changed = {
          displayName: account.displayName !== displayName,
          email: account.email !== email,
        };
        // Its address is no mailbox: only its name changes.
        if (account.program && changed.email) {
          throw new AppError("program_account");
        }
        if (changed.email) assertPersonAddress(email);
        if (!changed.displayName && !changed.email) return changed;
        const makesAdmin = changed.email && bringsAdmin(email, giver);
        await tx
          .updateTable("users")
          .set({ displayName, email })
          .where("id", "=", input.userId)
          .execute();
        if (changed.email) {
          await leaveAddress(
            tx,
            { userId: input.userId, address: account.email },
            giver.adminEmails,
          );
        }
        for (const detail of [
          changed.displayName ? ("display_name" as const) : null,
          changed.email ? ("email" as const) : null,
        ]) {
          if (!detail) continue;
          await recordAuthEvent(tx, {
            action: "account_updated",
            userId: input.userId,
            actorId,
            method: "admin",
            detail,
          });
        }
        if (makesAdmin) {
          await giveListedRole(tx, {
            userId: input.userId,
            actorId,
            method: "admin",
          });
        }
        return changed;
      },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("account_already_exists");
    }
    throw error;
  }
}

/**
 * Creates an account for someone else, with no password: the link its
 * creator hands over or mails sets the first one. Sign-up policy and
 * sign-up domains do not apply, the administrator chose this address; the
 * domains people are invited from do, for the bases it joins. Those may be
 * any live base: Administration decides who sees which base (ADR 0057),
 * each role given here on the change trail under the administrator's
 * name, and the account's creation on the sign-in trail. An address
 * `ADMIN_EMAILS` lists makes an administrator (ADR 0165).
 */
export async function createAccount(
  db: Database,
  actorId: string,
  input: z.infer<typeof createAccountInputSchema>,
  giver: AddressGiver,
  /** From Administration's page, or with a token of its API (ADR 0086). */
  method: "admin" | "admin_token" = "admin",
): Promise<{ id: string; email: string; displayName: string }> {
  const email = input.email.toLowerCase();
  assertPersonAddress(email);
  const { memberships } = input;
  const admin = bringsAdmin(email, giver) || input.admin;
  if (memberships.length > 0) await assertMemberDomain(db, email);
  try {
    return await withAudit(
      db,
      { userId: actorId, source: "web" },
      async (tx) => {
        const row = await tx
          .insertInto("users")
          .values({ email, displayName: input.displayName })
          .returning(["id", "email", "displayName"])
          .executeTakeFirst();
        if (!row) throw new AppError("no_row");
        if (admin) {
          await setInstanceAttribution(tx, {
            userId: row.id,
            role: "administrator",
            held: true,
            givenBy: actorId,
          });
        }
        await giveFirstRoles(tx, row.id, memberships);
        await recordAuthEvent(tx, {
          action: "account_created",
          userId: row.id,
          actorId,
          method,
          detail: admin ? "as_admin" : null,
        });
        return row;
      },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("account_already_exists");
    }
    throw error;
  }
}

/** The roles an account starts with, each on a live base. */
async function giveFirstRoles(
  tx: AuditTx,
  userId: string,
  memberships: z.infer<typeof membershipsSchema>,
): Promise<void> {
  if (memberships.length === 0) return;
  const live = await tx
    .selectFrom("bases")
    .select("id")
    .where(
      "id",
      "in",
      memberships.map((row) => row.baseId),
    )
    .where(liveBase())
    .execute();
  if (live.length !== memberships.length) throw new AppError("not_found");
  for (const { baseId, role } of memberships) {
    await bindRole(tx, userId, await resolveGiven(tx, role), baseId);
  }
}

/**
 * Creates an account a program acts as (ADR 0269): a name, roles as any
 * account has them, and tokens an administrator makes for it. Nobody signs
 * in to it, so it goes on when whoever made it leaves.
 */
export async function createProgram(
  db: Database,
  actorId: string,
  input: z.infer<typeof createProgramInputSchema>,
): Promise<{ id: string; email: string }> {
  return withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    const row = await tx
      .insertInto("users")
      .values({
        email: programAddress(
          input.displayName,
          randomBytes(4).toString("hex"),
        ),
        displayName: input.displayName,
        program: true,
      })
      .returning(["id", "email"])
      .executeTakeFirst();
    if (!row) throw new AppError("no_row");
    await giveFirstRoles(tx, row.id, input.memberships);
    await recordAuthEvent(tx, {
      action: "account_created",
      userId: row.id,
      actorId,
      method: "admin",
      detail: "for_program",
    });
    return row;
  });
}

/**
 * Makes a token for a program, shown once to the administrator who asks for
 * it. A person's tokens are their own: nobody else makes one.
 */
export async function createProgramToken(
  db: Database,
  actorId: string,
  { userId, name, days, ...scope }: z.infer<typeof programTokenInputSchema>,
) {
  const account = await db
    .selectFrom("users")
    .select(["program", "disabledAt"])
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!account) throw new AppError("unknown_account");
  if (!account.program) throw new AppError("invalid_account");
  if (account.disabledAt) throw new AppError("account_disabled");
  return createApiToken(db, userId, name, {
    ...scope,
    days: tokenDays(days, await readSettings(db)),
    detail: "for_program",
    madeBy: actorId,
  });
}

/**
 * Where an account comes from: made here, bound to a sign-on, provisioned,
 * or made for a program.
 */
type AccountOrigin = "local" | "sso" | "scim" | "program";

function originOf(account: {
  program: boolean;
  scimUserName: string | null;
  signOn: boolean;
}): AccountOrigin {
  if (account.program) return "program";
  if (account.scimUserName !== null) return "scim";
  return account.signOn ? "sso" : "local";
}

/**
 * One account as Administration opens it (ROADMAP #19): identity, status,
 * lock, origin, how it signs in, its single sign-on identities, sessions,
 * API tokens, bases and roles (its own and those its groups give), and its
 * last sign-in events. Never a secret: no token, no subject a provider keeps.
 */
export async function getAccountDetail(db: Database, userId: string) {
  if (userId === ERASED_USER_ID) throw new AppError("invalid_account");
  const account = await db
    .selectFrom("users as u")
    .select([
      "u.id",
      "u.email",
      "u.displayName",
      isAdminOf("u.id").as("isAdmin"),
      isSupportOf("u.id").as("isSupport"),
      isAuditorOf("u.id").as("isAuditor"),
      instanceRolesOf("u.id").as("instanceRoles"),
      "u.disabledAt",
      "u.disabledReason",
      "u.createdAt",
      "u.scimUserName",
      "u.deprovisionedAt",
      "u.lockedAt",
      "u.program",
      sqlTag<boolean>`exists (select 1 from password_hashes p where p.user_id = u.id)`.as(
        "hasPassword",
      ),
    ])
    .where("u.id", "=", userId)
    .executeTakeFirst();
  if (!account) throw new AppError("unknown_account");
  const held = sqlTag<boolean>`(b.user_id = ${userId} or b.group_id in (
    select group_id from group_members where user_id = ${userId}))`;
  const [
    policy,
    factors,
    identities,
    sessions,
    tokens,
    bases,
    onTables,
    signIns,
    ends,
  ] = await Promise.all([
    readSettings(db),
    factorMethods(db, userId),
    db
      .selectFrom("ssoIdentities")
      .select(["provider", "issuer", "lastSeenAt"])
      .where("userId", "=", userId)
      .orderBy("provider")
      .execute(),
    db
      .selectFrom("sessions")
      .select(["id", "createdAt", "expiresAt"])
      .where("userId", "=", userId)
      .where("expiresAt", ">", new Date())
      .orderBy("createdAt", "desc")
      .limit(50)
      .execute(),
    listApiTokens(db, userId),
    db
      .selectFrom("attributions as b")
      .innerJoin("bases as base", "base.id", "b.scopeId")
      .leftJoin("groups as g", "g.id", "b.groupId")
      .leftJoin("madeRoles as m", "m.id", "b.madeRoleId")
      .select([
        "base.id",
        "base.name",
        "b.role",
        "b.endsAt",
        "g.displayName as viaGroup",
        ...MADE_COLUMNS,
      ])
      .where(held)
      .where("b.scope", "=", "base")
      .where((eb) =>
        eb.or([
          eb("b.endsAt", "is", null),
          eb("b.endsAt", ">", sqlTag<Date>`now()`),
        ]),
      )
      .where(liveBase("base"))
      .orderBy("base.name", "asc")
      .orderBy("g.displayName", "asc")
      .execute(),
    // The bases it holds a role in on some tables, whatever it holds on
    // the base (ADR 0131).
    db
      .selectFrom("attributions as b")
      .innerJoin("dataTables as t", "t.id", "b.scopeId")
      .innerJoin("bases as base", "base.id", "t.baseId")
      .select(["base.id", "base.name"])
      .select((eb) => eb.fn.count<string>("b.scopeId").distinct().as("tables"))
      .where(held)
      .where("b.scope", "=", "table")
      .where((eb) =>
        eb.or([
          eb("b.endsAt", "is", null),
          eb("b.endsAt", ">", sqlTag<Date>`now()`),
        ]),
      )
      .where(liveTable("t"))
      .where(liveBase("base"))
      .groupBy(["base.id", "base.name"])
      .orderBy("base.name", "asc")
      .execute(),
    db
      .selectFrom("authEvents")
      .select(["id", "occurredAt", "action", "method", "detail", "ip"])
      .where("userId", "=", userId)
      .orderBy("occurredAt", "desc")
      .limit(20)
      .execute(),
    // When each of its roles of Administration ends, those that do.
    db
      .selectFrom("attributions")
      .select(["instanceRole", "endsAt"])
      .where("userId", "=", userId)
      .where("scope", "=", "instance")
      .where("endsAt", ">", new Date())
      .execute(),
  ]);
  const lock = lockState(account.lockedAt, policy, account.isAdmin);
  return {
    id: account.id,
    email: account.email,
    displayName: account.displayName,
    isAdmin: account.isAdmin,
    isSupport: account.isSupport,
    isAuditor: account.isAuditor,
    instanceRoles: knownInstanceRoles(account.instanceRoles),
    /** The last instant each role of Administration gives, if it ends. */
    roleEnds: Object.fromEntries(
      ends.flatMap((row) =>
        row.instanceRole && row.endsAt
          ? [[row.instanceRole, row.endsAt.toISOString()]]
          : [],
      ),
    ) as Partial<Record<InstanceCaller, string>>,
    origin: originOf({ ...account, signOn: identities.length > 0 }),
    hasPassword: account.hasPassword,
    provisioned: account.scimUserName !== null,
    deprovisioned: account.deprovisionedAt !== null,
    disabledAt: account.disabledAt?.toISOString() ?? null,
    disabledReason: account.disabledReason,
    createdAt: account.createdAt.toISOString(),
    lock: lock.locked ? { until: lock.until?.toISOString() ?? null } : null,
    factors,
    identities: identities.map((row) => ({
      provider: row.provider,
      issuer: row.issuer,
      lastSeenAt: row.lastSeenAt.toISOString(),
    })),
    sessions: sessions.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
    })),
    tokens,
    bases: bases.map((row) => ({
      id: row.id,
      name: row.name,
      role: givenOf(row),
      viaGroup: row.viaGroup,
      endsAt: row.endsAt?.toISOString() ?? null,
    })),
    /** The bases it reaches by a role on some of their tables alone. */
    tableBases: onTables
      .filter((row) => !bases.some((base) => base.id === row.id))
      .map((row) => ({
        id: row.id,
        name: row.name,
        tables: Number(row.tables),
      })),
    signIns: signIns.map((row) => ({
      id: row.id,
      occurredAt: row.occurredAt.toISOString(),
      action: row.action,
      method: row.method,
      detail: row.detail,
      ip: row.ip,
    })),
  };
}

/**
 * The account an administrator gives a role on a base, changes it, or
 * takes it away, and that live base (ROADMAP #68, ADR 0057). Returns the
 * account's address, which the invitation domains are checked against.
 */
export async function assertGrantable(
  db: Database,
  input: { userId: string; baseId: string },
): Promise<{ email: string }> {
  if (input.userId === ERASED_USER_ID) throw new AppError("invalid_account");
  const account = await db
    .selectFrom("users")
    .select("email")
    .where("id", "=", input.userId)
    .executeTakeFirst();
  if (!account) throw new AppError("unknown_account");
  await assertLiveBase(db, input.baseId);
  return account;
}

/** Refuses a base that is not there, or is in the trash. */
export async function assertLiveBase(
  db: Database,
  baseId: string,
): Promise<void> {
  const base = await db
    .selectFrom("bases")
    .select("id")
    .where("id", "=", baseId)
    .where(liveBase())
    .executeTakeFirst();
  if (!base) throw new AppError("not_found");
}

/**
 * Live bases to give a person a role on, by name: any base, since
 * Administration decides who sees which (ADR 0057). Each comes with the
 * names of its owners, so two bases of the same name can be told apart.
 */
export async function listBaseChoices(
  db: Database,
  input: { search?: string | undefined; limit: number },
) {
  const pattern = input.search
    ? `%${input.search.replace(/[%_\\]/g, "\\$&")}%`
    : undefined;
  return db
    .selectFrom("bases as b")
    .select([
      "b.id",
      "b.name",
      sqlTag<
        string[]
      >`array(select u.display_name from attributions r join users u on u.id = r.user_id where r.scope = 'base' and r.scope_id = b.id and r.role = 'owner' order by u.display_name limit 3)`.as(
        "owners",
      ),
    ])
    .where(liveBase("b"))
    .$if(pattern !== undefined, (query) =>
      query.where("b.name", "ilike", pattern ?? ""),
    )
    .orderBy("b.name", "asc")
    .orderBy("b.id", "asc")
    .limit(input.limit)
    .execute();
}

/**
 * Gives or takes away administration. The instance keeps one active
 * administrator at least, and whoever has an address `ADMIN_EMAILS`
 * lists stays one: the next start would give it back (ADR 0165). The
 * change is on the sign-in trail under the name of who made it; one that
 * changes nothing leaves no event.
 */
export async function setUserAdmin(
  db: Database,
  actorId: string,
  userId: string,
  admin: boolean,
  adminEmails: string | undefined,
): Promise<void> {
  await changeInstanceRole(
    db,
    actorId,
    { userId, role: "administrator", held: admin },
    admin ? "admin_granted" : "admin_revoked",
    async (tx) => {
      if (admin) return;
      // Locked: its address cannot become a listed one meanwhile.
      const { email } = await tx
        .selectFrom("users")
        .select("email")
        .where("id", "=", userId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (isListedAdmin(email, adminEmails)) {
        throw new AppError("set_by_environment");
      }
      await assertKeepsPasswordAdmin(tx, userId);
      // Locking the active administrators' roles keeps two of them from
      // removing each other at the same moment and leaving none.
      const others = await tx
        .selectFrom("attributions as a")
        .innerJoin("users as u", "u.id", "a.userId")
        .select("a.id")
        .where("a.scope", "=", "instance")
        .where("a.instanceRole", "=", "administrator")
        .where("u.disabledAt", "is", null)
        .where("a.userId", "<>", userId)
        .forUpdate("a")
        .execute();
      if (others.length === 0) {
        throw new AppError("invalid_account");
      }
    },
  );
}

/**
 * Grants or revokes the support (helpdesk) role (ADR 0054), on the
 * sign-in trail as administration is.
 */
export async function setUserSupport(
  db: Database,
  actorId: string,
  userId: string,
  support: boolean,
): Promise<void> {
  await changeInstanceRole(
    db,
    actorId,
    { userId, role: "support", held: support },
    support ? "support_granted" : "support_revoked",
  );
}

/**
 * Makes an account an auditor, or no longer one (ADR 0071): it reads
 * Administration and changes nothing. On the sign-in trail as
 * administration and support are.
 */
export async function setUserAuditor(
  db: Database,
  actorId: string,
  userId: string,
  auditor: boolean,
): Promise<void> {
  await changeInstanceRole(
    db,
    actorId,
    { userId, role: "auditor", held: auditor },
    auditor ? "auditor_granted" : "auditor_revoked",
  );
}

/**
 * Gives a part of Administration, or takes it away (ROADMAP #34, ADR
 * 0126), on the sign-in trail as the other roles of Administration are.
 */
export async function setInstanceRole(
  db: Database,
  actorId: string,
  input: { userId: string; role: InstanceRole; granted: boolean },
): Promise<void> {
  await changeInstanceRole(
    db,
    actorId,
    { userId: input.userId, role: input.role, held: input.granted },
    `${input.role}_${input.granted ? "granted" : "revoked"}`,
  );
}

/**
 * Gives or takes away one of Administration's roles, an attribution at
 * the instance (ADR 0131), on the change trail under its giver and on the
 * sign-in trail as `account_updated`. Asking again what holds changes
 * nothing and says nothing; an id no account has is refused.
 */
async function changeInstanceRole(
  db: Database,
  actorId: string,
  input: { userId: string; role: InstanceCaller; held: boolean },
  detail: SignInDetail,
  first?: (tx: AuditTx) => Promise<void>,
): Promise<void> {
  if (input.userId === ERASED_USER_ID) {
    throw new AppError("invalid_account");
  }
  await withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    await assertAccount(tx, input.userId);
    const holds = await tx
      .selectFrom("attributions")
      .select("id")
      .where("userId", "=", input.userId)
      .where("scope", "=", "instance")
      .where("instanceRole", "=", input.role)
      .where((eb) =>
        eb.or([eb("endsAt", "is", null), eb("endsAt", ">", new Date())]),
      )
      .executeTakeFirst();
    if (Boolean(holds) === input.held) return;
    await first?.(tx);
    await setInstanceAttribution(tx, { ...input, givenBy: actorId });
    await recordAuthEvent(tx, {
      action: "account_updated",
      userId: input.userId,
      actorId,
      method: "admin",
      detail,
    });
  });
}

/** Refuses an id no account has: an unchanged flag is not an unknown one. */
async function assertAccount(
  db: Pick<Database, "selectFrom">,
  userId: string,
): Promise<void> {
  const account = await db
    .selectFrom("users")
    .select("id")
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!account) throw new AppError("unknown_account");
}

/* ------------------------------------------------------------------ */
/* Health                                                              */
/* ------------------------------------------------------------------ */

type Check = {
  ok: boolean;
  ms: number;
  detail?: string;
  /** Why the object store does not serve, in a kind the page has words for. */
  trouble?: StoreTrouble["kind"];
};

/** A failed check's reason, by its code or its name: never its message. */
function reasonOf(error: unknown): Pick<Check, "detail" | "trouble"> {
  if (error instanceof AppError) return { detail: error.code };
  return { detail: error instanceof Error ? error.name : "Error" };
}

async function timed(
  run: () => Promise<unknown>,
  told: typeof reasonOf = reasonOf,
): Promise<Check> {
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  try {
    await run();
    return { ok: true, ms: ms() };
  } catch (error) {
    return { ok: false, ms: ms(), ...told(error) };
  }
}

/** Why the files' store does not serve, by what it or the network answered. */
function storageReason(error: unknown): ReturnType<typeof reasonOf> {
  const trouble = storeTrouble(error);
  return trouble
    ? { detail: trouble.code, trouble: trouble.kind }
    : reasonOf(error);
}

/**
 * Whether the role that owns the instance's tables is a superuser, as a
 * volume made before the role was limited keeps `POSTGRES_USER`: the
 * functions it owns, which the application calls, run with its rights.
 * The application's own role is limited at every start and would not
 * say it. Told, never refused.
 */
export async function databaseOwnerIsSuperuser(db: Database): Promise<boolean> {
  const found = await sqlTag<{ superuser: boolean }>`
    select r.rolsuper as superuser
      from pg_class c join pg_roles r on r.oid = c.relowner
     where c.oid = 'public.audit_events'::regclass
  `.execute(db);
  return found.rows[0]?.superuser === true;
}

/**
 * Whether the role the instance signs in as owns its tables: it could then
 * rewrite the trails (ADR 0119). Told, never refused.
 */
export async function databaseRoleOwnsTables(db: Database): Promise<boolean> {
  const found = await sqlTag<{ owns: boolean }>`
    select tableurdb_role_owns_store(current_user) as owns
  `.execute(db);
  return found.rows[0]?.owns === true;
}

/**
 * Whether the role the instance signs in as is a superuser: what a stack
 * made before the role was limited still has. Told, never refused.
 */
export async function databaseRoleIsSuperuser(db: Database): Promise<boolean> {
  const found = await sqlTag<{ superuser: boolean }>`
    select rolsuper as superuser from pg_roles where rolname = current_user
  `.execute(db);
  return found.rows[0]?.superuser === true;
}

export async function instanceHealth(deps: {
  db: Database;
  bus: Bus;
  files: FileStore;
}) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const database = await timed(() => sqlTag`select 1`.execute(deps.db));
  // Realtime rides on a PostgreSQL connection that listens (ADR 0009).
  const realtime = deps.bus.listening()
    ? { ok: true, ms: 0, detail: "listening" }
    : { ok: false, ms: 0, detail: "reconnecting" };
  const checked = await timed(() => deps.files.check(), storageReason);
  const storage = {
    ...checked,
    detail: checked.ok
      ? deps.files.driver
      : `${deps.files.driver}: ${checked.detail ?? "error"}`,
  };
  const storageShared = await storeIsShared(deps.db).catch(() => false);
  // Background work waiting in graphile-worker; permanently failed jobs aside.
  const queued = await sqlTag<{ value: number }>`
    select count(*)::int as value from graphile_worker.jobs
    where locked_at is null and attempts < max_attempts
  `
    .execute(deps.db)
    .then((result) => result.rows[0]?.value ?? 0)
    .catch(() => -1);
  const value = sqlTag<number>`count(*)::int`.as("value");
  const pending = await deps.db
    .selectFrom("deliveries")
    .select(value)
    .where("status", "=", "pending")
    .executeTakeFirst();
  const failedDeliveries = await deps.db
    .selectFrom("deliveries")
    .select(value)
    .where("status", "=", "failed")
    .where("createdAt", ">", since)
    .executeTakeFirst();
  const failedRuns = await deps.db
    .selectFrom("automationRuns")
    .select(value)
    .where("status", "=", "failed")
    .where("finishedAt", ">", since)
    .executeTakeFirst();
  const jobCounts = await deps.db
    .selectFrom("jobs")
    .select(["status", value])
    .where((eb) =>
      eb.or([
        eb("status", "in", ["queued", "running"]),
        eb.and([eb("status", "=", "failed"), eb("createdAt", ">", since)]),
      ]),
    )
    .groupBy("status")
    .execute();
  const jobsIn = (status: string) =>
    jobCounts.find((row) => row.status === status)?.value ?? 0;
  const userCount = await deps.db
    .selectFrom("users")
    .select(value)
    .where("id", "<>", ERASED_USER_ID)
    .executeTakeFirst();
  const baseCount = await deps.db
    .selectFrom("bases")
    .select(value)
    .where("deletedAt", "is", null)
    .executeTakeFirst();
  const tableCount = await deps.db
    .selectFrom("dataTables")
    .select(value)
    .where("deletedAt", "is", null)
    .executeTakeFirst();
  const activeSessions = await deps.db
    .selectFrom("sessions")
    .select(value)
    .where("expiresAt", ">", new Date())
    .executeTakeFirst();
  const files = await deps.db
    .selectFrom("attachments")
    .select([value, sqlTag<string>`coalesce(sum(size), 0)::text`.as("bytes")])
    .executeTakeFirst();
  const memory = process.memoryUsage();
  const databaseBytes = await sqlTag<{ bytes: string }>`
    select pg_database_size(current_database())::text as bytes
  `
    .execute(deps.db)
    .then((result) => Number(result.rows[0]?.bytes ?? 0))
    .catch(() => null);
  const disk = await diskSpace(deps.files);
  const integrationErrors = await deps.db
    .selectFrom("instanceIntegrations")
    .select(["id", "name", "provider", "lastError", "lastDeliveryAt"])
    .where((eb) =>
      eb.or([eb("status", "=", "error"), eb("lastError", "is not", null)]),
    )
    .orderBy("updatedAt", "desc")
    .limit(10)
    .execute();
  const databaseSuperuser = await databaseRoleIsSuperuser(deps.db).catch(
    () => false,
  );
  const databaseOwnerSuperuser = await databaseOwnerIsSuperuser(deps.db).catch(
    () => false,
  );
  const databaseOwnsTables = await databaseRoleOwnsTables(deps.db).catch(
    () => false,
  );
  return {
    build: BUILD,
    databaseSuperuser,
    databaseOwnerSuperuser,
    databaseOwnsTables,
    storageShared,
    checks: { database, realtime, storage },
    queue: {
      events: queued,
      pendingDeliveries: pending?.value ?? 0,
      failedDeliveries24h: failedDeliveries?.value ?? 0,
      failedRuns24h: failedRuns?.value ?? 0,
      jobsQueued: jobsIn("queued"),
      jobsRunning: jobsIn("running"),
      failedJobs24h: jobsIn("failed"),
    },
    counts: {
      users: userCount?.value ?? 0,
      bases: baseCount?.value ?? 0,
      tables: tableCount?.value ?? 0,
      activeSessions: activeSessions?.value ?? 0,
      files: files?.value ?? 0,
      fileBytes: Number(files?.bytes ?? 0),
    },
    memory: { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed },
    databaseBytes,
    disk,
    integrationErrors: integrationErrors.map((row) => ({
      id: row.id,
      name: row.name,
      provider: row.provider,
      lastError: row.lastError,
      lastDeliveryAt: row.lastDeliveryAt?.toISOString() ?? null,
    })),
    node: process.version,
    uptimeSeconds: Math.round(process.uptime()),
  };
}

/* ------------------------------------------------------------------ */
/* Audit log                                                           */
/* ------------------------------------------------------------------ */

/** The kind of a delegated access an event of the trail names (ADR 0131). */
function accessKindOf(table: string | null, value: unknown): string | null {
  if (table !== "delegated_accesses" || !value || typeof value !== "object") {
    return null;
  }
  const kind = (value as Record<string, unknown>).kind;
  return typeof kind === "string" ? kind : null;
}

/**
 * What an event of the catalog that is no table's belongs to, read from the
 * row it kept: its base, or its dashboard for a widget or a dashboard's link.
 */
function catalogPlaceOf(
  table: string | null,
  value: unknown,
): { baseId: string | null; dashboardId: string | null } {
  const row =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const base = table === "bases" ? row.id : row.base_id;
  return {
    baseId: typeof base === "string" ? base : null,
    dashboardId: typeof row.dashboard_id === "string" ? row.dashboard_id : null,
  };
}

export async function instanceAudit(
  db: Database,
  input: {
    userId?: string;
    tableId?: string;
    action?: AuditAction;
    source?: string;
    cursor?: TrailCursor;
    from?: string;
    to?: string;
    /** `asc` is oldest first. The cursor walks the same way. */
    direction?: "asc" | "desc";
    limit: number;
  },
) {
  const asc = input.direction === "asc";
  let query = db
    .selectFrom("auditEvents as e")
    .leftJoin("users as u", "u.id", "e.userId")
    .leftJoin("users as p", "p.id", "e.impersonatedUserId")
    .leftJoin("dataTables as t", "t.id", "e.tableId")
    .leftJoin("bases as b", "b.id", "t.baseId")
    .select([
      "e.id",
      "e.occurredAt",
      "e.action",
      "e.recordId",
      "e.reason",
      "e.source",
      "e.catalogTable",
      "e.oldValue",
      "e.newValue",
      "e.userId",
      "u.displayName as userName",
      "p.displayName as actingName",
      "e.tableId",
      "t.name as tableName",
      "b.name as baseName",
      // Full precision: a cursor built from a millisecond would find this
      // row again, or miss its neighbours.
      exactInstant("e.occurredAt").as("occurredExact"),
    ]);
  if (input.userId) query = query.where("e.userId", "=", input.userId);
  if (input.tableId) query = query.where("e.tableId", "=", input.tableId);
  if (input.action) query = query.where("e.action", "=", input.action);
  if (input.source) {
    const prefix = `${input.source.replace(/[%_\\]/g, "\\$&")}%`;
    query = query.where("e.source", "ilike", prefix);
  }
  if (input.from) {
    query = query.where("e.occurredAt", ">=", new Date(input.from));
  }
  if (input.to) {
    query = query.where("e.occurredAt", "<=", new Date(input.to));
  }
  query = query.where(pastCursor(input.cursor, asc));
  const rows = await query
    .orderBy("e.occurredAt", asc ? "asc" : "desc")
    .orderBy("e.id", asc ? "asc" : "desc")
    .limit(input.limit + 1)
    .execute();
  const page = rows.slice(0, input.limit).map((row) => ({
    ...row,
    // An export changed no field: it says what was taken out.
    exported: row.action === "export" ? exportRecordOf(row.newValue) : null,
    // Nor did a purge: it says what it removed from the trail.
    purged: row.action === "purge" ? purgeRecordOf(row.newValue) : null,
    // Nor did an administrator opening a base: it says which, until when.
    opened: row.action === "access" ? accessRecordOf(row.newValue) : null,
    // A base, a dashboard, a folder, a link to a whole base, an invitation:
    // an event of the catalog that is no table's still belongs to a base.
    place:
      row.action === "catalog" && row.tableId === null
        ? catalogPlaceOf(row.catalogTable, row.newValue ?? row.oldValue)
        : null,
  }));
  const dashboardIds = [
    ...new Set(page.flatMap((row) => row.place?.dashboardId ?? [])),
  ];
  const dashboardBases = new Map(
    dashboardIds.length === 0
      ? []
      : (
          await db
            .selectFrom("dashboards")
            .select(["id", "baseId"])
            .where("id", "in", dashboardIds)
            .execute()
        ).map((dashboard) => [dashboard.id, dashboard.baseId]),
  );
  const placeBase = (place: (typeof page)[number]["place"]) =>
    place?.baseId ?? dashboardBases.get(place?.dashboardId ?? "");
  // A base's file and an opening name their base itself, not a table of it.
  const baseIds = [
    ...new Set(
      page.flatMap(
        (row) =>
          row.exported?.baseId ??
          row.opened?.baseId ??
          placeBase(row.place) ??
          [],
      ),
    ),
  ];
  const baseNames = new Map(
    baseIds.length === 0
      ? []
      : (
          await db
            .selectFrom("bases")
            .select(["id", "name"])
            .where("id", "in", baseIds)
            .execute()
        ).map((base) => [base.id, base.name]),
  );
  return {
    events: page.map(
      ({
        oldValue,
        newValue,
        exported,
        purged,
        opened,
        place,
        occurredExact: _exact,
        ...row
      }) => ({
        ...row,
        // A base since deleted keeps the name it had when it was opened.
        baseName:
          row.baseName ??
          baseNames.get(
            // Rows copied elsewhere name the base they went to, not theirs.
            (exported?.kind === "table" ? undefined : exported?.baseId) ??
              opened?.baseId ??
              placeBase(place) ??
              "",
          ) ??
          opened?.base ??
          null,
        occurredAt: row.occurredAt.toISOString(),
        // Field names only: values stay in the table's own history, behind its rights.
        fields:
          exported || purged || opened ? [] : changedKeys(oldValue, newValue),
        purged: purged
          ? { events: purged.events, before: purged.before }
          : null,
        opened: opened
          ? { until: opened.until, endedAt: opened.endedAt ?? null }
          : null,
        exported: exported
          ? {
              kind: exported.kind,
              format: exported.format,
              rows: exported.rows ?? null,
              // Null once the base the rows went to is gone.
              into:
                exported.kind === "table"
                  ? (baseNames.get(exported.baseId ?? "") ?? null)
                  : null,
            }
          : null,
        // What acts without a session is one table: its kind names it.
        accessKind: accessKindOf(row.catalogTable, newValue ?? oldValue),
      }),
    ),
    next: rows.length > input.limit ? lastCursor(page) : null,
  };
}
