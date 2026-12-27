/**
 * Emergency access (ADR 0074): an administrator reads a base they are not
 * a member of, for an hour, with a reason. It is written to the change
 * trail and the base's owners are told, in the app and by mail: who, why,
 * and until when. The same notice goes out when an administrator gives
 * themselves a role on a base, which is the other way in.
 */
import { isAdminOf } from "../auth/instance-roles.js";
import { holdersOf, holdsOnBase } from "./attributions.js";
import { AppError, type Binding, trimEndRun, ceilingOf } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import type { KeyRing } from "../auth/key-ring.js";
import {
  adminAccessMailBody,
  adminAccessMailSubject,
  type AdminAccessNotice,
  type MailVoice,
} from "../mail-i18n.js";
import type { SmtpConfig } from "../mail.js";
import { deliverPersonNotices } from "../notify/deliver-person.js";
import type { Publisher } from "../realtime/bus.js";
import { liveBase } from "./live.js";

/** What the change trail keeps of an opening or its end (`access`). */
type AccessRecord = {
  baseId: string;
  base: string;
  until: string;
  /** Set when the administrator ends the hour early. */
  endedAt?: string;
};

/** The opening an event keeps, or null for any other event. */
export function accessRecordOf(value: unknown): AccessRecord | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<AccessRecord>;
  if (
    typeof record.baseId !== "string" ||
    typeof record.base !== "string" ||
    typeof record.until !== "string"
  ) {
    return null;
  }
  return {
    baseId: record.baseId,
    base: record.base,
    until: record.until,
    ...(typeof record.endedAt === "string" ? { endedAt: record.endedAt } : {}),
  };
}

/** How long a base stays open, in minutes. */
const EMERGENCY_ACCESS_MINUTES = ceilingOf("protocol.base_opening_minutes");

export type AccessNoticeDeps = {
  db: Database;
  bus: Publisher;
  smtp: SmtpConfig;
  publicUrl: string;
  log: (error: unknown, message: string) => void;
  keys?: KeyRing;
};

/**
 * The bindings with a viewer's role added on each base an administrator
 * has open: they read it, and change nothing. A role they hold on a base
 * is left as it is.
 */
export function withOpenBases(
  bindings: readonly Binding[],
  baseIds: readonly string[],
): Binding[] {
  const held = new Set(
    bindings
      .filter((binding) => binding.scope === "base")
      .map((binding) => binding.scopeId),
  );
  return [
    ...bindings,
    ...baseIds
      .filter((baseId) => !held.has(baseId))
      .map((baseId) => ({
        role: "viewer" as const,
        scope: "base" as const,
        scopeId: baseId,
      })),
  ];
}

/**
 * The live bases an account has open now. Only an enabled administrator
 * has any: an opening stops counting the moment its author is no longer
 * one, as it does when it expires or is ended.
 */
async function openBaseIds(db: Database, userId: string): Promise<string[]> {
  return (await openBasesOf(db, [userId])).get(userId) ?? [];
}

/** The same for several accounts, in one question. */
export async function openBasesOf(
  db: Database,
  userIds: readonly string[],
): Promise<Map<string, string[]>> {
  const open = new Map<string, string[]>();
  if (userIds.length === 0) return open;
  const rows = await db
    .selectFrom("emergencyAccess as e")
    .innerJoin("users as u", "u.id", "e.userId")
    .innerJoin("bases", "bases.id", "e.baseId")
    .select(["e.userId", "e.baseId"])
    .where("e.userId", "in", [...userIds])
    .where("e.endedAt", "is", null)
    .where("e.expiresAt", ">", sql<Date>`now()`)
    .where(isAdminOf("u.id"))
    .where("u.disabledAt", "is", null)
    .where(liveBase())
    .execute();
  for (const { userId, baseId } of rows) {
    const held = open.get(userId) ?? [];
    if (!held.includes(baseId)) held.push(baseId);
    open.set(userId, held);
  }
  return open;
}

/**
 * What a person's own session may do: their roles, and reading the bases
 * they have open as an administrator. Not for what runs in their name
 * without them (a token, an automation, a webhook, a feed, a public
 * link): those keep to the roles the account really holds.
 */
export async function sessionBindings(
  db: Database,
  user: { id: string; isAdmin: boolean },
  bindings: readonly Binding[],
): Promise<Binding[]> {
  if (!user.isAdmin) return [...bindings];
  return withOpenBases(bindings, await openBaseIds(db, user.id));
}

/** Who has a base open now, for its owners and for Administration. */
export async function listOpenAccess(db: Database, baseId: string) {
  return db
    .selectFrom("emergencyAccess as e")
    .innerJoin("users as u", "u.id", "e.userId")
    .select([
      "e.userId",
      "u.displayName",
      "e.reason",
      "e.openedAt",
      "e.expiresAt",
    ])
    .where("e.baseId", "=", baseId)
    .where("e.endedAt", "is", null)
    .where("e.expiresAt", ">", sql<Date>`now()`)
    .where(isAdminOf("u.id"))
    .where("u.disabledAt", "is", null)
    .orderBy("e.openedAt", "asc")
    .execute();
}

/**
 * Opens a live base for an administrator who holds no role on it: read
 * only, for an hour. The opening and its line on the change trail are
 * written together; the owners are told once both are.
 */
export async function openEmergencyAccess(
  deps: AccessNoticeDeps,
  input: {
    admin: { id: string; displayName: string };
    baseId: string;
    reason: string;
  },
): Promise<{ expiresAt: Date }> {
  const reason = input.reason.trim();
  if (reason.length < 1 || reason.length > 500) {
    throw new AppError("reason_required");
  }
  const opened = await deps.db.transaction().execute(async (tx) => {
    const base = await tx
      .selectFrom("bases")
      .select(["id", "name"])
      .where("id", "=", input.baseId)
      .where(liveBase())
      .forUpdate()
      .executeTakeFirst();
    if (!base) throw new AppError("unknown_base");
    // A member has their role: there is nothing to open.
    if (await holdsOnBase(tx, input.admin.id, base.id)) {
      throw new AppError("already_member");
    }
    // One opening at a time: asking again starts the hour again.
    await tx
      .updateTable("emergencyAccess")
      .set({ endedAt: sql<Date>`now()` })
      .where("userId", "=", input.admin.id)
      .where("baseId", "=", base.id)
      .where("endedAt", "is", null)
      .execute();
    const { expiresAt } = await tx
      .insertInto("emergencyAccess")
      .values({
        baseId: base.id,
        userId: input.admin.id,
        reason,
        expiresAt: sql<Date>`now() + make_interval(mins => ${EMERGENCY_ACCESS_MINUTES})`,
      })
      .returning("expiresAt")
      .executeTakeFirstOrThrow();
    await tx
      .insertInto("auditEvents")
      .values({
        userId: input.admin.id,
        action: "access",
        tableId: null,
        recordId: null,
        oldValue: null,
        newValue: {
          baseId: base.id,
          base: base.name,
          until: expiresAt.toISOString(),
        } satisfies AccessRecord,
        reason,
        source: "web",
      })
      .execute();
    return { base, expiresAt };
  });
  await tellOwners(deps, {
    baseId: opened.base.id,
    actorId: input.admin.id,
    notice: {
      mode: "emergency",
      adminName: input.admin.displayName,
      baseName: opened.base.name,
      reason,
      until: opened.expiresAt,
    },
  });
  return { expiresAt: opened.expiresAt };
}

/** Ends an opening before its hour is up. Says whether one was open. */
export async function endEmergencyAccess(
  db: Database,
  input: { userId: string; baseId: string },
): Promise<boolean> {
  return db.transaction().execute(async (tx) => {
    const open = await tx
      .selectFrom("emergencyAccess as e")
      .innerJoin("bases as b", "b.id", "e.baseId")
      .select(["e.id", "e.expiresAt", "b.name as base"])
      .where("e.userId", "=", input.userId)
      .where("e.baseId", "=", input.baseId)
      .where("e.endedAt", "is", null)
      .where("e.expiresAt", ">", sql<Date>`now()`)
      .forUpdate()
      .executeTakeFirst();
    if (!open) return false;
    const endedAt = new Date();
    await tx
      .updateTable("emergencyAccess")
      .set({ endedAt })
      .where("id", "=", open.id)
      .execute();
    await tx
      .insertInto("auditEvents")
      .values({
        userId: input.userId,
        action: "access",
        tableId: null,
        recordId: null,
        oldValue: {
          baseId: input.baseId,
          base: open.base,
          until: open.expiresAt.toISOString(),
        } satisfies AccessRecord,
        newValue: {
          baseId: input.baseId,
          base: open.base,
          until: open.expiresAt.toISOString(),
          endedAt: endedAt.toISOString(),
        } satisfies AccessRecord,
        reason: null,
        source: "web",
      })
      .execute();
    return true;
  });
}

/**
 * Tells a base's owners that an administrator let themselves in, or put it
 * in the trash: in the
 * app, and by mail whatever they chose for notifications, since it is
 * about who reads their data. The administrator is not told. A failure
 * to tell is logged, never thrown: what it reports already happened.
 */
export async function tellOwners(
  deps: AccessNoticeDeps,
  input: {
    baseId: string;
    actorId: string;
    notice: AdminAccessNotice;
    /** The owners to tell, when they were read before the change. */
    owners?: readonly string[];
  },
): Promise<number> {
  // Who runs the base: its owners, and whoever a made role lets run it.
  const runners = input.owners
    ? []
    : await holdersOf(deps.db, { baseId: input.baseId }, "base.manage");
  const owners = await deps.db
    .selectFrom("users as u")
    .select(["u.id", "u.email"])
    .where("u.disabledAt", "is", null)
    .where("u.id", "<>", input.actorId)
    .where((eb) =>
      input.owners
        ? eb("u.id", "in", input.owners.length ? [...input.owners] : [""])
        : eb("u.id", "in", runners.length > 0 ? runners : [""]),
    )
    .execute();
  if (owners.length === 0) return 0;
  const { notice } = input;
  const home = trimEndRun(deps.publicUrl, "/");
  // A base in the trash has no page: its owners restore it from the home's.
  const link =
    notice.mode === "trashed"
      ? `${home}/`
      : `${home}/b/${input.baseId}/settings`;
  const data: Record<string, string> = {
    baseId: input.baseId,
    base: notice.baseName,
    ...(notice.mode === "trashed"
      ? { trashedUntil: notice.until.toISOString() }
      : { reason: notice.reason }),
    ...(notice.mode === "emergency"
      ? { until: notice.until.toISOString() }
      : {}),
    ...(notice.mode === "role" ? { role: notice.role } : {}),
  };
  return deliverPersonNotices(
    {
      db: deps.db,
      bus: deps.bus,
      smtp: deps.smtp,
      webOrigin: deps.publicUrl,
      log: deps.log,
      keys: deps.keys,
    },
    owners.map((owner) => ({
      userId: owner.id,
      event: "admin_access" as const,
      bellKind: "admin_access" as const,
      actorId: input.actorId,
      baseId: input.baseId,
      data,
      link,
      mail: (voice: MailVoice) => ({
        subject: adminAccessMailSubject(voice, notice),
        text: adminAccessMailBody(voice, notice, link),
      }),
    })),
  );
}
