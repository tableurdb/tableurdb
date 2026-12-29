import { isRelationType, isWritableType } from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";
import { type CommentDraft, saysSomething } from "../../lib/unsent-words";

/**
 * Whether the trail holds what this field was: what a person writes in it,
 * and the rows it links. A value worked out from others, or written by
 * TableurDB itself, changes without an entry of its own.
 */
export function keepsHistory(column: Pick<CatalogColumn, "fieldType">) {
  return isWritableType(column.fieldType) || isRelationType(column.fieldType);
}

/**
 * The threads of a row said of one field, or all of them: a reply follows
 * what it answers, wherever that is.
 */
export function threadsAbout<
  Comment extends { parentId: string | null; field: string | null },
>(comments: readonly Comment[], field: string | null): Comment[] {
  return comments.filter(
    (comment) =>
      !comment.parentId && (field === null || comment.field === field),
  );
}

/**
 * A comment begun, as it goes on from `field`, or from the whole row: its
 * words follow, and it answers a thread only from where that was chosen. A
 * reply is on the field of what it answers, which others may read: words
 * meant for another field are not sent there.
 */
export function draftOn(
  draft: CommentDraft,
  field: string | null,
): CommentDraft {
  return draft.field === field ? draft : { ...draft, replyTo: null, field };
}

/**
 * The field the comments shown are about: none once it is gone, unless words
 * are being written on it. They stay its own, for their writer to say where
 * they go, rather than be sent on the whole row.
 */
export function fieldAbout(
  asked: string | null,
  shown: ReadonlyArray<Pick<CatalogColumn, "name">>,
  draft: CommentDraft,
): string | null {
  if (shown.some((column) => column.name === asked)) return asked;
  return saysSomething(draft) && draft.field === asked ? asked : null;
}
