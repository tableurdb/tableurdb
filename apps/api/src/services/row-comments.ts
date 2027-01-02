/**
 * What is said on a row, and on one of its cells (ADR 0248): a comment on a
 * field follows that field, read, counted and answered by whoever is shown
 * it on the row, and by nobody else.
 */
import {
  AppError,
  type EngineCatalog,
  type EngineColumn,
  parseMentions,
  plainMentions,
  type RowEvent,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type AttachmentMeta, loadAttachmentMeta } from "../attachments.js";
import { assertFilesToCarry, placesShown } from "../data/comment-files.js";
import {
  addComment,
  commentNamed,
  commentPlace,
  type CommentPlace,
  type CommentSource,
  countComments,
  listComments,
  resolveComment,
  storedComment,
  threadPeople,
  updateComment,
} from "../data/comments.js";
import { overOthers } from "../data/over-others.js";
import { rowFollowers } from "../data/row-followers.js";
import {
  assertRowExists,
  assertRowsInScope,
  fieldsShownOnRow,
  visibleFields,
} from "../data/rows.js";
import {
  commentNotifications,
  type NotificationInput,
} from "../notifications.js";
import type { Bus } from "../realtime/bus.js";
import { publishComments } from "../realtime/channels.js";

/** What a comment asks beside the database: the open pages, and the bell. */
export type CommentDeps = {
  db: Database;
  bus: Bus;
  log: (error: unknown, message: string) => void;
  notify: (items: NotificationInput[]) => Promise<void>;
};

/** Once a comment's change is written: the pages open on its table. */
export function announceComments(
  deps: Pick<CommentDeps, "bus" | "log">,
  tableId: string,
): Promise<void> {
  return publishComments(deps.bus, tableId, (error) => {
    deps.log(error, "realtime publish failed");
  });
}

/**
 * What is said of a row its reader may read. It goes from sight with the
 * row, and comes back with it from the trash.
 */
export async function commentsOf(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
) {
  await assertRowsInScope(db, engine, [rowId], "rows.read");
  await assertRowExists(db, engine, rowId);
  const shown = await fieldsShownOnRow(db, engine, rowId);
  const comments = await listComments(
    db,
    engine.table.id,
    rowId,
    shown.map((column) => column.name),
  );
  const described = await describeFiles(
    db,
    engine.table.id,
    comments.map((comment) => comment.files),
  );
  return comments.map((comment, index) => ({
    ...comment,
    files: described[index] ?? [],
  }));
}

/**
 * The files each of these comments carries, as their reader is told of them:
 * one the store has let go since, or that is of another table, is left out.
 */
async function describeFiles(
  db: Database,
  tableId: string,
  comments: ReadonlyArray<readonly string[]>,
): Promise<AttachmentMeta[][]> {
  const known = await loadAttachmentMeta(db, comments.flat());
  return comments.map((keys) =>
    keys.flatMap((key) => {
      const file = known.get(key);
      if (file?.tableId !== tableId) return [];
      const { filename, mime, size, width, height, thumb } = file;
      return [{ key, filename, mime, size, width, height, thumb }];
    }),
  );
}

type NewComment = {
  /** The one its page gave it as it was sent. */
  id?: string | undefined;
  rowId: string;
  authorId: string;
  body: string;
  /** The files it carries, by their keys: those its author sent. */
  files?: readonly string[] | undefined;
  parentId?: string | undefined;
  field?: string | undefined;
  source: CommentSource;
  /** Notes the comment made, in the transaction that writes it. */
  made?: ((tx: Database, id: string) => Promise<void>) | undefined;
};

/**
 * Comments a row, or answers a thread there, and tells whom it concerns.
 * Sent again under its id, its answer lost, it is the one already there, and
 * nobody is told of it again (ADR 0311).
 */
export async function commentOnRow(
  deps: CommentDeps,
  engine: EngineCatalog,
  input: NewComment,
): Promise<{ id: string }> {
  return overOthers(() => commentOnce(deps, engine, input));
}

async function commentOnce(
  deps: CommentDeps,
  engine: EngineCatalog,
  input: NewComment,
): Promise<{ id: string }> {
  const { db } = deps;
  const { id, rowId, authorId, body, files = [], parentId, source } = input;
  const tableId = engine.table.id;
  await assertRowsInScope(db, engine, [rowId], "rows.comment");
  await assertRowExists(db, engine, rowId);
  // A reply is on the field of what it answers.
  const field = parentId
    ? (await commentPlace(db, parentId))?.field
    : input.field;
  const column = field
    ? await commentedField(db, engine, rowId, field)
    : undefined;
  const made = id ? await commentNamed(db, id) : undefined;
  if (id && made) {
    const here =
      made.tableId === tableId &&
      made.rowId === rowId &&
      made.authorId === authorId &&
      made.parentId === (parentId ?? null) &&
      made.columnId === (column?.id ?? null);
    // Someone else's says no more of itself than any id that is not theirs.
    if (!here) throw new AppError("invalid_comment");
    return { id };
  }
  await assertFilesToCarry(db, { tableId, authorId, files });
  const created = await addComment(db, {
    id,
    tableId,
    rowId,
    key: engine.table.external?.key,
    authorId,
    body,
    files,
    parentId,
    columnId: column?.id,
    source,
    made: input.made,
  });
  await announceComments(deps, tableId);
  await deps.notify(
    commentNotifications({
      tableId,
      rowId,
      commentId: created.id,
      field: column?.name,
      authorId,
      mentioned: parseMentions(body),
      thread: parentId ? await threadPeople(db, parentId) : [],
      followers: await rowFollowers(db, { tableId, rowId }),
    }),
  );
  return created;
}

/**
 * Changes what a comment says, and what it carries when `files` is given:
 * those it carried already, and others its author sent.
 */
export async function reviseComment(
  db: Database,
  tableId: string,
  input: {
    commentId: string;
    authorId: string;
    body: string;
    files?: readonly string[] | undefined;
  },
): Promise<void> {
  const { commentId, authorId, body, files } = input;
  if (files) {
    await assertFilesToCarry(db, { tableId, authorId, files, commentId });
  }
  await updateComment(db, commentId, authorId, { body, files });
}

/** Refuses an act on a comment whose row or field is kept from its caller. */
export async function assertCommentReached(
  db: Database,
  engine: EngineCatalog,
  place: CommentPlace,
): Promise<void> {
  await assertRowsInScope(db, engine, [place.rowId], "rows.comment");
  if (place.field !== null) {
    await commentedField(db, engine, place.rowId, place.field);
  }
}

/** Resolves a thread its caller reached, or opens it again. */
export async function settleThread(
  deps: Pick<CommentDeps, "db" | "bus" | "log">,
  tableId: string,
  thread: Parameters<typeof resolveComment>[1],
): Promise<void> {
  await resolveComment(deps.db, thread);
  await announceComments(deps, tableId);
}

/** The field of a row a comment names, or a refusal: the reader's own. */
export async function commentedField(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
  field: string,
): Promise<EngineColumn> {
  const shown = await fieldsShownOnRow(db, engine, rowId);
  const column = shown.find((item) => item.name === field);
  if (!column) throw new AppError("unknown_column");
  return column;
}

/** A comment as those told of it outside the page read it. */
export type ToldComment = {
  id: string;
  /** The first comment of its thread; none, it is that one. */
  replyTo: string | null;
  field: EngineColumn | null;
  /** Its mentions as their names. */
  text: string;
  files: AttachmentMeta[];
  /** Who wrote it, or resolved its thread. */
  by: string;
};

/**
 * The comment an event is of, as this reader may be told of it: nothing of
 * one on a field they are not shown on that row, of a field in the trash, of
 * one deleted since, or of a thread opened again since it was resolved. The
 * caller holds the row itself to their rules.
 */
export async function commentTold(
  db: Database,
  engine: EngineCatalog,
  event: Pick<RowEvent, "event" | "comment"> & { rowId: string },
): Promise<ToldComment | null> {
  if (!event.comment) return null;
  const found = await storedComment(db, event.comment.id);
  if (found?.tableId !== engine.table.id || found.rowId !== event.rowId) {
    return null;
  }
  const resolved = event.event === "comment_resolved";
  if (resolved && found.resolvedAt === null) return null;
  let field: EngineColumn | null = null;
  if (found.columnId !== null) {
    const shown = await fieldsShownOnRow(db, engine, event.rowId);
    field = shown.find((column) => column.id === found.columnId) ?? null;
    if (!field) return null;
  }
  const [files = []] = await describeFiles(db, found.tableId, [found.files]);
  return {
    id: found.id,
    replyTo: found.parentId,
    field,
    text: plainMentions(found.body),
    files,
    by: (resolved ? found.resolver : found.author) ?? "",
  };
}

/**
 * How many comments each of these rows holds, and how many of an open
 * thread each of their cells does: a cell whose threads are all resolved
 * has nothing left to say of itself.
 */
export async function commentCounts(
  db: Database,
  engine: EngineCatalog,
  rowIds: readonly string[],
): Promise<{
  counts: Record<string, number>;
  cells: Record<string, Record<string, number>>;
}> {
  const fields =
    visibleFields(engine) ?? engine.table.columns.map((column) => column.name);
  const found = await placesShown(
    db,
    engine,
    await countComments(db, engine.table.id, rowIds, fields),
  );
  const counts = new Map<string, number>();
  const cells = new Map<string, Map<string, number>>();
  for (const { rowId, field, count, open } of found) {
    counts.set(rowId, (counts.get(rowId) ?? 0) + count);
    if (field === null || open === 0) continue;
    const ofRow = cells.get(rowId) ?? new Map<string, number>();
    cells.set(rowId, ofRow.set(field, open));
  }
  return {
    counts: Object.fromEntries(counts),
    cells: Object.fromEntries(
      [...cells].map(([rowId, ofRow]) => [rowId, Object.fromEntries(ofRow)]),
    ),
  };
}
