/**
 * Resolves which channels a person gets for one event (ADR 0123): their
 * own row, else the instance default, else the catalogue's built-in
 * defaults, always with required channels kept.
 */
import {
  channelIsOptional,
  personEvent,
  PERSON_EVENT_CATALOG,
  PERSON_EVENTS,
  withNames,
  withRequiredChannels,
  type PersonChannel,
  type PersonChannelsChange,
  type PersonEvent,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { recordAuthEvent } from "../auth/auth-events.js";

const CHANNELS = new Set<PersonChannel>([
  "in_app",
  "email_immediate",
  "email_daily",
  "email_weekly",
]);

/** A stored list of channels, keeping only those the catalogue knows. */
function asChannels(value: unknown): PersonChannel[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is PersonChannel =>
      typeof item === "string" && CHANNELS.has(item as PersonChannel),
  );
}

/** Built-in or administrator defaults for every event. */
export async function readDefaultChannels(
  db: Database,
): Promise<Map<PersonEvent, PersonChannel[]>> {
  const rows = await db
    .selectFrom("notificationDefaults")
    .select(["event", "channels"])
    .execute();
  const byEvent = new Map(
    rows.map((row) => [row.event as PersonEvent, asChannels(row.channels)]),
  );
  const result = new Map<PersonEvent, PersonChannel[]>();
  for (const event of PERSON_EVENT_CATALOG) {
    const chosen = byEvent.get(event.id) ?? [...event.defaults];
    result.set(event.id, withRequiredChannels(event.id, chosen));
  }
  return result;
}

/**
 * Channels for one person and one event. A missing preference row means
 * the instance default.
 */
export async function channelsFor(
  db: Database,
  userId: string,
  event: PersonEvent,
  defaults?: Map<PersonEvent, PersonChannel[]>,
): Promise<PersonChannel[]> {
  const row = await db
    .selectFrom("notificationPreferences")
    .select("channels")
    .where("userId", "=", userId)
    .where("event", "=", event)
    .executeTakeFirst();
  if (row) return withRequiredChannels(event, asChannels(row.channels));
  const known = defaults ?? (await readDefaultChannels(db));
  return known.get(event) ?? withRequiredChannels(event, []);
}

/** The events a person is told of by this channel, as they now choose. */
export async function eventsToldBy(
  db: Database,
  userId: string,
  channel: PersonChannel,
  defaults: ReadonlyMap<PersonEvent, PersonChannel[]>,
): Promise<ReadonlySet<string>> {
  const rows = await db
    .selectFrom("notificationPreferences")
    .select(["event", "channels"])
    .where("userId", "=", userId)
    .execute();
  const own = new Map(rows.map((row) => [row.event, asChannels(row.channels)]));
  return new Set(
    PERSON_EVENTS.filter((event) =>
      withRequiredChannels(
        event,
        own.get(event) ?? defaults.get(event) ?? [],
      ).includes(channel),
    ),
  );
}

/**
 * Channels for many people and one event, in one round of reads.
 */
export async function channelsForMany(
  db: Database,
  userIds: readonly string[],
  event: PersonEvent,
): Promise<Map<string, PersonChannel[]>> {
  const result = new Map<string, PersonChannel[]>();
  if (userIds.length === 0) return result;
  const defaults = await readDefaultChannels(db);
  const fallback =
    defaults.get(event) ??
    withRequiredChannels(event, personEvent(event).defaults);
  const rows = await db
    .selectFrom("notificationPreferences")
    .select(["userId", "channels"])
    .where("userId", "in", [...userIds])
    .where("event", "=", event)
    .execute();
  const byUser = new Map(
    rows.map((row) => [
      row.userId,
      withRequiredChannels(event, asChannels(row.channels)),
    ]),
  );
  for (const userId of userIds) {
    result.set(userId, byUser.get(userId) ?? fallback);
  }
  return result;
}

/**
 * What these people muted of the tables and the bases these notices are
 * about: `<person>:t:<table>` for a table, `<person>:b:<base>` for a base
 * and all that is in it.
 */
export async function mutedKeys(
  db: Database,
  userIds: readonly string[],
  about: ReadonlyArray<{
    tableId?: string | null;
    baseId?: string | null;
  }>,
): Promise<Set<string>> {
  const named = (ids: ReadonlyArray<string | null | undefined>) =>
    [...new Set(ids)].filter((id) => typeof id === "string");
  const tableIds = named(about.map((notice) => notice.tableId));
  const baseIds = named(about.map((notice) => notice.baseId));
  if (userIds.length === 0 || (tableIds.length === 0 && baseIds.length === 0)) {
    return new Set();
  }
  const rows = await db
    .selectFrom("notificationMutes")
    .select(["userId", "baseId", "tableId"])
    .where("userId", "in", [...userIds])
    .where((eb) =>
      eb.or([
        ...(tableIds.length > 0 ? [eb("tableId", "in", tableIds)] : []),
        ...(baseIds.length > 0
          ? [eb.and([eb("baseId", "in", baseIds), eb("tableId", "is", null)])]
          : []),
      ]),
    )
    .execute();
  return new Set(
    rows.map((row) =>
      row.tableId
        ? `${row.userId}:t:${row.tableId}`
        : `${row.userId}:b:${row.baseId}`,
    ),
  );
}

/**
 * One change of these channels after another: what nobody chose yet has no row
 * to hold, and two who each change another channel both keep theirs.
 */
function inOrder(tx: Database, whose: string) {
  return sql`select pg_advisory_xact_lock(hashtext(${`notification_channels:${whose}`}))`.execute(
    tx,
  );
}

/** Saves one person's channels for one event, keeping required ones. */
export function savePreference(
  db: Database,
  userId: string,
  event: PersonEvent,
  change: PersonChannelsChange,
): Promise<PersonChannel[]> {
  return db.transaction().execute(async (tx) => {
    await inOrder(tx, userId);
    const current = await channelsFor(tx, userId, event);
    const kept = withRequiredChannels(event, withNames(current, change));
    await tx
      .insertInto("notificationPreferences")
      .values({ userId, event, channels: kept })
      .onConflict((conflict) =>
        conflict.columns(["userId", "event"]).doUpdateSet({
          channels: kept,
          updatedAt: new Date(),
        }),
      )
      .execute();
    return kept;
  });
}

/** Removes one channel from an event's preference (unsubscribe link). */
export async function removeChannel(
  db: Database,
  userId: string,
  event: PersonEvent,
  channel: PersonChannel,
): Promise<{ channels: PersonChannel[]; refused: boolean }> {
  if (!channelIsOptional(event, channel)) {
    return { channels: await channelsFor(db, userId, event), refused: true };
  }
  const kept = await savePreference(db, userId, event, { [channel]: null });
  return { channels: kept, refused: false };
}

/**
 * Removes one channel from every event that uses it and may lose it (a
 * digest's unsubscribe link). Required channels stay where they are.
 */
export async function removeChannelEverywhere(
  db: Database,
  userId: string,
  channel: PersonChannel,
): Promise<void> {
  for (const event of PERSON_EVENTS) {
    if (!channelIsOptional(event, channel)) continue;
    const current = await channelsFor(db, userId, event);
    if (!current.includes(channel)) continue;
    await savePreference(db, userId, event, { [channel]: null });
  }
}

/**
 * Administrator defaults for one event, on the sign-in trail as every
 * setting an administrator changes is.
 */
export async function saveDefault(
  db: Database,
  event: PersonEvent,
  change: PersonChannelsChange,
  admin: { id: string; ip: string | null },
): Promise<PersonChannel[]> {
  return db.transaction().execute(async (tx) => {
    await inOrder(tx, "everyone");
    const current = (await readDefaultChannels(tx)).get(event) ?? [];
    const kept = withRequiredChannels(event, withNames(current, change));
    await tx
      .insertInto("notificationDefaults")
      .values({ event, channels: kept, updatedBy: admin.id })
      .onConflict((conflict) =>
        conflict.column("event").doUpdateSet({
          channels: kept,
          updatedAt: new Date(),
          updatedBy: admin.id,
        }),
      )
      .execute();
    await recordAuthEvent(tx, {
      action: "settings_changed",
      actorId: admin.id,
      method: "admin",
      detail: "notification_defaults",
      ip: admin.ip,
    });
    return kept;
  });
}

export async function listMutes(db: Database, userId: string) {
  return db
    .selectFrom("notificationMutes as m")
    .leftJoin("bases as b", "b.id", "m.baseId")
    .leftJoin("dataTables as t", "t.id", "m.tableId")
    .select([
      "m.id",
      "m.baseId",
      "m.tableId",
      "m.createdAt",
      "b.name as baseName",
      "t.name as tableName",
    ])
    .where("m.userId", "=", userId)
    .orderBy("m.createdAt", "desc")
    .execute();
}

export async function addMute(
  db: Database,
  userId: string,
  input: { baseId: string; tableId?: string },
): Promise<void> {
  await db
    .insertInto("notificationMutes")
    .values({
      userId,
      baseId: input.baseId,
      tableId: input.tableId ?? null,
    })
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

export async function removeMute(
  db: Database,
  userId: string,
  muteId: string,
): Promise<void> {
  await db
    .deleteFrom("notificationMutes")
    .where("id", "=", muteId)
    .where("userId", "=", userId)
    .execute();
}
