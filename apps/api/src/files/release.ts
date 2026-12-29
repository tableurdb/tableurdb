/**
 * Files nothing holds are released, and storage counts what is held
 * (ADR 0136). A job per table reads the keys its cells name, its trash
 * included, and those its comments carry (ADR 0272), and compares them with
 * the table's files: what neither names is released, what one names again is
 * held again, and what was released longer ago than the trash keeps what is
 * deleted goes, for the sweep to remove its stored object.
 */
import { AppError, limitIn } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { filesInComments } from "../data/comment-files.js";
import { columnAttachmentKeys } from "../data/column-files.js";
import { addJob, TASKS } from "../queue/jobs.js";
import { readGateSettings } from "../settings.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A quota is set in MiB. */
const MIB = 1024 * 1024;

/**
 * A file is sent before the change that names it: one younger than this
 * is not looked at, as the sweep does not.
 */
const SENT_FIRST_MS = DAY_MS;

/** Whether a table holds files, to ask whether one was let go. */
async function holdsFiles(db: Database, tableId: string): Promise<boolean> {
  const found = await db
    .selectFrom("attachments")
    .select("key")
    .where("tableId", "=", tableId)
    .limit(1)
    .executeTakeFirst();
  return found !== undefined;
}

/**
 * After a change of a table's rows, or of what is said of them: a job that
 * looks whether a file was let go, a little later, once however many changes
 * come before it.
 */
export async function queueFileRelease(
  db: Database,
  tableId: string,
): Promise<void> {
  if (!(await holdsFiles(db, tableId))) return;
  await addJob(
    db,
    TASKS.fileRelease,
    { tableId },
    {
      jobKey: `file_release:${tableId}`,
      jobKeyMode: "preserve_run_at",
      runAt: new Date(Date.now() + 30_000),
    },
  );
}

/**
 * The same once the change is made, for who asked for it: a job that could not
 * be queued is told to the log, and the nightly pass looks at every table.
 */
export async function releaseLater(
  deps: { db: Database; log: (error: unknown, message: string) => void },
  tableId: string,
): Promise<void> {
  await queueFileRelease(deps.db, tableId).catch((error: unknown) => {
    deps.log(error, "file release not queued");
  });
}

export type ReleaseOutcome = {
  released: number;
  heldAgain: number;
  deleted: number;
};

/** Looks at one table's files: released, held again, deleted. */
export async function releaseFilesOf(
  db: Database,
  tableId: string,
  now: Date = new Date(),
): Promise<ReleaseOutcome> {
  const table = await db
    .selectFrom("dataTables")
    .select(["id", "physicalName", "storage"])
    .where("id", "=", tableId)
    .executeTakeFirst();
  if (!table) return { released: 0, heldAgain: 0, deleted: 0 };
  // Every field of files, those in the trash too: its values may come back. A
  // client's table has none, and its rows may be commented on.
  const columns = await db
    .selectFrom("dataColumns")
    .select("name")
    .where("tableId", "=", tableId)
    .where("fieldType", "=", "attachment")
    .execute();
  const held = [
    ...(await columnAttachmentKeys(
      db,
      table.physicalName,
      columns.map((column) => column.name),
    )),
    ...(await filesInComments(db, table, { onRowsThere: true })),
  ];
  const days = (await readGateSettings(db)).trashDays;
  const sentBefore = new Date(now.getTime() - SENT_FIRST_MS);
  const keptSince = new Date(now.getTime() - days * DAY_MS);
  // A file sent to a form waits for its answer: it is the form's to claim.
  const released = await db
    .updateTable("attachments")
    .set({ releasedAt: now })
    .where("tableId", "=", tableId)
    .where("releasedAt", "is", null)
    .where("stagedShareId", "is", null)
    .where("createdAt", "<", sentBefore)
    .where(sql<boolean>`not (key = any(${held}::text[]))`)
    .executeTakeFirst();
  const heldAgain =
    held.length === 0
      ? { numUpdatedRows: 0n }
      : await db
          .updateTable("attachments")
          .set({ releasedAt: null })
          .where("tableId", "=", tableId)
          .where("releasedAt", "is not", null)
          .where(sql<boolean>`key = any(${held}::text[])`)
          .executeTakeFirst();
  const deleted = await db
    .deleteFrom("attachments")
    .where("tableId", "=", tableId)
    .where("releasedAt", "<", keptSince)
    .where(sql<boolean>`not (key = any(${held}::text[]))`)
    .executeTakeFirst();
  return {
    released: Number(released.numUpdatedRows),
    heldAgain: Number(heldAgain.numUpdatedRows),
    deleted: Number(deleted.numDeletedRows),
  };
}

/**
 * Every table that has files, each looked at: the nightly pass. One that
 * cannot be read keeps only its own files as they are: the others are
 * looked at, and the pass then fails.
 */
export async function releaseAllFiles(
  db: Database,
  log: (error: unknown, message: string) => void,
): Promise<ReleaseOutcome> {
  const tables = await db
    .selectFrom("attachments")
    .select("tableId")
    .distinct()
    .execute();
  const total = { released: 0, heldAgain: 0, deleted: 0 };
  let failed = 0;
  for (const { tableId } of tables) {
    try {
      const outcome = await releaseFilesOf(db, tableId);
      total.released += outcome.released;
      total.heldAgain += outcome.heldAgain;
      total.deleted += outcome.deleted;
    } catch (error) {
      log(error, "files of a table not released");
      failed += 1;
    }
  }
  if (failed > 0) throw new Error(`Files not released: ${String(failed)}`);
  return total;
}

/**
 * The size of the files a base holds. A file sent to a form counts once
 * its answer claims it (ADR 0062): until then a link's visitor would fill
 * the quota of the base's members.
 */
export async function baseStorage(
  db: Database,
  baseId: string,
): Promise<number> {
  const row = await db
    .selectFrom("attachments as a")
    .innerJoin("dataTables as t", "t.id", "a.tableId")
    .select((eb) =>
      eb.fn.coalesce(eb.fn.sum<string>("a.size"), sql`0`).as("size"),
    )
    .where("t.baseId", "=", baseId)
    .where("a.releasedAt", "is", null)
    .where("a.stagedShareId", "is", null)
    .executeTakeFirst();
  return Number(row?.size ?? 0);
}

/** The size of the files an account sent that are held, as a base's are. */
export async function accountStorage(
  db: Database,
  userId: string,
): Promise<number> {
  const row = await db
    .selectFrom("attachments")
    .select((eb) =>
      eb.fn.coalesce(eb.fn.sum<string>("size"), sql`0`).as("size"),
    )
    .where("createdBy", "=", userId)
    .where("releasedAt", "is", null)
    .where("stagedShareId", "is", null)
    .executeTakeFirst();
  return Number(row?.size ?? 0);
}

/**
 * Refuses a file that would take its base or its sender past their quota
 * (`base_storage_full`, `account_storage_full`); a quota of 0 is none.
 * In a transaction, the quota's base and account stay locked until it
 * ends, base first: files sent together are counted one after the other.
 */
export async function assertStorageRoom(
  db: Database,
  input: { tableId: string; userId: string; size: number },
): Promise<void> {
  const settings = await readGateSettings(db);
  const perBase = limitIn("storage.base_mib", settings.limits) * MIB;
  const perAccount = limitIn("storage.account_mib", settings.limits) * MIB;
  const lock = (held: string) =>
    sql`select pg_advisory_xact_lock(hashtext(${`tableurdb_storage:${held}`}))`.execute(
      db,
    );
  if (perBase > 0) {
    const table = await db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "=", input.tableId)
      .executeTakeFirst();
    if (table) await lock(`base:${table.baseId}`);
    if (table && (await baseStorage(db, table.baseId)) + input.size > perBase) {
      throw new AppError("base_storage_full");
    }
  }
  if (perAccount > 0) {
    await lock(`account:${input.userId}`);
    if ((await accountStorage(db, input.userId)) + input.size > perAccount) {
      throw new AppError("account_storage_full");
    }
  }
}

/**
 * What a base and an account hold at most, in bytes, and how many hold their
 * quota or more, for Limits and usage; a quota (in MiB) of 0 has none past it.
 */
export async function storageUse(
  db: Database,
  quotas: { base: number; account: number },
): Promise<{
  base: { most: number; past: number };
  account: { most: number; past: number };
}> {
  const [bases, accounts] = await Promise.all([
    db
      .selectFrom("attachments as a")
      .innerJoin("dataTables as t", "t.id", "a.tableId")
      .select((eb) => eb.fn.sum<string>("a.size").as("size"))
      .where("a.releasedAt", "is", null)
      .where("a.stagedShareId", "is", null)
      .groupBy("t.baseId")
      .execute(),
    db
      .selectFrom("attachments")
      .select((eb) => eb.fn.sum<string>("size").as("size"))
      .where("releasedAt", "is", null)
      .where("stagedShareId", "is", null)
      .where("createdBy", "is not", null)
      .groupBy("createdBy")
      .execute(),
  ]);
  const use = (sizes: ReadonlyArray<{ size: string }>, quota: number) => {
    const held = sizes.map((row) => Number(row.size));
    return {
      most: held.reduce((most, size) => Math.max(most, size), 0),
      past: quota > 0 ? held.filter((size) => size >= quota * MIB).length : 0,
    };
  };
  return {
    base: use(bases, quotas.base),
    account: use(accounts, quotas.account),
  };
}
