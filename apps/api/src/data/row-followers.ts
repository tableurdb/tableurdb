import { AppError, ceilingOf } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { holdKey } from "../sources/row-key.js";

/** People who may follow one row: each comment on it tells them all. */
const MAX_FOLLOWERS = ceilingOf("row.followers");

type FollowedRow = { tableId: string; rowId: string };

/** Who follows what is said of a row (ADR 0257), whatever they may read now. */
export async function rowFollowers(
  db: Database,
  { tableId, rowId }: FollowedRow,
): Promise<string[]> {
  const rows = await db
    .selectFrom("rowFollowers")
    .select("userId")
    .where("tableId", "=", tableId)
    .where("rowId", "=", rowId)
    .orderBy("createdAt")
    .limit(MAX_FOLLOWERS)
    .execute();
  return rows.map((row) => row.userId);
}

/** Whether this person follows what is said of a row. */
export async function followsRow(
  db: Database,
  { tableId, rowId, userId }: FollowedRow & { userId: string },
): Promise<boolean> {
  const found = await db
    .selectFrom("rowFollowers")
    .select("userId")
    .where("tableId", "=", tableId)
    .where("rowId", "=", rowId)
    .where("userId", "=", userId)
    .executeTakeFirst();
  return found !== undefined;
}

/**
 * Follows a row's comments, or no longer. Asked twice, it changes nothing.
 * Past the most a row takes, one more is refused: it would not be told.
 */
export async function followRow(
  db: Database,
  input: FollowedRow & {
    userId: string;
    follow: boolean;
    /** The key a client's row was read by (`holdKey`). */
    key?: readonly string[] | undefined;
  },
): Promise<void> {
  const { tableId, rowId, userId, follow } = input;
  if (!follow) {
    await db
      .deleteFrom("rowFollowers")
      .where("tableId", "=", tableId)
      .where("rowId", "=", rowId)
      .where("userId", "=", userId)
      .execute();
    return;
  }
  if (await followsRow(db, input)) return;
  if ((await rowFollowers(db, input)).length >= MAX_FOLLOWERS) {
    throw new AppError("too_many_followers");
  }
  await db.transaction().execute(async (tx) => {
    await holdKey(tx, tableId, input.key);
    await tx
      .insertInto("rowFollowers")
      .values({ tableId, rowId, userId })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
}
