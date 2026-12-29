/**
 * What reaches a person (ADR 0131): every attribution given to them or to
 * one of their groups, on a base or a table, that has not ended. A group's
 * attribution is one row; who is in the group is read when it is asked.
 */
import {
  AppError,
  type Binding,
  type FilterGroup,
  type Given,
  filterAttributes,
  normalizeViewConfig,
  type Permission,
  resolveAttributes,
  type Role,
  ROLES,
  roleGrants,
  ruleOfView,
  throughViews,
  viewFilter,
  type ViewReach,
} from "@tableurdb/core";
import type { Database, ViewType } from "@tableurdb/db";
import { sql, type ExpressionBuilder } from "kysely";
import { liveView } from "./live.js";
import { bindingsFrom, MADE_COLUMNS } from "./made-roles.js";

/** What a read of attributions selects as `a`, beside `MADE_COLUMNS`. */
const ATTRIBUTION_COLUMNS = [
  "a.scope",
  "a.scopeId",
  "a.rowFilter",
  "a.fieldAccess",
  "a.viewIds",
] as const;

/** An attribution that gives something now: none past its end. */
export function liveAttribution(
  eb: ExpressionBuilder<{ a: { endsAt: Date | null } }, "a">,
) {
  return eb.or([
    eb("a.endsAt", "is", null),
    eb("a.endsAt", ">", sql<Date>`now()`),
  ]);
}

/**
 * The end of a role changed where it is (ADR 0146): kept while it is to
 * come. One that has passed is not the end of the role given again before
 * the purge, and an owner's role has none.
 */
export function endOfChanged(role: Given) {
  return role === "owner"
    ? null
    : sql<Date | null>`case when attributions.ends_at > now() then attributions.ends_at end`;
}

/**
 * The role an attribution gives whoever holds it. A program owns no base
 * (ADR 0269), and a group that owns one may count it among its own: it
 * holds there what comes next.
 */
const HELD_ROLE = sql<Role | null>`case
  when a.role = 'owner' and a.group_id is not null and exists (
    select 1 from users u where u.id = gm.user_id and u.program
  ) then 'editor' else a.role end`.as("role");

/** For each person, what reaches them now, their groups' included. */
export async function attributionsOf(
  db: Pick<Database, "selectFrom">,
  userIds: readonly string[],
): Promise<Map<string, Binding[]>> {
  const held = new Map<string, Binding[]>();
  if (userIds.length === 0) return held;
  const rows = await db
    .selectFrom("attributions as a")
    .leftJoin("groupMembers as gm", "gm.groupId", "a.groupId")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select([
      sql<string>`coalesce(a.user_id, gm.user_id)`.as("holder"),
      HELD_ROLE,
      ...ATTRIBUTION_COLUMNS,
      ...MADE_COLUMNS,
    ])
    .where((eb) =>
      eb.or([eb("a.userId", "in", userIds), eb("gm.userId", "in", userIds)]),
    )
    .where(liveAttribution)
    .execute();
  for (const row of rows) {
    held.set(row.holder, [
      ...(held.get(row.holder) ?? []),
      ...bindingsFrom([row]),
    ]);
  }
  return withAttributes(db, await withViews(db, held));
}

/**
 * Each attribution limited to some shared views, as one per view that
 * still stands (ADR 0211, `throughViews`): its rules then follow the views'
 * filters and hidden fields on every read and write. The views are read in
 * one query, and none when no attribution names a list.
 */
export async function withViews(
  db: Pick<Database, "selectFrom">,
  held: Map<string, Binding[]>,
): Promise<Map<string, Binding[]>> {
  const named = new Set(
    [...held.values()].flatMap((bindings) =>
      bindings.flatMap((binding) => [...(binding.views ?? [])]),
    ),
  );
  const limited = [...held.values()].some((bindings) =>
    bindings.some((binding) => binding.views != null),
  );
  if (!limited) return held;
  const views =
    named.size === 0
      ? []
      : await db
          .selectFrom("views")
          .select(["id", "tableId", "config", "viewType"])
          .where("id", "in", [...named])
          .where("ownerId", "is", null)
          .where(liveView())
          .execute();
  const reach = new Map(views.map((view) => [view.id, view]));
  for (const [userId, bindings] of held) {
    held.set(
      userId,
      bindings.flatMap((binding) =>
        throughViews(
          binding,
          (binding.views ?? []).flatMap((id) => {
            const view = reach.get(id);
            return view && view.tableId === binding.scopeId
              ? [reachOf(view)]
              : [];
          }),
        ),
      ),
    );
  }
  return held;
}

/**
 * What a shared view shows, as a rule: nothing when its settings no longer
 * read, nor a form, which takes rows and shows none (ADR 0215).
 */
function reachOf(view: { config: unknown; viewType: ViewType }): ViewReach {
  if (view.viewType === "form") return { filter: null, hiddenFields: [] };
  const config = normalizeViewConfig(view.config, view.viewType);
  if (config.unreadable?.hiddenFields !== undefined) {
    return { filter: null, hiddenFields: [] };
  }
  let filter: FilterGroup | null | undefined;
  try {
    filter = ruleOfView(viewFilter(config));
  } catch (error) {
    if (!(error instanceof AppError && error.code === "invalid_filter")) {
      throw error;
    }
    filter = null;
  }
  return { filter, hiddenFields: config.hiddenFields ?? [] };
}

/**
 * Each person's rules as they read them (ADR 0142): a condition naming an
 * attribute becomes one over that person's values, read in one query for
 * every person whose rules name one, and none for anyone else. One they
 * hold no value of keeps no row.
 */
async function withAttributes(
  db: Pick<Database, "selectFrom">,
  held: Map<string, Binding[]>,
): Promise<Map<string, Binding[]>> {
  const needed = new Map<string, Set<string>>();
  for (const [userId, bindings] of held) {
    for (const binding of bindings) {
      for (const rule of rulesOf(binding)) {
        for (const key of filterAttributes(rule)) {
          const keys = needed.get(userId) ?? new Set<string>();
          keys.add(key);
          needed.set(userId, keys);
        }
      }
    }
  }
  if (needed.size === 0) return held;
  const rows = await db
    .selectFrom("accountAttributes")
    .select(["userId", "key", "values"])
    .where("userId", "in", [...needed.keys()])
    .where("key", "in", [
      ...new Set([...needed.values()].flatMap((keys) => [...keys])),
    ])
    .execute();
  const values = new Map(
    rows.map((row) => [`${row.userId}\u0000${row.key}`, row.values]),
  );
  for (const userId of needed.keys()) {
    const valuesOf = (key: string) => values.get(`${userId}\u0000${key}`);
    held.set(
      userId,
      (held.get(userId) ?? []).map((binding) => ({
        ...binding,
        ...(binding.rows
          ? { rows: resolveAttributes(binding.rows, valuesOf) }
          : {}),
        ...(binding.fieldRows
          ? {
              fieldRows: Object.fromEntries(
                Object.entries(binding.fieldRows).map(([column, rule]) => [
                  column,
                  resolveAttributes(rule, valuesOf),
                ]),
              ),
            }
          : {}),
      })),
    );
  }
  return held;
}

/** The conditions an attribution holds: its rows', and its fields' own. */
function rulesOf(binding: Binding): FilterGroup[] {
  return [
    ...(binding.rows ? [binding.rows] : []),
    ...Object.values(binding.fieldRows ?? {}),
  ];
}

/** What reaches one person now, their groups' included. */
export async function attributionsOfOne(
  db: Pick<Database, "selectFrom">,
  userId: string,
): Promise<Binding[]> {
  return (await attributionsOf(db, [userId])).get(userId) ?? [];
}

/** Rows of `attributions as a` that reach someone: theirs, or a group's they are in. */
export function holderOf(
  eb: ExpressionBuilder<
    { a: { userId: string | null; groupId: string | null } },
    "a"
  >,
  userId: string,
) {
  return eb.or([
    eb("a.userId", "=", userId),
    eb(
      "a.groupId",
      "in",
      sql<string>`(select group_id from group_members where user_id = ${userId})`,
    ),
  ]);
}

/** Whether someone holds any role on the base itself, theirs or a group's. */
export async function holdsOnBase(
  db: Pick<Database, "selectFrom">,
  userId: string,
  baseId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("attributions as a")
    .select("a.id")
    .where((eb) => holderOf(eb, userId))
    .where("a.scope", "=", "base")
    .where("a.scopeId", "=", baseId)
    .where(liveAttribution)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Who holds a permission on a base, or on one of its tables, now: by a
 * role of their own or a group's, one of the four or a made role. Whom a
 * notice about the base is for, where `role = 'owner'` once stood.
 */
export async function holdersOf(
  db: Pick<Database, "selectFrom">,
  where: { baseId: string; tableId?: string },
  permission: Permission,
): Promise<string[]> {
  const packs = ROLES.filter((role) => roleGrants(role, permission));
  const rows = await db
    .selectFrom("attributions as a")
    .leftJoin("groupMembers as gm", "gm.groupId", "a.groupId")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select(sql<string | null>`coalesce(a.user_id, gm.user_id)`.as("userId"))
    .where((eb) =>
      eb.or([
        eb.and([
          eb("a.scope", "=", "base"),
          eb("a.scopeId", "=", where.baseId),
        ]),
        ...(where.tableId === undefined
          ? []
          : [
              eb.and([
                eb("a.scope", "=", "table"),
                eb("a.scopeId", "=", where.tableId),
              ]),
            ]),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb("a.role", "in", packs),
        sql<boolean>`m.permissions ? ${permission}`,
      ]),
    )
    .where(liveAttribution)
    .execute();
  return [
    ...new Set(
      rows.flatMap((row) => (row.userId === null ? [] : [row.userId])),
    ),
  ];
}

/** The roles on a base or one of its tables that have not ended. */
export function rolesInBase(db: Pick<Database, "selectFrom">, baseId: string) {
  return db
    .selectFrom("attributions as a")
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
    .where(liveAttribution);
}

/** Everyone who holds a role on a base or one of its tables, theirs or a group's. */
export async function reachersOf(
  db: Pick<Database, "selectFrom">,
  baseId: string,
): Promise<Set<string>> {
  const rows = await rolesInBase(db, baseId)
    .leftJoin("groupMembers as gm", "gm.groupId", "a.groupId")
    .select(sql<string | null>`coalesce(a.user_id, gm.user_id)`.as("userId"))
    .execute();
  return new Set(
    rows.flatMap((row) => (row.userId === null ? [] : [row.userId])),
  );
}

/** The groups that hold a role on a base or one of its tables. */
export async function groupsIn(
  db: Pick<Database, "selectFrom">,
  baseId: string,
): Promise<Set<string>> {
  const rows = await rolesInBase(db, baseId)
    .select("a.groupId")
    .where("a.groupId", "is not", null)
    .distinct()
    .execute();
  return new Set(
    rows.flatMap((row) => (row.groupId === null ? [] : [row.groupId])),
  );
}
