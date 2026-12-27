/**
 * Uploads waiting for their job: the bytes in the file store, the owner
 * and the deadline in `staged_uploads`. Only the person who uploaded a
 * file can read it back. It is kept to its deadline, and past it for as
 * long as a job may still read it.
 */
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { cutTo } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { deleteFiles, type FileStore } from "../files/index.js";
import { newStagedKey } from "../storage.js";

type StagedKind = "import" | "snapshot" | "workbook";

/**
 * Whether a job may still read an upload: one that waits or runs, however
 * long it takes, or an import that stopped and may be taken up again (ADR
 * 0149), for as long as it is listed.
 */
const awaited = sql<boolean>`exists (
  select 1 from jobs j
   where staged_uploads.id::text in (j.input ->> 'importId', j.input ->> 'snapshotId')
     and (j.status in ('queued', 'running')
          or (j.status = 'failed' and j.kind = 'import'
              and j.checkpoint -> 'resumable' = 'true'::jsonb)))`;

/** An upload that is still kept: what any read of one asks. */
export const stillKept = () =>
  sql<boolean>`(staged_uploads.expires_at > ${new Date()} or ${awaited})`;

/** Keeps a local file, streamed to the store: an archive too large to hold. */
export async function stageUploadFile(
  db: Database,
  files: FileStore,
  input: {
    userId: string;
    kind: StagedKind;
    filename: string;
    path: string;
    size: number;
    contentType: string;
    ttlSeconds: number;
    /** What reading the file found, for its job (ADR 0064). */
    meta?: Record<string, unknown>;
  },
): Promise<string> {
  const key = newStagedKey();
  await files.putFile(key, {
    body: createReadStream(input.path),
    size: input.size,
    contentType: input.contentType,
  });
  const row = await db
    .insertInto("stagedUploads")
    .values({
      userId: input.userId,
      kind: input.kind,
      filename: cutTo(input.filename, 255),
      fileKey: key,
      size: input.size,
      meta: input.meta ?? null,
      expiresAt: new Date(Date.now() + input.ttlSeconds * 1000),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * Copies the upload to a local file, for its owner and while it is kept,
 * `maxBytes` at most; returns its name, or undefined.
 */
export async function copyStagedUpload(
  db: Database,
  files: FileStore,
  input: {
    id: string;
    userId: string;
    kind: StagedKind;
    maxBytes: number;
    path: string;
  },
): Promise<{ filename: string; size: number } | undefined> {
  if (!/^[0-9a-f-]{36}$/.test(input.id)) return undefined;
  const row = await db
    .selectFrom("stagedUploads")
    .select(["fileKey", "filename"])
    .where("id", "=", input.id)
    .where("userId", "=", input.userId)
    .where("kind", "=", input.kind)
    .where(stillKept())
    .executeTakeFirst();
  if (!row) return undefined;
  const file = await files.open(row.fileKey);
  if (!file) return undefined;
  if (file.size > input.maxBytes) {
    file.body.destroy();
    throw new Error("File too large");
  }
  await pipeline(
    file.body,
    createWriteStream(input.path, { flags: "wx", mode: 0o600 }),
  );
  return { filename: row.filename, size: file.size };
}

/** A queued job keeps its upload long enough to wait its turn. */
export async function keepStagedUpload(
  db: Database,
  id: string,
  ttlSeconds: number,
): Promise<void> {
  await db
    .updateTable("stagedUploads")
    .set({ expiresAt: new Date(Date.now() + ttlSeconds * 1000) })
    .where("id", "=", id)
    .execute();
}

export async function dropStagedUpload(
  db: Database,
  files: FileStore,
  id: string,
): Promise<void> {
  const row = await db
    .deleteFrom("stagedUploads")
    .where("id", "=", id)
    .returning("fileKey")
    .executeTakeFirst();
  if (row) await files.delete(row.fileKey);
}

/** Removes uploads past their deadline that no job waits for, rows and files. */
export async function purgeStagedUploads(
  db: Database,
  files: FileStore,
  onError: (error: unknown) => void,
): Promise<number> {
  const expired = await db
    .deleteFrom("stagedUploads")
    .where(sql<boolean>`not ${stillKept()}`)
    .returning("fileKey")
    .execute();
  await deleteFiles(
    files,
    expired.map((row) => row.fileKey),
    onError,
  );
  return expired.length;
}
