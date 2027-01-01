import { setTimeout as sleep } from "node:timers/promises";
import {
  AppError,
  buildPlacesInRange,
  buildPositionsAfter,
  buildRowIdsBySeq,
  buildRowSeqs,
  buildSequenceAfter,
  buildSnapshotForeignKeys,
  buildSnapshotJunction,
  buildSnapshotKeys,
  DEFAULT_ATTACHMENT_MAX_BYTES,
  type BaseSnapshot,
  baseSnapshotSchema,
  type CellValue,
  type CircuitDefinition,
  type ColumnDefinition,
  dashboardWidgetConfigSchema,
  deriveColumnName,
  type EngineCatalog,
  FAR_ROW_NUMBER,
  type FieldType,
  filterWithin,
  isProgramAddress,
  type KeptRowStamp,
  type LinkSelection,
  type MadeNames,
  madeNames,
  assertArchiveWeight,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_DASHBOARDS,
  MAX_SNAPSHOT_TABLES,
  MAX_SNAPSHOT_COMMENTS,
  MAX_SNAPSHOT_FILES,
  MAX_SNAPSHOT_FOLDERS,
  MAX_SNAPSHOT_LINE_BYTES,
  MAX_SNAPSHOT_LINK_PAIRS,
  MAX_SNAPSHOT_ROWS,
  MAX_SNAPSHOT_LINKS,
  MAX_SNAPSHOT_VIEWS,
  MAX_SNAPSHOT_WIDGETS,
  normalizeViewConfig,
  ownSnapshotLineSchema,
  type Given,
  ROW_STATE_KEY,
  SNAPSHOT_ENTRY,
  SNAPSHOT_KEPT_VERSION,
  SNAPSHOT_KIND,
  SNAPSHOT_VERSION,
  type SnapshotDashboard,
  type SnapshotFile,
  type SnapshotFileRef,
  snapshotFileRefSchema,
  snapshotFilename,
  type SnapshotComment,
  snapshotCommentSchema,
  snapshotCommentsEntry,
  type SnapshotLine,
  snapshotLineCells,
  snapshotLineField,
  snapshotLineSchema,
  type SnapshotLink,
  snapshotRowCount,
  type SnapshotRole,
  type SnapshotRowState,
  snapshotRowStateSchema,
  snapshotRowsEntry,
  type SnapshotSelection,
  type SnapshotTable,
  dashboardFiltersOn,
  widgetConfigOn,
  widgetSettings,
  writeSnapshotLine,
  ownValue,
  REMOVED_FIELD,
} from "@tableurdb/core";
import { createHash, type Hash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { runStatement, type Database } from "@tableurdb/db";
import { sql } from "kysely";
import {
  aclColumnsOf,
  givenOf,
  type GivenColumns,
  MADE_COLUMNS,
  rowsOf,
  storedFieldAccess,
} from "./made-roles.js";
import {
  cleanFilename,
  loadAttachmentMeta,
  storeAttachment,
} from "../attachments.js";
import { closeAbsentInRules } from "./acl.js";
import { runRows, withAudit, type AuditTx } from "./audit-context.js";
import {
  circuitToCopy,
  type CircuitCopy,
  endCircuitCopy,
  hasState,
  placeCopiedRows,
  type RowState,
  startCircuitCopy,
} from "./circuit-copy.js";
import {
  createDashboard,
  listDashboards,
  storedFilters,
  updateDashboard,
  upsertWidget,
} from "./dashboards.js";
import { ERASED_USER_ID } from "./erasure.js";
import { definitionOf, MAX_COPY_ROWS, toCell } from "./data-ops.js";
import {
  columnConfig,
  loadEngine,
  loadEngines,
  sortColumns,
  type ColumnRow,
} from "./engine.js";
import {
  addReadingFields,
  keepLinkSettings,
  OFFERS_NONE,
  placeFields,
  type ReadingField,
} from "./field-copies.js";
import { stampsOf, watchWithin } from "./field-stamps.js";
import { createFolder, listFolders, moveTableToFolder } from "./folders.js";
import { liveAttribution } from "./attributions.js";
import { groupsOpenTo } from "./group-roles.js";
import { liveBase, liveTable, liveView } from "./live.js";
import { postgresCode } from "./pg-error.js";
import { addRelation, setLinks } from "./relations.js";
import {
  baseCollaboratorIds,
  readPage,
  type RowRecord,
  writeColumns,
  type WriteContext,
} from "./rows.js";
import { insertNativeBatch } from "../services/rows.js";
import { insertBase, insertTable, setPrimaryColumn } from "./schema-ops.js";
import { removeBase } from "./tables.js";
import { sqlArray } from "../auth/delegated.js";
import type { FileStore } from "../files/index.js";
import { copyRowTemplates, rowTemplatesToCopy } from "./row-templates.js";
import { copyView } from "./views.js";
import { type BasePlace, enrolHolders } from "./workspaces.js";
import { ZipError, type ZipReader, ZipWriter } from "./zip.js";
import { exactInstant } from "../trail-cursor.js";

const LINK_TYPES = new Set<FieldType>([
  "relation_one_to_many",
  "relation_many_to_many",
]);
const COMPUTED_TYPES = new Set<FieldType>(["lookup", "rollup"]);

/** Rows a snapshot reads, or links, at a time. */
const SNAPSHOT_PAGE = 1_000;
/** Rows a snapshot writes into a new table at a time. */
const IMPORT_BATCH = 500;
/**
 * What the rows of a batch weigh, at most, before they are written: a few
 * rows of long texts hold as much as a thousand others, and a batch is kept
 * whole, in memory and in its statement.
 */
const IMPORT_BATCH_WEIGHT = 8 * 1024 * 1024;
/** What a value holds beside its text, so that empty ones count too. */
const VALUE_WEIGHT = 32;
/** A sequence number as a line names it. */
const SEQ = /^[1-9]\d{0,18}$/;

function writeContext(
  userId: string,
  table: { id: string; physicalName: string; baseId: string },
): WriteContext {
  return {
    userId,
    tableId: table.id,
    physicalName: table.physicalName,
    baseId: table.baseId,
    reason: null,
    source: "snapshot",
  };
}

/** Stable key from a table name for cross-references inside the file. */
function tableKey(name: string, used: Set<string>): string {
  const base = deriveColumnName(name, new Set()).slice(0, 48) || "table";
  let key = base;
  for (let n = 2; used.has(key); n += 1) {
    key = `${base}_${n}`.slice(0, 63);
  }
  used.add(key);
  return key;
}

function linkIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (item && typeof item === "object" && "id" in item) {
      return [String((item as { id: unknown }).id)];
    }
    return [];
  });
}

/** The attachments a snapshot's cells name, by key: what its archive holds. */
type SnapshotAttachments = Map<string, { name: string; size: number }>;

/**
 * The base's members with a role of their own, by email: a group's roles
 * stay with the instance that keeps the group.
 */
async function baseMembers(db: Database, baseId: string) {
  // One role of their own a person holds on a base (the index on
  // `attributions` keeps it so).
  const rows = await db
    .selectFrom("attributions as a")
    .innerJoin("users as u", "u.id", "a.userId")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select(["u.email", "a.role", "a.endsAt", ...MADE_COLUMNS])
    .where("a.scope", "=", "base")
    .where("a.scopeId", "=", baseId)
    .where(liveAttribution)
    .execute();
  return rows.flatMap((row) => {
    const role = snapshotRoleOf(givenOf(row));
    return role ? [{ email: row.email, role, ...untilOf(row.endsAt) }] : [];
  });
}

/** A role as a snapshot carries it: a made role by its name and acts. */
function snapshotRoleOf(given: Given | null): SnapshotRole | null {
  if (given === null) return null;
  if (typeof given === "string") return given;
  if (given.permissions.length === 0) return null;
  return { name: given.name, permissions: [...given.permissions] };
}

/** A role's end as a snapshot keeps it, and none when it has none. */
function untilOf(endsAt: Date | string | null): { until?: string } {
  return endsAt ? { until: new Date(endsAt).toISOString() } : {};
}

/** A kept end, or none once it has come: a role that ended is not given back. */
function endOf(until: string | undefined): Date | null | "ended" {
  if (!until) return null;
  const end = new Date(until);
  return end.getTime() <= Date.now() ? "ended" : end;
}

function madeKey(role: { name: string; permissions: readonly string[] }) {
  const acts = [...role.permissions].sort((a, b) => a.localeCompare(b));
  return `${role.name.toLowerCase()}|${acts.join(",")}`;
}

/**
 * The made roles here that a snapshot's members name: one of that name
 * that gives exactly those permissions. Another gives that person nothing.
 */
async function madeRolesHere(
  db: Database,
  roles: readonly SnapshotRole[],
): Promise<Map<string, string>> {
  const wanted = roles.filter(
    (role): role is Exclude<SnapshotRole, string> => typeof role !== "string",
  );
  if (wanted.length === 0) return new Map();
  const here = await db
    .selectFrom("madeRoles")
    .select(["id", "name", "permissions"])
    .execute();
  return new Map(here.map((role) => [madeKey(role), role.id]));
}

/** The columns a snapshot's role is given back in, if it can be. */
function givenBack(
  role: SnapshotRole,
  here: ReadonlyMap<string, string>,
): GivenColumns | null {
  if (typeof role === "string") return { role, madeRoleId: null };
  const id = here.get(madeKey(role));
  return id ? { role: null, madeRoleId: id } : null;
}

type TableAccess = NonNullable<SnapshotTable["access"]>;

/** Each table's shared views, by id, at their place in the snapshot. */
type ViewRanks = ReadonlyMap<string, ReadonlyMap<string, number>>;

/**
 * The shared views an attribution names, as their places in the snapshot.
 * One that is not a shared view of the table is left out: a list that
 * names none of them still opens none.
 */
function viewPlaces(
  viewIds: readonly string[] | null,
  ranks: ReadonlyMap<string, number> | undefined,
): { views?: number[] } {
  if (viewIds == null) return {};
  return {
    views: viewIds.flatMap((id) => {
      const rank = ranks?.get(id);
      return rank === undefined ? [] : [rank];
    }),
  };
}

/**
 * Each person's own access to the base's tables, by email: a role given
 * on a table, and the row and field rules it carries (ADR 0131). A rule
 * that no longer reads hides every row, as it does in the grid.
 */
async function tablesAccess(
  db: Database,
  tableIds: readonly string[],
  ranks: ViewRanks,
): Promise<Map<string, TableAccess>> {
  const found = new Map<string, Map<string, TableAccess[number]>>();
  if (tableIds.length === 0) return new Map();
  const entry = (tableId: string, email: string) => {
    const byEmail =
      found.get(tableId) ?? new Map<string, TableAccess[number]>();
    found.set(tableId, byEmail);
    const current = byEmail.get(email) ?? { email };
    byEmail.set(email, current);
    return current;
  };
  const roles = await db
    .selectFrom("attributions as a")
    .innerJoin("users as u", "u.id", "a.userId")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select([
      "a.scopeId as tableId",
      "u.email",
      "a.role",
      "a.rowFilter",
      "a.fieldAccess",
      "a.viewIds",
      "a.endsAt",
      ...MADE_COLUMNS,
    ])
    .where("a.scope", "=", "table")
    .where("a.scopeId", "in", tableIds)
    .where(liveAttribution)
    .execute();
  for (const row of roles) {
    const role = snapshotRoleOf(givenOf(row));
    if (!role || row.tableId === null) continue;
    const current = entry(row.tableId, row.email);
    current.role = role;
    if (row.endsAt) current.until = new Date(row.endsAt).toISOString();
    const rows = rowsOf(row.rowFilter);
    if (rows) current.rowFilter = rows;
    const columns = aclColumnsOf(row.fieldAccess);
    if (columns) current.columns = columns;
    Object.assign(current, viewPlaces(row.viewIds, ranks.get(row.tableId)));
  }
  return new Map(
    [...found].map(([tableId, byEmail]) => [tableId, [...byEmail.values()]]),
  );
}

/** What a restore point keeps of the groups' roles (ADR 0117). */
type KeptGroups = {
  base: NonNullable<BaseSnapshot["groups"]>;
  tables: Map<string, NonNullable<SnapshotTable["groups"]>>;
};

/**
 * Each group's role on the base and on its tables, with the rules a
 * table's carries, as a restore point keeps them: by the group's id, which
 * only this instance knows. One past its end gives nothing, and is left.
 */
async function keptGroups(
  db: Database,
  baseId: string,
  tableIds: readonly string[],
  ranks: ViewRanks,
): Promise<KeptGroups> {
  const rows = await db
    .selectFrom("attributions as a")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select([
      "a.groupId",
      "a.scope",
      "a.scopeId",
      "a.role",
      "a.rowFilter",
      "a.fieldAccess",
      "a.viewIds",
      "a.endsAt",
      ...MADE_COLUMNS,
    ])
    .where("a.groupId", "is not", null)
    .where((eb) =>
      eb.or([
        eb.and([eb("a.scope", "=", "base"), eb("a.scopeId", "=", baseId)]),
        ...(tableIds.length > 0
          ? [
              eb.and([
                eb("a.scope", "=", "table"),
                eb("a.scopeId", "in", tableIds),
              ]),
            ]
          : []),
      ]),
    )
    .where(liveAttribution)
    .orderBy("a.groupId")
    .execute();
  const kept: KeptGroups = { base: [], tables: new Map() };
  for (const row of rows) {
    const role = snapshotRoleOf(givenOf(row));
    if (!role || row.groupId === null || row.scopeId === null) continue;
    if (row.scope === "base") {
      kept.base.push({ group: row.groupId, role, ...untilOf(row.endsAt) });
      continue;
    }
    const rules = rowsOf(row.rowFilter);
    const columns = aclColumnsOf(row.fieldAccess);
    const list = kept.tables.get(row.scopeId) ?? [];
    list.push({
      group: row.groupId,
      role,
      ...untilOf(row.endsAt),
      ...(rules ? { rowFilter: rules } : {}),
      ...(columns ? { columns } : {}),
      ...viewPlaces(row.viewIds, ranks.get(row.scopeId)),
    });
    kept.tables.set(row.scopeId, list);
  }
  return kept;
}

/** A table as a snapshot reads it: its schema, and what its lines need. */
type SourceTable = {
  key: string;
  id: string;
  physicalName: string;
  engine: EngineCatalog;
  snapshot: SnapshotTable;
  /** Stored fields, written as a line's cells. */
  writable: string[];
  fileColumns: ReadonlySet<string>;
  userColumns: ReadonlySet<string>;
  /** Links from this table to a table of the snapshot, by field name. */
  links: Array<{ name: string; targetPhysical: string }>;
  /** Its shared views, by their place in the snapshot's `views`. */
  viewRanks: ReadonlyMap<string, number>;
};

/**
 * The rows a link field offers, as a snapshot says them: a view by its
 * place, a filter on the fields the linked table has. One whose view is no
 * longer shared there keeps every row out, and does in the copy.
 */
function selectionOf(
  selection: LinkSelection | undefined,
  linked: { views: ReadonlyMap<string, number>; fields: ReadonlySet<string> },
): SnapshotSelection | undefined {
  if (!selection) return undefined;
  if ("filter" in selection) {
    return { filter: filterWithin(selection.filter, linked.fields) };
  }
  const view = linked.views.get(selection.view);
  return view === undefined ? OFFERS_NONE : { view };
}

/** Which fields an import adds first: stored, links, computed, formulas. */
function importTurn(fieldType: FieldType): number {
  if (LINK_TYPES.has(fieldType)) return 1;
  if (COMPUTED_TYPES.has(fieldType)) return 2;
  return fieldType === "formula" ? 3 : 0;
}

/**
 * The order of a table's fields, when an import would give them another: by
 * turns, and the other end of another table's link when that link is made.
 */
function keptOrder(own: readonly ColumnRow[]): { order?: string[] } {
  const turns = own.map((column) => importTurn(column.fieldType));
  const links = own.filter((column) => LINK_TYPES.has(column.fieldType));
  const kept =
    turns.every((turn, at) => turn >= (turns[at - 1] ?? 0)) &&
    (links.length < 2 || links.every((link) => !link.config?.inverseOf));
  return kept ? {} : { order: own.map((column) => column.name) };
}

/**
 * What a base is made of: its own tables with their stored fields and
 * views, the links between them, and their lookups and rollups.
 */
async function describeBase(
  db: Database,
  baseId: string,
): Promise<{
  base: { name: string; description: string | null };
  tables: SourceTable[];
  links: SnapshotLink[];
  computed: BaseSnapshot["computed"];
  folders: Array<{ name: string }>;
  dashboards: SnapshotDashboard[];
}> {
  const base = await db
    .selectFrom("bases")
    .selectAll()
    .where("id", "=", baseId)
    .where(liveBase())
    .executeTakeFirst();
  if (!base) throw new AppError("unknown_base");

  const tableRows = await db
    .selectFrom("dataTables")
    .selectAll()
    .where("baseId", "=", baseId)
    // A snapshot holds TableurDB's own tables: a client's stay in its
    // database, and are exposed again from their source.
    .where("storage", "=", "native")
    .where(liveTable())
    .orderBy("position", "asc")
    .orderBy("createdAt", "asc")
    .execute();
  // Said before anything is written, whichever way the base is going out.
  if (tableRows.length > MAX_SNAPSHOT_TABLES) {
    throw new AppError("snapshot_too_many_tables");
  }
  if (tableRows.length === 0) throw new AppError("no_tables");

  // The folders the tables are kept in, in their order: every one of
  // them, or past what a snapshot lists, those that hold a table.
  const held = new Set(tableRows.map((table) => table.folderId));
  const everyFolder = await listFolders(db, [baseId]);
  const folders =
    everyFolder.length > MAX_SNAPSHOT_FOLDERS
      ? everyFolder.filter((folder) => held.has(folder.id))
      : everyFolder;
  const folderName = new Map(folders.map((folder) => [folder.id, folder.name]));

  const keys = new Set<string>();
  const idToKey = new Map<string, string>();
  const physicalOf = new Map<string, string>();
  for (const table of tableRows) {
    idToKey.set(table.id, tableKey(table.name, keys));
    physicalOf.set(table.id, table.physicalName);
  }

  const tables: SourceTable[] = [];
  const snapshotLinks: SnapshotLink[] = [];
  const computed: BaseSnapshot["computed"] = [];
  const emittedLinks = new Set<string>();
  const placed = new Map<string, PlacedTable>();

  // The catalog and the views of every table, each read once.
  const { engineOf, rows } = await loadEngines(
    db,
    tableRows.map((table) => table.id),
    () => true,
  );
  const views = await db
    .selectFrom("views")
    .selectAll()
    .where(
      "tableId",
      "in",
      tableRows.map((table) => table.id),
    )
    .where(liveView())
    .orderBy("position", "asc")
    .orderBy("createdAt", "asc")
    .execute();
  const viewsOf = new Map<string, typeof views>();
  for (const view of views) {
    const held = viewsOf.get(view.tableId);
    if (held) held.push(view);
    else viewsOf.set(view.tableId, [view]);
  }
  // The views everyone has: one person's own stay with that person.
  const sharedIn = (tableId: string) =>
    (viewsOf.get(tableId) ?? []).filter((view) => !view.ownerId);
  const ownOf = new Map<string, ColumnRow[]>();
  for (const column of sortColumns(rows.columns)) {
    const held = ownOf.get(column.tableId);
    if (held) held.push(column);
    else ownOf.set(column.tableId, [column]);
  }
  for (const table of tableRows) {
    placed.set(table.id, {
      key: idToKey.get(table.id) ?? tableKey(table.name, keys),
      views: new Map(sharedIn(table.id).map((view, rank) => [view.id, rank])),
      fields: new Set((ownOf.get(table.id) ?? []).map((column) => column.name)),
    });
  }

  for (const table of tableRows) {
    const here = placed.get(table.id);
    if (!here) continue;
    const { key, views: viewRanks } = here;
    const engine = engineOf(table.id);
    const own = ownOf.get(table.id) ?? [];
    const stored = own.filter(
      (column) =>
        !LINK_TYPES.has(column.fieldType) &&
        !COMPUTED_TYPES.has(column.fieldType),
    );
    const primary = own.find((column) => column.isPrimary)?.name;

    const shared = sharedIn(table.id);
    if (shared.length > MAX_SNAPSHOT_VIEWS) {
      throw new AppError("too_large_snapshot");
    }

    const links: SourceTable["links"] = [];
    for (const column of own.filter((item) => LINK_TYPES.has(item.fieldType))) {
      const engineColumn = engine.table.columns.find(
        (item) => item.id === column.id,
      );
      const relation = engineColumn?.relation;
      if (!relation || relation.direction !== "forward") continue;
      const linked = placed.get(relation.targetTableId);
      const targetPhysical = physicalOf.get(relation.targetTableId);
      if (!linked || !targetPhysical) continue;
      const mark = `${key}:${column.name}`;
      if (emittedLinks.has(mark)) continue;
      emittedLinks.add(mark);
      const saved = rows.relations.find(
        (item) => item.fromColumnId === column.id,
      );
      const inverse = saved?.inverseColumnId
        ? rows.columns.find((item) => item.id === saved.inverseColumnId)
        : undefined;
      snapshotLinks.push({
        from: key,
        to: linked.key,
        name: column.name,
        label: column.label,
        inverseLabel: inverse?.label ?? column.label,
        ...(inverse ? { inverseName: inverse.name } : {}),
        twoWay: inverse !== undefined,
        multiple: relation.kind === "many_to_many",
        description: column.description ?? undefined,
        selectFrom: selectionOf(columnConfig(column).selectFrom, linked),
        inverseDescription: inverse?.description ?? undefined,
        inverseSelectFrom:
          inverse && selectionOf(columnConfig(inverse).selectFrom, here),
      });
      links.push({ name: column.name, targetPhysical });
    }

    for (const column of own.filter((item) =>
      COMPUTED_TYPES.has(item.fieldType),
    )) {
      const { relation, target, fn, filter, number } = columnConfig(column);
      if (relation === undefined || target === undefined) continue;
      // No table is linked when it is in the trash: the field reads as
      // empty, and its condition then names nothing here.
      const linked = engine.table.columns.find(
        (item) => item.name === relation,
      )?.relation;
      const fields = linked && placed.get(linked.targetTableId)?.fields;
      computed.push({
        table: key,
        name: column.name,
        label: column.label,
        relation,
        target,
        fn,
        description: column.description ?? undefined,
        filter: filter && filterWithin(filter, fields ?? new Set()),
        number,
      });
    }

    const write = writeColumns(engine);
    const typed = (type: FieldType) =>
      new Set(
        write
          .filter((column) => column.fieldType === type)
          .map((column) => column.name),
      );
    const held = new Set(stored.map((column) => column.name));
    // A link whose table does not come along does not either.
    const kept = new Set(
      engine.table.columns
        .filter(
          ({ relation }) => !relation || placed.has(relation.targetTableId),
        )
        .map((column) => column.name),
    );
    const rowTemplates = await rowTemplatesToCopy(
      db,
      table,
      engine.table.columns.filter((column) => held.has(column.name)),
    );
    tables.push({
      key,
      id: table.id,
      physicalName: table.physicalName,
      engine,
      viewRanks,
      snapshot: {
        key,
        name: table.name,
        description: table.description ?? undefined,
        // A folder in the trash holds no table: its tables went back to
        // the root when it was deleted.
        folder: table.folderId ? folderName.get(table.folderId) : undefined,
        ...(table.trailReads ? { trailReads: true as const } : {}),
        ...(rowTemplates.length > 0 ? { rowTemplates } : {}),
        columns: stored.map((column) => {
          const definition = definitionOf(column);
          const { button, watch } = columnConfig(column);
          return {
            ...definition,
            config: {
              ...definition.config,
              ...(button?.when
                ? {
                    button: {
                      ...button,
                      when: filterWithin(button.when, kept),
                    },
                  }
                : {}),
              ...(watch
                ? { watch: watchWithin(watch, (name) => kept.has(name)) }
                : {}),
            },
          };
        }),
        primary,
        ...keptOrder(own),
        views: shared.map((view) => ({
          name: view.name,
          viewType: view.viewType,
          config: normalizeViewConfig(view.config, view.viewType),
          ...(view.locked ? { locked: true as const } : {}),
        })),
      },
      writable: write.map((column) => column.name),
      fileColumns: typed("attachment"),
      userColumns: typed("user"),
      links,
    });
  }
  if (
    snapshotLinks.length > MAX_SNAPSHOT_LINKS ||
    computed.length > MAX_SNAPSHOT_LINKS
  ) {
    throw new AppError("too_large_snapshot");
  }
  return {
    base: { name: base.name, description: base.description },
    tables,
    links: snapshotLinks,
    computed,
    folders: folders.map((folder) => ({ name: folder.name })),
    dashboards: await describeDashboards(db, baseId, placed),
  };
}

/**
 * Where a snapshot keeps a table: its key, its shared views by their rank,
 * and the names of its fields.
 */
type PlacedTable = {
  key: string;
  views: ReadonlyMap<string, number>;
  fields: ReadonlySet<string>;
};

/**
 * The base's dashboards in their order, each widget naming the table it
 * reads by its key and its view by its rank there. A widget that reads
 * what the snapshot does not hold (a table that lives in a client's
 * database, a view only its author has) is left out and counted: under
 * its title, without its view, it would show another figure.
 */
async function describeDashboards(
  db: Database,
  baseId: string,
  tables: ReadonlyMap<string, PlacedTable>,
): Promise<SnapshotDashboard[]> {
  const boards = await listDashboards(db, baseId);
  if (boards.length === 0) return [];
  if (boards.length > MAX_SNAPSHOT_DASHBOARDS) {
    throw new AppError("too_large_snapshot");
  }
  const widgets = await db
    .selectFrom("dashboardWidgets")
    .selectAll()
    .where(
      "dashboardId",
      "in",
      boards.map((board) => board.id),
    )
    .orderBy("y", "asc")
    .orderBy("x", "asc")
    .orderBy("createdAt", "asc")
    .orderBy("id", "asc")
    .execute();
  const shared = await db
    .selectFrom("dashboards")
    .select(["id", "filters"])
    .where("baseId", "=", baseId)
    .execute();
  const filtersOf = new Map(
    shared.map((board) => [board.id, storedFilters(board)]),
  );
  const widgetsOf = new Map<string, typeof widgets>();
  for (const widget of widgets) {
    const listed = widgetsOf.get(widget.dashboardId);
    if (listed) listed.push(widget);
    else widgetsOf.set(widget.dashboardId, [widget]);
  }
  return boards.map((board) => {
    const kept: SnapshotDashboard["widgets"] = [];
    let left = 0;
    for (const widget of widgetsOf.get(board.id) ?? []) {
      const read = dashboardWidgetConfigSchema.safeParse({
        kind: widget.kind,
        config: widget.config,
      });
      const config = read.success ? read.data.config : undefined;
      const tableId = config && "tableId" in config ? config.tableId : null;
      const table = tableId === null ? undefined : tables.get(tableId);
      const viewId = config && "viewId" in config ? config.viewId : undefined;
      const view = viewId === undefined ? undefined : table?.views.get(viewId);
      if (
        !config ||
        (tableId !== null && !table) ||
        (viewId !== undefined && view === undefined)
      ) {
        left += 1;
        continue;
      }
      kept.push({
        title: widget.title,
        kind: widget.kind,
        x: widget.x,
        y: widget.y,
        w: widget.w,
        h: widget.h,
        ...(table ? { table: table.key } : {}),
        ...(view === undefined ? {} : { view }),
        config: widgetSettings(config),
      });
    }
    if (kept.length > MAX_SNAPSHOT_WIDGETS) {
      throw new AppError("too_large_snapshot");
    }
    // A filter goes with the fields of the tables that go, and not at all
    // when none does: what it filtered is left out too.
    const filters = (filtersOf.get(board.id) ?? []).flatMap(
      ({ fields, ...filter }) => {
        const held = fields.flatMap(({ tableId, column }) => {
          const table = tables.get(tableId);
          return table?.fields.has(column)
            ? [{ table: table.key, column }]
            : [];
        });
        return held.length > 0 ? [{ ...filter, fields: held }] : [];
      },
    );
    return {
      name: board.name,
      ...(board.description ? { description: board.description } : {}),
      ...(filters.length > 0 ? { filters } : {}),
      widgets: kept,
      ...(left > 0 ? { left } : {}),
    };
  });
}

/** The sequence numbers of some rows of a table, by their ids. */
async function seqsOf(
  db: Database,
  table: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const seqs = new Map<string, string>();
  for (let start = 0; start < ids.length; start += MAX_SNAPSHOT_LINK_PAIRS) {
    const found = await runStatement(
      db,
      buildRowSeqs({
        table,
        ids: ids.slice(start, start + MAX_SNAPSHOT_LINK_PAIRS),
      }),
    );
    for (const row of found) seqs.set(String(row.id), String(row.seq));
  }
  return seqs;
}

/**
 * A table's rows as the lines of its entry, read a range of sequence
 * numbers at a time: each row's cells, its number and place, and the
 * numbers of the rows its links name and, given the table's circuit, what
 * the row is. A row added or removed while it reads is written once or not
 * at all, never twice.
 */
async function* tableLines(
  db: Database,
  table: SourceTable,
  attachments: SnapshotAttachments,
  onRows: (count: number) => Promise<void>,
  circuit: CircuitDefinition | undefined,
): AsyncGenerator<string> {
  const fields = [...table.writable, ...table.links.map((link) => link.name)];
  const followed = circuit ? await stampsOf(db, table.id) : [];
  let after = "0";
  for (;;) {
    const keys = await runStatement(
      db,
      buildSnapshotKeys({
        table: table.physicalName,
        after,
        limit: SNAPSHOT_PAGE,
        state: circuit !== undefined,
        followed,
      }),
    );
    const last = keys.at(-1);
    if (!last) return;
    after = String(last.seq);
    const page = await readPage(
      db,
      table.engine,
      {
        rowIds: keys.map((key) => String(key.id)),
        fields,
        limit: keys.length,
      },
      { total: false },
    );
    const byId = new Map(page.rows.map((row) => [row.id, row]));
    const rows: Array<{
      source: RowRecord;
      seq: string;
      position: string;
      cells: Record<string, CellValue | string | undefined>;
      state?: SnapshotRowState;
    }> = [];
    for (const key of keys) {
      const source = byId.get(String(key.id));
      // Removed between the two reads.
      if (!source) continue;
      if (circuit && !hasState(circuit, String(key.status))) {
        throw new AppError("circuit_changed");
      }
      const cells: Record<string, CellValue | string | undefined> = {};
      for (const name of table.writable)
        cells[name] = toCell(ownValue(source, name));
      rows.push({
        source,
        seq: String(key.seq),
        position: String(key.position),
        cells,
        ...(circuit
          ? {
              state: snapshotRowStateSchema.parse({
                status: key.status,
                createdAt: key.createdAt,
                updatedAt: key.updatedAt,
                createdBy: key.createdBy,
                updatedBy: key.updatedBy,
                ...(followed.length > 0
                  ? {
                      fields: Object.fromEntries(
                        followed.map(({ column }) => [column, key[column]]),
                      ),
                    }
                  : {}),
              }),
            }
          : {}),
      });
    }
    await describeCells(
      db,
      table.id,
      rows.map((row) => row.cells) as NonNullable<SnapshotTable["rows"]>,
      {
        fileColumns: table.fileColumns,
        userColumns: table.userColumns,
        attachments,
      },
    );
    for (const link of table.links) {
      const targets = [
        ...new Set(
          rows.flatMap((row) => linkIds(ownValue(row.source, link.name))),
        ),
      ];
      const seqs =
        targets.length > 0
          ? await seqsOf(db, link.targetPhysical, targets)
          : new Map<string, string>();
      for (const row of rows) {
        const named = linkIds(ownValue(row.source, link.name)).flatMap((id) => {
          const seq = seqs.get(id);
          return seq ? [seq] : [];
        });
        if (named.length > 0) row.cells[link.name] = named;
      }
    }
    for (const row of rows) {
      const line = writeSnapshotLine({
        seq: row.seq,
        position: row.position,
        cells: row.cells,
        state: row.state,
      });
      const text = JSON.stringify(line);
      // Refused here: written, it would be a copy nothing can read back.
      if (Buffer.byteLength(text, "utf8") > MAX_SNAPSHOT_LINE_BYTES) {
        throw new AppError("snapshot_row_too_large", table.snapshot.name);
      }
      yield `${text}\n`;
    }
    await onRows(rows.length);
  }
}

/** A row's id as a native table gives it. */
const ROW_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whether any row of a table has a comment: none, no entry. */
async function hasComments(db: Database, tableId: string): Promise<boolean> {
  const found = await db
    .selectFrom("comments")
    .select("id")
    .where("tableId", "=", tableId)
    .limit(1)
    .executeTakeFirst();
  return found !== undefined;
}

/**
 * A table's comments as the lines of its entry in an instance's own copy
 * (ADR 0122): row by row, each row's in the order they were written, so
 * that a reply follows what it answers. A comment on a row the copy does
 * not hold, one in the trash, stays behind. One on a field names it (ADR
 * 0248), and the files it carries go into `attachments` (ADR 0272).
 */
async function* commentLines(
  db: Database,
  table: SourceTable,
  attachments: SnapshotAttachments,
  onComments: (count: number) => void,
): AsyncGenerator<string> {
  let after: { rowId: string; at: string; id: string } | undefined;
  for (;;) {
    let query = db
      .selectFrom("comments as c")
      .leftJoin("dataColumns as f", "f.id", "c.columnId")
      .select([
        "c.id",
        "c.rowId",
        "c.parentId",
        "c.authorId",
        "c.body",
        // One deleted has let its files go.
        sql<
          string[]
        >`case when c.deleted_at is null then c.files else '{}' end`.as(
          "files",
        ),
        "c.resolvedBy",
        "f.name as field",
        exactInstant("c.createdAt").as("createdAt"),
        exactInstant("c.updatedAt").as("updatedAt"),
        exactInstant("c.deletedAt").as("deletedAt"),
        exactInstant("c.resolvedAt").as("resolvedAt"),
      ])
      .where("c.tableId", "=", table.id)
      // One on a field in the trash stays behind with it.
      .where("f.deletedAt", "is", null)
      .orderBy("c.rowId")
      .orderBy("c.createdAt")
      .orderBy("c.id")
      .limit(SNAPSHOT_PAGE);
    if (after) {
      const { rowId, at, id } = after;
      query = query.where(
        sql<boolean>`(c.row_id, c.created_at, c.id) > (${rowId}, ${at}::timestamptz, ${id}::uuid)`,
      );
    }
    const page = await query.execute();
    const last = page.at(-1);
    if (!last) return;
    after = { rowId: last.rowId, at: last.createdAt, id: last.id };
    const rowIds = [...new Set(page.map((comment) => comment.rowId))].filter(
      (id) => ROW_UUID.test(id),
    );
    const seqs =
      rowIds.length > 0
        ? await seqsOf(db, table.physicalName, rowIds)
        : new Map<string, string>();
    const files = await namedFiles(
      db,
      table.id,
      page.flatMap((comment) => (seqs.has(comment.rowId) ? comment.files : [])),
      attachments,
    );
    let count = 0;
    for (const comment of page) {
      const row = seqs.get(comment.rowId);
      if (!row) continue;
      const named = files(comment.files);
      const line: SnapshotComment = {
        id: comment.id,
        row,
        parent: comment.parentId,
        author: comment.authorId,
        body: comment.body,
        createdAt: comment.createdAt,
        updatedAt: comment.updatedAt,
        deletedAt: comment.deletedAt,
        resolvedAt: comment.resolvedAt,
        resolvedBy: comment.resolvedBy,
        ...(comment.field === null ? {} : { field: comment.field }),
        ...(named.length > 0 ? { files: named } : {}),
      };
      count += 1;
      yield `${JSON.stringify(snapshotCommentSchema.parse(line))}\n`;
    }
    onComments(count);
  }
}

/** A snapshot's JSON, refused past its size. */
function snapshotBytes(snapshot: BaseSnapshot): Buffer {
  const bytes = Buffer.from(`${JSON.stringify(snapshot)}\n`, "utf8");
  if (bytes.length > MAX_SNAPSHOT_BYTES) {
    throw new AppError("too_large_snapshot");
  }
  return bytes;
}

/** A snapshot written out: JSON bytes, or an archive in a local file. */
type PackedSnapshot =
  | { kind: "json"; bytes: Buffer; filename: string }
  | { kind: "zip"; path: string; size: number; filename: string };

export type WrittenSnapshot = {
  /** What the snapshot holds, its rows counted but read from its entries. */
  snapshot: BaseSnapshot;
  packed: PackedSnapshot;
  /** Rows written, all tables together. */
  rows: number;
  /** Files the snapshot's cells name. */
  files: number;
  /**
   * A digest of what the archive holds, the instant it was written left out:
   * the same for a base nothing changed in. Null without data.
   */
  digest: string | null;
};

/**
 * Writes a portable snapshot of a base (version 3, ADR 0076): without data,
 * its schema and views as JSON; with data, a ZIP archive in `folder` whose
 * every table's rows are the lines of their own entry, deflated as they are
 * read, beside its members, the files its cells name, and `snapshot.json`.
 * Nothing but a page of rows is held in memory: a snapshot holds as many
 * rows as `maxRows` allows. `embedFiles: false` leaves the files out, for a
 * copy made inside the instance, which reads them from its store.
 * `keepRowState` writes version 4 (ADR 0117, 0167), each row with its
 * dates, authors, and status, and each table's circuit: for a copy that
 * stays on this instance.
 */
export async function writeBaseSnapshot(
  db: Database,
  files: FileStore,
  baseId: string,
  input: SnapshotInput,
): Promise<WrittenSnapshot> {
  // Every read sees the base at one instant: a row, a link or a field
  // changed meanwhile is in all of them or in none. The files are copied
  // once the reads are done, a copy from the store taking longer than a
  // transaction may wait.
  const read = await db
    .transaction()
    .setIsolationLevel("repeatable read")
    .setAccessMode("read only")
    .execute((tx) => readBaseSnapshot(tx, baseId, input));
  return "whole" in read ? read.whole : packSnapshot(files, read, input);
}

type SnapshotInput = {
  withData: boolean;
  folder: string;
  /** The most rows the snapshot holds, all tables together. */
  maxRows: number;
  embedFiles?: boolean;
  keepRowState?: boolean;
  onProgress?: (done: number, total: number | null) => Promise<void>;
};

/** What the reads of a snapshot with data leave for its packing. */
type SnapshotRead = {
  writer: ZipWriter;
  path: string;
  head: Record<string, unknown>;
  tables: SnapshotTable[];
  members: Awaited<ReturnType<typeof baseMembers>>;
  groups: Awaited<ReturnType<typeof keptGroups>> | undefined;
  attachments: SnapshotAttachments;
  written: number;
  baseName: string;
  /** Fed with each entry of rows and comments, as they are written. */
  digest: Hash;
};

/**
 * Reads what a snapshot holds, inside the one transaction it is given:
 * without data, the whole snapshot; with data, the rows written to the
 * archive's entries and what its packing needs.
 */
async function readBaseSnapshot(
  db: Database,
  baseId: string,
  input: SnapshotInput,
): Promise<{ whole: WrittenSnapshot } | SnapshotRead> {
  const described = await describeBase(db, baseId);
  const own = input.keepRowState === true;
  const keepState = input.withData && own;
  // Read before the rows: one in a state it lacks stops the writing, as
  // the copy could not be read back.
  const circuits = new Map<string, CircuitDefinition>();
  if (own) {
    for (const table of described.tables) {
      const { circuit, given } = await circuitToCopy(db, table.id);
      circuits.set(table.id, circuit);
      if (given) table.snapshot.circuit = given;
    }
  }
  const head = {
    kind: SNAPSHOT_KIND,
    version: own ? SNAPSHOT_KEPT_VERSION : SNAPSHOT_VERSION,
    exportedAt: new Date().toISOString(),
    base: {
      name: described.base.name,
      description: described.base.description ?? undefined,
    },
    links: described.links,
    computed: described.computed,
    // Named only when the base has some: without folders, the snapshot
    // is the one an instance that knows none reads.
    ...(described.folders.length > 0 ? { folders: described.folders } : {}),
    // Its dashboards, on the same terms.
    ...(described.dashboards.length > 0
      ? { dashboards: described.dashboards }
      : {}),
  };
  if (!input.withData) {
    const snapshot = baseSnapshotSchema.parse({
      ...head,
      tables: described.tables.map((table) => table.snapshot),
    });
    await input.onProgress?.(1, 1);
    return {
      whole: {
        snapshot,
        packed: {
          kind: "json",
          bytes: snapshotBytes(snapshot),
          filename: snapshotFilename(described.base.name),
        },
        rows: 0,
        files: 0,
        digest: null,
      },
    };
  }

  let total = 0;
  for (const table of described.tables) {
    const counted = await readPage(
      db,
      table.engine,
      { limit: 1, fields: [] },
      { total: true },
    );
    total += counted.total ?? 0;
  }
  if (total > input.maxRows) throw new AppError("snapshot_too_many_rows");

  const path = join(input.folder, "snapshot.zip");
  const writer = new ZipWriter(path);
  const attachments: SnapshotAttachments = new Map();
  const digest = createHash("sha256");
  let written = 0;
  await input.onProgress?.(0, total);
  try {
    const ranks: ViewRanks = new Map(
      described.tables.map((table) => [table.id, table.viewRanks]),
    );
    const access = await tablesAccess(
      db,
      described.tables.map((table) => table.id),
      ranks,
    );
    // The instance's own copy keeps its groups' roles too, an empty list
    // saying there were none (a copy made before kept nothing of them).
    const groups = keepState
      ? await keptGroups(
          db,
          baseId,
          described.tables.map((table) => table.id),
          ranks,
        )
      : undefined;
    const tables: SnapshotTable[] = [];
    for (const table of described.tables) {
      let rowCount = 0;
      await writer.addDeflatedStream(
        snapshotRowsEntry(table.key),
        digested(
          digest,
          snapshotRowsEntry(table.key),
          tableLines(
            db,
            table,
            attachments,
            async (count) => {
              rowCount += count;
              written += count;
              // Rows added while it reads count too.
              if (written > input.maxRows) {
                throw new AppError("snapshot_too_many_rows");
              }
              await input.onProgress?.(Math.min(written, total), total);
            },
            keepState ? circuits.get(table.id) : undefined,
          ),
        ),
      );
      // The instance's own copy brings its rows' comments along.
      let comments = 0;
      if (keepState && rowCount > 0 && (await hasComments(db, table.id))) {
        await writer.addDeflatedStream(
          snapshotCommentsEntry(table.key),
          digested(
            digest,
            snapshotCommentsEntry(table.key),
            commentLines(db, table, attachments, (count) => {
              comments += count;
              if (comments > MAX_SNAPSHOT_COMMENTS) {
                throw new AppError("too_large_snapshot");
              }
            }),
          ),
        );
      }
      const people = access.get(table.id);
      tables.push({
        ...table.snapshot,
        rowCount,
        ...(people?.length ? { access: people } : {}),
        ...(groups ? { groups: groups.tables.get(table.id) ?? [] } : {}),
        ...(comments > 0 ? { comments } : {}),
      });
    }
    return {
      writer,
      path,
      head,
      tables,
      members: await baseMembers(db, baseId),
      groups,
      attachments,
      written,
      baseName: described.base.name,
      digest,
    };
  } catch (error) {
    writer.abort();
    throw snapshotError(error);
  }
}

/** An entry's lines as they are, each fed to the digest with its name. */
async function* digested(
  digest: Hash,
  entry: string,
  lines: AsyncIterable<string>,
): AsyncGenerator<string> {
  digest.update(`${entry}\n`);
  for await (const line of lines) {
    digest.update(line);
    yield line;
  }
}

/** A failure of the archive is a snapshot too large; any other stays. */
function snapshotError(error: unknown): unknown {
  return error instanceof ZipError
    ? new AppError("too_large_snapshot", { cause: error })
    : error;
}

/**
 * Packs what the reads left: the files the cells name, copied from the
 * store, then `snapshot.json`, and closes the archive.
 */
async function packSnapshot(
  files: FileStore,
  read: SnapshotRead,
  input: SnapshotInput,
): Promise<WrittenSnapshot> {
  const { writer, attachments } = read;
  try {
    if (attachments.size > MAX_SNAPSHOT_FILES) {
      throw new AppError("too_large_snapshot");
    }
    const listed: SnapshotFile[] = [];
    if (input.embedFiles ?? true) {
      // A file the store no longer has is left out, and import reports it.
      for (const [key, file] of attachments) {
        const stored = await files.open(key);
        if (!stored) continue;
        const hash = createHash("sha256");
        const size = await writer.addStream(
          `files/${key}`,
          stored.body,
          (chunk) => hash.update(chunk),
        );
        listed.push({
          id: key,
          name: file.name,
          size,
          sha256: hash.digest("hex"),
        });
      }
    }
    const snapshot = baseSnapshotSchema.parse({
      ...read.head,
      tables: read.tables,
      members: read.members,
      ...(read.groups ? { groups: read.groups.base } : {}),
      ...(listed.length > 0 ? { files: listed } : {}),
    });
    await writer.addBuffer(SNAPSHOT_ENTRY, snapshotBytes(snapshot));
    // Its files are in it by their own digest.
    const { exportedAt: _written, ...held } = snapshot;
    read.digest.update(`${SNAPSHOT_ENTRY}\n`).update(JSON.stringify(held));
    const size = await writer.finish();
    assertArchiveWeight({ bytes: size, inflated: writer.inflated });
    return {
      snapshot,
      packed: {
        kind: "zip",
        path: read.path,
        size,
        filename: snapshotFilename(read.baseName, true),
      },
      rows: read.written,
      files: attachments.size,
      digest: read.digest.digest("hex"),
    };
  } catch (error) {
    writer.abort();
    throw snapshotError(error);
  }
}

/**
 * Files as a copy names them, `{ file, name }`, once read: those of another
 * table are not this one's and are left out. Each one named goes into
 * `attachments`, which the archive then holds.
 */
async function namedFiles(
  db: Database,
  tableId: string,
  keys: readonly string[],
  attachments: SnapshotAttachments,
): Promise<(keys: readonly string[]) => SnapshotFileRef[]> {
  const meta = await loadAttachmentMeta(db, keys);
  return (asked) =>
    asked.flatMap((key) => {
      const found = meta.get(key);
      if (!found || found.tableId !== tableId) return [];
      attachments.set(key, { name: found.filename, size: found.size });
      return [{ file: key, name: found.filename }];
    });
}

/**
 * Attachment cells as their files, `{ file, name }`, and user cells as
 * emails: what another instance can resolve.
 */
async function describeCells(
  db: Database,
  tableId: string,
  rows: NonNullable<SnapshotTable["rows"]>,
  input: {
    fileColumns: ReadonlySet<string>;
    userColumns: ReadonlySet<string>;
    attachments: SnapshotAttachments;
  },
): Promise<void> {
  const strings = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  const keys = new Set<string>();
  const userIds = new Set<string>();
  for (const row of rows) {
    for (const name of input.fileColumns) {
      for (const key of strings(ownValue(row, name))) keys.add(key);
    }
    for (const name of input.userColumns) {
      for (const id of strings(ownValue(row, name))) userIds.add(id);
    }
  }
  const named = await namedFiles(db, tableId, [...keys], input.attachments);
  const emails = new Map<string, string>();
  const ids = [...userIds];
  for (let start = 0; start < ids.length; start += 1_000) {
    const found = await db
      .selectFrom("users")
      .select(["id", "email"])
      .where("id", "in", ids.slice(start, start + 1_000))
      .execute();
    for (const user of found) emails.set(user.id, user.email);
  }
  for (const row of rows) {
    for (const name of input.fileColumns) {
      if (!Object.hasOwn(row, name)) continue;
      const files = named(strings(ownValue(row, name)));
      row[name] = files.length > 0 ? files : null;
    }
    for (const name of input.userColumns) {
      if (!Object.hasOwn(row, name)) continue;
      const people = strings(ownValue(row, name)).flatMap((id) => {
        const email = emails.get(id);
        return email ? [email] : [];
      });
      row[name] = people.length > 0 ? people : null;
    }
  }
}

/** What an import could not bring as it was. */
type SnapshotImportReport = {
  /** Files stored again, and those the snapshot lacked or that failed. */
  files: number;
  filesMissing: number;
  /** Files of a kind or an extension this instance refuses, left out. */
  filesRefused: number;
  /** People in user cells found here, and those left out. */
  people: number;
  peopleDropped: number;
  /** Members given their role back, and those without an account here. */
  members: number;
  membersMissing: number;
  /** Members left out because they have left the base since. */
  membersLeft: number;
  /**
   * Members left out because a role they held, on the base or one of its
   * tables, was made on another instance: no role here gives exactly what
   * it gave, and nobody sees more of the new base than of the old one.
   */
  membersRoleMissing: number;
  /**
   * Widgets their dashboards came without: they read a table or a view
   * the snapshot does not hold.
   */
  widgetsLeft: number;
  /** Signed rows come back locked: a signature stays with what it signed. */
  signaturesLeft?: number;
  /**
   * A restore point's group roles left out: the group is gone, or a role
   * it held was made on another instance or changed since.
   */
  groupsLeft?: number;
};

/** Rows of access a statement writes at a time. */
const ACCESS_BATCH = 1_000;

/** The active accounts of some addresses, by their address in lower case. */
async function activeAccounts(
  db: Database,
  addresses: Iterable<string>,
): Promise<Map<string, string>> {
  const emails = [...new Set([...addresses].map((item) => item.toLowerCase()))];
  const accounts = new Map<string, string>();
  for (let start = 0; start < emails.length; start += 1_000) {
    const found = await db
      .selectFrom("users")
      .select(["id", "email"])
      .where("email", "in", emails.slice(start, start + 1_000))
      .where("disabledAt", "is", null)
      .execute();
    for (const user of found) accounts.set(user.email.toLowerCase(), user.id);
  }
  return accounts;
}

/**
 * The made roles here the snapshot's members name, and the addresses whose
 * made role finds none: those are given nothing of the new base.
 */
async function madeRolesOf(
  db: Database,
  parsed: Pick<BaseSnapshot, "members" | "tables" | "groups">,
): Promise<Pick<Restoring, "made" | "unmatched">> {
  const held = [
    ...(parsed.members ?? []).map((member) => ({
      email: member.email,
      role: member.role,
    })),
    ...parsed.tables.flatMap((table) =>
      (table.access ?? []).flatMap((item) =>
        item.role ? [{ email: item.email, role: item.role }] : [],
      ),
    ),
  ];
  const made = await madeRolesHere(db, [
    ...held.map((item) => item.role),
    // A restore point's groups name made roles too (ADR 0117).
    ...(parsed.groups ?? []).map((item) => item.role),
    ...parsed.tables.flatMap((table) =>
      (table.groups ?? []).map((item) => item.role),
    ),
  ]);
  const unmatched = new Set(
    held
      .filter((item) => givenBack(item.role, made) === null)
      .map((item) => item.email.toLowerCase()),
  );
  return { made, unmatched };
}

/** A role given back, and when it ends (ADR 0146). */
type HeldRole = GivenColumns & { endsAt: Date | null };

/** Who gets their access back on the new base: its importer has it all. */
type Restoring = {
  userId: string;
  accounts: ReadonlyMap<string, string>;
  /** Only these accounts, when given: the others are counted as left. */
  keep?: ReadonlySet<string>;
  /** Only these groups, when given: the others are counted as left. */
  keepGroups?: ReadonlySet<string>;
  /** The made roles here the snapshot names, by name and acts. */
  made: ReadonlyMap<string, string>;
  /** Addresses whose made role, on the base or a table, has no match here. */
  unmatched: ReadonlySet<string>;
};

/**
 * The members a rule binds on one of the snapshot's tables. A snapshot
 * made before roles added up (ADR 0131) may hold a rule beside a role on
 * the base: such a person is given back a role on each table instead, as
 * the upgrade does, so the rule still narrows what they see.
 */
function ruledMembers(tables: readonly SnapshotTable[]): Set<string> {
  return new Set(
    tables.flatMap((table) =>
      (table.access ?? []).flatMap((item) =>
        item.rowFilter || item.columns?.length
          ? [item.email.toLowerCase()]
          : [],
      ),
    ),
  );
}

/**
 * Gives the snapshot's members with an active account here their role on
 * the new base. Its importer keeps theirs. A member a rule binds gets it
 * on each table instead (`ruledMembers`): returned, by account.
 */
async function restoreMembers(
  db: Database,
  baseId: string,
  members: NonNullable<BaseSnapshot["members"]>,
  restoring: Restoring,
  report: SnapshotImportReport,
  ruled: ReadonlySet<string>,
): Promise<Map<string, HeldRole>> {
  const held = new Map<string, HeldRole>();
  const grants = new Map<string, HeldRole>();
  for (const member of members) {
    const email = member.email.toLowerCase();
    const id = restoring.accounts.get(email);
    const given = givenBack(member.role, restoring.made);
    const endsAt = endOf(member.until);
    if (!id) report.membersMissing += 1;
    else if (restoring.keep && !restoring.keep.has(id)) report.membersLeft += 1;
    else if (id === restoring.userId) continue;
    // A role that has ended since is not given back (ADR 0146).
    else if (endsAt === "ended") report.membersLeft += 1;
    else if (
      !given ||
      restoring.unmatched.has(email) ||
      // A program owns no base (ADR 0269), whatever the file says.
      (given.role === "owner" && isProgramAddress(email))
    ) {
      report.membersRoleMissing += 1;
    } else if (ruled.has(email)) held.set(id, { ...given, endsAt });
    else grants.set(id, { ...given, endsAt });
  }
  report.members += grants.size + held.size;
  if (grants.size === 0) return held;
  await withAudit(
    db,
    { userId: restoring.userId, source: "snapshot" },
    async (tx) => {
      await tx
        .insertInto("attributions")
        .values(
          [...grants].map(([userId, given]) => ({
            userId,
            ...given,
            scope: "base" as const,
            scopeId: baseId,
          })),
        )
        .execute();
      await enrolHolders(tx, baseId);
    },
  );
  return held;
}

/**
 * Gives a restore point's groups back their roles, as the point kept them:
 * on the new base, and on each new table with its rules. A group gone
 * since, or no longer in the base (ADR 0181), or a role no longer here, is
 * left out and counted.
 */
async function restoreGroups(
  db: Database,
  baseId: string,
  parsed: Pick<BaseSnapshot, "groups" | "tables">,
  ids: ReadonlyMap<string, string>,
  restoring: Restoring,
  report: SnapshotImportReport,
): Promise<void> {
  type Named = NonNullable<SnapshotTable["groups"]>[number] & {
    scope: "base" | "table";
    scopeId: string;
  };
  const named: Named[] = [
    ...(parsed.groups ?? []).map((item) => ({
      ...item,
      scope: "base" as const,
      scopeId: baseId,
    })),
    ...parsed.tables.flatMap((table) => {
      const tableId = ids.get(table.key);
      return tableId
        ? (table.groups ?? []).map((item) => ({
            ...item,
            scope: "table" as const,
            scopeId: tableId,
          }))
        : [];
    }),
  ];
  if (named.length === 0) return;
  const here = await groupsOpenTo(
    db,
    baseId,
    named.map((item) => item.group),
  );
  const given = named.flatMap((item) => {
    const role = givenBack(item.role, restoring.made);
    const endsAt = endOf(item.until);
    const gone =
      !here.has(item.group) || restoring.keepGroups?.has(item.group) === false;
    if (!role || gone || endsAt === "ended") return [];
    return [
      {
        groupId: item.group,
        ...role,
        scope: item.scope,
        scopeId: item.scopeId,
        endsAt,
        givenBy: restoring.userId,
        rowFilter: item.rowFilter ?? null,
        fieldAccess: storedFieldAccess(item.columns),
        viewIds: noViewYet(item.views),
      },
    ];
  });
  const left = named.length - given.length;
  if (left > 0) report.groupsLeft = (report.groupsLeft ?? 0) + left;
  if (given.length === 0) return;
  await withAudit(db, { userId: restoring.userId, source: "snapshot" }, (tx) =>
    tx.insertInto("attributions").values(given).execute(),
  );
}

/**
 * An access the snapshot limits to some views opens none until those
 * views are made again (`restoreViewAllowances`): the roles are given
 * back before the views exist.
 */
function noViewYet(views: readonly number[] | undefined) {
  return views ? sql<string[]>`ARRAY[]::uuid[]` : null;
}

/**
 * The views each limited access may open, once the table's views are
 * made: the snapshot's places become the new views' ids.
 */
async function restoreViewAllowances(
  db: Database,
  tables: readonly SnapshotTable[],
  ids: ReadonlyMap<string, string>,
  viewIds: ReadonlyMap<string, string[]>,
  restoring: Restoring,
): Promise<void> {
  for (const table of tables) {
    const tableId = ids.get(table.key);
    const made = viewIds.get(table.key) ?? [];
    if (!tableId) continue;
    const limited: Array<{
      column: "userId" | "groupId";
      id: string;
      views: readonly number[];
    }> = [
      ...(table.access ?? []).flatMap((item) => {
        const userId = restoring.accounts.get(item.email.toLowerCase());
        return item.views && userId
          ? [{ column: "userId" as const, id: userId, views: item.views }]
          : [];
      }),
      ...(table.groups ?? []).flatMap((item) =>
        item.views
          ? [{ column: "groupId" as const, id: item.group, views: item.views }]
          : [],
      ),
    ];
    if (limited.length === 0) continue;
    await withAudit(
      db,
      { userId: restoring.userId, tableId, source: "snapshot" },
      async (tx) => {
        for (const access of limited) {
          const opened = [
            ...new Set(access.views.flatMap((rank) => made[rank] ?? [])),
          ];
          if (opened.length === 0) continue;
          await tx
            .updateTable("attributions")
            .set({ viewIds: sqlArray(opened, "uuid") })
            .where(access.column, "=", access.id)
            .where("scope", "=", "table")
            .where("scopeId", "=", tableId)
            .where("viewIds", "is not", null)
            .execute();
        }
      },
    );
  }
}

/**
 * Gives each person their own role and rules on the new tables, as the
 * snapshot keeps them: nobody sees more of the new base than they saw of
 * the base it was made of. A member held from the base (`restoreMembers`)
 * gets its role on each table, with the rules there.
 */
async function restoreTableAccess(
  db: Database,
  tables: readonly SnapshotTable[],
  ids: ReadonlyMap<string, string>,
  restoring: Restoring,
  held: ReadonlyMap<string, HeldRole>,
): Promise<void> {
  for (const table of tables) {
    const tableId = ids.get(table.key);
    if (!tableId || (!table.access?.length && held.size === 0)) continue;
    const granted = new Map<string, TableAccess[number]>();
    for (const item of table.access ?? []) {
      const email = item.email.toLowerCase();
      const id = restoring.accounts.get(email);
      if (!id || id === restoring.userId) continue;
      if (restoring.keep && !restoring.keep.has(id)) continue;
      if (restoring.unmatched.has(email)) continue;
      granted.set(id, item);
    }
    const roles = [...new Set([...granted.keys(), ...held.keys()])].flatMap(
      (userId) => {
        const item = granted.get(userId);
        const kept = held.get(userId);
        const given = item?.role
          ? givenBack(item.role, restoring.made)
          : kept
            ? { role: kept.role, madeRoleId: kept.madeRoleId }
            : null;
        const endsAt = item?.role ? endOf(item.until) : (kept?.endsAt ?? null);
        if (!given || endsAt === "ended") return [];
        return [
          {
            userId,
            ...given,
            scope: "table" as const,
            scopeId: tableId,
            endsAt,
            rowFilter: item?.rowFilter ?? null,
            fieldAccess: storedFieldAccess(item?.columns),
            viewIds: noViewYet(item?.views),
          },
        ];
      },
    );
    if (roles.length === 0) continue;
    await withAudit(
      db,
      { userId: restoring.userId, tableId, source: "snapshot" },
      async (tx) => {
        for (let start = 0; start < roles.length; start += ACCESS_BATCH) {
          await tx
            .insertInto("attributions")
            .values(roles.slice(start, start + ACCESS_BATCH))
            .execute();
        }
      },
    );
  }
}

/** Where a snapshot's rows go: a new table's fields, and its files so far. */
type RowTarget = {
  writable: ReadonlySet<string>;
  fileColumns: ReadonlySet<string>;
  userColumns: ReadonlySet<string>;
  /** Files stored again for this table, by their id in the snapshot. */
  stored: ReadonlyMap<string, string | null>;
};

/**
 * A snapshot row's cells as the new table takes them: its files by their
 * new keys, its people by their accounts here, its other cells as they
 * are. What the table has no field for is left out.
 */
function cellsFor(
  row: Readonly<Record<string, unknown>>,
  target: RowTarget,
  people: ReadonlyMap<string, string>,
  report: SnapshotImportReport,
): Record<string, CellValue> {
  return Object.fromEntries(
    Object.entries(row).flatMap(([key, value]): Array<[string, CellValue]> => {
      if (!target.writable.has(key)) return [];
      if (target.fileColumns.has(key)) {
        const keys = fileRefs(value).flatMap((ref) => {
          const found = target.stored.get(ref.file);
          return found ? [found] : [];
        });
        return [[key, keys.length > 0 ? keys : null]];
      }
      if (target.userColumns.has(key)) {
        const listed = Array.isArray(value)
          ? value.filter((item): item is string => typeof item === "string")
          : [];
        const found = listed.flatMap((email) => {
          const id = people.get(email.toLowerCase());
          return id ? [id] : [];
        });
        report.people += found.length;
        report.peopleDropped += listed.length - found.length;
        return [[key, found.length > 0 ? found : null]];
      }
      return Array.isArray(value) &&
        value.some((item) => typeof item !== "string")
        ? []
        : [[key, value as CellValue]];
    }),
  );
}

/**
 * Makes one link of a version 3 snapshot: its table's lines read again, a
 * batch at a time, each row pointed at the rows its line names, all of them
 * found by the sequence number they kept. One statement a batch, under the
 * trail; nothing is held but the batch.
 */
async function linkLines(
  db: Database,
  userId: string,
  input: {
    lines: AsyncIterable<SnapshotLine>;
    /** The link's field as the lines name it. */
    field: string;
    /** The link's field in the new base. */
    name: string;
    from: string;
    to: string;
    multiple: boolean;
    /** A link made leaves its row's last change as it was. */
    keepRowState: boolean;
    /** The numbers of the rows that took a new one, on either end. */
    fromSeqs: ReadonlyMap<string, string>;
    toSeqs: ReadonlyMap<string, string>;
    onRows: (count: number) => Promise<void>;
  },
): Promise<void> {
  const tables = await db
    .selectFrom("dataTables")
    .select(["id", "physicalName"])
    .where("id", "in", [input.from, input.to])
    .execute();
  const fromPhysical = tables.find((table) => table.id === input.from);
  const toPhysical = tables.find((table) => table.id === input.to);
  const { engine } = await loadEngine(db, input.from, () => true);
  const relation = engine.table.columns.find(
    (column) => column.name === input.name,
  )?.relation;
  if (!fromPhysical || !toPhysical || !relation) {
    throw new AppError("invalid_relation");
  }
  let fromSeqs: string[] = [];
  let toSeqs: string[] = [];
  let seen = 0;
  const flush = async () => {
    if (fromSeqs.length > 0) {
      let statement;
      if (relation.kind === "one_to_many" && relation.fkColumn) {
        statement = buildSnapshotForeignKeys({
          from: fromPhysical.physicalName,
          to: toPhysical.physicalName,
          column: relation.fkColumn,
          fromSeqs,
          toSeqs,
        });
      } else if (relation.kind === "many_to_many" && relation.junction) {
        statement = buildSnapshotJunction({
          from: fromPhysical.physicalName,
          to: toPhysical.physicalName,
          junction: relation.junction,
          field: input.name,
          userId,
          tableId: input.from,
          fromSeqs,
          toSeqs,
        });
      } else {
        throw new AppError("invalid_relation");
      }
      await withAudit(
        db,
        {
          userId,
          tableId: input.from,
          source: "snapshot",
          keepRowState: input.keepRowState,
        },
        (tx) => runRows(tx, statement),
      );
    }
    await input.onRows(seen);
    fromSeqs = [];
    toSeqs = [];
    seen = 0;
  };
  for await (const line of input.lines) {
    seen += 1;
    const named = snapshotLineField(line, input.field);
    if (Array.isArray(named)) {
      const targets = named
        .filter(
          (item): item is string => typeof item === "string" && SEQ.test(item),
        )
        .slice(0, input.multiple ? undefined : 1);
      // A row's links go in one statement, hence in one change of the
      // trail, whenever one can hold them.
      if (fromSeqs.length + targets.length > MAX_SNAPSHOT_LINK_PAIRS) {
        await flush();
      }
      for (const seq of targets) {
        if (fromSeqs.length >= MAX_SNAPSHOT_LINK_PAIRS) await flush();
        fromSeqs.push(input.fromSeqs.get(line.__seq) ?? line.__seq);
        toSeqs.push(input.toSeqs.get(seq) ?? seq);
      }
    }
    if (seen >= SNAPSHOT_PAGE) await flush();
  }
  await flush();
}

/** What a version 4 line says its row was; a line without it is broken. */
function rowStateOf(line: SnapshotLine): SnapshotRowState {
  const parsed = snapshotRowStateSchema.safeParse(line[ROW_STATE_KEY]);
  if (!parsed.success) throw new AppError("invalid_snapshot");
  return parsed.data;
}

function stampOf(line: SnapshotLine): KeptRowStamp {
  const { status: _status, ...stamp } = rowStateOf(line);
  return stamp;
}

/**
 * Puts one table's rows in their states, its lines read again a batch at
 * a time, and answers how many came without their signature.
 */
async function restoreStates(
  db: Database,
  copy: CircuitCopy,
  input: {
    lines: AsyncIterable<SnapshotLine>;
    /** The numbers of the rows that took a new one. */
    seqs: ReadonlyMap<string, string>;
    onRows: (count: number) => Promise<void>;
  },
): Promise<number> {
  let signed = 0;
  let rows: RowState[] = [];
  const flush = async () => {
    const placed = await placeCopiedRows(db, copy, rows);
    if (placed.moved !== placed.asked) throw new AppError("invalid_snapshot");
    signed += placed.signed;
    await input.onRows(rows.length);
    rows = [];
  };
  for await (const line of input.lines) {
    const { status } = rowStateOf(line);
    if (!hasState(copy.circuit, status)) throw new AppError("invalid_snapshot");
    rows.push({ seq: input.seqs.get(line.__seq) ?? line.__seq, status });
    if (rows.length >= SNAPSHOT_PAGE) await flush();
  }
  await flush();
  return signed;
}

/**
 * Creates a new base from a snapshot. On failure the half-built base is
 * removed. Attachment cells get their files back from the archive, user
 * cells their people by email when they are members of the new base. A
 * version 3 snapshot's rows are read from their entries a batch at a time
 * and keep their sequence number and place, through which their links are
 * made (ADR 0076): only the batch is held in memory, and `maxRows` bounds
 * the whole. Versions 1 and 2 carry their rows inside the JSON. Version 4
 * brings each row's dates, authors, and status back, and is read only for a
 * caller that says the copy is the instance's own (`keepRowState`).
 */
/** Comments written in one statement while a copy is read back. */
const COMMENT_BATCH = 500;

/**
 * Gives one table of an instance's own copy its comments back (ADR 0122),
 * each on the row that took its number here, a reply on what it answers.
 * An author or a resolver whose account was erased since the copy is the
 * erased account's placeholder, as the erasure would have made them.
 */
async function restoreComments(
  db: Database,
  input: {
    tableId: string;
    physicalName: string;
    lines: AsyncIterable<SnapshotComment>;
    count: number;
    /** The numbers of the rows that took a new one. */
    renumbered: ReadonlyMap<string, string>;
    /** Stores the files comments carry, and the keys they took then. */
    restore: RowsInto["restore"];
    stored: RowTarget["stored"];
  },
): Promise<void> {
  const given = new Map<string, string>();
  const fields = new Map(
    (
      await db
        .selectFrom("dataColumns")
        .select(["id", "name"])
        .where("tableId", "=", input.tableId)
        .execute()
    ).map((column) => [column.name, column.id]),
  );
  /** Its files as they are here: those that could not come are left out. */
  const carried = (comment: SnapshotComment) => [
    ...new Set(
      (comment.files ?? []).flatMap(({ file }) => {
        const key = input.stored.get(file);
        return key ? [key] : [];
      }),
    ),
  ];
  let batch: SnapshotComment[] = [];
  let count = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    const seqs = [
      ...new Set(
        batch.map(
          (comment) => input.renumbered.get(comment.row) ?? comment.row,
        ),
      ),
    ];
    const rows = new Map<string, string>();
    for (const found of await runStatement(
      db,
      buildRowIdsBySeq({ table: input.physicalName, seqs }),
    )) {
      rows.set(String(found.seq), String(found.id));
    }
    const named = [
      ...new Set(
        batch.flatMap((comment) =>
          comment.resolvedBy
            ? [comment.author, comment.resolvedBy]
            : [comment.author],
        ),
      ),
    ];
    const accounts = new Set(
      (
        await db
          .selectFrom("users")
          .select("id")
          .where("id", "in", named)
          .execute()
      ).map((user) => user.id),
    );
    await input.restore(batch.flatMap((comment) => comment.files ?? []));
    const values = batch.flatMap((comment) => {
      const rowId = rows.get(input.renumbered.get(comment.row) ?? comment.row);
      // A row added while the copy was written, after its rows were read:
      // its comment stays behind with it.
      if (!rowId) return [];
      // Nor does one go on its row alone for want of its field.
      const columnId = comment.field ? fields.get(comment.field) : null;
      if (columnId === undefined) return [];
      const id = randomUUID();
      given.set(comment.id, id);
      return [
        {
          id,
          tableId: input.tableId,
          rowId,
          authorId: accounts.has(comment.author)
            ? comment.author
            : ERASED_USER_ID,
          body: comment.body,
          files: sqlArray(carried(comment), "text"),
          parentId: comment.parent ? (given.get(comment.parent) ?? null) : null,
          createdAt: comment.createdAt,
          updatedAt: comment.updatedAt,
          deletedAt: comment.deletedAt,
          resolvedAt: comment.resolvedAt,
          resolvedBy:
            comment.resolvedBy && accounts.has(comment.resolvedBy)
              ? comment.resolvedBy
              : null,
          columnId,
        },
      ];
    });
    if (values.length > 0) {
      await db.insertInto("comments").values(values).execute();
    }
    batch = [];
  };
  for await (const comment of input.lines) {
    count += 1;
    if (count > input.count) throw new AppError("invalid_snapshot");
    batch.push(comment);
    if (batch.length >= COMMENT_BATCH) await flush();
  }
  await flush();
  if (count !== input.count) throw new AppError("invalid_snapshot");
}

/** What an import is given beside its snapshot. */
type ImportOptions = {
  name?: string;
  /** The workspace the base goes into (`workspaceForNewBase`). */
  place?: BasePlace;
  onCreated?: (tx: AuditTx, id: string) => Promise<void>;
  onProgress?: (done: number, total: number | null) => Promise<void>;
  /**
   * Gives members with an account here their role back, and their own
   * role and rules on each table.
   */
  restoreMembers?: boolean;
  /** Only these accounts get theirs back; the others are counted as left. */
  keepAccounts?: ReadonlySet<string>;
  /** Only these groups get theirs back; the others are counted as left. */
  keepGroups?: ReadonlySet<string>;
  /** Runs once the base and its tables exist, before their first row. */
  beforeRows?: (baseId: string) => Promise<void>;
  /** A cell's file by its id, checked; none for a JSON snapshot. */
  readFile?: ReadSnapshotFile;
  /** Files read and stored at the same time: one, unless each is waited for. */
  filesAtOnce?: number;
  /** How many files the tables name, when it is known: each is a step. */
  fileCount?: number;
  /**
   * Hears each file left out by a rule or a quota, and the key of the table
   * that loses it. Without it, a quota that has no room for a file refuses
   * the import.
   */
  onFileLeft?: (id: string, why: "refused" | "no_room", table: string) => void;
  /** Version 3: a table's lines, read from its entry in their order. */
  readLines?: (key: string) => AsyncIterable<SnapshotLine>;
  /** Version 4: a table's comments, read from their entry in their order. */
  readComments?: (key: string) => AsyncIterable<SnapshotComment>;
  /** The most rows a version 3 snapshot brings, all tables together. */
  maxRows: number;
  /** The instance's limit for one attachment. */
  maxFileBytes?: number;
  /** Names made up where the snapshot gives none; English otherwise. */
  names?: MadeNames;
  /** The copy is this instance's own: its rows' state is believed. */
  keepRowState?: boolean;
};

/** A file read for a cell: its bytes, or a local file to remove once stored. */
export type FileToStore =
  Buffer | { path: string; size: number; remove: () => Promise<void> };

type ReadSnapshotFile = (
  id: string,
  maxBytes: number,
  /** The key of the table whose cells name it. */
  table: string,
) => Promise<FileToStore | undefined>;

/**
 * One import, as its steps share it: the base made, each table made for
 * a key of the snapshot, the rows' new ids (versions 1 and 2) or the
 * numbers an instance's own copy could not keep, what the report counts,
 * and the progress.
 */
type ImportRun = {
  db: Database;
  files: FileStore;
  userId: string;
  parsed: BaseSnapshot;
  input: ImportOptions;
  baseId: string;
  names: MadeNames;
  /** Version 3 and later: the rows come as lines, read from their entries. */
  lines: boolean;
  /** An instance's own copy: each row's state comes with it. */
  keepState: boolean;
  ids: Map<string, string>;
  /** Each link's field here, and the other end's when it has one. */
  linkFields: Map<SnapshotLink, { id: string; inverseId: string | null }>;
  /** By table, its circuit in an instance's own copy. */
  circuits: Map<string, CircuitCopy>;
  rowMaps: Map<string, Map<string, string>>;
  /**
   * By table, the rows of an instance's own copy whose number nothing
   * could follow, and the number each takes here.
   */
  renumbered: Map<string, Map<string, string>>;
  report: SnapshotImportReport;
  step: (count?: number) => Promise<void>;
};

const renumberedIn = (run: ImportRun, key: string) =>
  run.renumbered.get(key) ?? new Map<string, string>();

const rowCountOf = (parsed: BaseSnapshot, key: string) =>
  parsed.tables.find((table) => table.key === key)?.rowCount ?? 0;

export async function importBaseSnapshot(
  db: Database,
  files: FileStore,
  userId: string,
  snapshot: BaseSnapshot,
  input: ImportOptions,
): Promise<{ baseId: string; report: SnapshotImportReport }> {
  const parsed = baseSnapshotSchema.parse(snapshot);
  const lines = parsed.version >= SNAPSHOT_VERSION;
  const keepState = parsed.version === SNAPSHOT_KEPT_VERSION;
  if (keepState && !input.keepRowState) {
    throw new AppError("invalid_snapshot");
  }
  const totalRows = snapshotRowCount(parsed);
  if (lines) {
    if (totalRows > input.maxRows) {
      throw new AppError("snapshot_too_many_rows");
    }
  } else if (totalRows > MAX_SNAPSHOT_ROWS || totalRows > MAX_COPY_ROWS) {
    throw new AppError("too_many_rows");
  }
  const readLines = input.readLines;
  if (lines && totalRows > 0 && !readLines) {
    throw new AppError("invalid_snapshot");
  }

  const created = await insertBase(
    db,
    userId,
    {
      name: input.name ?? parsed.base.name,
      description: parsed.base.description,
      ...input.place,
    },
    input.onCreated,
  );

  const linkedRows = lines
    ? parsed.links.reduce(
        (sum, link) => sum + (link.name ? rowCountOf(parsed, link.from) : 0),
        0,
      )
    : 0;
  const total =
    parsed.tables.length +
    parsed.links.length +
    parsed.computed.length +
    1 +
    (input.fileCount ?? 0) +
    (lines ? totalRows + linkedRows : 0) +
    (keepState ? totalRows : 0);
  let done = 0;
  await input.onProgress?.(0, total);

  const report: SnapshotImportReport = {
    files: 0,
    filesMissing: 0,
    filesRefused: 0,
    people: 0,
    peopleDropped: 0,
    members: 0,
    membersMissing: 0,
    membersLeft: 0,
    membersRoleMissing: 0,
    widgetsLeft: 0,
  };
  const run: ImportRun = {
    db,
    files,
    userId,
    parsed,
    input,
    baseId: created.id,
    names: input.names ?? madeNames(),
    lines,
    keepState,
    ids: new Map(),
    linkFields: new Map(),
    circuits: new Map(),
    rowMaps: new Map(),
    renumbered: new Map(),
    report,
    step: async (count = 1) => {
      done += count;
      await input.onProgress?.(Math.min(done, total), total);
    },
  };
  try {
    const restoring: Restoring | undefined = input.restoreMembers
      ? {
          userId,
          accounts: await activeAccounts(db, [
            ...(parsed.members ?? []).map((member) => member.email),
            ...parsed.tables.flatMap((table) =>
              (table.access ?? []).map((item) => item.email),
            ),
          ]),
          ...(input.keepAccounts ? { keep: input.keepAccounts } : {}),
          ...(input.keepGroups ? { keepGroups: input.keepGroups } : {}),
          ...(await madeRolesOf(db, parsed)),
        }
      : undefined;
    const held =
      restoring && parsed.members?.length
        ? await restoreMembers(
            db,
            created.id,
            parsed.members,
            restoring,
            report,
            ruledMembers(parsed.tables),
          )
        : new Map<string, HeldRole>();
    const formulas = await makeTables(run);
    await placeInFolders(run);
    if (restoring) {
      await restoreTableAccess(db, parsed.tables, run.ids, restoring, held);
      await restoreGroups(db, created.id, parsed, run.ids, restoring, report);
    }
    await input.beforeRows?.(created.id);
    const people = await peopleOf(run);
    for (const table of parsed.tables) {
      await importTableRows(run, table, people);
    }
    await importLinks(run);
    await importReadingFields(run, formulas);
    if (restoring) {
      for (const tableId of run.ids.values()) {
        await closeAbsentInRules(db, userId, tableId);
      }
    }
    const viewIds = await importViews(run);
    await importLinkSettings(run, viewIds);
    if (restoring) {
      await restoreViewAllowances(
        db,
        parsed.tables,
        run.ids,
        viewIds,
        restoring,
      );
    }
    await importDashboards(run, viewIds);
    // The rows' states last: a locked row takes no link or other write.
    await importStates(run);

    await input.onProgress?.(total, total);
    return { baseId: created.id, report };
  } catch (error) {
    await removeBase(db, files, userId, created.id, () => {}).catch(
      () => undefined,
    );
    throw error;
  }
}

/**
 * The tables, with their stored fields: formulas may read lookups and
 * rollups, which need the links first, so they come at the end, and are
 * given back by table.
 */
async function makeTables(
  run: ImportRun,
): Promise<Map<string, ColumnDefinition[]>> {
  const { db, userId, names } = run;
  const formulas = new Map<string, ColumnDefinition[]>();
  for (const table of run.parsed.tables) {
    const stored = table.columns.filter(
      (column) => column.fieldType !== "formula",
    );
    formulas.set(
      table.key,
      table.columns.filter((column) => column.fieldType === "formula"),
    );
    const made = await insertTable(db, userId, {
      baseId: run.baseId,
      name: table.name,
      description: table.description,
      trailReads: table.trailReads === true,
      columns:
        stored.length > 0
          ? stored
          : [
              {
                name: names.name.toLowerCase(),
                label: names.name,
                fieldType: "text",
              },
            ],
      later: [
        REMOVED_FIELD,
        ...run.parsed.links.flatMap((link) =>
          link.from === table.key && !link.multiple && link.name
            ? [link.name]
            : [],
        ),
      ],
      viewName: names.grid,
    });
    run.ids.set(table.key, made.id);
    if (run.keepState) {
      run.circuits.set(
        table.key,
        await startCircuitCopy(db, {
          userId,
          tableId: made.id,
          source: "snapshot",
          circuit: table.circuit,
        }),
      );
    }
    await run.step();
  }
  return formulas;
}

/**
 * The folders in the snapshot's order, then each table into its own:
 * made in the order the base listed them, they keep it there.
 */
async function placeInFolders(run: ImportRun): Promise<void> {
  const { db, userId } = run;
  const folderIds = new Map<string, string>();
  for (const folder of run.parsed.folders ?? []) {
    const made = await createFolder(db, userId, {
      baseId: run.baseId,
      name: folder.name,
    });
    folderIds.set(folder.name, made.id);
  }
  for (const table of run.parsed.tables) {
    const tableId = run.ids.get(table.key);
    const folderId = table.folder ? folderIds.get(table.folder) : undefined;
    if (tableId && folderId) {
      await moveTableToFolder(db, userId, { tableId, folderId });
    }
  }
}

/**
 * People in user cells: members of the new base, found by email. A
 * version 1 file names them by ids of another instance: none.
 */
async function peopleOf(run: ImportRun): Promise<Map<string, string>> {
  const people = new Map<string, string>();
  if (run.parsed.version < 2) return people;
  const members = [...(await baseCollaboratorIds(run.db, run.baseId))];
  if (members.length === 0) return people;
  const found = await run.db
    .selectFrom("users")
    .select(["id", "email"])
    .where("id", "in", members)
    .execute();
  for (const user of found) people.set(user.email, user.id);
  return people;
}

/** Where a table's rows are written, and how a batch of them is. */
type RowsInto = {
  tableId: string;
  engine: EngineCatalog;
  physicalName: string;
  target: RowTarget;
  context: WriteContext;
  /**
   * Stores these files, before what names them is written: their new keys are
   * in the `target`'s `stored`.
   */
  restore: (refs: readonly SnapshotFileRef[]) => Promise<void>;
};

/** The files these rows' cells name. */
function refsIn(
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  fileColumns: ReadonlySet<string>,
): SnapshotFileRef[] {
  return rows.flatMap((row) =>
    [...fileColumns].flatMap((name) => fileRefs(ownValue(row, name))),
  );
}

/** One table's rows: lines read from its entry, or the rows it holds. */
async function importTableRows(
  run: ImportRun,
  table: SnapshotTable,
  people: ReadonlyMap<string, string>,
): Promise<void> {
  const { db, userId, parsed, input } = run;
  const tableId = run.ids.get(table.key);
  if (!tableId) return;
  if (run.lines ? !table.rowCount : !table.rows?.length) return;
  const { engine, rows } = await loadEngine(db, tableId, () => true);
  const physical = rows.tables.find((item) => item.id === tableId);
  if (!physical) return;
  const columns = writeColumns(engine).filter(
    (column) => parsed.version >= 2 || column.fieldType !== "user",
  );
  const typed = (type: FieldType) =>
    new Set(
      columns
        .filter((column) => column.fieldType === type)
        .map((column) => column.name),
    );
  const stored = new Map<string, string | null>();
  const target: RowTarget = {
    writable: new Set(columns.map((column) => column.name)),
    fileColumns: typed("attachment"),
    userColumns: typed("user"),
    stored,
  };
  const into: RowsInto = {
    tableId,
    engine,
    physicalName: physical.physicalName,
    target,
    context: writeContext(userId, physical),
    restore: (refs) =>
      restoreFiles(db, run.files, userId, {
        tableId,
        table: table.key,
        refs,
        readFile: input.readFile,
        maxBytes: input.maxFileBytes ?? DEFAULT_ATTACHMENT_MAX_BYTES,
        report: run.report,
        stored,
        atOnce: input.filesAtOnce ?? 1,
        onLeft: input.onFileLeft,
        onFile: () =>
          input.fileCount === undefined ? Promise.resolve() : run.step(),
      }),
  };
  if (run.lines && input.readLines) {
    await importLinesOf(run, table, into, people, input.readLines);
  } else if (table.rows) {
    await into.restore(refsIn(table.rows, target.fileColumns));
    // Versions 1 and 2 name a row's id under `__id`.
    const values = table.rows.map(({ __id: _id, ...row }) =>
      cellsFor(row, target, people, run.report),
    );
    const newIds = await insertNativeBatch(db, engine, into.context, values);
    const map = new Map<string, string>();
    table.rows.forEach((row, index) => {
      const oldId = typeof row.__id === "string" ? row.__id : undefined;
      const newId = newIds[index];
      if (oldId && newId) map.set(oldId, newId);
    });
    run.rowMaps.set(table.key, map);
  }
}

/**
 * What a line's values take in memory, near enough: their text, and as much
 * again for each value as an empty one takes. Walked with a list: a file's
 * values may be nested deeper than calls go.
 */
function weightOf(line: SnapshotLine): number {
  let weight = 0;
  const pending: unknown[] = [line];
  while (pending.length > 0) {
    const value = pending.pop();
    weight += VALUE_WEIGHT;
    if (typeof value === "string") {
      weight += value.length;
    } else if (typeof value === "object" && value !== null) {
      for (const inner of Object.values(value)) pending.push(inner);
    }
  }
  return weight;
}

/**
 * A table's rows as lines, written a batch at a time with their numbers
 * and places, then its comments. An instance's own copy lists its rows by
 * number: those nothing could follow come last, and go on from the others.
 */
async function importLinesOf(
  run: ImportRun,
  table: SnapshotTable,
  into: RowsInto,
  people: ReadonlyMap<string, string>,
  readLines: (key: string) => AsyncIterable<SnapshotLine>,
): Promise<void> {
  const { db, userId, input } = run;
  const { tableId, physicalName } = into;
  const followed = run.keepState ? await stampsOf(db, tableId) : [];
  let batch: SnapshotLine[] = [];
  let weight = 0;
  let count = 0;
  let last = 0n;
  const flush = async () => {
    if (batch.length === 0) return;
    const fields = batch.map((line) => snapshotLineCells(line));
    await into.restore(refsIn(fields, into.target.fileColumns));
    const values = fields.map((line) =>
      cellsFor(line, into.target, people, run.report),
    );
    try {
      await insertNativeBatch(db, into.engine, into.context, values, {
        seqs: batch.map((line) => line.__seq),
        positions: batch.map((line) => line.__position),
        ...(run.keepState ? { stamps: batch.map(stampOf), followed } : {}),
      });
    } catch (error) {
      // Two lines with one number, or a value twice in a field that
      // takes each once: the file does not hold together.
      if (postgresCode(error) === "23505") {
        throw new AppError("invalid_snapshot", { cause: error });
      }
      throw error;
    }
    await run.step(batch.length);
    batch = [];
    weight = 0;
  };
  const far = BigInt(FAR_ROW_NUMBER);
  const moved = new Map<string, string>();
  run.renumbered.set(table.key, moved);
  for await (const read of readLines(table.key)) {
    count += 1;
    if (count > (table.rowCount ?? 0)) {
      throw new AppError("invalid_snapshot");
    }
    let line = read;
    if (input.keepRowState && BigInt(read.__seq) > far) {
      const next = String(last + 1n);
      moved.set(read.__seq, next);
      line = { ...read, __seq: next };
    }
    const seq = BigInt(line.__seq);
    if (seq > last) last = seq;
    batch.push(line);
    weight += weightOf(line);
    if (batch.length >= IMPORT_BATCH || weight >= IMPORT_BATCH_WEIGHT) {
      await flush();
    }
  }
  await flush();
  if (count !== table.rowCount) throw new AppError("invalid_snapshot");
  // A row added later takes a number and a place after these.
  await withAudit(db, { userId, tableId, source: "snapshot" }, async (tx) => {
    await runRows(
      tx,
      buildSequenceAfter({ table: physicalName, last: String(last) }),
    );
    if (input.keepRowState) {
      await runRows(tx, buildPlacesInRange({ table: physicalName }));
    }
    await runRows(tx, buildPositionsAfter({ table: physicalName }));
  });
  if (table.comments) {
    if (!run.keepState || !input.readComments) {
      throw new AppError("invalid_snapshot");
    }
    await restoreComments(db, {
      tableId,
      physicalName,
      lines: input.readComments(table.key),
      count: table.comments,
      renumbered: moved,
      restore: into.restore,
      stored: into.target.stored,
    });
  }
}

/** The links between tables, and the rows each joins. */
async function importLinks(run: ImportRun): Promise<void> {
  const { db, userId, input } = run;
  for (const link of run.parsed.links) {
    const from = run.ids.get(link.from);
    const to = run.ids.get(link.to);
    if (!from || !to) continue;
    const relation = await addRelation(db, userId, {
      tableId: from,
      name: link.name,
      label: link.label,
      kind: link.multiple ? "many_to_many" : "one_to_many",
      targetTableId: to,
      twoWay: link.twoWay,
      inverseLabel: link.inverseLabel,
      inverseName: link.inverseName,
    });
    run.linkFields.set(link, relation);
    if (run.lines) {
      if (
        input.readLines &&
        link.name &&
        rowCountOf(run.parsed, link.from) > 0
      ) {
        await linkLines(db, userId, {
          lines: input.readLines(link.from),
          field: link.name,
          name: relation.name,
          from,
          to,
          multiple: link.multiple,
          keepRowState: run.keepState,
          fromSeqs: renumberedIn(run, link.from),
          toSeqs: renumberedIn(run, link.to),
          onRows: (count) => run.step(count),
        });
      }
    } else if (link.links?.length) {
      await linkRowsByIds(run, link, from, relation.name);
    }
    await run.step();
  }
}

/** Versions 1 and 2: a link's rows, by the ids the rows took here. */
async function linkRowsByIds(
  run: ImportRun,
  link: SnapshotLink,
  from: string,
  name: string,
): Promise<void> {
  const { db, userId } = run;
  const fromMap = run.rowMaps.get(link.from) ?? new Map<string, string>();
  const toMap = run.rowMaps.get(link.to) ?? new Map<string, string>();
  const { engine, rows } = await loadEngine(db, from, () => true);
  const physical = rows.tables.find((item) => item.id === from);
  const column = engine.table.columns.find((item) => item.name === name);
  if (!physical || !column) return;
  for (const edge of link.links ?? []) {
    const rowId = fromMap.get(edge.from);
    if (!rowId) continue;
    const targetIds = edge.to.flatMap((id) => {
      const mapped = toMap.get(id);
      return mapped ? [mapped] : [];
    });
    const wanted = link.multiple ? targetIds : targetIds.slice(0, 1);
    // As many at a time as one statement links.
    for (let at = 0; at < wanted.length; at += MAX_SNAPSHOT_LINK_PAIRS) {
      await setLinks(db, engine, {
        userId,
        tableId: from,
        physicalName: physical.physicalName,
        column,
        rowId,
        change: {
          add: wanted.slice(at, at + MAX_SNAPSHOT_LINK_PAIRS),
          remove: [],
        },
        reason: null,
        source: "snapshot",
      });
    }
  }
}

/**
 * The lookups, the rollups and the formulas, once the links they read
 * exist, then each table's primary field and the order of its fields.
 */
async function importReadingFields(
  run: ImportRun,
  formulas: ReadonlyMap<string, ColumnDefinition[]>,
): Promise<void> {
  const { db, userId, parsed } = run;
  const fields: ReadingField[] = [
    ...parsed.computed.flatMap(({ table, ...computed }) => {
      const tableId = run.ids.get(table);
      return tableId ? [{ ...computed, tableId }] : [];
    }),
    ...parsed.tables.flatMap((table) => {
      const tableId = run.ids.get(table.key);
      return tableId
        ? (formulas.get(table.key) ?? []).map((formula) => ({
            tableId,
            formula,
          }))
        : [];
    }),
  ];
  const names = await addReadingFields(db, userId, fields, async (field) => {
    if (!("formula" in field)) await run.step();
  });
  for (const table of parsed.tables) {
    const tableId = run.ids.get(table.key);
    if (!tableId) continue;
    if (table.primary) {
      await setPrimaryColumn(db, userId, tableId, table.primary);
    }
    // Added in the order they read each other: back in the snapshot's.
    const added = names.filter(
      (_, index) => fields[index]?.tableId === tableId,
    );
    await placeFields(db, userId, tableId, table.order ?? added);
  }
}

/**
 * What each link says of itself and the rows it offers, once the views it
 * may offer the rows of exist.
 */
async function importLinkSettings(
  run: ImportRun,
  viewIds: ReadonlyMap<string, string[]>,
): Promise<void> {
  const { db, userId } = run;
  const offered = (
    selection: SnapshotSelection | undefined,
    linked: string,
  ): LinkSelection | undefined => {
    if (!selection || "filter" in selection) return selection;
    const view = viewIds.get(linked)?.[selection.view];
    if (!view) throw new AppError("invalid_snapshot");
    return { view };
  };
  for (const [link, made] of run.linkFields) {
    const from = run.ids.get(link.from);
    const to = run.ids.get(link.to);
    if (!from || !to) continue;
    await keepLinkSettings(
      db,
      userId,
      { tableId: from, id: made.id },
      {
        description: link.description,
        selectFrom: offered(link.selectFrom, link.to),
      },
    );
    if (!made.inverseId) continue;
    await keepLinkSettings(
      db,
      userId,
      { tableId: to, id: made.inverseId },
      {
        description: link.inverseDescription,
        selectFrom: offered(link.inverseSelectFrom, link.from),
      },
    );
  }
}

/**
 * Each table's collaborative views, in the snapshot's order: they replace
 * the grid made with the table; a table that lists none keeps it.
 */
async function importViews(run: ImportRun): Promise<Map<string, string[]>> {
  const { db, userId } = run;
  const viewIds = new Map<string, string[]>();
  const { engineOf } = await loadEngines(db, [...run.ids.values()], () => true);
  for (const table of run.parsed.tables) {
    const tableId = run.ids.get(table.key);
    if (!tableId) continue;
    const engine = engineOf(tableId);
    if (table.views.length > 0) {
      await withAudit(db, { userId, tableId, source: "snapshot" }, (tx) =>
        tx.deleteFrom("views").where("tableId", "=", tableId).execute(),
      );
    }
    await copyRowTemplates(
      db,
      { userId, tableId, source: "snapshot" },
      table.rowTemplates ?? [],
      engine.table.columns,
    );
    const made: string[] = [];
    for (const view of table.views) {
      const created = await copyView(db, engine, userId, {
        tableId,
        name: view.name,
        viewType: view.viewType,
        config: view.config,
        locked: view.locked,
      });
      made.push(created.id);
    }
    viewIds.set(table.key, made);
  }
  return viewIds;
}

/** The dashboards last: a widget reads a table and a view made before. */
async function importDashboards(
  run: ImportRun,
  viewIds: ReadonlyMap<string, string[]>,
): Promise<void> {
  const { db, userId } = run;
  for (const dashboard of run.parsed.dashboards ?? []) {
    const board = await createDashboard(
      db,
      userId,
      {
        baseId: run.baseId,
        name: dashboard.name,
        description: dashboard.description,
      },
      "snapshot",
    );
    for (const widget of dashboard.widgets) {
      const { table, view } = widget;
      const tableId = table === undefined ? undefined : run.ids.get(table);
      const viewId =
        table === undefined || view === undefined
          ? undefined
          : viewIds.get(table)?.[view];
      if (
        (table !== undefined && !tableId) ||
        (view !== undefined && !viewId)
      ) {
        throw new AppError("invalid_snapshot");
      }
      await upsertWidget(
        db,
        userId,
        run.baseId,
        {
          dashboardId: board.id,
          title: widget.title,
          kind: widget.kind,
          x: widget.x,
          y: widget.y,
          w: widget.w,
          h: widget.h,
          config: widgetConfigOn(widget.config, tableId, viewId),
        },
        "snapshot",
      );
    }
    if (dashboard.filters) {
      const filters = dashboardFiltersOn(dashboard.filters, (key) =>
        run.ids.get(key),
      );
      if (!filters) throw new AppError("invalid_snapshot");
      await updateDashboard(
        db,
        userId,
        { dashboardId: board.id, filters },
        "snapshot",
      );
    }
    run.report.widgetsLeft += dashboard.left ?? 0;
  }
}

/**
 * An instance's own copy: each row in its state, and each table in the
 * circuit it keeps.
 */
async function importStates(run: ImportRun): Promise<void> {
  const { db } = run;
  const { readLines } = run.input;
  let signed = 0;
  for (const table of run.parsed.tables) {
    const copy = run.circuits.get(table.key);
    if (!copy) continue;
    if (table.rowCount && readLines) {
      signed += await restoreStates(db, copy, {
        lines: readLines(table.key),
        seqs: renumberedIn(run, table.key),
        onRows: (count) => run.step(count),
      });
    }
    await endCircuitCopy(db, copy);
  }
  if (signed > 0) run.report.signaturesLeft = signed;
}

/** An attachment cell's files, as a snapshot names them. */
function fileRefs(value: unknown): SnapshotFileRef[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = snapshotFileRefSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/**
 * Stores again, for one new table, the files its cells name and its comments
 * carry: each once, checked by the archive, thumbnails made as on upload. Their
 * new keys go into `stored` by snapshot id, beside those of the table's
 * earlier rows; a file the snapshot lacks is kept there as null, counted
 * once.
 */
async function restoreFiles(
  db: Database,
  files: FileStore,
  userId: string,
  input: {
    tableId: string;
    /** Its key in the snapshot. */
    table: string;
    refs: readonly SnapshotFileRef[];
    readFile: ReadSnapshotFile | undefined;
    maxBytes: number;
    report: SnapshotImportReport;
    stored: Map<string, string | null>;
    atOnce: number;
    onLeft: ImportOptions["onFileLeft"];
    /** Runs after each file, brought back or not. */
    onFile: () => Promise<void>;
  },
): Promise<void> {
  const wanted = new Map<string, string>();
  for (const ref of input.refs) {
    if (!input.stored.has(ref.file) && !wanted.has(ref.file)) {
      wanted.set(ref.file, ref.name);
    }
  }
  const restoreOne = async (id: string, name: string): Promise<void> => {
    let file: FileToStore | undefined;
    try {
      file = await input.readFile?.(id, input.maxBytes, input.table);
    } catch {
      file = undefined;
    }
    if (!file) {
      input.stored.set(id, null);
      input.report.filesMissing += 1;
      return;
    }
    const source = Buffer.isBuffer(file)
      ? { bytes: file }
      : { path: file.path, size: file.size };
    const store = () =>
      storeAttachment(db, files, {
        tableId: input.tableId,
        userId,
        filename: cleanFilename(name),
        ...source,
      });
    try {
      const meta = await ("path" in source ? storedInTime(store) : store());
      input.stored.set(id, meta.key);
      input.report.files += 1;
    } catch (error) {
      const why = leftOut(error);
      // The base's files, sent by anyone, count as whoever brings them back
      // (ADR 0136): said as such, and not as one file of theirs.
      if (why === "no_room" && !input.onLeft) {
        throw new AppError("snapshot_storage_full", { cause: error });
      }
      if (!why) throw error;
      // The base still comes back, without that file, and the report says so.
      input.stored.set(id, null);
      input.report.filesRefused += 1;
      input.onLeft?.(id, why, input.table);
    } finally {
      if (!Buffer.isBuffer(file)) await file.remove();
    }
  };
  // Each worker takes the next file. The first failure stops them all, and is
  // thrown once the files begun are done: the base's removal comes after.
  const left = wanted.entries();
  const failures: unknown[] = [];
  const work = async () => {
    for (const [id, name] of left) {
      try {
        await restoreOne(id, name);
        await input.onFile();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length > 0) return;
    }
  };
  await Promise.all(Array.from({ length: input.atOnce }, work));
  if (failures.length > 0) throw failures[0];
}

/** What a store that does not serve is given to come back, try after try. */
const STORE_PAUSES_MS = [1_000, 5_000, 15_000, 30_000];

/**
 * Stores a file kept on this machine, again when the store did not serve: in
 * an import of hours, one answer missed would cost the base and every file
 * before it.
 */
async function storedInTime<Stored>(
  store: () => Promise<Stored>,
): Promise<Stored> {
  for (const pause of STORE_PAUSES_MS) {
    try {
      return await store();
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "storage_unavailable")
        throw error;
      await sleep(pause);
    }
  }
  return store();
}

/** Why a file is left out, when a rule set here or a quota refused it. */
function leftOut(error: unknown): "refused" | "no_room" | undefined {
  if (!(error instanceof AppError)) return undefined;
  switch (error.code) {
    case "attachment_type_refused":
      return "refused";
    case "account_storage_full":
    case "base_storage_full":
      return "no_room";
    default:
      return undefined;
  }
}

/**
 * A version 3 table's lines, read from its entry as the archive is, each
 * checked; a broken line or entry refuses the snapshot.
 */
export async function* readSnapshotLines(
  archive: ZipReader,
  key: string,
  /** The instance's own copy: numbers as its tables hold them, and state. */
  options: { own?: boolean } = {},
): AsyncGenerator<SnapshotLine> {
  const schema = options.own ? ownSnapshotLineSchema : snapshotLineSchema;
  try {
    for await (const text of archive.lines(snapshotRowsEntry(key), {
      maxLine: MAX_SNAPSHOT_LINE_BYTES,
    })) {
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new AppError("invalid_snapshot");
      }
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new AppError("invalid_snapshot");
      yield parsed.data;
    }
  } catch (error) {
    if (error instanceof ZipError) {
      throw new AppError("invalid_snapshot", { cause: error });
    }
    throw error;
  }
}

/** A table's comments in an instance's own copy, each line checked. */
export async function* readSnapshotComments(
  archive: ZipReader,
  key: string,
): AsyncGenerator<SnapshotComment> {
  try {
    for await (const text of archive.lines(snapshotCommentsEntry(key), {
      maxLine: MAX_SNAPSHOT_LINE_BYTES,
    })) {
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new AppError("invalid_snapshot");
      }
      const parsed = snapshotCommentSchema.safeParse(raw);
      if (!parsed.success) throw new AppError("invalid_snapshot");
      yield parsed.data;
    }
  } catch (error) {
    if (error instanceof ZipError) {
      throw new AppError("invalid_snapshot", { cause: error });
    }
    throw error;
  }
}

export function parseSnapshotBytes(bytes: Buffer): BaseSnapshot {
  if (bytes.length > MAX_SNAPSHOT_BYTES) {
    throw new AppError("too_large_snapshot");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new AppError("invalid_snapshot");
  }
  return baseSnapshotSchema.parse(raw);
}
