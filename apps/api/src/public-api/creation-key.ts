import { AppError, canonicalJson, ceilingOf } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sqlArray } from "../auth/delegated.js";
import { sha256Hex } from "../oauth/hash.js";
import type { WriteMeta } from "../services/rows.js";
import { writesOutcome } from "../sources/writes.js";

/**
 * A creation a program may send again (ADR 0247). It names its request with
 * a key of its own; the rows made, or the comment, are noted under it in the
 * write itself, so that the same request, sent again because its answer was
 * lost, is given the same ones and makes none.
 */

/** How long a key is remembered. */
const KEPT_DAYS = ceilingOf("retention.creation_key_days");

/** What a header carries without being encoded, spaces around it aside. */
const KEY = /^[\x21-\x7e](?:[\x20-\x7e]{0,253}[\x21-\x7e])?$/;

/** The key a request names itself with, or none. */
export function readCreationKey(
  header: string | string[] | undefined,
): string | undefined {
  if (header === undefined) return undefined;
  if (typeof header !== "string" || !KEY.test(header)) {
    throw new AppError("invalid_idempotency_key");
  }
  return header;
}

type Asked = { userId: string; keyHash: string; requestHash: string };

/** What a key already stands for: the rows it made, or why it is refused. */
type Held = { rowIds: string[] } | { refusal: AppError };

async function heldBy(db: Database, asked: Asked): Promise<Held | undefined> {
  const held = await db
    .selectFrom("apiCreations")
    .select(["requestHash", "rowIds", "writeIds"])
    .where("userId", "=", asked.userId)
    .where("keyHash", "=", asked.keyHash)
    .executeTakeFirst();
  if (!held) return undefined;
  if (held.requestHash !== asked.requestHash) {
    return { refusal: new AppError("idempotency_key_reused") };
  }
  if (!held.writeIds) return { rowIds: held.rowIds };
  // Noted before the client's database committed: its trail says the rest.
  const outcome = await writesOutcome(db, held.writeIds);
  if (outcome === "kept") return { rowIds: held.rowIds };
  if (outcome === "unknown") {
    return { refusal: new AppError("creation_unsettled") };
  }
  await db
    .deleteFrom("apiCreations")
    .where("userId", "=", asked.userId)
    .where("keyHash", "=", asked.keyHash)
    .where("writeIds", "=", sqlArray(held.writeIds, "uuid"))
    .execute();
  return undefined;
}

/**
 * Writes what `request` asks, or answers the rows it made the first time.
 * A refused creation wrote nothing, its key included: corrected, it may be
 * sent under the same key. `write` notes what it makes with the function it
 * is given.
 */
export async function onceByKey(
  db: Database,
  { userId, key, request }: { userId: string; key: string; request: unknown },
  write: (made: NonNullable<WriteMeta["made"]>) => Promise<string[]>,
): Promise<{ rowIds: string[]; replayed: boolean }> {
  const asked: Asked = {
    userId,
    keyHash: sha256Hex(key),
    requestHash: sha256Hex(canonicalJson(request)),
  };
  const before = await heldBy(db, asked);
  if (before && "refusal" in before) throw before.refusal;
  if (before) return { ...before, replayed: true };
  const taken = new AppError("creation_unsettled");
  try {
    const rowIds = await write(async (executor, made) => {
      // Waits for a request of the same key that is being written.
      const noted = await executor
        .insertInto("apiCreations")
        .values({
          ...asked,
          rowIds: sqlArray(made.rowIds, "text"),
          writeIds: made.writeIds ? sqlArray(made.writeIds, "uuid") : null,
        })
        .onConflict((conflict) => conflict.doNothing())
        .returning("keyHash")
        .executeTakeFirst();
      if (!noted) throw taken;
    });
    return { rowIds, replayed: false };
  } catch (error) {
    // Sent twice at once: whatever stopped this one, the other may be written.
    const meanwhile = await heldBy(db, asked);
    if (meanwhile && "rowIds" in meanwhile) {
      return { ...meanwhile, replayed: true };
    }
    // Nor is it told as refused while nobody knows what became of the first.
    const unsettled = meanwhile?.refusal.code === taken.code;
    throw meanwhile && (unsettled || error === taken)
      ? meanwhile.refusal
      : error;
  }
}

/** The rows a key made, and when; none where it is not known, or no longer. */
export async function madeByKey(
  db: Database,
  { userId, key }: { userId: string; key: string },
): Promise<{ rowIds: string[]; at: Date } | undefined> {
  return db
    .selectFrom("apiCreations")
    .select(["rowIds", "createdAt as at"])
    .where("userId", "=", userId)
    .where("keyHash", "=", sha256Hex(key))
    .executeTakeFirst();
}

/** Keys past their time are forgotten; the rows they made stay. */
export async function purgeCreationKeys(
  db: Database,
  now = new Date(),
): Promise<number> {
  const gone = await db
    .deleteFrom("apiCreations")
    .where("createdAt", "<", new Date(now.getTime() - KEPT_DAYS * 86_400_000))
    .executeTakeFirst();
  return Number(gone.numDeletedRows);
}
