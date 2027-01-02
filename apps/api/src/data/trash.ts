import { isAdminOf } from "../auth/instance-roles.js";
import {
  AppError,
  describeColumns,
  isHomeTable,
  purgeCutoff,
  purgeDate,
  REMOVED_FIELD,
  restoredName,
  type TrashItem,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { deleteFiles, type FileStore } from "../files/index.js";
import { readSettings } from "../settings.js";
import { type AuditTx, withAudit } from "./audit-context.js";
import { changeFields, tablesLinkedTo } from "./column-lock.js";
import {
  assembleEngine,
  type CatalogRows,
  columnConfig,
  type ColumnRow,
  loadCatalogRows,
  type TableRow,
} from "./engine.js";
import { assertFollowable } from "./field-stamps.js";
import { named } from "./dashboards.js";
import {
  liveBase,
  liveColumn,
  liveDashboard,
  liveFolder,
  liveTable,
} from "./live.js";
import {
  assertRowsNamed,
  dependents,
  conversionRunning,
  loadBaseRows,
  nextPrimary,
  ownColumns,
  PRIMARY_TYPES,
  purgeColumn,
} from "./schema-ops.js";
import { queueSortIndexes } from "./sort-indexes.js";
import { removeBase, removeTable } from "./tables.js";
import { keepLinkAbove, type ViewRow } from "./views.js";

/* ------------------------------------------------------------------ */
/* Moving to the trash                                                 */
/* ------------------------------------------------------------------ */

/** Hides a base and everything in it. Nothing is dropped until the purge. */
export async function trashBase(
  db: Database,
  userId: string,
  baseId: string,
): Promise<{ name: string; purgeAt: Date }> {
  const done = await withAudit(db, { userId, source: "web" }, (tx) =>
    tx
      .updateTable("bases")
      .set({ deletedAt: new Date(), deletedBy: userId })
      .where("id", "=", baseId)
      .where(liveBase())
      .returning(["name", "deletedAt"])
      .executeTakeFirst(),
  );
  if (!done) throw new AppError("no_row");
  const days = (await readSettings(db)).trashDays;
  return {
    name: done.name,
    purgeAt: purgeDate(done.deletedAt ?? new Date(), days),
  };
}

/**
 * Hides a table. Link fields of other tables that point to it go to the
 * trash with it, marked so that they come back with it; their lookups
 * read as empty meanwhile. Returns the tables whose fields changed.
 */
export async function trashTable(
  db: Database,
  userId: string,
  table: TableRow,
): Promise<{ affected: string[] }> {
  return withAudit(
    db,
    { userId, tableId: table.id, source: "web" },
    async (tx) => {
      const now = new Date();
      const done = await tx
        .updateTable("dataTables")
        .set({ deletedAt: now, deletedBy: userId })
        .where("id", "=", table.id)
        .where(liveTable())
        .returning("id")
        .executeTakeFirst();
      if (!done) throw new AppError("no_row");
      const hidden = await tx
        .updateTable("dataColumns")
        .set({ deletedAt: now, deletedBy: userId, deletedWith: table.id })
        .where("id", "in", (eb) =>
          eb
            .selectFrom("relations")
            .select("fromColumnId")
            .where("toTableId", "=", table.id),
        )
        .where("tableId", "<>", table.id)
        .where(liveColumn())
        .returning("tableId")
        .execute();
      return { affected: [...new Set(hidden.map((row) => row.tableId))] };
    },
  );
}

/**
 * What a field's deletion takes: the field, the other side of a two-way
 * link with it, and the fields that read either, which hold it back.
 */
export function goingWith(
  rows: CatalogRows,
  tableId: string,
  name: string,
): { column: ColumnRow; inverse?: ColumnRow; blocking: ColumnRow[] } {
  const column = ownColumns(rows, tableId).find((item) => item.name === name);
  if (!column) {
    throw new AppError("unknown_column", name);
  }
  const relation = rows.relations.find(
    (item) => item.fromColumnId === column.id,
  );
  const inverse =
    relation?.inverseColumnId && !columnConfig(column).inverseOf
      ? rows.columns.find((item) => item.id === relation.inverseColumnId)
      : undefined;
  return {
    column,
    ...(inverse ? { inverse } : {}),
    blocking: [
      ...dependents(rows, tableId, column),
      ...(inverse
        ? dependents(rows, inverse.tableId, inverse).filter(
            (item) => item.id !== column.id,
          )
        : []),
    ],
  };
}

/**
 * Hides a field, and the other side of a two-way link with it. Refused
 * while a formula, lookup, or rollup still reads it, on either side. `views`:
 * whether some of its table's were written again (`keepLinkAbove`).
 */
export async function trashColumn(
  db: Database,
  userId: string,
  table: TableRow,
  name: string,
  /** Which fields may be named to them, in a refusal. */
  mayName: (field: { tableId: string; name: string }) => boolean = () => true,
): Promise<{ affected: string[]; views: boolean }> {
  return changeFields(
    db,
    {
      userId,
      tableId: table.id,
      source: "web",
      // Theirs may read it through their link, or hold its other side.
      too: await tablesLinkedTo(db, table.id),
    },
    async (tx) => {
      const rows = await loadBaseRows(tx, table.baseId);
      const own = ownColumns(rows, table.id);
      const { column, inverse, blocking } = goingWith(rows, table.id, name);
      if (await conversionRunning(tx, table.id)) {
        throw new AppError("table_converting");
      }
      if (blocking.length > 0) {
        const named = blocking.filter(mayName);
        throw named.length > 0
          ? new AppError(
              "column_in_use",
              named.map((item) => item.label).join(", "),
            )
          : new AppError("column_in_use_elsewhere");
      }
      // What is shown of a client's table is a choice among its columns, and
      // may hold none that can.
      if (table.storage !== "external" || isHomeTable(table)) {
        assertRowsNamed(own, column);
      }
      const views = await keepLinkAbove(
        tx,
        assembleEngine(table.id, rows, () => true),
        column.name,
      );
      const now = new Date();
      await tx
        .updateTable("dataColumns")
        .set({ deletedAt: now, deletedBy: userId, isPrimary: false })
        .where("id", "=", column.id)
        .execute();
      if (inverse) {
        await tx
          .updateTable("dataColumns")
          .set({ deletedAt: now, deletedBy: userId, deletedWith: column.id })
          .where("id", "=", inverse.id)
          .where(liveColumn())
          .execute();
      }
      if (column.isPrimary) {
        const next = nextPrimary(own, column);
        if (next) {
          await tx
            .updateTable("dataColumns")
            .set({ isPrimary: true })
            .where("id", "=", next.id)
            .execute();
        }
      }
      return { affected: inverse ? [inverse.tableId] : [], views };
    },
  );
}

/* ------------------------------------------------------------------ */
/* Restoring                                                           */
/* ------------------------------------------------------------------ */

async function liveLabels(db: Database, tableId: string): Promise<string[]> {
  const rows = await db
    .selectFrom("dataColumns")
    .select("label")
    .where("tableId", "=", tableId)
    .where(liveColumn())
    .execute();
  return rows.map((row) => row.label);
}

/** Brings back fields that went to the trash with `ownerId`, renaming clashes. */
async function restoreCompanions(
  db: Database,
  userId: string,
  ownerId: string,
): Promise<string[]> {
  const companions = await db
    .selectFrom("dataColumns")
    .selectAll()
    .where("deletedWith", "=", ownerId)
    .execute();
  for (const column of companions) {
    await changeFields(
      db,
      { userId, tableId: column.tableId, source: "restore" },
      async (tx) => {
        const label = restoredName(
          column.label,
          await liveLabels(tx, column.tableId),
        );
        await tx
          .updateTable("dataColumns")
          .set({
            deletedAt: null,
            deletedBy: null,
            deletedWith: null,
            label,
          })
          .where("id", "=", column.id)
          .execute();
      },
    );
  }
  return [...new Set(companions.map((column) => column.tableId))];
}

export async function restoreBase(
  db: Database,
  userId: string,
  baseId: string,
): Promise<void> {
  const done = await withAudit(db, { userId, source: "web" }, (tx) =>
    tx
      .updateTable("bases")
      .set({ deletedAt: null, deletedBy: null })
      .where("id", "=", baseId)
      .where("deletedAt", "is not", null)
      .where("purgeStartedAt", "is", null)
      .returning("id")
      .executeTakeFirst(),
  );
  if (!done) throw new AppError("no_row");
}

/** A table comes back with its name, or "Name (2)" when it was taken meanwhile. */
export async function restoreTable(
  db: Database,
  userId: string,
  tableId: string,
): Promise<{ baseId: string; affected: string[] }> {
  const table = await db
    .selectFrom("dataTables as t")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .selectAll("t")
    .select("b.deletedAt as baseDeletedAt")
    .where("t.id", "=", tableId)
    .where("t.deletedAt", "is not", null)
    .where("t.purgeStartedAt", "is", null)
    .executeTakeFirst();
  if (!table) throw new AppError("no_row");
  if (table.baseDeletedAt) throw new AppError("invalid_restore");
  const taken = await db
    .selectFrom("dataTables")
    .select("name")
    .where("baseId", "=", table.baseId)
    .where(liveTable())
    .execute();
  const name = restoredName(
    table.name,
    taken.map((item) => item.name),
  );
  // Back in its folder, or at the root when the folder is gone.
  const folder = table.folderId
    ? await db
        .selectFrom("tableFolders")
        .select("id")
        .where("id", "=", table.folderId)
        .where(liveFolder())
        .executeTakeFirst()
    : undefined;
  const back = await withAudit(
    db,
    { userId, tableId, source: "restore" },
    (tx) =>
      tx
        .updateTable("dataTables")
        .set({
          deletedAt: null,
          deletedBy: null,
          name,
          folderId: folder?.id ?? null,
        })
        .where("id", "=", tableId)
        .where("deletedAt", "is not", null)
        .where("purgeStartedAt", "is", null)
        .returning("id")
        .executeTakeFirst(),
  );
  if (!back) throw new AppError("no_row");
  const affected = await restoreCompanions(db, userId, tableId);
  return { baseId: table.baseId, affected };
}

/**
 * A field comes back where it was. Refused while its table, or the table
 * its link points to, is in the trash, and when a formula, lookup, or
 * rollup would no longer compile, e.g. because a field it reads is gone.
 */
export async function restoreColumn(
  db: Database,
  userId: string,
  columnId: string,
): Promise<{ table: TableRow; affected: string[] }> {
  const column = await db
    .selectFrom("dataColumns")
    .selectAll()
    .where("id", "=", columnId)
    .where("deletedAt", "is not", null)
    .where("deletedWith", "is", null)
    .where("purgeStartedAt", "is", null)
    .executeTakeFirst();
  if (!column) throw new AppError("no_row");
  const table = await changeFields(
    db,
    { userId, tableId: column.tableId, source: "restore" },
    (tx) => bringBack(tx, column),
  );
  const affected = await restoreCompanions(db, userId, column.id);
  return { table, affected };
}

/** The field's own return, checked against its table as it is now. */
async function bringBack(tx: AuditTx, column: ColumnRow): Promise<TableRow> {
  const catalog = await loadCatalogRows(tx, [column.tableId]);
  const table = catalog.tables.find((item) => item.id === column.tableId);
  if (!table) throw new AppError("invalid_restore");
  const relation = await tx
    .selectFrom("relations")
    .selectAll()
    .where("fromColumnId", "=", column.id)
    .executeTakeFirst();
  if (relation && relation.toTableId !== table.id) {
    const target = await tx
      .selectFrom("dataTables")
      .select("id")
      .where("id", "=", relation.toTableId)
      .where(liveTable())
      .executeTakeFirst();
    if (!target) throw new AppError("invalid_restore");
  }
  const own = ownColumns(catalog, table.id);
  const label = restoredName(
    column.label,
    own.map((item) => item.label),
  );
  if (column.fieldType === "lookup" || column.fieldType === "rollup") {
    // A lookup without its link compiles to empty, so check what it reads.
    const config = columnConfig(column);
    const linkColumn = own.find((item) => item.name === config.relation);
    const linkRelation = linkColumn
      ? catalog.relations.find((item) => item.fromColumnId === linkColumn.id)
      : undefined;
    if (!linkColumn || !linkRelation) {
      throw new AppError("unknown_column", config.relation ?? "");
    }
    if (
      !catalog.columns.some(
        (item) =>
          item.tableId === linkRelation.toTableId &&
          item.name === config.target,
      )
    ) {
      throw new AppError("unknown_column", config.target ?? "");
    }
  }
  assertFollowable(own, columnConfig(column).watch, [REMOVED_FIELD]);
  const restored = { ...column, label, deletedAt: null };
  const trial = {
    ...catalog,
    columns: [...catalog.columns, restored],
    relations: relation ? [...catalog.relations, relation] : catalog.relations,
  };
  if (
    column.fieldType === "formula" ||
    column.fieldType === "lookup" ||
    column.fieldType === "rollup"
  ) {
    const engine = assembleEngine(table.id, trial, () => true);
    const compiled = engine.table.columns.find((item) => item.id === column.id);
    if (!compiled) throw new AppError("invalid_restore");
    const described = describeColumns(engine).find(
      (item) => item.name === column.name,
    );
    // What it reads is gone or changed since: a refusal the person can
    // act on, named when the compiler names it, never a server error.
    if (described?.cause) {
      throw new AppError(described.cause.code, described.cause.detail);
    }
    if (described?.error) throw new AppError("invalid_restore");
  }
  const back = await tx
    .updateTable("dataColumns")
    .set({
      deletedAt: null,
      deletedBy: null,
      label,
      // A table left with none has its rows named again.
      isPrimary:
        !own.some((item) => item.isPrimary) &&
        PRIMARY_TYPES.has(column.fieldType) &&
        !column.externalControlPlane,
    })
    .where("id", "=", column.id)
    .where("deletedAt", "is not", null)
    .where("purgeStartedAt", "is", null)
    .returning("id")
    .executeTakeFirst();
  if (!back) throw new AppError("no_row");
  return table;
}

/** A view comes back unless its table is in the trash. */
export async function restoreView(
  db: Database,
  userId: string,
  view: ViewRow,
): Promise<void> {
  const table = await db
    .selectFrom("dataTables")
    .select("id")
    .where("id", "=", view.tableId)
    .where(liveTable())
    .executeTakeFirst();
  if (!table) throw new AppError("invalid_restore");
  await withAudit(
    db,
    { userId, tableId: view.tableId, source: "web" },
    async (tx) => {
      await tx
        .updateTable("views")
        .set({ deletedAt: null, deletedBy: null })
        .where("id", "=", view.id)
        .execute();
      await queueSortIndexes(tx, view.tableId);
    },
  );
}

/**
 * A dashboard comes back with its widgets, and its links answer again; under
 * "Name (2)" when another took its name meanwhile.
 */
export async function restoreDashboard(
  db: Database,
  userId: string,
  dashboard: { id: string; baseId: string; name: string },
): Promise<void> {
  const back = await named(
    withAudit(db, { userId, source: "restore" }, async (tx) => {
      const taken = await tx
        .selectFrom("dashboards")
        .select("name")
        .where("baseId", "=", dashboard.baseId)
        .where(liveDashboard())
        .execute();
      const name = restoredName(
        dashboard.name,
        taken.map((item) => item.name),
      );
      return tx
        .updateTable("dashboards")
        .set({ deletedAt: null, deletedBy: null, name })
        .where("id", "=", dashboard.id)
        .where("deletedAt", "is not", null)
        .returning("id")
        .executeTakeFirst();
    }),
  );
  if (!back) throw new AppError("no_row");
}

/** A dashboard in the trash, with its base. */
export async function loadTrashedDashboard(
  db: Database,
  dashboardId: string,
): Promise<{
  id: string;
  baseId: string;
  name: string;
  deletedBy: string | null;
}> {
  const dashboard = await db
    .selectFrom("dashboards")
    .select(["id", "baseId", "name", "deletedBy"])
    .where("id", "=", dashboardId)
    .where("deletedAt", "is not", null)
    .executeTakeFirst();
  if (!dashboard) throw new AppError("no_row");
  return dashboard;
}

/** A view in the trash, for the restore and purge checks. */
export async function loadTrashedView(
  db: Database,
  viewId: string,
): Promise<ViewRow> {
  const view = await db
    .selectFrom("views")
    .selectAll()
    .where("id", "=", viewId)
    .where("deletedAt", "is not", null)
    .executeTakeFirst();
  if (!view) throw new AppError("no_row");
  return view;
}

/** The table of a field in the trash, whatever state the table is in. */
export async function trashedColumnTable(
  db: Database,
  columnId: string,
): Promise<{ tableId: string; baseId: string }> {
  const row = await db
    .selectFrom("dataColumns as c")
    .innerJoin("dataTables as t", "t.id", "c.tableId")
    .select(["c.tableId", "t.baseId"])
    .where("c.id", "=", columnId)
    .where("c.deletedAt", "is not", null)
    .executeTakeFirst();
  if (!row) throw new AppError("no_row");
  return row;
}

/** A table in the trash, with its base. */
export async function loadTrashedTable(
  db: Database,
  tableId: string,
): Promise<TableRow> {
  const table = await db
    .selectFrom("dataTables")
    .selectAll()
    .where("id", "=", tableId)
    .where("deletedAt", "is not", null)
    .executeTakeFirst();
  if (!table) throw new AppError("no_row");
  return table;
}

/* ------------------------------------------------------------------ */
/* Listing                                                             */
/* ------------------------------------------------------------------ */

type TrashEntry = {
  kind: TrashItem["kind"];
  id: string;
  name: string;
  tableId: string | null;
  tableName: string | null;
  type: string | null;
  deletedAt: string;
  deletedBy: string | null;
  purgeAt: string;
  /** Set for a base whose tables live in a schema it owns. */
  homeSchema?: string | null;
  /** Set for a view: what says who may change it, and so bring it back. */
  view?: {
    ownerId: string | null;
    locked: boolean;
    /** It is the rule of someone on its table (ADR 0211). */
    limits: boolean;
  };
};

function entry(
  kind: TrashEntry["kind"],
  days: number,
  row: {
    id: string;
    name: string;
    deletedAt: Date | null;
    deletedBy: string | null;
    tableId?: string;
    tableName?: string;
    type?: string;
  },
): TrashEntry {
  const deletedAt = row.deletedAt ?? new Date();
  return {
    kind,
    id: row.id,
    name: row.name,
    tableId: row.tableId ?? null,
    tableName: row.tableName ?? null,
    type: row.type ?? null,
    deletedAt: deletedAt.toISOString(),
    deletedBy: row.deletedBy,
    purgeAt: purgeDate(deletedAt, days).toISOString(),
  };
}

/**
 * What a base's trash holds: its tables, its dashboards, the fields and views
 * of tables still in use, and the caller's own personal views. Fields that went
 * with a table come back with it and are not listed on their own.
 */
export async function listTrash(
  db: Database,
  baseId: string,
  userId: string,
): Promise<TrashEntry[]> {
  const days = (await readSettings(db)).trashDays;
  const tableRows = await db
    .selectFrom("dataTables as t")
    .leftJoin("users as u", "u.id", "t.deletedBy")
    .select(["t.id", "t.name", "t.deletedAt", "u.displayName as deletedBy"])
    .where("t.baseId", "=", baseId)
    .where("t.deletedAt", "is not", null)
    .where("t.purgeStartedAt", "is", null)
    .execute();
  const columnRows = await db
    .selectFrom("dataColumns as c")
    .innerJoin("dataTables as t", "t.id", "c.tableId")
    .leftJoin("users as u", "u.id", "c.deletedBy")
    .select([
      "c.id",
      "c.label as name",
      "c.fieldType as type",
      "c.tableId",
      "t.name as tableName",
      "c.deletedAt",
      "u.displayName as deletedBy",
    ])
    .where("t.baseId", "=", baseId)
    .where(liveTable("t"))
    .where("c.deletedAt", "is not", null)
    .where("c.deletedWith", "is", null)
    .where("c.purgeStartedAt", "is", null)
    .execute();
  const viewRows = await db
    .selectFrom("views as v")
    .innerJoin("dataTables as t", "t.id", "v.tableId")
    .leftJoin("users as u", "u.id", "v.deletedBy")
    .select((eb) => [
      "v.id",
      "v.name",
      "v.viewType as type",
      "v.tableId",
      "t.name as tableName",
      "v.deletedAt",
      "u.displayName as deletedBy",
      "v.ownerId",
      "v.locked",
      eb
        .exists(
          eb
            .selectFrom("attributions as a")
            .select("a.id")
            .where("a.viewIds", "@>", sql<string[]>`array[${sql.ref("v.id")}]`),
        )
        .as("limits"),
    ])
    .where("t.baseId", "=", baseId)
    .where(liveTable("t"))
    .where("v.deletedAt", "is not", null)
    .where((eb) =>
      eb.or([eb("v.ownerId", "is", null), eb("v.ownerId", "=", userId)]),
    )
    .execute();
  const dashboardRows = await db
    .selectFrom("dashboards as d")
    .leftJoin("users as u", "u.id", "d.deletedBy")
    .select(["d.id", "d.name", "d.deletedAt", "u.displayName as deletedBy"])
    .where("d.baseId", "=", baseId)
    .where("d.deletedAt", "is not", null)
    .execute();
  return [
    ...tableRows.map((row) => entry("table", days, row)),
    ...dashboardRows.map((row) => entry("dashboard", days, row)),
    ...columnRows.map((row) => entry("column", days, row)),
    ...viewRows.map(({ ownerId, locked, limits, ...row }) => ({
      ...entry("view", days, row),
      view: { ownerId, locked, limits: Boolean(limits) },
    })),
  ].sort((left, right) => right.deletedAt.localeCompare(left.deletedAt));
}

/** Bases in the trash among `baseIds`, the ones the caller may restore. */
export async function listTrashedBases(
  db: Database,
  baseIds: readonly string[],
): Promise<TrashEntry[]> {
  if (baseIds.length === 0) return [];
  const rows = await db
    .selectFrom("bases as b")
    .leftJoin("users as u", "u.id", "b.deletedBy")
    .select([
      "b.id",
      "b.name",
      "b.deletedAt",
      "b.homeSchema",
      "u.displayName as deletedBy",
    ])
    .where("b.id", "in", [...baseIds])
    .where("b.deletedAt", "is not", null)
    .where("b.purgeStartedAt", "is", null)
    .orderBy("b.deletedAt", "asc")
    .execute();
  const days = (await readSettings(db)).trashDays;
  return rows.map((row) => ({
    ...entry("base", days, row),
    homeSchema: row.homeSchema,
  }));
}

/**
 * Every base in the trash of the instance, newest first, for
 * Administration: whoever deleted it, and whether or not an administrator
 * is one of its members.
 */
export async function listAllTrashedBases(
  db: Database,
  limit: number,
): Promise<TrashEntry[]> {
  const rows = await db
    .selectFrom("bases as b")
    .leftJoin("users as u", "u.id", "b.deletedBy")
    .select(["b.id", "b.name", "b.deletedAt", "u.displayName as deletedBy"])
    .where("b.deletedAt", "is not", null)
    .where("b.purgeStartedAt", "is", null)
    .orderBy("b.deletedAt", "desc")
    .orderBy("b.id", "asc")
    .limit(limit)
    .execute();
  const days = (await readSettings(db)).trashDays;
  return rows.map((row) => entry("base", days, row));
}

/* ------------------------------------------------------------------ */
/* Purging                                                             */
/* ------------------------------------------------------------------ */

type PurgeDeps = {
  db: Database;
  files: FileStore;
  log: (error: unknown, message: string) => void;
};

/** An item to purge and the account its catalog changes are audited under. */
export type PurgeTarget = TrashItem & {
  actorId: string;
  /** The external schema to drop with this base, when the name matches. */
  dropSchema?: string;
};

/**
 * How long a reservation stands for a purge still running. Past it, the
 * process that took it is taken to have stopped, and the next pass ends
 * what it began.
 */
const PURGE_LEASE = sql`interval '6 hours'`;

/**
 * Takes an item of the trash for its purge, before anything is destroyed:
 * from here no restore can take it back, and a restore that came first
 * leaves nothing to take. One statement, so that of the two exactly one
 * wins. False when the item is back, gone, or held by a purge still running.
 */
async function reserveForPurge(
  db: Database,
  userId: string,
  catalog: "bases" | "dataTables" | "dataColumns",
  id: string,
): Promise<boolean> {
  const taken = await withAudit(db, { userId, source: "purge" }, (tx) =>
    tx
      .updateTable(catalog as "bases")
      .set({ purgeStartedAt: sql`now()` })
      .where("id", "=", id)
      .where("deletedAt", "is not", null)
      .where((eb) =>
        eb.or([
          eb("purgeStartedAt", "is", null),
          eb("purgeStartedAt", "<", sql<Date>`now() - ${PURGE_LEASE}`),
        ]),
      )
      .returning("id")
      .executeTakeFirst(),
  );
  return taken !== undefined;
}

/** Drops one item of the trash for good. An item no longer there is skipped. */
export async function purgeItem(
  deps: PurgeDeps,
  target: PurgeTarget,
): Promise<boolean> {
  const onFileError = (error: unknown) =>
    deps.log(error, "attachment delete failed");
  switch (target.kind) {
    case "view":
    case "dashboard": {
      // Audited: a view's calendar feeds, a dashboard's widgets, and the
      // links of either go with it.
      const catalog = target.kind === "view" ? "views" : "dashboards";
      const removed = await withAudit(
        deps.db,
        { userId: target.actorId, source: "purge" },
        (tx) =>
          tx
            .deleteFrom(catalog)
            .where("id", "=", target.id)
            .where("deletedAt", "is not", null)
            .returning("id")
            .execute(),
      );
      return removed.length > 0;
    }
    case "column": {
      if (
        !(await reserveForPurge(
          deps.db,
          target.actorId,
          "dataColumns",
          target.id,
        ))
      ) {
        return false;
      }
      // A field of a table held in a source: its column goes first.
      const hosted = await deps.db
        .selectFrom("dataColumns as c")
        .innerJoin("dataTables as t", "t.id", "c.tableId")
        .select([
          "t.id",
          "t.storage",
          "t.physicalName",
          "t.sourceId",
          "t.externalSchema",
          "t.externalName",
          "c.physicalName as column",
          "c.externalType",
        ])
        .where("c.id", "=", target.id)
        .where("c.deletedAt", "is not", null)
        .executeTakeFirst();
      if (hosted && isHomeTable(hosted)) {
        const { purgeHostedColumn } = await import("../sources/host-table.js");
        await purgeHostedColumn(deps.db, hosted, {
          physicalName: hosted.column,
          externalType: hosted.externalType,
        });
      }
      try {
        const { attachmentKeys } = await purgeColumn(
          deps.db,
          target.actorId,
          target.id,
        );
        await deleteFiles(deps.files, attachmentKeys, onFileError);
        return true;
      } catch (error) {
        if (error instanceof Error && error.message === "No row") return false;
        // A locked or signed row holds a value in it: it stays in the trash.
        if (error instanceof AppError && error.code === "row_locked") {
          deps.log(error, "field kept: a locked or signed row holds a value");
          return false;
        }
        throw error;
      }
    }
    case "table": {
      const table = await deps.db
        .selectFrom("dataTables")
        .select([
          "id",
          "storage",
          "physicalName",
          "sourceId",
          "externalSchema",
          "externalName",
        ])
        .where("id", "=", target.id)
        .where("deletedAt", "is not", null)
        .executeTakeFirst();
      if (!table) return false;
      if (
        !(await reserveForPurge(
          deps.db,
          target.actorId,
          "dataTables",
          target.id,
        ))
      ) {
        return false;
      }
      // A table held in a source is dropped there first. A base's own
      // purge leaves its schema, and what is in it, to the typed name.
      if (isHomeTable(table)) {
        const { purgeHostedTable } = await import("../sources/host-table.js");
        await purgeHostedTable(table);
      }
      await removeTable(
        deps.db,
        deps.files,
        target.actorId,
        target.id,
        onFileError,
      );
      return true;
    }
    case "base": {
      const base = await deps.db
        .selectFrom("bases")
        .select(["id", "homeSchema"])
        .where("id", "=", target.id)
        .where("deletedAt", "is not", null)
        .executeTakeFirst();
      if (!base) return false;
      if (target.dropSchema && target.dropSchema !== base.homeSchema) {
        throw new AppError("invalid_arguments");
      }
      if (
        !(await reserveForPurge(deps.db, target.actorId, "bases", target.id))
      ) {
        return false;
      }
      if (target.dropSchema) {
        const { dropHostedSchema } = await import("../sources/host-table.js");
        await dropHostedSchema(deps.db, target.id, target.dropSchema);
      }
      await removeBase(
        deps.db,
        deps.files,
        target.actorId,
        target.id,
        onFileError,
      );
      return true;
    }
  }
}

/**
 * Every top-level item of a base's trash, for "empty the trash". Views
 * and fields go first, then tables, so nothing is purged twice.
 */
export async function baseTrashItems(
  db: Database,
  baseId: string,
  userId: string,
): Promise<TrashItem[]> {
  const listed = await listTrash(db, baseId, userId);
  return orderForPurge(
    listed.map((item) => ({ kind: item.kind, id: item.id })),
  );
}

const PURGE_ORDER: Record<TrashItem["kind"], number> = {
  view: 0,
  dashboard: 1,
  column: 2,
  table: 3,
  base: 4,
};

export function orderForPurge<T extends TrashItem>(items: readonly T[]): T[] {
  return [...items].sort(
    (left, right) => PURGE_ORDER[left.kind] - PURGE_ORDER[right.kind],
  );
}

/**
 * Items deleted longer ago than the trash keeps them (`trashDays`), and
 * those a purge began and did not end, audited under whoever deleted them,
 * or the oldest administrator when that account is gone.
 */
export async function dueTrashItems(
  db: Database,
  now: Date,
): Promise<PurgeTarget[]> {
  const cutoff = purgeCutoff(now, (await readSettings(db)).trashDays);
  const admin = await db
    .selectFrom("users")
    .select("id")
    .where(isAdminOf("users.id"))
    .orderBy("createdAt", "asc")
    .limit(1)
    .executeTakeFirst();
  const actor = (deletedBy: string | null) => deletedBy ?? admin?.id;
  const due = sql<boolean>`deleted_at < ${cutoff} or (deleted_at is not null and purge_started_at < now() - ${PURGE_LEASE})`;
  const found: Array<TrashItem & { actorId: string | undefined }> = [];
  for (const row of await db
    .selectFrom("views")
    .select(["id", "deletedBy as by"])
    .where("deletedAt", "<", cutoff)
    .execute()) {
    found.push({ kind: "view", id: row.id, actorId: actor(row.by) });
  }
  for (const row of await db
    .selectFrom("dashboards")
    .select(["id", "deletedBy as by"])
    .where("deletedAt", "<", cutoff)
    .execute()) {
    found.push({ kind: "dashboard", id: row.id, actorId: actor(row.by) });
  }
  for (const row of await db
    .selectFrom("dataColumns")
    .select(["id", "deletedBy as by"])
    .where(due)
    .where("deletedWith", "is", null)
    .execute()) {
    found.push({ kind: "column", id: row.id, actorId: actor(row.by) });
  }
  for (const row of await db
    .selectFrom("dataTables")
    .select(["id", "deletedBy as by"])
    .where(due)
    .execute()) {
    found.push({ kind: "table", id: row.id, actorId: actor(row.by) });
  }
  for (const row of await db
    .selectFrom("bases")
    .select(["id", "deletedBy as by"])
    .where(due)
    .execute()) {
    found.push({ kind: "base", id: row.id, actorId: actor(row.by) });
  }
  return orderForPurge(
    found.filter((item): item is PurgeTarget => Boolean(item.actorId)),
  );
}

/** The base an item belongs to, whether or not it is in the trash. */
export async function itemBaseId(
  db: Database,
  item: TrashItem,
): Promise<string | undefined> {
  switch (item.kind) {
    case "base":
      return item.id;
    case "table": {
      const row = await db
        .selectFrom("dataTables")
        .select("baseId")
        .where("id", "=", item.id)
        .executeTakeFirst();
      return row?.baseId;
    }
    case "column": {
      const row = await db
        .selectFrom("dataColumns as c")
        .innerJoin("dataTables as t", "t.id", "c.tableId")
        .select("t.baseId")
        .where("c.id", "=", item.id)
        .executeTakeFirst();
      return row?.baseId;
    }
    case "view": {
      const row = await db
        .selectFrom("views as v")
        .innerJoin("dataTables as t", "t.id", "v.tableId")
        .select("t.baseId")
        .where("v.id", "=", item.id)
        .executeTakeFirst();
      return row?.baseId;
    }
    case "dashboard": {
      const row = await db
        .selectFrom("dashboards")
        .select("baseId")
        .where("id", "=", item.id)
        .executeTakeFirst();
      return row?.baseId;
    }
  }
}
