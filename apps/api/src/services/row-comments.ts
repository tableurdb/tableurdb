/**
 * What is said on a row, and on one of its cells (ADR 0248): a comment on a
 * field follows that field, read, counted and answered by whoever is shown
 * it on the row, and by nobody else.
 */
import {
  AppError,
  type EngineCatalog,
  type EngineColumn,
  plainMentions,
  type RowEvent,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import {
  type CommentCount,
  countComments,
  storedComment,
} from "../data/comments.js";
import { fieldsShownOnRow, shownAmong, visibleFields } from "../data/rows.js";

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
  return {
    id: found.id,
    replyTo: found.parentId,
    field,
    text: plainMentions(found.body),
    by: (resolved ? found.resolver : found.author) ?? "",
  };
}

/** Of these counts, those on a field its reader is shown on that very row. */
async function countsShown(
  db: Database,
  engine: EngineCatalog,
  found: readonly CommentCount[],
): Promise<readonly CommentCount[]> {
  const access = engine.access;
  if (!access?.shownOn) return found;
  const kept = new Map<string, ReadonlySet<string>>();
  for (const field of new Set(found.map((item) => item.field))) {
    const rule = field && access.shownOn(engine.table.id, field);
    if (!rule) continue;
    const rowIds = found
      .filter((item) => item.field === field)
      .map((item) => item.rowId);
    kept.set(field, new Set(await shownAmong(db, engine)(rule, rowIds)));
  }
  return found.filter(
    ({ field, rowId }) =>
      field === null || (kept.get(field)?.has(rowId) ?? true),
  );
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
  const found = await countsShown(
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
