import {
  type Binding,
  effectiveTableRole,
  roleGrants,
  type RowEvent,
  ceilingOf,
  ownValue,
  tableRules,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql as sqlTag } from "kysely";
import type { KeyRing } from "./auth/key-ring.js";
import {
  deliverPersonNotices,
  type BellKind,
  type DeliverDeps,
} from "./notify/deliver-person.js";
import type { Publisher } from "./realtime/bus.js";
import { liveBase, liveColumn, liveTable } from "./data/live.js";
import { readerEngine } from "./data/acl.js";
import { attributionsOf } from "./data/attributions.js";
import { rowAddress } from "./data/row-address.js";
import { hiddenInPast, rowsInScope } from "./data/rows.js";
import { exactInstant, lastCursor, type TrailCursor } from "./trail-cursor.js";
import { loadBindings } from "./auth/access.js";
import type { SmtpConfig } from "./mail.js";

export type NotificationKind = BellKind;

export type NotificationInput = {
  userId: string;
  kind: NotificationKind;
  actorId?: string | null;
  tableId?: string | null;
  rowId?: string | null;
  commentId?: string | null;
  /** The field it tells of, by name: nobody it is hidden from is told. */
  field?: string;
  data?: Record<string, string>;
};

export type NotifyDeps = {
  db: Database;
  bus: Publisher;
  smtp: SmtpConfig;
  webOrigin: string;
  log: (error: unknown, message: string) => void;
  keys?: KeyRing;
};

const READ_RETENTION_DAYS = ceilingOf("retention.notifications_read_days");
const UNREAD_RETENTION_DAYS = ceilingOf("retention.notifications_unread_days");

/** What each of `userIds` who still reads the table holds. */
async function readingTable(
  db: Database,
  table: { id: string; baseId: string },
  userIds: readonly string[],
): Promise<Map<string, Binding[]>> {
  if (userIds.length === 0) return new Map();
  const held = await attributionsOf(db, [...new Set(userIds)]);
  return new Map(
    [...held].filter(([, bindings]) =>
      roleGrants(
        effectiveTableRole(bindings, table.id, table.baseId),
        "rows.read",
      ),
    ),
  );
}

/** Who among `userIds` can still read the table: nobody is told about rows they cannot see. */
export async function readersOf(
  db: Database,
  table: { id: string; baseId: string },
  userIds: readonly string[],
): Promise<Set<string>> {
  return new Set((await readingTable(db, table, userIds)).keys());
}

/**
 * What reaches someone for what was done on a row, and says so: nothing of
 * a row, or of a field, their rules keep from them. The others are said to
 * whoever a person chose to tell.
 */
const OF_A_ROW: ReadonlySet<NotificationKind> = new Set([
  "assigned",
  "mention",
  "reply",
  "proposal",
  "row_changed",
]);

/** Those of a table's notices whose person reads what they are about. */
async function readBy(
  db: Database,
  table: { id: string; baseId: string },
  items: readonly NotificationInput[],
): Promise<NotificationInput[]> {
  const readers = await readingTable(
    db,
    table,
    items.map((item) => item.userId),
  );
  const told: NotificationInput[] = [];
  for (const item of items) {
    const bindings = readers.get(item.userId);
    if (!bindings) continue;
    if (
      item.rowId &&
      OF_A_ROW.has(item.kind) &&
      tableRules(bindings, table.id, table.baseId)
    ) {
      const reader = { userId: item.userId, bindings };
      const { engine } = await readerEngine(db, table.id, reader);
      const read = await rowsInScope(db, engine, [item.rowId], "rows.read");
      if (read.length === 0) continue;
      if (
        item.field !== undefined &&
        (await hiddenInPast(db, engine, item.rowId))(item.field)
      ) {
        continue;
      }
    }
    told.push(item);
  }
  return told;
}

/**
 * Where a notice's mail leads: its row, opened on its proposals for a
 * proposal made or answered (the panel showed its comments, and the change
 * under every field); a failed automation's own page; the table otherwise.
 */
export function noticeLink(
  origin: string,
  table: { id: string; baseId: string },
  item: Pick<NotificationInput, "kind" | "rowId" | "data">,
): string {
  const automation =
    item.kind === "automation_failed" ? item.data?.automationId : undefined;
  if (item.rowId && !automation) {
    return rowAddress(
      origin,
      table,
      item.rowId,
      item.kind === "proposal" ? "proposals" : undefined,
    );
  }
  return `${origin}/b/${table.baseId}/t/${table.id}${
    automation ? `/automations/${automation}` : ""
  }`;
}

/**
 * Stores notifications, tells each recipient's open tabs, and emails those
 * who asked for it. Nobody is notified of their own action, and a row
 * notification only reaches people who read the table, and that row where
 * a rule leaves them some (`readBy`). Preferences and mutes are applied in
 * deliverPersonNotices (ADR 0123).
 */
export async function notify(
  deps: NotifyDeps,
  items: readonly NotificationInput[],
): Promise<number> {
  const wanted = items.filter(
    (item) => !item.actorId || item.actorId !== item.userId,
  );
  if (wanted.length === 0) return 0;
  const tableIds = [
    ...new Set(wanted.flatMap((item) => (item.tableId ? [item.tableId] : []))),
  ];
  const tableRows = tableIds.length
    ? await deps.db
        .selectFrom("dataTables")
        .select(["id", "baseId", "name"])
        .where("id", "in", tableIds)
        .where(liveTable())
        .execute()
    : [];
  const byId = new Map(tableRows.map((table) => [table.id, table]));
  const read = wanted.filter((item) => !item.tableId);
  for (const table of tableRows) {
    const forTable = wanted.filter((item) => item.tableId === table.id);
    read.push(...(await readBy(deps.db, table, forTable)));
  }
  // Once for one thing done, whatever told it: chosen after those kept
  // from them, which would take the place of one they may read.
  const seen = new Set<string>();
  const allowed = read.filter((item) => {
    const key = `${item.userId}:${item.kind}:${item.rowId ?? ""}:${item.commentId ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (allowed.length === 0) return 0;

  const deliverDeps: DeliverDeps = deps;
  return deliverPersonNotices(
    deliverDeps,
    allowed.map((item) => {
      const table = item.tableId ? byId.get(item.tableId) : undefined;
      const link = table && noticeLink(deps.webOrigin, table, item);
      return {
        userId: item.userId,
        event: item.kind,
        bellKind: item.kind,
        actorId: item.actorId,
        tableId: item.tableId,
        baseId: table?.baseId ?? null,
        rowId: item.rowId,
        commentId: item.commentId,
        data: {
          ...(item.data ?? {}),
          ...(table ? { table: table.name } : {}),
        },
        link: link || undefined,
      };
    }),
  );
}

/**
 * What a person's notifications are about, and how many of each they have
 * not read: one line a table, and one for those about no table. A table
 * counts while its person reads it and it is outside the trash, with its
 * base; the others are left out, of the list and of the count alike. Only
 * the tables the notifications name are looked at, never all the person
 * holds.
 */
async function keptNotifications(
  db: Database,
  userId: string,
): Promise<{ leftOut: string[]; unread: number }> {
  const groups = await db
    .selectFrom(
      db
        .selectFrom("notifications")
        .select([
          "tableId",
          sqlTag<number>`(count(*) filter (where read_at is null))::int`.as(
            "unread",
          ),
        ])
        .where("userId", "=", userId)
        .groupBy("tableId")
        .as("g"),
    )
    .leftJoin("dataTables as t", "t.id", "g.tableId")
    .leftJoin("bases as b", "b.id", "t.baseId")
    .select([
      "g.tableId",
      "g.unread",
      "t.baseId",
      sqlTag<boolean | null>`${liveTable("t")} and ${liveBase("b")}`.as("live"),
    ])
    .execute();
  const bindings = groups.some((group) => group.tableId !== null)
    ? await loadBindings(db, userId)
    : [];
  const leftOut: string[] = [];
  let unread = 0;
  for (const group of groups) {
    const kept =
      group.tableId === null ||
      (group.live === true &&
        roleGrants(
          effectiveTableRole(
            bindings,
            group.tableId,
            group.baseId ?? undefined,
          ),
          "rows.read",
        ));
    if (kept) unread += group.unread;
    else if (group.tableId !== null) leftOut.push(group.tableId);
  }
  return { leftOut, unread };
}

/**
 * A page of a person's notifications, the latest first, and how many they
 * have not read. Both leave out those about a table the person no longer
 * reads or that is in the trash: the count is of what the list shows, and
 * a notification left out takes no place in it. `next` reads the page
 * before, null once there is none.
 */
export async function listNotifications(
  db: Database,
  userId: string,
  options: { limit: number; unreadOnly: boolean; cursor?: TrailCursor },
) {
  const kept = await keptNotifications(db, userId);
  let query = db
    .selectFrom("notifications as n")
    .leftJoin("users as actor", "actor.id", "n.actorId")
    .leftJoin("dataTables as t", "t.id", "n.tableId")
    .select([
      "n.id",
      "n.kind",
      "n.tableId",
      "n.rowId",
      "n.commentId",
      "n.data",
      "n.createdAt",
      exactInstant("n.createdAt").as("occurredExact"),
      "n.readAt",
      "actor.displayName as actorName",
      "t.name as tableName",
      "t.baseId",
    ])
    .where("n.userId", "=", userId);
  // Most often nothing is left out, and the statement is the plain one
  // its index answers from the newest down.
  if (kept.leftOut.length > 0) {
    query = query.where((eb) =>
      eb.or([
        eb("n.tableId", "is", null),
        eb("n.tableId", "not in", kept.leftOut),
      ]),
    );
  }
  if (options.unreadOnly) query = query.where("n.readAt", "is", null);
  if (options.cursor) {
    const { at, id } = options.cursor;
    query = query.where(
      sqlTag<boolean>`(n.created_at, n.id) < (${at}::timestamptz, ${id}::uuid)`,
    );
  }
  // One more than asked, to know whether an earlier one exists.
  const rows = await query
    .orderBy("n.createdAt", "desc")
    .orderBy("n.id", "desc")
    .limit(options.limit + 1)
    .execute();
  const page = rows.slice(0, options.limit);
  return {
    notifications: page.map((row) => ({
      id: row.id,
      kind: row.kind,
      tableId: row.tableId,
      rowId: row.rowId,
      commentId: row.commentId,
      data: row.data,
      createdAt: row.createdAt.toISOString(),
      read: row.readAt !== null,
      actorName: row.actorName,
      tableName: row.tableName,
      baseId: row.baseId,
    })),
    unread: kept.unread,
    next: rows.length > page.length ? lastCursor(page) : null,
  };
}

/** Marks some, or with no ids all, of the user's notifications as read. */
export async function markRead(
  db: Database,
  userId: string,
  ids?: readonly string[],
): Promise<void> {
  if (ids?.length === 0) return;
  let query = db
    .updateTable("notifications")
    .set({ readAt: new Date() })
    .where("userId", "=", userId)
    .where("readAt", "is", null);
  if (ids) query = query.where("id", "in", [...ids]);
  await query.execute();
}

/** Read notifications go after 90 days, unread ones after 180. */
export async function purgeNotifications(db: Database): Promise<void> {
  const day = 24 * 60 * 60 * 1000;
  await db
    .deleteFrom("notifications")
    .where((eb) =>
      eb.or([
        eb("readAt", "<", new Date(Date.now() - READ_RETENTION_DAYS * day)),
        eb(
          "createdAt",
          "<",
          new Date(Date.now() - UNREAD_RETENTION_DAYS * day),
        ),
      ]),
    )
    .execute();
  await db
    .deleteFrom("notificationDigestItems")
    .where("createdAt", "<", new Date(Date.now() - UNREAD_RETENTION_DAYS * day))
    .execute();
}

/** Ids added to a people list: `after` minus `before`. */
export function addedPeople(before: unknown, after: unknown): string[] {
  const list = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  const old = new Set(list(before));
  return [...new Set(list(after))].filter((id) => !old.has(id));
}

/**
 * Whether a user field tells people newly put in it. Omitted / true keeps
 * today's behaviour; only an explicit `notify: false` turns it off.
 */
export function assignmentNotifies(config: unknown): boolean {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return true;
  }
  return (config as { notify?: unknown }).notify !== false;
}

/**
 * Notifies people newly put in a user field. The event's audit entry
 * tells what the field held before and after the change.
 */
export async function handleAssignments(
  deps: NotifyDeps,
  event: RowEvent,
): Promise<void> {
  if (!event.rowId || (event.event !== "insert" && event.event !== "update"))
    return;
  const userColumns = await deps.db
    .selectFrom("dataColumns")
    .select(["name", "label", "fieldType", "config"])
    .where("tableId", "=", event.tableId)
    .where("fieldType", "=", "user")
    .where(liveColumn())
    .execute();
  const watched = userColumns.filter((column) => {
    if (!assignmentNotifies(column.config)) return false;
    return (
      event.event === "insert" ||
      !event.columns ||
      event.columns.includes(column.name)
    );
  });
  if (watched.length === 0) return;
  let entry = deps.db
    .selectFrom("auditEvents")
    .select(["userId", "oldValue", "newValue"])
    .where("tableId", "=", event.tableId)
    .where("recordId", "=", event.rowId)
    .where("action", "in", ["insert", "update"]);
  // The entry the event comes from; the latest one for older events.
  if (event.auditId) entry = entry.where("id", "=", event.auditId);
  const last = await entry
    .orderBy("occurredAt", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!last) return;
  const before = (last.oldValue ?? {}) as Record<string, unknown>;
  const after = (last.newValue ?? {}) as Record<string, unknown>;
  const items: NotificationInput[] = watched.flatMap((column) =>
    addedPeople(
      ownValue(before, column.name),
      ownValue(after, column.name),
    ).map((userId) => ({
      userId,
      kind: "assigned" as const,
      actorId: event.actorId ?? last.userId,
      tableId: event.tableId,
      rowId: event.rowId,
      field: column.name,
      data: { column: column.label },
    })),
  );
  await notify(deps, items);
}

/**
 * Notifications for a new or edited comment: people newly mentioned, and
 * everyone who speaks in the thread it answers, told whether they began it.
 */
export function commentNotifications(input: {
  tableId: string;
  rowId: string;
  commentId: string;
  authorId: string;
  mentioned: readonly string[];
  alreadyMentioned?: readonly string[];
  thread?: ReadonlyArray<{ userId: string; began: boolean }>;
}): NotificationInput[] {
  const about = {
    actorId: input.authorId,
    tableId: input.tableId,
    rowId: input.rowId,
    commentId: input.commentId,
  };
  const fresh = input.mentioned.filter(
    (id) => !input.alreadyMentioned?.includes(id),
  );
  return [
    ...fresh.map((userId) => ({ ...about, userId, kind: "mention" as const })),
    ...(input.thread ?? [])
      .filter((person) => !fresh.includes(person.userId))
      .map(({ userId, began }) => ({
        ...about,
        userId,
        kind: "reply" as const,
        ...(began ? {} : { data: { thread: "joined" } }),
      })),
  ];
}
