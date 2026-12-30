/**
 * A notice before a role ends (ADR 0148): within a week of its end, once
 * for that end, to whom the role is given and to whoever may change it,
 * in the app and by mail as each of them chose (`role_ending`). A group's
 * role is told to whoever may change it, not to everyone in the group.
 */
import { type InstanceCaller, trimEndRun } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { isAdminOf } from "../auth/instance-roles.js";
import { roleEndingMail, type RoleEndingNotice } from "../mail-i18n.js";
import {
  deliverPersonNotices,
  type DeliverDeps,
  type PersonNotice,
} from "../notify/deliver-person.js";
import { holdersOf } from "./attributions.js";
import { liveBase, liveTable } from "./live.js";

/** How long before its end a role is told: a week (ADR 0148). */
const NOTICE_LEAD_MS = 7 * 86_400_000;

/** The most roles one pass tells of: the next hour takes the rest. */
const TOLD_PER_PASS = 200;

/** A role whose end comes within the week, with what names it. */
type Ending = Awaited<ReturnType<typeof endingSoon>>[number];

async function endingSoon(db: Database, now: Date) {
  const horizon = new Date(now.getTime() + NOTICE_LEAD_MS);
  return db
    .selectFrom("attributions as a")
    .leftJoin("roleEndNotices as n", "n.attributionId", "a.id")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .leftJoin("dataTables as t", (join) =>
      join.onRef("t.id", "=", "a.scopeId").on("a.scope", "=", "table"),
    )
    .leftJoin("bases as b", (join) =>
      join.on(
        sql<boolean>`b.id = case a.scope when 'table' then t.base_id when 'base' then a.scope_id end`,
      ),
    )
    .leftJoin("users as u", "u.id", "a.userId")
    .leftJoin("groups as g", "g.id", "a.groupId")
    .select([
      "a.id",
      "a.scope",
      "a.userId",
      "a.role",
      "a.instanceRole",
      "a.endsAt",
      "m.name as madeName",
      "b.id as baseId",
      "b.name as baseName",
      "t.name as tableName",
      "u.displayName as personName",
      "u.disabledAt as personDisabledAt",
      "g.displayName as groupName",
    ])
    .where("a.endsAt", ">", now)
    .where("a.endsAt", "<=", horizon)
    .where((eb) =>
      eb.or([
        eb("n.attributionId", "is", null),
        eb("n.endsAt", "<>", eb.ref("a.endsAt")),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb("a.scope", "=", "instance"),
        eb.and([
          eb("b.id", "is not", null),
          liveBase("b"),
          eb.or([eb("a.scope", "=", "base"), liveTable("t")]),
        ]),
      ]),
    )
    .orderBy("a.endsAt")
    .limit(TOLD_PER_PASS)
    .execute();
}

/**
 * Notes that this end is told, unless another pass did: a role whose
 * notice failed on the way is not told twice, and a changed end is told
 * again.
 */
async function claim(db: Database, role: Ending): Promise<boolean> {
  if (!role.endsAt) return false;
  const claimed = await db
    .insertInto("roleEndNotices")
    .values({ attributionId: role.id, endsAt: role.endsAt })
    .onConflict((conflict) =>
      conflict
        .column("attributionId")
        .doUpdateSet({
          endsAt: (eb) => eb.ref("excluded.endsAt"),
          toldAt: sql<Date>`now()`,
        })
        .where("roleEndNotices.endsAt", "<>", role.endsAt),
    )
    .returning("attributionId")
    .executeTakeFirst();
  return claimed !== undefined;
}

/** Who may change the role: the base's member managers, or administrators. */
async function managersOf(
  db: Database,
  role: Ending,
): Promise<readonly string[]> {
  const ids =
    role.scope === "instance"
      ? null
      : await holdersOf(db, { baseId: role.baseId ?? "" }, "members.manage");
  if (ids !== null && ids.length === 0) return [];
  const rows = await db
    .selectFrom("users as u")
    .select("u.id")
    .where("u.disabledAt", "is", null)
    .$if(ids === null, (query) => query.where(isAdminOf("u.id")))
    .$if(ids !== null, (query) => query.where("u.id", "in", ids ?? []))
    .execute();
  return rows.map((row) => row.id).filter((id) => id !== role.userId);
}

/** What one notice says, in the app and by mail, and where it opens. */
function noticeOf(
  role: Ending,
  to: "holder" | "manager",
  origin: string,
): { data: Record<string, string>; mail: RoleEndingNotice } | null {
  if (!role.endsAt) return null;
  const endsAt = role.endsAt.toISOString();
  if (role.scope === "instance") {
    const instanceRole = role.instanceRole as InstanceCaller | null;
    if (!instanceRole || instanceRole === "administrator") return null;
    const link =
      to === "holder"
        ? `${origin}/admin`
        : `${origin}/admin/people/accounts/${role.userId ?? ""}`;
    return {
      data: {
        scope: "instance",
        endsAt,
        role: instanceRole,
        name: role.personName ?? "—",
        userId: role.userId ?? "",
        ...(to === "holder" ? { mine: "true" } : {}),
      },
      mail: {
        scope: "instance",
        to,
        endsAt: role.endsAt,
        link,
        role: instanceRole,
        person: role.personName ?? "—",
      },
    };
  }
  if (!role.baseId || !role.baseName) return null;
  // One of the shipped roles by its key, a made role by its name.
  const given = role.role ?? role.madeName ?? "—";
  const link =
    to === "holder"
      ? `${origin}/b/${role.baseId}`
      : `${origin}/b/${role.baseId}/settings`;
  return {
    data: {
      scope: role.scope,
      endsAt,
      role: given,
      baseId: role.baseId,
      base: role.baseName,
      ...(role.tableName ? { table: role.tableName } : {}),
      ...(role.groupName
        ? { group: role.groupName }
        : { name: role.personName ?? "—", userId: role.userId ?? "" }),
      ...(to === "holder" ? { mine: "true" } : {}),
    },
    mail: {
      scope: role.scope === "table" ? "table" : "base",
      to,
      endsAt: role.endsAt,
      link,
      role: given,
      base: role.baseName,
      ...(role.tableName ? { table: role.tableName } : {}),
      ...(role.groupName
        ? { group: role.groupName }
        : { person: role.personName ?? "—" }),
    },
  };
}

/**
 * Tells of the roles that end within the week, each end once: to the
 * person it is given to, and to whoever may change it. Returns how many
 * roles were told of. A failure to tell one is logged, never thrown: the
 * hourly purge goes on.
 */
export async function tellRoleEnds(
  deps: DeliverDeps,
  now: Date = new Date(),
): Promise<number> {
  const soon = await endingSoon(deps.db, now);
  if (soon.length === 0) return 0;
  const origin = trimEndRun(deps.webOrigin, "/");
  let told = 0;
  for (const role of soon) {
    try {
      if (!(await claim(deps.db, role))) continue;
      const holder =
        role.userId && role.personDisabledAt === null ? role.userId : null;
      const managers = await managersOf(deps.db, role);
      const notices: PersonNotice[] = [];
      for (const [userId, to] of [
        ...(holder ? [[holder, "holder"] as const] : []),
        ...managers.map((id) => [id, "manager"] as const),
      ]) {
        const said = noticeOf(role, to, origin);
        if (!said) continue;
        notices.push({
          userId,
          event: "role_ending",
          bellKind: "role_ending",
          baseId: role.baseId,
          data: said.data,
          link: said.mail.link,
          mail: (voice) => roleEndingMail(voice, said.mail),
        });
      }
      await deliverPersonNotices(deps, notices);
      told += 1;
    } catch (error) {
      deps.log(error, "role end notice failed");
    }
  }
  return told;
}
