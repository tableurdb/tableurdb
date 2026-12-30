/**
 * Where a page of a trail ends, to read the next one from: the instant of
 * its last event, to the microsecond, and that event's id. Every event a
 * transaction writes shares its instant: a cursor of the instant alone
 * skipped those the end of a page split.
 */
import { ceilingOf } from "@tableurdb/core";
import { sql } from "kysely";
import { z } from "zod";

/**
 * How many events of one row's history a call gives. A reader asks for one
 * more, to know whether an earlier one exists.
 */
export const HISTORY_PAGE = ceilingOf("display.history_events");

const CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)~([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export type TrailCursor = { at: string; id: string };

export const trailCursorSchema = z
  .string()
  .regex(CURSOR)
  .transform((text): TrailCursor => {
    const [at = "", id = ""] = text.split("~");
    return { at, id };
  });

/**
 * A column's instant as text in UTC, to the microsecond, the same on every
 * server: what a page's cursor and a copy of the trail keep. A date read
 * back in JavaScript keeps the millisecond only.
 */
export function exactInstant(column: string) {
  return sql<string>`to_char(${sql.ref(column)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/** The cursor after a page's last event, as the next page asks it back. */
export function lastCursor(
  page: readonly { occurredExact: string; id: string }[],
): string | null {
  const last = page.at(-1);
  return last ? `${last.occurredExact}~${last.id}` : null;
}

/** What puts a trail read as `e` in order. */
const TRAIL_ORDER = { at: "e.occurredAt", id: "e.id" };

/**
 * The events of a trail read as `e` past the cursor, every one without:
 * later ones walking toward the present, earlier ones walking back. The
 * instant comes first, on its own, so that the index on it finds where to
 * start. Another list in the order of an instant names its own columns.
 */
export function pastCursor(
  cursor: TrailCursor | undefined,
  asc: boolean,
  columns = TRAIL_ORDER,
) {
  if (!cursor) return sql<boolean>`true`;
  const at = sql.ref(columns.at);
  const id = sql.ref(columns.id);
  return asc
    ? sql<boolean>`(${at} >= ${cursor.at}::timestamptz and (${at} > ${cursor.at}::timestamptz or ${id} > ${cursor.id}::uuid))`
    : sql<boolean>`(${at} <= ${cursor.at}::timestamptz and (${at} < ${cursor.at}::timestamptz or ${id} < ${cursor.id}::uuid))`;
}
