/**
 * What depends on where a table's rows live (ADR 0002): a table of
 * TableurDB, with its uuid ids and system columns, or a table or view of a
 * client's database, named by its own key and with none of them. The rest
 * of the read engine asks here, and is the same for both.
 */
import { AppError } from "../errors";
import { isWritableType, storedValueKind } from "../field-types";
import {
  dialectOf,
  POSTGRES,
  type KeyColumn,
  type SqlDialect,
} from "./dialect";
import { holdsOf, readSqlType } from "./field-sql";
import type { EngineColumn, EngineTable, ExternalRelation } from "./engine";
import { quoteExternalIdent, quoteIdent, type SqlParams } from "./params";

/** A client's table read where it lives, not from its copy (ADR 0034). */
export function isLive(
  table: EngineTable,
): table is EngineTable & { external: ExternalRelation } {
  return table.external !== undefined && !table.external.synced;
}

/**
 * The database a table's rows are read in: a client's, for a table read
 * live, or TableurDB's own, for its tables and the copies of synced ones.
 */
export function storeOf(table: EngineTable): string {
  return isLive(table) ? `source:${table.external.sourceId}` : "tableurdb";
}

/** The table in a FROM clause. */
export function tableSql(table: EngineTable): string {
  return table.external
    ? `${quoteExternalIdent(table.external.schema)}.${quoteExternalIdent(table.external.name)}`
    : quoteIdent(table.physicalName);
}

/**
 * The table a read selects from. With fields TableurDB added (ADR 0032),
 * the client's table joined to its side table on the key: the client's
 * columns TableurDB reads, then the side's, under their own names, so every
 * other part of a read sees one table. A row without side values reads
 * them as null.
 *
 * `read` is the SQL that reads the rows as `alias`, where the caller has it:
 * the client's columns it does not name are left out, so that one dropped
 * there stops only what reads it.
 */
export function readTableSql(
  table: EngineTable,
  read?: { alias: string; sql: string },
): string {
  const external = table.external;
  const sideColumns = table.columns.flatMap((column) =>
    column.physical?.side ? [column.physical.name] : [],
  );
  if (
    !external?.side ||
    sideColumns.length === 0 ||
    external.key.length === 0
  ) {
    return tableSql(table);
  }
  const own = new Set(external.key);
  for (const column of table.columns) {
    // A field kept in TableurDB's database is in neither table (ADR 0046).
    if (
      column.physical &&
      !column.physical.side &&
      !column.physical.missing &&
      !column.physical.controlPlane &&
      (!read ||
        read.sql.includes(
          `${read.alias}.${quoteExternalIdent(column.physical.name)}`,
        ))
    ) {
      own.add(column.physical.name);
    }
  }
  const select = [
    ...[...own].map((name) => `t.${quoteExternalIdent(name)}`),
    ...sideColumns.map((name) => `s.${quoteExternalIdent(name)}`),
  ];
  const on = external.key
    .map(
      (name) => `s.${quoteExternalIdent(name)} = t.${quoteExternalIdent(name)}`,
    )
    .join(" and ");
  return `(select ${select.join(", ")} from ${tableSql(table)} t left join ${quoteExternalIdent(external.side.schema)}.${quoteExternalIdent(external.side.name)} s on ${on})`;
}

/**
 * A column as its table stores it, in its field's SQL type; a JSON
 * document as its text, which is what every part of a read takes it for.
 */
export function columnSql(
  alias: string,
  column: Pick<EngineColumn, "name" | "physical" | "fieldType">,
  dialect: SqlDialect = POSTGRES,
): string {
  if (column.physical === undefined) {
    const ref = `${alias}.${quoteIdent(column.name)}`;
    return holdsOf(column.fieldType) === "document" ? `${ref}::text` : ref;
  }
  // A field added since a synced table's last refresh (ADR 0034), or a
  // control-plane enrichment field merged after the client read (ADR 0046).
  if (column.physical.missing || column.physical.controlPlane) {
    if (dialect.name !== "postgres") {
      // In the client's engine: a typed null in its own syntax.
      const kind = isWritableType(column.fieldType)
        ? storedValueKind(column.fieldType)
        : "text";
      return dialect.nullOf(
        kind === "number" ||
          kind === "boolean" ||
          kind === "date" ||
          kind === "datetime"
          ? kind
          : "text",
      );
    }
    return `null::${readSqlType(column.fieldType)}`;
  }
  return dialect.readColumn(
    `${alias}.${quoteExternalIdent(column.physical.name)}`,
    column.fieldType,
    column.physical,
  );
}

/** A column of `table` by its stored name, such as a foreign key. */
export function storedColumnSql(
  table: EngineTable,
  alias: string,
  name: string,
): string {
  return table.external
    ? `${alias}.${quoteExternalIdent(name)}`
    : `${alias}.${quoteIdent(name)}`;
}

/** What links join on: TableurDB's uuid, or a client table's one-column key. */
export function keySql(table: EngineTable, alias: string): string {
  if (!table.external) return `${alias}."id"`;
  const [key, ...more] = table.external.key;
  if (key === undefined || more.length > 0) {
    throw new AppError("invalid_relation");
  }
  return `${alias}.${quoteExternalIdent(key)}`;
}

/**
 * Whether a field is a column of the key that a client's row goes by. It is
 * given when the row is added, and never changed after: all that is kept for
 * the row is kept under it.
 */
export function isRowKey(
  table: EngineTable,
  { physical }: Pick<EngineColumn, "physical">,
): boolean {
  return (
    physical !== undefined &&
    !physical.side &&
    !physical.controlPlane &&
    table.external?.key.includes(physical.name) === true
  );
}

/** The type a client's table declares for one of its columns. */
export function keyType(table: EngineTable, name: string): string | undefined {
  return table.columns.find((column) => column.physical?.name === name)
    ?.physical?.type;
}

/** A client table's key columns under `alias`, each with its type. */
export function keyColumns(table: EngineTable, alias: string): KeyColumn[] {
  return (table.external?.key ?? []).map((name) => ({
    sql: alias
      ? `${alias}.${quoteExternalIdent(name)}`
      : quoteExternalIdent(name),
    type: keyType(table, name),
  }));
}

/** A source's secret as `contentId` takes it: a placeholder, never the secret. */
const CONTENT_SECRET = /^[0-9a-f]{32}$/;

/**
 * The id a client sees for a row: TableurDB's uuid, or a client table's key
 * as text (several key columns as a JSON array). A view without a key
 * names a row by its content, keyed by its source's secret, so that an id
 * says nothing of a value its reader may not see: a field a rule hides, or
 * one a link does not give. The secret is one bound parameter of the
 * statement (`params`), read wherever the id is, and never written in it.
 */
export function idSql(
  table: EngineTable,
  alias: string,
  params?: SqlParams,
): string {
  if (!table.external) return `${alias}."id"`;
  // A copy keeps the id the client's table gave each row (ADR 0034).
  if (table.external.synced) return `${alias}."tableurdb_id"`;
  const dialect = dialectOf(table);
  const key = table.external.key;
  if (key.length > 0) return dialect.keyId(keyColumns(table, alias));
  const secret = table.external.contentSecret;
  if (
    params === undefined ||
    secret === undefined ||
    !CONTENT_SECRET.test(secret)
  ) {
    throw new AppError("internal_error", "content secret");
  }
  return dialect.contentId(
    alias,
    table.columns.flatMap(({ physical }) =>
      // A field TableurDB added is no part of the client's row.
      physical && !physical.side && !physical.controlPlane
        ? [`${alias}.${quoteExternalIdent(physical.name)}`]
        : [],
    ),
    dialect.textParam(params.bindRepeated(secret)),
  );
}

/** Expressions that put rows in the same order every time. */
export function stableOrderSql(
  table: EngineTable,
  alias: string,
  params?: SqlParams,
): string[] {
  if (!table.external) return [`${alias}."tableurdb_seq"`];
  const key = table.external.key;
  return key.length > 0
    ? key.map((name) => `${alias}.${quoteExternalIdent(name)}`)
    : [idSql(table, alias, params)];
}

type SystemField =
  | "tableurdb_status"
  | "tableurdb_seq"
  | "tableurdb_created_at"
  | "tableurdb_updated_at"
  | "tableurdb_created_by"
  | "tableurdb_updated_by";

const EXTERNAL_SYSTEM: Record<SystemField, string> = {
  tableurdb_status: "null::text",
  tableurdb_seq: "null::bigint",
  tableurdb_created_at: "null::timestamptz",
  tableurdb_updated_at: "null::timestamptz",
  tableurdb_created_by: "null::uuid",
  tableurdb_updated_by: "null::uuid",
};

/** A system column, or null on a client's table, which has none. */
export function systemSql(
  table: EngineTable,
  alias: string,
  field: SystemField,
): string {
  if (!table.external) return `${alias}."${field}"`;
  return dialectOf(table).name === "postgres" ? EXTERNAL_SYSTEM[field] : "null";
}
