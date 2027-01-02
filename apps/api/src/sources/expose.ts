/**
 * Exposing tables of a source in a base (ADR 0006): the administrator picks
 * them; nothing is exposed by default. Their rows stay in the client's
 * database. The catalog records each table, its columns under their own
 * names, and its foreign keys as links, both ways, between exposed tables.
 */
import {
  cutTo,
  AppError,
  columnLabelSchema,
  deriveColumnName,
  isHomeTable,
  madeNames,
  OPTION_COLORS,
  PRIMARY_TYPES,
  type FieldType,
  leastPageColumns,
} from "@tableurdb/core";
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { shownByKey } from "../data/acl.js";
import { withAudit, type AuditTx } from "../data/audit-context.js";
import { changeFields, lockColumnPositions } from "../data/column-lock.js";
import type { CatalogRows, TableRow } from "../data/engine.js";
import { formerColumnNames, returningColumnNames } from "../data/live.js";
import { uniqueLabel } from "../data/relations.js";
import {
  fieldIsRead,
  forgetColumn,
  isUniqueViolation,
  loadBaseRows,
} from "../data/schema-ops.js";
import { followedField } from "./follow-field.js";
import { followKey } from "./follow-key.js";
import type { KeyHeld } from "./kept-rows.js";
import { namedSourceTables, type SourceDeps } from "./sources.js";
import { refreshCopy } from "./sync.js";
import type { SourceTable, TableName } from "./types.js";

type ExposeInput = {
  sourceId: string;
  baseId: string;
  tables: ReadonlyArray<{ schema: string; name: string }>;
};

/** The columns an Oracle query gives at the most (ORA-01792). */
const ORACLE_COLUMNS = 1_000;

const keyOf = (table: { schema: string; name: string }) =>
  `${table.schema}\u0000${table.name}`;

/** A free name in the base: `invoices`, else `invoices (2)`, … */
function freeName(wanted: string, taken: Set<string>): string {
  let name = wanted;
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix += 1) {
    name = `${wanted} (${String(suffix)})`;
  }
  taken.add(name.toLowerCase());
  return name;
}

/**
 * How a client's number shows: an integer without decimals, a key without
 * thousands separators (invoice 1001, not 1 001), and a `numeric(14,2)`
 * with its two decimals.
 */
function numberConfig(type: string, isKey: boolean): Record<string, unknown> {
  // `numeric(14,2)`, `decimal(14,2) unsigned`; `integer`, `int(11)`,
  // `bigint unsigned`, `tinyint(4)` (MySQL and MariaDB spell them so).
  const scale =
    /^(?:numeric|decimal)\(\s*\d+\s*,\s*(\d+)\s*\)(?:\s+unsigned)?(?:\s+zerofill)?$/i.exec(
      type,
    );
  const integer =
    /^(?:tinyint|smallint|mediumint|int|integer|bigint)(?:\(\d+\))?(?:\s+unsigned)?(?:\s+zerofill)?$/i.test(
      type,
    );
  const precision = scale
    ? Math.min(Number(scale[1]), 8)
    : integer
      ? 0
      : undefined;
  const number = {
    ...(precision === undefined ? {} : { precision }),
    ...(isKey ? { thousands: false } : {}),
  };
  return Object.keys(number).length > 0 ? { number } : {};
}

/** Column names that usually name a row: a name, a label, a code. */
const NAMING =
  /^(name|nom|label|libelle|libellé|title|titre|designation|désignation|code|ref|reference|référence|sku|number|numero|numéro)$|_(name|nom|label|libelle|title|titre|code|ref)$/i;

/**
 * The column whose value names a row in links: a column of text named
 * like a name or a code (always filled first), or named after the table
 * (`city` in `cities`); else the key, an order number, rather than a note
 * left blank in most rows or a status shared by thousands; else any text;
 * else the first column a primary field may be.
 */
function primaryColumn(
  table: SourceTable,
  links: ReadonlyMap<string, string>,
): SourceTable["columns"][number] | undefined {
  const own = table.columns.filter(
    (column) => !links.has(column.name) && !column.field.readOnly,
  );
  const texts = own.filter(
    (column) =>
      !table.primaryKey.includes(column.name) &&
      (column.field.fieldType === "text" ||
        column.field.fieldType === "long_text"),
  );
  const short = texts.filter((column) => column.field.fieldType === "text");
  // `city` in `cities`, `country` in `countries`: the row's own name.
  const stem = table.name.toLowerCase().replace(/(ies|es|s)$/, "");
  const ownName = (name: string) => {
    const lower = name.toLowerCase();
    return stem.length >= 3 && (lower === stem || lower.startsWith(stem));
  };
  const [key, ...more] = table.primaryKey;
  return (
    short.find((column) => !column.nullable && NAMING.test(column.name)) ??
    texts.find((column) => NAMING.test(column.name)) ??
    short.find((column) => ownName(column.name)) ??
    (key !== undefined && more.length === 0
      ? own.find((column) => column.name === key)
      : undefined) ??
    texts.find((column) => !column.nullable) ??
    short[0] ??
    texts[0] ??
    own.find((column) => PRIMARY_TYPES.has(column.field.fieldType))
  );
}

/** TableurDB writes the column's type back exactly, and the account may update it. */
function writable(column: SourceTable["columns"][number]): boolean {
  return column.canUpdate && !column.field.readOnly;
}

type SourceColumn = SourceTable["columns"][number];

/** What a sort is told of the column, as of the last read of its table. */
function neverEmpty(column: SourceColumn): boolean {
  return !column.nullable && !column.maybeZero;
}

/** A select's options, keeping the colors of those it had. */
function optionsConfig(
  options: readonly string[],
  previous: ReadonlyArray<{ name: string; color?: string }> = [],
): Record<string, unknown> {
  return {
    options: options.map((name, at) => ({
      name: cutTo(name, 80),
      color:
        previous.find((option) => option.name === cutTo(name, 80))?.color ??
        OPTION_COLORS[at % OPTION_COLORS.length] ??
        "gray",
    })),
    preventNewOptions: true,
  };
}

/** How a client's column shows: a select's options, a number's format. */
function clientConfig(
  table: SourceTable,
  column: SourceColumn,
  fieldType: FieldType,
  previous?: ReadonlyArray<{ name: string; color?: string }>,
): Record<string, unknown> {
  const options = column.field.options;
  if (fieldType === "single_select" && options) {
    return optionsConfig(options, previous);
  }
  return fieldType === "number"
    ? numberConfig(column.type, table.primaryKey.includes(column.name))
    : {};
}

/** A link made from a client's foreign key, its other side still to make. */
type ClientLink = {
  /** The field that links, in `table`, and the place it has there. */
  fieldId: string;
  tableId: string;
  table: SourceTable;
  column: SourceColumn;
  position: number;
  target: string;
};

/**
 * A client's column as a field of the table `tableId`; a link when it is
 * a foreign key to an exposed table's key, which `linkBack` completes once
 * every column of the tables it joins has its field.
 */
async function addClientColumn(
  tx: AuditTx,
  input: {
    tableId: string;
    table: SourceTable;
    column: SourceColumn;
    position: number;
    taken: Set<string>;
    /** The name each column had when its field was deleted for good. */
    returning?: ReadonlyMap<string, string>;
    /** Labels of the table's fields that are no column of the client's. */
    labelled?: readonly { label: string }[];
    /** The exposed table the column's foreign key points to. */
    target: string | undefined;
    isPrimary: boolean;
  },
): Promise<ClientLink | undefined> {
  const { table, column, target, position, tableId } = input;
  const fieldType: FieldType = target
    ? "relation_one_to_many"
    : column.field.fieldType;
  const inserted = await tx
    .insertInto("dataColumns")
    .values({
      tableId,
      name:
        input.returning?.get(column.name) ??
        deriveColumnName(column.name, input.taken),
      label: uniqueLabel(input.labelled ?? [], column.name),
      description: column.comment,
      physicalName: column.name,
      externalType: column.type,
      externalWritable: writable(column),
      externalInsertable: !column.field.readOnly && column.canInsert,
      externalNeverEmpty: neverEmpty(column),
      fieldType,
      config: clientConfig(table, column, fieldType),
      position,
      isPrimary: input.isPrimary && !target,
    })
    .returning(["id", "name"])
    .executeTakeFirstOrThrow();
  input.taken.add(inserted.name);
  return target
    ? { fieldId: inserted.id, tableId, table, column, position, target }
    : undefined;
}

/**
 * The two sides of a link. The other one lists the rows that point to it;
 * it has no column of its own in the client's table. It is called as the
 * linking table and, where a field has that name already (a column of the
 * client's, the list of another key of the same table), says its key too.
 */
async function linkBack(tx: AuditTx, link: ClientLink): Promise<void> {
  const { table, column, target } = link;
  await lockColumnPositions(tx, target);
  await tx
    .insertInto("relations")
    .values({
      fromColumnId: link.fieldId,
      toTableId: target,
      kind: "one_to_many",
    })
    .execute();
  const fields = await tx
    .selectFrom("dataColumns")
    .select(["name", "label", "deletedAt"])
    .where("tableId", "=", target)
    .execute();
  const live = fields.filter((field) => field.deletedAt === null);
  const keyed = `${table.name} (${column.name})`;
  const free = uniqueLabel(live, table.name);
  const label =
    free === table.name || !columnLabelSchema.safeParse(keyed).success
      ? free
      : uniqueLabel(live, keyed);
  const inverse = await tx
    .insertInto("dataColumns")
    .values({
      tableId: target,
      name: deriveColumnName(
        label,
        new Set([
          ...fields.map((field) => field.name),
          ...(await formerColumnNames(tx, target)),
        ]),
      ),
      label,
      physicalName: `x_${randomBytes(12).toString("hex")}`,
      externalType: null,
      fieldType: "relation_one_to_many",
      config: { inverseOf: link.fieldId },
      position: 10_000 + link.position,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await tx
    .insertInto("relations")
    .values({
      fromColumnId: inverse.id,
      toTableId: link.tableId,
      kind: "one_to_many",
    })
    .execute();
}

/** The fields of a table as the catalog holds them, the trash included. */
function storedFields(tx: AuditTx, tableId: string) {
  return tx
    .selectFrom("dataColumns")
    .select([
      "id",
      "name",
      "label",
      "physicalName",
      "fieldType",
      "config",
      "externalType",
      "externalWritable",
      "externalInsertable",
      "externalNeverEmpty",
      "position",
      "deletedAt",
      "externalSide",
    ])
    .where("tableId", "=", tableId)
    .execute();
}

type StoredField = Awaited<ReturnType<typeof storedFields>>[number];

/**
 * Whether a field is a column of the client's: TableurDB's own live in the
 * side table (ADR 0032), not in the client's.
 */
const ofClient = (field: StoredField) =>
  field.externalType !== null && !field.externalSide;

/**
 * Fields whose column's foreign key names a table exposed since, made
 * links: a key is one whichever of the two tables came first. One whose
 * type was chosen in TableurDB keeps it, and one that something reads (a
 * filter, a rule, a formula, a public link) stays as it is: that would ask
 * it for what it no longer holds, or give a stranger the name of the row
 * it points to. Returns the links, whose other side is still to make, by
 * field.
 */
async function linkFields(
  tx: AuditTx,
  table: { id: string; baseId: string },
  client: SourceTable,
  fields: Iterable<StoredField>,
  links: ReadonlyMap<string, string>,
): Promise<Map<string, ClientLink>> {
  const made = new Map<string, ClientLink>();
  let rows: CatalogRows | undefined;
  for (const field of fields) {
    const target = links.get(field.physicalName);
    const column = client.columns.find(
      (item) => item.name === field.physicalName,
    );
    if (
      !target ||
      !column ||
      field.deletedAt !== null ||
      field.fieldType !== column.field.fieldType
    ) {
      continue;
    }
    rows ??= await loadBaseRows(tx, table.baseId);
    if (await fieldIsRead(tx, rows, table, field.name)) continue;
    await tx
      .updateTable("dataColumns")
      .set({
        fieldType: "relation_one_to_many",
        config: clientConfig(client, column, "relation_one_to_many"),
        externalType: column.type,
        externalWritable: writable(column),
        externalInsertable: !column.field.readOnly && column.canInsert,
        externalNeverEmpty: neverEmpty(column),
        isPrimary: false,
      })
      .where("id", "=", field.id)
      .execute();
    made.set(field.id, {
      fieldId: field.id,
      tableId: table.id,
      table: client,
      column,
      position: field.position,
      target,
    });
  }
  return made;
}

/**
 * Picks the field that names the table's rows again, where the one that did
 * is in the trash or became a link.
 */
async function electPrimary(
  tx: AuditTx,
  tableId: string,
  client: SourceTable,
  links: ReadonlyMap<string, string>,
): Promise<void> {
  const live = (
    await tx
      .selectFrom("dataColumns")
      .select([
        "id",
        "physicalName",
        "isPrimary",
        "externalType",
        "externalSide",
      ])
      .where("tableId", "=", tableId)
      .where("deletedAt", "is", null)
      .execute()
  ).filter((column) => column.externalType !== null && !column.externalSide);
  if (live.some((column) => column.isPrimary)) return;
  const elected = primaryColumn(client, links);
  const match = elected
    ? live.find((column) => column.physicalName === elected.name)
    : undefined;
  if (!match) return;
  await tx
    .updateTable("dataColumns")
    .set({ isPrimary: false })
    .where("tableId", "=", tableId)
    .where("deletedAt", "is", null)
    .execute();
  await tx
    .updateTable("dataColumns")
    .set({ isPrimary: true })
    .where("id", "=", match.id)
    .execute();
}

/**
 * An exposed table, and the key that TableurDB reads its rows by: none while
 * it is `held` without one, for what is kept under the key it had.
 */
type Exposed = {
  id: string;
  /** Its name in the source, as `keyOf` writes it. */
  at: string;
  key: readonly string[];
  held: boolean;
};

/** These tables of one source, by the name each has there. */
function exposedBy(
  tables: ReadonlyArray<
    Pick<
      TableRow,
      | "id"
      | "externalSchema"
      | "externalName"
      | "externalKey"
      | "externalFormerKey"
    >
  >,
): Map<string, Exposed> {
  const exposed = new Map<string, Exposed>();
  for (const table of tables) {
    const { externalSchema: schema, externalName: name } = table;
    if (!schema || !name) continue;
    const at = keyOf({ schema, name });
    exposed.set(at, {
      id: table.id,
      at,
      key: table.externalKey ?? [],
      held: table.externalFormerKey !== null,
    });
  }
  return exposed;
}

/**
 * The exposed tables a table's foreign keys of one column point to, by
 * column: each by the key its rows are read by, which its client's table may
 * have changed since.
 */
function linksOf(
  table: SourceTable,
  exposed: ReadonlyMap<string, Exposed>,
): Map<string, string> {
  const links = new Map<string, string>();
  for (const key of table.foreignKeys) {
    const target = exposed.get(keyOf(key.target));
    const [column, ...more] = key.columns;
    if (
      target?.key.length === 1 &&
      column !== undefined &&
      more.length === 0 &&
      key.targetColumns[0] === target.key[0]
    ) {
      links.set(column, target.id);
    }
  }
  return links;
}

/**
 * The tables named, as the source has them now: read by name, where a list
 * of the source would stop plays no part.
 */
async function sourceTables(
  deps: SourceDeps,
  sourceId: string,
  names: readonly TableName[],
  home?: string,
): Promise<Map<string, SourceTable>> {
  const tables = await namedSourceTables(deps, sourceId, names, home);
  return new Map(tables.map((table) => [keyOf(table), table]));
}

type TableWrites = { update: boolean; insert: boolean; delete: boolean };

/**
 * Enables or disables writes to an exposed table (ADR 0006): editing,
 * adding, and deleting rows apart. What the source's account may do is
 * read again now, never taken from an earlier look: a right it lacks is
 * refused, and each column takes writes only if the account may update it.
 */
export async function setTableWrites(
  deps: SourceDeps,
  actorId: string,
  /** One left out stays as it is, whoever set it (ADR 0311). */
  input: { tableId: string } & Partial<TableWrites>,
): Promise<{ baseId: string } & TableWrites> {
  const table = await deps.db
    .selectFrom("dataTables")
    .select([
      "id",
      "baseId",
      "sourceId",
      "externalSchema",
      "externalName",
      "externalKey",
    ])
    .where("id", "=", input.tableId)
    .where("storage", "=", "external")
    .where("deletedAt", "is", null)
    .executeTakeFirst();
  if (!table?.sourceId || !table.externalSchema || !table.externalName) {
    throw new AppError("unknown_table");
  }
  const wanted = input.update || input.insert || input.delete;
  const [found] = await namedSourceTables(deps, table.sourceId, [
    { schema: table.externalSchema, name: table.externalName },
  ]);
  if (!found) throw new AppError("source_table_missing");
  if (wanted && found.primaryKey.length === 0) {
    throw new AppError("external_table_no_key");
  }
  for (const [right, asked] of [
    ["UPDATE", input.update && !found.privileges.update],
    ["INSERT", input.insert && !found.privileges.insert],
    ["DELETE", input.delete && !found.privileges.delete],
  ] as const) {
    if (asked) throw new AppError("source_write_denied", right);
  }
  const columns = new Map(found.columns.map((column) => [column.name, column]));
  const trail = { userId: actorId, source: "web" as const };
  return withAudit(deps.db, trail, async (tx) => {
    const allowed = await tx
      .updateTable("dataTables")
      .set((eb) => ({
        externalUpdate: input.update ?? eb.ref("externalUpdate"),
        externalInsert: input.insert ?? eb.ref("externalInsert"),
        externalDelete: input.delete ?? eb.ref("externalDelete"),
      }))
      .where("id", "=", table.id)
      .returning([
        "externalUpdate as update",
        "externalInsert as insert",
        "externalDelete as delete",
      ])
      .executeTakeFirstOrThrow();
    const stored = await tx
      .selectFrom("dataColumns")
      .select(["id", "physicalName", "externalWritable", "externalInsertable"])
      .where("tableId", "=", table.id)
      .where("externalType", "is not", null)
      // TableurDB's own fields are not the client's (ADR 0032).
      .where("externalSide", "=", false)
      .execute();
    for (const column of stored) {
      const source = columns.get(column.physicalName);
      const now = {
        externalWritable: source ? writable(source) : false,
        externalInsertable: source
          ? !source.field.readOnly && source.canInsert
          : false,
      };
      if (
        now.externalWritable === column.externalWritable &&
        now.externalInsertable === column.externalInsertable
      ) {
        continue;
      }
      await tx
        .updateTable("dataColumns")
        .set(now)
        .where("id", "=", column.id)
        .execute();
    }
    return { baseId: table.baseId, ...allowed };
  });
}

export async function exposeTables(
  deps: SourceDeps,
  actorId: string,
  input: ExposeInput,
  /** Each table's first view, in the asker's language. */
  viewName: string = madeNames().grid,
): Promise<{ tableIds: string[] }> {
  if (input.tables.length === 0 || input.tables.length > 100) {
    throw new AppError("invalid_input");
  }
  // Every engine reads its rows where they live.
  const source = await deps.db
    .selectFrom("sources")
    .select("engine")
    .where("id", "=", input.sourceId)
    .executeTakeFirst();
  if (!source) throw new AppError("unknown_source");
  // Those the base has of this source: their keys may name one that comes.
  const earlier = (
    await deps.db
      .selectFrom("dataTables")
      .select([
        "id",
        "baseId",
        "storage",
        "physicalName",
        "externalSchema as schema",
        "externalName as name",
      ])
      .where("baseId", "=", input.baseId)
      .where("sourceId", "=", input.sourceId)
      .where("deletedAt", "is", null)
      .execute()
  ).flatMap(({ schema, name, ...table }) =>
    schema && name && !isHomeTable(table) ? [{ ...table, schema, name }] : [],
  );
  // What the account sees now, never what the request says it sees.
  const found = await sourceTables(deps, input.sourceId, [
    ...input.tables,
    ...earlier,
  ]);
  const chosen: SourceTable[] = input.tables.map((wanted) => {
    const table = found.get(keyOf(wanted));
    if (!table)
      throw new AppError("unknown_table", `${wanted.schema}.${wanted.name}`);
    const read = leastPageColumns(
      table.columns.length,
      table.primaryKey.length,
    );
    if (source.engine === "oracle" && read > ORACLE_COLUMNS) {
      throw new AppError("external_table_too_wide", table.name);
    }
    return table;
  });
  // The tables here already that a new one gave a link.
  const linkedNow: string[] = [];
  try {
    const exposing = await withAudit(
      deps.db,
      { userId: actorId, source: "web" },
      async (tx) => {
        const base = await tx
          .selectFrom("bases")
          .select("id")
          .where("id", "=", input.baseId)
          .where("deletedAt", "is", null)
          .executeTakeFirst();
        if (!base) throw new AppError("unknown_base");
        const existing = await tx
          .selectFrom("dataTables")
          .select([
            "id",
            "name",
            "sourceId",
            "externalSchema",
            "externalName",
            "externalKey",
            "externalFormerKey",
            "deletedAt",
          ])
          .where("baseId", "=", input.baseId)
          .execute();
        const names = new Set(
          existing.map((table) => table.name.toLowerCase()),
        );
        let position = existing.length;
        // Exposed tables of this source in the base, by client name: links
        // reach the ones exposed before too.
        const exposed = exposedBy(
          existing.filter(
            (table) =>
              table.deletedAt === null && table.sourceId === input.sourceId,
          ),
        );
        const created: Array<{ id: string; table: SourceTable }> = [];
        for (const table of chosen) {
          if (exposed.has(keyOf(table))) continue;
          const row = await tx
            .insertInto("dataTables")
            .values({
              baseId: input.baseId,
              name: freeName(table.name, names),
              description: table.comment,
              // Nothing of TableurDB is stored under this name: no DDL
              // ever reaches the client, and this one names no table.
              physicalName: `x_${randomBytes(16).toString("hex")}`,
              storage: "external",
              sourceId: input.sourceId,
              externalSchema: table.schema,
              externalName: table.name,
              externalKey: table.primaryKey,
              position: position++,
            })
            .returning("id")
            .executeTakeFirstOrThrow();
          exposed.set(keyOf(table), {
            id: row.id,
            at: keyOf(table),
            key: table.primaryKey,
            held: false,
          });
          created.push({ id: row.id, table });
        }

        const made: ClientLink[] = [];
        for (const { id, table } of created) {
          // A foreign key of one column, to an exposed table's own key,
          // becomes the link field; other columns keep their mapped type.
          const links = linksOf(table, exposed);
          const taken = new Set<string>();
          const primary = primaryColumn(table, links);
          for (const [index, column] of table.columns.entries()) {
            const link = await addClientColumn(tx, {
              tableId: id,
              table,
              column,
              position: index,
              taken,
              target: links.get(column.name),
              isPrimary: column === primary,
            });
            if (link) made.push(link);
          }
          await tx
            .insertInto("views")
            .values({
              tableId: id,
              name: viewName,
              viewType: "grid",
              config: {},
              position: 0,
            })
            .execute();
        }
        const arrived = new Set(created.map((item) => keyOf(item.table)));
        for (const table of earlier) {
          const client = found.get(keyOf(table));
          if (
            !client?.foreignKeys.some((key) => arrived.has(keyOf(key.target)))
          ) {
            continue;
          }
          const links = linksOf(client, exposed);
          const linked = await linkFields(
            tx,
            table,
            client,
            (await storedFields(tx, table.id)).filter(ofClient),
            links,
          );
          if (linked.size === 0) continue;
          made.push(...linked.values());
          await electPrimary(tx, table.id, client, links);
          linkedNow.push(table.id);
        }
        // Once every table has its own fields: a list of linking rows
        // takes a name they leave free.
        for (const link of made) await linkBack(tx, link);
        return { tableIds: created.map((item) => item.id) };
      },
    );
    // A copy holds the values the field had as a number: made again.
    for (const id of linkedNow) await refreshCopy(deps.db, id);
    return exposing;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("table_already_exists", { cause: error });
    }
    throw error;
  }
}

type RefreshResult = {
  baseId: string;
  /** Client columns that became fields. */
  added: string[];
  /** Fields whose type, options, or rights followed the client's column. */
  changed: string[];
  /** Fields whose client column is gone, now in the trash. */
  removed: string[];
  /**
   * Links made plain fields again, each by its table and its name: they end
   * at a table that goes by another key than the one they hold.
   */
  unlinked: Array<{ table: string; field: string }>;
  /** Set where the client's table has another key than before. */
  key: {
    /** The columns of the key TableurDB followed the rows by until then. */
    former: string[];
    /** Those of the key the client's table has now. */
    now: string[];
    /** Why the rows do not go by it, where something is kept for them. */
    held: KeyHeld | null;
    /** Its fields that a rule hides, shown now as the key of their row. */
    shown: string[];
  } | null;
};

/**
 * Brings an exposed table back in line with the client's (ADR 0006): what
 * its DBA added, changed, or dropped since. A new column becomes a field,
 * a link when it is a foreign key to an exposed table; a field follows its
 * column's type, list of values, and rights, under the same name, so views
 * and formulas keep it; a field whose column is gone goes to the trash, as
 * it would break every read. The primary key follows too, with all that
 * TableurDB keeps for the rows (`follow-key.ts`): without one, writes stop.
 * The links that end at the table and name another key than its own become
 * plain fields again. A table it reads through its links that lost a column
 * is brought in line with it: a field here may read that column.
 */
export async function refreshExposedTable(
  deps: SourceDeps,
  actorId: string,
  tableId: string,
): Promise<RefreshResult> {
  const result = await refreshOne(deps, actorId, tableId);
  for (const linked of await linkedWithout(deps, tableId)) {
    const found = await refreshOne(deps, actorId, linked);
    result.added.push(...found.added);
    result.changed.push(...found.changed);
    result.removed.push(...found.removed);
    result.unlinked.push(...found.unlinked);
  }
  return result;
}

/**
 * The tables a table's reads reach: those its links name, from either side,
 * and, through them, those the lookups and the rollups there read in turn.
 */
async function reachedFrom(db: Database, tableId: string): Promise<string[]> {
  const { baseId } = await db
    .selectFrom("dataTables")
    .select("baseId")
    .where("id", "=", tableId)
    .executeTakeFirstOrThrow();
  const columns = await db
    .selectFrom("dataColumns as c")
    .innerJoin("dataTables as t", "t.id", "c.tableId")
    .leftJoin("relations as r", (join) =>
      join.on((eb) =>
        eb.or([
          eb("r.fromColumnId", "=", eb.ref("c.id")),
          eb("r.inverseColumnId", "=", eb.ref("c.id")),
        ]),
      ),
    )
    .leftJoin("dataColumns as link", "link.id", "r.fromColumnId")
    .select((eb) => [
      "c.tableId",
      "c.name",
      "c.config",
      eb
        .case()
        .when("r.fromColumnId", "=", eb.ref("c.id"))
        .then(eb.ref("r.toTableId"))
        .else(eb.ref("link.tableId"))
        .end()
        .as("leadsTo"),
    ])
    .where("t.baseId", "=", baseId)
    .where("t.deletedAt", "is", null)
    .where("c.deletedAt", "is", null)
    .where((eb) =>
      eb.or([
        eb("r.id", "is not", null),
        eb("c.fieldType", "in", ["lookup", "rollup"]),
      ]),
    )
    .execute();
  const leads = new Map(
    columns.flatMap(({ tableId: own, name, leadsTo }) =>
      leadsTo ? [[`${own}:${name}`, leadsTo] as const] : [],
    ),
  );
  // The links a lookup or a rollup goes by, and those it reads at their end.
  const read = new Set<string>();
  for (const { tableId: own, config } of columns) {
    const { relation, target } = config as Partial<Record<string, unknown>>;
    if (typeof relation !== "string") continue;
    read.add(`${own}:${relation}`);
    const there = leads.get(`${own}:${relation}`);
    if (there && typeof target === "string") read.add(`${there}:${target}`);
  }
  const reached = new Set([tableId]);
  // A table added as it goes is gone through in its turn.
  for (const from of reached) {
    for (const [link, to] of leads) {
      if (!link.startsWith(`${from}:`)) continue;
      if (from === tableId || read.has(link)) reached.add(to);
    }
  }
  reached.delete(tableId);
  return [...reached];
}

/**
 * The tables of the same source that a table's reads reach, and that have a
 * field whose column the client's table no longer has. One that is gone
 * whole is left: no refresh brings it back.
 */
async function linkedWithout(
  deps: SourceDeps,
  tableId: string,
): Promise<string[]> {
  const reached = await reachedFrom(deps.db, tableId);
  if (reached.length === 0) return [];
  const fields = await deps.db
    .selectFrom("dataTables as t")
    .innerJoin("dataColumns as c", "c.tableId", "t.id")
    .select([
      "t.id",
      "t.sourceId",
      "t.externalSchema",
      "t.externalName",
      "t.storage",
      "t.physicalName as table",
      "c.physicalName",
    ])
    .where("t.id", "in", reached)
    .where("t.storage", "=", "external")
    .where("t.deletedAt", "is", null)
    .where("t.sourceId", "=", (eb) =>
      eb.selectFrom("dataTables").select("sourceId").where("id", "=", tableId),
    )
    .where("c.deletedAt", "is", null)
    .where("c.externalType", "is not", null)
    .where("c.externalSide", "=", false)
    .execute();
  const names = new Map<string, TableName & { sourceId: string }>();
  for (const field of fields) {
    // Nobody but TableurDB changes the columns of a table it keeps there.
    if (isHomeTable({ storage: field.storage, physicalName: field.table })) {
      continue;
    }
    if (field.sourceId && field.externalSchema && field.externalName) {
      names.set(field.id, {
        sourceId: field.sourceId,
        schema: field.externalSchema,
        name: field.externalName,
      });
    }
  }
  const [first] = names.values();
  if (!first) return [];
  const held = new Map(
    (await namedSourceTables(deps, first.sourceId, [...names.values()])).map(
      (table) => [
        keyOf(table),
        new Set(table.columns.map((column) => column.name)),
      ],
    ),
  );
  return [...names].flatMap(([id, name]) => {
    const columns = held.get(keyOf(name));
    return columns &&
      fields.some(
        (field) => field.id === id && !columns.has(field.physicalName),
      )
      ? [id]
      : [];
  });
}

/** A link that ends at a table, and the client's column it was made of. */
type LinkTo = {
  fieldId: string;
  label: string;
  column: string;
  type: string | null;
  /** False in the trash, where the link is made plain with the others. */
  live: boolean;
  tableId: string;
  tableName: string;
  source: TableName;
};

/** The links made of a foreign key: each by its field, and where it ends. */
function clientLinks(db: Database) {
  return (
    db
      .selectFrom("relations as r")
      .innerJoin("dataColumns as c", "c.id", "r.fromColumnId")
      .innerJoin("dataTables as t", "t.id", "c.tableId")
      .select([
        "c.id as fieldId",
        "c.label",
        "c.physicalName as column",
        "c.externalType as type",
        "c.deletedAt",
        "t.id as tableId",
        "t.name as tableName",
        "t.externalSchema as schema",
        "t.externalName as name",
        "r.toTableId",
      ])
      // The list of linking rows, on the other side, has no column.
      .where("c.externalType", "is not", null)
      .orderBy("t.name")
      .orderBy("c.position")
  );
}

type LinkRow = Awaited<
  ReturnType<ReturnType<typeof clientLinks>["execute"]>
>[number];

const asLinks = (rows: readonly LinkRow[]) =>
  rows.flatMap(({ schema, name, deletedAt, ...link }) =>
    schema !== null && name !== null
      ? [{ ...link, live: deletedAt === null, source: { schema, name } }]
      : [],
  );

/** Those that end at a table, in whatever table. */
const linksTo = async (db: Database, tableId: string) =>
  asLinks(await clientLinks(db).where("r.toTableId", "=", tableId).execute());

/** Those of a table's own fields, but to itself. */
const linksFrom = async (db: Database, tableId: string) =>
  asLinks(
    await clientLinks(db)
      .where("c.tableId", "=", tableId)
      .where("r.toTableId", "<>", tableId)
      .execute(),
  );

/**
 * Whether a link still ends at the key its table's rows go by: what its
 * column holds names other rows otherwise, or none. Its foreign key says so;
 * where the client's table has it no more, the link stands until that key is
 * another (`moved`). A table held without a key has yet to take one.
 */
function endsAtKey(input: {
  link: LinkTo;
  client: SourceTable | undefined;
  target: Exposed | undefined;
  moved: boolean;
}): boolean {
  const { link, client, target, moved } = input;
  if (!target || target.held) return true;
  const keys = (client?.foreignKeys ?? []).filter(
    ({ columns, target: named }) =>
      columns.length === 1 &&
      columns[0] === link.column &&
      keyOf(named) === target.at,
  );
  if (keys.length === 0) return !moved;
  return (
    target.key.length === 1 &&
    keys.some(({ targetColumns }) => targetColumns[0] === target.key[0])
  );
}

/**
 * Makes a link the plain field of its column again, and takes away the list
 * of linking rows it had at its other end.
 */
async function unlink(
  tx: AuditTx,
  link: LinkTo,
  client: SourceTable | undefined,
): Promise<void> {
  const column = client?.columns.find(({ name }) => name === link.column);
  const fieldType = column?.field.fieldType ?? "text";
  await tx
    .updateTable("dataColumns")
    .set({
      fieldType,
      config: client && column ? clientConfig(client, column, fieldType) : {},
      externalType: column?.type ?? link.type,
    })
    .where("id", "=", link.fieldId)
    .execute();
  await tx
    .deleteFrom("relations")
    .where("fromColumnId", "=", link.fieldId)
    .execute();
  const lists = await tx
    .deleteFrom("dataColumns")
    .where(sql<boolean>`config->>'inverseOf' = ${link.fieldId}`)
    .returning(["tableId", "name"])
    .execute();
  for (const list of lists) await forgetColumn(tx, list.tableId, list.name);
}

async function refreshOne(
  deps: SourceDeps,
  actorId: string,
  tableId: string,
): Promise<RefreshResult> {
  const table = await deps.db
    .selectFrom("dataTables as t")
    .innerJoin("sources as s", "s.id", "t.sourceId")
    .select([
      "t.id",
      "t.baseId",
      "t.storage",
      "t.physicalName",
      "t.sourceId",
      "t.externalSchema",
      "t.externalName",
      "t.externalKey",
      "t.externalSide",
      "s.sideSchema",
    ])
    .where("t.id", "=", tableId)
    .where("t.storage", "=", "external")
    .where("t.deletedAt", "is", null)
    .executeTakeFirst();
  if (!table?.sourceId || !table.externalSchema || !table.externalName) {
    throw new AppError("unknown_table");
  }
  const sourceId = table.sourceId;
  const name = { schema: table.externalSchema, name: table.externalName };
  const side =
    table.externalSide && table.sideSchema
      ? { schema: table.sideSchema, name: table.externalSide }
      : null;
  const found = await sourceTables(
    deps,
    sourceId,
    side ? [name, side] : [name],
    isHomeTable(table) ? table.externalSchema : undefined,
  );
  const client = found.get(keyOf(name));
  if (!client) throw new AppError("source_table_missing");
  const result: RefreshResult = {
    baseId: table.baseId,
    added: [],
    changed: [],
    removed: [],
    unlinked: [],
    key: null,
  };
  const followed = isHomeTable(table)
    ? null
    : await followKey(
        deps.db,
        actorId,
        table.id,
        client,
        side && {
          table: side.name,
          key: found.get(keyOf(side))?.primaryKey ?? [],
        },
      );
  if (followed && (followed.held !== null || followed.moved)) {
    const { former, held } = followed;
    const now = client.primaryKey;
    result.key = { former: [...former], now, held, shown: [] };
  }
  // The tables whose links end here, and what their foreign keys name now.
  const linking = await linksTo(deps.db, table.id);
  const ends = await sourceTables(
    deps,
    sourceId,
    linking.map((link) => link.source),
  );
  const unlinked = new Set<string>();
  await changeFields(
    deps.db,
    {
      userId: actorId,
      tableId: table.id,
      source: "web",
      // A link that ends here becomes a plain field of its own table.
      too: linking.map((link) => link.tableId),
    },
    async (tx) => {
      // Two refreshes at once bring its fields in line one after the other.
      await tx
        .selectFrom("dataTables")
        .select("id")
        .where("id", "=", table.id)
        .forNoKeyUpdate()
        .execute();
      const exposed = exposedBy(
        await tx
          .selectFrom("dataTables")
          .select([
            "id",
            "externalSchema",
            "externalName",
            "externalKey",
            "externalFormerKey",
          ])
          .where("baseId", "=", table.baseId)
          .where("sourceId", "=", sourceId)
          .where("deletedAt", "is", null)
          .execute(),
      );
      const own = exposed.get(keyOf(name));
      for (const link of [
        ...linking.map((link) => ({
          link,
          client: ends.get(keyOf(link.source)),
          target: own,
          moved: followed?.moved === true,
        })),
        ...(await linksFrom(tx, table.id)).map(({ toTableId, ...link }) => ({
          link,
          client,
          target: [...exposed.values()].find(({ id }) => id === toTableId),
          moved: false,
        })),
      ]) {
        if (endsAtKey(link)) continue;
        await unlink(tx, link.link, link.client);
        unlinked.add(link.link.tableId);
        if (!link.link.live) continue;
        result.unlinked.push({
          table: link.link.tableName,
          field: link.link.label,
        });
      }
      const links = linksOf(client, exposed);
      const stored = await storedFields(tx, table.id);
      const byPhysical = new Map(
        stored.filter(ofClient).map((column) => [column.physicalName, column]),
      );
      const taken = new Set([
        ...stored.map((column) => column.name),
        ...(await formerColumnNames(tx, table.id)),
      ]);
      const returning = await returningColumnNames(tx, table.id);
      const labelled = stored.filter(
        (column) => column.deletedAt === null && !ofClient(column),
      );
      const linked = isHomeTable(table)
        ? new Map<string, ClientLink>()
        : await linkFields(tx, table, client, byPhysical.values(), links);
      const made: ClientLink[] = [...linked.values()];
      // Lists of linking rows sit at 10,000 and past; fields before them.
      let position = Math.max(
        -1,
        ...stored
          .filter((column) => column.position < 10_000)
          .map((column) => column.position),
      );
      const now = new Date();
      const homeKey = new Set(
        isHomeTable(table) ? (table.externalKey ?? []) : [],
      );
      for (const column of client.columns) {
        const field = byPhysical.get(column.name);
        if (!field) {
          position += 1;
          const link = await addClientColumn(tx, {
            tableId: table.id,
            table: client,
            column,
            position,
            taken,
            returning,
            labelled,
            target: links.get(column.name),
            isPrimary: false,
          });
          if (link) made.push(link);
          result.added.push(column.name);
          continue;
        }
        // A table held in a source draws its own id, which nobody
        // writes: that field stays as TableurDB made it.
        if (homeKey.has(column.name)) continue;
        // A field an administrator put in the trash stays there.
        if (field.deletedAt !== null) continue;
        if (linked.has(field.id)) {
          result.changed.push(field.label);
          continue;
        }
        const followed = followedField({
          link: field.fieldType === "relation_one_to_many",
          currentType: field.fieldType,
          currentExternal: field.externalType,
          clientType: column.field.fieldType,
          clientExternal: column.type,
        });
        const fieldType: FieldType = followed.fieldType;
        const previous = (field.config as { options?: unknown } | null)
          ?.options;
        const config = followed.keepConfig
          ? field.config
          : clientConfig(
              client,
              column,
              fieldType,
              Array.isArray(previous)
                ? (previous as Array<{ name: string; color?: string }>)
                : undefined,
            );
        const next = {
          fieldType,
          config,
          externalType: column.type,
          externalWritable: writable(column),
          externalInsertable: !column.field.readOnly && column.canInsert,
        };
        const same =
          next.fieldType === field.fieldType &&
          next.externalType === field.externalType &&
          next.externalWritable === field.externalWritable &&
          next.externalInsertable === field.externalInsertable &&
          JSON.stringify(next.config ?? {}) ===
            JSON.stringify(field.config ?? {});
        const externalNeverEmpty = neverEmpty(column);
        if (same && externalNeverEmpty === field.externalNeverEmpty) continue;
        await tx
          .updateTable("dataColumns")
          .set({ ...next, externalNeverEmpty })
          .where("id", "=", field.id)
          .execute();
        // What the column refuses changes how it is sorted, not the field.
        if (!same) result.changed.push(field.label);
      }
      for (const link of made) await linkBack(tx, link);
      // A client column that is gone: its field would break every read.
      const present = new Set(client.columns.map((column) => column.name));
      for (const field of byPhysical.values()) {
        if (field.deletedAt !== null || present.has(field.physicalName)) {
          continue;
        }
        await tx
          .updateTable("dataColumns")
          .set({ deletedAt: now, deletedBy: actorId, isPrimary: false })
          .where("id", "=", field.id)
          .execute();
        // A link's list on the other side goes with it.
        await tx
          .updateTable("dataColumns")
          .set({ deletedAt: now, deletedBy: actorId })
          .where("deletedAt", "is", null)
          .where(sql<boolean>`config->>'inverseOf' = ${field.id}`)
          .execute();
        result.removed.push(field.label);
      }
      await electPrimary(tx, table.id, client, links);
      if (result.key) {
        const { former } = result.key;
        result.key.shown = await shownByKey(tx, table.id, former);
      }
    },
  );
  // A copy lacks a field that was just added, or holds a changed one in
  // its old type: it is made again at once rather than at its next turn. So
  // is one whose rows have another key.
  if (result.added.length > 0 || result.changed.length > 0 || result.key) {
    await refreshCopy(deps.db, table.id);
  }
  for (const id of unlinked) {
    if (id !== table.id) await refreshCopy(deps.db, id);
  }
  return result;
}
