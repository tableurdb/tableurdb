import { sign, verify, type KeyRing } from "../auth/key-ring.js";
import { createHash, randomBytes } from "node:crypto";
import {
  type AclSubject,
  AppError,
  type InstanceSettings,
  isProgramAddress,
  memberDomainAllowed,
  type Given,
  type Grant,
  normalizeEmbedOrigins,
  normalizeViewConfig,
  type Role,
  roleFor,
  storedEmbedOrigins,
  ceilingOf,
} from "@tableurdb/core";
import type {
  DashboardRow,
  Database,
  Executor,
  TableRow,
  ViewRow,
} from "@tableurdb/db";
import { type RawBuilder, sql } from "kysely";
import { hashPassword, verifyPassword } from "../auth/argon2.js";
import { accessEnd, liveAccess, sqlArray } from "../auth/delegated.js";
import { endOfChanged, liveAttribution } from "./attributions.js";
import { type AuditTx, withAudit } from "./audit-context.js";
import { ERASED_USER_ID } from "./erasure.js";
import { liveBase, liveDashboard, liveTable, liveView } from "./live.js";
import {
  bindingsFrom,
  givenColumns,
  givenOf,
  MADE_COLUMNS,
} from "./made-roles.js";
import { readGateSettings } from "../settings.js";
import { holdKey } from "../sources/row-key.js";
import { joinWorkspace } from "./workspaces.js";

const INVITATION_TTL_MS = ceilingOf("protocol.invitation_ms");
const SHARE_ACCESS_TTL_MS = ceilingOf("protocol.link_unlocked_ms");
const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function isToken(value: string): boolean {
  return TOKEN.test(value);
}

/* ------------------------------------------------------------------ */
/* Roles on a table                                                    */
/* ------------------------------------------------------------------ */

/**
 * Who reaches a table, by a role on its base or on it, their own or a
 * group's (ADR 0131): what each gives, and the role of their own on the
 * table, which adds to the base's. Beside them, the groups given a role on
 * the table itself, with the role each holds on its base.
 */
export async function listTableAccess(
  db: Database,
  table: { id: string; baseId: string },
) {
  const rows = await db
    .selectFrom("attributions as a")
    .leftJoin("groupMembers as gm", "gm.groupId", "a.groupId")
    .innerJoin("users as u", (join) =>
      join.on(sql<boolean>`u.id = coalesce(a.user_id, gm.user_id)`),
    )
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select([
      "u.id as userId",
      "u.displayName",
      "u.email",
      "a.role",
      "a.scope",
      "a.scopeId",
      "a.groupId",
      "a.endsAt",
      ...MADE_COLUMNS,
    ])
    .where((eb) =>
      eb.or([
        eb.and([
          eb("a.scope", "=", "base"),
          eb("a.scopeId", "=", table.baseId),
        ]),
        eb.and([eb("a.scope", "=", "table"), eb("a.scopeId", "=", table.id)]),
      ]),
    )
    .where(liveAttribution)
    .execute();
  const people = new Map<
    string,
    {
      userId: string;
      displayName: string;
      email: string;
      baseRole: Grant | null;
      tableRole: Grant | null;
      /** Their own role on the table, which the list changes: a key or an id. */
      tableGiven: string | null;
      /** When their own role on the table ends (ADR 0146), or null. */
      tableEndsAt: string | null;
      /** Whether they hold a role of their own on the base, not a group's. */
      baseOwn: boolean;
      bindings: ReturnType<typeof bindingsFrom>;
    }
  >();
  for (const row of rows) {
    const relevant =
      (row.scope === "base" && row.scopeId === table.baseId) ||
      (row.scope === "table" && row.scopeId === table.id);
    if (!relevant) continue;
    const current = people.get(row.userId) ?? {
      userId: row.userId,
      displayName: row.displayName,
      email: row.email,
      baseRole: null,
      tableRole: null,
      tableGiven: null,
      tableEndsAt: null,
      baseOwn: false,
      bindings: [],
    };
    current.bindings = [...current.bindings, ...bindingsFrom([row])];
    current.baseRole = roleFor(current.bindings, "base", table.baseId);
    current.tableRole = roleFor(current.bindings, "table", table.id);
    const own = givenOf(row);
    if (row.scope === "table" && row.groupId === null && own !== null) {
      current.tableGiven = typeof own === "string" ? own : own.id;
      current.tableEndsAt = row.endsAt
        ? new Date(row.endsAt).toISOString()
        : null;
    }
    if (row.scope === "base" && row.groupId === null && own !== null) {
      current.baseOwn = true;
    }
    people.set(row.userId, current);
  }
  return {
    people: [...people.values()].map(
      ({ bindings: _bindings, ...person }) => person,
    ),
    groups: await tableGroups(db, table),
  };
}

/**
 * The groups given a role on a table, by the attribution there (ADR
 * 0131): its role, which a rule may narrow, and the role the group holds
 * on the base, which gives the table whole.
 */
async function tableGroups(
  db: Database,
  table: { id: string; baseId: string },
) {
  const rows = await db
    .selectFrom("attributions as a")
    .innerJoin("groups as g", "g.id", "a.groupId")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select([
      "g.id as groupId",
      "g.displayName",
      "a.role",
      "a.scope",
      "a.scopeId",
      "a.endsAt",
      ...MADE_COLUMNS,
      sql<number>`(select count(*)::int from group_members gm where gm.group_id = g.id)`.as(
        "members",
      ),
    ])
    .where((eb) =>
      eb.or([
        eb.and([
          eb("a.scope", "=", "base"),
          eb("a.scopeId", "=", table.baseId),
        ]),
        eb.and([eb("a.scope", "=", "table"), eb("a.scopeId", "=", table.id)]),
      ]),
    )
    .where(liveAttribution)
    .orderBy(sql`lower(g.display_name)`)
    .execute();
  const onBase = new Map(
    rows
      .filter((row) => row.scope === "base")
      .map((row) => [
        row.groupId,
        roleFor(bindingsFrom([row]), "base", table.baseId),
      ]),
  );
  return rows.flatMap((row) => {
    const given = givenOf(row);
    if (row.scope !== "table" || given === null) return [];
    return [
      {
        groupId: row.groupId,
        displayName: row.displayName,
        members: row.members,
        tableRole: roleFor(bindingsFrom([row]), "table", table.id),
        tableGiven: typeof given === "string" ? given : given.id,
        /** When the group's role on the table ends (ADR 0146), or null. */
        tableEndsAt: row.endsAt ? new Date(row.endsAt).toISOString() : null,
        baseRole: onBase.get(row.groupId) ?? null,
      },
    ];
  });
}

/**
 * The person, when the base already reaches them: a role there, on the
 * base or one of its tables, their own or a group's, ended or not. Its
 * members already see them. Anyone else is reached through an invitation
 * to their address, so an id names no one here whether it is an
 * account's or not.
 */
async function reachedBy(db: Database, userId: string, baseId: string) {
  return db
    .selectFrom("attributions as a")
    .leftJoin("groupMembers as gm", "gm.groupId", "a.groupId")
    .select(sql<string>`coalesce(a.user_id, gm.user_id)`.as("id"))
    .where(sql<boolean>`coalesce(a.user_id, gm.user_id) = ${userId}`)
    .where((eb) =>
      eb.or([
        eb.and([eb("a.scope", "=", "base"), eb("a.scopeId", "=", baseId)]),
        eb.and([
          eb("a.scope", "=", "table"),
          eb(
            "a.scopeId",
            "in",
            eb
              .selectFrom("dataTables")
              .select("id")
              .where("baseId", "=", baseId),
          ),
        ]),
      ]),
    )
    .limit(1)
    .executeTakeFirst();
}

/**
 * Gives one person the base already reaches, or one group, a role on a
 * table, which adds to what its base gives them, or takes it away (`role`
 * null) with its rules. A new role keeps the rules the role there carried.
 */
export async function setTableRole(
  db: Database,
  actorId: string,
  table: { id: string; baseId: string },
  subject: AclSubject,
  role: Given | null,
): Promise<void> {
  const found =
    "userId" in subject
      ? await reachedBy(db, subject.userId, table.baseId)
      : await db
          .selectFrom("groups")
          .select("id")
          .where("id", "=", subject.groupId)
          .executeTakeFirst();
  if (!found) {
    throw new AppError(
      "userId" in subject ? "unknown_account" : "unknown_group",
    );
  }
  const column = "userId" in subject ? "userId" : "groupId";
  await withAudit(
    db,
    { userId: actorId, tableId: table.id, source: "web" },
    async (tx) => {
      if (!("userId" in subject)) {
        const base = await tx
          .selectFrom("bases")
          .select("workspaceId")
          .where("id", "=", table.baseId)
          .forUpdate()
          .executeTakeFirst();
        const group = await tx
          .selectFrom("groups")
          .select("workspaceId")
          .where("id", "=", subject.groupId)
          .executeTakeFirst();
        if (
          !base ||
          !group ||
          (group.workspaceId !== null && group.workspaceId !== base.workspaceId)
        ) {
          throw new AppError("unknown_group");
        }
      }
      if (role) {
        await tx
          .insertInto("attributions")
          .values({
            ...subject,
            ...givenColumns(role),
            scope: "table",
            scopeId: table.id,
            givenBy: actorId,
          })
          .onConflict((conflict) =>
            conflict
              .columns([column, "scope", "scopeId"])
              .where(column, "is not", null)
              .doUpdateSet({
                ...givenColumns(role),
                givenBy: actorId,
                endsAt: endOfChanged(role),
              }),
          )
          .execute();
      } else {
        await tx
          .deleteFrom("attributions")
          .where(column, "=", found.id)
          .where("scope", "=", "table")
          .where("scopeId", "=", table.id)
          .execute();
      }
    },
  );
}

/* ------------------------------------------------------------------ */
/* Invitations                                                         */
/* ------------------------------------------------------------------ */

export async function createInvitation(
  db: Database,
  input: { baseId: string; email: string; role: Given; invitedBy: string },
): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  const email = input.email.toLowerCase();
  await withAudit(
    db,
    { userId: input.invitedBy, source: "web" },
    async (tx) => {
      // Inviting again replaces the pending invitation: one live link.
      await tx
        .deleteFrom("invitations")
        .where("baseId", "=", input.baseId)
        .where("email", "=", email)
        .where("acceptedAt", "is", null)
        .execute();
      await tx
        .insertInto("invitations")
        .values({
          baseId: input.baseId,
          email,
          ...givenColumns(input.role),
          tokenHash: hashToken(token),
          invitedBy: input.invitedBy,
          expiresAt,
        })
        .execute();
    },
  );
  return { token, expiresAt };
}

export async function listInvitations(db: Database, baseId: string) {
  const rows = await db
    .selectFrom("invitations as i")
    .leftJoin("madeRoles as m", "m.id", "i.madeRoleId")
    .select(["i.id", "i.email", "i.role", "i.expiresAt", ...MADE_COLUMNS])
    .where("i.baseId", "=", baseId)
    .where("i.acceptedAt", "is", null)
    .where("i.expiresAt", ">", new Date())
    .orderBy("i.createdAt", "desc")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    role: givenOf(row),
    expiresAt: row.expiresAt.toISOString(),
  }));
}

export async function revokeInvitation(
  db: Database,
  actorId: string,
  baseId: string,
  invitationId: string,
): Promise<void> {
  await withAudit(db, { userId: actorId, source: "web" }, (tx) =>
    tx
      .deleteFrom("invitations")
      .where("id", "=", invitationId)
      .where("baseId", "=", baseId)
      .execute(),
  );
}

/**
 * Deletes the invitations no one can answer any more, accepted or past
 * their time: each holds an address, often of someone without an account
 * here. The trail keeps what each gave, without the address. Returns how
 * many went.
 */
export async function purgeInvitations(db: Database): Promise<number> {
  const spent = await withAudit(
    db,
    { userId: ERASED_USER_ID, source: "ended" },
    (tx) =>
      tx
        .deleteFrom("invitations")
        .where((eb) =>
          eb.or([
            eb("acceptedAt", "is not", null),
            eb("expiresAt", "<=", new Date()),
          ]),
        )
        .returning("id")
        .execute(),
  );
  return spent.length;
}

/**
 * A pending invitation's new link: a fresh token and expiry, so the one
 * sent before stops working. For a live base only.
 */
export async function renewInvitation(
  db: Database,
  actorId: string,
  invitationId: string,
): Promise<{
  token: string;
  expiresAt: Date;
  email: string;
  baseName: string;
  inviterName: string | null;
}> {
  const pending = await db
    .selectFrom("invitations as i")
    .innerJoin("bases as b", "b.id", "i.baseId")
    .leftJoin("users as u", "u.id", "i.invitedBy")
    .select(["i.id", "i.email", "b.name as baseName", "u.displayName"])
    .where("i.id", "=", invitationId)
    .where("i.acceptedAt", "is", null)
    .where(liveBase("b"))
    .executeTakeFirst();
  if (!pending) throw new AppError("invalid_invitation");
  const token = newToken();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  const renewed = await withAudit(
    db,
    { userId: actorId, source: "web" },
    (tx) =>
      tx
        .updateTable("invitations")
        .set({ tokenHash: hashToken(token), expiresAt })
        .where("id", "=", pending.id)
        .where("acceptedAt", "is", null)
        .returning("id")
        .executeTakeFirst(),
  );
  if (!renewed) throw new AppError("invalid_invitation");
  return {
    token,
    expiresAt,
    email: pending.email,
    baseName: pending.baseName,
    inviterName: pending.displayName,
  };
}

type PendingInvitation = {
  id: string;
  baseId: string;
  email: string;
  role: Role | null;
  madeRoleId: string | null;
  invitedBy: string;
};

/** Gives the invited account its role: the invitation is spent with it. */
async function joinBase(
  db: Database,
  user: { id: string },
  invitation: PendingInvitation,
): Promise<{ baseId: string }> {
  // Sent before invitations kept to the domains: it no longer opens.
  await assertMemberDomain(db, invitation.email);
  await withAudit(
    db,
    { userId: invitation.invitedBy, source: "invitation" },
    async (tx) => {
      // The invitation is taken first: of two acceptances racing, one wins.
      const taken = await tx
        .updateTable("invitations")
        .set({ acceptedAt: new Date() })
        .where("id", "=", invitation.id)
        .where("acceptedAt", "is", null)
        .returning("id")
        .executeTakeFirst();
      if (!taken) throw new AppError("invalid_invitation");
      // A role a group gives does not count: it goes with the group.
      const existing = await tx
        .selectFrom("attributions")
        .select("id")
        .where("userId", "=", user.id)
        .where("scope", "=", "base")
        .where("scopeId", "=", invitation.baseId)
        .execute();
      if (existing.length === 0) {
        await tx
          .insertInto("attributions")
          .values({
            userId: user.id,
            role: invitation.role,
            madeRoleId: invitation.madeRoleId,
            scope: "base",
            scopeId: invitation.baseId,
            givenBy: invitation.invitedBy,
          })
          .execute();
        await joinWorkspace(tx, {
          baseId: invitation.baseId,
          userId: user.id,
          ownsBase: invitation.role === "owner",
        });
      }
    },
  );
  return { baseId: invitation.baseId };
}

/** Turns a pending invitation into a base role for the signed-in user. */
export async function acceptInvitation(
  db: Database,
  user: { id: string; email: string },
  token: string,
): Promise<{ baseId: string }> {
  if (!isToken(token)) {
    throw new AppError("invalid_invitation");
  }
  const invitation = await db
    .selectFrom("invitations")
    .selectAll()
    .where("tokenHash", "=", hashToken(token))
    .where("acceptedAt", "is", null)
    .where("expiresAt", ">", new Date())
    .executeTakeFirst();
  if (!invitation) {
    throw new AppError("invalid_invitation");
  }
  if (invitation.email !== user.email.toLowerCase()) {
    throw new AppError("invalid_invitation");
  }
  return joinBase(db, user, invitation);
}

/**
 * The invitations waiting for an account's address. An account's address
 * is proved (ADR 0058), so its holder answers them from the home page,
 * without the link: whoever invites learns nothing until then, not even
 * whether the address has an account.
 */
export async function listInvitationsFor(db: Database, email: string) {
  const rows = await db
    .selectFrom("invitations as i")
    .innerJoin("bases as b", "b.id", "i.baseId")
    .leftJoin("users as u", "u.id", "i.invitedBy")
    .leftJoin("madeRoles as m", "m.id", "i.madeRoleId")
    .select([
      "i.id",
      "i.role",
      "i.expiresAt",
      "b.id as baseId",
      "b.name as baseName",
      "u.displayName as invitedBy",
      ...MADE_COLUMNS,
    ])
    .where("i.email", "=", email.toLowerCase())
    .where("i.acceptedAt", "is", null)
    .where("i.expiresAt", ">", new Date())
    .where(liveBase("b"))
    .orderBy("i.createdAt", "desc")
    .execute();
  return rows.map(
    ({ madeId: _id, madeName: _name, madePermissions: _p, ...row }) => ({
      ...row,
      role: givenOf({
        ...row,
        madeId: _id,
        madeName: _name,
        madePermissions: _p,
      }),
    }),
  );
}

/**
 * The account's answer to an invitation sent to its address: accepted, it
 * gets the role; declined, the invitation is gone. Another address's
 * invitation is not found.
 */
export async function answerInvitation(
  db: Database,
  user: { id: string; email: string },
  invitationId: string,
  accept: boolean,
): Promise<{ baseId: string } | null> {
  const invitation = await db
    .selectFrom("invitations")
    .selectAll()
    .where("id", "=", invitationId)
    .where("email", "=", user.email.toLowerCase())
    .where("acceptedAt", "is", null)
    .where("expiresAt", ">", new Date())
    .executeTakeFirst();
  if (!invitation) {
    throw new AppError("invalid_invitation");
  }
  if (accept) return joinBase(db, user, invitation);
  await withAudit(db, { userId: user.id, source: "web" }, (tx) =>
    tx
      .deleteFrom("invitations")
      .where("id", "=", invitation.id)
      .where("acceptedAt", "is", null)
      .execute(),
  );
  return null;
}

export async function invitationPreview(db: Database, token: string) {
  if (!isToken(token)) {
    throw new AppError("invalid_invitation");
  }
  const row = await db
    .selectFrom("invitations as i")
    .innerJoin("bases as b", "b.id", "i.baseId")
    .leftJoin("madeRoles as m", "m.id", "i.madeRoleId")
    .select([
      "i.email",
      "i.role",
      "b.name as baseName",
      "i.expiresAt",
      ...MADE_COLUMNS,
    ])
    .where("i.tokenHash", "=", hashToken(token))
    .where("i.acceptedAt", "is", null)
    .where("i.expiresAt", ">", new Date())
    .where(liveBase("b"))
    .executeTakeFirst();
  if (!row) {
    throw new AppError("invalid_invitation");
  }
  return { email: row.email, role: givenOf(row), baseName: row.baseName };
}

/**
 * Owners give roles only to addresses the instance allows (ADR 0044):
 * any, unless invitations keep to the sign-up domains. A program's is of no
 * domain: an administrator made it (ADR 0269).
 */
export async function assertMemberDomain(
  db: Database,
  email: string,
): Promise<void> {
  if (isProgramAddress(email)) return;
  if (!memberDomainAllowed(email, await readGateSettings(db))) {
    throw new AppError("invitation_domain_not_allowed");
  }
}

/* ------------------------------------------------------------------ */
/* Public shares                                                       */
/* ------------------------------------------------------------------ */

/**
 * A public link as the code reads it: a delegated access of the kind
 * `link` (ADR 0131, §5), which shows a view, a whole base, or a dashboard.
 */
export type ShareRow = {
  id: string;
  viewId: string | null;
  baseId: string | null;
  dashboardId: string | null;
  /** The one row a form's link completes, rather than add one (ADR 0266). */
  recordId: string | null;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  allowCopy: boolean;
  embedOrigins: string[] | null;
  passwordHash: string | null;
  passwordFailures: number;
  passwordLockedUntil: Date | null;
  /** Opens for the people signed in to the instance, and nobody else. */
  signedInOnly: boolean;
  /** The fields a view's link may show: none added since, until accepted. */
  knownFields: string[];
};

const LINK_COLUMNS = [
  "a.id",
  "a.viewId",
  "a.baseId",
  "a.dashboardId",
  "a.recordId",
  "a.authorId",
  "a.createdAt",
  "a.endsAt",
  "a.revokedAt",
  "a.allowCopy",
  "a.embedOrigins",
  "a.passwordHash",
  "a.passwordFailures",
  "a.passwordLockedUntil",
  "a.signedInOnly",
  "a.knownFields",
] as const;

/** The link a row of `LINK_COLUMNS` is. */
function linkOf(row: {
  id: string;
  viewId: string | null;
  baseId: string | null;
  dashboardId: string | null;
  recordId: string | null;
  authorId: string;
  createdAt: Date;
  endsAt: Date | null;
  revokedAt: Date | null;
  allowCopy: boolean | null;
  embedOrigins: string[] | null;
  passwordHash: string | null;
  passwordFailures: number | null;
  passwordLockedUntil: Date | null;
  signedInOnly: boolean;
  knownFields: string[] | null;
}): ShareRow {
  return {
    id: row.id,
    viewId: row.viewId,
    baseId: row.baseId,
    dashboardId: row.dashboardId,
    recordId: row.recordId,
    createdBy: row.authorId,
    createdAt: row.createdAt,
    expiresAt: row.endsAt,
    revokedAt: row.revokedAt,
    allowCopy: row.allowCopy ?? false,
    embedOrigins: row.embedOrigins,
    passwordHash: row.passwordHash,
    passwordFailures: row.passwordFailures ?? 0,
    passwordLockedUntil: row.passwordLockedUntil,
    signedInOnly: row.signedInOnly,
    knownFields: row.knownFields ?? [],
  };
}

/** The fields a table has now, by id: those in the trash are not of them. */
async function fieldIds(db: Database, tableId: string): Promise<string[]> {
  const fields = await db
    .selectFrom("dataColumns")
    .select("id")
    .where("tableId", "=", tableId)
    .where("deletedAt", "is", null)
    .execute();
  return fields.map((field) => field.id);
}

/** A link by its secret, revoked or not. */
async function linkBySecret(
  db: Database,
  token: string,
): Promise<ShareRow | undefined> {
  const row = await db
    .selectFrom("delegatedAccesses as a")
    .select(LINK_COLUMNS)
    .where("a.kind", "=", "link")
    .where("a.secretHash", "=", hashToken(token))
    .executeTakeFirst();
  return row ? linkOf(row) : undefined;
}

/** What of a link the instance's rule for public links looks at. */
type LinkGuard = { protected: boolean; signedInOnly: boolean };

/** Why the instance's rule refuses a link, or null (ADRs 0043, 0261). */
function linkRefusal(
  { publicLinks }: Pick<InstanceSettings, "publicLinks">,
  link: LinkGuard,
):
  | "public_links_disabled"
  | "share_password_required"
  | "share_sign_in_required"
  | null {
  if (publicLinks === "off") return "public_links_disabled";
  if (publicLinks === "password" && !link.protected) {
    return "share_password_required";
  }
  if (publicLinks === "signed_in" && !link.signedInOnly) {
    return "share_sign_in_required";
  }
  return null;
}

/** What the instance asks of a link being made or changed. */
export function assertLinkAllowed(
  settings: Pick<InstanceSettings, "publicLinks">,
  link: LinkGuard,
): void {
  const refusal = linkRefusal(settings, link);
  if (refusal) throw new AppError(refusal);
}

/** A link that opens: not revoked, not past its end, and within the rule. */
function opensNow(
  settings: Pick<InstanceSettings, "publicLinks">,
  share: ShareRow,
): boolean {
  return (
    !share.revokedAt &&
    !(share.expiresAt && share.expiresAt < new Date()) &&
    linkRefusal(settings, {
      protected: share.passwordHash !== null,
      signedInOnly: share.signedInOnly,
    }) === null
  );
}

/** What a link opens: one of the three, and of a form's table one row. */
export type LinkTarget =
  | { viewId: string; recordId?: string }
  | { baseId: string }
  | { dashboardId: string };

/** What whoever makes a link says of it, whatever it opens. */
export type LinkMade = {
  createdBy: string;
  /** What made it, for the change trail: the application when not said. */
  source?: string;
  password?: string;
  /** Its life in days, within the instance's longest; that longest by default. */
  days?: number;
  signedInOnly?: boolean;
};

/** Makes a link within the instance's rule. Its token is given once. */
async function makeLink(
  db: Database,
  target: LinkTarget,
  input: LinkMade & {
    allowCopy: boolean;
    embedOrigins?: string[] | null;
    /** The key a client's row was read by (`holdKey`), for a row's link. */
    key?: readonly string[] | undefined;
  },
  /** A view's: its table, whose fields of today the link may show. */
  tableId?: string,
): Promise<{ id: string; token: string }> {
  const policy = await readGateSettings(db);
  const signedInOnly = input.signedInOnly === true;
  assertLinkAllowed(policy, {
    protected: Boolean(input.password),
    signedInOnly,
  });
  const endsAt = accessEnd(input.days, policy);
  const embedOrigins = normalizeEmbedOrigins(input.embedOrigins);
  const token = newToken();
  const passwordHash = input.password
    ? await hashPassword(input.password)
    : null;
  const row = await withAudit(
    db,
    { userId: input.createdBy, tableId, source: input.source ?? "web" },
    async (tx) => {
      if (tableId !== undefined) await holdKey(tx, tableId, input.key);
      return tx
        .insertInto("delegatedAccesses")
        .values({
          kind: "link",
          name: "",
          ...target,
          secretHash: hashToken(token),
          passwordHash,
          passwordChangedAt: passwordHash ? new Date() : null,
          passwordFailures: 0,
          allowCopy: input.allowCopy,
          signedInOnly,
          authorId: input.createdBy,
          endsAt,
          embedOrigins,
          ...(tableId === undefined
            ? {}
            : { knownFields: sqlArray(await fieldIds(tx, tableId), "uuid") }),
        })
        .returning("id")
        .executeTakeFirst();
    },
  );
  if (!row) {
    throw new AppError("no_row");
  }
  return { id: row.id, token };
}

export async function createShare(
  db: Database,
  input: LinkMade & {
    viewId: string;
    /** The row it completes, for a form's. */
    recordId?: string;
    /** The key a client's row was read by (`holdKey`). */
    key?: readonly string[] | undefined;
    allowCopy: boolean;
    embedOrigins?: string[] | null;
  },
): Promise<{ id: string; token: string }> {
  const view = await db
    .selectFrom("views")
    .select("tableId")
    .where("id", "=", input.viewId)
    .executeTakeFirst();
  if (!view) throw new AppError("invalid_view");
  const { viewId, recordId } = input;
  return makeLink(
    db,
    { viewId, ...(recordId === undefined ? {} : { recordId }) },
    input,
    view.tableId,
  );
}

/** Whether the dashboard of the link `a` counts the rows a view keeps. */
const countsRowsOf = (viewId: string) => sql<boolean>`exists (
  select 1 from dashboard_widgets w
  where w.dashboard_id = a.dashboard_id and w.config ->> 'viewId' = ${viewId}
)`;

/**
 * Whether a public link that opens, or will once links are on, shows what a
 * view keeps: its own, or that of a dashboard whose figures are of its rows.
 */
export async function hasOpenLink(
  db: Database,
  viewId: string,
): Promise<boolean> {
  const link = await openLinks(db)
    .where((eb) => eb.or([eb("a.viewId", "=", viewId), countsRowsOf(viewId)]))
    .executeTakeFirst();
  return link !== undefined;
}

/** Whether it is a dashboard's: the view's search says its figures too. */
export async function countedByOpenLink(
  db: Database,
  viewId: string,
): Promise<boolean> {
  const link = await openLinks(db)
    .where(countsRowsOf(viewId))
    .executeTakeFirst();
  return link !== undefined;
}

/**
 * The link fields a form asks of its visitors, and whose rows it offers them
 * (ADR 0262), when it has an open link or an automation makes them: `f` the
 * form, `c` the field. One in the trash counts, which comes back as it was;
 * what `besides` made themselves does not, where one is given.
 */
function linksOffered(db: Database, besides?: string) {
  return db
    .selectFrom("views as f")
    .innerJoin("dataColumns as c", "c.tableId", "f.tableId")
    .where("f.viewType", "=", "form")
    .where(
      sql<boolean>`jsonb_path_exists(f.config,
        '$.form.fields[*] ? (@.column == $name && !(@.hidden == true))',
        jsonb_build_object('name', c.name))`,
    )
    .where((eb) =>
      eb.or([
        eb.exists(
          eb
            .selectFrom("delegatedAccesses as a")
            .select("a.id")
            .where("a.kind", "=", "link")
            .whereRef("a.viewId", "=", "f.id")
            .where((on) => liveAccess(on))
            .$if(besides !== undefined, (of) =>
              of.where("a.authorId", "<>", besides ?? ""),
            ),
        ),
        eb.exists(
          eb
            .selectFrom("automations as m")
            .select("m.id")
            .where(makesLinksOf(sql.ref("f.id")))
            .$if(besides !== undefined, (of) =>
              of.where("m.createdBy", "<>", besides ?? ""),
            ),
        ),
      ]),
    );
}

/** Whether such a form offers the rows a view keeps, by its field's choice. */
export async function offersRowsOf(
  db: Database,
  viewId: string,
): Promise<boolean> {
  const field = await linksOffered(db)
    .select("c.id")
    .where(sql<boolean>`c.config #>> '{selectFrom,view}' = ${viewId}`)
    .limit(1)
    .executeTakeFirst();
  return field !== undefined;
}

/** Whether such a form offers the rows a link field takes. */
export async function offersRowsBy(
  db: Database,
  field: { tableId: string; name: string },
): Promise<boolean> {
  const asked = await linksOffered(db)
    .select("c.id")
    .where("c.tableId", "=", field.tableId)
    .where("c.name", "=", field.name)
    .limit(1)
    .executeTakeFirst();
  return asked !== undefined;
}

/** The filters that say which rows of these tables others' such forms offer. */
export async function filtersOffering(
  db: Database,
  tableIds: readonly string[],
  userId: string,
): Promise<Array<{ tableId: string; filter: unknown }>> {
  return linksOffered(db, userId)
    .innerJoin("relations as r", "r.fromColumnId", "c.id")
    .leftJoin("views as v", (join) =>
      join.on(sql<boolean>`v.id::text = c.config #>> '{selectFrom,view}'`),
    )
    .where("r.toTableId", "in", tableIds)
    .select([
      "r.toTableId as tableId",
      sql`coalesce(v.config -> 'filter', c.config #> '{selectFrom,filter}')`.as(
        "filter",
      ),
    ])
    .execute();
}

/** How many links that open have a form complete one row of its table. */
export async function openRowLinks(
  db: Database,
  viewId: string,
): Promise<number> {
  const counted = await openLinks(db)
    .clearSelect()
    .clearLimit()
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("a.viewId", "=", viewId)
    .where("a.recordId", "is not", null)
    .executeTakeFirst();
  return Number(counted?.n ?? 0);
}

/** Whether the automation `m` reads a dashboard (ADR 0307). */
export const readsBoard = (dashboard: RawBuilder<unknown>) =>
  sql<boolean>`jsonb_path_exists(m.actions,
    '$.** ? (@.type == "read_dashboard" && @.dashboardId == $dashboard)',
    jsonb_build_object('dashboard', ${dashboard}::text))`;

/**
 * Whether an automation of someone else than `userId` reads a dashboard: what
 * is put on it leaves by their messages, with what they are shown. One that is
 * off counts, as in `makesRowLinksBy`.
 */
export async function sentByAnother(
  db: Database,
  dashboardId: string,
  userId: string,
): Promise<boolean> {
  const sender = await db
    .selectFrom("automations as m")
    .select("m.id")
    .where("m.createdBy", "<>", userId)
    .where(readsBoard(sql`${dashboardId}`))
    .limit(1)
    .executeTakeFirst();
  return sender !== undefined;
}

/** Whether someone else than `userId` has an open calendar feed of a view. */
export async function fedToAnother(
  db: Database,
  viewId: string,
  userId: string,
): Promise<boolean> {
  const feed = await db
    .selectFrom("delegatedAccesses as a")
    .select("a.id")
    .where("a.kind", "=", "feed")
    .where("a.viewId", "=", viewId)
    .where("a.authorId", "<>", userId)
    .where(liveAccess)
    .limit(1)
    .executeTakeFirst();
  return feed !== undefined;
}

/** Has the feeds of a view go on by a day, whatever its view names after. */
export async function keepFeedDay(
  tx: AuditTx,
  viewId: string,
  dayField: string,
): Promise<void> {
  await tx
    .updateTable("delegatedAccesses")
    .set({ dayField })
    .where("kind", "=", "feed")
    .where("viewId", "=", viewId)
    .execute();
}

/** Whether it is a dashboard whose figures are of the rows a view keeps. */
export async function countedForAnother(
  db: Database,
  viewId: string,
  userId: string,
): Promise<boolean> {
  const sender = await db
    .selectFrom("automations as m")
    .innerJoin("dashboardWidgets as w", (join) =>
      join.on(readsBoard(sql.ref("w.dashboard_id"))),
    )
    .select("m.id")
    .where("m.createdBy", "<>", userId)
    .where(sql<boolean>`w.config ->> 'viewId' = ${viewId}`)
    .limit(1)
    .executeTakeFirst();
  return sender !== undefined;
}

/** Whether the automation `m` makes links to rows through a form. */
export const makesLinksOf = (form: RawBuilder<unknown>) =>
  sql<boolean>`jsonb_path_exists(m.actions,
    '$.** ? (@.type == "make_link" && @.viewId == $form)',
    jsonb_build_object('form', ${form}::text))`;

/**
 * Whether an automation makes links to rows through this form: the next one
 * would open whatever is added to it meanwhile (ADR 0267). One that is off
 * counts, and one whose table is in the trash: whoever manages automations
 * switches it on, or brings the table back, and it runs as its author.
 */
export async function makesRowLinksBy(
  db: Database,
  viewId: string,
): Promise<boolean> {
  const maker = await db
    .selectFrom("automations as m")
    .select("m.id")
    .where(makesLinksOf(sql`${viewId}`))
    .limit(1)
    .executeTakeFirst();
  return maker !== undefined;
}

/** Whether someone else than `userId` has an open link to a dashboard. */
export async function linkedByAnother(
  db: Database,
  dashboardId: string,
  userId: string,
): Promise<boolean> {
  const link = await openLinks(db)
    .where("a.dashboardId", "=", dashboardId)
    .where("a.authorId", "<>", userId)
    .executeTakeFirst();
  return link !== undefined;
}

function openLinks(db: Database) {
  return db
    .selectFrom("delegatedAccesses as a")
    .select("a.id")
    .where("a.kind", "=", "link")
    .where("a.revokedAt", "is", null)
    .where((eb) =>
      eb.or([eb("a.endsAt", "is", null), eb("a.endsAt", ">", new Date())]),
    )
    .limit(1);
}

/** The links to one thing, newest first, revoked ones too. */
async function linksTo(
  db: Database,
  target: LinkTarget | { tableId: string; recordId: string },
  readerId: string,
) {
  const rows = await db
    .selectFrom("delegatedAccesses as a")
    .innerJoin("users as u", "u.id", "a.authorId")
    .leftJoin("views as v", "v.id", "a.viewId")
    .select([
      "a.id",
      "a.createdAt",
      "a.endsAt",
      "a.revokedAt",
      "a.passwordHash",
      "a.allowCopy",
      "a.embedOrigins",
      "a.signedInOnly",
      "a.knownFields",
      "a.authorId",
      "a.viewId",
      "a.lastUsedAt",
      "u.displayName as createdBy",
      "v.name as viewName",
      "v.deletedAt as viewDeletedAt",
    ])
    .where("a.kind", "=", "link")
    .where((eb) =>
      "tableId" in target
        ? eb.and([
            eb("v.tableId", "=", target.tableId),
            eb("a.recordId", "=", target.recordId),
          ])
        : "viewId" in target
          ? // Those that complete a row are listed on that row.
            eb.and([
              eb("a.viewId", "=", target.viewId),
              eb("a.recordId", "is", null),
            ])
          : "baseId" in target
            ? eb("a.baseId", "=", target.baseId)
            : eb("a.dashboardId", "=", target.dashboardId),
    )
    .orderBy("a.createdAt", "desc")
    .execute();
  return rows.map((row) => ({
    /** What every link says of itself, whatever it opens. */
    link: {
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.endsAt?.toISOString() ?? null,
      ended: row.endsAt !== null && row.endsAt < new Date(),
      revoked: row.revokedAt !== null,
      protected: row.passwordHash !== null,
      signedInOnly: row.signedInOnly,
      createdBy: row.createdBy,
      /** Its author's, who alone changes it (`changeShare`). */
      mine: row.authorId === readerId,
    },
    allowCopy: row.allowCopy ?? false,
    embedOrigins: storedEmbedOrigins(row.embedOrigins) ?? [],
    knownFields: row.knownFields ?? [],
    /** The view it opens: none while that view is in the trash. */
    viewId: row.viewDeletedAt ? null : row.viewId,
    /** Of a link that completes a row: its form, and its last answer. */
    form: row.viewName ?? "",
    answeredAt: row.lastUsedAt?.toISOString() ?? null,
  }));
}

export async function listShares(
  db: Database,
  viewId: string,
  readerId: string,
) {
  const links = await linksTo(db, { viewId }, readerId);
  return links.map(({ link, allowCopy, embedOrigins, knownFields }) => ({
    ...link,
    allowCopy,
    embedOrigins,
    knownFields,
  }));
}

/** The links that complete a row, newest first, revoked ones too. */
export async function listRowShares(
  db: Database,
  row: { tableId: string; recordId: string },
  readerId: string,
) {
  const links = await linksTo(db, row, readerId);
  return links.map(({ link, form, answeredAt, viewId, knownFields }) => ({
    ...link,
    form,
    answeredAt,
    viewId,
    knownFields,
  }));
}

/** How long a link that completes a row is listed on it once it has ended. */
const ROW_LINK_DAYS = ceilingOf("retention.row_links_days");
/** How many of them one pass deletes: each leaves its line on the trail. */
const ROW_LINKS_PURGED = 5_000;

/**
 * Deletes the links to a row that ended or were revoked long ago: an
 * automation makes one for each row it writes about (ADR 0267). The trail
 * keeps that they were made. Returns how many went.
 */
export async function purgeRowLinks(
  db: Database,
  now = new Date(),
): Promise<number> {
  const before = new Date(now.getTime() - ROW_LINK_DAYS * 86_400_000);
  const ended = await db
    .selectFrom("delegatedAccesses")
    .select("id")
    .where("recordId", "is not", null)
    .where((eb) =>
      eb.or([eb("endsAt", "<=", before), eb("revokedAt", "<=", before)]),
    )
    .limit(ROW_LINKS_PURGED)
    .execute();
  if (ended.length === 0) return 0;
  await withAudit(db, { userId: ERASED_USER_ID, source: "ended" }, (tx) =>
    tx
      .deleteFrom("delegatedAccesses")
      .where(
        "id",
        "in",
        ended.map(({ id }) => id),
      )
      .execute(),
  );
  return ended.length;
}

/** Notes that the row a link completes was answered for, with what it wrote. */
export async function noteAnswered(
  tx: Executor,
  shareId: string,
): Promise<void> {
  await tx
    .updateTable("delegatedAccesses")
    .set({ lastUsedAt: sql<Date>`now()` })
    .where("id", "=", shareId)
    .execute();
}

/** A base's links, newest first, revoked ones too. */
export async function listBaseShares(
  db: Database,
  baseId: string,
  readerId: string,
) {
  const links = await linksTo(db, { baseId }, readerId);
  return links.map(({ link }) => link);
}

/** A dashboard's links, newest first, revoked ones too. */
export async function listDashboardShares(
  db: Database,
  dashboardId: string,
  readerId: string,
) {
  const links = await linksTo(db, { dashboardId }, readerId);
  return links.map(({ link, embedOrigins }) => ({ ...link, embedOrigins }));
}

/**
 * Lets a view's link show fields its table gained since it was made: those
 * named, and no other one added meanwhile (ADR 0245).
 */
export async function showFieldsOnShare(
  db: Database,
  actorId: string,
  input: { shareId: string; tableId: string; fields: readonly string[] },
): Promise<void> {
  const shown = await withAudit(
    db,
    { userId: actorId, tableId: input.tableId, source: "web" },
    async (tx) => {
      const there = new Set(await fieldIds(tx, input.tableId));
      if (input.fields.some((id) => !there.has(id))) {
        throw new AppError("unknown_column");
      }
      const link = await tx
        .selectFrom("delegatedAccesses")
        .select("knownFields")
        .where("kind", "=", "link")
        .where("id", "=", input.shareId)
        .where("revokedAt", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!link?.knownFields) return false;
      const known = new Set(link.knownFields);
      const added = input.fields.filter((id) => !known.has(id));
      if (added.length === 0) return true;
      await tx
        .updateTable("delegatedAccesses")
        .set({ knownFields: sqlArray([...known, ...added], "uuid") })
        .where("id", "=", input.shareId)
        .execute();
      return true;
    },
  );
  if (!shown) throw new AppError("no_row");
}

/** What a public link's author changes of it: what is left out stays. */
export type ShareChange = {
  /** `null` takes the password off. */
  password?: string | null;
  /** Its life in days from now; `null` for the instance's longest. */
  days?: number | null;
  allowCopy?: boolean;
  embedOrigins?: string[] | null;
  signedInOnly?: boolean;
};

/**
 * Changes a link without changing its address (ADR 0259). It shows what its
 * author reads: nobody else takes its password off or has it live longer,
 * who could then read what is kept from them. Whoever may publish revokes it.
 */
export async function changeShare(
  db: Database,
  actorId: string,
  shareId: string,
  change: ShareChange,
): Promise<void> {
  const link = await db
    .selectFrom("delegatedAccesses as a")
    .leftJoin("views as v", "v.id", "a.viewId")
    .select(["a.authorId", "a.viewId", "a.baseId", "a.recordId", "v.tableId"])
    .where("a.kind", "=", "link")
    .where("a.id", "=", shareId)
    .executeTakeFirst();
  if (!link) throw new AppError("no_row");
  if (link.authorId !== actorId) throw new AppError("access_denied");
  // Copying is a view's to allow. A whole base's link is framed nowhere, nor
  // is a row's, which is sent to someone.
  if (
    ((!link.viewId || link.recordId) && change.allowCopy !== undefined) ||
    ((link.baseId || link.recordId) && change.embedOrigins !== undefined)
  ) {
    throw new AppError("invalid_input");
  }
  const policy = await readGateSettings(db);
  const passwordHash =
    typeof change.password === "string"
      ? await hashPassword(change.password)
      : change.password;
  const set = {
    // The people it was sent to are asked the new one: a proof is of the
    // password it was given for (`issueShareAccess`).
    ...(passwordHash === undefined
      ? {}
      : {
          passwordHash,
          passwordChangedAt: passwordHash ? new Date() : null,
          passwordFailures: 0,
          passwordLockedUntil: null,
        }),
    ...(change.days === undefined
      ? {}
      : { endsAt: accessEnd(change.days ?? undefined, policy) }),
    ...(change.allowCopy === undefined ? {} : { allowCopy: change.allowCopy }),
    ...(change.embedOrigins === undefined
      ? {}
      : { embedOrigins: normalizeEmbedOrigins(change.embedOrigins) }),
    ...(change.signedInOnly === undefined
      ? {}
      : { signedInOnly: change.signedInOnly }),
  };
  await withAudit(
    db,
    { userId: actorId, tableId: link.tableId ?? undefined, source: "web" },
    async (tx) => {
      const live = await tx
        .selectFrom("delegatedAccesses")
        .select(["passwordHash", "signedInOnly"])
        .where("id", "=", shareId)
        .where("revokedAt", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!live) throw new AppError("no_row");
      assertLinkAllowed(policy, {
        protected:
          (passwordHash === undefined ? live.passwordHash : passwordHash) !==
          null,
        signedInOnly: change.signedInOnly ?? live.signedInOnly,
      });
      if (Object.keys(set).length === 0) return;
      await tx
        .updateTable("delegatedAccesses")
        .set(set)
        .where("id", "=", shareId)
        .execute();
    },
  );
}

export async function revokeShare(
  db: Database,
  actorId: string,
  shareId: string,
): Promise<void> {
  const share = await db
    .selectFrom("delegatedAccesses as a")
    .leftJoin("views as v", "v.id", "a.viewId")
    .select("v.tableId")
    .where("a.kind", "=", "link")
    .where("a.id", "=", shareId)
    .executeTakeFirst();
  if (!share) throw new AppError("no_row");
  const row = await withAudit(
    db,
    { userId: actorId, tableId: share.tableId ?? undefined, source: "web" },
    (tx) =>
      tx
        .updateTable("delegatedAccesses")
        .set({ revokedAt: new Date() })
        .where("id", "=", shareId)
        .where("kind", "=", "link")
        .returning("id")
        .executeTakeFirst(),
  );
  if (!row) {
    throw new AppError("no_row");
  }
}

/**
 * The sites that may show the share behind this link in a frame (ADR
 * 0067), or null: an unknown, revoked, or expired link is framed nowhere,
 * as a link that names no site.
 */
export async function shareEmbedOriginsForToken(
  db: Database,
  token: string,
): Promise<string[] | null> {
  if (!isToken(token)) return null;
  const row = await linkBySecret(db, token);
  if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < new Date())) {
    return null;
  }
  return storedEmbedOrigins(row.embedOrigins);
}

/** What a link opens. */
export async function shareTarget(
  db: Database,
  shareId: string,
): Promise<LinkTarget> {
  const row = await db
    .selectFrom("delegatedAccesses")
    .select(["viewId", "baseId", "dashboardId", "recordId"])
    .where("kind", "=", "link")
    .where("id", "=", shareId)
    .executeTakeFirst();
  if (row?.viewId) {
    const { viewId, recordId } = row;
    return { viewId, ...(recordId === null ? {} : { recordId }) };
  }
  if (row?.baseId) return { baseId: row.baseId };
  if (row?.dashboardId) return { dashboardId: row.dashboardId };
  throw new AppError("no_row");
}

/**
 * A link to a whole base, read-only (ROADMAP row 93): what its creator
 * may read of each of its tables, with the password, expiry, and lock of
 * a view's link. It writes nothing, so it lets nothing be copied in or
 * framed.
 */
export async function createBaseShare(
  db: Database,
  input: LinkMade & { baseId: string },
): Promise<{ id: string; token: string }> {
  return makeLink(db, { baseId: input.baseId }, { ...input, allowCopy: false });
}

/**
 * A link to a dashboard (ADR 0265): its figures, its charts and its pivot
 * tables, as its creator reads them, on the page and in the sites it names.
 */
export async function createDashboardShare(
  db: Database,
  input: LinkMade & { dashboardId: string; embedOrigins?: string[] | null },
): Promise<{ id: string; token: string }> {
  return makeLink(
    db,
    { dashboardId: input.dashboardId },
    { ...input, allowCopy: false },
  );
}

/** A link and the password it has now, which a proof is of. */
type LockedLink = Pick<ShareRow, "id" | "passwordHash">;

function provedText(link: LockedLink, expiry: number): string {
  return `${link.id}.${expiry}.${link.passwordHash ?? ""}`;
}

/**
 * Short-lived proof that the link's password was given: `expiry.mac`. It is
 * worth nothing once the link has another.
 */
export function issueShareAccess(
  key: KeyRing,
  link: LockedLink,
  now = Date.now(),
): string {
  const expiry = now + SHARE_ACCESS_TTL_MS;
  const mac = sign(key, "share-access", provedText(link, expiry));
  return `${expiry}.${mac.toString("base64url")}`;
}

function verifyShareAccess(
  key: KeyRing,
  link: LockedLink,
  access: string | undefined,
  now = Date.now(),
): boolean {
  if (!access) return false;
  const [expiryText, mac] = access.split(".");
  const expiry = Number(expiryText);
  if (!mac || !Number.isFinite(expiry) || expiry < now) return false;
  return verify(
    key,
    "share-access",
    provedText(link, expiry),
    Buffer.from(mac, "base64url"),
  );
}

type ResolvedShare = {
  share: ShareRow;
  view: ViewRow;
  table: TableRow;
};

/**
 * A share with its view and table. A share stops working while its view,
 * table, or base is in the trash.
 */
async function findShare(
  db: Database,
  token: string,
): Promise<ResolvedShare | undefined> {
  const share = await linkBySecret(db, token);
  if (!share?.viewId) return undefined;
  const view = await db
    .selectFrom("views")
    .selectAll()
    .where("id", "=", share.viewId)
    .where(liveView())
    .executeTakeFirst();
  if (!view) return undefined;
  const table = await db
    .selectFrom("dataTables as t")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .selectAll("t")
    .where("t.id", "=", view.tableId)
    .where(liveTable("t"))
    .where(liveBase("b"))
    .executeTakeFirst();
  return table ? { share, view, table } : undefined;
}

/**
 * What opens a link: the instance's keys, and who asks, looked up only for a
 * link that wants to know. `visitor` is the person signed in, or null for
 * nobody: an API token is nobody here.
 */
export type LinkDoor = {
  encryptionKey: KeyRing;
  visitor: () => Promise<Visitor | null>;
};

export type Visitor = { id: string; displayName: string };

/**
 * Finds a live share by token. One kept to signed-in people asks who opens it
 * before anything else; a password-protected one needs either the password
 * (checked with Argon2id) or a valid access proof.
 */
export async function resolveShare(
  db: Database,
  door: LinkDoor,
  input: { token: string; password?: string; access?: string },
): Promise<
  ResolvedShare & {
    access: string | null;
    locked: boolean;
    /** Who opened it, for a link that asks: null for any other. */
    visitor: Visitor | null;
  }
> {
  if (!isToken(input.token)) {
    throw new AppError("unknown_share");
  }
  const row = await findShare(db, input.token);
  // Those the instance's rule refuses since they were made stop.
  const settings = await readGateSettings(db);
  if (!row || row.view.ownerId || !opensNow(settings, row.share)) {
    throw new AppError("unknown_share");
  }
  const visitor = await visitorOf(door, {
    signedInOnly: row.share.signedInOnly || asksWho(row),
  });
  return {
    ...row,
    ...(await unlockShare(db, door.encryptionKey, row.share, input)),
    visitor,
  };
}

/**
 * Whether a link asks who opens it whatever its maker chose: its form takes
 * one answer from each person (ADR 0291).
 */
function asksWho({
  share,
  view,
}: Pick<ResolvedShare, "share" | "view">): boolean {
  return (
    share.recordId === null &&
    view.viewType === "form" &&
    normalizeViewConfig(view.config, "form").form?.oncePerPerson === true
  );
}

/** Who opens a link kept to signed-in people: nobody signed in opens none. */
async function visitorOf(
  door: LinkDoor,
  share: Pick<ShareRow, "signedInOnly">,
): Promise<Visitor | null> {
  if (!share.signedInOnly) return null;
  const visitor = await door.visitor();
  if (!visitor) throw new AppError("share_signed_out");
  return visitor;
}

/**
 * Whether a link opens for this visit: at once without a password; with
 * one, for its access proof or the right password, which issues a proof.
 * Wrong passwords count toward its lock.
 */
async function unlockShare(
  db: Database,
  key: KeyRing,
  share: ShareRow,
  input: { password?: string; access?: string },
): Promise<{ access: string | null; locked: boolean }> {
  if (!share.passwordHash) return { access: null, locked: false };
  // Someone who already gave the password keeps reading: the lock stops
  // guesses, not the people the link was sent to.
  if (verifyShareAccess(key, share, input.access)) {
    return { access: input.access ?? null, locked: false };
  }
  if (share.passwordLockedUntil && share.passwordLockedUntil > new Date()) {
    throw new AppError("share_locked");
  }
  if (!input.password) return { access: null, locked: true };
  if (await verifyPassword(share.passwordHash, input.password)) {
    if (share.passwordFailures > 0 || share.passwordLockedUntil) {
      await db
        .updateTable("delegatedAccesses")
        .set({ passwordFailures: 0, passwordLockedUntil: null })
        .where("id", "=", share.id)
        .execute();
    }
    return { access: issueShareAccess(key, share), locked: false };
  }
  if (await countSharePasswordFailure(db, share.id)) {
    throw new AppError("share_locked");
  }
  return { access: null, locked: true };
}

/**
 * Refuses what a link shows to whoever has not given its password: they may
 * have opened it before one was set, or changed, and can give the new one.
 */
export function assertUnlocked<T extends { locked: boolean }>(
  opened: T,
): asserts opened is T & { locked: false } {
  if (opened.locked) throw new AppError("share_password_asked");
}

type OpenedLink = {
  share: ShareRow;
  access: string | null;
  locked: boolean;
};

/** Opens a link found by its token, once what it shows is there to show. */
async function enter(
  db: Database,
  door: LinkDoor,
  share: ShareRow,
  input: { password?: string; access?: string },
): Promise<OpenedLink> {
  if (!opensNow(await readGateSettings(db), share)) {
    throw new AppError("unknown_share");
  }
  await visitorOf(door, share);
  return {
    share,
    ...(await unlockShare(db, door.encryptionKey, share, input)),
  };
}

/**
 * A live link to a whole base, by token, and the base it shows. It stops
 * while its base is in the trash, as a view's link does.
 */
export async function resolveBaseShare(
  db: Database,
  door: LinkDoor,
  input: { token: string; password?: string; access?: string },
): Promise<OpenedLink & { base: { id: string; name: string } }> {
  if (!isToken(input.token)) throw new AppError("unknown_share");
  const share = await linkBySecret(db, input.token);
  const base = share?.baseId
    ? await db
        .selectFrom("bases")
        .select(["id", "name"])
        .where("id", "=", share.baseId)
        .where(liveBase())
        .executeTakeFirst()
    : undefined;
  if (!share || !base) throw new AppError("unknown_share");
  return { base, ...(await enter(db, door, share, input)) };
}

/** The same, for a link to a dashboard. */
export async function resolveDashboardShare(
  db: Database,
  door: LinkDoor,
  input: { token: string; password?: string; access?: string },
): Promise<OpenedLink & { dashboard: DashboardRow }> {
  if (!isToken(input.token)) throw new AppError("unknown_share");
  const share = await linkBySecret(db, input.token);
  const dashboard = share?.dashboardId
    ? await db
        .selectFrom("dashboards as d")
        .innerJoin("bases as b", "b.id", "d.baseId")
        .selectAll("d")
        .where("d.id", "=", share.dashboardId)
        .where(liveDashboard("d"))
        .where(liveBase("b"))
        .executeTakeFirst()
    : undefined;
  if (!share || !dashboard) throw new AppError("unknown_share");
  return { dashboard, ...(await enter(db, door, share, input)) };
}

const SHARE_PASSWORD_ATTEMPTS = ceilingOf("link.password_attempts");
const SHARE_LOCK_MINUTES = ceilingOf("link.lock_minutes");

/**
 * Counts a wrong password in one statement, so guesses sent at the same
 * time each count. The last one allowed locks the link and starts the
 * count again; true when it did.
 */
async function countSharePasswordFailure(
  db: Database,
  shareId: string,
): Promise<boolean> {
  const last = sql<boolean>`password_failures + 1 >= ${SHARE_PASSWORD_ATTEMPTS}`;
  const counted = await db
    .updateTable("delegatedAccesses")
    .set({
      passwordFailures: sql<number>`case when ${last} then 0 else password_failures + 1 end`,
      passwordLockedUntil: sql<Date | null>`case when ${last} then now() + make_interval(mins => ${SHARE_LOCK_MINUTES}) else null end`,
    })
    .where("id", "=", shareId)
    .returning("passwordLockedUntil")
    .executeTakeFirst();
  return Boolean(counted?.passwordLockedUntil);
}
