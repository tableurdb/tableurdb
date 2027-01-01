import { assertStorageRoom } from "./files/release.js";
import { declaredRoute } from "./access/routes.js";
import type { KeyRing } from "./auth/key-ring.js";
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import multipart, { type MultipartFile } from "@fastify/multipart";
import {
  cutTo,
  AppError,
  ATTACHMENT_HEAD_BYTES,
  ATTACHMENT_KEY,
  ATTACHMENT_MAX_BYTES_CEILING,
  attachmentIsRefused,
  type Binding,
  buildReadFilesHeld,
  columnNameSchema,
  type EngineCatalog,
  type EngineColumn,
  type ErrorCode,
  type FileKind,
  isImageAttachmentMime,
  isInlineAttachmentMime,
  keysIn,
  NOT_IN_A_NAME,
  resolveAttachmentMaxBytes,
  ownValue,
  takesFile,
} from "@tableurdb/core";
import { type Database, runStatement } from "@tableurdb/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import sharp from "sharp";
import { z } from "zod";
import { readingBindings, requestActor } from "./auth/access.js";
import { SESSION_COOKIE } from "./auth/session.js";
import { type FileStore } from "./files/index.js";
import { localFolder } from "./files/local-folder.js";
import { sniffContentType } from "./storage.js";
import { readerEngine } from "./data/acl.js";
import { readsCommentFile } from "./data/comment-files.js";
import { fileFieldsIndexed } from "./data/file-indexes.js";
import { filesShown } from "./data/rows.js";
import { publicErrorBody, logFault } from "./http.js";
import { readGateSettings } from "./settings.js";
import {
  cutIdleUpload,
  uploadRefusal,
  type UploadSlots,
} from "./upload-slots.js";
import { acceptsFormFile, openShare } from "./data/open-share.js";
import { stagedDeadline } from "./data/staged-attachments.js";
import { openTable, type OpenTable } from "./access/open-table.js";

const THUMB_EDGE = 320;

/**
 * PDFs are shown in an iframe in the attachment dialog. Default API
 * headers deny framing; same-origin framing is enough for that preview.
 */
export function attachmentFrameHeaders(
  mime: string,
  inline: boolean,
): { csp: string; frameOptions: string } | null {
  if (!inline || mime.toLowerCase() !== "application/pdf") return null;
  return {
    csp: "default-src 'none'; frame-ancestors 'self'; base-uri 'none'",
    frameOptions: "SAMEORIGIN",
  };
}

/** How a file is answered: inline preview, or a forced download. */
export function attachmentResponseMode(
  mime: string,
  options: { thumbnail?: boolean; forceDownload?: boolean },
): {
  mime: string;
  inline: boolean;
  contentType: string;
  frame: { csp: string; frameOptions: string } | null;
} {
  const outMime = options.thumbnail ? "image/webp" : mime;
  const knownInline =
    Boolean(options.thumbnail) || isInlineAttachmentMime(outMime);
  const inline = knownInline && !options.forceDownload;
  return {
    mime: outMime,
    inline,
    contentType: knownInline ? outMime : "application/octet-stream",
    frame: attachmentFrameHeaders(outMime, inline),
  };
}

export type AttachmentMeta = {
  key: string;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  thumb: boolean;
};

function newKey(): string {
  const key = `att${randomBytes(24).toString("base64url")}`;
  if (!ATTACHMENT_KEY.test(key)) {
    throw new AppError("invalid_attachment");
  }
  return key;
}

const NOT_IN_A_FILENAME = new RegExp(`[${NOT_IN_A_NAME}"<>|*?:]`, "gu");

/** The most characters a file's name keeps, its extension included. */
const FILENAME_LENGTH = 200;

/** Cuts a name too long before its extension, never inside a character. */
function shortened(name: string): string {
  if (name.length <= FILENAME_LENGTH) return name;
  const extension = /\.[^.\s]{1,16}$/.exec(name)?.[0] ?? "";
  const kept = cutTo(name, FILENAME_LENGTH - extension.length);
  return `${kept.replace(/[\uD800-\uDBFF]$/, "").trim()}${extension}`;
}

/**
 * Keeps a printable, bounded file name: path separators go, and what no
 * name holds (`NOT_IN_A_NAME`), so that a file reads as what it is.
 */
export function cleanFilename(raw: string | undefined): string {
  const base = (raw ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(NOT_IN_A_FILENAME, "").trim();
  return shortened(cleaned) || "file";
}

/**
 * The name of a file as it was sent. A browser writes a quote of the file's
 * own name as `%22`, which a name may hold as well: a page says it apart, in
 * a field before the file.
 */
export function sentName({ filename, fields }: MultipartFile): string {
  const { filename: said } = fields;
  return said && "value" in said && typeof said.value === "string"
    ? said.value
    : filename;
}

/**
 * The name of a file made of what someone named (a table, a person): the
 * whole of it, where `cleanFilename` keeps what follows a path's folders.
 */
export function filenameOf(name: string): string {
  return cleanFilename(name.replace(/[\\/:|]+/g, "-"));
}

export function contentDisposition(filename: string, inline: boolean): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  // What the header's own grammar keeps for itself is encoded too (RFC 8187).
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** What an attachment is stored from: bytes, or a local file and its size. */
type AttachmentSource = { bytes: Buffer } | { path: string; size: number };

/** The first bytes, which say what a file is. */
async function headOf(source: AttachmentSource): Promise<Buffer> {
  if ("bytes" in source) return source.bytes.subarray(0, ATTACHMENT_HEAD_BYTES);
  const handle = await open(source.path, "r");
  try {
    const head = Buffer.alloc(ATTACHMENT_HEAD_BYTES);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Stores a file and its metadata. Images also get a WebP thumbnail. The
 * MIME type comes from the bytes, never from the client. A local file is
 * streamed to the store, never held in memory whole.
 */
export async function storeAttachment(
  db: Database,
  files: FileStore,
  input: {
    tableId: string;
    userId: string;
    filename: string;
    /** A public form's link: the file waits for its answer (ADR 0062). */
    stagedShareId?: string;
    /** The kinds the field it is sent for takes, when one is named. */
    accepts?: readonly FileKind[] | undefined;
  } & AttachmentSource,
): Promise<AttachmentMeta> {
  const head = await headOf(input);
  const mime = sniffContentType(
    head,
    input.filename.toLowerCase().endsWith(".txt") ? "text/plain" : undefined,
  );
  const policy = await readGateSettings(db);
  if (
    attachmentIsRefused({
      filename: input.filename,
      head,
      refusedExtensions: policy.attachmentRefusedExtensions,
      refusedKinds: policy.attachmentRefusedKinds,
    })
  ) {
    throw new AppError("attachment_type_refused");
  }
  if (!takesFile(input.accepts, { filename: input.filename, mime })) {
    throw new AppError("file_not_taken");
  }
  const size = "bytes" in input ? input.bytes.length : input.size;
  await assertStorageRoom(db, {
    tableId: input.tableId,
    userId: input.userId,
    size,
  });
  const key = newKey();
  let width: number | null = null;
  let height: number | null = null;
  let thumbKey: string | null = null;
  if (isImageAttachmentMime(mime)) {
    try {
      const image = sharp("bytes" in input ? input.bytes : input.path, {
        limitInputPixels: 50_000_000,
      });
      const meta = await image.metadata();
      width = meta.width;
      height = meta.height;
      const thumb = await image
        .rotate()
        .resize({
          width: THUMB_EDGE,
          height: THUMB_EDGE,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 78 })
        .toBuffer();
      thumbKey = newKey();
      await files.put(thumbKey, thumb, "image/webp");
    } catch {
      thumbKey = null;
    }
  }
  if ("bytes" in input) await files.put(key, input.bytes, mime);
  else {
    await files.putFile(key, {
      body: createReadStream(input.path),
      size,
      contentType: mime,
    });
  }
  try {
    // Asked again where the file is counted: of files sent together, those
    // the quota no longer holds are refused, not all taken.
    await db.transaction().execute(async (tx) => {
      await assertStorageRoom(tx, {
        tableId: input.tableId,
        userId: input.userId,
        size,
      });
      await tx
        .insertInto("attachments")
        .values({
          key,
          tableId: input.tableId,
          filename: input.filename,
          mime,
          size,
          width,
          height,
          thumbKey,
          createdBy: input.userId,
          ...(input.stagedShareId
            ? {
                stagedShareId: input.stagedShareId,
                stagedUntil: stagedDeadline(),
              }
            : {}),
        })
        .execute();
    });
  } catch (error) {
    // Stored and then refused by a quota: no row names it, and it goes now
    // rather than at the sweep, which keeps any other failure's.
    if (error instanceof AppError) {
      for (const stored of [key, thumbKey]) {
        if (stored) await files.delete(stored).catch(() => undefined);
      }
    }
    throw error;
  }
  return {
    key,
    filename: input.filename,
    mime,
    size,
    width,
    height,
    thumb: thumbKey !== null,
  };
}

export async function loadAttachmentMeta(
  db: Database,
  keys: readonly string[],
): Promise<
  Map<
    string,
    AttachmentMeta & {
      tableId: string;
      thumbKey: string | null;
      staged: boolean;
    }
  >
> {
  const unique = [...new Set(keys)].filter((key) => ATTACHMENT_KEY.test(key));
  if (unique.length === 0) {
    return new Map();
  }
  const rows = await db
    .selectFrom("attachments")
    .selectAll()
    .where("key", "in", unique)
    .execute();
  return new Map(
    rows.map((row) => [
      row.key,
      {
        key: row.key,
        tableId: row.tableId,
        filename: row.filename,
        mime: row.mime,
        // bigint in PostgreSQL; a file size stays far below 2^53.
        size: Number(row.size),
        width: row.width,
        height: row.height,
        thumb: row.thumbKey !== null,
        thumbKey: row.thumbKey,
        staged: row.stagedShareId !== null,
      },
    ]),
  );
}

/**
 * Refuses keys that were not uploaded to this table. A file a public form's
 * link sent, until its answer claims it, belongs to that link alone (ADR
 * 0062): only that link's answer, `stagedBy`, may name it, and it may name
 * no other file.
 */
export async function assertAttachmentKeys(
  db: Database,
  tableId: string,
  keys: readonly string[],
  stagedBy?: string,
): Promise<void> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) {
    return;
  }
  const rows = await db
    .selectFrom("attachments")
    .select("key")
    .where("tableId", "=", tableId)
    .where("key", "in", unique)
    .where((eb) =>
      stagedBy
        ? eb("stagedShareId", "=", stagedBy)
        : eb("stagedShareId", "is", null),
    )
    .execute();
  if (rows.length !== unique.length) {
    throw new AppError("invalid_attachment");
  }
}

/** The files one cell is written with. */
export type FileCell = {
  /** The row written, when it is there already. */
  rowId?: string | undefined;
  field: string;
  keys: readonly string[];
};

/**
 * Among the cells a write fills, those that name a file their writer may
 * not: one that is no file of this table, or that a form's answer has yet
 * to claim, or that a rule keeps from them. Whoever sees a row opens its
 * files (`visibleToReader`): a writer whom a rule narrows names there the
 * files they sent, those they see on a row, and those the same cell held
 * before, which its history shows them: an undo puts those back.
 */
export async function refusedFileCells<Cell extends FileCell>(
  db: Database,
  engine: EngineCatalog,
  userId: string,
  cells: readonly Cell[],
): Promise<Cell[]> {
  const named = [...new Set(cells.flatMap((cell) => cell.keys))];
  if (named.length === 0) return [];
  const files = await db
    .selectFrom("attachments")
    .select(["key", "createdBy"])
    .where("tableId", "=", engine.table.id)
    .where("key", "in", named)
    .where("stagedShareId", "is", null)
    .execute();
  const known = new Set(files.map((file) => file.key));
  if (!hidesFiles(engine)) {
    return cells.filter((cell) => cell.keys.some((key) => !known.has(key)));
  }
  const reached = new Set(
    files.flatMap((file) => (file.createdBy === userId ? [file.key] : [])),
  );
  const unsent = [...known].filter((key) => !reached.has(key));
  if (unsent.length > 0) {
    for (const key of await filesShown(db, engine, unsent)) reached.add(key);
  }
  const inQuestion = (key: string) => known.has(key) && !reached.has(key);
  const held = await heldBefore(
    db,
    engine,
    cells.flatMap((cell) => placesOf(cell, inQuestion)),
  );
  return cells.filter((cell) => {
    const before = new Set(
      placesOf(cell, inQuestion).flatMap((file) =>
        held.has(place(file)) ? [file.key] : [],
      ),
    );
    return cell.keys.some((key) => !reached.has(key) && !before.has(key));
  });
}

/** A file, and the cell it is in. */
type FilePlace = { rowId: string; field: string; key: string };

const place = (file: FilePlace) => `${file.rowId} ${file.field} ${file.key}`;

/** A cell's files that are `asked` about, where its row is there already. */
function placesOf(
  { rowId, field, keys }: FileCell,
  asked: (key: string) => boolean,
): FilePlace[] {
  if (rowId === undefined) return [];
  return keys.flatMap((key) =>
    asked(key) ? [{ rowId: rowId.toLowerCase(), field, key }] : [],
  );
}

/** Those of these files that their own cell held before, by its history. */
async function heldBefore(
  db: Database,
  engine: EngineCatalog,
  files: readonly FilePlace[],
): Promise<ReadonlySet<string>> {
  if (files.length === 0) return new Set();
  const held = await runStatement<FilePlace>(
    db,
    buildReadFilesHeld({ tableId: engine.table.id, files }),
  );
  return new Set(held.map(place));
}

/** What a field of files takes, when it says so. */
const acceptsOf = (column: EngineColumn): readonly FileKind[] | undefined =>
  column.fieldType === "attachment" ? column.config.accepts : undefined;

/**
 * Among the cells a write fills, those given a file of a kind their field
 * does not take. One the field holds is none of them, on this row or on
 * another its writer sees: a field may be told what it takes once files are
 * there, and they stay, a row's copy included. Nor is one the same cell held
 * before: an undo puts it back.
 */
export async function cellsNotTaking<Cell extends FileCell>(
  db: Database,
  engine: EngineCatalog,
  cells: readonly Cell[],
): Promise<Cell[]> {
  const accepts = new Map(
    engine.table.columns.flatMap((column) => {
      const kinds = acceptsOf(column);
      return kinds ? [[column.name, kinds] as const] : [];
    }),
  );
  const asked = cells.filter((cell) => accepts.has(cell.field));
  const keys = [...new Set(asked.flatMap((cell) => cell.keys))];
  if (keys.length === 0) return [];
  const files = new Map(
    (
      await db
        .selectFrom("attachments")
        .select(["key", "filename", "mime"])
        .where("tableId", "=", engine.table.id)
        .where("key", "in", keys)
        .execute()
    ).map((file) => [file.key, file]),
  );
  // A key that names no file here is refused as such (`refusedFileCells`).
  const strange = (field: string) => (key: string) => {
    const file = files.get(key);
    return file !== undefined && !takesFile(accepts.get(field), file);
  };
  const wrong = asked.flatMap((cell) => {
    const left = cell.keys.filter(strange(cell.field));
    return left.length > 0 ? [{ cell, left }] : [];
  });
  const holds = new Map<string, ReadonlySet<string>>();
  for (const field of new Set(wrong.map(({ cell }) => cell.field))) {
    const there = wrong.flatMap(({ cell, left }) =>
      cell.field === field ? left : [],
    );
    holds.set(field, await filesShown(db, engine, there, field));
  }
  const inQuestion = (field: string) => (key: string) =>
    strange(field)(key) && !holds.get(field)?.has(key);
  const before = await heldBefore(
    db,
    engine,
    wrong.flatMap(({ cell }) => placesOf(cell, inQuestion(cell.field))),
  );
  return wrong.flatMap(({ cell, left }) => {
    const back = new Set(
      placesOf(cell, inQuestion(cell.field)).flatMap((file) =>
        before.has(place(file)) ? [file.key] : [],
      ),
    );
    return left.some((key) => inQuestion(cell.field)(key) && !back.has(key))
      ? [cell]
      : [];
  });
}

/** Whether a rule may keep a file of the engine's table from its reader. */
function hidesFiles(engine: EngineCatalog): boolean {
  const { access, table } = engine;
  if (!access) return false;
  // Whichever field it is: a comment on it may carry one (ADR 0272).
  return (
    access.rowFilter(table.id) !== undefined ||
    access.narrowsFields?.(table.id) === true
  );
}

/**
 * Replaces the keys of files in rows with their metadata, for display.
 * `fields` are those that hold files, each with the table that keeps them
 * (`fieldsHolding`). Only a file of that table has any: another's key
 * reads as an unknown one.
 */
export async function enrichAttachments(
  db: Database,
  fields: ReadonlyMap<string, string>,
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  const keys: string[] = [];
  for (const row of rows) {
    for (const column of fields.keys()) {
      keys.push(...keysIn(ownValue(row, column)));
    }
  }
  if (keys.length === 0) return;
  const meta = await loadAttachmentMeta(db, keys);
  for (const row of rows) {
    for (const [column, tableId] of fields) {
      const value = ownValue(row, column);
      if (value === null || value === undefined) continue;
      row[column] = keysIn(value).map((key) => {
        const stored = meta.get(key);
        const found = stored?.tableId === tableId ? stored : undefined;
        return found
          ? {
              key: found.key,
              label: found.filename,
              filename: found.filename,
              mime: found.mime,
              size: found.size,
              width: found.width,
              height: found.height,
              thumb: found.thumb,
            }
          : {
              key,
              label: key,
              filename: key,
              mime: "application/octet-stream",
              size: 0,
              width: null,
              height: null,
              thumb: false,
            };
      });
    }
  }
}

type HttpDeps = {
  db: Database;
  files: FileStore;
  /** Opens a public form's link, for the files its answers carry. */
  encryptionKey: KeyRing;
  /** The environment's ceiling: it wins over the instance setting (ADR 0083). */
  envMaxBytes?: number;
  /** Uploads read at once, shared with imports and snapshots. */
  uploads: UploadSlots;
};
/**
 * A file is served only from a field the reader may see, on a row they may
 * see, or from a comment they read there (ADR 0272): one that left its cell,
 * whose comment was deleted, or whose row is in the trash, is not. Until
 * the table's file fields have their index, a reader without rules keeps
 * the table's right alone: the check would read the whole table each time.
 */
export async function visibleToReader(
  deps: { db: Database },
  reader: { userId: string; bindings: readonly Binding[] },
  tableId: string,
  key: string,
): Promise<boolean> {
  const { engine } = await readerEngine(deps.db, tableId, reader);
  if (!engine.access && !(await fileFieldsIndexed(deps.db, engine))) {
    return true;
  }
  return (
    (await filesShown(deps.db, engine, [key])).has(key) ||
    (await readsCommentFile(deps.db, engine, key))
  );
}

/**
 * Who calls, or null when nothing names them (a 401). A refusal of who
 * they are (a second factor owed, maintenance) or a failure to read it
 * goes to the server's error handler, which answers it as every other way
 * in does, its code and status kept.
 */
function actorOf(db: Database, request: FastifyRequest) {
  return requestActor(db, request.headers, request.cookies[SESSION_COOKIE]);
}

function deny(reply: FastifyReply, status: number, code?: ErrorCode) {
  return reply.code(status).send(publicErrorBody(status, code));
}

/**
 * What a file's upload or read that failed answers: a rule the
 * administrator set (a refused type), or a store with no room or that
 * could not serve, keeps its own status and code. Anything else is a
 * store that failed.
 */
export function fileFailureStatus(error: unknown): {
  status: number;
  code?: ErrorCode;
} {
  if (error instanceof AppError) {
    return { status: error.status, code: error.code };
  }
  return { status: 500 };
}

/** Every upload slot is taken: try again in a moment. */
export function denyBusy(
  reply: FastifyReply,
  code: "uploads_busy" | "imports_busy" = "uploads_busy",
) {
  return reply
    .header("Retry-After", "5")
    .code(503)
    .send(publicErrorBody(503, code));
}

const uploadQuery = z
  .object({
    tableId: z.uuid(),
    /** The field it is sent for: what that field does not take is refused at once. */
    field: columnNameSchema.optional(),
    /** Sent for a comment, by whoever may write one (ADR 0272). */
    for: z.enum(["comment"]).optional(),
  })
  // A comment's file is of no field, even when the comment is about one.
  .refine((query) => !(query.for && query.field));
const shareParams = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/),
});
const shareQuery = z.object({
  field: columnNameSchema,
  /** The answer it corrects, by its key: a form that is full takes its file. */
  answer: z.uuid().optional(),
});
const shareAccess = z.string().max(200).optional();

/**
 * Reads one file to local disk under the limit in force, as it arrives,
 * then stores it for `owner` and answers with `answer(meta)`. Every slot
 * taken, a form malformed or cut on the way, a file past the limit, or a
 * store that fails: answered here.
 */
async function receiveAttachment(
  deps: HttpDeps,
  request: FastifyRequest,
  reply: FastifyReply,
  owner: {
    tableId: string;
    userId: string;
    stagedShareId?: string;
    accepts?: readonly FileKind[] | undefined;
  },
  answer: (meta: AttachmentMeta) => object,
) {
  const maxBytes = resolveAttachmentMaxBytes(
    await readGateSettings(deps.db),
    deps.envMaxBytes,
  );
  const release = deps.uploads.take(
    owner.stagedShareId
      ? `share:${owner.stagedShareId}`
      : `user:${owner.userId}`,
  );
  if (!release) return denyBusy(reply);
  const received = cutIdleUpload(request.raw, reply.raw);
  const folder = await localFolder("upload");
  try {
    const path = join(folder.path, "upload");
    let file: MultipartFile | undefined;
    try {
      file = await request.file({ limits: { fileSize: maxBytes } });
      if (!file) return await deny(reply, 400);
      await pipeline(
        file.file,
        createWriteStream(path, { flags: "wx", mode: 0o600 }),
      );
    } catch (error) {
      const status = uploadRefusal(error);
      if (status === 500) logFault(request, error, "attachment upload failed");
      else request.log.warn({ err: error }, "attachment upload refused");
      return await deny(reply, status);
    }
    received();
    const { size } = await stat(path);
    if (file.file.truncated) return await deny(reply, 413);
    if (size === 0) return await deny(reply, 400, "attachment_empty");
    let meta: AttachmentMeta;
    try {
      meta = await storeAttachment(deps.db, deps.files, {
        ...owner,
        filename: cleanFilename(sentName(file)),
        path,
        size,
      });
    } catch (error) {
      // A refused type is the administrator's rule, not a broken store; a
      // store that failed, or has no room left, is the operator's.
      const failure = fileFailureStatus(error);
      if (failure.status >= 500) {
        logFault(request, error, "attachment upload failed");
      }
      return await deny(reply, failure.status, failure.code);
    }
    return await reply.send(answer(meta));
  } finally {
    received();
    await folder.remove();
    release();
  }
}

const keyParams = z.object({ key: z.string().regex(ATTACHMENT_KEY) });
const serveQuery = z.object({ download: z.enum(["1"]).optional() });

/** The field of files a caller names, as they see it; null when it is none. */
async function fileFieldOf(
  db: Database,
  table: OpenTable["table"],
  actor: { user: { id: string }; bindings: readonly Binding[] },
  name: string,
): Promise<EngineColumn | null> {
  const { engine } = await readerEngine(db, table, {
    userId: actor.user.id,
    bindings: actor.bindings,
  });
  const column = engine.table.columns.find((item) => item.name === name);
  return column?.fieldType === "attachment" &&
    !engine.access?.hidden(engine.table.id, name)
    ? column
    : null;
}

export async function registerAttachmentRoutes(
  app: FastifyInstance,
  deps: HttpDeps,
): Promise<void> {
  // The most any instance may allow. Each upload is read under the limit
  // in force when it arrives (the setting, then the environment, then
  // 20 MiB), and written to local disk as it comes: a larger file is
  // refused as soon as it passes the limit, and none is held in memory.
  await app.register(multipart, {
    limits: { fileSize: ATTACHMENT_MAX_BYTES_CEILING, files: 1, fields: 4 },
  });

  app.post(
    "/api/attachments",
    declaredRoute({ asks: ["rows.write"], also: ["rows.comment"] }),
    async (request, reply) => {
      const query = uploadQuery.safeParse(request.query);
      if (!query.success) return deny(reply, 400);
      const actor = await actorOf(deps.db, request);
      if (!actor) return deny(reply, 401);
      const opened = await openTable(
        deps.db,
        actor.bindings,
        query.data.tableId,
        query.data.for === "comment" ? "rows.comment" : "rows.write",
      );
      if (typeof opened === "string") return deny(reply, 403);
      const { tableId, field } = query.data;
      const column =
        field === undefined
          ? undefined
          : await fileFieldOf(deps.db, opened.table, actor, field);
      // A field kept from the caller answers as one that is not there.
      if (column === null) return deny(reply, 400, "unknown_column");
      return receiveAttachment(
        deps,
        request,
        reply,
        {
          tableId,
          userId: actor.user.id,
          accepts: column && acceptsOf(column),
        },
        (meta) => meta,
      );
    },
  );

  // A file for a public form's answer, sent before the answer (ADR 0062).
  // The link is its only credential: it must open a form, as its creator,
  // that shows this attachment field and lets them write it. The file
  // waits for that link's answer; nothing serves it until then, and the
  // answer only gets its name, size, and key back.
  app.post(
    "/api/shares/:token/attachments",
    declaredRoute({ exception: "publicLink", asks: ["rows.write", "publish"] }),
    async (request, reply) => {
      const params = shareParams.safeParse(request.params);
      const query = shareQuery.safeParse(request.query);
      const access = shareAccess.safeParse(request.headers["x-share-access"]);
      if (!params.success || !query.success || !access.success)
        return deny(reply, 404);
      let opened: Awaited<ReturnType<typeof openShare>>;
      try {
        opened = await openShare(
          {
            db: deps.db,
            encryptionKey: deps.encryptionKey,
            visitor: async () => {
              const actor = await actorOf(deps.db, request);
              return actor && !actor.scope ? actor.user : null;
            },
          },
          {
            token: params.data.token,
            access: access.data,
            answer: query.data.answer,
          },
          "rows.write",
        );
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        // Their session ended while they answered: the form says so.
        return error.code === "share_signed_out"
          ? deny(reply, 401, error.code)
          : deny(reply, 404);
      }
      if (opened.locked) return deny(reply, 401, "share_password_asked");
      if (!acceptsFormFile(opened, query.data.field)) return deny(reply, 404);
      return receiveAttachment(
        deps,
        request,
        reply,
        {
          tableId: opened.table.id,
          userId: opened.visitor?.id ?? opened.share.createdBy,
          stagedShareId: opened.share.id,
          accepts: opened.engine.table.columns
            .filter((column) => column.name === query.data.field)
            .map(acceptsOf)[0],
        },
        (meta) => ({ key: meta.key, filename: meta.filename, size: meta.size }),
      );
    },
  );

  async function serve(
    request: FastifyRequest,
    reply: FastifyReply,
    thumbnail: boolean,
  ) {
    const params = keyParams.safeParse(request.params);
    if (!params.success) return deny(reply, 404);
    const actor = await actorOf(deps.db, request);
    if (!actor) return deny(reply, 401);
    const meta = (await loadAttachmentMeta(deps.db, [params.data.key])).get(
      params.data.key,
    );
    // A file waiting for a form's answer is no row's yet: nobody reads it.
    if (!meta || meta.staged) return deny(reply, 404);
    const opened = await openTable(
      deps.db,
      actor.bindings,
      meta.tableId,
      "rows.read",
      // A file is part of its row: a token takes it out.
      { reads: true, takesOut: Boolean(actor.scope) },
    );
    if (typeof opened === "string") return deny(reply, 404);
    if (
      !(await visibleToReader(
        deps,
        {
          userId: actor.user.id,
          bindings: readingBindings(actor.scope, actor.bindings),
        },
        meta.tableId,
        meta.key,
      ))
    )
      return deny(reply, 404);
    const objectKey = thumbnail ? meta.thumbKey : meta.key;
    if (!objectKey) return deny(reply, 404);
    let body: Readable;
    try {
      const file = await deps.files.open(objectKey);
      if (!file) return await deny(reply, 404);
      body = file.body;
      reply.header("Content-Length", file.size);
    } catch (error) {
      // A store that failed is no file that is gone: said as what it is.
      logFault(request, error, "attachment download failed");
      const failure = fileFailureStatus(error);
      return deny(reply, failure.status, failure.code);
    }
    const query = serveQuery.safeParse(request.query);
    const forceDownload =
      !thumbnail && query.success && query.data.download === "1";
    const mode = attachmentResponseMode(meta.mime, {
      thumbnail,
      forceDownload,
    });
    reply.header("Content-Type", mode.contentType);
    reply.header(
      "Content-Disposition",
      contentDisposition(meta.filename, mode.inline),
    );
    reply.header("Cross-Origin-Resource-Policy", "same-site");
    if (mode.frame) {
      reply.header("Content-Security-Policy", mode.frame.csp);
      reply.header("X-Frame-Options", mode.frame.frameOptions);
    }
    return reply.send(body);
  }

  app.get(
    "/api/attachments/:key",
    declaredRoute({ asks: ["rows.read"], also: ["data.export"] }),
    (request, reply) => serve(request, reply, false),
  );
  app.get(
    "/api/attachments/:key/thumb",
    declaredRoute({ asks: ["rows.read"], also: ["data.export"] }),
    (request, reply) => serve(request, reply, true),
  );
}
