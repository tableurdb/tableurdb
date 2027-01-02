import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  isSideFieldType,
  AppError,
  buildAddColumn,
  buildConversionOptions,
  buildConversionSwitch,
  buildConversionTempColumn,
  buildCountDuplicates,
  buildCountLocked,
  buildCreateTable,
  buildFileIndex,
  buildCountRowsUpTo,
  buildDropColumn,
  buildDropTable,
  buildDropUniqueIndex,
  buildLockOutWriters,
  checkFilter,
  buildRenameConversionIndex,
  buildRenameOptions,
  buildSetDefault,
  buildUniqueIndex,
  checkReads,
  type ColumnConfig,
  type ColumnDefinition,
  conversionZone,
  deriveColumnName,
  describeColumns,
  type EngineCatalog,
  type FieldType,
  type FormulaRef,
  formulaReading,
  formulaReferences,
  hasPhysicalColumn,
  isConvertible,
  isHomeTable,
  isMetadataConversion,
  isRelationType,
  isStoredAlike,
  isTimeZone,
  isWritableType,
  canBeRequired,
  canBeUnique,
  automationActionSchema,
  automationTriggerSchema,
  filterColumnNames,
  filterGroupSchema,
  automationOptionsRenamed,
  type AutomationParts,
  type DashboardFilter,
  dashboardFiltersSchema,
  type FiltersRead,
  forgetFieldInAutomation,
  forgetInNames,
  forgetInText,
  forgetFieldInDashboard,
  forgetFieldInWidget,
  viewConfigColumns,
  filterNamesGone,
  filterOptionsRenamed,
  fieldStampOf,
  filterRenaming,
  type FilterGroup,
  type OptionRename,
  forgetColumnInConfig,
  formulaOptionsRenamed,
  madeNames,
  nextMainField,
  normalizeViewConfig,
  OPTION_COLORS,
  parseColumnConfig,
  storedDefault,
  withOptionDefault,
  PRIMARY_TYPES,
  rollupFitsTarget,
  parseFormula,
  REMOVED_FIELD,
  newOptionNames,
  renamedOptions,
  type RenamedOptions,
  selectOptionNames,
  storedFilter,
  type ViewConfig,
  viewConfigToRead,
  viewOptionsRenamed,
  ceilingOf,
  MAX_TABLE_FIELDS,
  isListType,
  keptOptionRenamed,
  keptValuesSchema,
  ownValue,
} from "@tableurdb/core";
import { assertNoProgram } from "../auth/instance-roles.js";

export { PRIMARY_TYPES };
import {
  runStatement,
  type Database,
  type Tx,
  type ViewRow,
} from "@tableurdb/db";
import { type BasePlace, workspaceForNewBase } from "./workspaces.js";
import { sql as sqlTag } from "kysely";
import { forgetFieldAccess, rewriteRules } from "./acl.js";
import { runRows, withAudit, type AuditTx } from "./audit-context.js";
import { changeFields, tablesLinkedTo } from "./column-lock.js";
import { heldColumnNames, liveColumn, liveTable } from "./live.js";
import { filesInComments } from "./comment-files.js";
import { columnAttachmentKeys } from "./column-files.js";
import { addSideField } from "../sources/enrich.js";
import {
  assembleEngine,
  columnConfig,
  loadCatalogRows,
  sortColumns,
  type CatalogRows,
  type ColumnRow,
  type TableRow,
} from "./engine.js";
import { rewriteField, tallyConversion } from "./conversion-rows.js";
import { assertButtonReads } from "./button-condition.js";
import { assertSelectionConfig } from "./link-selection.js";
import {
  assertFollowable,
  forgetFollowed,
  keepingStamps,
  settleStamps,
} from "./field-stamps.js";
import { keepRenames } from "./option-renames.js";
import { ReadMoved } from "./over-others.js";
import { postgresCode } from "./pg-error.js";
import { queueSortIndexes } from "./sort-indexes.js";
import { placesMoved } from "./whole-order.js";

function physicalTableName(): string {
  return `t_${randomBytes(16).toString("hex")}`;
}

export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  if ("code" in error && error.code === "23505") {
    return true;
  }
  return "cause" in error ? isUniqueViolation(error.cause) : false;
}

type PlannedColumn = {
  name: string;
  label: string;
  fieldType: FieldType;
  description: string | null;
  requireReason: boolean;
  required: boolean;
  unique: boolean;
  config: ColumnConfig;
};

function assertUniqueLabel(
  existing: readonly { label: string }[],
  label: string,
): void {
  const folded = label.trim().toLowerCase();
  if (existing.some((column) => column.label.trim().toLowerCase() === folded)) {
    throw new AppError("column_already_exists");
  }
}

/** Resolves a column definition into a validated catalog row, without touching the database. */
export function planColumn(
  definition: ColumnDefinition,
  existing: readonly { name: string; label: string }[],
  /** Names no new field takes, those in the trash included. */
  reserved: readonly string[] = [],
): PlannedColumn {
  const label = definition.label ?? definition.name ?? "";
  assertUniqueLabel(existing, label);
  const taken = new Set([
    ...existing.map((column) => column.name),
    ...reserved,
  ]);
  const name = definition.name ?? deriveColumnName(label, taken);
  if (taken.has(name)) {
    throw new AppError("column_already_exists");
  }
  const raw: Record<string, unknown> = { ...(definition.config ?? {}) };
  if (definition.options && raw.options === undefined) {
    raw.options = definition.options.map((option, index) => ({
      name: option,
      color: OPTION_COLORS[index % OPTION_COLORS.length],
    }));
  }
  if (definition.fieldType === "formula") {
    const refs: FormulaRef[] = existing.map((column) => ({
      name: column.name,
      label: column.label,
    }));
    // Catalog responses expose formulaSource beside config.expr; a sync
    // that puts both back into config must not fight the declared source.
    delete raw.formulaSource;
    delete raw.formula;
    if (definition.formulaSource) {
      raw.expr = parseFormula(definition.formulaSource, refs);
    } else if (definition.formula) {
      raw.expr = definition.formula;
    }
    if (!raw.expr) {
      throw new AppError("invalid_formula");
    }
  } else if (definition.formulaSource || definition.formula) {
    throw new AppError("invalid_formula");
  }
  const config = parseColumnConfig(definition.fieldType, raw);
  const unique = definition.unique === true;
  if (unique && !canBeUnique(definition.fieldType)) {
    throw new AppError("invalid_column");
  }
  return {
    name,
    label,
    fieldType: definition.fieldType,
    description: definition.description ?? null,
    requireReason:
      definition.requireReason === true && isWritableType(definition.fieldType),
    required:
      definition.required === true && canBeRequired(definition.fieldType),
    unique,
    config,
  };
}

/**
 * Throws the compile error of a computed column, as the AppError it was
 * (`function_unavailable`, `unknown_column: x`), so the person reads why.
 */
function assertCompiles(
  rows: CatalogRows,
  tableId: string,
  name: string,
): void {
  const engine = assembleEngine(tableId, rows, () => true);
  const described = describeColumns(engine).find(
    (column) => column.name === name,
  );
  if (described?.cause) {
    throw new AppError(described.cause.code, described.cause.detail);
  }
  if (described?.error) {
    throw new Error(described.error);
  }
  assertCheckAllowed(engine, name, described?.kind);
}

/**
 * Refuses a formula marked as a rule of its rows (ADR 0233) that cannot be
 * one: a rule reads true or false, in a table of the instance's own, from
 * what its row stores.
 */
function assertCheckAllowed(
  engine: EngineCatalog,
  name: string,
  kind: string | undefined,
): void {
  const { columns, external } = engine.table;
  if (!columns.find((column) => column.name === name)?.config.check) return;
  if (external || kind !== "boolean" || checkReads(columns, name).outside) {
    throw new AppError("row_check_invalid");
  }
}

/** The rules of a table's rows that stand: each reads true or false, from its row. */
function standingChecks(rows: CatalogRows, tableId: string): Set<string> {
  const engine = assembleEngine(tableId, rows, () => true);
  const { columns, external } = engine.table;
  if (external || !columns.some((column) => column.config.check)) {
    return new Set();
  }
  const described = new Map(
    describeColumns(engine).map((column) => [column.name, column]),
  );
  return new Set(
    columns
      .filter(
        (column) =>
          column.fieldType === "formula" &&
          column.config.check &&
          described.get(column.name)?.kind === "boolean" &&
          !described.get(column.name)?.cause &&
          !described.get(column.name)?.error &&
          !checkReads(columns, column.name).outside,
      )
      .map((column) => column.name),
  );
}

/**
 * Refuses a field's change that would leave a rule of the table's rows
 * unable to be one (ADR 0233): a formula it reads through made to read a
 * link or the day's date, a date it compares made a text. The rule would
 * go on being shown, and hold nothing.
 */
export function assertChecksStand(
  before: CatalogRows,
  after: CatalogRows,
  tableId: string,
  changed: string,
): void {
  const stood = standingChecks(before, tableId);
  if (stood.size === 0) return;
  const stand = standingChecks(after, tableId);
  const broken = ownColumns(before, tableId).filter(
    (column) =>
      column.name !== changed &&
      stood.has(column.name) &&
      !stand.has(column.name),
  );
  if (broken.length > 0) {
    throw new AppError(
      "row_check_in_use",
      broken.map((column) => column.label).join(", "),
    );
  }
}

function withPlanned(
  rows: CatalogRows,
  table: TableRow,
  planned: readonly PlannedColumn[],
  offset: number,
): CatalogRows {
  return {
    ...rows,
    columns: [
      ...rows.columns,
      ...planned.map((column, index) => ({
        id: `planned-${index}`,
        tableId: table.id,
        name: column.name,
        physicalName: column.name,
        externalType: null,
        externalWritable: false,
        externalInsertable: false,
        externalNeverEmpty: false,
        externalSide: false,
        externalControlPlane: false,
        fieldType: column.fieldType,
        requireReason: column.requireReason,
        required: column.required,
        config: column.config,
        label: column.label,
        description: column.description,
        position: offset + index,
        isPrimary: false,
        isUnique: column.unique,
        deletedAt: null,
        deletedBy: null,
        deletedWith: null,
        purgeStartedAt: null,
      })),
    ],
  };
}

function defaultLiteral(
  column: PlannedColumn,
): string | number | boolean | undefined {
  const value = storedDefault(column.fieldType, column.config);
  if (value === undefined) {
    return undefined;
  }
  if (
    column.fieldType === "single_select" &&
    !column.config.options?.some((option) => option.name === value)
  ) {
    throw new AppError("invalid_default");
  }
  return value;
}

export async function insertBase(
  db: Database,
  userId: string,
  input: {
    /** The one its page gave it; refused (`ReadMoved`) where it was taken. */
    id?: string | undefined;
    name: string;
    description?: string;
  } & BasePlace,
  /** In the transaction that makes it: a job notes what it is making. */
  onCreated?: (tx: AuditTx, id: string) => Promise<void>,
): Promise<{ id: string }> {
  return withAudit(db, { userId, source: "web" }, async (tx) => {
    await assertNoProgram(tx, userId);
    const workspaceId = await workspaceForNewBase(tx, userId, input);
    const inserted = await tx
      .insertInto("bases")
      .values({
        ...(input.id ? { id: input.id } : {}),
        name: input.name,
        description: input.description ?? null,
        workspaceId,
      })
      .onConflict((conflict) => conflict.column("id").doNothing())
      .returning("id")
      .executeTakeFirst();
    const id = inserted?.id;
    if (!id) throw new ReadMoved();
    await tx
      .insertInto("attributions")
      .values({
        userId,
        role: "owner",
        scope: "base",
        scopeId: id,
        givenBy: userId,
      })
      .execute();
    await onCreated?.(tx, id);
    return { id };
  });
}

export async function updateBase(
  db: Database,
  userId: string,
  input: { baseId: string; name?: string; description?: string | null },
  source = "web",
): Promise<void> {
  const changes = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined
      ? { description: input.description }
      : {}),
  };
  // Nothing to change: an update that sets nothing is no statement.
  if (Object.keys(changes).length === 0) return;
  await withAudit(db, { userId, source }, async (tx) => {
    await tx
      .updateTable("bases")
      .set(changes)
      .where("id", "=", input.baseId)
      .execute();
  });
}

async function createPhysicalColumns(
  tx: AuditTx,
  table: TableRow,
  planned: readonly PlannedColumn[],
): Promise<void> {
  for (const column of planned) {
    const fallback = defaultLiteral(column);
    if (fallback !== undefined && isWritableType(column.fieldType)) {
      await runRows(
        tx,
        buildSetDefault({
          table: table.physicalName,
          column,
          defaultValue: fallback,
        }),
      );
    }
    if (column.unique) {
      await runRows(
        tx,
        buildUniqueIndex({ table: table.physicalName, column: column.name }),
      );
    }
  }
}

export async function insertTable(
  db: Database,
  userId: string,
  input: {
    baseId: string;
    name: string;
    description?: string;
    /** Its opens are on the trail from its first moment (ADR 0093). */
    trailReads?: boolean;
    columns: readonly ColumnDefinition[];
    /** A copy's links, made once it exists, which its fields may follow. */
    later?: readonly string[];
    /** The first view's name, in the asker's language; English otherwise. */
    viewName?: string;
    /** In the transaction that makes it: a job notes what it is making. */
    onCreated?: (tx: AuditTx, id: string) => Promise<void>;
  },
): Promise<{ id: string }> {
  const planned: PlannedColumn[] = [];
  for (const definition of input.columns) {
    planned.push(planColumn(definition, planned));
  }
  const following = planned.filter((column) => column.config.watch);
  for (const { config } of following) {
    assertFollowable(planned, config.watch, input.later);
  }
  const physicalName = physicalTableName();
  const draftTable: TableRow = {
    id: "planned-table",
    baseId: input.baseId,
    name: input.name,
    storage: "native",
    physicalName,
    description: null,
    position: 0,
    folderId: null,
    createdAt: new Date(),
    deletedAt: null,
    deletedBy: null,
    sourceId: null,
    externalSchema: null,
    externalName: null,
    externalKey: null,
    externalUpdate: false,
    externalInsert: false,
    externalDelete: false,
    externalFormerKey: null,
    externalKeyHeld: null,
    externalSide: null,
    trailReads: false,
    purgeStartedAt: null,
  };
  const rows = withPlanned(
    { tables: [draftTable], columns: [], relations: [], sources: new Map() },
    draftTable,
    planned,
    0,
  );
  for (const column of planned) {
    if (column.fieldType === "formula") {
      assertCompiles(rows, draftTable.id, column.name);
    }
  }
  const primaryIndex = planned.findIndex((column) =>
    PRIMARY_TYPES.has(column.fieldType),
  );
  // A base held in a source creates its tables there (ADR 0090).
  const home = await db
    .selectFrom("bases")
    .select(["homeSourceId", "homeSchema"])
    .where("id", "=", input.baseId)
    .executeTakeFirst();
  if (home?.homeSourceId && home.homeSchema) {
    const { createHostedTable } = await import("../sources/host-table.js");
    try {
      return await createHostedTable(db, userId, {
        baseId: input.baseId,
        name: input.name,
        ...(input.description === undefined
          ? {}
          : { description: input.description }),
        ...(input.viewName === undefined ? {} : { viewName: input.viewName }),
        trailReads: input.trailReads === true,
        fields: planned,
        primaryIndex,
        sourceId: home.homeSourceId,
        schema: home.homeSchema,
        ...(input.onCreated ? { onCreated: input.onCreated } : {}),
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("table_already_exists", { cause: error });
      }
      throw error;
    }
  }
  try {
    return await withAudit(db, { userId, source: "web" }, async (tx) => {
      const counted = await tx
        .selectFrom("dataTables")
        .select(sqlTag<number>`count(*)::int`.as("count"))
        .where("baseId", "=", input.baseId)
        .where("folderId", "is", null)
        .where(liveTable())
        .executeTakeFirst();
      const table = await tx
        .insertInto("dataTables")
        .values({
          baseId: input.baseId,
          name: input.name,
          physicalName,
          description: input.description ?? null,
          trailReads: input.trailReads === true,
          position: counted?.count ?? 0,
          folderId: null,
        })
        .returningAll()
        .executeTakeFirst();
      if (!table) {
        throw new AppError("no_row");
      }
      if (planned.length > 0) {
        await tx
          .insertInto("dataColumns")
          .values(
            planned.map((column, index) => ({
              tableId: table.id,
              name: column.name,
              physicalName: column.name,
              fieldType: column.fieldType,
              requireReason: column.requireReason,
              required: column.required,
              config: column.config,
              label: column.label,
              description: column.description,
              position: index,
              isPrimary: index === primaryIndex,
              isUnique: column.unique,
            })),
          )
          .execute();
      }
      await tx
        .insertInto("views")
        .values({
          tableId: table.id,
          name: input.viewName ?? madeNames().grid,
          viewType: "grid",
          config: {},
          position: 0,
        })
        .execute();
      for (const statement of buildCreateTable({
        table: physicalName,
        columns: planned,
      })) {
        await runRows(tx, statement);
      }
      await createPhysicalColumns(tx, table, planned);
      if (following.length > 0) await settleStamps(tx, table);
      await input.onCreated?.(tx, table.id);
      return { id: table.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("table_already_exists", { cause: error });
    }
    throw error;
  }
}

export async function updateTable(
  db: Database,
  userId: string,
  input: {
    tableId: string;
    name?: string;
    description?: string | null;
    trailReads?: boolean;
  },
  source = "web",
): Promise<void> {
  const changes = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.description !== undefined
      ? { description: input.description }
      : {}),
    ...(input.trailReads !== undefined ? { trailReads: input.trailReads } : {}),
  };
  if (Object.keys(changes).length === 0) return;
  try {
    await withAudit(
      db,
      { userId, tableId: input.tableId, source },
      async (tx) => {
        await tx
          .updateTable("dataTables")
          .set(changes)
          .where("id", "=", input.tableId)
          .execute();
      },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("table_already_exists", { cause: error });
    }
    throw error;
  }
}

/** Reorders tables at the root of the base (not inside a folder). */
export async function reorderTables(
  db: Database,
  userId: string,
  baseId: string,
  order: readonly string[],
): Promise<void> {
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    // Held until the end: two people who move at once do it one after the other.
    const items = await tx
      .selectFrom("dataTables")
      .select(["id", "position"])
      .where("baseId", "=", baseId)
      .where("folderId", "is", null)
      .where(liveTable())
      .orderBy("id")
      .forUpdate()
      .execute();
    for (const { id, position } of placesMoved(items, order)) {
      await tx
        .updateTable("dataTables")
        .set({ position })
        .where("id", "=", id)
        .execute();
    }
  });
}

async function tableRows(
  db: Database,
  tableId: string,
): Promise<{ table: TableRow; rows: CatalogRows }> {
  const rows = await loadCatalogRows(db, [tableId]);
  const table = rows.tables.find((item) => item.id === tableId);
  if (!table) {
    throw new AppError("unknown_table");
  }
  return { table, rows };
}

export function ownColumns(rows: CatalogRows, tableId: string): ColumnRow[] {
  return sortColumns(
    rows.columns.filter((column) => column.tableId === tableId),
  );
}

/**
 * The field that names the rows in place of `column`. Never one kept in
 * TableurDB's database: a client's query, which reads the label, is
 * without it (ADR 0046).
 */
export function nextPrimary(
  own: readonly ColumnRow[],
  column: ColumnRow,
): ColumnRow | undefined {
  return nextMainField(
    own.filter((item) => !item.externalControlPlane),
    column.name,
  );
}

/** Every table keeps a field that names its rows: `column` may leave it. */
export function assertRowsNamed(
  own: readonly ColumnRow[],
  column: ColumnRow,
): void {
  if (column.isPrimary && !nextPrimary(own, column)) {
    throw new AppError("primary_field_needed");
  }
}

async function shiftPositions(
  tx: AuditTx,
  tableId: string,
  from: number,
): Promise<void> {
  await tx
    .updateTable("dataColumns")
    .set((eb) => ({ position: eb("position", "+", 1) }))
    .where("tableId", "=", tableId)
    .where("position", ">=", from)
    .execute();
}

/**
 * Refuses what `addColumn` would of several fields about to be made, all of
 * them asked before the first exists: a name the table or another of them
 * has, a type a client's table cannot hold, more fields than a table takes.
 */
export async function assertColumnsAddable(
  db: Database,
  tableId: string,
  definitions: readonly ColumnDefinition[],
): Promise<void> {
  if (definitions.length === 0) return;
  const { table, rows } = await tableRows(db, tableId);
  const reserved = await heldColumnNames(db, table.id);
  const held: { name: string; label: string }[] = [
    ...ownColumns(rows, table.id),
  ];
  for (const definition of definitions) {
    if (held.length >= MAX_TABLE_FIELDS) {
      throw new AppError("invalid_column_count");
    }
    const planned = planColumn(definition, held, reserved);
    if (
      table.storage === "external" &&
      !isHomeTable(table) &&
      !isSideFieldType(planned.fieldType)
    ) {
      throw new AppError("external_table_schema");
    }
    held.push(planned);
  }
}

type AddedColumn = {
  definition: ColumnDefinition;
  position: number | undefined;
  /** A copy's formula, kept as it was though it no longer reads. */
  asItWas: boolean;
};

/** A field about to be added, checked against its table as it is now. */
async function planAddedColumn(
  db: Database,
  tableId: string,
  { definition, position, asItWas }: AddedColumn,
) {
  const { table, rows } = await tableRows(db, tableId);
  const existing = ownColumns(rows, table.id);
  if (existing.length >= MAX_TABLE_FIELDS) {
    throw new AppError("invalid_column_count");
  }
  const planned = planColumn(
    definition,
    existing,
    await heldColumnNames(db, table.id),
  );
  if (!asItWas) {
    assertButtonReads(
      assembleEngine(table.id, rows, () => true),
      planned.config.button?.when,
    );
  }
  assertFollowable(existing, planned.config.watch);
  if (planned.fieldType === "formula" && (!asItWas || isHomeTable(table))) {
    assertCompiles(
      withPlanned(rows, table, [planned], existing.length),
      table.id,
      planned.name,
    );
  }
  const at =
    position === undefined
      ? existing.length
      : Math.min(position, existing.length);
  return { table, existing, definition, planned, at };
}

export async function addColumn(
  db: Database,
  userId: string,
  tableId: string,
  definition: ColumnDefinition,
  position?: number,
  asItWas = false,
): Promise<{ id: string; name: string }> {
  const context = { userId, tableId, source: "web" };
  const asked = { definition, position, asItWas };
  try {
    const added = await changeFields(db, context, async (tx) => {
      const plan = await planAddedColumn(tx, tableId, asked);
      return storedElsewhere(plan.table, plan.planned)
        ? { elsewhere: plan }
        : { field: await insertColumn(tx, plan) };
    });
    return added.field ?? (await addElsewhere(db, userId, added.elsewhere));
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("column_already_exists", { cause: error });
    }
    throw error;
  }
}

type ColumnToAdd = Awaited<ReturnType<typeof planAddedColumn>>;

/**
 * Whether the field has a column on another server. TableurDB never changes a
 * client's table: on one, a field that stores something lives in the side
 * table (ADR 0032); a formula, a button, or the row's id stores nothing. A
 * table this product created in a schema it owns is the exception: the new
 * column is a column of that table.
 */
function storedElsewhere(table: TableRow, planned: PlannedColumn): boolean {
  return (
    isHomeTable(table) ||
    (table.storage === "external" &&
      planned.fieldType !== "formula" &&
      planned.fieldType !== "button" &&
      planned.fieldType !== "row_id")
  );
}

/**
 * Its column is made there first, and no other change of the table's fields
 * waits for that server: what was planned is checked again with the line held.
 */
async function addElsewhere(
  db: Database,
  userId: string,
  { table, definition, planned, at }: ColumnToAdd,
): Promise<{ id: string; name: string }> {
  const { name, label, fieldType, config, requireReason } = planned;
  const stillAddable = (tx: AuditTx) =>
    assertColumnsAddable(tx, table.id, [{ ...definition, name }]);
  if (isHomeTable(table)) {
    const { addHostedColumn } = await import("../sources/host-table.js");
    return addHostedColumn(db, userId, table, planned, at, stillAddable);
  }
  if (!isSideFieldType(fieldType)) {
    throw new AppError("external_table_schema");
  }
  const description = planned.description ?? null;
  return addSideField(
    db,
    userId,
    table,
    { name, label, description, fieldType, config, requireReason },
    at,
    stillAddable,
  );
}

/** The field's line, and its column in TableurDB's own table. */
async function insertColumn(
  tx: AuditTx,
  { table, existing, planned, at }: ColumnToAdd,
): Promise<{ id: string; name: string }> {
  await shiftPositions(tx, table.id, at);
  const inserted = await tx
    .insertInto("dataColumns")
    .values({
      tableId: table.id,
      name: planned.name,
      physicalName: planned.name,
      fieldType: planned.fieldType,
      requireReason: planned.requireReason,
      required: planned.required,
      config: planned.config as Record<string, unknown>,
      label: planned.label,
      description: planned.description,
      position: at,
      isPrimary:
        !existing.some((column) => column.isPrimary) &&
        PRIMARY_TYPES.has(planned.fieldType),
      isUnique: planned.unique,
    })
    .returning("id")
    .executeTakeFirst();
  const id = inserted?.id;
  if (!id) {
    throw new AppError("no_row");
  }
  if (isWritableType(planned.fieldType)) {
    await runRows(
      tx,
      buildAddColumn({
        table: table.physicalName,
        column: planned,
      }),
    );
    const fallback = defaultLiteral(planned);
    if (fallback !== undefined) {
      await runRows(
        tx,
        buildSetDefault({
          table: table.physicalName,
          column: planned,
          defaultValue: fallback,
        }),
      );
    }
    if (planned.fieldType === "attachment") {
      await runRows(
        tx,
        buildFileIndex({
          table: table.physicalName,
          column: planned.name,
        }),
      );
    }
    if (planned.unique) {
      await runRows(
        tx,
        buildUniqueIndex({
          table: table.physicalName,
          column: planned.name,
        }),
      );
    }
  }
  if (planned.config.watch) await settleStamps(tx, table);
  return { id, name: planned.name };
}

/** Columns in the base that would break if `name` on `tableId` went away. */
export function dependents(
  rows: CatalogRows,
  tableId: string,
  column: ColumnRow,
): ColumnRow[] {
  const relationsInto = new Set(
    rows.relations
      .filter((relation) => relation.toTableId === tableId)
      .map((relation) => relation.fromColumnId),
  );
  return rows.columns.filter((other) => {
    if (other.id === column.id) {
      return false;
    }
    const config = columnConfig(other);
    if (other.tableId === tableId) {
      if (config.expr && formulaReferences(config.expr).includes(column.name))
        return true;
      if (config.relation === column.name) return true;
      if (fieldStampOf({ ...other, config })?.fields.includes(column.name))
        return true;
      if (config.inverseOf === column.id) return false;
    }
    if (other.fieldType === "lookup" || other.fieldType === "rollup") {
      const relationColumn = rows.columns.find(
        (item) =>
          item.tableId === other.tableId && item.name === config.relation,
      );
      if (
        relationColumn &&
        relationsInto.has(relationColumn.id) &&
        config.target === column.name
      ) {
        return true;
      }
    }
    return false;
  });
}

export async function loadBaseRows(
  db: Database,
  baseId: string,
): Promise<CatalogRows> {
  const ids = (
    await db
      .selectFrom("dataTables")
      .select("id")
      .where("baseId", "=", baseId)
      .where(liveTable())
      .execute()
  ).map((row) => row.id);
  return loadCatalogRows(db, ids);
}

/** The same with what is in the trash, which comes back as it was. */
export async function loadBaseRowsKept(
  db: Database,
  baseId: string,
): Promise<CatalogRows> {
  const tables = await db
    .selectFrom("dataTables")
    .selectAll()
    .where("baseId", "=", baseId)
    .execute();
  const within = tables.map((table) => table.id);
  if (within.length === 0) {
    return { tables, columns: [], relations: [], sources: new Map() };
  }
  const [columns, relations] = await Promise.all([
    db
      .selectFrom("dataColumns")
      .selectAll()
      .where("tableId", "in", within)
      .orderBy("position", "asc")
      .execute(),
    db
      .selectFrom("relations as r")
      .innerJoin("dataColumns as c", "c.id", "r.fromColumnId")
      .selectAll("r")
      .where("c.tableId", "in", within)
      .execute(),
  ]);
  return { tables, columns, relations, sources: new Map() };
}

/**
 * What is kept beside a table for a field of options follows a renamed
 * option, as the rows do: a template of new rows, and a change proposed to
 * a row that still waits (it would be written under a name the field no
 * longer takes). A proposal already answered says what was proposed then.
 */
async function renameKeptOptions(
  tx: AuditTx,
  tableId: string,
  name: string,
  renames: readonly OptionRename[],
): Promise<void> {
  if (renames.length === 0) return;
  /** The values with the option's new name, or nothing when none changes. */
  const renamed = (fieldValues: unknown) => {
    const values = keptValuesSchema.safeParse(fieldValues);
    const held = values.success ? ownValue(values.data, name) : undefined;
    if (!values.success || held === undefined) return undefined;
    const next = keptOptionRenamed(held, renames);
    if (JSON.stringify(next) === JSON.stringify(held)) return undefined;
    return { ...values.data, [name]: next };
  };
  const templates = await tx
    .selectFrom("rowTemplates")
    .select(["id", "fieldValues"])
    .where("tableId", "=", tableId)
    .where(sqlTag<boolean>`field_values ? ${name}`)
    .forUpdate()
    .execute();
  for (const { id, fieldValues } of templates) {
    const next = renamed(fieldValues);
    if (!next) continue;
    await tx
      .updateTable("rowTemplates")
      .set({ fieldValues: next })
      .where("id", "=", id)
      .execute();
  }
  const waiting = await tx
    .selectFrom("rowProposals")
    .select(["id", "fieldValues"])
    .where("tableId", "=", tableId)
    .where("decision", "is", null)
    .where(sqlTag<boolean>`field_values ? ${name}`)
    .forUpdate()
    .execute();
  for (const { id, fieldValues } of waiting) {
    const next = renamed(fieldValues);
    if (!next) continue;
    await tx
      .updateTable("rowProposals")
      .set({ fieldValues: next })
      .where("id", "=", id)
      .execute();
  }
}

/**
 * Once a field is deleted for good, every reference views make to it
 * goes, but a condition of a stored filter names `REMOVED_FIELD` in its
 * place: views', webhooks', row rules' (the rows a rule reaches, and
 * those it shows each field on), and those of the fields that read this
 * table through a link (the rows a link offers, those a lookup counts).
 * Every place an automation of the base names it does too: its trigger,
 * its conditions, the fields it writes, the texts it fills, and a script
 * that may read it (`forgetFieldInAutomation`). So does every widget and
 * filter of a dashboard, and every formula or field that read it: a field in
 * use is not deleted, a link is with the table it leads to. Removed, a
 * condition would keep fewer rows out; under its old name, which no field takes
 * again (ADR 0281), nothing would say why it holds on none. A webhook that waits for a change of the field and
 * a button's address name `REMOVED_FIELD` too. The states of the table's
 * circuit let one field less change, and its steps wait for one less.
 */
export async function forgetColumn(
  tx: AuditTx,
  tableId: string,
  name: string,
): Promise<void> {
  // One at a time in a base: each goes through its automations, then its
  // dashboards, and two would wait for one another.
  const base = tx
    .selectFrom("bases as b")
    .innerJoin("dataTables as t", "t.baseId", "b.id")
    .select("b.id")
    .where("t.id", "=", tableId);
  await base.forNoKeyUpdate("b").execute();
  const namedElsewhere = await tx
    .selectFrom("dataColumns as c")
    .innerJoin("dataTables as t", "t.id", "c.tableId")
    .select("c.id")
    .where("t.baseId", "=", base)
    .where("t.id", "<>", tableId)
    .where("t.deletedAt", "is", null)
    .where("c.deletedAt", "is", null)
    .where("c.name", "=", name)
    .limit(1)
    .executeTakeFirst();
  await rewriteSettings(tx, tableId, name, {
    view: (config) => forgetColumnInConfig(config, name),
    filter: (filter) => filterRenaming(filter, name, REMOVED_FIELD),
    automation: (parts) =>
      forgetFieldInAutomation(
        parts,
        tableId,
        name,
        namedElsewhere !== undefined,
      ),
  });
  await forgetFieldInReaders(tx, tableId, name);
  await forgetFieldInWebhooks(tx, tableId, name);
  await forgetFieldInDashboards(tx, tableId, name);
  await sqlTag`select tableurdb_forget_status_field(${tableId}::uuid, ${name})`.execute(
    tx,
  );
  await forgetFieldAccess(tx, tableId, (field) => field === name);
  await tx
    .updateTable("rowTemplates")
    .set({ fieldValues: sqlTag`field_values - ${name}::text` })
    .where("tableId", "=", tableId)
    .where(sqlTag<boolean>`field_values ? ${name}`)
    .execute();
  // A change proposed to that field (ADR 0237) goes with it, answered or
  // not: a field made later under its name would take the value up. A
  // proposal left with no field says nothing more.
  await tx
    .updateTable("rowProposals")
    .set({ fieldValues: sqlTag`field_values - ${name}::text` })
    .where("tableId", "=", tableId)
    .where(sqlTag<boolean>`field_values ? ${name}`)
    .execute();
  await tx
    .deleteFrom("rowProposals")
    .where("tableId", "=", tableId)
    .where(sqlTag<boolean>`field_values = '{}'::jsonb`)
    .execute();
}

/** The same for what a webhook of the table waits for a change of. */
async function forgetFieldInWebhooks(
  tx: AuditTx,
  tableId: string,
  name: string,
): Promise<void> {
  const hooks = await tx
    .selectFrom("webhooks")
    .select(["id", "watchColumns"])
    .where("tableId", "=", tableId)
    .where(sqlTag<boolean>`watch_columns ? ${name}`)
    .execute();
  for (const hook of hooks) {
    // Never fewer: a webhook that names no field follows every one.
    await tx
      .updateTable("webhooks")
      .set({
        watchColumns: forgetInNames(hook.watchColumns ?? [], name),
      })
      .where("id", "=", hook.id)
      .execute();
  }
}

/**
 * The same for the table's formulas, the addresses of its buttons, its fields
 * read through a link, and those that read this table through one.
 */
async function forgetFieldInReaders(
  tx: AuditTx,
  tableId: string,
  name: string,
): Promise<void> {
  const links = await tx
    .selectFrom("relations as r")
    .innerJoin("dataColumns as c", "c.id", "r.fromColumnId")
    .select(["c.tableId", "c.name"])
    .where("r.toTableId", "=", tableId)
    .execute();
  const readers = await tx
    .selectFrom("dataColumns")
    .select(["id", "tableId", "fieldType", "config"])
    .where("tableId", "in", [tableId, ...links.map((link) => link.tableId)])
    .where("fieldType", "in", ["formula", "lookup", "rollup", "button"])
    .execute();
  for (const reader of readers) {
    const { button, expr, relation, target } = columnConfig(reader);
    const own = reader.tableId === tableId;
    const through = links.some(
      (link) => link.tableId === reader.tableId && link.name === relation,
    );
    const url = own && button?.url ? forgetInText(button.url, name) : undefined;
    const marked = {
      ...(own && relation === name ? { relation: REMOVED_FIELD } : {}),
      ...(through && target === name ? { target: REMOVED_FIELD } : {}),
      ...(own && expr && formulaReferences(expr).includes(name)
        ? { expr: formulaReading(expr, name, REMOVED_FIELD) }
        : {}),
      ...(url !== button?.url ? { button: { ...button, url } } : {}),
    };
    if (Object.keys(marked).length === 0) continue;
    await tx
      .updateTable("dataColumns")
      .set({ config: { ...reader.config, ...marked } })
      .where("id", "=", reader.id)
      .execute();
  }
}

/** The same for the dashboards of the base: their widgets, their filters. */
async function forgetFieldInDashboards(
  tx: AuditTx,
  tableId: string,
  name: string,
): Promise<void> {
  // Held until the end: the whole list is written back, and filters saved
  // meanwhile would be lost under it.
  const boards = await tx
    .selectFrom("dashboards as d")
    .innerJoin("dataTables as t", "t.baseId", "d.baseId")
    .select(["d.id", "d.filters"])
    .where("t.id", "=", tableId)
    .orderBy("d.id")
    .forUpdate("d")
    .execute();
  if (boards.length === 0) return;
  for (const board of boards) {
    const stored = dashboardFiltersSchema.safeParse(board.filters);
    const filters =
      stored.success && forgetFieldInDashboard(stored.data, tableId, name);
    if (!filters) continue;
    await tx
      .updateTable("dashboards")
      .set({ filters })
      .where("id", "=", board.id)
      .execute();
  }
  const widgets = await tx
    .selectFrom("dashboardWidgets")
    .select(["id", "config"])
    .where(
      "dashboardId",
      "in",
      boards.map((board) => board.id),
    )
    .execute();
  for (const widget of widgets) {
    const config = forgetFieldInWidget(widget.config, tableId, name);
    if (!config) continue;
    await tx
      .updateTable("dashboardWidgets")
      .set({ config })
      .where("id", "=", widget.id)
      .execute();
  }
}

/**
 * Whether something of the base reads a field by its name, and would be
 * left asking what the field no longer answers were its type to change: a
 * formula, a lookup or a rollup, a view's filter, order or layout, a
 * webhook, a rule of rows or of fields, an automation, a template of rows,
 * a change that waits, a dashboard. How a view shows it (its place, its
 * width) reads nothing of it. What gives the table's rows out of the base,
 * a view's link or a webhook that sends its values, reads every field: it
 * was made of what they held then (ADR 0198). `rows` is the base's live
 * catalog (`loadBaseRows`): a field in the trash counts as read.
 */
export async function fieldIsRead(
  tx: AuditTx,
  rows: CatalogRows,
  table: { id: string; baseId: string },
  name: string,
): Promise<boolean> {
  const column = ownColumns(rows, table.id).find((item) => item.name === name);
  if (!column || dependents(rows, table.id, column).length > 0) return true;
  // Each setting is handed back as it is, so that nothing is written.
  const found = { read: false };
  await rewriteSettings(tx, table.id, name, {
    view: (config) => {
      found.read ||= viewConfigColumns(config).includes(name);
      return config;
    },
    filter: (filter) => {
      found.read = true;
      return filter;
    },
    automation: (parts) => {
      found.read ||= forgetFieldInAutomation(parts, table.id, name) !== null;
      return null;
    },
  });
  if (found.read) return true;
  for (const kept of ["rowTemplates", "rowProposals"] as const) {
    const held = await tx
      .selectFrom(kept)
      .select("id")
      .where("tableId", "=", table.id)
      .where(sqlTag<boolean>`field_values ? ${name}`)
      .limit(1)
      .executeTakeFirst();
    if (held) return true;
  }
  const opened = await tx
    .selectFrom("delegatedAccesses as a")
    .innerJoin("views as v", "v.id", "a.viewId")
    .select("a.id")
    .where("v.tableId", "=", table.id)
    .where("a.kind", "in", ["link", "feed"])
    .where("a.revokedAt", "is", null)
    .where((eb) =>
      eb.or([eb("a.endsAt", "is", null), eb("a.endsAt", ">", new Date())]),
    )
    .limit(1)
    .executeTakeFirst();
  const sent = await tx
    .selectFrom("webhooks")
    .select("id")
    .where("tableId", "=", table.id)
    .where("includeValues", "=", true)
    .limit(1)
    .executeTakeFirst();
  if (opened || sent) return true;
  const drawn = await tx
    .selectFrom("dashboards as d")
    .leftJoin("dashboardWidgets as w", "w.dashboardId", "d.id")
    .select(["d.filters", "w.config"])
    .where("d.baseId", "=", table.baseId)
    .execute();
  // A widget names its table and its fields in one object, or beside each
  // other: any that holds the name is taken for one that reads it.
  return drawn.some((board) =>
    JSON.stringify([board.filters, board.config]).includes(
      JSON.stringify(name),
    ),
  );
}

/**
 * Once options of a field are renamed, every setting that names one names
 * it as the rows now do (`option-renames.ts`): those of the field, and those
 * of the fields of other tables that show it through a link.
 */
async function followRenamedOptions(
  tx: AuditTx,
  tableId: string,
  name: string,
  renamed: RenamedOptions,
): Promise<void> {
  const fields = await fieldsShowing(tx, { tableId, name });
  const boards = await filtersReadBeside(tx, tableId, fields);
  for (const field of fields) {
    await renameFormulaOptions(tx, field, renamed);
    await rewriteSettings(tx, field.tableId, field.name, {
      view: (config) => viewOptionsRenamed(config, field.name, renamed),
      filter: (filter) => filterOptionsRenamed(filter, field.name, renamed),
      automation: (parts) =>
        automationOptionsRenamed(
          parts,
          field.tableId,
          field.name,
          renamed,
          boards,
        ),
    });
  }
}

/** The filters of a base's dashboards, by dashboard. */
export async function dashboardFiltersOf(
  db: Database | AuditTx,
  baseId: string,
): Promise<ReadonlyMap<string, DashboardFilter[]>> {
  const boards = await db
    .selectFrom("dashboards")
    .select(["id", "filters"])
    .where("baseId", "=", baseId)
    .execute();
  return new Map(
    boards.map(({ id, filters }) => [
      id,
      dashboardFiltersSchema.safeParse(filters).data ?? [],
    ]),
  );
}

/**
 * What the filters of the dashboards of a table's base stand on, as the
 * options of these fields are renamed.
 */
export async function filtersReadBeside(
  tx: Database | AuditTx,
  tableId: string,
  renamed: readonly FieldPlace[],
): Promise<FiltersRead> {
  const { baseId } = await tx
    .selectFrom("dataTables")
    .select("baseId")
    .where("id", "=", tableId)
    .executeTakeFirstOrThrow();
  const boards = await dashboardFiltersOf(tx, baseId);
  const columns =
    boards.size > 0
      ? await tx
          .selectFrom("dataColumns as c")
          .innerJoin("dataTables as t", "t.id", "c.tableId")
          .select(["c.tableId", "c.name", "c.fieldType", "c.config"])
          .where("t.baseId", "=", baseId)
          .where("c.fieldType", "in", ["single_select", "multi_select"])
          .execute()
      : [];
  return {
    filtersOf: (dashboardId) => boards.get(dashboardId) ?? [],
    optionsOf: ({ tableId: of, column }) => {
      const list = columns.find(
        (item) => item.tableId === of && item.name === column,
      );
      return list && selectOptionNames(columnConfig(list));
    },
    follows: ({ tableId: of, column }) =>
      renamed.some((field) => field.tableId === of && field.name === column),
  };
}

/** The formulas of the table that compare the field to one of its options. */
async function renameFormulaOptions(
  tx: AuditTx,
  field: { tableId: string; name: string },
  renamed: RenamedOptions,
): Promise<void> {
  const formulas = await tx
    .selectFrom("dataColumns")
    .select(["id", "fieldType", "config"])
    .where("tableId", "=", field.tableId)
    .where("fieldType", "=", "formula")
    .execute();
  for (const formula of formulas) {
    const config = columnConfig(formula);
    if (!config.expr) continue;
    const expr = formulaOptionsRenamed(config.expr, field.name, renamed);
    if (isDeepStrictEqual(expr, config.expr)) continue;
    await tx
      .updateTable("dataColumns")
      .set({ config: { ...config, expr } as Record<string, unknown> })
      .where("id", "=", formula.id)
      .execute();
  }
}

/** A field, by its table and its name. */
export type FieldPlace = { tableId: string; name: string };

/** A field, and those of other tables that show its values through links. */
export async function fieldsShowing(
  tx: Database | AuditTx,
  first: FieldPlace,
): Promise<FieldPlace[]> {
  const fields = [first];
  // The list grows as it is read: a field shown through a link may be shown
  // through another in its turn, or come back to one already seen.
  for (const field of fields) {
    for (const shown of await shownThroughLinks(tx, field)) {
      const seen = fields.some(
        (known) => known.tableId === shown.tableId && known.name === shown.name,
      );
      if (!seen) fields.push(shown);
    }
  }
  return fields;
}

/** The lookups that show the values of a field through a link to its table. */
async function shownThroughLinks(
  tx: Database | AuditTx,
  field: FieldPlace,
): Promise<FieldPlace[]> {
  const lookups = await tx
    .selectFrom("relations as r")
    .innerJoin("dataColumns as link", "link.id", "r.fromColumnId")
    .innerJoin("dataColumns as c", "c.tableId", "link.tableId")
    .select(["c.tableId", "c.name"])
    .where("r.toTableId", "=", field.tableId)
    .where("c.fieldType", "=", "lookup")
    .where(sqlTag<boolean>`c.config ->> 'relation' = link.name`)
    .where(sqlTag<boolean>`c.config ->> 'target' = ${field.name}`)
    .execute();
  return lookups;
}

/** What keeps a filter over a table's rows, a view apart. */
export type FilterKeeper = { kind: "webhook" | "field" | "rule"; id: string };

/** How the settings that name a field are written again, each told whose it is. */
export type SettingsRewrite = {
  view: (config: ViewConfig, view: ViewRow) => ViewConfig;
  filter: (filter: FilterGroup, keeper: FilterKeeper) => FilterGroup;
  automation: (
    parts: AutomationParts,
    automation: { id: string; name: string; createdBy: string | null },
  ) => Pick<AutomationParts, "trigger" | "actions"> | null;
};

/**
 * Those of the settings read that `again` changes, held until the end and read
 * once more: what someone saved there in between is written again too, where
 * it was put back to what it had been. None is held where none changes, as
 * when they are only read.
 */
async function heldToRewrite<Row extends { id: string }>(
  read: readonly Row[],
  again: (row: Row) => unknown,
  hold: (ids: string[]) => Promise<Row[]>,
): Promise<Row[]> {
  const ids = read.filter((row) => again(row)).map((row) => row.id);
  return ids.length > 0 ? hold(ids) : [];
}

/**
 * Writes again each setting of the base that names the field `name` of a
 * table and that `rewrite` changes: its views, its webhooks, its row rules,
 * the filters of the fields that read the table through a link, the
 * conditions of its buttons, and the automations of the base. A `rewrite`
 * that hands each back as it is writes nothing, and has read them all.
 */
export async function rewriteSettings(
  tx: AuditTx,
  tableId: string,
  name: string,
  rewrite: SettingsRewrite,
): Promise<void> {
  const refiltered = (
    stored: unknown,
    keeper: FilterKeeper,
  ): FilterGroup | undefined => {
    const parsed = filterGroupSchema.safeParse(stored);
    if (!parsed.success || !filterColumnNames(parsed.data).includes(name)) {
      return undefined;
    }
    const next = rewrite.filter(parsed.data, keeper);
    return isDeepStrictEqual(next, parsed.data) ? undefined : next;
  };
  const views = tx
    .selectFrom("views")
    .selectAll()
    .where("tableId", "=", tableId);
  const viewAgain = (view: ViewRow): ViewConfig | undefined => {
    const config = normalizeViewConfig(view.config, view.viewType);
    const next = rewrite.view(config, view);
    return isDeepStrictEqual(next, config) ? undefined : next;
  };
  for (const view of await heldToRewrite(
    await views.execute(),
    viewAgain,
    (ids) => views.where("id", "in", ids).orderBy("id").forUpdate().execute(),
  )) {
    const next = viewAgain(view);
    if (!next) continue;
    await tx
      .updateTable("views")
      .set({ config: next as Record<string, unknown> })
      .where("id", "=", view.id)
      .execute();
  }
  const hooks = tx
    .selectFrom("webhooks")
    .select(["id", "filter"])
    .where("tableId", "=", tableId)
    .where("filter", "is not", null);
  const hookAgain = (hook: { id: string; filter: unknown }) =>
    refiltered(hook.filter, { kind: "webhook", id: hook.id });
  for (const hook of await heldToRewrite(
    await hooks.execute(),
    hookAgain,
    (ids) => hooks.where("id", "in", ids).orderBy("id").forUpdate().execute(),
  )) {
    const filter = hookAgain(hook);
    if (!filter) continue;
    await tx
      .updateTable("webhooks")
      .set({ filter: filter as unknown as Record<string, unknown> })
      .where("id", "=", hook.id)
      .execute();
  }
  // A link field that offers this table's rows keeps the filter that
  // chooses them, and a field that reads them through a link the filter
  // that chooses those it counts.
  const links = await tx
    .selectFrom("relations as r")
    .innerJoin("dataColumns as c", "c.id", "r.fromColumnId")
    .select(["c.id", "c.tableId", "c.name", "c.config"])
    .where("r.toTableId", "=", tableId)
    .execute();
  const through = links.length
    ? await tx
        .selectFrom("dataColumns")
        .select(["id", "tableId", "config"])
        .where("tableId", "in", [...new Set(links.map((link) => link.tableId))])
        .execute()
    : [];
  const linkIds = new Set(links.map((link) => link.id));
  for (const column of through) {
    const config = column.config ?? {};
    const selection = config.selectFrom;
    const offered =
      linkIds.has(column.id) &&
      typeof selection === "object" &&
      selection !== null &&
      "filter" in selection
        ? refiltered(selection.filter, { kind: "field", id: column.id })
        : undefined;
    const counted =
      typeof config.relation === "string" &&
      links.some(
        (link) =>
          link.tableId === column.tableId && link.name === config.relation,
      )
        ? refiltered(config.filter, { kind: "field", id: column.id })
        : undefined;
    if (!offered && !counted) continue;
    await tx
      .updateTable("dataColumns")
      .set({
        config: {
          ...config,
          ...(offered ? { selectFrom: { filter: offered } } : {}),
          ...(counted ? { filter: counted } : {}),
        },
      })
      .where("id", "=", column.id)
      .execute();
  }
  const buttons = await tx
    .selectFrom("dataColumns")
    .select(["id", "fieldType", "config"])
    .where("tableId", "=", tableId)
    .where("fieldType", "=", "button")
    .execute();
  for (const column of buttons) {
    const { button } = columnConfig(column);
    const when = refiltered(button?.when, { kind: "field", id: column.id });
    if (!when) continue;
    await tx
      .updateTable("dataColumns")
      .set({ config: { ...column.config, button: { ...button, when } } })
      .where("id", "=", column.id)
      .execute();
  }
  const automations = tx
    .selectFrom("automations as a")
    .innerJoin("dataTables as t", "t.id", "a.tableId")
    .innerJoin("dataTables as purged", "purged.baseId", "t.baseId")
    .select(["a.id", "a.name", "a.tableId", "a.trigger", "a.actions"])
    .select("a.createdBy")
    .where("purged.id", "=", tableId);
  type Listed = Awaited<ReturnType<typeof automations.execute>>[number];
  const automationAgain = (automation: Listed) => {
    const trigger = automationTriggerSchema.safeParse(automation.trigger);
    const actions = z
      .array(automationActionSchema)
      .safeParse(automation.actions);
    if (!trigger.success || !actions.success) return null;
    return rewrite.automation(
      {
        tableId: automation.tableId,
        trigger: trigger.data,
        actions: actions.data,
      },
      automation,
    );
  };
  for (const automation of await heldToRewrite(
    await automations.execute(),
    automationAgain,
    (ids) =>
      automations
        .where("a.id", "in", ids)
        .orderBy("a.id")
        .forUpdate("a")
        .execute(),
  )) {
    const next = automationAgain(automation);
    if (!next) continue;
    // Its date moves with what it does: an editor opened on what it was
    // would put back the field that is gone (ADR 0311).
    await tx
      .updateTable("automations")
      .set({
        trigger: next.trigger,
        actions: [...next.actions],
        updatedAt: new Date(),
      })
      .where("id", "=", automation.id)
      .execute();
  }
  await rewriteRules(tx, tableId, (stored, id) =>
    refiltered(stored, { kind: "rule", id }),
  );
}

/**
 * The files a field of files names that no other field of its table does,
 * those in the trash included, nor any comment: a field copied with its values
 * names the files of the field it was copied from, and a file goes only once
 * nothing holds it (ADR 0136).
 */
async function filesOfFieldAlone(
  db: Database,
  table: Pick<TableRow, "id" | "physicalName" | "storage">,
  columnId: string,
  name: string,
): Promise<string[]> {
  const own = await columnAttachmentKeys(db, table.physicalName, [name]);
  const others = await db
    .selectFrom("dataColumns")
    .select("name")
    .where("tableId", "=", table.id)
    .where("fieldType", "=", "attachment")
    .where("id", "<>", columnId)
    .execute();
  if (own.length === 0) return own;
  const held = new Set([
    ...(await columnAttachmentKeys(
      db,
      table.physicalName,
      others.map((other) => other.name),
    )),
    ...(await filesInComments(db, table)),
  ]);
  return own.filter((key) => !held.has(key));
}

/**
 * Drops a field in the trash for good: its storage, the other side of a
 * two-way link, and every reference views make to it. Attachment cells
 * are read first so their files, those no other field names, can be
 * deleted afterwards.
 */
export async function purgeColumn(
  db: Database,
  userId: string,
  columnId: string,
): Promise<{ attachmentKeys: string[] }> {
  const column = await db
    .selectFrom("dataColumns")
    .selectAll()
    .where("id", "=", columnId)
    .where("deletedAt", "is not", null)
    .executeTakeFirst();
  if (!column) {
    throw new AppError("no_row");
  }
  const table = await db
    .selectFrom("dataTables")
    .selectAll()
    .where("id", "=", column.tableId)
    .executeTakeFirst();
  if (!table) {
    throw new AppError("no_row");
  }
  const relation = await db
    .selectFrom("relations")
    .selectAll()
    .where("fromColumnId", "=", column.id)
    .executeTakeFirst();
  const config = columnConfig(column);
  const inverse =
    relation?.inverseColumnId && !config.inverseOf
      ? await db
          .selectFrom("dataColumns")
          .selectAll()
          .where("id", "=", relation.inverseColumnId)
          .executeTakeFirst()
      : undefined;
  const attachmentKeys =
    column.fieldType === "attachment" && table.storage === "native"
      ? await filesOfFieldAlone(db, table, column.id, column.name)
      : [];
  // A client's table has no column of TableurDB to drop: forgetting the
  // field is all a purge does there.
  const native = table.storage === "native";
  await changeFields(
    db,
    {
      userId,
      tableId: table.id,
      source: "trash",
      too: await tablesLinkedTo(db, table.id),
    },
    async (tx) => {
      if (relation && !config.inverseOf) {
        if (relation.junctionName) {
          await runRows(tx, buildDropTable(relation.junctionName));
        } else if (column.fieldType === "relation_one_to_many" && native) {
          await runRows(
            tx,
            buildDropColumn({ table: table.physicalName, column: column.name }),
          );
        }
        if (inverse) {
          await tx
            .deleteFrom("dataColumns")
            .where("id", "=", inverse.id)
            .execute();
          await forgetColumn(tx, inverse.tableId, inverse.name);
        }
      } else if (relation && config.inverseOf) {
        await tx
          .updateTable("relations")
          .set({ inverseColumnId: null })
          .where("fromColumnId", "=", config.inverseOf)
          .execute();
      } else if (hasPhysicalColumn(column.fieldType) && native) {
        await runRows(
          tx,
          buildDropColumn({ table: table.physicalName, column: column.name }),
        );
      }
      await tx.deleteFrom("dataColumns").where("id", "=", column.id).execute();
      await forgetColumn(tx, table.id, column.name);
      if (config.watch) await settleStamps(tx, table);
      if (native) await forgetFollowed(tx, table, column.name);
    },
  );
  return { attachmentKeys };
}

export async function setPrimaryColumn(
  db: Database,
  userId: string,
  tableId: string,
  name: string,
): Promise<void> {
  await changeFields(db, { userId, tableId, source: "web" }, async (tx) => {
    if (await conversionRunning(tx, tableId)) {
      throw new AppError("table_converting");
    }
    const column = await tx
      .selectFrom("dataColumns")
      .selectAll()
      .where("tableId", "=", tableId)
      .where("name", "=", name)
      .where(liveColumn())
      .executeTakeFirst();
    if (!column) {
      throw new AppError("unknown_column", name);
    }
    if (!PRIMARY_TYPES.has(column.fieldType)) {
      throw new AppError("invalid_column");
    }
    // A row's label is read in the client's query, which a field kept in
    // TableurDB's database is not in (ADR 0046).
    if (column.externalControlPlane) {
      throw new AppError("control_plane_formula", column.label);
    }
    await tx
      .updateTable("dataColumns")
      .set({ isPrimary: false })
      .where("tableId", "=", tableId)
      .execute();
    await tx
      .updateTable("dataColumns")
      .set({ isPrimary: true })
      .where("id", "=", column.id)
      .execute();
  });
}

export type ColumnUpdate = {
  name: string;
  label?: string;
  description?: string | null;
  requireReason?: boolean;
  required?: boolean;
  unique?: boolean;
  fieldType?: FieldType;
  config?: Record<string, unknown>;
  formulaSource?: string;
  reason?: string;
  optionRenames?: readonly OptionRename[];
  /** Where a day and an instant meet: the zone of the person converting. */
  timeZone?: string;
  /**
   * False for someone who does not read the field on every row: a list's
   * options are then named, never taken from values they would tell.
   */
  readsWhole?: boolean;
  /**
   * False for someone who does not write the field on every row: options
   * they merge let no stored filter keep more rows.
   */
  writesWhole?: boolean;
  /** They were not told of a button's condition (`conditionUntold`). */
  conditionUntold?: boolean;
};

/** Past this many rows a conversion runs in the background, by batches. */
const CONVERSION_JOB_ROWS = 20_000;
/** The most values a preview reads: past them, it says what it saw. */
const PREVIEW_VALUES = 100_000;
const MAX_OPTIONS = ceilingOf("conversion.options_added");

/** The options a list field takes from the values it is converted from. */
async function conversionOptions(
  db: Database | Tx,
  table: TableRow,
  column: ColumnRow,
  fieldType: FieldType,
  limit: number = MAX_OPTIONS,
): Promise<string[]> {
  const result = await runStatement(
    db,
    buildConversionOptions({
      table: table.physicalName,
      column: column.name,
      from: column.fieldType,
      to: fieldType,
      limit,
    }),
  );
  return result.flatMap((row) =>
    typeof row.value === "string" ? [row.value] : [],
  );
}

/**
 * The options a field's values would make if it became a list, for the
 * person to trim before anything changes. A field of more values than a
 * list holds options gives none: no part of them is the one to keep.
 */
export async function proposedOptions(
  db: Database,
  table: TableRow,
  name: string,
  fieldType: "single_select" | "multi_select",
): Promise<{ names: string[]; tooMany: boolean }> {
  const rows = await loadBaseRows(db, table.baseId);
  const column = ownColumns(rows, table.id).find((item) => item.name === name);
  if (!column) throw new AppError("unknown_column", name);
  if (!isConvertible(column.fieldType, fieldType)) {
    throw new AppError("invalid_conversion");
  }
  const names = await conversionOptions(
    db,
    table,
    column,
    fieldType,
    MAX_OPTIONS + 1,
  );
  return names.length > MAX_OPTIONS
    ? { names: [], tooMany: true }
    : { names, tooMany: false };
}

/** The settings of the type a field is converted to, its options settled. */
async function convertedConfig(
  db: Database | Tx,
  table: TableRow,
  column: ColumnRow,
  fieldType: FieldType,
  raw: Record<string, unknown>,
  readsWhole = true,
): Promise<ColumnConfig> {
  const next = { ...raw };
  if (isListType(fieldType) && next.options === undefined) {
    const fromCurrent = columnConfig(column).options ?? [];
    if (fromCurrent.length === 0 && !readsWhole) {
      throw new AppError("access_denied");
    }
    const names =
      fromCurrent.length > 0
        ? []
        : await conversionOptions(db, table, column, fieldType);
    next.options =
      fromCurrent.length > 0
        ? fromCurrent
        : (names.length > 0 ? names : ["Option 1"]).map((name, index) => ({
            name,
            color: OPTION_COLORS[index % OPTION_COLORS.length],
          }));
  }
  return parseColumnConfig(fieldType, next);
}

/** A conversion of this kind waits for no one: it refuses a zone it cannot use. */
function assertConversionZone(
  from: FieldType,
  to: FieldType,
  timeZone: string | undefined,
): void {
  if (timeZone !== undefined && !isTimeZone(timeZone)) {
    throw new AppError("invalid_time_zone");
  }
  if (timeZone === undefined && conversionZone(from, to) === "required") {
    throw new AppError("conversion_needs_time_zone");
  }
}

/** Whether a job is converting one of this table's fields, or waits to. */
export async function conversionRunning(
  db: Database,
  tableId: string,
  except?: string,
): Promise<boolean> {
  let query = db
    .selectFrom("jobs")
    .select("id")
    .where("kind", "=", "convert_column")
    .where("tableId", "=", tableId)
    .where("status", "in", ["queued", "running"]);
  if (except) query = query.where("id", "!=", except);
  return (await query.executeTakeFirst()) !== undefined;
}

/** Whether a conversion of this table is long enough for the background. */
async function isLongConversion(
  db: Database,
  table: TableRow,
  from: FieldType,
  to: FieldType,
): Promise<boolean> {
  if (from === to || isMetadataConversion(from, to)) return false;
  if (!hasPhysicalColumn(from) || !isWritableType(to)) return false;
  const [row] = await runStatement(
    db,
    buildCountRowsUpTo(table.physicalName, CONVERSION_JOB_ROWS + 1),
  );
  return Number(row?.count ?? 0) > CONVERSION_JOB_ROWS;
}

/**
 * The change of a field as a background job would run it, its options
 * settled, when it is long enough for one; undefined otherwise.
 */
export async function planLongConversion(
  db: Database,
  table: TableRow,
  input: ColumnUpdate,
): Promise<ColumnUpdate | undefined> {
  if (input.fieldType === undefined || table.storage === "external") {
    return undefined;
  }
  const column = await db
    .selectFrom("dataColumns")
    .select("fieldType")
    .where("tableId", "=", table.id)
    .where("name", "=", input.name)
    .where(liveColumn())
    .executeTakeFirst();
  if (
    !column ||
    !isConvertible(column.fieldType, input.fieldType) ||
    !(await isLongConversion(db, table, column.fieldType, input.fieldType))
  ) {
    return undefined;
  }
  await planColumnUpdate(db, table, input);
  return input;
}

/**
 * The fields a field's formula may name. The field itself comes last: a label
 * it shares means the other field.
 */
export function formulaRefs(own: readonly ColumnRow[], column: ColumnRow) {
  return [...own.filter((item) => item.id !== column.id), column].map(
    (item) => ({ name: item.name, label: item.label }),
  );
}

/**
 * A button's settings with the condition it had, where whoever sends them was
 * not told of it: sent without one, they would take it off unseen.
 */
function keepingCondition(
  config: ColumnConfig,
  current: ColumnConfig,
  untold = false,
): ColumnConfig {
  const when = current.button?.when;
  if (!untold || !config.button || config.button.when || !when) return config;
  return { ...config, button: { ...config.button, when } };
}

/**
 * The settings a change asks of a field: those it gives, else those the field
 * has, and what one that is worked out keeps where nothing is said of it.
 */
function settingsAsked(
  own: readonly ColumnRow[],
  column: ColumnRow,
  input: Pick<ColumnUpdate, "fieldType" | "config" | "formulaSource">,
): Record<string, unknown> {
  const fieldType = input.fieldType ?? column.fieldType;
  const current = columnConfig(column);
  const raw: Record<string, unknown> =
    input.config !== undefined
      ? { ...input.config }
      : fieldType === column.fieldType
        ? { ...current }
        : {};
  if (fieldType === "formula") {
    // Drop keys a round-trip of the catalog may put in config: only the
    // AST is stored, and top-level formulaSource is the authority when set.
    delete raw.formulaSource;
    delete raw.formula;
    if (input.formulaSource) {
      raw.expr = parseFormula(input.formulaSource, formulaRefs(own, column));
    } else if (raw.expr === undefined) {
      raw.expr = current.expr;
    }
  }
  if (fieldType === "lookup" || fieldType === "rollup") {
    raw.relation ??= current.relation;
    raw.target ??= current.target;
    if (fieldType === "rollup") raw.fn ??= current.fn;
  }
  if (isRelationType(fieldType) && current.inverseOf) {
    raw.inverseOf = current.inverseOf;
  }
  // One that becomes a list takes its options from the values its rows hold.
  if (
    isListType(fieldType) &&
    fieldType === column.fieldType &&
    raw.options === undefined
  ) {
    raw.options =
      (current.options ?? []).length > 0 ? current.options : FIRST_OPTIONS;
  }
  return raw;
}

/** The options of a list that is given none. */
const FIRST_OPTIONS = [{ name: "Option 1", color: OPTION_COLORS[0] }];

/**
 * A field as a change would leave it, before any row is read: a list whose
 * options are to come from the rows has no default among them yet.
 */
export function columnAsAsked(
  own: readonly ColumnRow[],
  column: ColumnRow,
  input: ColumnUpdate,
): ColumnRow {
  const fieldType = input.fieldType ?? column.fieldType;
  const { defaultValue, ...raw } = settingsAsked(own, column, input);
  const settled = parseColumnConfig(fieldType, {
    ...raw,
    ...(isListType(fieldType) && raw.options === undefined
      ? { options: FIRST_OPTIONS }
      : defaultValue !== undefined && { defaultValue }),
  });
  return {
    ...column,
    fieldType,
    required: input.required ?? column.required,
    isUnique: input.unique ?? column.isUnique,
    config:
      fieldType === "single_select"
        ? withOptionDefault(
            settled,
            columnConfig(column).defaultValue,
            input.optionRenames,
          )
        : settled,
  };
}

/** What a change of a field was checked to be, ready to apply. */
export type ColumnPlan = {
  column: ColumnRow;
  own: ColumnRow[];
  /** Its new name, when it takes one. */
  label: string | undefined;
  fieldType: FieldType;
  converting: boolean;
  config: ColumnConfig;
  unique: boolean;
  renames: readonly OptionRename[];
  /** What was asked of the settings: options left out come from the values. */
  asked: Record<string, unknown>;
};

/**
 * Checks a change of a field against the catalog and the rows, and settles
 * what it will write. Changes nothing. `job` is the conversion running this
 * change, which does not stand in its own way.
 */
export async function planColumnUpdate(
  db: Database,
  table: TableRow,
  input: ColumnUpdate,
  job?: string,
): Promise<ColumnPlan> {
  const rows = await loadBaseRows(db, table.baseId);
  const own = ownColumns(rows, table.id);
  const column = own.find((item) => item.name === input.name);
  if (!column) {
    throw new AppError("unknown_column", input.name);
  }
  if (input.label !== undefined) {
    assertUniqueLabel(
      own.filter((item) => item.id !== column.id),
      input.label,
    );
  }
  // Its fields stay as they are until a running conversion has switched.
  if (await conversionRunning(db, table.id, job)) {
    throw new AppError("table_converting");
  }
  const fieldType = input.fieldType ?? column.fieldType;
  const converting = fieldType !== column.fieldType;
  // A client's column keeps the type and constraints its database gives.
  if (
    table.storage === "external" &&
    column.externalType !== null &&
    (converting || input.unique !== undefined)
  ) {
    throw new AppError("external_table_schema");
  }
  if (converting) {
    const metadataOnly = isMetadataConversion(column.fieldType, fieldType);
    if (!metadataOnly && !isConvertible(column.fieldType, fieldType)) {
      throw new AppError("invalid_conversion");
    }
    assertConversionZone(column.fieldType, fieldType, input.timeZone);
    if (!PRIMARY_TYPES.has(fieldType)) assertRowsNamed(own, column);
  }
  const current = columnConfig(column);
  const raw = settingsAsked(own, column, input);
  const renames = input.optionRenames ?? [];
  // Its rows are in the client's database, and keep the name they hold.
  if (table.storage === "external" && renames.length > 0) {
    throw new AppError("external_option_kept");
  }
  const settled = converting
    ? await convertedConfig(db, table, column, fieldType, raw, input.readsWhole)
    : parseColumnConfig(fieldType, raw);
  const config = keepingCondition(
    fieldType === "single_select"
      ? withOptionDefault(settled, current.defaultValue, renames)
      : settled,
    current,
    input.conditionUntold,
  );
  // One kept as it is may name a field since deleted: its label still changes.
  assertFollowable(own, config.watch, current.watch);
  if (!isDeepStrictEqual(config.button?.when, current.button?.when)) {
    assertButtonReads(
      assembleEngine(table.id, rows, () => true),
      config.button?.when,
    );
  }
  // A selection names a shared view of the linked table, or a filter on it.
  if (isRelationType(fieldType) && config.selectFrom) {
    const engine = assembleEngine(table.id, rows, () => true);
    const relation = engine.table.columns.find(
      (item) => item.name === column.name,
    )?.relation;
    const target = relation
      ? engine.tables.get(relation.targetTableId)
      : undefined;
    if (!target) throw new AppError("invalid_relation");
    await assertSelectionConfig(
      db,
      { ...engine, table: target },
      config.selectFrom,
    );
  }
  const unique =
    input.unique ??
    (converting ? column.isUnique && canBeUnique(fieldType) : column.isUnique);
  if (unique && !canBeUnique(fieldType)) {
    throw new AppError("invalid_column");
  }
  // A rollup's function must suit its target, as when it was added.
  if (fieldType === "rollup" && config.fn && config.relation && config.target) {
    const engine = assembleEngine(table.id, rows, () => true);
    const relation = engine.table.columns.find(
      (item) => item.name === config.relation,
    )?.relation;
    const target = relation
      ? engine.tables
          .get(relation.targetTableId)
          ?.columns.find((item) => item.name === config.target)
      : undefined;
    if (target && !rollupFitsTarget(config.fn, target.fieldType)) {
      throw new AppError("invalid_formula");
    }
  }
  const trial: CatalogRows = {
    ...rows,
    columns: rows.columns.map((item) =>
      item.id === column.id ? { ...item, fieldType, config: config } : item,
    ),
  };
  // One left as it is may no longer read: its label still changes.
  if (
    (fieldType === "formula" ||
      fieldType === "lookup" ||
      fieldType === "rollup") &&
    (converting || !isDeepStrictEqual(config, current))
  ) {
    assertCompiles(trial, table.id, column.name);
  }
  assertChecksStand(rows, trial, table.id, column.name);
  if (
    converting &&
    hasPhysicalColumn(column.fieldType) &&
    !isMetadataConversion(column.fieldType, fieldType)
  ) {
    const locked = buildCountLocked(table.physicalName);
    const lockedCount = Number((await runStatement(db, locked))[0]?.count ?? 0);
    if (lockedCount > 0) {
      throw new AppError("row_locked");
    }
  }
  if (unique && !column.isUnique) {
    const duplicates = buildCountDuplicates({
      table: table.physicalName,
      column: column.name,
    });
    const count = Number((await runStatement(db, duplicates))[0]?.count ?? 0);
    if (count > 0) {
      throw new AppError("duplicate_values");
    }
  }
  const names = new Set((config.options ?? []).map((option) => option.name));
  for (const rename of renames) {
    if (!names.has(rename.to)) {
      throw new AppError("invalid_option");
    }
  }
  return {
    column,
    own,
    label: input.label,
    fieldType,
    converting,
    config,
    unique,
    renames,
    asked: raw,
  };
}

/**
 * Holds a field until the end, its settings still those the change was worked
 * out from, or refuses (`ReadMoved`): an option added meanwhile would be lost.
 */
async function holdColumn(tx: AuditTx, read: ColumnRow): Promise<void> {
  const now = await tx
    .selectFrom("dataColumns")
    .select(["fieldType", "config", "isUnique", "required"])
    .where("id", "=", read.id)
    .where(liveColumn())
    .forUpdate()
    .executeTakeFirst();
  const { fieldType, config, isUnique, required } = read;
  if (!isDeepStrictEqual(now, { fieldType, config, isUnique, required })) {
    throw new ReadMoved();
  }
}

/**
 * Plans a change with the table's line held, and writes it. `filled`: a job
 * has already written the converted values beside the field, and this is its
 * switch.
 */
export async function applyColumnUpdate(
  db: Database,
  userId: string,
  table: TableRow,
  input: ColumnUpdate,
  planned: (tx: AuditTx) => Promise<ColumnPlan>,
  source = "web",
  filled = false,
): Promise<void> {
  await changeFields(
    db,
    {
      userId,
      tableId: table.id,
      reason: input.reason ?? null,
      source,
      // A renamed option is named in the fields that read it from there too.
      too: input.optionRenames?.length
        ? await tablesLinkedTo(db, table.id)
        : [],
    },
    async (tx) => {
      const plan = await planned(tx);
      const { column, own, fieldType, converting, unique, renames } = plan;
      let { config } = plan;
      const { watch } = columnConfig(column);
      // The switch waits briefly for the table, and is tried again: a long
      // wait here would hold every reader behind it.
      if (filled) await sqlTag`set local lock_timeout = '3s'`.execute(tx);
      await holdColumn(tx, column);
      const rewrites =
        converting &&
        hasPhysicalColumn(column.fieldType) &&
        isWritableType(fieldType) &&
        !isMetadataConversion(column.fieldType, fieldType);
      // No write lands between the values read here and the new type, nor
      // under a name its option is losing (`holdFields`).
      if ((rewrites && !filled) || newOptionNames(renames).size > 0) {
        await runRows(tx, buildLockOutWriters(table.physicalName));
      }
      if (column.isUnique && (!unique || converting)) {
        await runRows(
          tx,
          buildDropUniqueIndex({
            table: table.physicalName,
            column: column.name,
          }),
        );
      }
      // Under the names the rows hold now, before they are read for a type.
      if (isListType(column.fieldType)) {
        const renamed = buildRenameOptions({
          table: table.physicalName,
          column: column.name,
          multiple: column.fieldType === "multi_select",
          renames,
        });
        if (renamed) await keepingStamps(tx, () => runRows(tx, renamed));
      }
      if (rewrites && filled) {
        for (const statement of buildConversionSwitch({
          table: table.physicalName,
          column: column.name,
        }))
          await runRows(tx, statement);
      } else if (rewrites) {
        config = await convertedConfig(
          tx,
          table,
          column,
          fieldType,
          plan.asked,
        );
        if (fieldType === "single_select") {
          config = withOptionDefault(
            config,
            columnConfig(column).defaultValue,
            renames,
          );
        }
        const beside = !isStoredAlike(column.fieldType, fieldType);
        if (beside) {
          await runRows(
            tx,
            buildConversionTempColumn({
              table: table.physicalName,
              column: column.name,
              to: fieldType,
            }),
          );
        }
        await rewriteField(
          tx,
          {
            table: table.physicalName,
            column: column.name,
            from: column.fieldType,
            to: fieldType,
            config,
            timeZone: input.timeZone,
          },
          beside,
        );
        if (beside) {
          for (const statement of buildConversionSwitch({
            table: table.physicalName,
            column: column.name,
          }))
            await runRows(tx, statement);
        }
      }
      // The rows of a client's table are not held here: nothing to alter.
      if (
        table.storage !== "external" &&
        isWritableType(fieldType) &&
        hasPhysicalColumn(column.fieldType)
      ) {
        const fallback = storedDefault(fieldType, config);
        await runRows(
          tx,
          buildSetDefault({
            table: table.physicalName,
            column: { name: column.name, fieldType },
            defaultValue: fallback ?? null,
          }),
        );
      }
      if (unique && (!column.isUnique || converting)) {
        await runRows(
          tx,
          filled
            ? buildRenameConversionIndex({
                table: table.physicalName,
                column: column.name,
              })
            : buildUniqueIndex({
                table: table.physicalName,
                column: column.name,
              }),
        );
      }
      await tx
        .updateTable("dataColumns")
        .set({
          fieldType,
          config: config as Record<string, unknown>,
          isUnique: unique,
          ...(plan.label !== undefined ? { label: plan.label } : {}),
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
          ...(input.requireReason !== undefined
            ? {
                requireReason: input.requireReason && isWritableType(fieldType),
              }
            : {}),
          // A client's table says itself what it requires; a type that
          // cannot be required drops the rule.
          required:
            (input.required ?? column.required) &&
            canBeRequired(fieldType) &&
            table.sourceId === null,
        })
        .where("id", "=", column.id)
        .execute();
      const refollowed = !isDeepStrictEqual(config.watch, watch);
      if (refollowed) await settleStamps(tx, table);
      if (isListType(column.fieldType)) {
        // As asked, not as planned: a job's rows come under these already.
        const asked = input.optionRenames ?? [];
        await renameKeptOptions(tx, table.id, column.name, asked);
        const before = selectOptionNames(columnConfig(column));
        const after = selectOptionNames(config);
        const renamed = renamedOptions(
          before,
          after,
          asked,
          input.writesWhole ?? true,
        );
        if (renamed) {
          await followRenamedOptions(tx, table.id, column.name, renamed);
        }
        await keepRenames(tx, column.id, asked, { before, after });
      }
      if (column.isPrimary && !PRIMARY_TYPES.has(fieldType)) {
        await tx
          .updateTable("dataColumns")
          .set({ isPrimary: false })
          .where("id", "=", column.id)
          .execute();
        const next = nextPrimary(own, column);
        if (next) {
          await tx
            .updateTable("dataColumns")
            .set({ isPrimary: true })
            .where("id", "=", next.id)
            .execute();
        }
      }
      // A converted field's column is a new one, without the index its
      // views were sorted by, as is the one that keeps the last change of
      // chosen fields; and a choice no longer sorts by its value.
      if (converting || refollowed) await queueSortIndexes(tx, table.id);
    },
  );
}

/**
 * Changes a field from what it is now, and refuses where somebody else changed
 * it in between (`overOthers`).
 */
export async function updateColumn(
  db: Database,
  userId: string,
  table: TableRow,
  input: ColumnUpdate,
  source = "web",
): Promise<void> {
  try {
    const plan = (tx: AuditTx) => planColumnUpdate(tx, table, input);
    await applyColumnUpdate(db, userId, table, input, plan, source);
  } catch (error) {
    // Past the pool's limit for a statement: the table is left as it was.
    if (input.fieldType !== undefined && postgresCode(error) === "57014") {
      throw new AppError("conversion_too_large", { cause: error });
    }
    throw error;
  }
}

/** What stops working once a field has its new type. */
function brokenByConversion(
  rows: CatalogRows,
  table: TableRow,
  column: ColumnRow,
  fieldType: FieldType,
  config: ColumnConfig,
  views: ReadonlyArray<{
    id: string;
    name: string;
    viewType: string;
    config: unknown;
  }>,
  canRead: (tableId: string) => boolean,
): {
  views: Array<{ id: string; name: string }>;
  fields: Array<{ tableId: string; name: string; label: string }>;
  /** Fields that stop too, in tables the person asking may not read. */
  fieldsElsewhere: number;
} {
  const after: CatalogRows = {
    ...rows,
    columns: rows.columns.map((item) =>
      item.id === column.id ? { ...item, fieldType, config } : item,
    ),
  };
  const fields: Array<{ tableId: string; name: string; label: string }> = [];
  let fieldsElsewhere = 0;
  const computed = rows.columns.filter(
    (item) =>
      item.fieldType === "formula" ||
      item.fieldType === "lookup" ||
      item.fieldType === "rollup",
  );
  for (const tableId of new Set(computed.map((item) => item.tableId))) {
    const failing = (catalog: CatalogRows) =>
      new Set(
        describeColumns(assembleEngine(tableId, catalog, () => true))
          .filter((item) => item.error)
          .map((item) => item.name),
      );
    const before = failing(rows);
    const now = failing(after);
    for (const item of computed) {
      if (
        item.tableId === tableId &&
        now.has(item.name) &&
        !before.has(item.name)
      ) {
        // Named only to who may read its table; counted for anyone else.
        if (canRead(tableId)) {
          fields.push({ tableId, name: item.name, label: item.label });
        } else {
          fieldsElsewhere += 1;
        }
      }
    }
  }
  const engine = assembleEngine(table.id, after, () => true);
  const known = new Set(engine.table.columns.map((item) => item.name));
  const broken = views.filter((view) => {
    const config = viewConfigToRead(
      normalizeViewConfig(view.config, view.viewType as never),
      known,
    );
    // One that no longer reads, or names a field in the trash, stops now
    // already: the conversion is not what stops it.
    if (config.unreadable?.filter !== undefined) return false;
    const filter = storedFilter(config);
    if (!filter || filterNamesGone(filter, known)) return false;
    try {
      // As a read checks a stored filter: a value it no longer takes stops it.
      checkFilter(engine, filter, "values");
      return false;
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === "invalid_filter" || error.code === "not_comparable")
      ) {
        return true;
      }
      throw error;
    }
  });
  return {
    views: broken.map((view) => ({ id: view.id, name: view.name })),
    fields,
    fieldsElsewhere,
  };
}

/**
 * What a conversion would do, before anything changes: the values it
 * keeps, empties and writes differently, a few examples, the zone it reads
 * days in, what stops working, and whether it runs in the background.
 */
export async function previewConversion(
  db: Database,
  table: TableRow,
  name: string,
  fieldType: FieldType,
  asked: {
    config?: Record<string, unknown>;
    timeZone?: string;
    /**
     * Who asks: another person's own views and unread tables stay unnamed,
     * and the values of a field they do not read on every row are counted,
     * not shown.
     */
    viewer: {
      userId: string;
      canRead: (tableId: string) => boolean;
      readsWhole: boolean;
    };
  },
): Promise<{
  total: number;
  lost: number;
  rewritten: number;
  /** Counted on the first values only: the table holds more. */
  sampled: boolean;
  samples: Array<{ before: unknown; after: unknown }>;
  timeZone: string | null;
  background: boolean;
  views: Array<{ id: string; name: string }>;
  fields: Array<{ tableId: string; name: string; label: string }>;
  fieldsElsewhere: number;
}> {
  const rows = await loadBaseRows(db, table.baseId);
  const own = ownColumns(rows, table.id);
  const column = own.find((item) => item.name === name);
  if (!column) {
    throw new AppError("unknown_column", name);
  }
  const metadata = isMetadataConversion(column.fieldType, fieldType);
  if (!metadata && !isConvertible(column.fieldType, fieldType)) {
    throw new AppError("invalid_conversion");
  }
  assertConversionZone(column.fieldType, fieldType, asked.timeZone);
  if (!PRIMARY_TYPES.has(fieldType)) assertRowsNamed(own, column);
  const config = await convertedConfig(
    db,
    table,
    column,
    fieldType,
    asked.config ?? {},
    asked.viewer.readsWhole,
  );
  const views = await db
    .selectFrom("views")
    .select(["id", "name", "viewType", "config"])
    .where("tableId", "=", table.id)
    .where((eb) =>
      eb.or([
        eb("ownerId", "is", null),
        eb("ownerId", "=", asked.viewer.userId),
      ]),
    )
    .execute();
  const broken = brokenByConversion(
    rows,
    table,
    column,
    fieldType,
    config,
    views,
    asked.viewer.canRead,
  );
  // A field with a zone of its own reads its days there.
  const ownZone = (config as { date?: { timeZone?: string } }).date?.timeZone;
  const zone =
    conversionZone(column.fieldType, fieldType) === "none"
      ? null
      : (ownZone ?? asked.timeZone ?? null);
  if (metadata) {
    return {
      total: 0,
      lost: 0,
      rewritten: 0,
      sampled: false,
      samples: [],
      timeZone: null,
      background: false,
      ...broken,
    };
  }
  const counted = await tallyConversion(
    db,
    {
      table: table.physicalName,
      column: column.name,
      from: column.fieldType,
      to: fieldType,
      config,
      timeZone: asked.timeZone,
    },
    PREVIEW_VALUES,
  );
  return {
    ...counted,
    samples: asked.viewer.readsWhole ? counted.samples : [],
    timeZone: zone,
    background: await isLongConversion(db, table, column.fieldType, fieldType),
    ...broken,
  };
}
