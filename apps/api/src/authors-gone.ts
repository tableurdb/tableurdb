/**
 * Automations and webhooks whose author is gone (ADR 0290). Each acts with
 * the rights of whoever made it, and does nothing once that person's account
 * is switched off or erased, or their role on the table is taken away. Their
 * failure was told to them alone, who no longer read it: it is said to
 * whoever may take over what they made, in the lists and by a notice.
 */
import {
  effectiveTableRole,
  type Permission,
  roleGrantsAll,
  trimEndRun,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { attributionsOf, holdersOf } from "./data/attributions.js";
import { liveBase, liveTable } from "./data/live.js";
import {
  deliverPersonNotices,
  type DeliverDeps,
  type PersonNotice,
} from "./notify/deliver-person.js";

/** What its author must be allowed on the table for each to act at all. */
export const AUTHOR_NEEDS = {
  automations: ["rows.write"],
  webhooks: ["rows.read", "data.export"],
} as const satisfies Record<string, readonly Permission[]>;

/** What acts as whoever made it. */
type Made = keyof typeof AUTHOR_NEEDS;

type Place = { tableId: string; baseId: string };

/**
 * What each of these people holds on a table, asked of all at once: nothing
 * for whoever is nobody any more, or whose account is switched off, as
 * `reachOf` answers.
 */
async function reachOfEach(
  db: Database,
  userIds: ReadonlyArray<string | null>,
): Promise<
  (userId: string | null, asked: readonly Permission[], on: Place) => boolean
> {
  const ids = [...new Set(userIds.filter((id) => id !== null))];
  const active =
    ids.length === 0
      ? []
      : await db
          .selectFrom("users")
          .select("id")
          .where("id", "in", ids)
          .where("disabledAt", "is", null)
          .execute();
  const held = await attributionsOf(
    db,
    active.map(({ id }) => id),
  );
  return (userId, asked, { tableId, baseId }) =>
    userId !== null &&
    roleGrantsAll(
      effectiveTableRole(held.get(userId) ?? [], tableId, baseId),
      asked,
    );
}

/** For a table's list, whether what each of these people made there still acts. */
export async function authorsGoneOn(
  db: Database,
  tableId: string,
  made: Made,
  authorIds: ReadonlyArray<string | null>,
): Promise<(authorId: string | null) => boolean> {
  if (authorIds.length === 0) return () => false;
  const table = await db
    .selectFrom("dataTables")
    .select("baseId")
    .where("id", "=", tableId)
    .executeTakeFirst();
  if (!table) return () => false;
  const holds = await reachOfEach(db, authorIds);
  return (authorId) =>
    !holds(authorId, AUTHOR_NEEDS[made], { tableId, baseId: table.baseId });
}

/** One that is switched on, its author, and when their absence was told. */
type Standing = Place & {
  id: string;
  made: Made;
  table: string;
  base: string;
  authorId: string | null;
  author: string | null;
  toldAt: Date | null;
};

/** Every automation and webhook switched on, on a table outside the trash. */
async function standing(db: Database): Promise<Standing[]> {
  const placed = db
    .selectFrom("dataTables as t")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .select(["t.baseId", "t.name as table", "b.name as base"])
    .where(liveTable("t"))
    .where(liveBase("b"))
    .orderBy("t.name");
  const automations = await placed
    .innerJoin("automations as m", "m.tableId", "t.id")
    .leftJoin("users as u", "u.id", "m.createdBy")
    .select([
      "m.id",
      "m.tableId",
      "m.createdBy as authorId",
      "u.displayName as author",
      "m.authorGoneToldAt as toldAt",
    ])
    .where("m.enabled", "=", true)
    .execute();
  const webhooks = await placed
    .innerJoin("webhooks as m", "m.tableId", "t.id")
    .leftJoin("users as u", "u.id", "m.createdBy")
    .select([
      "m.id",
      "m.tableId",
      "m.createdBy as authorId",
      "u.displayName as author",
      "m.authorGoneToldAt as toldAt",
    ])
    .where("m.active", "=", true)
    .execute();
  return [
    ...automations.map((row) => ({ ...row, made: "automations" as const })),
    ...webhooks.map((row) => ({ ...row, made: "webhooks" as const })),
  ];
}

/** Notes when it was told that these have no author, or that they have one again. */
async function note(
  db: Database,
  items: readonly Standing[],
  toldAt: Date | null,
): Promise<void> {
  for (const made of ["automations", "webhooks"] as const) {
    const ids = items.filter((item) => item.made === made).map(({ id }) => id);
    if (ids.length === 0) continue;
    await db
      .updateTable(made)
      .set({ authorGoneToldAt: toldAt })
      .where("id", "in", ids)
      .execute();
  }
}

/**
 * Who may take over which of them: whoever manages such things on the table,
 * and holds there what its author must. Nobody is told of the others.
 */
async function takersOf(
  db: Database,
  items: readonly Standing[],
): Promise<Map<string, Standing[]>> {
  const managers = new Set<string>();
  const asked = new Set<string>();
  for (const { baseId, tableId, made } of items) {
    const key = `${made} ${tableId}`;
    if (asked.has(key)) continue;
    asked.add(key);
    const where = { baseId, tableId };
    for (const id of await holdersOf(db, where, `${made}.manage`)) {
      managers.add(id);
    }
  }
  const holds = await reachOfEach(db, [...managers]);
  const takers = new Map<string, Standing[]>();
  for (const id of managers) {
    const theirs = items.filter((item) =>
      holds(id, [`${item.made}.manage`, ...AUTHOR_NEEDS[item.made]], item),
    );
    if (theirs.length > 0) takers.set(id, theirs);
  }
  return takers;
}

/**
 * Tells whoever may take it over of what no longer acts for want of an
 * author: one notice a base for each author, once, until somebody has taken
 * it over or the author is back. What nobody may take over is asked about
 * again an hour later: someone may have been given the base meanwhile.
 */
export async function tellAuthorsGone(deps: DeliverDeps): Promise<number> {
  const { db } = deps;
  const all = await standing(db);
  const holds = await reachOfEach(
    db,
    all.map(({ authorId }) => authorId),
  );
  const acts = (item: Standing) =>
    holds(item.authorId, AUTHOR_NEEDS[item.made], item);
  await note(
    db,
    all.filter((item) => item.toldAt !== null && acts(item)),
    null,
  );
  // One for each author of a base, whoever was erased counting as one.
  const groups = new Map<string, Standing[]>();
  for (const item of all) {
    if (item.toldAt !== null || acts(item)) continue;
    const key = `${item.baseId} ${item.authorId ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  let told = 0;
  for (const items of groups.values()) {
    const takers = await takersOf(db, items);
    const covered = new Set([...takers.values()].flat());
    if (covered.size === 0) continue;
    await note(db, [...covered], new Date());
    told += await deliverPersonNotices(
      deps,
      [...takers].map(([userId, theirs]) => ({
        userId,
        event: "author_gone",
        bellKind: "author_gone",
        ...noticeOf(theirs, deps.webOrigin),
      })),
    );
  }
  return told;
}

/** How many tables a notice names before it says how many others there are. */
const TABLES_NAMED = 3;

/** What one person is told, and where it leads: to the first of them. */
function noticeOf(
  items: readonly Standing[],
  origin: string,
): Pick<PersonNotice, "baseId" | "data" | "link"> {
  const [first] = items;
  if (!first) throw new Error("a notice of nothing");
  const count = (made: Made) =>
    String(items.filter((item) => item.made === made).length);
  const tables = [...new Set(items.map(({ table }) => table))];
  return {
    baseId: first.baseId,
    data: {
      baseId: first.baseId,
      base: first.base,
      at: first.tableId,
      of: first.made,
      automations: count("automations"),
      webhooks: count("webhooks"),
      tables: tables.slice(0, TABLES_NAMED).join(", "),
      more: String(Math.max(0, tables.length - TABLES_NAMED)),
      ...(first.author === null ? {} : { name: first.author }),
    },
    link: linkTo(origin, first),
  };
}

/** An automation in its table, a webhook in the base's settings. */
function linkTo(origin: string, { baseId, tableId, made }: Standing): string {
  const base = `${trimEndRun(origin, "/")}/b/${baseId}`;
  return made === "automations"
    ? `${base}/t/${tableId}/automations`
    : `${base}/settings#webhooks-${tableId}`;
}
