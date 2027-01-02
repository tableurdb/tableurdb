/**
 * A base's restore points (ADR 0077): its snapshot, rows and files
 * included, kept in the files' store under `restore-points/<id>`, listed on
 * the base's page, read back into a new base in one step, and removed with
 * its file when it ends, when it is deleted, or when its base is purged.
 */
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  AppError,
  type MadeNames,
  MAX_RESTORE_POINTS,
  type RestorePoint,
  restoredBaseName,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { assertFileKey, deleteFiles, type FileStore } from "../files/index.js";
import { localFolder } from "../files/local-folder.js";
import { listGroupRoles, setGroupRole } from "../scim/groups.js";
import { readSettings } from "../settings.js";
import { importBaseSnapshot, writeBaseSnapshot } from "./base-snapshot.js";
import { groupsIn } from "./attributions.js";
import { withAudit, type AuditTx } from "./audit-context.js";
import { groupsOpenTo } from "./group-roles.js";
import { ERASED_USER_ID } from "./erasure.js";
import { recordExport } from "./export-audit.js";
import { liveBase } from "./live.js";
import { baseCollaboratorIds } from "./rows.js";
import { openLocalSnapshot } from "./snapshot-stage.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Points the nightly purge removes at most in one run. */
const PURGE_BATCH = 1_000;

/** Where a restore point's archive is kept: one per point. */
export function restorePointKey(id: string): string {
  const key = `restore-points/${id}`;
  assertFileKey(key);
  return key;
}

/**
 * When a point ends: its own date, or sooner when the instance now keeps
 * points for less time than when it was made.
 */
function endOf(days: number) {
  return sql<Date>`least(p.expires_at, p.created_at + make_interval(days => ${days}))`;
}

/** How many days the instance keeps a restore point now. */
async function keepDays(db: Database): Promise<number> {
  return (await readSettings(db)).restorePointDays;
}

/**
 * Refuses a point made by hand past the ceiling of a base's not yet ended:
 * those it makes by itself have a number of their own.
 */
async function assertRoomFor(
  db: Database,
  baseId: string,
  days: number,
  now: Date,
): Promise<void> {
  const kept = await db
    .selectFrom("restorePoints as p")
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .where("p.baseId", "=", baseId)
    .where("p.automatic", "=", false)
    .where(endOf(days), ">", now)
    .executeTakeFirst();
  if (Number(kept?.count ?? 0) >= MAX_RESTORE_POINTS) {
    throw new AppError("restore_points_full");
  }
}

/** A base's restore points that have not ended, newest first. */
export async function listRestorePoints(
  db: Database,
  baseId: string,
  now: Date = new Date(),
): Promise<RestorePoint[]> {
  const ends = endOf(await keepDays(db));
  const rows = await db
    .selectFrom("restorePoints as p")
    .leftJoin("users as u", "u.id", "p.createdBy")
    .select([
      "p.id",
      "p.baseId",
      "p.createdAt",
      ends.as("endsAt"),
      "p.size",
      "p.rows",
      "p.files",
      "p.note",
      "p.automatic",
      "u.id as authorId",
      "u.displayName as authorName",
    ])
    .where("p.baseId", "=", baseId)
    .where(ends, ">", now)
    .orderBy("p.createdAt", "desc")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    baseId: row.baseId,
    createdAt: row.createdAt.toISOString(),
    expiresAt: new Date(row.endsAt).toISOString(),
    createdBy:
      row.authorId === null
        ? null
        : { id: row.authorId, name: row.authorName ?? "" },
    size: Number(row.size),
    rows: Number(row.rows),
    files: row.files,
    note: row.note,
    automatic: row.automatic,
  }));
}

/** The restore point, while it has not ended, and its base. */
export async function findRestorePoint(
  db: Database,
  id: string,
  now: Date = new Date(),
): Promise<{
  id: string;
  baseId: string;
  fileKey: string;
  size: number;
  rows: number;
}> {
  const found = await db
    .selectFrom("restorePoints as p")
    .select(["p.id", "p.baseId", "p.fileKey", "p.size", "p.rows"])
    .where("p.id", "=", id)
    .where(endOf(await keepDays(db)), ">", now)
    .executeTakeFirst();
  if (!found) throw new AppError("unknown_restore_point");
  return { ...found, size: Number(found.size), rows: Number(found.rows) };
}

type PointDeps = { db: Database; files: FileStore; maxRows: number };
type PointInput = {
  /** Whom the change trail names for it. */
  userId: string;
  baseId: string;
  onProgress?: (done: number, total: number | null) => Promise<void>;
};
type MadePoint = { id: string; rows: number; size: number; files: number };

/**
 * Writes a base's snapshot with its data and files, keeps it in the store,
 * and lists it on the base, until the instance's `restorePointDays` pass.
 * A base keeps `MAX_RESTORE_POINTS` made by hand at most: one more is
 * refused until one is deleted or ends.
 */
export async function makeRestorePoint(
  deps: PointDeps,
  input: PointInput & { note?: string },
): Promise<MadePoint> {
  const now = new Date();
  const days = await keepDays(deps.db);
  // Asked first, before the snapshot is written, and again under the
  // base's lock with the point's line: two made at once are counted.
  await assertRoomFor(deps.db, input.baseId, days, now);
  return withArchive(deps, input, (archive) =>
    keepArchive(deps, input, archive, {
      now,
      days,
      source: "web",
      note: input.note ?? null,
      automatic: false,
      before: (tx) => assertRoomFor(tx, input.baseId, days, now),
    }),
  );
}

/**
 * The point a base makes by itself (ADR 0263): kept when something changed
 * since its last one, whoever made that one; null otherwise, or a base left
 * alone for a week would hold the same thing seven times, and nothing from
 * before. Past `keep`, the oldest it had made go with their files.
 */
export async function makeAutomaticPoint(
  deps: PointDeps & { onFileError: (error: unknown) => void },
  input: PointInput & {
    keep: number;
    /** When the next one is due: a point that ends before then has ended. */
    nextAt: Date;
  },
): Promise<MadePoint | null> {
  const now = new Date();
  const days = await keepDays(deps.db);
  return withArchive(deps, input, async (archive) => {
    const last = await deps.db
      .selectFrom("restorePoints as p")
      .select("p.digest")
      .where("p.baseId", "=", input.baseId)
      .where(endOf(days), ">", input.nextAt)
      .orderBy("p.createdAt", "desc")
      .limit(1)
      .executeTakeFirst();
    if (last && last.digest === archive.digest) return null;
    let gone: string[] = [];
    const made = await keepArchive(deps, input, archive, {
      now,
      days,
      source: "schedule",
      note: null,
      automatic: true,
      after: async (tx) => {
        gone = await dropPastKeep(tx, input.baseId, input.keep);
      },
    });
    await deleteFiles(deps.files, gone, deps.onFileError);
    return made;
  });
}

/** Removes the oldest points a base made by itself past `keep`: their files. */
async function dropPastKeep(
  tx: AuditTx,
  baseId: string,
  keep: number,
): Promise<string[]> {
  const gone = await tx
    .deleteFrom("restorePoints")
    .where("id", "in", (eb) =>
      eb
        .selectFrom("restorePoints")
        .select("id")
        .where("baseId", "=", baseId)
        .where("automatic", "=", true)
        .orderBy("createdAt", "desc")
        .orderBy("id", "desc")
        .offset(keep),
    )
    .returning("fileKey")
    .execute();
  return gone.map((point) => point.fileKey);
}

type Archive = {
  path: string;
  size: number;
  rows: number;
  files: number;
  digest: string | null;
};

/** Writes the base's archive in a folder of its own, gone once `use` ends. */
async function withArchive<T>(
  deps: PointDeps,
  input: PointInput,
  use: (archive: Archive) => Promise<T>,
): Promise<T> {
  const folder = await localFolder("snapshot");
  try {
    const { packed, rows, files, digest } = await writeBaseSnapshot(
      deps.db,
      deps.files,
      input.baseId,
      {
        withData: true,
        folder: folder.path,
        maxRows: deps.maxRows,
        keepRowState: true,
        ...(input.onProgress ? { onProgress: input.onProgress } : {}),
      },
    );
    if (packed.kind !== "zip") throw new AppError("invalid_snapshot");
    return await use({
      path: packed.path,
      size: packed.size,
      rows,
      files,
      digest,
    });
  } finally {
    await folder.remove();
  }
}

/** Keeps an archive in the store, and its line on the base. */
async function keepArchive(
  { db, files }: PointDeps,
  input: PointInput,
  archive: Archive,
  point: {
    now: Date;
    days: number;
    source: string;
    note: string | null;
    automatic: boolean;
    /** Before and after the line, under the lock of the base's points. */
    before?: (tx: AuditTx) => Promise<void>;
    after?: (tx: AuditTx) => Promise<void>;
  },
): Promise<MadePoint> {
  const id = randomUUID();
  const key = restorePointKey(id);
  // The file first, its line after: a file whose line never came, the
  // process stopped between them, is the orphan sweep's.
  await files.putFile(key, {
    body: createReadStream(archive.path),
    size: archive.size,
    contentType: "application/zip",
  });
  try {
    await withAudit(
      db,
      { userId: input.userId, source: point.source },
      async (tx) => {
        await sql`select pg_advisory_xact_lock(hashtext(${`restore_points:${input.baseId}`}))`.execute(
          tx,
        );
        await point.before?.(tx);
        await tx
          .insertInto("restorePoints")
          .values({
            id,
            baseId: input.baseId,
            createdBy: point.automatic ? null : input.userId,
            createdAt: point.now,
            expiresAt: new Date(point.now.getTime() + point.days * DAY_MS),
            fileKey: key,
            size: archive.size,
            rows: archive.rows,
            files: archive.files,
            note: point.note,
            automatic: point.automatic,
            digest: archive.digest,
          })
          .execute();
        await point.after?.(tx);
        // A copy of the base's data, kept in the instance: on the trail as
        // its exports are, by its kind and its rows.
        await recordExport(tx, {
          userId: input.userId,
          source: point.source,
          export: {
            kind: "restore_point",
            format: "zip",
            rows: archive.rows,
            baseId: input.baseId,
          },
        });
      },
    );
  } catch (error) {
    await files.delete(key).catch(() => undefined);
    throw error;
  }
  return { id, rows: archive.rows, size: archive.size, files: archive.files };
}

/**
 * Reads a restore point back into a new base, named after the base it was
 * made of: its rows with their dates, authors, and status (a signed row
 * comes back locked, without its signature), links, files, and views, and
 * the access its members and groups had then, roles and rules, for those
 * still in the base now (ADR 0181). A file of the point that was damaged
 * since is left out and counted, so that the rest of the base can still be
 * had.
 */
export async function restoreFromPoint(
  deps: {
    db: Database;
    files: FileStore;
    maxRows: number;
    maxFileBytes: number;
    names: MadeNames;
  },
  input: {
    userId: string;
    restorePointId: string;
    name?: string;
    onCreated?: (tx: AuditTx, id: string) => Promise<void>;
    onProgress?: (done: number, total: number | null) => Promise<void>;
  },
) {
  const { db, files } = deps;
  const point = await findRestorePoint(db, input.restorePointId);
  const folder = await localFolder("snapshot");
  try {
    const path = join(folder.path, "restore-point");
    const stored = await files.open(point.fileKey);
    if (!stored) throw new AppError("unknown_restore_point");
    await pipeline(
      stored.body,
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
    );
    const opened = await openLocalSnapshot(path, point.size, { own: true });
    const source = await db
      .selectFrom("bases")
      .select("name")
      .where("id", "=", point.baseId)
      .where(liveBase())
      .executeTakeFirst();
    const stillIn = await baseCollaboratorIds(db, point.baseId);
    const groupsStillIn = await groupsIn(db, point.baseId);
    // A point keeps its groups' roles as they were (ADR 0181); one made
    // before it kept them gives back the base's groups as they are now.
    const groups =
      opened.snapshot.groups === undefined
        ? await listGroupRoles(db, point.baseId)
        : [];
    return await importBaseSnapshot(db, files, input.userId, opened.snapshot, {
      place: { besideBaseId: point.baseId },
      name:
        input.name ??
        restoredBaseName(deps.names, source?.name ?? opened.snapshot.base.name),
      keepRowState: true,
      restoreMembers: true,
      keepAccounts: stillIn,
      keepGroups: groupsStillIn,
      beforeRows: async (baseId) => {
        const open = await groupsOpenTo(
          db,
          baseId,
          groups.map((group) => group.groupId),
        );
        for (const group of groups.filter((row) => open.has(row.groupId))) {
          await setGroupRole(db, input.userId, {
            baseId,
            groupId: group.groupId,
            role: group.role,
          });
        }
      },
      readFile: opened.readFile,
      readLines: opened.readLines,
      readComments: opened.readComments,
      maxRows: deps.maxRows,
      maxFileBytes: deps.maxFileBytes,
      names: deps.names,
      ...(input.onCreated ? { onCreated: input.onCreated } : {}),
      ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    });
  } finally {
    await folder.remove();
  }
}

/**
 * Deletes one restore point: its line, on the change trail under who
 * deleted it, then its file. A file the store fails to delete is
 * reported, and left to the orphan sweep.
 */
export async function deleteRestorePoint(
  db: Database,
  files: FileStore,
  input: { id: string; userId: string },
  onFileError: (error: unknown) => void,
): Promise<void> {
  const deleted = await withAudit(
    db,
    { userId: input.userId, source: "web" },
    (tx) =>
      tx
        .deleteFrom("restorePoints")
        .where("id", "=", input.id)
        .returning("fileKey")
        .executeTakeFirst(),
  );
  if (!deleted) throw new AppError("unknown_restore_point");
  await deleteFiles(files, [deleted.fileKey], onFileError);
}

/**
 * Removes the restore points that have ended, a thousand at most a run:
 * their lines, on the change trail under who made each (`retention`, as
 * the trail's own purge), then their files. One the base made by itself goes
 * under whoever set its schedule (ADR 0263); one nobody answers for any more,
 * its author erased or its schedule stopped, under the erased account.
 */
export async function purgeRestorePoints(
  db: Database,
  files: FileStore,
  onFileError: (error: unknown) => void,
  now: Date = new Date(),
): Promise<number> {
  const ends = endOf(await keepDays(db));
  const due = await db
    .selectFrom("restorePoints as p")
    .leftJoin("restoreSchedules as s", (join) =>
      join.onRef("s.baseId", "=", "p.baseId").on("p.automatic", "=", true),
    )
    .select(["p.id", (eb) => eb.fn.coalesce("p.createdBy", "s.setBy").as("by")])
    .where(ends, "<=", now)
    .orderBy(ends)
    .limit(PURGE_BATCH)
    .execute();
  const byAuthor = new Map<string, string[]>();
  for (const point of due) {
    const author = point.by ?? ERASED_USER_ID;
    byAuthor.set(author, [...(byAuthor.get(author) ?? []), point.id]);
  }
  let removed = 0;
  for (const [userId, ids] of byAuthor) {
    const deleted = await withAudit(db, { userId, source: "retention" }, (tx) =>
      tx
        .deleteFrom("restorePoints")
        .where("id", "in", ids)
        .returning("fileKey")
        .execute(),
    );
    await deleteFiles(
      files,
      deleted.map((point) => point.fileKey),
      onFileError,
    );
    removed += deleted.length;
  }
  return removed;
}
