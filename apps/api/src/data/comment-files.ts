/**
 * The files comments carry (ADR 0272): a comment names them by their keys, as
 * a cell of files does. Whoever reads the comment reads them; deleted, it lets
 * them go.
 */
import { AppError, type EngineCatalog, MAX_READ_LIMIT } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { sqlArray } from "../auth/delegated.js";
import type { TableRow } from "./engine.js";
import { readByIds, shownAmong, visibleFields } from "./rows.js";

/**
 * Every file a comment of this table still carries, or those alone whose row
 * is there (`onRowsThere`): a row in the trash is in the change trail, and lets
 * go of what is said of it as of its cells' files (ADR 0136). A client's rows
 * are in their database, where nobody can say here which are gone.
 */
export async function filesInComments(
  db: Database,
  table: Pick<TableRow, "id" | "physicalName" | "storage">,
  { onRowsThere = false } = {},
): Promise<string[]> {
  const there =
    onRowsThere && table.storage === "native"
      ? sql`and exists (
          select from ${sql.table(table.physicalName)} as kept
           where kept.id = comments.row_id::uuid
        )`
      : sql``;
  const found = await sql<{ key: string }>`
    select distinct unnest(files) as key
      from comments
     where table_id = ${table.id}
       and deleted_at is null
       and files <> '{}'
       ${there}
  `.execute(db);
  return found.rows.map((row) => row.key);
}

/** A row, and the field of it a comment is about; none, the row. */
type Place = { rowId: string; field: string | null };

/**
 * Of these places of the engine's table, those on a field its reader is shown
 * on that very row (ADR 0144).
 */
export async function placesShown<At extends Place>(
  db: Database,
  engine: EngineCatalog,
  places: readonly At[],
): Promise<readonly At[]> {
  const access = engine.access;
  if (!access?.shownOn) return places;
  const kept = new Map<string, ReadonlySet<string>>();
  for (const field of new Set(places.map((item) => item.field))) {
    const rule = field && access.shownOn(engine.table.id, field);
    if (!rule) continue;
    const rowIds = places
      .filter((item) => item.field === field)
      .map((item) => item.rowId);
    kept.set(field, new Set(await shownAmong(db, engine)(rule, rowIds)));
  }
  return places.filter(
    ({ field, rowId }) =>
      field === null || (kept.get(field)?.has(rowId) ?? true),
  );
}

/**
 * Whether the engine's reader reads a comment that carries this file: one on a
 * row that is there and that they read, about it or about a field they are
 * shown on it.
 */
export async function readsCommentFile(
  db: Database,
  engine: EngineCatalog,
  key: string,
): Promise<boolean> {
  const fields =
    visibleFields(engine) ?? engine.table.columns.map((column) => column.name);
  const places = await placesOfFile(db, engine.table.id, key, fields);
  if (places.length === 0) return false;
  const rowIds = [...new Set(places.map((place) => place.rowId))];
  const read = new Set(
    (await readByIds(db, engine, rowIds, "UTC", [])).map((row) => row.id),
  );
  const shown = await placesShown(
    db,
    engine,
    places.filter((place) => read.has(place.rowId)),
  );
  return shown.length > 0;
}

/** Where a file is carried, on the row alone or on one of these `fields`. */
async function placesOfFile(
  db: Database,
  tableId: string,
  key: string,
  fields: readonly string[],
): Promise<Place[]> {
  return db
    .selectFrom("comments as c")
    .leftJoin("dataColumns as f", "f.id", "c.columnId")
    .select(["c.rowId", "f.name as field"])
    .distinct()
    .where("c.tableId", "=", tableId)
    .where("c.deletedAt", "is", null)
    .where(sql<boolean>`c.files <> '{}' and c.files @> array[${key}]::text[]`)
    .where(
      sql<boolean>`(c.column_id is null or f.name = any(${sqlArray(fields, "text")}))`,
    )
    .limit(MAX_READ_LIMIT)
    .execute();
}

/**
 * Refuses a comment a file its author did not send to this table, unless it
 * carried it already: naming a file shows it to whoever reads the comment. One
 * sent to a form belongs to its answer (ADR 0062).
 */
export async function assertFilesToCarry(
  db: Database,
  input: {
    tableId: string;
    authorId: string;
    files: readonly string[];
    /** The comment they are for, when it is there. */
    commentId?: string;
  },
): Promise<void> {
  if (input.files.length === 0) return;
  const carried = input.commentId
    ? ((
        await db
          .selectFrom("comments")
          .select("files")
          .where("id", "=", input.commentId)
          .executeTakeFirst()
      )?.files ?? [])
    : [];
  const added = input.files.filter((key) => !carried.includes(key));
  if (added.length === 0) return;
  const sent = await db
    .selectFrom("attachments")
    .select("key")
    .where("key", "in", added)
    .where("tableId", "=", input.tableId)
    .where("createdBy", "=", input.authorId)
    .where("stagedShareId", "is", null)
    .execute();
  if (sent.length !== new Set(added).size) {
    throw new AppError("invalid_attachment");
  }
}
