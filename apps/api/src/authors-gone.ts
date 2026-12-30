/**
 * Automations and webhooks whose author is gone (ADR 0290). Each acts with
 * the rights of whoever made it, and does nothing once that person's account
 * is switched off or erased, or their role on the table is taken away. The
 * lists say it at once, and `authors-gone-told.ts` tells it.
 */
import {
  effectiveTableRole,
  type Permission,
  roleGrantsAll,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { attributionsOf } from "./data/attributions.js";

/** What its author must be allowed on the table for each to act at all. */
export const AUTHOR_NEEDS = {
  automations: ["rows.write"],
  webhooks: ["rows.read", "data.export"],
} as const satisfies Record<string, readonly Permission[]>;

/** What acts as whoever made it. */
export type Made = keyof typeof AUTHOR_NEEDS;

export type Place = { tableId: string; baseId: string };

/**
 * What each of these people holds on a table, asked of all at once: nothing
 * for whoever is nobody any more, or whose account is switched off, as
 * `reachOf` answers.
 */
export async function reachOfEach(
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
