import { isRelationType, isWritableType } from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";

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
