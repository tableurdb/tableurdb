/**
 * What the catalog's procedures share with each other, with the public
 * API, and with shares: how a table's fields read from outside, and where
 * a failed announcement is logged.
 */
import {
  AppError,
  type ColumnConfig,
  isComputedType,
  describeColumns,
  type EngineCatalog,
  fieldsSeenWhole,
  type FieldType,
  formatFormula,
  formFields,
  heldIn,
  instantDigitsOf,
  linkColumnConfig,
  readerColumnConfig,
  sameDocument,
  selectOptionNames,
  statesIn,
  isListType,
  type ViewConfig,
  isRowKey,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type Reader, readerEngine } from "../data/acl.js";
import {
  columnConfig,
  type ColumnRow,
  lookupCatalog,
  sortColumns,
  type CatalogLookup,
  type CatalogRows,
} from "../data/engine.js";
import { assertAsOpened } from "../data/over-others.js";
import {
  columnAsAsked,
  type ColumnUpdate,
  ownColumns,
} from "../data/schema-ops.js";
import type { Context } from "./context.js";
import { loadBindings } from "../auth/access.js";
import { logFault } from "../http.js";

/** Someone with the roles they hold, which no key of theirs narrows. */
export const standing = async (ctx: Context, user: { id: string }) => ({
  userId: user.id,
  bindings: await loadBindings(ctx.db, user.id),
});

/**
 * What a read says of a table's fields: each in error where the table cannot
 * be read at all, which takes no other table of the list with it.
 */
function describedFields(
  engine: EngineCatalog,
): ReturnType<typeof describeColumns> {
  try {
    return describeColumns(engine);
  } catch (cause) {
    if (!(cause instanceof AppError)) throw cause;
    return engine.table.columns.map(({ name }) => ({
      name,
      kind: "text",
      error: cause.message,
    }));
  }
}

/**
 * A field's settings as the reader of its table's engine is told them: the
 * rules of its table and those of the one it reads through a link decide what
 * they may say.
 */
function settingsTold(engine: EngineCatalog) {
  const byId = new Map(engine.table.columns.map((c) => [c.id, c]));
  const byName = new Map(engine.table.columns.map((c) => [c.name, c]));
  const access = engine.access;
  return (id: string, stored: ColumnConfig): ColumnConfig => {
    const linked =
      byId.get(id)?.relation?.targetTableId ??
      (stored.relation === undefined
        ? undefined
        : byName.get(stored.relation)?.relation?.targetTableId);
    return readerColumnConfig(stored, {
      hidden: (name) => access?.hidden(engine.table.id, name) ?? false,
      linkedHidden: (name) =>
        linked !== undefined &&
        (!engine.readable(linked) || (access?.hidden(linked, name) ?? false)),
      seenWhole: (names) => fieldsSeenWhole(engine, names),
    });
  };
}

/**
 * Refuses settings worked out from others than those the field has (ADR
 * 0311), both as whoever saves them is told them: what is kept from them is
 * not said to have changed.
 */
export async function assertFieldAsOpened(
  db: Database,
  reader: Reader,
  table: { id: string },
  change: ColumnUpdate,
  opened: { fieldType: FieldType; config: Record<string, unknown> } | undefined,
): Promise<void> {
  if (!opened) return;
  const { engine, rows } = await readerEngine(db, table.id, reader);
  const own = ownColumns(rows, table.id);
  const column = own.find((item) => item.name === change.name);
  // A name the table does not have is said by the change itself.
  if (!column) return;
  const told = settingsTold(engine);
  const settings = (item: ColumnRow) => ({
    fieldType: item.fieldType,
    config: told(item.id, columnConfig(item)),
  });
  const now = settings(column);
  if (sameDocument(now, opened)) return;
  let asked: unknown;
  try {
    asked = settings(columnAsAsked(own, column, change));
  } catch (error) {
    // What the field as it now is cannot take is not what it has.
    if (!(error instanceof AppError)) throw error;
  }
  assertAsOpened(now, opened, asked);
}

/** Public shape of a table's columns, with the kind each one reads as. */
export function publicColumns(
  engine: EngineCatalog,
  rows: CatalogRows,
  lookup: CatalogLookup = lookupCatalog(rows),
) {
  const kinds = new Map(
    describedFields(engine).map((column) => [column.name, column]),
  );
  const access = engine.access;
  // A field the reader may not see is left out, as if it did not exist.
  const own = sortColumns(
    (lookup.columnsOf.get(engine.table.id) ?? []).filter(
      (column) => !access?.hidden(engine.table.id, column.name),
    ),
  );
  const engineById = new Map(engine.table.columns.map((c) => [c.id, c]));
  const engineByName = new Map(engine.table.columns.map((c) => [c.name, c]));
  const told = settingsTold(engine);
  const refs = own.map((column) => ({
    name: column.name,
    label: column.label,
  }));
  const tableRow = lookup.tables.get(engine.table.id);
  // Nothing is written in a copy (ADR 0034), nor where rows have no key to
  // be named by.
  const { external } = engine.table;
  const unwritten = external?.synced === true || external?.key.length === 0;
  /**
   * A client's inverse link writes the other table's foreign key: it takes
   * changes when that table takes edits and its key may be written.
   */
  const inverseWritable = (name: string): boolean => {
    const relation = engineByName.get(name)?.relation;
    if (
      relation?.direction !== "inverse" ||
      relation.kind !== "one_to_many" ||
      !relation.fkColumn
    ) {
      return false;
    }
    const target = lookup.tables.get(relation.targetTableId);
    const key = lookup.columnsOf
      .get(relation.targetTableId)
      ?.find((item) => item.physicalName === relation.fkColumn);
    return Boolean(
      target?.externalUpdate &&
      target.externalKey?.length &&
      key?.externalWritable &&
      !target.externalKey.includes(key.physicalName) &&
      !engine.tables.get(relation.targetTableId)?.external?.synced,
    );
  };
  return own.map((column) => {
    const stored = columnConfig(column);
    const described = kinds.get(column.name);
    const relation = lookup.relations.get(column.id);
    const engineColumn = engineById.get(column.id);
    const config = told(column.id, stored);
    return {
      id: column.id,
      name: column.name,
      label: column.label,
      description: column.description,
      fieldType: column.fieldType,
      position: column.position,
      isPrimary: column.isPrimary,
      isUnique: column.isUnique,
      requireReason: column.requireReason,
      required: column.required,
      /**
       * `read` when a field rule lets the reader see but not change it, or
       * when a client's column takes no writes: a type TableurDB cannot
       * write back exactly, a right the source's account lacks, or the key
       * that its row goes by, which a row is given when it is added alone.
       */
      access:
        access?.readOnly(engine.table.id, column.name) ||
        (unwritten && !isComputedType(column.fieldType)) ||
        (engine.table.storage === "external" &&
          !isComputedType(column.fieldType) &&
          !column.externalSide &&
          !inverseWritable(column.name) &&
          (!column.externalWritable ||
            !tableRow?.externalUpdate ||
            (engineColumn !== undefined &&
              isRowKey(engine.table, engineColumn))))
          ? ("read" as const)
          : ("write" as const),
      /** A field TableurDB added to a client's table (ADR 0032). */
      side: column.externalSide,
      /**
       * Enrichment without a side schema: values in the control plane
       * (ADR 0046). Sort and group are refused; filters are limited.
       */
      controlPlane:
        engineByName.get(column.name)?.physical?.controlPlane === true,
      /**
       * A client's column a new row may fill: its type is written back
       * exactly. Native fields follow `access`.
       */
      insertable:
        engine.table.storage === "external"
          ? !unwritten &&
            column.externalInsertable &&
            !access?.readOnly(engine.table.id, column.name)
          : !access?.readOnly(engine.table.id, column.name),
      config,
      /** The decimals of a second its column keeps, past the usual six. */
      instantDigits: instantDigitsOf(
        engineByName.get(column.name)?.physical,
        external?.dialect,
      ),
      kind: described?.kind ?? "text",
      elem: described?.elem ?? null,
      error: described?.error ?? null,
      /** What the client's engine computes differently (ADR 0005). */
      limits: described?.limits ?? [],
      /** A lookup's or a rollup's durations: the format to show them in. */
      duration: described?.duration ?? null,
      /** A lookup's or a rollup's numbers: its target's format, to show them in. */
      numberFormat: described?.numberFormat ?? null,
      /** A lookup's or a rollup's dates: its target's format, to show them in. */
      dateFormat: described?.dateFormat ?? null,
      /** What its values stand for, when they are keys: whose, the page names. */
      holds: engineColumn ? (heldIn(engine, engineColumn)?.keys ?? null) : null,
      noGroup: described?.noGroup === true,
      noCompare: described?.noCompare === true,
      /** A button acts under a condition that reads what is kept from them. */
      conditionUntold:
        stored.button?.when !== undefined && config.button?.when === undefined,
      formulaSource: config.expr ? formatFormula(config.expr, refs) : null,
      relation: relation
        ? {
            kind: relation.kind,
            targetTableId: relation.toTableId,
            direction: engineColumn?.relation?.direction ?? "forward",
            inverseColumnId: relation.inverseColumnId,
          }
        : null,
      /** Pre-v2 fields, kept until every client reads `config`. */
      formula: config.expr ?? null,
      options: isListType(column.fieldType) ? selectOptionNames(config) : null,
      /**
       * The states its values are keys of: its rows', for the screens that
       * read no circuit, or those a lookup brings from another table.
       */
      states: engineColumn
        ? (statesIn(engine, engineColumn) ??
          (column.fieldType === "row_state" ? [] : null))
        : null,
      computed:
        (column.fieldType === "lookup" || column.fieldType === "rollup") &&
        config.relation !== undefined
          ? {
              relation: config.relation ?? "",
              target: config.target ?? "",
              fn: config.fn ?? null,
            }
          : null,
    };
  });
}

/**
 * The fields a public link shows, in the order given, as anyone who opens
 * it reads them: how their values are drawn, and nothing of what they
 * compute from. A field's description is for who works in its table: only a
 * form says it, beside a question it gives no description of its own.
 */
export function linkColumns(
  engine: EngineCatalog,
  rows: CatalogRows,
  fields: readonly string[],
  form: ViewConfig["form"] | null = null,
) {
  const described = new Set(
    formFields(form?.fields).flatMap((field) =>
      field.description ? [field.column] : [],
    ),
  );
  const byName = new Map(
    publicColumns(engine, rows).map((column) => [column.name, column]),
  );
  return fields.flatMap((name) => {
    const column = byName.get(name);
    return column
      ? [
          {
            ...column,
            description:
              form && !described.has(name) ? column.description : null,
            config: linkColumnConfig(column.config),
            formulaSource: null,
            formula: null,
            computed: null,
            conditionUntold: false,
            // Another table's circuit is not told: its states go by their
            // keys, and never by the word a shipped one had before its owner
            // gave it another.
            states: column.fieldType === "row_state" ? column.states : null,
          },
        ]
      : [];
  });
}

export function logPublish(ctx: Context): (error: unknown) => void {
  return (error) => {
    logFault(ctx.req, error, "realtime publish failed");
  };
}
