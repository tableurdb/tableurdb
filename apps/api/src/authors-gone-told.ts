/**
 * Tells whoever may take them over of the automations and webhooks that no
 * longer act for want of an author (ADR 0290). Their failure was told to the
 * author alone, who no longer reads it.
 */
import { actionsDone, automationsCalled, trimEndRun } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import {
  AUTHOR_NEEDS,
  type Made,
  type Place,
  reachOfEach,
} from "./authors-gone.js";
import { readsWhole, savingAsks, storedParts } from "./automations.js";
import { holdersOf } from "./data/attributions.js";
import { liveBase, liveTable } from "./data/live.js";
import {
  deliverPersonNotices,
  type DeliverDeps,
  type PersonNotice,
} from "./notify/deliver-person.js";
import { webhooksSeenBy } from "./webhooks.js";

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

/** Those that act again are told of anew, the day their author goes once more. */
async function forget(db: Database, items: readonly Standing[]): Promise<void> {
  for (const [made, ids] of idsOf(items)) {
    await db
      .updateTable(made)
      .set({ authorGoneToldAt: null })
      .where("id", "in", ids)
      .execute();
  }
}

/** Of these, all by one author, those that nobody has told of nor taken over meanwhile: told from now on. */
async function claim(
  tx: Database,
  items: readonly Standing[],
): Promise<ReadonlySet<string>> {
  const claimed = new Set<string>();
  for (const [made, ids] of idsOf(items)) {
    const rows = await tx
      .updateTable(made)
      .set({ authorGoneToldAt: new Date() })
      .where("id", "in", ids)
      .where("authorGoneToldAt", "is", null)
      .where("createdBy", "is not distinct from", items[0]?.authorId ?? null)
      .returning("id")
      .execute();
    for (const { id } of rows) claimed.add(id);
  }
  return claimed;
}

function idsOf(items: readonly Standing[]): Array<[Made, string[]]> {
  return (["automations", "webhooks"] as const).flatMap(
    (made): Array<[Made, string[]]> => {
      const ids = items.flatMap((item) =>
        item.made === made ? [item.id] : [],
      );
      return ids.length > 0 ? [[made, ids]] : [];
    },
  );
}

/** The people, and no program, who manage such things on the tables of these. */
async function managersOf(
  db: Database,
  items: readonly Standing[],
): Promise<string[]> {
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
  if (managers.size === 0) return [];
  const people = await db
    .selectFrom("users")
    .select("id")
    .where("id", "in", [...managers])
    .where("program", "=", false)
    .execute();
  return people.map(({ id }) => id);
}

/**
 * Who may take over which of them: whoever reads it whole, and holds what
 * saving it asks and what its author must hold for it to act. Nobody is told
 * of the others: they could not open them, or would be refused.
 */
async function takersOf(
  db: Database,
  items: readonly Standing[],
): Promise<Map<string, Standing[]>> {
  const managers = await managersOf(db, items);
  const holds = await reachOfEach(db, managers);
  const ids = new Map(idsOf(items));
  const parts = await storedParts(db, ids.get("automations") ?? []);
  const calledBy = new Map(
    items.map(({ id, tableId }) => [
      id,
      automationsCalled(actionsDone(parts.get(id)?.actions ?? []), tableId),
    ]),
  );
  // Saving one that calls another asks to read that one whole as well.
  const called = await storedParts(
    db,
    [...calledBy.values()].flat().map(({ automationId }) => automationId),
  );
  const hookIds = ids.get("webhooks") ?? [];
  const hooks = new Map(
    hookIds.length === 0
      ? []
      : (
          await db
            .selectFrom("webhooks")
            .select(["id", "filter", "watchColumns"])
            .where("id", "in", hookIds)
            .execute()
        ).map((hook) => [hook.id, hook] as const),
  );
  /** What each asks, on the tables of its base. */
  const asks = new Map(
    items.map((item) => {
      const { id, made, tableId } = item;
      const { actions = [] } = parts.get(id) ?? {};
      return [
        id,
        [
          ...[`${made}.manage` as const, ...AUTHOR_NEEDS[made]].map(
            (permission) => ({ tableId, permission }),
          ),
          ...(calledBy.get(id) ?? []).map((call) => ({
            tableId: call.tableId,
            permission: "automations.manage" as const,
          })),
          ...savingAsks(actions, tableId),
        ],
      ];
    }),
  );
  const takers = new Map<string, Standing[]>();
  for (const userId of managers) {
    const held = items.filter((item) =>
      asks
        .get(item.id)
        ?.every(({ tableId, permission }) =>
          holds(userId, [permission], { tableId, baseId: item.baseId }),
        ),
    );
    if (held.length === 0) continue;
    const whole = await readsWhole(db, userId, [
      ...parts.values(),
      ...called.values(),
    ]);
    const readsAll = (id: string) =>
      [
        parts.get(id),
        ...(calledBy.get(id) ?? []).map((call) =>
          called.get(call.automationId),
        ),
      ].every((automation) => !automation || whole(automation));
    const seen = new Map<string, Awaited<ReturnType<typeof webhooksSeenBy>>>();
    for (const { made, tableId } of held) {
      if (made === "automations" || seen.has(tableId)) continue;
      seen.set(tableId, await webhooksSeenBy(db, userId, tableId));
    }
    const theirs = held.filter(({ id, tableId }) => {
      const hook = hooks.get(id);
      // One that no longer reads names nothing: it is shown to be set again.
      return readsAll(id) && (!hook || seen.get(tableId)?.(hook) === true);
    });
    if (theirs.length > 0) takers.set(userId, theirs);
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
  await forget(
    db,
    all.filter((item) => item.toldAt !== null && acts(item)),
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
    if (takers.size > 0) told += await tell(deps, takers);
  }
  return told;
}

/**
 * Tells each of them, once: what is told and that it was are written
 * together, or the next hour tells it.
 */
async function tell(
  deps: DeliverDeps,
  takers: ReadonlyMap<string, readonly Standing[]>,
): Promise<number> {
  const heard: Array<[channel: string, message: string]> = [];
  const told = await deps.db.transaction().execute(async (tx) => {
    const claimed = await claim(tx, [...new Set([...takers.values()].flat())]);
    const notices = [...takers].flatMap(([userId, items]): PersonNotice[] => {
      const theirs = items.filter(({ id }) => claimed.has(id));
      if (theirs.length === 0) return [];
      return [
        {
          userId,
          event: "author_gone",
          bellKind: "author_gone",
          ...noticeOf(theirs, deps.webOrigin),
        },
      ];
    });
    // Their screens read the notice once it is there to be read.
    const bus = {
      publish: (...said: [channel: string, message: string]) =>
        Promise.resolve(heard.push(said)),
    };
    return deliverPersonNotices({ ...deps, db: tx, bus }, notices);
  });
  for (const said of heard) {
    try {
      await deps.bus.publish(...said);
    } catch (error) {
      deps.log(error, "notification publish failed");
    }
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
      // By their account too: erased, it takes their name out of the notice,
      // whatever they were called by then (`unnameNotices`).
      ...(first.author === null
        ? {}
        : { name: first.author, userId: first.authorId ?? "" }),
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
