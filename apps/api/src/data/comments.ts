import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { AppError, ceilingOf, type RowEvent } from "@tableurdb/core";
import { sqlArray } from "../auth/delegated.js";
import { addJob, type SqlExecutor, TASKS } from "../queue/jobs.js";
import { holdKey } from "../sources/row-key.js";
import { ReadMoved } from "./over-others.js";

/** Comments of a row listed at once: its latest, oldest first. */
const MAX_COMMENTS_LISTED = ceilingOf("comments.listed");

/** Where a comment comes from, as an event says it: a program knows its own. */
export type CommentSource = "web" | "api";

/** People of a thread told of a reply: those who spoke last. */
const MAX_PEOPLE_TOLD = ceilingOf("comments.people_told");

/**
 * Whether a comment is on its row alone, or on one of these fields: said of
 * one the reader is not shown, or of one in the trash, it goes from sight
 * with it. `f` is the comment's field.
 */
function onFields(fields: readonly string[]) {
  return sql<boolean>`(c.column_id is null or f.name = any(${sqlArray(fields, "text")}))`;
}

/** A row's comments, those on a field among the `fields` its reader is shown. */
export async function listComments(
  db: Database,
  tableId: string,
  rowId: string,
  fields: readonly string[],
) {
  const rows = await db
    .selectFrom("comments as c")
    .innerJoin("users as u", "u.id", "c.authorId")
    .leftJoin("users as r", "r.id", "c.resolvedBy")
    .leftJoin("dataColumns as f", "f.id", "c.columnId")
    .select([
      "c.id",
      "c.body",
      "c.files",
      "c.parentId",
      "c.authorId",
      "c.createdAt",
      "c.updatedAt",
      "c.deletedAt",
      "c.resolvedAt",
      "u.displayName",
      "r.displayName as resolvedByName",
      "f.name as field",
    ])
    .where("c.tableId", "=", tableId)
    .where("c.rowId", "=", rowId)
    .where(onFields(fields))
    // The latest ones, when a row has more than are listed: the oldest
    // five hundred hid what was just said.
    .orderBy("c.createdAt", "desc")
    .orderBy("c.id", "desc")
    .limit(MAX_COMMENTS_LISTED)
    .execute();
  return rows.reverse().map((row) => ({
    id: row.id,
    body: row.deletedAt ? "" : row.body,
    /** The files it carries, by their keys. */
    files: row.deletedAt ? [] : row.files,
    parentId: row.parentId,
    /** The field it is about, by name; none, the row. */
    field: row.field,
    authorId: row.authorId,
    displayName: row.displayName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt?.toISOString() ?? null,
    deleted: row.deletedAt !== null,
    // A thread is resolved on its first comment; who did may be gone.
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedByName: row.resolvedAt ? row.resolvedByName : null,
  }));
}

/** How many comments one row holds on one field, or on none of them. */
export type CommentCount = {
  rowId: string;
  field: string | null;
  count: number;
  /** Of these, those of a thread nobody has resolved. */
  open: number;
};

/** The comments of these rows, counted by row and by field. */
export async function countComments(
  db: Database,
  tableId: string,
  rowIds: readonly string[],
  fields: readonly string[],
): Promise<CommentCount[]> {
  if (rowIds.length === 0) return [];
  return (
    db
      .selectFrom("comments as c")
      .leftJoin("dataColumns as f", "f.id", "c.columnId")
      // A thread is resolved on its first comment. Once that one is deleted
      // nobody can answer or resolve what is left, which asks for nothing.
      .leftJoin("comments as p", "p.id", "c.parentId")
      .select([
        "c.rowId",
        "f.name as field",
        sql<number>`count(*)::int`.as("count"),
        sql<number>`(count(*) filter (where (case when c.parent_id is null then c.resolved_at else coalesce(p.resolved_at, p.deleted_at) end) is null))::int`.as(
          "open",
        ),
      ])
      .where("c.tableId", "=", tableId)
      .where("c.rowId", "in", [...rowIds])
      .where("c.deletedAt", "is", null)
      .where(onFields(fields))
      .groupBy(["c.rowId", "f.name"])
      .execute()
  );
}

/**
 * Who speaks in a thread, named by its first comment, and whether they
 * began it. Whoever deleted all they said there has left it.
 */
export async function threadPeople(
  db: Database,
  threadId: string,
): Promise<Array<{ userId: string; began: boolean }>> {
  const rows = await db
    .selectFrom("comments")
    .select(["authorId", sql<boolean>`bool_or(parent_id is null)`.as("began")])
    .where((eb) =>
      eb.or([eb("id", "=", threadId), eb("parentId", "=", threadId)]),
    )
    .where("deletedAt", "is", null)
    .groupBy("authorId")
    .orderBy(sql`max(created_at)`, "desc")
    .limit(MAX_PEOPLE_TOLD)
    .execute();
  return rows.map((row) => ({ userId: row.authorId, began: row.began }));
}

/** Where a comment is: its table, its row, and the field it is about, if any. */
export type CommentPlace = {
  tableId: string;
  rowId: string;
  field: string | null;
};

export async function commentPlace(
  db: Database,
  commentId: string,
): Promise<CommentPlace | undefined> {
  return db
    .selectFrom("comments as c")
    .leftJoin("dataColumns as f", "f.id", "c.columnId")
    .select(["c.tableId", "c.rowId", "f.name as field"])
    .where("c.id", "=", commentId)
    .executeTakeFirst();
}

/**
 * Resolves a thread, or opens it again: said of its first comment, by
 * anyone who may comment on the row. A reply is no thread, and a deleted
 * comment keeps none. Resolving what is resolved, or opening what is
 * open, changes nothing: the first to do it stays the one who did.
 */
export async function resolveComment(
  db: Database,
  input: {
    commentId: string;
    userId: string;
    resolved: boolean;
    /** The page unless said. */
    source?: CommentSource;
  },
): Promise<void> {
  const thread = await db
    .selectFrom("comments as c")
    .innerJoin("dataTables as t", "t.id", "c.tableId")
    .select(["c.parentId", "c.deletedAt", "c.tableId", "c.rowId"])
    .select("t.externalKey as key")
    .where("c.id", "=", input.commentId)
    .executeTakeFirst();
  if (!thread || thread.parentId !== null || thread.deletedAt !== null) {
    throw new AppError("invalid_comment");
  }
  const { tableId, rowId } = thread;
  const key = thread.key ?? undefined;
  await db.transaction().execute(async (tx) => {
    const changed = await tx
      .updateTable("comments")
      .set(
        input.resolved
          ? { resolvedAt: new Date(), resolvedBy: input.userId }
          : { resolvedAt: null, resolvedBy: null },
      )
      .where("id", "=", input.commentId)
      .where("deletedAt", "is", null)
      .where("resolvedAt", input.resolved ? "is" : "is not", null)
      .returning("id")
      .execute();
    if (input.resolved && changed.length > 0) {
      await tellComment(tx, {
        event: "comment_resolved",
        source: input.source ?? "web",
        tableId,
        rowId,
        key,
        actorId: input.userId,
        comment: { id: input.commentId },
      });
    }
  });
}

/**
 * Tells the table's webhooks and automations of a comment, once it commits.
 * The event names it and says nothing of what it holds: each reads it as its
 * own author may (`commentTold`).
 */
async function tellComment(
  tx: SqlExecutor,
  event: Pick<RowEvent, "tableId" | "rowId" | "key" | "actorId" | "comment"> & {
    event: "comment" | "comment_resolved";
    source: CommentSource;
  },
): Promise<void> {
  await addJob(tx, TASKS.rowEvents, {
    event: {
      ...event,
      at: new Date().toISOString(),
    } satisfies RowEvent,
  });
}

/** A comment by its id, whoever asks: `commentTold` says who may. */
export async function storedComment(db: Database, commentId: string) {
  return db
    .selectFrom("comments as c")
    .innerJoin("users as u", "u.id", "c.authorId")
    .leftJoin("users as r", "r.id", "c.resolvedBy")
    .select([
      "c.id",
      "c.tableId",
      "c.rowId",
      "c.body",
      "c.files",
      "c.parentId",
      "c.columnId",
      "c.resolvedAt",
      "u.displayName as author",
      "r.displayName as resolver",
    ])
    .where("c.id", "=", commentId)
    .where("c.deletedAt", "is", null)
    .executeTakeFirst();
}

/** Who made the comment that bears this id, and where; none does yet. */
export async function commentNamed(db: Database, id: string) {
  return db
    .selectFrom("comments")
    .select(["tableId", "rowId", "authorId", "parentId", "columnId"])
    .where("id", "=", id)
    .executeTakeFirst();
}

/** The last comments of a table, or the last threads resolved there. */
export async function lastComments(
  db: Database,
  tableId: string,
  on: "added" | "resolved",
  limit: number,
): Promise<Array<{ id: string; rowId: string }>> {
  const list = db
    .selectFrom("comments")
    .select(["id", "rowId"])
    .where("tableId", "=", tableId)
    .where("deletedAt", "is", null)
    .limit(limit);
  return on === "added"
    ? list.orderBy("createdAt", "desc").execute()
    : list
        .where("resolvedAt", "is not", null)
        .orderBy("resolvedAt", "desc")
        .execute();
}

/** Adds a comment; refused (`ReadMoved`) where its `id` was taken meanwhile. */
export async function addComment(
  db: Database,
  input: {
    /** The one its page gave it; without it, one is made for it. */
    id?: string | undefined;
    tableId: string;
    rowId: string;
    /** The key a client's row was read by (`holdKey`). */
    key?: readonly string[] | undefined;
    authorId: string;
    body: string;
    /** The files it carries, already found its author's to give. */
    files?: readonly string[];
    parentId?: string;
    /** The field it is about; a reply takes that of what it answers. */
    columnId?: string;
    /** The page unless said. */
    source?: CommentSource;
    /** Notes the comment made, in the transaction that writes it. */
    made?: ((tx: Database, id: string) => Promise<void>) | undefined;
  },
) {
  let columnId = input.columnId ?? null;
  if (input.parentId) {
    const parent = await db
      .selectFrom("comments")
      .select(["tableId", "rowId", "parentId", "deletedAt", "columnId"])
      .where("id", "=", input.parentId)
      .executeTakeFirst();
    if (
      !parent ||
      parent.tableId !== input.tableId ||
      parent.rowId !== input.rowId ||
      parent.parentId ||
      parent.deletedAt
    ) {
      throw new AppError("invalid_comment");
    }
    columnId = parent.columnId;
  }
  return db.transaction().execute(async (tx) => {
    await holdKey(tx, input.tableId, input.key);
    const inserted = await tx
      .insertInto("comments")
      .values({
        ...(input.id ? { id: input.id } : {}),
        tableId: input.tableId,
        rowId: input.rowId,
        authorId: input.authorId,
        body: input.body,
        files: sqlArray(input.files ?? [], "text"),
        parentId: input.parentId ?? null,
        columnId,
      })
      // Sent twice at once: the other one is made by now.
      .onConflict((conflict) => conflict.column("id").doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!inserted) {
      throw new ReadMoved();
    }
    await input.made?.(tx, inserted.id);
    // Someone has more to say: a reply opens a resolved thread again.
    if (input.parentId) {
      await tx
        .updateTable("comments")
        .set({ resolvedAt: null, resolvedBy: null })
        .where("id", "=", input.parentId)
        .where("resolvedAt", "is not", null)
        .execute();
    }
    await tellComment(tx, {
      event: "comment",
      source: input.source ?? "web",
      tableId: input.tableId,
      rowId: input.rowId,
      key: input.key,
      actorId: input.authorId,
      comment: { id: inserted.id },
    });
    return { id: inserted.id };
  });
}

export async function updateComment(
  db: Database,
  commentId: string,
  userId: string,
  { body, files }: { body: string; files?: readonly string[] | undefined },
) {
  const updated = await db
    .updateTable("comments")
    .set({
      body,
      updatedAt: new Date(),
      ...(files ? { files: sqlArray(files, "text") } : {}),
    })
    .where("id", "=", commentId)
    .where("authorId", "=", userId)
    .where("deletedAt", "is", null)
    .returning("id")
    .execute();
  if (updated.length === 0) {
    throw new AppError("access_denied");
  }
}

/**
 * Soft delete keeps the thread shape; the body is no longer served, and the
 * files it carried are let go.
 */
export async function deleteComment(
  db: Database,
  commentId: string,
  userId: string,
  owner: boolean,
) {
  let query = db
    .updateTable("comments")
    .set({ deletedAt: new Date() })
    .where("id", "=", commentId)
    .where("deletedAt", "is", null);
  if (!owner) query = query.where("authorId", "=", userId);
  const updated = await query.returning("id").execute();
  if (updated.length === 0) {
    throw new AppError("access_denied");
  }
}
