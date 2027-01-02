import { createHash } from "node:crypto";
import { rulesOwner } from "../data/acting-context.js";
import {
  CHANGE_ID,
  type Binding,
  type Permission,
  aboutField,
  andFilters,
  AppError,
  eachRecord,
  type CellValue,
  cellValueSchema,
  readCellValue,
  refusalDetail,
  effectiveTableRole,
  type EngineCatalog,
  type EngineColumn,
  type Grant,
  invalidInputFromZod,
  isRelationType,
  isWritableType,
  MAX_VIEW_SORTS,
  normalizeViewConfig,
  roleGrants,
  grantName,
  roleFor,
  rolePermissions,
  rowIdSchema,
  type RowSort,
  takesTransition,
  takingOut,
  ownValue,
  viewAllowance,
  rowAfter,
  reasonSchema,
  peopleByName,
  type PeopleByName,
} from "@tableurdb/core";
import { type Declaration } from "../access/declaration.js";
import { z } from "zod";
import { enrichAttachments } from "../attachments.js";
import { readerEngine, readerEngines } from "../data/acl.js";
import type { CatalogRows, TableRow } from "../data/engine.js";
import {
  aggregateRows,
  listCollaborators,
  readByIds,
  readPage,
  readSummary,
  visibleFields,
  safeTimeZone,
  type RowRecord,
} from "../data/rows.js";
import { type ViewScope, viewScope } from "../data/stored-filter.js";
import { listBaseViews, readableView, settingsToRead } from "../data/views.js";
import { circuitKeysOf, loadTableCircuit } from "../data/status-circuits.js";
import { liveBase, liveTable } from "../data/live.js";
import { attachExternalStatuses } from "../sources/statuses.js";
import { publicColumns } from "../trpc/catalog-shared.js";
import {
  createRows,
  deleteRows,
  loadRowScope,
  transitionRowAs,
  saveRowsByKey,
  updateRows,
  type RowScope,
  type RowServiceDeps,
  type WriteMeta,
} from "../services/rows.js";
import { changeThatMade, undoWrite } from "../services/undo-write.js";
import { onceByKey } from "./creation-key.js";
import { readFilter } from "./filter.js";
import { plainFigure, readFirstOfGroups, readSummaryQuery } from "./summary.js";
import {
  type Counted,
  openNextPage,
  sealNextPage,
  type NextPage,
} from "./next-page.js";
import {
  buildOpenApi,
  EVERY_WRITE,
  type TableWrites,
  takesWrites,
} from "./openapi.js";
import {
  openPlace,
  placeFor,
  PLACE_STANDS_SECONDS,
  readChanges,
  rowsTold,
  sealPlace,
} from "./changes.js";
import {
  type Actor,
  changesQuerySchema,
  fieldTerms,
  listQuerySchema,
  readQuery,
  MAX_RECORDS,
  sortTerm,
  summaryQuerySchema,
  type PublicApiDeps,
} from "./types.js";
import { openTable } from "../access/open-table.js";

export const fieldsSchema = z.record(z.string().max(100), z.unknown());

/** How a write reads its fields, as both bodies take it. */
export const writeOptions = {
  typecast: z.boolean().optional(),
  fieldKey: z.enum(["name", "label"]).optional(),
};

/**
 * A create's body. Strict, as every body: a key it does not know is
 * refused, never dropped, and a record's id is the instance's to give.
 */
export const createBodySchema = z
  .object({
    records: z
      .array(z.object({ fields: fieldsSchema }).strict())
      .min(1)
      .max(MAX_RECORDS),
    ...writeOptions,
  })
  .strict();

/** An update's body: each record by its id, and what was last read of it. */
export const updateBodySchema = z
  .object({
    records: z
      .array(
        z
          .object({
            id: rowIdSchema,
            fields: fieldsSchema,
            expected: fieldsSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_RECORDS),
    ...writeOptions,
  })
  .strict();

/**
 * The body of a write by key: the field the records are matched on, named
 * as their fields are, and records that each give it a value.
 */
export const saveBodySchema = createBodySchema
  .extend({ key: z.string().min(1).max(100) })
  .strict();

/**
 * Where a write comes from when a person did not send it to the API
 * themselves: an automation's script, named on the trail as the
 * automation's other writes are.
 */
export type WriteOrigin = {
  source: string;
  fixedReason?: string | null;
  depth?: number;
  /** Where it reads the day; UTC for a program that calls. */
  timeZone?: string;
  moved?: WriteMeta["moved"];
};

/** What a create and an update share, once their bodies are read. */
type WriteBody = {
  records: ReadonlyArray<{
    id?: string;
    fields: Record<string, unknown>;
    expected?: Record<string, unknown> | undefined;
  }>;
  typecast?: boolean | undefined;
  fieldKey?: "name" | "label" | undefined;
};

type PreparedWrite = {
  id?: string;
  values: Record<string, CellValue>;
  links: Array<{ column: string; ids: string[] }>;
  expected?: Record<string, CellValue>;
};

export function serviceDeps(deps: PublicApiDeps): RowServiceDeps {
  return {
    db: deps.db,
    bus: deps.bus,
    log: deps.log,
  };
}

/**
 * What each operation of the API asks, for the REST route and the MCP
 * tool that run it: a token's calls are a session's, through a role that
 * lets a token in (`api.access`).
 */
export const OPERATION_ASKS = {
  listBases: { filters: ["rows.read"] },
  listTables: { filters: ["rows.read"] },
  openApiDocument: { filters: ["rows.read"] },
  listRecords: { asks: ["rows.read"], also: ["data.export"] },
  getRecord: { asks: ["rows.read"], also: ["data.export"] },
  summarizeRecords: { asks: ["rows.read"], also: ["data.export"] },
  listChanges: { asks: ["rows.read"], also: ["data.export"] },
  createRecords: { asks: ["rows.read", "rows.write"] },
  updateRecords: { asks: ["rows.read", "rows.write"] },
  // The filter is a read: it asks what a list of the same records does.
  updateMatching: {
    asks: ["rows.read", "rows.write"],
    also: ["data.export"],
  },
  saveRecords: { asks: ["rows.read", "rows.write"] },
  transitionRecord: { asks: ["rows.read", "rows.transition"] },
  deleteRecords: { asks: ["rows.read", "rows.delete"] },
  deleteMatching: {
    asks: ["rows.read", "rows.delete"],
    also: ["data.export"],
  },
  undoChange: { asks: ["rows.read", "rows.write"], also: ["rows.delete"] },
  listComments: { asks: ["rows.read"], also: ["data.export"] },
  addComment: { asks: ["rows.read", "rows.comment"] },
  resolveComment: { asks: ["rows.read", "rows.comment"] },
} as const satisfies Record<string, Declaration>;
export type Operation = keyof typeof OPERATION_ASKS;

export async function tableFor(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  permission: Permission,
): Promise<TableRow> {
  const opened = await openTable(deps.db, actor.bindings, tableId, permission, {
    reads: true,
    // Rows read through a token are an extraction (ADR 0131, §6), and so
    // are those a script reads.
    takesOut: permission === "rows.read" && leaves(actor),
  });
  if (opened === "absent") throw new AppError("not_found");
  if (opened === "refused") throw new AppError("access_denied");
  return opened.table;
}

/** Whether what this caller reads leaves the base. */
function leaves(actor: Actor): boolean {
  return actor.scope !== undefined || actor.takesOut === true;
}

/** What reads a table's rows for the caller. */
export async function engineFor(
  deps: PublicApiDeps,
  actor: Actor,
  table: TableRow,
): Promise<{ engine: EngineCatalog; rows: CatalogRows }> {
  return readerEngine(deps.db, table, {
    userId: actor.user.id,
    bindings: readingAs(actor),
  });
}

/** The roles the caller's rows are read through. */
function readingAs(actor: Actor): readonly Binding[] {
  return leaves(actor) ? takingOut(actor.bindings) : actor.bindings;
}

/** The engines of a base's tables, from one read of its catalog. */
function enginesFor(
  deps: PublicApiDeps,
  actor: Actor,
  tables: readonly TableRow[],
) {
  return readerEngines(
    deps.db,
    tables.map((table) => table.id),
    { userId: actor.user.id, bindings: actor.bindings },
  );
}

function keyMap(engine: EngineCatalog, mode: "name" | "label") {
  const columns = engine.table.columns.filter(
    (column) => !engine.access?.hidden(engine.table.id, column.name),
  );
  const toKey = new Map(
    columns.map((column) => [
      column.name,
      mode === "label" ? column.label : column.name,
    ]),
  );
  const fromKey = new Map(
    columns.map((column) => [
      mode === "label" ? column.label : column.name,
      column.name,
    ]),
  );
  return { toKey, fromKey };
}

export function presentRecord(
  row: RowRecord,
  engine: EngineCatalog,
  mode: "name" | "label",
  fields?: readonly string[],
) {
  const { toKey } = keyMap(engine, mode);
  const out: Record<string, unknown> = {};
  for (const column of engine.table.columns) {
    if (fields && !fields.includes(column.name)) continue;
    const value = ownValue(row, column.name);
    if (
      value === null ||
      value === undefined ||
      (Array.isArray(value) && value.length === 0)
    )
      continue;
    out[toKey.get(column.name) ?? column.name] = value;
  }
  return {
    id: row.id,
    createdTime: row.tableurdb_created_at ?? null,
    lastModifiedTime: row.tableurdb_updated_at ?? null,
    status: row.tableurdb_status,
    fields: out,
  };
}

/**
 * The table's attachment fields, whose files the API describes. A lookup's
 * stay the keys its field is documented to give: a list of texts.
 */
function ownFiles(engine: EngineCatalog): ReadonlyMap<string, string> {
  return new Map(
    engine.table.columns
      .filter((column) => column.fieldType === "attachment")
      .map((column) => [column.name, engine.table.id]),
  );
}

/** After a field of a sort: the records where it is empty come first. */
const EMPTY_FIRST = ":empty_first";

function parseSort(
  raw: string | undefined,
  fromKey: Map<string, string>,
): RowSort[] | undefined {
  if (!raw) return undefined;
  const parts = fieldTerms(raw);
  // Never cut: rows in another order than the one asked would not say so.
  if (parts.length > MAX_VIEW_SORTS)
    throw new AppError("invalid_query", "sort");
  // A label may hold a colon of its own: the whole term first.
  const placed = (term: string) => {
    const emptyFirst = !fromKey.has(term) && term.endsWith(EMPTY_FIRST);
    return {
      emptyFirst,
      field: emptyFirst ? term.slice(0, -EMPTY_FIRST.length) : term,
    };
  };
  return parts.map((part) => {
    const { key, direction } = sortTerm(part, (term) =>
      fromKey.has(placed(term).field),
    );
    const { emptyFirst, field } = placed(key);
    const column = fromKey.get(field);
    if (!column) throw new AppError("unknown_column", field);
    return { column, direction, ...(emptyFirst ? { emptyFirst } : {}) };
  });
}

/** Loose input as the value its field keeps, or the refusal of its rule. */
function readTypecast(
  column: EngineColumn,
  key: string,
  raw: unknown,
  context: { people: PeopleByName; timeZone?: string },
): CellValue {
  const reading = readCellValue(column, raw, context);
  if (!("refused" in reading)) return reading.value;
  const { refused } = reading;
  throw refused.code === "ambiguous_point"
    ? new AppError("invalid_cell", key)
    : new AppError(refused.code, refusalDetail(refused) ?? key);
}

/** The rows a link field is sent: their ids, or the links a read gave. */
function sentLinks(key: string, raw: unknown): string[] {
  const links: unknown[] = Array.isArray(raw) ? raw : raw === null ? [] : [raw];
  const parsed = z
    .array(rowIdSchema)
    .max(500)
    .safeParse(
      links.map((link) =>
        link && typeof link === "object" && "id" in link ? link.id : link,
      ),
    );
  if (!parsed.success) throw new AppError("invalid_relation", key);
  return parsed.data;
}

/** A value as it is sent: a file by its key, or as a read gave it. */
function sentValue(column: EngineColumn, key: string, raw: unknown): CellValue {
  const parsed = cellValueSchema.safeParse(
    column.fieldType === "attachment" && Array.isArray(raw)
      ? raw.map((file: unknown) =>
          file && typeof file === "object" && "key" in file ? file.key : file,
        )
      : raw,
  );
  if (!parsed.success) throw new AppError("invalid_cell", key);
  return parsed.data;
}

export async function prepareWrites(
  deps: PublicApiDeps,
  engine: EngineCatalog,
  table: TableRow,
  body: WriteBody,
  timeZone?: string,
): Promise<PreparedWrite[]> {
  const { fromKey } = keyMap(engine, body.fieldKey ?? "name");
  const people = peopleByName(
    body.typecast ? await listCollaborators(deps.db, table.baseId) : [],
  );
  return eachRecord(body.records, (record) => {
    const values: Record<string, CellValue> = {};
    const links: Array<{ column: string; ids: string[] }> = [];
    for (const [key, raw] of Object.entries(record.fields)) {
      const name = fromKey.get(key);
      const column = engine.table.columns.find((item) => item.name === name);
      if (!column) throw new AppError("unknown_column", key);
      if (isRelationType(column.fieldType)) {
        links.push({ column: column.name, ids: sentLinks(key, raw) });
        continue;
      }
      if (!isWritableType(column.fieldType))
        throw new AppError("formula_column_is_computed", key);
      values[column.name] = aboutField(column.name, () => {
        if (body.typecast) {
          return readTypecast(column, key, raw, {
            people,
            ...(timeZone ? { timeZone } : {}),
          });
        }
        return sentValue(column, key, raw);
      });
    }
    if (!record.expected) return { id: record.id, values, links };
    const expected: Record<string, CellValue> = {};
    for (const [key, raw] of Object.entries(record.expected)) {
      const name = fromKey.get(key);
      const column = engine.table.columns.find((item) => item.name === name);
      if (!column) throw new AppError("unknown_column", key);
      expected[column.name] = isRelationType(column.fieldType)
        ? sentLinks(key, raw)
        : sentValue(column, key, raw);
    }
    return { id: record.id, values, links, expected };
  });
}

/** Record ids in a query string: comma list or JSON array. */
export function recordIds(raw: string): string[] | null {
  const text = raw.trim();
  if (text.startsWith("[")) {
    try {
      const list: unknown = JSON.parse(text);
      const parsed = z
        .array(rowIdSchema)
        .min(1)
        .max(MAX_RECORDS)
        .safeParse(list);
      if (parsed.success) return parsed.data;
    } catch {
      // Not JSON: one id that starts with a bracket.
    }
  }
  const parsed = z
    .array(rowIdSchema)
    .min(1)
    .max(MAX_RECORDS)
    .safeParse(
      text
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    );
  return parsed.success ? parsed.data : null;
}

async function readableBaseTables(
  deps: PublicApiDeps,
  actor: Actor,
  baseId: string,
) {
  const rows = await deps.db
    .selectFrom("dataTables as t")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .selectAll("t")
    .where("t.baseId", "=", baseId)
    .where(liveTable("t"))
    .where(liveBase("b"))
    .orderBy("t.position")
    .orderBy("t.id")
    .execute();
  return rows.filter((table) =>
    roleGrants(
      effectiveTableRole(actor.bindings, table.id, table.baseId),
      "rows.read",
    ),
  );
}

/**
 * The live bases the caller reaches (ADR 0131), as `listTables` lets it
 * in: those it holds a role on, and those it reads a live table of through
 * a role on that table. Its roles are already a token's where a token asks
 * (`scopeBindings`): its bases only, through roles that let a token in.
 */
async function reachedBases(deps: PublicApiDeps, actor: Actor) {
  const scoped = (scope: "base" | "table") => [
    ...new Set(
      actor.bindings
        .filter((binding) => binding.scope === scope)
        .map((binding) => binding.scopeId),
    ),
  ];
  const onBases = scoped("base");
  // What the base gives is left out here: a role there lists it already.
  const readTables = scoped("table").filter((tableId) =>
    roleGrants(roleFor(actor.bindings, "table", tableId), "rows.read"),
  );
  if (onBases.length === 0 && readTables.length === 0) return [];
  return deps.db
    .selectFrom("bases as b")
    .selectAll("b")
    .where(liveBase("b"))
    .where((eb) =>
      eb.or([
        ...(onBases.length === 0 ? [] : [eb("b.id", "in", onBases)]),
        ...(readTables.length === 0
          ? []
          : [
              eb.exists(
                eb
                  .selectFrom("dataTables as t")
                  .select("t.id")
                  .whereRef("t.baseId", "=", "b.id")
                  .where("t.id", "in", readTables)
                  .where(liveTable("t")),
              ),
            ]),
      ]),
    )
    .execute();
}

/**
 * The bases the caller reaches, each with what it holds on the base
 * itself: none for someone who holds roles on some of its tables only.
 */
export async function listBases(deps: PublicApiDeps, actor: Actor) {
  const rows = await reachedBases(deps, actor);
  return {
    bases: rows.map((base) => {
      const held = roleFor(actor.bindings, "base", base.id);
      return {
        id: base.id,
        name: base.name,
        role: grantName(held),
        permissions: held ? rolePermissions(held) : [],
      };
    }),
  };
}

/**
 * The writes a table takes, whoever asks: a client's takes those its
 * administrator opened, and none without a key or from a synced copy
 * (`sources/writes.ts`).
 */
function tableWrites(table: TableRow, engine: EngineCatalog): TableWrites {
  if (table.storage !== "external") return EVERY_WRITE;
  const open =
    (table.externalKey ?? []).length > 0 &&
    engine.table.external?.synced !== true;
  return {
    adds: open && table.externalInsert,
    // Which fields then change is each field's own (`publicColumns`): those
    // TableurDB adds beside the client's do, whatever is opened.
    changes: open,
    removes: open && table.externalDelete,
    external: true,
  };
}

export async function listTables(
  deps: PublicApiDeps,
  actor: Actor,
  baseId: string,
) {
  const base = await deps.db
    .selectFrom("bases")
    .select("id")
    .where("id", "=", baseId)
    .where(liveBase())
    .executeTakeFirst();
  const list = await readableBaseTables(deps, actor, baseId);
  if (!base || (list.length === 0 && !roleFor(actor.bindings, "base", baseId)))
    throw new AppError("not_found");
  const { engineOf, rows, index } = await enginesFor(deps, actor, list);
  const views = await listBaseViews(deps.db, baseId, {
    userId: actor.user.id,
    bindings: actor.bindings,
  });
  const out = [];
  for (const table of list) {
    const engine = engineOf(table.id);
    const writes = tableWrites(table, engine);
    out.push({
      id: table.id,
      name: table.name,
      fields: publicColumns(engine, rows, index).map((column) => ({
        name: column.name,
        label: column.label,
        type: column.fieldType,
        kind: column.kind,
        primary: column.isPrimary,
        /** A new record fills it; a change never empties it. */
        required: column.required,
        /** It keeps each value once: records may be matched on it. */
        unique: column.isUnique,
        readOnly: !takesWrites(column, writes),
        config: column.config,
      })),
      views: views
        .filter((view) => view.tableId === table.id)
        .map(({ id, name, viewType, personal, description }) => ({
          id,
          name,
          type: viewType,
          personal,
          description: description ?? null,
        })),
    });
  }
  return { tables: out };
}

export async function openApiDocument(
  deps: PublicApiDeps,
  actor: Actor,
  baseId: string,
) {
  const base = await deps.db
    .selectFrom("bases")
    .selectAll()
    .where("id", "=", baseId)
    .where(liveBase())
    .executeTakeFirst();
  const list = await readableBaseTables(deps, actor, baseId);
  if (!base || (list.length === 0 && !roleFor(actor.bindings, "base", baseId)))
    throw new AppError("not_found");
  const { engineOf, rows, index } = await enginesFor(deps, actor, list);
  const circuits = await circuitKeysOf(
    deps.db,
    list.map((table) => table.id),
  );
  const described = [];
  for (const table of list) {
    const engine = engineOf(table.id);
    described.push({
      id: table.id,
      name: table.name,
      external: table.storage === "external",
      writes: tableWrites(table, engine),
      columns: publicColumns(engine, rows, index),
      circuit: circuits.get(table.id),
    });
  }
  return buildOpenApi(base, described, deps.publicUrl);
}

/**
 * A table read whole is counted up to this many records, and its total
 * estimated past it. Far above what a screen counts (`countUpTo`): a program
 * reads pages until the total, where a person sees "about".
 */
const COUNTED_UP_TO = 1_000_000;

/**
 * The total a page announces. Statistics may say fewer records than there
 * are: after a full page an estimate leaves room for one more, so that
 * whoever reads until the total never stops before the last record. A page
 * read after a record counted those from there: the ones given before are
 * added.
 */
export function announcedTotal(
  page: { total: number | null; totalEstimated: boolean; rows: unknown[] },
  asked: { offset: number; limit: number; after?: string },
): number {
  const counted = page.total ?? 0;
  const total =
    asked.after === undefined || page.totalEstimated
      ? counted
      : asked.offset + counted;
  return page.totalEstimated && page.rows.length === asked.limit
    ? Math.max(total, asked.offset + page.rows.length + 1)
    : total;
}

/**
 * The total a page announces from what a page before it counted, without
 * counting again (ADR 0218). A short page gave the last record: what was
 * given is the total. A full one keeps the count, and an estimate leaves
 * room for one more, as `announcedTotal` does.
 */
export function carriedTotal(
  counted: Counted,
  page: { given: number; read: number; limit: number },
): { total: number; totalEstimated: boolean } {
  const seen = page.given + page.read;
  if (page.read < page.limit) return { total: seen, totalEstimated: false };
  return counted.estimated
    ? { total: Math.max(counted.total, seen + 1), totalEstimated: true }
    : { total: Math.max(counted.total, seen), totalEstimated: false };
}

/**
 * What a total is counted for: the table, and what the request asks that
 * changes the count. A page's text carries it beside the total, so that a
 * page asked otherwise counts for itself. The text shows the total to
 * whoever holds it, so naming its reader would hide nothing: a text another
 * account was given announces that count until a page counts again, as a
 * read does when records are added under it.
 */
export function countedFor(
  tableId: string,
  query: {
    view?: string | undefined;
    filter?: string | undefined;
    search?: string | undefined;
    timeZone?: string | undefined;
    exactTotal?: boolean | undefined;
  },
): string {
  return digest([
    tableId,
    query.view ?? null,
    query.filter ?? null,
    query.search ?? null,
    query.timeZone ?? null,
    query.exactTotal === true,
  ]);
}

/** What a page's text says of the request it answered, in a few characters. */
function digest(parts: readonly unknown[]): string {
  return createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, 16);
}

/**
 * The records a query chooses, for a list or a summary of them: those its
 * view keeps, its filter and its words among them. The view's own order
 * comes beside, for a list that names none.
 */
export async function recordsChosen(
  deps: PublicApiDeps,
  actor: Actor,
  engine: EngineCatalog,
  table: TableRow,
  query: {
    view?: string | undefined;
    filter?: string | undefined;
    search?: string | undefined;
    timeZone?: string | undefined;
  },
) {
  const me = rulesOwner(actor.user.id);
  let kept: ViewScope = {};
  let viewSort: RowSort[] | undefined;
  if (query.view) {
    const view = await readableView(
      deps.db,
      table.id,
      query.view,
      actor.user.id,
    );
    const config = settingsToRead(
      engine,
      normalizeViewConfig(view.config, view.viewType),
    );
    kept = viewScope(engine, { id: view.id, config }, me);
    viewSort = config.sort;
  }
  return {
    ...kept,
    filter: andFilters(kept.filter, readFilter(engine, query.filter, me)),
    search: query.search,
    // Whichever fields are given back: the words are the same, and so is
    // how many records hold them.
    searched:
      visibleFields(engine) ??
      engine.table.columns.map((column) => column.name),
    timeZone: safeTimeZone(query.timeZone),
    me,
    viewSort,
  };
}

export async function listRecords(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  queryInput: unknown,
) {
  const query = readQuery(listQuerySchema, queryInput);
  const table = await tableFor(deps, actor, tableId, "rows.read");
  const { engine } = await engineFor(deps, actor, table);
  const { fromKey } = keyMap(engine, query.fieldKey);
  const { viewSort, ...chosen } = await recordsChosen(
    deps,
    actor,
    engine,
    table,
    query,
  );
  const named = fieldTerms(query.fields).map((key) => {
    const name = fromKey.get(key);
    if (!name) throw new AppError("unknown_column", key);
    return name;
  });
  const fields = query.fields === undefined ? undefined : named;
  const sort = parseSort(query.sort, fromKey) ?? viewSort;
  const firsts = readFirstOfGroups(engine, fromKey, query);
  const grouped = firsts.groupBy !== undefined;
  const { limit } = query;
  // A place is good in the order that gave it: read in another, or in
  // another table, it would pass records over without a word.
  // An instant's group is the caller's day, or its week as the instance has it.
  const order = digest([
    table.id,
    sort ?? [],
    ...(grouped ? [firsts, chosen.timeZone, engine.weekStart ?? null] : []),
  ]);
  const from = startOf(query, deps.keys, order);
  // In the table's own order a page starts after the last record given. A
  // sort's order, a client's copy and its view without a key go by a count.
  const external = engine.table.external;
  const inTableOrder =
    !grouped &&
    (sort?.length ?? 0) === 0 &&
    (!external || (!external.synced && external.key.length > 0));
  // A program that reads a table whole asks for page after page: counting
  // every record that remains at each made the read square in the table's
  // size. In the table's own order, and among the first records of groups,
  // the first page counts, and a page after it counts again only when it may
  // reach that count (ADR 0218).
  const of = countedFor(table.id, query);
  const counted =
    (inTableOrder || grouped) && from.counted?.of === of
      ? from.counted
      : undefined;
  const counts =
    counted === undefined ||
    (!counted.estimated && from.given + limit >= counted.total);
  const page = await readPage(
    deps.db,
    engine,
    {
      ...chosen,
      ...firsts,
      sort,
      fields,
      ...(from.after === undefined
        ? { offset: from.given }
        : { after: from.after }),
      place: inTableOrder && !external,
      limit,
    },
    {
      total: counts,
      groups: "none",
      countUpTo: query.exactTotal ? Infinity : COUNTED_UP_TO,
      budget: actor.readBudget,
    },
  ).catch((error: unknown) => {
    // A place that is not one of this table's, as its order refuses it,
    // or a count no page gave: the cursor is refused, not an offset.
    throw query.after !== undefined &&
      error instanceof AppError &&
      (error.code === "invalid_offset" || error.code === "invalid_row_id")
      ? new AppError("invalid_query", "after")
      : error;
  });
  await enrichAttachments(deps.db, ownFiles(engine), page.rows);
  await attachExternalStatuses(deps.db, engine, page.rows);
  const { total, totalEstimated } =
    counted !== undefined && !counts
      ? carriedTotal(counted, {
          given: from.given,
          read: page.rows.length,
          limit,
        })
      : {
          total: announcedTotal(page, {
            offset: from.given,
            limit,
            after: from.after,
          }),
          totalEstimated: page.totalEstimated,
        };
  const given = from.given + page.rows.length;
  const last = page.rows.at(-1);
  const more =
    last !== undefined &&
    page.rows.length === limit &&
    (totalEstimated || given < total);
  return {
    records: page.rows.map((row) =>
      presentRecord(row, engine, query.fieldKey, fields),
    ),
    total,
    totalEstimated,
    offset: from.given,
    next: more
      ? sealNextPage(deps.keys, {
          given,
          order,
          ...(inTableOrder
            ? { after: external ? last.id : rowAfter(last) }
            : {}),
          ...(inTableOrder || grouped
            ? { counted: { total, estimated: totalEstimated, of } }
            : {}),
        })
      : null,
  };
}

/** Where the page asked starts: after the page before, or at a count. */
function startOf(
  query: { after?: string; offset: number },
  keys: PublicApiDeps["keys"],
  order: string,
): NextPage {
  if (query.after === undefined) return { given: query.offset, order };
  if (query.offset > 0) throw new AppError("invalid_query", "offset");
  const from = openNextPage(keys, query.after);
  if (from.order !== order) throw new AppError("invalid_query", "after");
  return from;
}

export async function getRecord(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  recordId: string,
  fieldKey: "name" | "label" = "name",
) {
  const table = await tableFor(deps, actor, tableId, "rows.read");
  const { engine } = await engineFor(deps, actor, table);
  const [row] = await readByIds(
    deps.db,
    engine,
    [recordId],
    "UTC",
    visibleFields(engine),
    actor.readBudget,
  );
  if (!row) throw new AppError("not_found");
  await attachExternalStatuses(deps.db, engine, [row]);
  await enrichAttachments(deps.db, ownFiles(engine), [row]);
  return presentRecord(row, engine, fieldKey);
}

/**
 * Figures over a table's records, by group (ADR 0243): what a program or an
 * assistant asks in place of reading every record to add them up. They are
 * computed where the records live, over those the caller reads.
 */
export async function summarizeRecords(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  queryInput: unknown,
): Promise<{
  groups: Array<{
    by: Record<string, unknown>;
    measures: Record<string, unknown>;
  }>;
  total: number;
}> {
  const query = readQuery(summaryQuerySchema, queryInput);
  const table = await tableFor(deps, actor, tableId, "rows.read");
  const { engine } = await engineFor(deps, actor, table);
  const { fromKey } = keyMap(engine, query.fieldKey);
  const { groups, measures, order, short } = readSummaryQuery(
    engine,
    fromKey,
    query,
  );
  const { viewSort: _viewSort, ...chosen } = await recordsChosen(
    deps,
    actor,
    engine,
    table,
    query,
  );
  const told = (values: readonly unknown[]) =>
    Object.fromEntries(
      measures.map(({ key }, index) => [key, plainFigure(values[index])]),
    );
  const items = measures.map(({ item }) => item);
  if (groups.length === 0) {
    // One group, of every record: the page that holds it is the first.
    const whole =
      query.offset > 0
        ? []
        : [
            {
              by: {},
              measures: told(
                await aggregateRows(deps.db, engine, chosen, items),
              ),
            },
          ];
    return { groups: whole, total: 1 };
  }
  const page = await readSummary(
    deps.db,
    engine,
    chosen,
    {
      groups: groups.map(({ column }) => column),
      spans: groups.map(({ span }) => span),
      items,
      order,
      limit: query.limit,
      offset: query.offset,
    },
    { short, budget: actor.readBudget },
  );
  return {
    groups: page.rows.map((row) => ({
      by: Object.fromEntries(
        groups.map(({ key }, index) => [key, row[`k${String(index)}`] ?? null]),
      ),
      measures: told(items.map((_, index) => row[`a${String(index)}`])),
    })),
    total: page.total,
  };
}

/**
 * Whether the caller reads every row of the table, and each field it sees
 * on every row. Under a rule of rows a row enters or leaves what they read
 * without a change of its own (a date that passes, a rule's other field, a
 * shared view's filter), and a change to a row they do not read would be
 * told by its id.
 */
function readsEveryRow(
  engine: EngineCatalog,
  bindings: readonly Binding[],
  table: TableRow,
): boolean {
  // Limited to shared views, they read what those show, whatever it is now.
  if (viewAllowance(bindings, table.id, table.baseId) !== null) return false;
  const { access } = engine;
  if (!access) return true;
  return (
    access.rowFilter(table.id) === undefined &&
    // A field hidden on every row is on none: the caller reads the rest.
    engine.table.columns.every(
      (column) =>
        access.hidden(table.id, column.name) ||
        access.shownOn?.(table.id, column.name) === undefined,
    )
  );
}

/**
 * The records of a table changed since a place, as they are now, and the
 * ids of those that are gone: what a program applies to the copy it keeps
 * (ADR 0232). Without a place, nothing but the place of now.
 */
export async function listChanges(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  queryInput: unknown,
) {
  const query = readQuery(changesQuerySchema, queryInput);
  const since =
    query.since === undefined ? undefined : openPlace(deps.keys, query.since);
  const table = await tableFor(deps, actor, tableId, "rows.read");
  // A client's table changes in the client's database, where no trail of
  // TableurDB's follows it.
  if (table.storage === "external") {
    throw new AppError("external_action_unavailable");
  }
  const { engine } = await engineFor(deps, actor, table);
  if (!readsEveryRow(engine, readingAs(actor), table)) {
    throw new AppError("changes_under_rules");
  }
  // An update's event keeps each field under its own name: the feed is of
  // the instance's own tables, where a link held in the row is named so too.
  const hidden = new Set(
    engine.table.columns
      .map((column) => column.name)
      .filter((name) => engine.access?.hidden(table.id, name)),
  );
  const read = await readChanges(deps.db, {
    tableId: table.id,
    since,
    limit: query.limit,
    changed: hidden.size > 0,
  });
  const of = placeFor(table.id, read.store, engine);
  if (
    since &&
    (since.of !== of || read.now - since.at > PLACE_STANDS_SECONDS)
  ) {
    throw new AppError("changes_lost");
  }
  const ids = rowsTold(read.changes, hidden);
  const rows =
    ids.length === 0
      ? []
      : await readByIds(
          deps.db,
          engine,
          ids,
          "UTC",
          visibleFields(engine),
          actor.readBudget,
        );
  await enrichAttachments(deps.db, ownFiles(engine), rows);
  const found = new Set(rows.map((row) => row.id));
  return {
    records: rows.map((row) => presentRecord(row, engine, query.fieldKey)),
    gone: ids.filter((id) => !found.has(id)),
    next: sealPlace(deps.keys, {
      xact: read.xact,
      id: read.id,
      // Until every change before it is told, a place keeps the age of
      // the one the reading began from.
      at: read.more && since ? since.at : read.now,
      of,
    }),
    more: read.more,
  };
}

export async function scopeFor(
  deps: PublicApiDeps,
  actor: Actor,
  table: TableRow,
): Promise<RowScope> {
  return loadRowScope(
    deps.db,
    {
      userId: actor.user.id,
      bindings: actor.bindings,
      noDelete: actor.scope?.allowDelete === false,
    },
    table,
  );
}

/**
 * How a write is recorded, and what its answer says of it: the change a
 * caller may ask to undo, and what each record goes by from then on. A
 * script's writes are its automation's.
 */
export function writeOf(reason: string | undefined, origin?: WriteOrigin) {
  let change: string | undefined;
  const now = new Map<string, string>();
  const meta: WriteMeta = origin ?? {
    reason,
    source: "api",
    changed: (made: string) => {
      change = made;
    },
  };
  return {
    meta: {
      ...meta,
      moved: (tableId: string, before: string, after: string) => {
        now.set(before, after);
        meta.moved?.(tableId, before, after);
      },
    },
    told: () => (change === undefined ? {} : { change }),
    records: (ids: readonly string[]) =>
      ids.map((id) => ({ id: now.get(id) ?? id })),
  };
}

export async function createRecords(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  bodyInput: unknown,
  reason?: string,
  origin?: WriteOrigin,
  /** The caller's own name for this request, which it may send again. */
  key?: string,
): Promise<{
  records: Array<{ id: string }>;
  change?: string;
  replayed?: true;
}> {
  const body = createBodySchema.safeParse(bodyInput);
  if (!body.success) throw invalidInputFromZod(body.error, "invalid_body");
  const table = await tableFor(deps, actor, tableId, "rows.write");
  const { meta, told } = writeOf(reason, origin);
  const write = async (made?: WriteMeta["made"]) => {
    const scope = await scopeFor(deps, actor, table);
    const prepared = await prepareWrites(
      deps,
      scope.engine,
      table,
      body.data,
      origin?.timeZone,
    );
    const rows = prepared.map((record) => ({
      values: record.values,
      links: record.links.map((link) => ({
        column: link.column,
        targetIds: link.ids,
      })),
    }));
    return createRows(serviceDeps(deps), scope, rows, { ...meta, made });
  };
  if (key === undefined) {
    return { records: (await write()).map((id) => ({ id })), ...told() };
  }
  const { rowIds, replayed } = await onceByKey(
    deps.db,
    { userId: actor.user.id, key, request: [table.id, body.data] },
    write,
  );
  const records = rowIds.map((id) => ({ id }));
  if (!replayed) return { records, ...told() };
  // Its first answer may be the one that was lost, with the change's number.
  const change = await changeThatMade(deps.db, table, actor.user.id, rowIds);
  return { records, ...(change ? { change } : {}), replayed };
}

export async function updateRecords(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  bodyInput: unknown,
  reason?: string,
  origin?: WriteOrigin,
) {
  const body = updateBodySchema.safeParse(bodyInput);
  if (!body.success) throw invalidInputFromZod(body.error, "invalid_body");
  const table = await tableFor(deps, actor, tableId, "rows.write");
  const scope = await scopeFor(deps, actor, table);
  const prepared = await prepareWrites(
    deps,
    scope.engine,
    table,
    body.data,
    origin?.timeZone,
  );
  const { meta, told, records } = writeOf(reason, origin);
  const rows = prepared.map((record) => ({
    values: record.values,
    links: record.links.map((link) => ({
      column: link.column,
      targetIds: link.ids,
    })),
  }));
  const updates = prepared.map((record, index) => {
    const row = rows[index];
    if (!record.id || !row) throw new AppError("invalid_record_id");
    return { ...row, rowId: record.id, expected: record.expected };
  });
  await updateRows(serviceDeps(deps), scope, updates, meta);
  return {
    records: records(updates.map(({ rowId }) => rowId)),
    ...told(),
  };
}

/**
 * Changes the record that holds each value of the key field, and creates
 * one for a value none holds: all of them, or none.
 */
export async function saveRecords(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  bodyInput: unknown,
  reason?: string,
) {
  const body = saveBodySchema.safeParse(bodyInput);
  if (!body.success) throw invalidInputFromZod(body.error, "invalid_body");
  const table = await tableFor(deps, actor, tableId, "rows.write");
  const scope = await scopeFor(deps, actor, table);
  const { fromKey } = keyMap(scope.engine, body.data.fieldKey ?? "name");
  const key = fromKey.get(body.data.key);
  if (!key) throw new AppError("unknown_column", body.data.key);
  const prepared = await prepareWrites(deps, scope.engine, table, body.data);
  const rows = prepared.map((record) => ({
    values: record.values,
    links: record.links.map((link) => ({
      column: link.column,
      targetIds: link.ids,
    })),
  }));
  const { meta, told } = writeOf(reason);
  const records = await saveRowsByKey(
    serviceDeps(deps),
    scope,
    key,
    rows,
    meta,
  );
  return { records, ...told() };
}

/** A step of a record's circuit, as the API and MCP take it. */
export const transitionBodySchema = z
  .object({
    transition: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{0,63}$/),
    reason: reasonSchema.optional(),
  })
  .strict();

/**
 * Whether the row's status is hidden from this reader. A refused step then
 * says nothing of which state the row is in.
 */
export function statusHidden(engine: EngineCatalog): boolean {
  const hidden = engine.access?.hidden;
  if (!hidden) return false;
  return engine.table.columns
    .filter((column) => column.fieldType === "row_state")
    .some((column) => hidden(engine.table.id, column.name));
}

/**
 * Why a record does not take the step a caller named: its state, and the
 * steps this caller may take from there. None names itself otherwise, and
 * the keys of a circuit are its administrator's.
 */
async function stepsOpen(
  deps: PublicApiDeps,
  scope: RowScope,
  role: Grant,
  recordId: string,
): Promise<string | undefined> {
  if (statusHidden(scope.engine)) return undefined;
  const [row] = await readByIds(deps.db, scope.engine, [recordId], "UTC", []);
  if (!row) return undefined;
  await attachExternalStatuses(deps.db, scope.engine, [row]);
  const circuit = await loadTableCircuit(deps.db, scope.table.id);
  const steps = circuit.transitions
    .filter(
      (step) =>
        step.fromStateKey === row.tableurdb_status &&
        takesTransition(step, role),
    )
    .map((step) => step.key);
  return `from ${String(row.tableurdb_status)}, ${steps.length === 0 ? "no step is open to you" : `the steps open to you are ${steps.join(", ")}`}`;
}

/**
 * Takes a step of the table's circuit for one record (ADR 0130), with the
 * caller's roles, as the row's panel does. A step that asks a signature
 * is taken in the application: a token proves nothing of its holder.
 */
export async function transitionRecord(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  recordId: string,
  bodyInput: unknown,
  origin?: WriteOrigin,
) {
  const body = transitionBodySchema.safeParse(bodyInput);
  if (!body.success) throw invalidInputFromZod(body.error, "invalid_body");
  const table = await tableFor(deps, actor, tableId, "rows.transition");
  const role = effectiveTableRole(actor.bindings, table.id, table.baseId);
  if (!role) throw new AppError("access_denied");
  const scope = await scopeFor(deps, actor, table);
  const outcome = await transitionRowAs(
    serviceDeps(deps),
    { ...scope, role },
    {
      rowId: recordId,
      transitionKey: body.data.transition,
      reason: body.data.reason,
    },
    origin ?? { source: "api" },
  ).catch(async (error: unknown) => {
    if (!(error instanceof AppError) || error.code !== "invalid_status")
      throw error;
    throw new AppError(
      "invalid_status",
      await stepsOpen(deps, scope, role, recordId),
      { cause: error },
    );
  });
  return {
    id: recordId,
    from: outcome.from,
    to: outcome.to,
    transition: outcome.transitionKey,
  };
}

export async function deleteRecords(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  ids: string[],
  reason?: string,
  origin?: WriteOrigin,
) {
  // A token kept from deleting is told why, which says nothing of the table.
  if (actor.scope?.allowDelete === false) {
    throw new AppError("token_cannot_delete");
  }
  const table = await tableFor(deps, actor, tableId, "rows.delete");
  const { meta, told } = writeOf(reason, origin);
  const deleted = await deleteRows(
    serviceDeps(deps),
    await scopeFor(deps, actor, table),
    ids,
    meta,
  );
  return { records: deleted.map((id) => ({ id, deleted: true })), ...told() };
}

/** A change as a write of the API answered it. */
export const changeIdSchema = z
  .string()
  .regex(CHANGE_ID)
  .describe("The `change` a write answered");

/**
 * Undoes one of the caller's own writes, whole or not at all: refused once
 * another write has touched what it wrote (ADR 0255).
 */
export async function undoChange(
  deps: PublicApiDeps,
  actor: Actor,
  tableId: string,
  change: string,
  reason?: string,
) {
  const table = await tableFor(deps, actor, tableId, "rows.write");
  return undoWrite(serviceDeps(deps), await scopeFor(deps, actor, table), {
    change,
    reason,
  });
}
