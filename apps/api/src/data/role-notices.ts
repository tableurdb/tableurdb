/**
 * Who is told of a role given on a base: the person who receives it, by
 * whoever gives it, and the base's owners when an administrator does
 * (ROADMAP #91). An administrator decides who sees which base (ADR 0057),
 * and those who answer for the base learn of it in the app, whoever the
 * role went to and by whichever way. One notice for one gesture.
 */
import { holdersOf } from "./attributions.js";
import { type Given, trimEndRun } from "@tableurdb/core";
import { givenName } from "./made-roles.js";
import { roleGivenMail, yourRoleMail } from "../mail-i18n.js";
import { deliverPersonNotices } from "../notify/deliver-person.js";
import type { AccessNoticeDeps } from "./emergency-access.js";

/**
 * What was given: to a person, to several at once, to a group, or to a
 * group's new member, whose group holds a role on the base or (`role`
 * null) on some of its tables only. Or a person's values of attributes
 * that a rule of the base reads (ADR 0143): with the reason an
 * administrator gave for their own. Or such an attribute, taken away
 * from everyone.
 */
export type RoleGift =
  | { to: "person"; userId: string; role: Given }
  | { to: "people"; count: number }
  | { to: "group"; groupId: string; role: Given }
  | { to: "member"; userId: string; groupId: string; role: Given | null }
  | { to: "values"; userId: string; attributes: string; reason?: string }
  | { to: "everyone"; removed: string };

/**
 * Tells the base's owners. Not told: the administrator who did it, whoever
 * received the role, and a disabled account. An owner named keeps the
 * notice it always had (`owner_named`). A failure to tell is logged, never
 * thrown: the role is already given.
 */
export async function tellOwnersOfRole(
  deps: AccessNoticeDeps,
  input: { baseId: string; actorId: string; gift: RoleGift },
): Promise<number> {
  try {
    return await tell(deps, input);
  } catch (error) {
    deps.log(error, "role notice failed");
    return 0;
  }
}

async function tell(
  deps: AccessNoticeDeps,
  input: { baseId: string; actorId: string; gift: RoleGift },
): Promise<number> {
  const { gift } = input;
  const receiver = "userId" in gift ? gift.userId : null;
  const [base, actor, person, group, owners] = await Promise.all([
    deps.db
      .selectFrom("bases")
      .select("name")
      .where("id", "=", input.baseId)
      .executeTakeFirst(),
    deps.db
      .selectFrom("users")
      .select("displayName")
      .where("id", "=", input.actorId)
      .executeTakeFirst(),
    receiver
      ? deps.db
          .selectFrom("users")
          .select("displayName")
          .where("id", "=", receiver)
          .executeTakeFirst()
      : undefined,
    "groupId" in gift
      ? deps.db
          .selectFrom("groups")
          .select("displayName")
          .where("id", "=", gift.groupId)
          .executeTakeFirst()
      : undefined,
    deps.db
      .selectFrom("users as u")
      .select("u.id")
      .where("u.disabledAt", "is", null)
      .where("u.id", "<>", input.actorId)
      .where("u.id", "<>", receiver ?? input.actorId)
      .where(
        "u.id",
        "in",
        await holdersOf(
          deps.db,
          { baseId: input.baseId },
          "members.manage",
        ).then((ids) => (ids.length > 0 ? ids : [""])),
      )
      .execute(),
  ]);
  if (!base || owners.length === 0) return 0;
  const named = gift.to === "person" && gift.role === "owner";
  const data: Record<string, string> = {
    baseId: input.baseId,
    base: base.name,
  };
  if (person && receiver) {
    data.name = person.displayName;
    data.userId = receiver;
  }
  if (!named) {
    if (group) data.group = group.displayName;
    // One of the four by its key, a made role by its name (ADR 0128).
    if ("role" in gift && gift.role !== null) {
      data.role = typeof gift.role === "string" ? gift.role : gift.role.name;
    } else if ("role" in gift) {
      data.scope = "tables";
    }
    if (gift.to === "people") data.count = String(gift.count);
    if (gift.to === "values") {
      data.attributes = gift.attributes;
      if (gift.reason) data.reason = gift.reason;
    }
    if (gift.to === "everyone") data.removed = gift.removed;
  }
  const kind = named ? ("owner_named" as const) : ("role_given" as const);
  const link = `${trimEndRun(deps.publicUrl, "/")}/b/${input.baseId}/settings`;
  const said = {
    gift,
    actor: actor?.displayName ?? "—",
    base: base.name,
    person: person?.displayName ?? "—",
    group: group?.displayName ?? "—",
    link,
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
      event: kind,
      bellKind: kind,
      actorId: input.actorId,
      baseId: input.baseId,
      data,
      link,
      mail: (voice) => roleGivenMail(voice, said),
    })),
  );
}

/**
 * Tells a person of the role they were given on a base, or on one of its
 * tables: it stood among their bases, and nothing said so. Not told of one
 * they gave themselves. A failure is logged, never thrown, as above.
 */
export async function tellOfTheirRole(
  deps: AccessNoticeDeps,
  input: {
    userId: string;
    actorId: string;
    baseId: string;
    tableId?: string;
    role: Given;
  },
): Promise<number> {
  if (input.userId === input.actorId) return 0;
  try {
    const [base, table, actor] = await Promise.all([
      deps.db
        .selectFrom("bases")
        .select("name")
        .where("id", "=", input.baseId)
        .executeTakeFirst(),
      input.tableId
        ? deps.db
            .selectFrom("dataTables")
            .select("name")
            .where("id", "=", input.tableId)
            .executeTakeFirst()
        : undefined,
      deps.db
        .selectFrom("users")
        .select("displayName")
        .where("id", "=", input.actorId)
        .executeTakeFirst(),
    ]);
    if (!base || (input.tableId && !table)) return 0;
    const role = givenName(input.role);
    const at = `${trimEndRun(deps.publicUrl, "/")}/b/${input.baseId}`;
    const link = input.tableId ? `${at}/t/${input.tableId}` : at;
    return await deliverPersonNotices(
      {
        db: deps.db,
        bus: deps.bus,
        smtp: deps.smtp,
        webOrigin: deps.publicUrl,
        log: deps.log,
        keys: deps.keys,
      },
      [
        {
          userId: input.userId,
          event: "role_given",
          bellKind: "role_given",
          actorId: input.actorId,
          baseId: input.baseId,
          ...(input.tableId ? { tableId: input.tableId } : {}),
          data: {
            mine: "true",
            baseId: input.baseId,
            base: base.name,
            role,
            ...(table ? { table: table.name } : {}),
          },
          link,
          mail: (voice) =>
            yourRoleMail(voice, {
              actor: actor?.displayName ?? "—",
              base: base.name,
              table: table?.name,
              role,
              link,
            }),
        },
      ],
    );
  } catch (error) {
    deps.log(error, "role notice failed");
    return 0;
  }
}
