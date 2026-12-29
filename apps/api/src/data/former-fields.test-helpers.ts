import type { Database } from "@tableurdb/db";

/**
 * Leaves the names of the fields deleted for good to whoever asks, as on an
 * instance whose trail no longer told of them when it was upgraded: what still
 * named one must take up nothing by itself.
 */
export async function freeFormerNames(db: Database): Promise<void> {
  await db.deleteFrom("formerFields").execute();
}
