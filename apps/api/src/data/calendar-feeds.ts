/**
 * Private calendar feeds: the rows of a calendar view as an iCalendar
 * document a calendar application subscribes to. The address holds a
 * secret token, for one person and one view; only its SHA-256 is kept.
 * The feed reads what that person may read, under their field and row
 * rules, and stops when they lose access, the view goes, or they revoke
 * or renew the address.
 */
import { drawnColumns, settingsToRead } from "./views.js";
import { randomBytes } from "node:crypto";
import { accessEnd, hashSecret, liveAccess } from "../auth/delegated.js";
import { resolveLocale } from "../mail-i18n.js";
import { messageStyle, messageValues } from "../message-values.js";
import { displayNames } from "../notify/deliver-person.js";
import { readGateSettings } from "../settings.js";
import {
  AppError,
  andFilters,
  type Binding,
  buildICalendar,
  type CalendarEvent,
  type CalendarMoment,
  dayInZone,
  plusDays,
  effectiveTableRole,
  endField,
  endLikeStart,
  fieldsHolding,
  isLocale,
  keysIn,
  normalizeViewConfig,
  ceilingOf,
  rowsAcross,
  startField,
  takingOut,
  ownValue,
} from "@tableurdb/core";
import { granted } from "../access/declaration.js";
import type { Database } from "@tableurdb/db";
import { reachOf } from "../auth/access.js";
import type { ReadBudget } from "../read-budget.js";
import { readerEngine } from "./acl.js";
import { withAudit } from "./audit-context.js";
import { liveBase } from "./live.js";
import { rowAddress } from "./row-address.js";
import { readPage, type RowRecord } from "./rows.js";
import { type ViewScope, viewScope } from "./stored-filter.js";

const TOKEN = /^tdbcal_[A-Za-z0-9_-]{43}$/;
/**
 * Events from six months ago to two years ahead, 3,000 at most: those of
 * today and after first, then as many of those before as are left to read.
 */
const PAST_DAYS = ceilingOf("feed.past_days");
const FUTURE_DAYS = ceilingOf("feed.future_days");
const PAGE = 1_000;
const PAGES = 3;

/** A view a person may subscribe to: a calendar, shared or theirs. */
async function feedView(db: Database, viewId: string, userId: string) {
  const view = await db
    .selectFrom("views as v")
    .innerJoin("dataTables as t", "t.id", "v.tableId")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .select([
      "v.id",
      "v.name",
      "v.viewType",
      "v.config",
      "v.ownerId",
      "v.tableId",
      "t.baseId",
      "t.name as tableName",
    ])
    .where("v.id", "=", viewId)
    .where("v.deletedAt", "is", null)
    .where("t.deletedAt", "is", null)
    // A base in the trash leaves its tables their own mark.
    .where(liveBase("b"))
    .executeTakeFirst();
  if (
    !view ||
    view.viewType !== "calendar" ||
    (view.ownerId !== null && view.ownerId !== userId)
  ) {
    return undefined;
  }
  // A feed is read without its owner: their roles now, none if disabled.
  const { bindings } = await reachOf(db, { author: userId });
  const role = effectiveTableRole(bindings, view.tableId, view.baseId);
  if (!granted(role, "data.export")) return undefined;
  return { ...view, bindings };
}

/** A view as a feed reads it: what its person may take out of its table. */
async function feedRead(
  db: Database,
  view: { tableId: string; config: unknown; bindings: Binding[] },
  userId: string,
) {
  const { engine } = await readerEngine(db, view.tableId, {
    userId,
    bindings: takingOut(view.bindings),
  });
  const config = settingsToRead(
    engine,
    normalizeViewConfig(view.config, "calendar"),
  );
  // The fields its person reads, as the calendar's own page has them.
  const columns = drawnColumns(
    engine,
    (name) => !engine.access?.hidden(engine.table.id, name),
  );
  return { engine, config, columns };
}

/**
 * The field that dates a feed's rows: the one its view names, else the one it
 * told last (`dayField`, `keepFeedDay`). Where that one is gone, or not its
 * person's to read any more, none is: another would tell what nobody chose to.
 * A new address begins with the one its calendar is drawn by.
 */
function feedDay(
  view: { config: unknown },
  { config, columns }: Awaited<ReturnType<typeof feedRead>>,
  feed?: { id: string; dayField: string | null },
) {
  if (!feed) return startField(config, columns);
  const { startColumn } = normalizeViewConfig(view.config, "calendar");
  const only = (kept: (field: { id: string; name: string }) => boolean) =>
    startField({}, columns.filter(kept));
  const { dayField } = feed;
  if (dayField === null) {
    // One of before it was kept began with a field its table had by then: an
    // identifier says when what it names was made.
    return only(({ id, name }) =>
      startColumn === undefined ? id < feed.id : name === startColumn,
    );
  }
  return (
    only(({ name }) => name === startColumn) ??
    only(({ id }) => id === dayField)
  );
}

/** Whether the person has a feed of the view, and since when. */
export async function calendarFeedOf(
  db: Database,
  userId: string,
  viewId: string,
): Promise<{ createdAt: Date; lastUsedAt: Date | null } | null> {
  if (!(await feedView(db, viewId, userId))) throw new AppError("invalid_view");
  const row = await db
    .selectFrom("delegatedAccesses")
    .select(["createdAt", "lastUsedAt"])
    .where("kind", "=", "feed")
    .where("viewId", "=", viewId)
    .where("authorId", "=", userId)
    .where("revokedAt", "is", null)
    .executeTakeFirst();
  return row ?? null;
}

/** A new address for the person's feed of the view; the old one stops. */
export async function renewCalendarFeed(
  db: Database,
  userId: string,
  viewId: string,
): Promise<string> {
  const view = await feedView(db, viewId, userId);
  if (!view) throw new AppError("invalid_view");
  const token = `tdbcal_${randomBytes(32).toString("base64url")}`;
  // A feed lives as long as the instance lets an access live (ADR 0131).
  const endsAt = accessEnd(undefined, await readGateSettings(db));
  // The day it keeps, whichever field comes first in the table later.
  const day = feedDay(view, await feedRead(db, view, userId));
  const dayField = day?.id ?? null;
  await withAudit(
    db,
    { userId, tableId: view.tableId, source: "web" },
    async (tx) => {
      // The person's live feed of the view takes the new secret; with none,
      // one is made.
      const renewed = await tx
        .updateTable("delegatedAccesses")
        .set({
          secretHash: hashSecret(token),
          createdAt: new Date(),
          endsAt,
          lastUsedAt: null,
          dayField,
        })
        .where("kind", "=", "feed")
        .where("viewId", "=", viewId)
        .where("authorId", "=", userId)
        .where("revokedAt", "is", null)
        .returning("id")
        .executeTakeFirst();
      if (renewed) return;
      await tx
        .insertInto("delegatedAccesses")
        .values({
          kind: "feed",
          name: "",
          viewId,
          authorId: userId,
          secretHash: hashSecret(token),
          endsAt,
          dayField,
        })
        .execute();
    },
  );
  return token;
}

export async function revokeCalendarFeed(
  db: Database,
  userId: string,
  viewId: string,
): Promise<void> {
  const view = await feedView(db, viewId, userId);
  await withAudit(
    db,
    { userId, tableId: view?.tableId, source: "web" },
    async (tx) => {
      await tx
        .updateTable("delegatedAccesses")
        .set({ revokedAt: new Date() })
        .where("kind", "=", "feed")
        .where("viewId", "=", viewId)
        .where("authorId", "=", userId)
        .where("revokedAt", "is", null)
        .execute();
    },
  );
}

/** A row's date or time as the feed writes it. */
function momentOf(value: unknown, kind: string): CalendarMoment | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  return kind === "date" ? { date: value.slice(0, 10) } : { instant: value };
}

/** What stands for a row that has no name: its number, as on the screen. */
function numberOf(row: RowRecord): string {
  const number = row.tableurdb_seq;
  return typeof number === "string" || typeof number === "number"
    ? `#${String(number)}`
    : row.id;
}

/**
 * The feed's document, or null when the token names no feed it may still
 * read: the response is then the same whatever the reason.
 */
export async function calendarFeedDocument(
  db: Database,
  token: string,
  publicUrl: string,
  now: Date = new Date(),
  budget?: ReadBudget,
): Promise<string | null> {
  if (!TOKEN.test(token)) return null;
  const feed = await db
    .selectFrom("delegatedAccesses as a")
    .innerJoin("users as u", "u.id", "a.authorId")
    .select([
      "a.id",
      "a.viewId",
      "a.authorId as userId",
      "a.lastUsedAt",
      "a.dayField",
      "u.locale",
    ])
    .where("a.kind", "=", "feed")
    .where("a.secretHash", "=", hashSecret(token))
    .where(liveAccess)
    .where("u.disabledAt", "is", null)
    .executeTakeFirst();
  if (!feed?.viewId) return null;
  const view = await feedView(db, feed.viewId, feed.userId);
  if (!view) return null;
  if (!feed.lastUsedAt || now.getTime() - feed.lastUsedAt.getTime() > 60_000) {
    await db
      .updateTable("delegatedAccesses")
      .set({ lastUsedAt: now })
      .where("id", "=", feed.id)
      .execute();
  }
  const read = await feedRead(db, view, feed.userId);
  const { engine, config, columns } = read;
  const start = feedDay(view, read, feed);
  if (!start) return null;
  if (feed.dayField === null) {
    await db
      .updateTable("delegatedAccesses")
      .set({ dayField: start.id })
      .where("id", "=", feed.id)
      .execute();
  }
  const end = endField(config, columns);
  // Named by the field its view chose, else the one that names the table's
  // rows. Where the one chosen is gone, by their numbers.
  const { titleColumn = engine.table.primaryColumn } = normalizeViewConfig(
    view.config,
    "calendar",
  );
  const title = columns.find(({ name }) => name === titleColumn)?.name;
  // Nobody's browser asks: the calendar's days are the instance's.
  const { defaultLocale, defaultTimeZone: timeZone } =
    await readGateSettings(db);
  // Counted from its midnight, not from now: a day may last 23 hours.
  const today = dayInZone(now, timeZone);
  const day = (offset: number) => plusDays(today, offset);
  // A filter that does not read as written keeps every event out: the
  // feed answers as one it may no longer read, its view's page says why.
  let kept: ViewScope;
  try {
    kept = viewScope(engine, { id: feed.viewId, config }, feed.userId);
  } catch (error) {
    if (error instanceof AppError && error.code === "invalid_filter") {
      return null;
    }
    throw error;
  }
  const fields = [
    ...new Set([
      start.name,
      ...(end ? [end.name] : []),
      ...(title ? [title] : []),
    ]),
  ];
  const rows = new Map<string, RowRecord>();
  let pages = PAGES;
  for (const { from, to, direction } of [
    { from: day(0), to: day(FUTURE_DAYS), direction: "asc" as const },
    { from: day(-PAST_DAYS), to: day(-1), direction: "desc" as const },
  ]) {
    const filter = andFilters(
      kept.filter,
      rowsAcross(start.name, end?.name, { from, to }),
    );
    for (let offset = 0; pages > 0; offset += PAGE) {
      pages -= 1;
      const read = await readPage(
        db,
        engine,
        {
          limit: PAGE,
          offset,
          sort: [{ column: start.name, direction }],
          fields,
          timeZone,
          ...kept,
          ...(filter ? { filter } : {}),
        },
        { total: false, budget },
      );
      for (const row of read.rows) rows.set(row.id, row);
      if (read.rows.length < PAGE) break;
    }
  }
  const people = await displayNames(
    db,
    title && fieldsHolding(engine, "people").has(title)
      ? [...rows.values()].flatMap((row) => keysIn(ownValue(row, title)))
      : [],
  );
  const style = messageStyle(
    resolveLocale(
      feed.locale && isLocale(feed.locale) ? feed.locale : null,
      defaultLocale,
    ),
    timeZone,
  );
  const host = new URL(publicUrl).hostname;
  const zones = {
    start: start.zone ?? timeZone,
    end: end?.zone ?? timeZone,
  };
  const events = [...rows.values()].flatMap((row): CalendarEvent[] => {
    const from = momentOf(ownValue(row, start.name), start.kind);
    if (!from) return [];
    const last = end && momentOf(ownValue(row, end.name), end.kind);
    const to = last && endLikeStart(from, last, zones);
    const named = title
      ? messageValues(engine, { [title]: ownValue(row, title) }, people, style)
      : {};
    return [
      {
        uid: `${row.id}.${view.tableId}@${host}`,
        summary: (title && ownValue(named, title)) || numberOf(row),
        start: from,
        ...(to ? { end: to } : {}),
        url: rowAddress(
          publicUrl,
          { id: view.tableId, baseId: view.baseId },
          row.id,
        ),
      },
    ];
  });
  return buildICalendar({
    name: `${view.name} — ${view.tableName}`,
    events,
    now,
  });
}
