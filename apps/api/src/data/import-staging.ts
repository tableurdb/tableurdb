import { AppError, ceilingOf, IMPORT_FORMATS } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { z } from "zod";
import type { FileStore } from "../files/index.js";
import type { SheetShape } from "../import-file.js";
import {
  copyStagedUpload,
  dropStagedUpload,
  keepStagedUpload,
  stageUploadFile,
  stillKept,
} from "./staged-uploads.js";

const IMPORT_TTL_SECONDS = ceilingOf("retention.staged_import_seconds");

const shapeSchema = z.object({
  format: z.enum(IMPORT_FORMATS),
  headers: z.array(z.string().max(100)).min(1).max(200),
  delimiter: z.enum([",", ";", "\t"]).optional(),
  headerLine: z.int().min(0),
  total: z.int().min(0),
  sheet: z.int().min(0).optional(),
  encoding: z.enum(["windows-1252", "utf-16le", "utf-16be"]).optional(),
  until: z.iso.date().optional(),
});

/** A file waiting for its import: whose it is, and how to read it. */
type StagedImport = {
  id: string;
  userId: string;
  filename: string;
  size: number;
  shape: SheetShape;
};

/**
 * Keeps an uploaded file until the user confirms the mapping (ADR 0064):
 * the file as it came, and what its first pass found.
 */
export async function stageImport(
  db: Database,
  files: FileStore,
  input: {
    userId: string;
    filename: string;
    path: string;
    size: number;
    shape: SheetShape;
  },
): Promise<string> {
  return stageUploadFile(db, files, {
    userId: input.userId,
    kind: "import",
    filename: input.filename,
    path: input.path,
    size: input.size,
    contentType: "application/octet-stream",
    ttlSeconds: IMPORT_TTL_SECONDS,
    meta: input.shape,
  });
}

/** Only the user who uploaded the file can read it back, while it is kept. */
export async function loadStagedImport(
  db: Database,
  id: string,
  userId: string,
): Promise<StagedImport> {
  const row = /^[0-9a-f-]{36}$/.test(id)
    ? await db
        .selectFrom("stagedUploads")
        .select(["id", "userId", "filename", "size", "meta"])
        .where("id", "=", id)
        .where("userId", "=", userId)
        .where("kind", "=", "import")
        .where(stillKept())
        .executeTakeFirst()
    : undefined;
  const shape = shapeSchema.safeParse(row?.meta);
  if (!row || !shape.success) {
    throw new AppError("unknown_import");
  }
  return {
    id: row.id,
    userId: row.userId,
    filename: row.filename,
    size: row.size,
    shape: shape.data,
  };
}

/** Keeps how a file waiting for its import is to be read from now on. */
export async function reshapeStagedImport(
  db: Database,
  staged: StagedImport,
  shape: SheetShape,
): Promise<void> {
  await db
    .updateTable("stagedUploads")
    .set({ meta: shape })
    .where("id", "=", staged.id)
    .where("userId", "=", staged.userId)
    .where("kind", "=", "import")
    .execute();
}

/** Copies the staged file to `path`, for its job to read. */
export async function copyStagedImport(
  db: Database,
  files: FileStore,
  staged: StagedImport,
  path: string,
): Promise<void> {
  const copied = await copyStagedUpload(db, files, {
    id: staged.id,
    userId: staged.userId,
    kind: "import",
    maxBytes: staged.size,
    path,
  });
  if (!copied) throw new AppError("unknown_import");
}

/** A queued import keeps its file for two hours, enough to wait its turn. */
const IMPORT_JOB_TTL_SECONDS = ceilingOf("retention.queued_import_seconds");

export async function keepStagedImport(
  db: Database,
  id: string,
): Promise<void> {
  await keepStagedUpload(db, id, IMPORT_JOB_TTL_SECONDS);
}

export async function dropStagedImport(
  db: Database,
  files: FileStore,
  id: string,
): Promise<void> {
  await dropStagedUpload(db, files, id);
}
