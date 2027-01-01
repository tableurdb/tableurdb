/**
 * What is said of a record, for a program (ADR 0264): read as the record is,
 * written in the name of whom its token acts for, and told to the same
 * people as a comment written in the page.
 */
import { AppError, invalidInputFromZod, plainMentions } from "@tableurdb/core";
import { commentPlace } from "../data/comments.js";
import {
  assertCommentReached,
  type CommentDeps,
  commentOnRow,
  commentsOf,
  settleThread,
} from "../services/row-comments.js";
import { commentBodySchema, resolveBodySchema } from "./comment-bodies.js";
import { onceByKey } from "./creation-key.js";
import { engineFor, scopeFor, tableFor } from "./operations.js";
import type { Actor, PublicApiDeps } from "./types.js";

export type CommentApiDeps = PublicApiDeps & Pick<CommentDeps, "notify">;

/** The latest comments of a record, oldest first; a deleted one is left out. */
export async function listRecordComments(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  recordId: string,
) {
  const table = await tableFor(deps, actor, tableId, "rows.read");
  const { engine } = await engineFor(deps, actor, table);
  const comments = await commentsOf(deps.db, engine, recordId);
  return {
    comments: comments
      .filter((comment) => !comment.deleted)
      .map((comment) => ({
        id: comment.id,
        replyTo: comment.parentId,
        field: comment.field,
        text: plainMentions(comment.body),
        files: comment.files.map(({ key, filename, mime, size }) => ({
          key,
          filename,
          mime,
          size,
        })),
        author: comment.displayName,
        authorId: comment.authorId,
        createdTime: comment.createdAt,
        lastModifiedTime: comment.updatedAt,
        resolvedTime: comment.resolvedAt,
        resolvedBy: comment.resolvedByName,
      })),
  };
}

export async function addRecordComment(
  deps: CommentApiDeps,
  actor: Actor,
  tableId: string,
  recordId: string,
  bodyInput: unknown,
  /** The caller's own name for this request, which it may send again. */
  key?: string,
): Promise<{ id: string; replayed?: true }> {
  const body = commentBodySchema.safeParse(bodyInput);
  if (!body.success) throw invalidInputFromZod(body.error, "invalid_body");
  const { text = "", files, replyTo, field } = body.data;
  if (!text && !files?.length) {
    throw new AppError("invalid_body", "text: a comment says something");
  }
  if (replyTo !== undefined && field !== undefined) {
    throw new AppError(
      "invalid_body",
      "field: a reply is about what it answers",
    );
  }
  const table = await tableFor(deps, actor, tableId, "rows.comment");
  const { engine } = await scopeFor(deps, actor, table);
  const say = (made?: Parameters<typeof commentOnRow>[2]["made"]) =>
    commentOnRow(deps, engine, {
      rowId: recordId,
      authorId: actor.user.id,
      body: text,
      files,
      parentId: replyTo,
      field,
      source: "api",
      made,
    });
  if (key === undefined) return say();
  const { rowIds, replayed } = await onceByKey(
    deps.db,
    {
      userId: actor.user.id,
      key,
      request: [table.id, recordId, "comment", body.data],
    },
    async (note) => {
      const { id } = await say((tx, made) => note(tx, { rowIds: [made] }));
      return [id];
    },
  );
  const [id] = rowIds;
  if (id === undefined) throw new AppError("creation_unsettled");
  return { id, ...(replayed ? { replayed } : {}) };
}

/** Resolves a thread, named by its first comment, or opens it again. */
export async function resolveRecordComment(
  deps: CommentApiDeps,
  actor: Actor,
  tableId: string,
  commentId: string,
  bodyInput: unknown,
): Promise<{ id: string; resolved: boolean }> {
  const body = resolveBodySchema.safeParse(bodyInput ?? {});
  if (!body.success) throw invalidInputFromZod(body.error, "invalid_body");
  const { resolved } = body.data;
  const table = await tableFor(deps, actor, tableId, "rows.comment");
  const place = await commentPlace(deps.db, commentId);
  if (place?.tableId !== table.id) throw new AppError("not_found");
  const { engine } = await scopeFor(deps, actor, table);
  await assertCommentReached(deps.db, engine, place);
  await settleThread(deps, table.id, {
    commentId,
    userId: actor.user.id,
    resolved,
    source: "api",
  });
  return { id: commentId, resolved };
}
