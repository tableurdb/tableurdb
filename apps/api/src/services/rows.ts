/**
 * Row writes, shared by every transport (ADR 0022): the web app's tRPC
 * routers, the public REST API, automations, and public forms. A transport
 * authenticates, validates the shape of its input, builds a `RowScope`, and
 * calls one of these functions. Field and row rules, required values, link
 * checks, change reasons, attachment ownership, and change announcements
 * live here only.
 */
import { rulesOwner } from "../data/acting-context.js";
import {
  AppError,
  canonicalScientific,
  aboutField,
  assertCellValue,
  assertRequiredValues,
  eachRecord,
  ofField,
  ofRecord,
  instantDigitsOf,
  type AuditRole,
  type Binding,
  type CellValue,
  effectiveTableRole,
  type EngineCatalog,
  type EngineColumn,
  type EngineTable,
  MAX_READ_LIMIT,
  namingRecords,
  refusedAt,
  type Permission,
  placeTarget,
  resolveChangeReason,
  findAllowedTransition,
  transitionKeyForStatus,
  type RowPlace,
  ownValue,
} from "@tableurdb/core";
import { demand } from "../access/declaration.js";
import type { Database } from "@tableurdb/db";
import {
  assertAttachmentKeys,
  type FileCell,
  cellsNotTaking,
  refusedFileCells,
} from "../attachments.js";
import type { GivenProof } from "../auth/proofs.js";
import { readerEngine } from "../data/acl.js";
import { announceRows, type AnnounceDeps } from "../data/announce.js";
import {
  type CatalogRows,
  engineGivingBack,
  type TableRow,
} from "../data/engine.js";
import type { FormMaker } from "../data/form-links.js";
import { liveBase, liveTable } from "../data/live.js";
import type { AuditTx } from "../data/audit-context.js";
import {
  refusedUnique,
  tooLongForUnique,
  valueTaken,
  violatedUnique,
} from "../data/pg-error.js";
import { setLinks } from "../data/relations.js";
import {
  LinkLists,
  linkMapOf,
  lockShownOn,
  type LinkMap,
} from "../data/row-links.js";
import {
  assertFieldsInScope,
  assertFieldsWritable,
  assertKeysHeld,
  assertRecordsInScope,
  assertRowsInScope,
  bornValues,
  deletedStill,
  deleteRows as deleteRowRecords,
  deleteRowsIn,
  hasRules,
  insertRows,
  type KeyMatch,
  type KeysHeld,
  matchKeys,
  namesField,
  moveRows as moveRowRecords,
  restoreRows as restoreRowRecords,
  readByIds,
  type RowKeys,
  rowsInScope,
  rowState,
  saveRows as saveRowRecords,
  setRowStatus,
  shownAmong,
  takeBackRows as takeBackRowRecords,
  updateRows as updateRowRecords,
  visibleFields,
  type KeptOrder,
  type WriteContext,
  type RowRecord,
  transitionRow,
} from "../data/rows.js";
import { claimStagedAttachments } from "../data/staged-attachments.js";
import { loadTableCircuit } from "../data/status-circuits.js";
import {
  assertWritable,
  externalState,
  transitionExternalRow,
} from "../sources/statuses.js";
import {
  externalDeletedStill,
  takeBackExternalRows,
  restoreExternalRows,
  deleteExternalRows,
  insertExternalRows,
  oneLink,
  updateExternalRows,
  type ExternalWriteContext,
} from "../sources/writes.js";
import {
  assertLinksInSelection,
  OtherSides,
  outsideSelection,
} from "../data/link-selection.js";

export type RowServiceDeps = AnnounceDeps & {
  db: Database;
  /**
   * Proves who signs, or refuses. Without it nothing is signed: a token
   * or an automation gives no proof.
   */
  proveSigner?: (
    userId: string,
    signature: "password" | "step_up",
    given: GivenProof,
  ) => Promise<void>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Who writes, and the table as they see it. */
export type RowScope = {
  actorId: string;
  /**
   * The actor's roles: every write asks them for the right it needs on the
   * table (`demandOnTable`), and links to other tables ask them too.
   */
  bindings: readonly Binding[];
  /**
   * A public form's answer, written on its link's word with no role: it
   * makes its row, or completes the one its link names (ADR 0266), and
   * nothing else, linked to rows within its maker's reach.
   * The actor is who sent it when its link asks them to sign in, else who
   * made the link.
   */
  form?: { by: "anyone" | "signed_in"; maker: FormMaker };
  table: TableRow;
  engine: EngineCatalog;
  catalog: CatalogRows;
  /** The caller's API token writes without deleting (ADR 0079). */
  noDelete?: boolean;
};

export type WriteMeta = {
  /** The reason the person gave, checked against fields that require one. */
  reason?: string;
  /**
   * A reason fixed by the caller, recorded as it is: an automation's name,
   * or none for a public form, which cannot ask for one.
   */
  fixedReason?: string | null;
  /** web, api, restore, form:<id>, automation:<id>. */
  source: string;
  /** How many automations led to this write. */
  depth?: number;
  /** Where the writer reads the day: the instance's zone when they do not say. */
  timeZone?: string | undefined;
  /**
   * A public form's link: the answer may carry only files that link sent,
   * claimed with the row (ADR 0062).
   */
  stagedShareId?: string;
  /**
   * What the transaction that updates rows of a table of TableurDB's own
   * writes too, once they are written: the proposal those values came from,
   * marked accepted (ADR 0237). A client's table is written in its own
   * database, where nothing of this runs.
   */
  also?: (tx: AuditTx) => Promise<void>;
  /**
   * Told by what number the trail knows the write once it is kept: the
   * change its writer may ask to undo (ADR 0255). A client's table is
   * written in its own database, and says none.
   */
  changed?: (change: string) => void;
  /**
   * The change that rows are deleted or put back to undo: refused when
   * another write has touched one of them since.
   */
  undoes?: string;
  /**
   * Notes the rows a creation makes, in the transaction that writes them. In
   * a client's table, just before its database commits, with the writes of
   * the trail that say later whether it did (ADR 0236). A refusal here takes
   * the rows back.
   */
  made?: (
    executor: Database | AuditTx,
    rows: { rowIds: readonly string[]; writeIds?: readonly string[] },
  ) => Promise<void>;
  /**
   * New rows are checked and written as any other, then taken back: nothing
   * of them stays. A client's database is not asked: its numbers and its
   * triggers are its own.
   */
  trial?: boolean;
};

/** A link cell's whole list, or what changes in it. */
type LinkList = { column: string; targetIds: readonly string[] };
type LinkChange = {
  column: string;
  add: readonly string[];
  remove: readonly string[];
};
type LinkWrite = LinkList | LinkChange;

/** Every row a link write names, on the other side. */
function namedTargets(link: LinkWrite): readonly string[] {
  return "targetIds" in link ? link.targetIds : [...link.add, ...link.remove];
}

type RowInput = {
  values: Readonly<Record<string, CellValue>>;
  links?: readonly LinkWrite[];
};

export type RowUpdate = RowInput & {
  rowId: string;
  /**
   * What the writer saw in the fields they change. The row is compared
   * with it under lock, and the write refused when a value moved: on a
   * client's table (ADR 0028) and on TableurDB's own (ADR 0103). A write
   * that does not say what it saw is not compared.
   */
  expected?: Readonly<Record<string, CellValue>> | undefined;
  /**
   * What the row must still hold for a TableurDB table, compared under
   * lock (ADR 0089). Only the server sets it, from fields it already
   * checked the writer may see: it is in no request's schema, since a
   * comparison the caller chose would answer whether a hidden field holds
   * a guess.
   */
  storedNow?: Readonly<Record<string, unknown>> | undefined;
};

/** A live table, or undefined when it or its base is in the trash. */
export async function findLiveTable(
  db: Database,
  tableId: string,
): Promise<TableRow | undefined> {
  return db
    .selectFrom("dataTables as t")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .selectAll("t")
    .where("t.id", "=", tableId)
    .where(liveTable("t"))
    .where(liveBase("b"))
    .executeTakeFirst();
}

/** The table as `actor` sees it: their roles, and their field and row rules. */
export async function loadRowScope(
  db: Database,
  actor: {
    userId: string;
    bindings: readonly Binding[];
    noDelete?: boolean;
  },
  table: TableRow,
): Promise<RowScope> {
  // The table its caller has just read is not read again.
  const { engine, rows } = await readerEngine(db, table, {
    userId: actor.userId,
    bindings: [...actor.bindings],
  });
  return {
    actorId: actor.userId,
    bindings: actor.bindings,
    table,
    // What a write checks and answers is read where it writes: a client's
    // replica may not hold it yet.
    engine: { ...engine, primary: true },
    catalog: rows,
    ...(actor.noDelete ? { noDelete: true } : {}),
  };
}

/** The same for an undo, whose values the rows held (`givingBack`). */
export function scopeGivingBack(scope: RowScope): RowScope {
  return { ...scope, engine: engineGivingBack(scope.engine) };
}

/**
 * The right a write needs, asked of whoever writes, on the table it writes.
 * Every way in asks it before it builds a scope; one that did not is refused
 * here, whatever it is.
 */
function demandOnTable(scope: RowScope, permission: Permission): void {
  demand(
    effectiveTableRole([...scope.bindings], scope.table.id, scope.table.baseId),
    permission,
  );
}

function resolveReason(
  scope: RowScope,
  touched: readonly string[] | "all",
  meta: WriteMeta,
): string | null {
  if (meta.fixedReason !== undefined) return meta.fixedReason;
  const own = scope.catalog.columns.filter(
    (column) => column.tableId === scope.table.id,
  );
  return resolveChangeReason(own, touched, meta.reason);
}

function writeContext(
  scope: RowScope,
  reason: string | null,
  meta: WriteMeta,
): WriteContext {
  return {
    userId: scope.actorId,
    tableId: scope.table.id,
    physicalName: scope.table.physicalName,
    baseId: scope.table.baseId,
    reason,
    source: meta.source,
    depth: meta.depth ?? 0,
    changed: meta.changed,
    undoes: meta.undoes,
  };
}

function touchedColumns(rows: readonly RowInput[]): string[] {
  return [
    ...new Set(
      rows.flatMap((row) => [
        ...Object.keys(row.values),
        ...(row.links ?? []).map((link) => link.column),
      ]),
    ),
  ];
}

/** The tables a write's links point to: their inverse links moved. */
function linkedTables(
  rows: readonly RowInput[],
  checked: ReadonlyMap<string, EngineColumn>,
): string[] {
  return [
    ...new Set(
      rows.flatMap((row) =>
        (row.links ?? []).flatMap((link) => {
          const target = checked.get(link.column)?.relation?.targetTableId;
          return target ? [target] : [];
        }),
      ),
    ),
  ];
}

/** The file cells of one row's values, with the keys each is written with. */
export function fileCellsOf(
  engine: EngineCatalog,
  values: Readonly<Record<string, CellValue>>,
  rowId?: string,
): FileCell[] {
  return engine.table.columns.flatMap((column) => {
    if (column.fieldType !== "attachment") return [];
    const value = ownValue(values, column.name);
    if (!Array.isArray(value) || value.length === 0) return [];
    const keys = value.filter((key): key is string => typeof key === "string");
    return [{ rowId, field: column.name, keys }];
  });
}

/**
 * The files these values write in their cells: those that a row said to hold
 * them already (`expected`, compared under its lock) are none of them.
 */
function filesAdded(
  scope: RowScope,
  rows: ReadonlyArray<RowInput & Pick<RowUpdate, "expected">>,
): string[] {
  return rows.flatMap(({ values, expected = {} }) => {
    const held = new Map(
      fileCellsOf(scope.engine, expected).map(({ field, keys }) => [
        field,
        new Set(keys),
      ]),
    );
    return fileCellsOf(scope.engine, values).flatMap(({ field, keys }) =>
      keys.filter((key) => held.get(field)?.has(key) !== true),
    );
  });
}

/**
 * The files written in these values are ones their writer may name
 * (`refusedFileCells`), of a kind their field takes (`cellsNotTaking`); a
 * public form's answer may carry only the files its link sent. `rows` match
 * `existing` by place, and a new row has none.
 */
async function assertAttachments(
  db: Database,
  scope: RowScope,
  rows: ReadonlyArray<RowInput & Pick<RowUpdate, "expected">>,
  existing: readonly string[],
  stagedShareId: string | undefined,
): Promise<void> {
  const cells = rows.flatMap((row, record) =>
    fileCellsOf(scope.engine, row.values, existing[record]).map((cell) => ({
      ...cell,
      record,
    })),
  );
  const assertNone = (
    code: "invalid_attachment" | "file_not_taken",
    [refused]: typeof cells,
  ) => {
    if (!refused) return;
    const { record, field } = refused;
    throw Object.assign(new AppError(code), { record, field });
  };
  if (stagedShareId === undefined) {
    assertNone(
      "invalid_attachment",
      await refusedFileCells(
        db,
        scope.engine,
        // A form being tried holds the files of whoever sets it.
        scope.form?.maker.userId ?? scope.actorId,
        cells,
      ),
    );
  } else {
    await assertAttachmentKeys(
      db,
      scope.table.id,
      filesAdded(scope, rows),
      stagedShareId,
    );
  }
  assertNone("file_not_taken", await cellsNotTaking(db, scope.engine, cells));
}

function relationColumn(scope: RowScope, name: string): EngineColumn {
  const column = scope.engine.table.columns.find((item) => item.name === name);
  if (!column?.relation) throw new AppError("invalid_relation");
  return column;
}

/** Whether a link is kept as a key of the row that shows it: one row at most. */
export function holdsOneKey(column: EngineColumn): boolean {
  return (
    column.relation?.kind === "one_to_many" &&
    column.relation.direction === "forward"
  );
}

/** Whether writing a link writes the other table's foreign key. */
export function writesOtherKey(column: EngineColumn): boolean {
  return (
    column.relation?.kind === "one_to_many" &&
    column.relation.direction === "inverse"
  );
}

/**
 * A link may name only rows the actor can see on the other side. One shown
 * from its other side is a field of that table, so it also needs write
 * access there: an inverse one-to-many link writes its foreign key, which
 * must be writable, and a link of many to many is the field that made it.
 * Which rows are written is asked apart (`assertKeysWritable`).
 */
export async function assertLinkAllowed(
  deps: RowServiceDeps,
  scope: RowScope,
  link: LinkWrite,
): Promise<EngineColumn> {
  const column = relationColumn(scope, link.column);
  const relation = column.relation;
  if (!relation) throw new AppError("invalid_relation");
  const writesOther = writesOtherKey(column);
  const targetTable = await findLiveTable(deps.db, relation.targetTableId);
  const role = targetTable
    ? effectiveTableRole(
        [...(scope.form?.maker.bindings ?? scope.bindings)],
        targetTable.id,
        targetTable.baseId,
      )
    : undefined;
  const target = scope.engine.tables.get(relation.targetTableId);
  const madeThere =
    target !== undefined && makerOf(column, target) !== undefined;
  demand(role, writesOther || madeThere ? "rows.write" : "rows.read");
  if (target) {
    const targetEngine = { ...scope.engine, table: target };
    await assertRowsInScope(
      deps.db,
      targetEngine,
      namedTargets(link),
      "rows.read",
    );
    if (writesOther && relation.fkColumn) {
      assertFieldsWritable(targetEngine, [relation.fkColumn]);
    }
  }
  return column;
}

/**
 * What `assertLinkAllowed` asks of a link, asked of a client's foreign key
 * that an import writes as the key it holds: the table it leads to is one
 * its writer reads, or nothing is written; and the keys that name no row of
 * it they may read are answered, for the import to refuse their lines. A
 * key that names no row at all is answered alike when a rule narrows them.
 */
export async function keysOutOfReach(
  db: Database,
  writer: EngineCatalog,
  bindings: readonly Binding[],
  column: EngineColumn,
  keys: readonly string[],
): Promise<ReadonlySet<string>> {
  const relation = column.relation;
  if (!relation) throw new AppError("invalid_relation");
  const targetTable = await findLiveTable(db, relation.targetTableId);
  demand(
    targetTable
      ? effectiveTableRole([...bindings], targetTable.id, targetTable.baseId)
      : undefined,
    "rows.read",
  );
  const target = writer.tables.get(relation.targetTableId);
  if (!target || keys.length === 0) return new Set();
  const reached = new Set<string>();
  const unique = [...new Set(keys)];
  for (let start = 0; start < unique.length; start += MAX_READ_LIMIT) {
    for (const id of await rowsInScope(
      db,
      { ...writer, table: target },
      unique.slice(start, start + MAX_READ_LIMIT),
      "rows.read",
    )) {
      reached.add(id);
    }
  }
  return new Set(unique.filter((key) => !reached.has(key)));
}

async function writeLinks(
  deps: RowServiceDeps,
  scope: RowScope,
  rowId: string,
  links: readonly LinkWrite[],
  checked: ReadonlyMap<string, EngineColumn>,
  reason: string | null,
  meta: WriteMeta,
  deferRule = false,
  held?: { tx: AuditTx; map: LinkMap; lists: LinkLists; sides: OtherSides },
): Promise<string[]> {
  const touched: string[] = [];
  for (const link of links) {
    const column = checked.get(link.column);
    if (!column?.relation) throw new AppError("invalid_relation");
    const result = await ofField(column.name, () =>
      setLinks(
        deps.db,
        scope.engine,
        {
          userId: scope.actorId,
          tableId: scope.table.id,
          physicalName: scope.table.physicalName,
          column,
          rowId,
          ...("targetIds" in link
            ? { targetIds: link.targetIds }
            : { change: { add: link.add, remove: link.remove } }),
          reason,
          source: meta.source,
          depth: meta.depth ?? 0,
          deferRule,
          sides: held?.sides ?? new OtherSides(),
        },
        held,
      ),
    );
    touched.push(column.relation.targetTableId, ...result.touchedTables);
  }
  return touched;
}

/**
 * The links of a batch's rows, written in the transaction that writes their
 * values. The rows they lead to are locked first, all together, and a row
 * that several name lists them in one event. Answers the tables touched; a
 * refusal names the row by its place.
 */
async function writeLinksOf(
  deps: RowServiceDeps,
  scope: RowScope,
  held: { tx: AuditTx; map: LinkMap },
  rows: ReadonlyArray<{ id: string; row: RowInput; born: boolean }>,
  checked: ReadonlyMap<string, EngineColumn>,
  reason: string | null,
  meta: WriteMeta,
): Promise<string[]> {
  const { tx, map } = held;
  const given = rows.map(({ row }) => row);
  await lockShownOn(tx, map, linksNamed(scope, given, checked));
  const lists = new LinkLists();
  const sides = new OtherSides();
  const touched: string[] = [];
  for (const [place, { id, row, born }] of rows.entries()) {
    const { links } = row;
    if (!links?.length) continue;
    const written = await ofRecord(place, () =>
      writeLinks(deps, scope, id, links, checked, reason, meta, born, {
        tx,
        map,
        lists,
        sides,
      }),
    );
    touched.push(...written);
  }
  await lists.write(tx);
  const outside = await sides.refused(tx, scope.engine, choosing(scope));
  if (outside !== undefined) {
    const refusal = new AppError("row_outside_selection");
    refusal.record = rows.findIndex(({ id }) => id.toLowerCase() === outside);
    throw refusal;
  }
  return touched;
}

/** Whose eyes a link's selection is read with: a form offers its maker's. */
export const choosing = ({ form, actorId }: RowScope): string =>
  rulesOwner(form?.maker.userId ?? actorId);

/** The links the rows of a batch are given may lead to: read when some are. */
function linkMapFor(
  deps: RowServiceDeps,
  scope: RowScope,
  rows: readonly RowInput[],
): Promise<LinkMap> | undefined {
  return rows.some((row) => row.links?.length)
    ? linkMapOf(deps.db, scope.table.id)
    : undefined;
}

/**
 * Checks every rule a write must satisfy before anything is written, and
 * answers the rows with each link as the change it makes
 * (`linksAsChanges`).
 */
async function prepare<Row extends RowInput>(
  deps: RowServiceDeps,
  scope: RowScope,
  given: readonly Row[],
  existing: readonly string[],
  options: {
    stagedShareId?: string | undefined;
    /** What new rows take where they say nothing (`bornOf`). */
    born?: Readonly<Record<string, CellValue>>;
  } = {},
): Promise<{ rows: Row[]; checked: Map<string, EngineColumn> }> {
  const { stagedShareId, born } = options;
  // A relation is a link. A client's own foreign key is that column's
  // value, and it may still name only a row its writer can see: the keys
  // of every row are asked of their table together.
  const keysGiven = new Map<string, Set<string>>();
  eachRecord(given, (row) => {
    for (const [name, value] of Object.entries(row.values)) {
      const column = scope.engine.table.columns.find(
        (item) => item.name === name,
      );
      if (!column?.relation) continue;
      if (!isExternal(scope) || !holdsOneKey(column)) {
        throw new AppError("invalid_relation");
      }
      const key = oneLink(value);
      if (key === null) continue;
      if (typeof key !== "string" && typeof key !== "number") {
        throw new AppError("invalid_relation");
      }
      const keys = keysGiven.get(name) ?? new Set<string>();
      keys.add(String(key));
      keysGiven.set(name, keys);
    }
  });
  for (const [column, keys] of keysGiven) {
    await ofField(column, () =>
      assertLinkAllowed(deps, scope, { column, targetIds: [...keys] }),
    );
  }
  assertFieldsWritable(scope.engine, touchedColumns(given));
  const { access } = scope.engine;
  // A cell that was empty before its field was required goes back empty.
  if (!scope.engine.table.columns.some((column) => column.givesBack)) {
    assertRequiredValues(
      scope.catalog.columns
        .filter((column) => column.tableId === scope.table.id)
        // Waited for all the same, a field hidden from the writer is not named.
        .map(({ label, ...column }) => ({
          ...column,
          label: access?.hidden(scope.table.id, column.name)
            ? undefined
            : label,
        })),
      given.map((row) => ({ ...born, ...row.values })),
      existing.length > 0 ? "update" : "insert",
    );
  }
  if (existing.length > 0) {
    await assertRecordsInScope(deps.db, scope.engine, existing, "rows.write");
    await assertFieldsInScope(
      deps.db,
      scope.engine,
      existing,
      touchedColumns(given),
    );
  }
  const checked = new Map<string, EngineColumn>();
  for (const [place, row] of given.entries()) {
    for (const link of row.links ?? []) {
      checked.set(
        link.column,
        await ofRecord(place, () =>
          ofField(link.column, () => assertLinkAllowed(deps, scope, link)),
        ),
      );
    }
  }
  // A client's key written as a value is held to its field's selection
  // as a link is.
  const keyed = new Map(checked);
  for (const name of keysGiven.keys()) {
    keyed.set(name, relationColumn(scope, name));
  }
  const shown = await linksShown(deps, scope, existing, keyed);
  await assertSelections(deps, scope, given, existing, keyed, shown);
  const rows = linksAsChanges(scope, given, existing, checked, shown);
  await assertKeysWritable(deps, scope, rows, checked);
  await assertAttachments(deps.db, scope, rows, existing, stagedShareId);
  assertValues(scope, rows);
  return { rows, checked };
}

/**
 * Each row's values against their fields, as the write checks them again:
 * asked here, where a refusal can say which row of the batch it is about.
 */
function assertValues(scope: RowScope, rows: readonly RowInput[]): void {
  const columns = new Map(
    scope.engine.table.columns.map((column) => [column.name, column]),
  );
  eachRecord(rows, (row) => {
    for (const [name, value] of Object.entries(row.values)) {
      const column = columns.get(name);
      if (!column || column.relation) continue;
      aboutField(name, () => {
        assertCellValue(
          column.physical
            ? {
                ...column,
                instantDigits: instantDigitsOf(
                  column.physical,
                  scope.engine.table.external?.dialect,
                ),
              }
            : column,
          value,
        );
      });
    }
  });
}

/** The links each row shows its writer, by row then by field. */
type LinksShown = ReadonlyMap<string, RowRecord>;

/**
 * The links the rows show their writer now, read once, in the fields that
 * ask it: those limited to a selection and, where rules narrow the writer,
 * all of them.
 */
async function linksShown(
  deps: RowServiceDeps,
  scope: RowScope,
  existing: readonly string[],
  checked: ReadonlyMap<string, EngineColumn>,
): Promise<LinksShown> {
  const asked = [...checked.values()].filter(
    (column) =>
      scope.engine.access !== undefined ||
      column.config.selectFrom !== undefined,
  );
  if (asked.length === 0 || existing.length === 0) return new Map();
  const read = await readByIds(
    deps.db,
    scope.engine,
    existing,
    "UTC",
    asked.map((column) => column.name),
  );
  const byId = new Map(read.map((row) => [row.id, row]));
  // An id of TableurDB's own may be written in capitals.
  return new Map(
    existing.flatMap((id) => {
      const row = byId.get(id) ?? byId.get(id.toLowerCase());
      return row ? [[id, row] as const] : [];
    }),
  );
}

/**
 * Each link of a row already there as what it adds and removes, where rules
 * narrow its writer. A whole list speaks for what the cell showed and for
 * nothing else: a link to a row kept from the writer is not in the cell, so
 * a list without it does not take it away. The key of a single link is
 * replaced by the row a list names; emptied where the cell showed nothing,
 * it stays.
 */
function linksAsChanges<Row extends RowInput>(
  scope: RowScope,
  rows: readonly Row[],
  existing: readonly string[],
  checked: ReadonlyMap<string, EngineColumn>,
  shown: LinksShown,
): Row[] {
  if (scope.engine.access === undefined) return [...rows];
  // A row named twice in one write shows the second what the first left.
  const now = new Map<string, readonly string[]>();
  return rows.map((row, index) => {
    const id = existing[index];
    if (id === undefined || !row.links?.length) return row;
    const links = row.links.map((link): LinkWrite => {
      const column = checked.get(link.column);
      if (!column) return link;
      const cell = `${id} ${link.column}`;
      const before =
        now.get(cell) ?? linkIds(ownValue(shown.get(id), link.column));
      const had = new Set(before);
      const asked = new Set("targetIds" in link ? link.targetIds : link.add);
      const removed =
        "targetIds" in link
          ? before.filter((target) => !asked.has(target))
          : link.remove.filter((target) => had.has(target));
      const gone = new Set(removed);
      now.set(cell, [
        ...new Set([...before.filter((target) => !gone.has(target)), ...asked]),
      ]);
      if (holdsOneKey(column)) {
        const empty = "targetIds" in link && asked.size + before.length === 0;
        return empty ? { column: link.column, add: [], remove: [] } : link;
      }
      return {
        column: link.column,
        add: [...asked].filter((target) => !had.has(target)),
        remove: removed,
      };
    });
    return { ...row, links };
  });
}

/** The field of `target` that made a link shown here from its other side. */
function makerOf(
  column: EngineColumn,
  target: EngineTable,
): string | undefined {
  const { direction, junction } = column.relation ?? {};
  if (direction !== "inverse" || !junction) return undefined;
  return target.columns.find(
    ({ relation }) =>
      relation?.direction === "forward" && relation.junction === junction,
  )?.name;
}

/**
 * A link shown from its other side changes a field of each row it adds or
 * removes, its key or the field that made the link: the actor may write that
 * field on that row, as they would from the row itself. A row the list keeps
 * is not written, and is not asked.
 */
async function assertKeysWritable(
  deps: RowServiceDeps,
  scope: RowScope,
  rows: readonly RowInput[],
  checked: ReadonlyMap<string, EngineColumn>,
): Promise<void> {
  for (const [name, column] of checked) {
    const key = column.relation?.fkColumn;
    const target = scope.engine.tables.get(
      column.relation?.targetTableId ?? "",
    );
    if (!target) continue;
    const field = writesOtherKey(column) ? key : makerOf(column, target);
    if (!field) continue;
    const written = rows.flatMap((row) =>
      (row.links ?? []).flatMap((link) =>
        link.column === name ? namedTargets(link) : [],
      ),
    );
    if (written.length === 0) continue;
    const engine = { ...scope.engine, table: target };
    await ofField(name, async () => {
      await assertRowsInScope(deps.db, engine, written, "rows.write");
      await assertFieldsInScope(deps.db, engine, written, [field]);
    });
  }
}

/**
 * A link field limited to a view or a filter accepts no new link outside
 * it, a client's key written as a value included; the links each row
 * already has stay (`rows` match `existing` by place, and a new row has
 * none).
 */
async function assertSelections(
  deps: RowServiceDeps,
  scope: RowScope,
  rows: readonly RowInput[],
  existing: readonly string[],
  checked: ReadonlyMap<string, EngineColumn>,
  shown: LinksShown,
): Promise<void> {
  const limited = [...checked.values()].filter(
    (column) => column.config.selectFrom !== undefined,
  );
  for (const column of limited) {
    const added = rows.map((row, index) => {
      const link = row.links?.find((item) => item.column === column.name);
      const key = Object.hasOwn(row.values, column.name)
        ? oneLink(ownValue(row.values, column.name) ?? null)
        : null;
      const asked = link
        ? "targetIds" in link
          ? link.targetIds
          : link.add
        : key === null
          ? []
          : [String(key)];
      const id = existing[index];
      const had = new Set(
        linkIds(
          id === undefined ? undefined : ownValue(shown.get(id), column.name),
        ),
      );
      return asked.filter((target) => !had.has(target));
    });
    await ofField(column.name, async () => {
      const outside = await outsideSelection(
        deps.db,
        scope.engine,
        column,
        added.flat(),
        choosing(scope),
      );
      eachRecord(added, (targets) => {
        if (targets.some((target) => outside.has(target))) {
          throw new AppError("link_outside_selection", column.label);
        }
      });
    });
  }
}

/** The ids of a link cell's value. */
export function linkIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((item) =>
        item && typeof item === "object" && "id" in item
          ? [String((item as { id: unknown }).id)]
          : [],
      )
    : [];
}

function isExternal(scope: RowScope): boolean {
  return scope.table.storage === "external";
}

function externalContext(
  scope: RowScope,
  reason: string | null,
  meta: WriteMeta,
): ExternalWriteContext {
  return {
    userId: scope.actorId,
    table: scope.table,
    engine: scope.engine,
    catalog: scope.catalog,
    reason,
    source: meta.source,
    depth: meta.depth ?? 0,
  };
}

/**
 * A client's link is its own foreign key (ADR 0006): a row points to one
 * row at most, written as a value of that column.
 */
function withLinks(
  scope: RowScope,
  row: RowInput,
): Readonly<Record<string, CellValue>> {
  if (!row.links?.length) return row.values;
  const values: Record<string, CellValue> = { ...row.values };
  for (const link of row.links) {
    const named = namedTargets(link);
    // A change that names no row writes nothing (`linksAsChanges`).
    if (!("targetIds" in link) && named.length === 0) continue;
    if (
      !("targetIds" in link) ||
      !holdsOneKey(relationColumn(scope, link.column)) ||
      named.length > 1
    ) {
      throw new AppError("invalid_relation", link.column);
    }
    values[link.column] = named[0] ?? null;
  }
  return values;
}

/**
 * A client's row points to another by its key, and that other row lists it:
 * a row whose state lets nothing change there keeps its list. A new row has no `rowId`,
 * and leaves nothing behind it. The rows are read once, whatever their number.
 */
async function assertKeyTargetsUnsealed(
  deps: RowServiceDeps,
  scope: RowScope,
  rows: ReadonlyArray<{
    rowId?: string;
    links?: readonly LinkWrite[] | undefined;
  }>,
): Promise<void> {
  const written = rows.flatMap((row) =>
    (row.links ?? []).flatMap((link) => {
      if (!("targetIds" in link)) return [];
      const relation = relationColumn(scope, link.column).relation;
      return relation?.kind === "one_to_many" &&
        relation.direction === "forward"
        ? [{ rowId: row.rowId, link, tableId: relation.targetTableId }]
        : [];
    }),
  );
  if (written.length === 0) return;
  const ids = written.flatMap((item) =>
    item.rowId === undefined ? [] : [item.rowId],
  );
  const held = new Map(
    ids.length === 0
      ? []
      : (
          await readByIds(deps.db, scope.engine, [...new Set(ids)], "UTC", [
            ...new Set(written.map((item) => item.link.column)),
          ])
        ).map((row) => [row.id, row]),
  );
  const changed = new Map<string, Set<string>>();
  for (const { rowId, link, tableId } of written) {
    const before = new Set(
      rowId === undefined
        ? []
        : linkIds(ownValue(held.get(rowId), link.column)),
    );
    const after = new Set(link.targetIds);
    const targets = changed.get(tableId) ?? new Set<string>();
    for (const id of before) if (!after.has(id)) targets.add(id);
    for (const id of after) if (!before.has(id)) targets.add(id);
    changed.set(tableId, targets);
  }
  for (const [tableId, targets] of changed) {
    if (targets.size > 0) {
      // Its list changes, none of its own fields.
      await assertWritable(deps.db, tableId, [...targets], { fields: [] });
    }
  }
}

/**
 * A client's inverse link is the other table's foreign key (ADR 0006):
 * linking a row sets the key on each row added, unlinking clears it on
 * each row removed. Those rows change through their own table's write
 * path, so its switches, rules, statuses, and trail apply.
 */
async function writeInverseLinks(
  deps: RowServiceDeps,
  scope: RowScope,
  rowId: string,
  link: LinkList,
  meta: WriteMeta,
): Promise<void> {
  const column = await assertLinkAllowed(deps, scope, link);
  const relation = column.relation;
  const targetTable = relation
    ? await findLiveTable(deps.db, relation.targetTableId)
    : undefined;
  if (!relation?.fkColumn || !targetTable) {
    throw new AppError("invalid_relation");
  }
  const target = await loadRowScope(
    deps.db,
    { userId: scope.actorId, bindings: scope.bindings },
    targetTable,
  );
  const foreignKey = target.engine.table.columns.find(
    (item) =>
      item.relation?.direction === "forward" &&
      item.physical?.name === relation.fkColumn,
  );
  if (!foreignKey) throw new AppError("invalid_relation");
  const [own] = await readByIds(deps.db, scope.engine, [rowId], "UTC", [
    link.column,
  ]);
  if (!own) throw new AppError("source_row_missing");
  const current = (
    Array.isArray(ownValue(own, link.column)) ? ownValue(own, link.column) : []
  ) as Array<{ id: string }>;
  const before = new Set(current.map((item) => item.id));
  const after = new Set(link.targetIds);
  await assertLinksInSelection(
    deps.db,
    scope.engine,
    column,
    [...after].filter((id) => !before.has(id)),
    rulesOwner(scope.actorId),
  );
  const updates: RowUpdate[] = [
    ...[...after]
      .filter((id) => !before.has(id))
      .map((id) => ({ rowId: id, values: { [foreignKey.name]: rowId } })),
    ...[...before]
      .filter((id) => !after.has(id))
      .map((id) => ({ rowId: id, values: { [foreignKey.name]: null } })),
  ];
  if (updates.length === 0) return;
  // This row's list changes, and so does that of any row one of them leaves.
  const joining = [...after].filter((id) => !before.has(id));
  const left =
    joining.length === 0
      ? []
      : (
          await readByIds(deps.db, target.engine, joining, "UTC", [
            foreignKey.name,
          ])
        ).flatMap((row) => linkIds(ownValue(row, foreignKey.name)));
  await assertWritable(deps.db, scope.table.id, [rowId, ...left], {
    fields: [],
  });
  await updateRows(deps, target, updates, meta);
  await announceRows(deps, scope.table.id, "update", [rowId], []);
}

/**
 * The row a new or moved row is put beside must be one the writer sees,
 * in a table of TableurDB's own: a client's table keeps the order its
 * database gives it.
 */
async function assertPlace(
  deps: RowServiceDeps,
  scope: RowScope,
  place: RowPlace,
): Promise<void> {
  if (isExternal(scope)) throw new AppError("external_action_unavailable");
  await assertRowsInScope(
    deps.db,
    scope.engine,
    [placeTarget(place).rowId],
    "rows.write",
  );
}

/** What PostgreSQL takes of one value in an index, whatever its page holds. */
const INDEX_VALUE_BYTES = 8191;

/**
 * The field a text is too long for, where PostgreSQL names no index: the only
 * one of the table that keeps each value once, or the only one of them given a
 * text that could be over its limit. Of several, none is named.
 */
function tooLongIn(
  scope: RowScope,
  error: unknown,
  records: ReadonlyArray<{ values: RowInput["values"] }>,
): EngineColumn | undefined {
  if (!tooLongForUnique(error)) return undefined;
  const once = scope.catalog.columns
    .filter((column) => column.tableId === scope.table.id && column.isUnique)
    .map(({ name }) => name);
  const over = once.filter((name) =>
    records.some(({ values }) => {
      const value = ownValue(values, name);
      return (
        typeof value === "string" &&
        Buffer.byteLength(value) > INDEX_VALUE_BYTES
      );
    }),
  );
  const [named, another] = once.length === 1 ? once : over;
  if (named === undefined || another !== undefined) return undefined;
  return scope.engine.table.columns.find(({ name }) => name === named);
}

/**
 * What a write is refused for, when a field of unique values refused it: the
 * field, and which record of the batch gives a value another row holds. The
 * index says neither, so the values are looked for once the write has gone
 * back; where none is held any more, the record is left unsaid.
 */
async function takenValue(
  deps: RowServiceDeps,
  scope: RowScope,
  error: unknown,
  records: ReadonlyArray<{ rowId?: string; values: RowInput["values"] }>,
): Promise<unknown> {
  const column =
    refusedUnique(scope.engine.table, error) ??
    tooLongIn(scope, error, records);
  const refusal = valueTaken(scope.engine.table, error, column);
  if (!(refusal instanceof AppError) || !column) return refusal;
  if (refusal.code !== "value_duplicate") return refusal;
  const given = records.flatMap(({ rowId, values }, record) => {
    const value = ownValue(values, column.name);
    return (typeof value === "string" && value !== "") ||
      typeof value === "number"
      ? [{ record, rowId: rowId?.toLowerCase(), value }]
      : [];
  });
  if (given.length === 0) return refusal;
  const held = await matchKeys(deps.db, scope.engine, {
    column,
    values: given.map(({ value }) => value),
  });
  const at = held.findIndex(
    ({ rowId, first }, index) =>
      first !== index ||
      (rowId !== null && rowId.toLowerCase() !== given[index]?.rowId),
  );
  refusal.record = given[at]?.record;
  return refusal;
}

/**
 * What new rows take of the day and of who makes them. A client's table
 * leaves it to its database, and a form's visitor nobody asked to sign in is
 * nobody of the base.
 */
async function bornOf(
  deps: RowServiceDeps,
  scope: RowScope,
  meta: WriteMeta,
): Promise<Record<string, CellValue>> {
  if (isExternal(scope)) return {};
  return bornValues(deps.db, scope.engine, scope.table.baseId, {
    me: scope.form?.by === "anyone" ? null : scope.actorId,
    timeZone: meta.timeZone,
  });
}

/** New rows, at the end of the table, or together beside a row. */
export async function createRows(
  deps: RowServiceDeps,
  scope: RowScope,
  given: readonly RowInput[],
  meta: WriteMeta,
  place?: RowPlace,
): Promise<string[]> {
  if (!scope.form) demandOnTable(scope, "rows.write");
  if (place) await assertPlace(deps, scope, place);
  const born = await bornOf(deps, scope, meta);
  const { rows, checked } = await prepare(
    deps,
    scope,
    withoutExponents(scope, given),
    [],
    { stagedShareId: meta.stagedShareId, born },
  );
  const reason = resolveReason(scope, touchedColumns(rows), meta);
  if (isExternal(scope)) {
    await assertKeyTargetsUnsealed(deps, scope, rows);
    const ids = await insertExternalRows(
      deps.db,
      {
        ...externalContext(scope, reason, meta),
        committing: async (writeIds, rowIds) =>
          meta.made?.(deps.db, { rowIds, writeIds }),
        ...(meta.trial ? { trial: true } : {}),
      },
      rows.map((row) => withLinks(scope, row)),
    );
    if (meta.trial) return ids;
    await announceRows(
      deps,
      scope.table.id,
      "insert",
      ids,
      linkedTables(rows, checked),
    );
    return ids;
  }
  const map = await linkMapFor(deps, scope, rows);
  let extra: string[] = [];
  const ids = await insertRows(
    deps.db,
    scope.engine,
    {
      ...writeContext(scope, reason, meta),
      ...(meta.trial ? { trial: true } : {}),
      born,
      linked: rows.flatMap((row) =>
        (row.links ?? []).map(({ column }) => column),
      ),
      also: async (tx, rowIds) => {
        await meta.made?.(tx, { rowIds });
        if (!map) return;
        // The transaction may run again: what it touched is told once.
        extra = await writeLinksOf(
          deps,
          scope,
          { tx, map },
          rows.map((row, index) => ({
            id: rowIds[index] ?? "",
            row,
            born: true,
          })),
          checked,
          reason,
          meta,
        );
      },
      ...(meta.stagedShareId
        ? {
            claim: {
              shareId: meta.stagedShareId,
              keys: filesAdded(scope, rows),
            },
          }
        : {}),
    },
    rows.map((row) => row.values),
    place,
  ).catch(async (error: unknown) => {
    throw await takenValue(deps, scope, error, bornWith(born, rows));
  });
  if (meta.trial) return ids;
  await announceRows(deps, scope.table.id, "insert", ids, extra);
  return ids;
}

/** New rows as they are written, with what each took by itself. */
function bornWith(
  born: Readonly<Record<string, CellValue>>,
  rows: readonly RowInput[],
): RowInput[] {
  return rows.map((row) => ({ ...row, values: { ...born, ...row.values } }));
}

/** The rows that the links of new rows name, by the field that names them. */
function linksNamed(
  scope: RowScope,
  rows: readonly RowInput[],
  checked: ReadonlyMap<string, EngineColumn>,
) {
  return rows.flatMap((row) =>
    (row.links ?? []).flatMap((link) => {
      const relation = checked.get(link.column)?.relation;
      const target =
        relation && scope.engine.tables.get(relation.targetTableId);
      if (!target) return [];
      return [
        {
          relation,
          physical: target.physicalName,
          ids: namedTargets(link),
        },
      ];
    }),
  );
}

/**
 * A number written with an exponent, as a grid may show one, stored as the
 * decimal it is: past the digits a value may have, the limit is said.
 */
function withoutExponents<Row extends RowInput>(
  scope: RowScope,
  rows: readonly Row[],
): Row[] {
  const numbers = new Map(
    scope.engine.table.columns
      .filter((column) => column.fieldType === "number")
      .map((column) => [column.name, column.label]),
  );
  return eachRecord(rows, (row) => {
    let values = row.values;
    for (const [name, value] of Object.entries(row.values)) {
      const label = numbers.get(name);
      if (label === undefined || typeof value !== "string") continue;
      const written = canonicalScientific(value);
      if (!written) continue;
      if ("tooLong" in written) throw new AppError("number_too_long", label);
      values = { ...values, [name]: written.value };
    }
    return values === row.values ? row : { ...row, values };
  });
}

export async function updateRows(
  deps: RowServiceDeps,
  scope: RowScope,
  given: readonly RowUpdate[],
  meta: WriteMeta,
  /** What the same transaction writes before them (`WriteContext`). */
  first?: (tx: AuditTx) => Promise<void>,
): Promise<string[]> {
  if (!scope.form) demandOnTable(scope, "rows.write");
  const { stagedShareId } = meta;
  const { rows: updates, checked } = await prepare(
    deps,
    scope,
    withoutExponents(scope, given),
    given.map((update) => update.rowId),
    { stagedShareId },
  );
  await assertUnchangedRowsExist(deps, scope, updates);
  const touched = touchedColumns(updates);
  const reason = resolveReason(scope, touched, meta);
  if (isExternal(scope)) {
    await assertKeyTargetsUnsealed(deps, scope, updates);
    const ids = await updateExternalRows(
      deps.db,
      externalContext(scope, reason, meta),
      updates.map((update) => ({
        rowId: update.rowId,
        values: withLinks(scope, update),
        expected: update.expected,
      })),
    );
    await announceRows(
      deps,
      scope.table.id,
      "update",
      ids,
      linkedTables(updates, checked),
    );
    return ids;
  }
  const map = await linkMapFor(deps, scope, updates);
  let extra: string[] = [];
  const written = await updateRowRecords(
    deps.db,
    scope.engine,
    {
      ...writeContext(scope, reason, meta),
      first: async (tx) => {
        await first?.(tx);
        if (stagedShareId === undefined) return;
        await claimStagedAttachments(
          tx,
          stagedShareId,
          filesAdded(scope, updates),
        );
      },
      also: async (tx) => {
        await meta.also?.(tx);
        if (!map) return;
        // The transaction may run again: what it touched is told once.
        extra = await writeLinksOf(
          deps,
          scope,
          { tx, map },
          updates.map((row) => ({ id: row.rowId, row, born: false })),
          checked,
          reason,
          meta,
        );
      },
    },
    updates.map((update) => ({
      rowId: update.rowId,
      values: update.values,
      linked: (update.links ?? []).map((link) => link.column),
      ...(update.expected ? { expected: update.expected } : {}),
      ...(update.storedNow ? { storedNow: update.storedNow } : {}),
    })),
  ).catch(async (error: unknown) => {
    throw await takenValue(deps, scope, error, updates);
  });
  const ids = [
    ...new Set([
      ...written,
      ...updates
        .filter((update) => update.links?.length)
        .map((update) => update.rowId),
    ]),
  ];
  await announceRows(deps, scope.table.id, "update", ids, extra);
  return ids;
}

/** How often a write by key starts again when another one meets it. */
const KEYED_ATTEMPTS = 3;

/** What `saveRowsByKey` did with a record: its row, and whether it is new. */
export type SavedRow = { id: string; created: boolean };

/**
 * Writes each record on the row that holds its value of `key`, a field of
 * unique values, and adds a row for one that none holds: what a program
 * that keeps a table in step with another system asks, in one call that may
 * be sent again. Every row is written, or none is. Two calls that carry the
 * same new value make one row: the second meets the first's in the field's
 * index, and starts again on the row it finds.
 */
export async function saveRowsByKey(
  deps: RowServiceDeps,
  scope: RowScope,
  key: string,
  given: readonly RowInput[],
  meta: WriteMeta,
): Promise<SavedRow[]> {
  demandOnTable(scope, "rows.write");
  const rows = withoutExponents(scope, given);
  const keys = keysOf(scope, key, rows);
  for (let attempt = 1; ; attempt += 1) {
    const matches = await matchesShown(deps, scope, keys);
    try {
      return await writeByKey(deps, scope, { ...keys, matches }, rows, meta);
    } catch (error) {
      if (attempt >= KEYED_ATTEMPTS || !metAnother(error, keys.label)) {
        throw error;
      }
    }
  }
}

/** Whether a write by key was refused by what another one did meanwhile. */
function metAnother(error: unknown, label: string): boolean {
  if (!(error instanceof AppError)) return false;
  if (error.code === "no_row") return true;
  return (
    (error.code === "row_conflict" || error.code === "value_duplicate") &&
    error.detail === label
  );
}

type KeysGiven = RowKeys & { label: string };

/** The records' values of the key field, each a value the field takes. */
function keysOf(
  scope: RowScope,
  key: string,
  rows: readonly RowInput[],
): KeysGiven {
  const column = scope.engine.table.columns.find((item) => item.name === key);
  if (!column) throw new AppError("unknown_column", key);
  const stored = scope.catalog.columns.find(
    (item) => item.tableId === scope.table.id && item.name === key,
  );
  // A client's table keeps its own keys: a record's id is made of them.
  if (isExternal(scope) || !stored?.isUnique) {
    throw new AppError("key_not_unique", column.label);
  }
  assertFieldsWritable(scope.engine, [key]);
  const values = eachRecord(rows, (row) => {
    const value = ownValue(row.values, key);
    if (value === undefined || value === null || value === "") {
      throw new AppError("value_required", column.label);
    }
    aboutField(key, () => {
      assertCellValue(column, value);
    });
    if (typeof value !== "string" && typeof value !== "number") {
      throw new AppError("invalid_cell", key);
    }
    return value;
  });
  return { column, label: column.label, values };
}

/**
 * The row each value is held by. One the writer does not see, or whose key
 * field is hidden from them, is a value taken, as it is for a new row: they
 * learn no more of it than its field's index tells them already.
 */
async function matchesShown(
  deps: RowServiceDeps,
  scope: RowScope,
  keys: KeysGiven,
) {
  const matches = await matchKeys(deps.db, scope.engine, keys);
  const ids = matches.flatMap((match) => match.rowId ?? []);
  let shown = ids.length
    ? await rowsInScope(deps.db, scope.engine, ids, "rows.read")
    : [];
  const rule = scope.engine.access?.shownOn?.(scope.table.id, keys.column.name);
  if (rule && shown.length > 0) {
    shown = await shownAmong(deps.db, scope.engine)(rule, shown);
  }
  const seen = new Set(shown.map((id) => id.toLowerCase()));
  eachRecord(matches, ({ rowId, first }, index) => {
    if (first !== index) throw new AppError("duplicate_values", keys.label);
    if (rowId !== null && !seen.has(rowId.toLowerCase())) {
      throw new AppError("value_duplicate", keys.label);
    }
  });
  return matches;
}

/** Each check of some of a batch's records names them by their own place. */
async function inPlaces<Result>(
  places: readonly number[],
  check: () => Promise<Result>,
): Promise<Result> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof AppError && error.record !== undefined) {
      error.record = places[error.record] ?? error.record;
    }
    throw error;
  }
}

/** Some records of a batch, and the place each had in it. */
type Part<Row> = { rows: Row[]; places: number[] };

/** The records whose key a row holds, as changes to it, and the others. */
function partedByKey(
  keys: KeysGiven & { matches: readonly KeyMatch[] },
  given: readonly RowInput[],
): { found: Part<RowUpdate>; missing: Part<RowInput> } {
  const found: Part<RowUpdate> = { rows: [], places: [] };
  const missing: Part<RowInput> = { rows: [], places: [] };
  for (const [place, row] of given.entries()) {
    const rowId = keys.matches[place]?.rowId ?? null;
    if (rowId !== null) {
      // The row holds its key already: writing it again changes nothing.
      const { [keys.column.name]: _, ...values } = row.values;
      found.rows.push({ ...row, values, rowId });
      found.places.push(place);
    } else {
      missing.rows.push(row);
      missing.places.push(place);
    }
  }
  return { found, missing };
}

async function writeByKey(
  deps: RowServiceDeps,
  scope: RowScope,
  keys: KeysGiven & { matches: readonly KeyMatch[] },
  given: readonly RowInput[],
  meta: WriteMeta,
): Promise<SavedRow[]> {
  const { found, missing } = partedByKey(keys, given);
  const existing = found.rows.map((row) => row.rowId);
  const nothing = { rows: [], checked: new Map<string, EngineColumn>() };
  const updates = existing.length
    ? await inPlaces(found.places, () =>
        prepare(deps, scope, found.rows, existing),
      )
    : nothing;
  const born = missing.rows.length ? await bornOf(deps, scope, meta) : {};
  const inserts = missing.rows.length
    ? await inPlaces(missing.places, () =>
        prepare(deps, scope, missing.rows, [], { born }),
      )
    : nothing;
  const checked = new Map([...updates.checked, ...inserts.checked]);
  const all = [...updates.rows, ...inserts.rows];
  const reason = resolveReason(scope, touchedColumns(all), meta);
  const map = await linkMapFor(deps, scope, all);
  let extra: string[] = [];
  const save = {
    keys,
    updates: updates.rows,
    inserts: inserts.rows.map((row) => row.values),
    fields: {
      updates: touchedColumns(updates.rows),
      inserts: touchedColumns(inserts.rows),
    },
  };
  // From here a refusal names a record among those found, then the others.
  const places = [...found.places, ...missing.places];
  const ids = await inPlaces(places, () =>
    saveRowRecords(
      deps.db,
      scope.engine,
      { ...writeContext(scope, reason, meta), born },
      save,
      async (tx, inserted) => {
        if (!map) return;
        // The transaction may run again: what it touched is told once.
        extra = await writeLinksOf(
          deps,
          scope,
          { tx, map },
          [
            ...updates.rows.map((row) => ({
              id: row.rowId,
              row,
              born: false,
            })),
            ...inserts.rows.map((row, index) => ({
              id: inserted[index] ?? "",
              row,
              born: true,
            })),
          ],
          checked,
          reason,
          meta,
        );
      },
    ).catch(async (error: unknown) => {
      throw await takenValue(deps, scope, error, [
        ...updates.rows,
        ...bornWith(born, inserts.rows),
      ]);
    }),
  );
  const changed = updates.rows
    .filter((row) => Object.keys(row.values).length > 0 || row.links?.length)
    .map((row) => row.rowId);
  for (const [op, rowIds] of [
    ["update", changed],
    ["insert", ids],
  ] as const) {
    if (rowIds.length === 0) continue;
    await announceRows(deps, scope.table.id, op, rowIds, extra);
  }
  const made = new Map(
    missing.places.map((place, index) => [place, ids[index] ?? ""]),
  );
  return given.map((_, place) => {
    const id = made.get(place);
    return id === undefined
      ? { id: keys.matches[place]?.rowId ?? "", created: false }
      : { id, created: true };
  });
}

/**
 * An update that carries nothing writes nothing, so nothing below looks
 * for its row: it must still be one the writer reads, or the answer would
 * say that a row which is not there was updated.
 */
async function assertUnchangedRowsExist(
  deps: RowServiceDeps,
  scope: RowScope,
  updates: readonly RowUpdate[],
): Promise<void> {
  const asked = [
    ...new Set(
      updates
        .filter(
          (update) =>
            Object.keys(update.values).length === 0 && !update.links?.length,
        )
        .map((update) => update.rowId),
    ),
  ];
  // The same refusal as with a field to write.
  const misnamed = isExternal(scope)
    ? undefined
    : asked.find((id) => !UUID.test(id));
  if (misnamed !== undefined) {
    throw refusedAt(
      "invalid_row_id",
      updates.findIndex((update) => update.rowId === misnamed),
    );
  }
  for (let start = 0; start < asked.length; start += MAX_READ_LIMIT) {
    const ids = asked.slice(start, start + MAX_READ_LIMIT);
    const found = await readByIds(deps.db, scope.engine, ids, "UTC", []);
    const read = new Set(found.map((row) => row.id.toLowerCase()));
    const gone = ids.find((id) => !read.has(id.toLowerCase()));
    if (gone !== undefined) {
      throw refusedAt(
        "no_row",
        updates.findIndex((update) => update.rowId === gone),
      );
    }
  }
}

/**
 * Puts rows just before or just after another, keeping the order they had
 * among themselves, and says the place that puts them back. Nothing in them
 * changes: no webhook, automation, or notification hears of it, and open
 * tabs read the table again. `since` takes a move back, or makes it again, as
 * `takeBackRows` does an addition: a row someone else has moved since stays,
 * and one that is gone, or out of the writer's reach, is passed over.
 */
export async function moveRows(
  deps: RowServiceDeps,
  scope: RowScope,
  rowIds: readonly string[],
  place: RowPlace,
  meta: WriteMeta,
  since?: string,
): ReturnType<typeof moveRowRecords> {
  demandOnTable(scope, "rows.write");
  await assertPlace(deps, scope, place);
  let moving = rowIds;
  if (since === undefined) {
    await assertRowsInScope(deps.db, scope.engine, rowIds, "rows.write");
  } else {
    moving = await rowsInScope(deps.db, scope.engine, rowIds, "rows.write");
    if (moving.length === 0) return { ids: [], former: place, kept: [] };
  }
  const moved = await moveRowRecords(
    deps.db,
    {
      ...writeContext(scope, resolveReason(scope, [], meta), meta),
      events: false,
    },
    scope.engine,
    moving,
    place,
    since,
  );
  if (moved.ids.length > 0) {
    await announceRows(deps, scope.table.id, "refresh", moved.ids, []);
  }
  return moved;
}

function demandDelete(scope: RowScope): void {
  // Every door a token has (REST, MCP, the app's own API) deletes rows
  // through here: one that did not refuse it first is refused here.
  if (scope.noDelete) throw new AppError("token_cannot_delete");
  // Whoever acts holds the right on the table: a role that may write and
  // not delete deletes nothing, by hand or through an automation it made.
  demandOnTable(scope, "rows.delete");
}

async function assertMayDelete(
  deps: RowServiceDeps,
  scope: RowScope,
  rowIds: readonly string[],
): Promise<void> {
  demandDelete(scope);
  await assertRecordsInScope(deps.db, scope.engine, rowIds, "rows.delete");
}

/**
 * Changes some rows of a table of TableurDB's own and deletes others in one
 * transaction, the deletions first: a value one of them held can then go
 * back to the row that had it. Nothing is written unless the linked rows of
 * `held` are where it says. A refusal names its row by its id: the caller
 * asked to take a change back, and sent no list.
 */
export async function updateAndDeleteRows(
  deps: RowServiceDeps,
  scope: RowScope,
  given: {
    updates: readonly RowUpdate[];
    deletes: readonly string[];
    held: readonly KeysHeld[];
  },
  meta: WriteMeta,
): Promise<void> {
  const { updates, deletes } = given;
  const updated = updates.map((update) => update.rowId);
  const assertHeld = async (tx: AuditTx) => {
    for (const held of given.held) await assertKeysHeld(tx, scope.engine, held);
  };
  if (deletes.length === 0) {
    if (updates.length > 0) {
      await namingRecords(updated, () =>
        updateRows(deps, scope, updates, meta, assertHeld),
      );
    }
    return;
  }
  if (updates.length === 0) {
    await namingRecords(deletes, () => deleteRows(deps, scope, deletes, meta));
    return;
  }
  if (isExternal(scope)) throw new AppError("revert_unavailable");
  await namingRecords(deletes, () => assertMayDelete(deps, scope, deletes));
  const context = writeContext(scope, resolveReason(scope, "all", meta), meta);
  const map = await linkMapOf(deps.db, scope.table.id);
  let touched: string[] = [];
  await namingRecords(updated, () =>
    updateRows(deps, scope, updates, meta, async (tx) => {
      await assertHeld(tx);
      // The transaction may run again: what it touched is told once.
      touched = await namingRecords(deletes, () =>
        deleteRowsIn(tx, context, map, deletes),
      );
    }),
  );
  await announceRows(deps, scope.table.id, "delete", deletes, touched);
}

export async function deleteRows(
  deps: RowServiceDeps,
  scope: RowScope,
  rowIds: readonly string[],
  meta: WriteMeta,
  /** What the same transaction does before them (`WriteContext`). */
  first?: (tx: AuditTx) => Promise<void>,
): Promise<string[]> {
  await assertMayDelete(deps, scope, rowIds);
  const reason = resolveReason(scope, "all", meta);
  if (isExternal(scope)) {
    const ids = await deleteExternalRows(
      deps.db,
      externalContext(scope, reason, meta),
      rowIds,
      visibleFields(scope.engine) ??
        scope.engine.table.columns.map((column) => column.name),
    );
    await announceRows(deps, scope.table.id, "delete", ids, []);
    return ids;
  }
  const { ids, touchedTables } = await deleteRowRecords(
    deps.db,
    { ...writeContext(scope, reason, meta), first },
    rowIds,
  );
  await announceRows(deps, scope.table.id, "delete", ids, touchedTables);
  return ids;
}

/**
 * Takes back that the writer added rows, or put them back: none that someone
 * else has worked on since, nor that has left the writer's reach. Those stay,
 * and are answered as kept.
 */
export async function takeBackRows(
  deps: RowServiceDeps,
  scope: RowScope,
  rowIds: readonly string[],
  meta: WriteMeta,
): Promise<{ ids: string[]; kept: string[] }> {
  demandDelete(scope);
  const reached = await rowsInScope(
    deps.db,
    scope.engine,
    rowIds,
    "rows.delete",
  );
  if (isExternal(scope)) {
    // Only where its trash gives the row back: a step redone needs it there.
    trashScope(scope);
    if (!scope.table.externalInsert) throw new AppError("external_insert_off");
    const reason = resolveReason(scope, "all", meta);
    const { ids, kept } = await takeBackExternalRows(
      deps.db,
      externalContext(scope, reason, meta),
      reached,
    );
    if (ids.length > 0) {
      await announceRows(deps, scope.table.id, "delete", ids, []);
    }
    return { ids, kept };
  }
  const { ids, kept, touchedTables } = await takeBackRowRecords(
    deps.db,
    writeContext(scope, resolveReason(scope, "all", meta), meta),
    rowIds,
    reached,
  );
  if (ids.length > 0) {
    await announceRows(deps, scope.table.id, "delete", ids, touchedTables);
  }
  return { ids, kept };
}

/**
 * A deleted row is kept whole. A collaborator with field or row rules
 * sees and restores only the rows they deleted themselves, which were in
 * their reach; a client's table keeps its trash for those without rules.
 */
export function trashScope(scope: {
  actorId: string;
  table: TableRow;
  engine: EngineCatalog;
}): string | undefined {
  if (!hasRules(scope.engine)) return undefined;
  if (scope.table.storage === "external") throw new AppError("access_denied");
  return scope.actorId;
}

/** Rows brought back from the trash, and what did not come with them. */
type RowsBack = {
  ids: string[];
  linksNotRestored: number;
  valuesCleared: number;
  /** The rows that a client's database gave another key. */
  became: Array<{ was: string; is: string }>;
};

export async function restoreRows(
  deps: RowServiceDeps,
  scope: RowScope,
  rowIds: readonly string[],
  meta: WriteMeta,
): Promise<RowsBack> {
  demandOnTable(scope, "rows.delete");
  const deletedBy = trashScope(scope);
  const reason = resolveReason(scope, "all", meta);
  if (isExternal(scope)) {
    // Added again from what the delete recorded, best effort (ADR 0007).
    const { ids, valuesCleared, became } = await restoreExternalRows(
      deps.db,
      externalContext(scope, reason, meta),
      rowIds,
    );
    await announceRows(deps, scope.table.id, "insert", ids, []);
    return { ids, linksNotRestored: 0, valuesCleared, became };
  }
  if (rowIds.some((id) => !UUID.test(id))) {
    throw new AppError("invalid_row_id");
  }
  const { ids, linksNotRestored, valuesCleared, touchedTables } =
    await restoreRowRecords(
      deps.db,
      scope.engine,
      writeContext(scope, reason, meta),
      rowIds,
      deletedBy,
    ).catch((error: unknown) => {
      // Someone else brought one of them back first: the trash holds it no
      // more.
      throw violatedUnique(error) === `${scope.table.physicalName}_pkey`
        ? new AppError("unknown_row", { cause: error })
        : valueTaken(scope.engine.table, error);
    });
  await announceRows(deps, scope.table.id, "insert", ids, touchedTables);
  return { ids, linksNotRestored, valuesCleared, became: [] };
}

/**
 * Takes back that the writer deleted rows, as `takeBackRows` does that they
 * added some: those they were the last to delete come back. One that is there
 * already is passed over, and the others stay deleted (`left`).
 */
export async function putBackRows(
  deps: RowServiceDeps,
  scope: RowScope,
  rowIds: readonly string[],
  meta: WriteMeta,
): Promise<RowsBack & { left: string[] }> {
  demandOnTable(scope, "rows.delete");
  const external = isExternal(scope);
  if (external) trashScope(scope);
  if (!external && rowIds.some((id) => !UUID.test(id))) {
    throw new AppError("invalid_row_id");
  }
  const { id: tableId, physicalName } = scope.table;
  const { mine, left } = external
    ? await externalDeletedStill(deps.db, scope.engine, rowIds, scope.actorId)
    : await deletedStill(
        deps.db,
        { tableId, physicalName },
        rowIds,
        scope.actorId,
      );
  const back: RowsBack =
    mine.length > 0
      ? await restoreRows(deps, scope, mine, meta)
      : { ids: [], linksNotRestored: 0, valuesCleared: 0, became: [] };
  return { ...back, left };
}

/** A client's row keeps no list to change: its links are read, then set. */
async function wholeList(
  deps: RowServiceDeps,
  scope: RowScope,
  rowId: string,
  link: LinkWrite,
): Promise<LinkList> {
  if ("targetIds" in link) return link;
  const [own] = await readByIds(deps.db, scope.engine, [rowId], "UTC", [
    link.column,
  ]);
  if (!own) throw new AppError("source_row_missing");
  const removed = new Set(link.remove);
  const kept = linkIds(ownValue(own, link.column)).filter(
    (id) => !removed.has(id),
  );
  return {
    column: link.column,
    targetIds: [...new Set([...kept, ...link.add])],
  };
}

/** Replaces the links of one row in one relation column, or changes them. */
export async function replaceLinks(
  deps: RowServiceDeps,
  scope: RowScope,
  rowId: string,
  link: LinkWrite,
  meta: WriteMeta,
): Promise<void> {
  demandOnTable(scope, "rows.write");
  if (isExternal(scope)) {
    const whole = await wholeList(deps, scope, rowId, link);
    const relation = relationColumn(scope, whole.column).relation;
    if (relation?.direction === "inverse" && relation.kind === "one_to_many") {
      await writeInverseLinks(deps, scope, rowId, whole, meta);
      return;
    }
    await updateRows(
      deps,
      scope,
      [{ rowId, values: {}, links: [whole] }],
      meta,
    );
    return;
  }
  const { rows, checked } = await prepare(
    deps,
    scope,
    [{ values: {}, links: [link] }],
    [rowId],
  );
  const reason = resolveReason(scope, [link.column], meta);
  const extra = await writeLinks(
    deps,
    scope,
    rowId,
    rows.flatMap((row) => row.links),
    checked,
    reason,
    meta,
  );
  await announceRows(deps, scope.table.id, "update", [rowId], extra);
}

/** Has the caller prove who signs; one that cannot signs nothing. */
async function proveSigned(
  deps: RowServiceDeps,
  userId: string,
  signature: "password" | "step_up",
  given: GivenProof,
): Promise<void> {
  if (!deps.proveSigner) throw new AppError("signature_in_app");
  await deps.proveSigner(userId, signature, given);
}

/**
 * Takes a named transition on the table's status circuit (ADR 0124). The
 * proof a signed step asks is checked here; a caller that cannot give one
 * (a token, an automation) says it never signs, and a signed step is
 * refused to it.
 */
export async function transitionRowAs(
  deps: RowServiceDeps,
  scope: RowScope & { role: AuditRole },
  input: {
    rowId: string;
    transitionKey: string;
    reason?: string;
    meaning?: string;
    password?: string;
    factorCode?: string;
  },
  meta: WriteMeta,
): Promise<{ from: string; to: string; transitionKey: string }> {
  const external = isExternal(scope);
  if (!external && !UUID.test(input.rowId)) {
    throw new AppError("invalid_row_id");
  }
  await assertRowsInScope(
    deps.db,
    scope.engine,
    [input.rowId],
    "rows.transition",
  );
  const circuit = await loadTableCircuit(deps.db, scope.table.id);
  // Two steps of one key each ask their own: the one that leaves the state
  // the row is in, which is asked again once the row is held.
  const { signature } = findAllowedTransition(
    circuit,
    external
      ? await externalState(deps.db, circuit, scope.table.id, input.rowId)
      : await rowState(deps.db, scope.table.physicalName, input.rowId),
    input.transitionKey,
    scope.role,
  );
  if (signature !== "none") {
    await proveSigned(deps, scope.actorId, signature, input);
  }
  const step = {
    userId: scope.actorId,
    role: scope.role,
    rowId: input.rowId,
    transitionKey: input.transitionKey,
    reason: input.reason,
    meaning: input.meaning,
    proved: signature,
    source: meta.source,
    depth: meta.depth ?? 0,
    names: (field: string) => namesField(scope.engine, field),
  };
  const outcome = external
    ? await transitionExternalRow(deps.db, { ...step, table: scope.table })
    : await transitionRow(deps.db, { ...step, table: scope.table });
  await announceRows(deps, scope.table.id, "update", [input.rowId], []);
  return outcome;
}
/** Submits, locks, or unlocks a row; `role` decides which moves are allowed. */
export async function changeStatus(
  deps: RowServiceDeps,
  scope: RowScope & { role: AuditRole },
  rowId: string,
  status: "submitted" | "locked" | "draft",
  meta: WriteMeta,
): Promise<void> {
  const external = isExternal(scope);
  if (!external && !UUID.test(rowId)) throw new AppError("invalid_row_id");
  await assertRowsInScope(deps.db, scope.engine, [rowId], "rows.transition");
  const names = (field: string) => namesField(scope.engine, field);
  if (external) {
    // Kept by TableurDB beside the row, sealed by a fingerprint (ADR 0137).
    await transitionExternalRow(deps.db, {
      userId: scope.actorId,
      role: scope.role,
      table: scope.table,
      rowId,
      transitionKey: transitionKeyForStatus(status),
      source: meta.source,
      depth: meta.depth ?? 0,
      names,
    });
    await announceRows(deps, scope.table.id, "update", [rowId], []);
    return;
  }
  await setRowStatus(deps.db, {
    userId: scope.actorId,
    role: scope.role,
    table: scope.table,
    rowId,
    status,
    source: meta.source,
    depth: meta.depth ?? 0,
    names,
  });
  await announceRows(deps, scope.table.id, "update", [rowId], []);
}

/**
 * Native batch persistence for product jobs (import, copy, snapshot).
 * Jobs own their WriteContext events (one import summary, or none — ADR 0008).
 * Interactive transports must use createRows / updateRows / deleteRows.
 */
export async function insertNativeBatch(
  db: Database,
  engine: EngineCatalog,
  context: WriteContext,
  rows: ReadonlyArray<Readonly<Record<string, CellValue>>>,
  kept?: KeptOrder,
): Promise<string[]> {
  return insertRows(db, engine, context, rows, undefined, kept);
}

/**
 * Native batch updates for product jobs. Same contract as insertNativeBatch.
 */
export async function updateNativeBatch(
  db: Database,
  engine: EngineCatalog,
  context: WriteContext,
  updates: ReadonlyArray<{
    rowId: string;
    values: Readonly<Record<string, CellValue>>;
  }>,
): Promise<string[]> {
  return updateRowRecords(db, engine, context, updates);
}
