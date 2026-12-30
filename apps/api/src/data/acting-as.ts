/**
 * An administrator acts with another person's rights for thirty minutes
 * (ADR 0091). The session stays theirs. The change trail names both. The
 * person is told, and so are the owners of every base that person can
 * reach (ADR 0189).
 */
import { AppError, ceilingOf, type Binding } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { KeyRing } from "../auth/key-ring.js";
import { recordAuthEvent } from "../auth/auth-events.js";
import {
  actingAsBasesMailBody,
  actingAsBasesMailSubject,
  actingAsMailBody,
  actingAsMailSubject,
  type MailVoice,
} from "../mail-i18n.js";
import { smtpReady, type SmtpConfig } from "../mail.js";
import { deliverPersonNotices } from "../notify/deliver-person.js";
import { actingAsCounted } from "../observability.js";
import type { Publisher } from "../realtime/bus.js";
import {
  holdsInstanceRole,
  isAdminOf,
  isAuditorOf,
  isSupportOf,
} from "../auth/instance-roles.js";
import { attributionsOfOne, holdersOf } from "./attributions.js";
import { ERASED_USER_ID } from "./erasure.js";

const ACTING_MS = ceilingOf("protocol.acting_as_ms");
const REASON_MAX = ceilingOf("auth.acting_reason_chars");

export function cleanActingReason(raw: string): string {
  const reason = raw
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  if (reason.length < 1 || reason.length > REASON_MAX) {
    throw new AppError("cannot_act_as");
  }
  return reason;
}

type Target = {
  id: string;
  displayName: string;
  email: string;
  isAdmin: boolean;
  isSupport: boolean;
  isAuditor: boolean;
  /** Holds a part of Administration given apart (ADR 0126). */
  hasInstanceRole: boolean;
  /** A program's account: its token acts, nobody else does (ADR 0269). */
  program: boolean;
  disabledAt: Date | null;
};

/** Why this person cannot be acted as. Null when they can. */
export function actingRefusal(
  actorId: string,
  target: Target | undefined,
):
  | "missing"
  | "self"
  | "privileged"
  | "program"
  | "disabled"
  | "tombstone"
  | null {
  if (!target) return "missing";
  if (target.id === ERASED_USER_ID) return "tombstone";
  if (target.id === actorId) return "self";
  if (
    target.isAdmin ||
    target.isSupport ||
    target.isAuditor ||
    target.hasInstanceRole
  )
    return "privileged";
  if (target.program) return "program";
  if (target.disabledAt) return "disabled";
  return null;
}

type NoticeDeps = {
  bus: Publisher;
  smtp: SmtpConfig | null;
  publicUrl: string;
  log: (error: unknown, message: string) => void;
  keys?: KeyRing;
};

export async function startActing(
  db: Database,
  input: {
    actorId: string;
    actorName: string;
    sessionId: string;
    targetId: string;
    reason: string;
    ip?: string;
  },
  deps: NoticeDeps,
): Promise<{ until: string }> {
  const reason = cleanActingReason(input.reason);
  const session = await db
    .selectFrom("sessions")
    .select(["id", "userId", "impersonatedUserId", "impersonateUntil"])
    .where("id", "=", input.sessionId)
    .where("userId", "=", input.actorId)
    .executeTakeFirst();
  if (!session) {
    actingAsCounted("refused");
    throw new AppError("cannot_act_as");
  }
  if (
    session.impersonatedUserId &&
    session.impersonateUntil &&
    session.impersonateUntil.getTime() > Date.now()
  ) {
    actingAsCounted("refused");
    throw new AppError("already_acting");
  }
  const target = await db
    .selectFrom("users")
    .select([
      "id",
      "displayName",
      "email",
      isAdminOf("users.id").as("isAdmin"),
      isSupportOf("users.id").as("isSupport"),
      isAuditorOf("users.id").as("isAuditor"),
      holdsInstanceRole("users.id").as("hasInstanceRole"),
      "program",
      "disabledAt",
    ])
    .where("id", "=", input.targetId)
    .executeTakeFirst();
  if (actingRefusal(input.actorId, target)) {
    actingAsCounted("refused");
    throw new AppError("cannot_act_as");
  }
  const person = target as Target;
  const until = new Date(Date.now() + ACTING_MS);
  await db.transaction().execute(async (tx) => {
    await tx
      .updateTable("sessions")
      .set({ impersonatedUserId: person.id, impersonateUntil: until })
      .where("id", "=", session.id)
      .execute();
    await recordAuthEvent(tx, {
      action: "acting_as_started",
      userId: person.id,
      actorId: input.actorId,
      method: "admin",
      detail: reason,
      ip: input.ip,
    });
  });
  actingAsCounted("started");
  await tellPerson(db, deps, {
    person,
    actorId: input.actorId,
    actorName: input.actorName,
    reason,
    until,
  });
  await tellOwnersOfActing(db, deps, {
    person,
    actorId: input.actorId,
    actorName: input.actorName,
    reason,
    until,
  });
  return { until: until.toISOString() };
}

export async function stopActing(
  db: Database,
  input: { actorId: string; sessionId: string; ip?: string },
): Promise<{ stopped: boolean }> {
  const session = await db
    .selectFrom("sessions")
    .select(["id", "impersonatedUserId"])
    .where("id", "=", input.sessionId)
    .where("userId", "=", input.actorId)
    .executeTakeFirst();
  if (!session?.impersonatedUserId) return { stopped: false };
  const personId = session.impersonatedUserId;
  await db.transaction().execute(async (tx) => {
    await tx
      .updateTable("sessions")
      .set({ impersonatedUserId: null, impersonateUntil: null })
      .where("id", "=", session.id)
      .execute();
    await recordAuthEvent(tx, {
      action: "acting_as_ended",
      userId: personId,
      actorId: input.actorId,
      method: "admin",
      detail: "stopped",
      ip: input.ip,
    });
  });
  actingAsCounted("ended");
  return { stopped: true };
}

async function tellPerson(
  db: Database,
  deps: NoticeDeps,
  input: {
    person: Target;
    actorId: string;
    actorName: string;
    reason: string;
    until: Date;
  },
): Promise<void> {
  // Empty config fails smtpReady: the bell and digests still run.
  const smtp = deps.smtp && smtpReady(deps.smtp) ? deps.smtp : {};
  await deliverPersonNotices(
    {
      db,
      bus: deps.bus,
      smtp,
      webOrigin: deps.publicUrl,
      log: deps.log,
      keys: deps.keys,
    },
    [
      {
        userId: input.person.id,
        event: "acting_as",
        bellKind: "acting_as",
        actorId: input.actorId,
        data: {
          reason: input.reason,
          until: input.until.toISOString(),
        },
        mail: (voice) => ({
          subject: actingAsMailSubject(voice),
          text: actingAsMailBody(voice, {
            adminName: input.actorName,
            reason: input.reason,
            until: input.until,
          }),
        }),
      },
    ],
  );
}

/**
 * Tells each owner of a base the person can reach: one notice per owner,
 * listing every such base they run (ADR 0189). The person and the
 * administrator are left out. A failure to tell is logged, never thrown.
 */
async function tellOwnersOfActing(
  db: Database,
  deps: NoticeDeps,
  input: {
    person: Target;
    actorId: string;
    actorName: string;
    reason: string;
    until: Date;
  },
): Promise<void> {
  try {
    const baseIds = await baseIdsReached(db, input.person.id);
    if (baseIds.length === 0) return;
    const bases = await db
      .selectFrom("bases")
      .select(["id", "name"])
      .where("id", "in", baseIds)
      .orderBy("name", "asc")
      .execute();
    if (bases.length === 0) return;
    const byOwner = new Map<string, { id: string; names: string[] }>();
    for (const base of bases) {
      const runners = await holdersOf(db, { baseId: base.id }, "base.manage");
      for (const userId of runners) {
        if (userId === input.actorId || userId === input.person.id) continue;
        const held = byOwner.get(userId) ?? { id: userId, names: [] };
        held.names.push(base.name);
        byOwner.set(userId, held);
      }
    }
    if (byOwner.size === 0) return;
    const owners = await db
      .selectFrom("users")
      .select(["id", "email"])
      .where("disabledAt", "is", null)
      .where("id", "in", [...byOwner.keys()])
      .execute();
    if (owners.length === 0) return;
    const smtp = deps.smtp && smtpReady(deps.smtp) ? deps.smtp : {};
    await deliverPersonNotices(
      {
        db,
        bus: deps.bus,
        smtp,
        webOrigin: deps.publicUrl,
        log: deps.log,
        keys: deps.keys,
      },
      owners.map((owner) => {
        const names = byOwner.get(owner.id)?.names ?? [];
        return {
          userId: owner.id,
          event: "acting_as_bases" as const,
          bellKind: "acting_as_bases" as const,
          actorId: input.actorId,
          data: {
            person: input.person.displayName,
            userId: input.person.id,
            bases: names.join(", "),
            count: String(names.length),
            reason: input.reason,
            until: input.until.toISOString(),
          },
          mail: (voice: MailVoice) => ({
            subject: actingAsBasesMailSubject(voice),
            text: actingAsBasesMailBody(voice, {
              adminName: input.actorName,
              personName: input.person.displayName,
              reason: input.reason,
              until: input.until,
              baseNames: names,
            }),
          }),
        };
      }),
    );
  } catch (error) {
    deps.log(error, "failed to tell base owners of acting as someone");
  }
}

/** Distinct bases the person can reach through a live attribution. */
async function baseIdsReached(
  db: Database,
  personId: string,
): Promise<string[]> {
  const bindings = await attributionsOfOne(db, personId);
  return baseIdsOf(db, bindings);
}

/** Base ids named by base-scoped bindings, or by the tables of others. */
export async function baseIdsOf(
  db: Database,
  bindings: readonly Binding[],
): Promise<string[]> {
  const baseIds = new Set<string>();
  const tableIds: string[] = [];
  for (const binding of bindings) {
    if (binding.scope === "base") baseIds.add(binding.scopeId);
    else if (binding.scope === "table") tableIds.push(binding.scopeId);
  }
  if (tableIds.length > 0) {
    const tables = await db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "in", tableIds)
      .execute();
    for (const table of tables) baseIds.add(table.baseId);
  }
  return [...baseIds];
}
