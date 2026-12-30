/**
 * An account's data, for the administrator who is asked for it (ROADMAP
 * #32): its profile, its memberships, its sign-ins, where it commented,
 * what it wrote (field names, never a value), and what was done to it. The
 * account's page reads a short summary; a background job writes the file
 * a page at a time.
 *
 * What people type in bases stays there: a cell's value and a comment's
 * text are the base's, read by its members, and an administrator opens a
 * base only by telling its owners (ADR 0074). The file says what it holds
 * and what it leaves out. It is an export, not an answer to a request the
 * instance's operator has to give.
 */
import { isAdminOf, isSupportOf } from "../auth/instance-roles.js";
import { stat } from "node:fs/promises";
import {
  AppError,
  compareCodeUnits,
  ceilingOf,
  ownValue,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import {
  type AliasedRawBuilder,
  type Selection,
  type SelectQueryBuilder,
  sql,
} from "kysely";
import { z } from "zod";
import { ERASED_USER_ID } from "./erasure.js";
import { liveBase, liveTable } from "./live.js";
import { exactInstant } from "../trail-cursor.js";
import { openWrittenFile, type WrittenFile } from "../files/written-file.js";

/** The most rows of each long list the file holds; it says when one is cut. */
const ACCOUNT_LIST_LIMIT = ceilingOf("export.account_list_rows");
/** Rows read at a time while the file is written: never a list whole. */
const ACCOUNT_DATA_PAGE = 500;
/** Recent rows shown on the account's page. */
const ACCOUNT_SUMMARY_RECENT = 20;

export const accountExportInputSchema = z.object({ userId: z.uuid() }).strict();

/** Columns every write touches: the row's own clock and author. */
const SYSTEM_KEY = /^(id|tableurdb_[a-z0-9_]+)$/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The fields a write changed, by name: those whose value differs between
 * the row before and the row after, or, for a row made, those it filled.
 * The trail keeps the whole row on both sides, so the names of all its
 * fields would say nothing.
 */
export function changedFields(oldValue: unknown, newValue: unknown): string[] {
  const before = record(oldValue);
  const after = record(newValue);
  if (!after) return [];
  const names = Object.keys(after).filter((name) => !SYSTEM_KEY.test(name));
  const changed = before
    ? names.filter(
        (name) =>
          JSON.stringify(ownValue(before, name)) !==
          JSON.stringify(ownValue(after, name)),
      )
    : names.filter(
        (name) =>
          ownValue(after, name) !== null && ownValue(after, name) !== "",
      );
  return changed.sort(compareCodeUnits);
}

async function assertPerson(db: Database, userId: string): Promise<void> {
  if (userId === ERASED_USER_ID) throw new AppError("invalid_account");
  const found = await db
    .selectFrom("users")
    .select("id")
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!found) throw new AppError("unknown_account");
}

/**
 * On-screen summary for the account page: counts and recent writes /
 * account events (as author or as subject).
 */
export async function accountDataSummary(db: Database, userId: string) {
  await assertPerson(db, userId);

  const [
    writeCount,
    accountEventCount,
    commentCount,
    recentWrites,
    recentAccount,
  ] = await Promise.all([
    db
      .selectFrom("auditEvents")
      .select((eb) => eb.fn.countAll<string>().as("value"))
      .where("userId", "=", userId)
      .executeTakeFirst(),
    db
      .selectFrom("authEvents")
      .select((eb) => eb.fn.countAll<string>().as("value"))
      .where((eb) =>
        eb.or([eb("userId", "=", userId), eb("actorId", "=", userId)]),
      )
      .executeTakeFirst(),
    db
      .selectFrom("comments")
      .select((eb) => eb.fn.countAll<string>().as("value"))
      .where("authorId", "=", userId)
      .executeTakeFirst(),
    db
      .selectFrom("auditEvents as e")
      .leftJoin("dataTables as t", "t.id", "e.tableId")
      .leftJoin("bases as b", "b.id", "t.baseId")
      .select([
        "e.id",
        "e.occurredAt",
        "e.action",
        "t.name as tableName",
        "b.name as baseName",
      ])
      .where("e.userId", "=", userId)
      .orderBy("e.occurredAt", "desc")
      .limit(ACCOUNT_SUMMARY_RECENT)
      .execute(),
    db
      .selectFrom("authEvents")
      .select([
        "id",
        "occurredAt",
        "action",
        "method",
        "detail",
        "ip",
        "userId",
        "actorId",
      ])
      .where((eb) =>
        eb.or([eb("userId", "=", userId), eb("actorId", "=", userId)]),
      )
      .orderBy("occurredAt", "desc")
      .limit(ACCOUNT_SUMMARY_RECENT)
      .execute(),
  ]);

  return {
    writes: Number(writeCount?.value ?? 0),
    accountEvents: Number(accountEventCount?.value ?? 0),
    comments: Number(commentCount?.value ?? 0),
    recentWrites: recentWrites.map((row) => ({
      id: row.id,
      occurredAt: row.occurredAt.toISOString(),
      action: row.action,
      tableName: row.tableName,
      baseName: row.baseName,
    })),
    recentAccount: recentAccount.map((row) => ({
      id: row.id,
      occurredAt: row.occurredAt.toISOString(),
      action: row.action,
      method: row.method,
      detail: row.detail,
      ip: row.ip,
      asAuthor: row.actorId === userId,
      asSubject: row.userId === userId,
    })),
  };
}

/** Why a column that names an account stays out of its data file. */
const SECRET =
  "the password, a second factor, or a step of a sign-in under way: never written out";
const PASSING =
  "state that passes: a connection, a file on its way, a job under way, a digest not yet sent";
const ON_WRITES =
  "who made, changed or removed it, kept beside it: the act is among the writes";
const ON_SIGN_INS =
  "who changed a setting of the instance last: the change is among the sign-in events";
const BACKUP =
  "who asked for a backup of the instance: the backup's own record, which holds nothing else of theirs (ADR 0197)";
const REVIEW =
  "who started or closed a review of the instance: the review's own record, exported with it (ADR 0150)";

/**
 * Every column of the store that names an account, and what the account's
 * data file does with it: the key of the file that holds its lines, or why
 * it holds none. A column a migration adds that names an account fails the
 * catalog's test until it has its line here.
 */
export const ACCOUNT_COLUMNS: Readonly<
  Record<string, { in: string } | { out: string }>
> = {
  "access_review_lines.answered_by": { in: "accessReviews" },
  "access_review_lines.user_id": { in: "accessReviews" },
  "access_reviews.closed_by": { out: REVIEW },
  "access_reviews.started_by": { out: REVIEW },
  "account_attributes.updated_by": { out: ON_WRITES },
  "account_attributes.user_id": { in: "attributes" },
  "alert_optouts.user_id": { in: "preferences" },
  "api_creations.user_id": { out: PASSING },
  "attachments.created_by": {
    out: "who sent a file: it is a cell's or a comment's, and the act is among the writes or the comments",
  },
  "attributions.given_by": { out: ON_WRITES },
  "attributions.user_id": { in: "memberships" },
  "audit_events.impersonated_user_id": { in: "writes" },
  "audit_events.user_id": { in: "writes" },
  "auth_events.actor_id": { in: "signIns" },
  "auth_events.user_id": { in: "signIns" },
  "automation_runs.taken_up_by": { in: "automationRuns" },
  "automation_runs.triggered_by": { in: "automationRuns" },
  "automations.created_by": { out: ON_WRITES },
  "backup_codes.user_id": { out: SECRET },
  "backup_runs.asked_by": { out: BACKUP },
  "backup_service.asked_by": { out: BACKUP },
  "bases.deleted_by": { out: ON_WRITES },
  "comments.author_id": { in: "comments" },
  "comments.resolved_by": { in: "comments" },
  "dashboards.deleted_by": { out: ON_WRITES },
  "data_columns.deleted_by": { out: ON_WRITES },
  "data_tables.deleted_by": { out: ON_WRITES },
  "delegated_accesses.author_id": { in: "accesses" },
  "email_factors.user_id": { out: SECRET },
  "email_otp_codes.user_id": { out: SECRET },
  "emergency_access.user_id": { in: "emergencyAccess" },
  "external_enrichment_values.updated_by": {
    out: "who changed a client row's own value last: the write is among the client writes",
  },
  "external_status_events.user_id": { in: "clientSteps" },
  "external_statuses.updated_by": {
    out: "who moved a client row's status last: the step is among the client steps",
  },
  "external_syncs.updated_by": { out: ON_WRITES },
  "external_watches.updated_by": { out: ON_WRITES },
  "external_writes.user_id": { in: "clientWrites" },
  "form_answers.user_id": {
    out: "who answered a form that asks it: the answer is among the writes",
  },
  "group_members.user_id": { in: "memberships" },
  "instance_github.updated_by": { out: ON_SIGN_INS },
  "instance_integrations.updated_by": { out: ON_SIGN_INS },
  "instance_oidc.updated_by": { out: ON_SIGN_INS },
  "instance_saml.updated_by": { out: ON_SIGN_INS },
  "instance_settings.updated_by": { out: ON_SIGN_INS },
  "instance_siem.updated_by": { out: ON_SIGN_INS },
  "instance_smtp.updated_by": { out: ON_SIGN_INS },
  "instance_syslog.updated_by": { out: ON_SIGN_INS },
  "invitations.invited_by": { out: ON_WRITES },
  "jobs.user_id": { out: PASSING },
  "live_sockets.user_id": { out: PASSING },
  "login_challenges.user_id": { out: SECRET },
  "made_roles.created_by": { out: ON_WRITES },
  "notification_defaults.updated_by": { out: ON_SIGN_INS },
  "notification_digest_items.user_id": { out: PASSING },
  "notification_mutes.user_id": { in: "preferences" },
  "notification_preferences.user_id": { in: "preferences" },
  "notifications.actor_id": {
    out: "the change of theirs that told someone else: it is among the writes",
  },
  "notifications.user_id": { in: "notifications" },
  "oauth_authorization_codes.user_id": { out: SECRET },
  "oauth_clients.created_by": { out: ON_SIGN_INS },
  "oauth_refresh_tokens.user_id": { out: SECRET },
  "password_hashes.user_id": { out: SECRET },
  "password_resets.created_by": { out: PASSING },
  "password_resets.user_id": { out: SECRET },
  "person_attributes.created_by": { out: ON_WRITES },
  "pins.user_id": { in: "preferences" },
  "recent_tables.user_id": { in: "preferences" },
  "relaxations.enabled_by": { out: ON_WRITES },
  "restore_points.created_by": { out: ON_WRITES },
  "restore_schedules.set_by": { out: ON_WRITES },
  "row_followers.user_id": { in: "preferences" },
  "row_proposals.decided_by": { in: "proposals" },
  "row_proposals.proposed_by": { in: "proposals" },
  "row_signatures.user_id": { in: "signatures" },
  "sessions.impersonated_user_id": {
    out: "an administrator acting as the account: among the sign-in events, the account as their subject",
  },
  "sessions.user_id": { in: "sessions" },
  "sources.created_by": { out: ON_WRITES },
  "sso_identities.user_id": { in: "signInLinks" },
  "staged_uploads.user_id": { out: PASSING },
  "table_folders.deleted_by": { out: ON_WRITES },
  "totp_secrets.user_id": { out: SECRET },
  "views.deleted_by": { out: ON_WRITES },
  "views.owner_id": { in: "preferences" },
  "webauthn_challenges.user_id": { out: SECRET },
  "webauthn_credentials.user_id": { out: SECRET },
  "webhooks.created_by": { out: ON_WRITES },
  "workspace_members.user_id": { in: "memberships" },
  "workspaces.created_by": { out: ON_WRITES },
};

/** The long lists of the file, in the order it writes them. */
const LISTS = [
  "signIns",
  "comments",
  "proposals",
  "writes",
  "signatures",
  "clientWrites",
  "clientSteps",
  "automationRuns",
  "notifications",
] as const;
type ListKey = (typeof LISTS)[number];
export type AccountDataCounts = Record<ListKey, number>;

/** Whether any of the columns names the account. */
function namesAccount(userId: string, columns: readonly string[]) {
  const each = columns.map((column) => sql`${sql.ref(column)} = ${userId}`);
  return sql<boolean>`(${sql.join(each, sql` or `)})`;
}

/** Where a line's row is: its table, by id and by name. */
function onTable<T>(row: { tableId: T; tableName: string | null }) {
  return { tableId: row.tableId, tableName: row.tableName };
}

/** An attribution `b` given to the account, or to a group it is in. */
function heldBy(userId: string) {
  return sql<boolean>`(${sql.ref("b.userId")} = ${userId} or ${sql.ref("b.groupId")} in (select ${sql.ref("groupId")} from ${sql.table("groupMembers")} where ${sql.ref("userId")} = ${userId}))`;
}

/**
 * A page of a list: its lines newest first, after the last one read. Each
 * line says its instant to the microsecond (`pageAt`), where the next page
 * starts: lines written together share it, and a date read back in
 * JavaScript keeps the millisecond, past which they were skipped.
 */
function pageAfter(at: string, id: string, after: After, limit: number) {
  return <DB, TB extends keyof DB, O>(query: SelectQueryBuilder<DB, TB, O>) =>
    query
      .select(exactInstant(at).as("pageAt"))
      .where(
        after === null
          ? sql<boolean>`true`
          : sql<boolean>`(${sql.ref(at)}, ${sql.ref(id)}) < (${after.at}::timestamptz, ${after.id})`,
      )
      .orderBy(sql.ref(at), "desc")
      .orderBy(sql.ref(id), "desc")
      .limit(limit);
}

/** A page of a list, as `linesOf` asks it of a query. */
type Paging = <DB, TB extends keyof DB, O>(
  query: SelectQueryBuilder<DB, TB, O>,
) => SelectQueryBuilder<
  DB,
  TB,
  O & Selection<DB, TB, AliasedRawBuilder<string, "pageAt">>
>;

/**
 * A list's reader: a page of the rows whose columns `by` name the account,
 * newest first by their `instant` (of `table`, when the query names it
 * so), each a line that begins with its id and that instant, followed by
 * what `line` says of it.
 */
function linesOf<
  K extends string,
  R extends { id: string; pageAt: string } & Record<K, Date>,
>(
  userId: string,
  order: { table?: string; instant: K; by: readonly string[] },
  page: (paged: Paging) => Promise<R[]>,
  line: (row: R) => object,
): (after: After, limit: number) => Promise<Line[]> {
  const column = (name: string) =>
    order.table === undefined ? name : `${order.table}.${name}`;
  return async (after, limit) =>
    (
      await page((query) =>
        pageAfter(
          column(order.instant),
          column("id"),
          after,
          limit,
        )(query.where(namesAccount(userId, order.by.map(column)))),
      )
    ).map((row) => ({
      at: row.pageAt,
      id: row.id,
      line: {
        id: row.id,
        [order.instant]: row[order.instant].toISOString(),
        ...line(row),
      },
    }));
}

/** How each long list of an account's file reads a page of it. */
function listReaders(
  db: Database,
  userId: string,
): Record<ListKey, (after: After, limit: number) => Promise<Line[]>> {
  return {
    signIns: linesOf(
      userId,
      { instant: "occurredAt", by: ["userId", "actorId"] },
      (paged) =>
        db
          .selectFrom("authEvents")
          .select([
            "id",
            "occurredAt",
            "action",
            "method",
            "detail",
            "ip",
            "userId",
            "actorId",
          ])
          .$call(paged)
          .execute(),
      (row) => ({
        action: row.action,
        method: row.method,
        detail: row.detail,
        ip: row.ip,
        asAuthor: row.actorId === userId,
        asSubject: row.userId === userId,
      }),
    ),
    comments: linesOf(
      userId,
      { table: "c", instant: "createdAt", by: ["authorId", "resolvedBy"] },
      (paged) =>
        db
          .selectFrom("comments as c")
          .leftJoin("dataTables as t", "t.id", "c.tableId")
          .select([
            "c.id",
            "c.tableId",
            "t.name as tableName",
            "c.rowId",
            "c.authorId",
            "c.createdAt",
            "c.resolvedBy",
            "c.resolvedAt",
            "c.deletedAt",
          ])
          .$call(paged)
          .execute(),
      (row) => ({
        ...onTable(row),
        rowId: row.rowId,
        deletedAt: row.deletedAt?.toISOString() ?? null,
        asAuthor: row.authorId === userId,
        resolvedAt:
          row.resolvedBy === userId
            ? (row.resolvedAt?.toISOString() ?? null)
            : null,
      }),
    ),
    proposals: linesOf(
      userId,
      { table: "p", instant: "createdAt", by: ["proposedBy", "decidedBy"] },
      (paged) =>
        db
          .selectFrom("rowProposals as p")
          .leftJoin("dataTables as t", "t.id", "p.tableId")
          .select([
            "p.id",
            "p.tableId",
            "t.name as tableName",
            "p.rowId",
            "p.proposedBy",
            "p.createdAt",
            "p.decision",
            "p.decidedBy",
            "p.decidedAt",
          ])
          .$call(paged)
          .execute(),
      (row) => ({
        ...onTable(row),
        rowId: row.rowId,
        asAuthor: row.proposedBy === userId,
        decision: row.decision,
        decidedAt:
          row.decidedBy === userId
            ? (row.decidedAt?.toISOString() ?? null)
            : null,
      }),
    ),
    writes: linesOf(
      userId,
      {
        table: "e",
        instant: "occurredAt",
        by: ["userId", "impersonatedUserId"],
      },
      (paged) =>
        db
          .selectFrom("auditEvents as e")
          .leftJoin("dataTables as t", "t.id", "e.tableId")
          .leftJoin("bases as b", "b.id", "t.baseId")
          .select([
            "e.id",
            "e.occurredAt",
            "e.action",
            "e.tableId",
            "t.name as tableName",
            "b.name as baseName",
            "e.recordId",
            "e.source",
            "e.userId",
            "e.oldValue",
            "e.newValue",
          ])
          .$call(paged)
          .execute(),
      (row) => ({
        action: row.action,
        ...onTable(row),
        baseName: row.baseName,
        recordId: row.recordId,
        source: row.source,
        fields: changedFields(row.oldValue, row.newValue),
        // Made by an administrator acting as the account (ADR 0091).
        byAdministratorActing: row.userId !== userId,
      }),
    ),
    signatures: linesOf(
      userId,
      { table: "s", instant: "signedAt", by: ["userId"] },
      (paged) =>
        db
          .selectFrom("rowSignatures as s")
          .leftJoin("dataTables as t", "t.id", "s.tableId")
          .select([
            "s.id",
            "s.signedAt",
            "s.tableId",
            "t.name as tableName",
            "s.recordId",
            "s.meaning",
          ])
          .$call(paged)
          .execute(),
      (row) => ({
        ...onTable(row),
        recordId: row.recordId,
        meaning: row.meaning,
      }),
    ),
    clientWrites: linesOf(
      userId,
      { table: "w", instant: "requestedAt", by: ["userId"] },
      (paged) =>
        db
          .selectFrom("externalWrites as w")
          .leftJoin("dataTables as t", "t.id", "w.tableId")
          .select([
            "w.id",
            "w.requestedAt",
            "w.action",
            "w.tableId",
            "t.name as tableName",
            "w.rowId",
            "w.source",
            "w.oldValue",
            "w.newValue",
          ])
          .$call(paged)
          .execute(),
      (row) => ({
        action: row.action,
        ...onTable(row),
        rowId: row.rowId,
        source: row.source,
        fields: changedFields(row.oldValue, row.newValue),
      }),
    ),
    clientSteps: linesOf(
      userId,
      { table: "e", instant: "at", by: ["userId"] },
      (paged) =>
        db
          .selectFrom("externalStatusEvents as e")
          .leftJoin("dataTables as t", "t.id", "e.tableId")
          .select([
            "e.id",
            "e.at",
            "e.action",
            "e.tableId",
            "t.name as tableName",
            "e.rowId",
          ])
          .$call(paged)
          .execute(),
      (row) => ({
        action: row.action,
        ...onTable(row),
        rowId: row.rowId,
      }),
    ),
    automationRuns: linesOf(
      userId,
      { table: "r", instant: "startedAt", by: ["triggeredBy", "takenUpBy"] },
      (paged) =>
        db
          .selectFrom("automationRuns as r")
          .leftJoin("automations as a", "a.id", "r.automationId")
          .select([
            "r.id",
            "r.startedAt",
            "r.trigger",
            "r.status",
            "r.automationId",
            "a.name as automationName",
            "a.tableId",
            "r.rowId",
          ])
          .$call(paged)
          .execute(),
      (row) => ({
        trigger: row.trigger,
        status: row.status,
        automationId: row.automationId,
        automationName: row.automationName,
        tableId: row.tableId,
        rowId: row.rowId,
      }),
    ),
    notifications: linesOf(
      userId,
      { instant: "createdAt", by: ["userId"] },
      (paged) =>
        db
          .selectFrom("notifications")
          .select(["id", "createdAt", "kind", "readAt", "tableId", "rowId"])
          .$call(paged)
          .execute(),
      (row) => ({
        kind: row.kind,
        readAt: row.readAt?.toISOString() ?? null,
        tableId: row.tableId,
        rowId: row.rowId,
      }),
    ),
  };
}

/**
 * What the account is beside its lists: its roles, attributes, links to
 * a provider, what it lets others reach, its reviews and its own choices.
 * Each is short, and cut at the list's limit.
 */
async function readAboutAccount(db: Database, userId: string, most: number) {
  const [
    administration,
    attributes,
    signInLinks,
    accesses,
    emergencyAccess,
    reviews,
    notificationChoices,
    mutes,
    alertOptOuts,
    pins,
    followedRows,
    recentTables,
    views,
  ] = await Promise.all([
    db
      .selectFrom("attributions")
      .select(["instanceRole", "createdAt", "endsAt"])
      .where("userId", "=", userId)
      .where("scope", "=", "instance")
      .orderBy("instanceRole")
      .execute(),
    db
      .selectFrom("accountAttributes as a")
      .leftJoin("personAttributes as p", "p.key", "a.key")
      .select(["a.key", "p.label", "a.values", "a.updatedAt"])
      .where("a.userId", "=", userId)
      .orderBy("a.key")
      .limit(most)
      .execute(),
    db
      .selectFrom("ssoIdentities")
      .select(["provider", "issuer", "subject", "createdAt", "lastSeenAt"])
      .where("userId", "=", userId)
      .orderBy("createdAt")
      .execute(),
    db
      .selectFrom("delegatedAccesses")
      .select([
        "id",
        "kind",
        "name",
        "permissions",
        "createdAt",
        "endsAt",
        "revokedAt",
        "lastUsedAt",
      ])
      .where("authorId", "=", userId)
      .orderBy("createdAt", "desc")
      .limit(most)
      .execute(),
    db
      .selectFrom("emergencyAccess as e")
      .leftJoin("bases as b", "b.id", "e.baseId")
      .select([
        "e.baseId",
        "b.name as baseName",
        "e.reason",
        "e.openedAt",
        "e.expiresAt",
        "e.endedAt",
      ])
      .where("e.userId", "=", userId)
      .orderBy("e.openedAt", "desc")
      .limit(most)
      .execute(),
    db
      .selectFrom("accessReviewLines as l")
      .innerJoin("accessReviews as r", "r.id", "l.reviewId")
      .select([
        "r.name as review",
        "r.startedAt",
        "l.scope",
        "l.baseName",
        "l.tableName",
        "l.groupName",
        "l.role",
        "l.madeRoleName",
        "l.instanceRole",
        "l.answer",
        "l.answeredAt",
        "l.note",
        "l.userId",
        "l.answeredBy",
      ])
      .where(namesAccount(userId, ["l.userId", "l.answeredBy"]))
      .orderBy("r.startedAt", "desc")
      .orderBy("l.place")
      .limit(most)
      .execute(),
    db
      .selectFrom("notificationPreferences")
      .select(["event", "channels"])
      .where("userId", "=", userId)
      .orderBy("event")
      .execute(),
    db
      .selectFrom("notificationMutes")
      .select(["baseId", "tableId", "createdAt"])
      .where("userId", "=", userId)
      .orderBy("createdAt")
      .limit(most)
      .execute(),
    db
      .selectFrom("alertOptouts")
      .select("kind")
      .where("userId", "=", userId)
      .orderBy("kind")
      .execute(),
    db
      .selectFrom("pins")
      .select(["baseId", "tableId", "createdAt"])
      .where("userId", "=", userId)
      .orderBy("createdAt")
      .limit(most)
      .execute(),
    db
      .selectFrom("rowFollowers")
      .select(["tableId", "rowId", "createdAt"])
      .where("userId", "=", userId)
      .orderBy("createdAt")
      .limit(most)
      .execute(),
    db
      .selectFrom("recentTables")
      .select(["tableId", "openedAt"])
      .where("userId", "=", userId)
      .orderBy("openedAt", "desc")
      .limit(most)
      .execute(),
    db
      .selectFrom("views")
      .select(["id", "name", "tableId", "viewType"])
      .where("ownerId", "=", userId)
      .where("deletedAt", "is", null)
      .orderBy("createdAt")
      .limit(most)
      .execute(),
  ]);
  const when = (at: Date | null) => at?.toISOString() ?? null;
  return {
    administration: administration.map((row) => ({
      role: row.instanceRole,
      givenAt: row.createdAt.toISOString(),
      endsAt: when(row.endsAt),
    })),
    attributes: attributes.map((row) => ({
      key: row.key,
      label: row.label,
      values: row.values,
      updatedAt: row.updatedAt.toISOString(),
    })),
    signInLinks: signInLinks.map((row) => ({
      provider: row.provider,
      issuer: row.issuer,
      subject: row.subject,
      linkedAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
    })),
    accesses: accesses.map((row) => ({
      id: row.id,
      kind: row.kind,
      name: row.name,
      permissions: row.permissions,
      createdAt: row.createdAt.toISOString(),
      endsAt: when(row.endsAt),
      revokedAt: when(row.revokedAt),
      lastUsedAt: when(row.lastUsedAt),
    })),
    emergencyAccess: emergencyAccess.map((row) => ({
      baseId: row.baseId,
      baseName: row.baseName,
      reason: row.reason,
      openedAt: row.openedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      endedAt: when(row.endedAt),
    })),
    accessReviews: reviews.map((row) => ({
      review: row.review,
      startedAt: row.startedAt.toISOString(),
      scope: row.scope,
      base: row.baseName,
      table: row.tableName,
      group: row.groupName,
      role: row.role ?? row.madeRoleName ?? row.instanceRole,
      answer: row.answer,
      answeredAt: when(row.answeredAt),
      note: row.note,
      asSubject: row.userId === userId,
      asReviewer: row.answeredBy === userId,
    })),
    preferences: {
      notifications: notificationChoices,
      mutes: mutes.map((row) => ({
        baseId: row.baseId,
        tableId: row.tableId,
        since: row.createdAt.toISOString(),
      })),
      alertOptOuts: alertOptOuts.map((row) => row.kind),
      pins: pins.map((row) => ({
        baseId: row.baseId,
        tableId: row.tableId,
        since: row.createdAt.toISOString(),
      })),
      followedRows: followedRows.map((row) => ({
        tableId: row.tableId,
        rowId: row.rowId,
        since: row.createdAt.toISOString(),
      })),
      recentTables: recentTables.map((row) => ({
        tableId: row.tableId,
        openedAt: row.openedAt.toISOString(),
      })),
      views,
    },
  };
}

/**
 * Writes the file of an account's data: what the instance holds about it,
 * and what was done in its name. Every column that names an account is in
 * it or says why not (`ACCOUNT_COLUMNS`).
 */
export async function writeAccountDataFile(
  db: Database,
  userId: string,
  path: string,
  onProgress?: (done: number, total: number | null) => Promise<void>,
  /** The most lines of a list, and the lines read at a time. */
  limits?: ListLimits,
): Promise<{ size: number; counts: AccountDataCounts; displayName: string }> {
  const resolved: ListLimits = limits ?? {
    list: ACCOUNT_LIST_LIMIT,
    page: ACCOUNT_DATA_PAGE,
  };
  await assertPerson(db, userId);

  const account = await db
    .selectFrom("users")
    .select([
      "id",
      "email",
      "displayName",
      isAdminOf("users.id").as("isAdmin"),
      isSupportOf("users.id").as("isSupport"),
      "createdAt",
      "disabledAt",
      "disabledReason",
      "scimUserName",
      "scimGivenName",
      "scimFamilyName",
      "deprovisionedAt",
      "locale",
    ])
    .where("id", "=", userId)
    .executeTakeFirstOrThrow();

  const [bases, tables, groups, workspaces, sessions, about] =
    await Promise.all([
      db
        .selectFrom("attributions as b")
        .innerJoin("bases as base", "base.id", "b.scopeId")
        .leftJoin("groups as g", "g.id", "b.groupId")
        .leftJoin("madeRoles as m", "m.id", "b.madeRoleId")
        .select([
          "base.id",
          "base.name",
          "b.role",
          "m.name as madeName",
          "g.displayName as viaGroup",
        ])
        .where(heldBy(userId))
        .where("b.scope", "=", "base")
        .where(liveBase("base"))
        .orderBy("base.name", "asc")
        .execute(),
      db
        .selectFrom("attributions as b")
        .innerJoin("dataTables as t", "t.id", "b.scopeId")
        .innerJoin("bases as base", "base.id", "t.baseId")
        .leftJoin("groups as g", "g.id", "b.groupId")
        .leftJoin("madeRoles as m", "m.id", "b.madeRoleId")
        .select([
          "t.id",
          "t.name",
          "base.name as baseName",
          "b.role",
          "m.name as madeName",
          "g.displayName as viaGroup",
        ])
        .where(heldBy(userId))
        .where("b.scope", "=", "table")
        .where(liveTable("t"))
        .where(liveBase("base"))
        .orderBy("base.name", "asc")
        .orderBy("t.name", "asc")
        .execute(),
      db
        .selectFrom("groupMembers as m")
        .innerJoin("groups as g", "g.id", "m.groupId")
        .select(["g.id", "g.displayName"])
        .where("m.userId", "=", userId)
        .orderBy("g.displayName", "asc")
        .execute(),
      db
        .selectFrom("workspaceMembers as m")
        .innerJoin("workspaces as w", "w.id", "m.workspaceId")
        .select(["w.id", "w.name", "m.role"])
        .where("m.userId", "=", userId)
        .orderBy("w.createdAt", "asc")
        .execute(),
      db
        .selectFrom("sessions")
        .select(["id", "createdAt", "expiresAt"])
        .where("userId", "=", userId)
        .where("expiresAt", ">", new Date())
        .orderBy("createdAt", "desc")
        .limit(200)
        .execute(),
      readAboutAccount(db, userId, resolved.list),
    ]);

  const total = LISTS.length + 1;
  await onProgress?.(0, total);

  const file = openWrittenFile(path);
  const lists = Object.fromEntries(
    LISTS.map((key) => [key, { written: 0, complete: true }]),
  ) as Record<ListKey, ListEnd>;

  try {
    const header = {
      exportedAt: new Date().toISOString(),
      about:
        "The data this instance holds about one account, and what was done in its name. What the account typed in bases (cell values, comment texts, files) is not in this file: it belongs to those bases.",
      includes: [
        "profile, and roles of Administration",
        "roles on bases and tables, and groups",
        "attributes, and links to an identity provider",
        "open sessions",
        "accesses it gave: tokens, applications, links, feeds (never their secret)",
        "openings of a base as an administrator",
        "access reviews of its roles, or that it answered",
        "its own choices: notifications, pins, rows followed, recent tables, personal views",
        "sign-in and account events, as author or as subject",
        "comments it wrote or resolved (where and when; not their text)",
        "changes it proposed to a row or answered (where and when; not their values)",
        "writes, its own and those made acting as it (table, row, action, names of the fields changed)",
        "signatures, with their meaning",
        "writes and status steps on clients' tables",
        "automation runs it set off",
        "notifications (what and when; not their text)",
      ],
      excludes: [
        "cell values",
        "comment texts",
        "attached files",
        "the password, second factors, and the secrets of tokens",
      ],
      listLimit: resolved.list,
      profile: {
        id: account.id,
        email: account.email,
        displayName: account.displayName,
        isAdmin: account.isAdmin,
        isSupport: account.isSupport,
        createdAt: account.createdAt.toISOString(),
        disabledAt: account.disabledAt?.toISOString() ?? null,
        disabledReason: account.disabledReason,
        provisioned: account.scimUserName !== null,
        givenName: account.scimGivenName,
        familyName: account.scimFamilyName,
        deprovisioned: account.deprovisionedAt !== null,
        // The language mail to it is written in (ADR 0219).
        language: account.locale,
      },
      memberships: {
        administration: about.administration,
        bases: bases.map((row) => ({
          id: row.id,
          name: row.name,
          // One of the four, or a made role by its name (ADR 0128).
          role: row.role ?? row.madeName,
          viaGroup: row.viaGroup,
        })),
        tables: tables.map((row) => ({
          id: row.id,
          name: row.name,
          base: row.baseName,
          role: row.role ?? row.madeName,
          viaGroup: row.viaGroup,
        })),
        groups: groups.map((row) => ({
          id: row.id,
          displayName: row.displayName,
        })),
        workspaces: workspaces.map((row) => ({
          id: row.id,
          name: row.name,
          role: row.role,
        })),
      },
      attributes: about.attributes,
      signInLinks: about.signInLinks,
      sessions: sessions.map((row) => ({
        id: row.id,
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
      })),
      accesses: about.accesses,
      emergencyAccess: about.emergencyAccess,
      accessReviews: about.accessReviews,
      preferences: about.preferences,
    };

    const opening = JSON.stringify(header);
    // Without its closing brace: the long lists follow as its other keys.
    await file.write(opening.slice(0, -1));
    const readers = listReaders(db, userId);
    for (const [done, key] of LISTS.entries()) {
      await file.write(`,${JSON.stringify(key)}:`);
      lists[key] = await writeList(file, resolved, readers[key]);
      await onProgress?.(done + 1, total);
    }

    // Last, since it is known last: how many lines each list holds, and
    // whether the list ends there or was cut at the limit.
    await file.write(`,"lists":${JSON.stringify(lists)}}`);
    await file.end();
  } catch (error) {
    file.destroy();
    throw error;
  }

  await onProgress?.(total, total);
  const { size } = await stat(path);
  return {
    size,
    counts: Object.fromEntries(
      LISTS.map((key) => [key, lists[key].written]),
    ) as AccountDataCounts,
    displayName: account.displayName,
  };
}

/** How a list of the file ended: its lines, and whether there were more. */
type ListEnd = { written: number; complete: boolean };
/** A line of a list, and what the next page starts after. */
type Line = { at: string; id: string; line: object };
type After = { at: string; id: string } | null;
type ListLimits = { list: number; page: number };

/**
 * Writes a list as a JSON array, newest first, a page at a time: each
 * page starts after the last line of the one before (not at an offset,
 * which lines written meanwhile would shift), and is released before the
 * next is read. Stops at the limit, and says whether lines were left.
 */
async function writeList(
  file: WrittenFile,
  limits: ListLimits,
  readPage: (after: After, limit: number) => Promise<Line[]>,
): Promise<ListEnd> {
  await file.write("[");
  let after: After = null;
  let written = 0;
  let complete = true;
  for (;;) {
    const room = limits.list - written;
    if (room === 0) {
      complete = (await readPage(after, 1)).length === 0;
      break;
    }
    const limit = Math.min(limits.page, room);
    const rows = await readPage(after, limit);
    for (const row of rows) {
      const text = JSON.stringify(row.line);
      await file.write(written === 0 ? text : `,${text}`);
      written += 1;
    }
    const last = rows.at(-1);
    if (!last || rows.length < limit) break;
    after = { at: last.at, id: last.id };
  }
  await file.write("]");
  return { written, complete };
}
