import {
  isWritableType,
  physicalSqlType,
  type FieldType,
} from "../field-types";
import { isReservedColumnName } from "../names";
import { assertIdentifier, quoteIdent, type ParameterizedSql } from "./params";
import { AppError } from "../errors";
import { type FieldStamp, isStampColumn } from "../field-stamp";
import { fnv } from "../fnv";
import { MAX_TABLE_FIELDS } from "../limits";
import type { SortIndex } from "./read";

/**
 * What changes the structure of a table. The application asks a function
 * of the tables' owner (ADR 0119), with names and field types as bound
 * values; the function checks them again. Every name is checked here too,
 * so that a bad one is refused with the error the caller can show.
 */

function statement(text: string): ParameterizedSql {
  return { text, values: [] };
}

/** A call to one of the owner's functions, each argument bound as text. */
export function ownerCall(
  name: string,
  ...args: ReadonlyArray<string | null>
): ParameterizedSql {
  const list = args.map((_, index) => `$${index + 1}::text`).join(", ");
  return { text: `select ${name}(${list})`, values: [...args] };
}

/** A column's default as the owner's function takes it. Rejects NUL. */
function defaultText(value: string | number | boolean): string {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new AppError("invalid_default");
  }
  if (typeof value === "string" && value.includes("\u0000")) {
    throw new AppError("invalid_default");
  }
  return String(value);
}

/** Short deterministic index name for a table column. */
export function indexName(
  table: string,
  column: string,
  kind: "uq" | "ix" | "gin" | "sa" | "sd",
): string {
  return `${kind}_${table.slice(2, 18)}_${fnv(column)}`;
}

type DdlColumn = { name: string; fieldType: FieldType };

export function assertUserColumn(name: string): void {
  assertIdentifier(name, "column name");
  if (isReservedColumnName(name)) {
    throw new AppError("duplicate_column");
  }
}

/**
 * Creates a physical table: identity, status, system columns, the stored
 * user columns, the sequence and order indexes, and both triggers.
 */
export function buildCreateTable(input: {
  table: string;
  columns: readonly DdlColumn[];
}): ParameterizedSql[] {
  assertIdentifier(input.table, "table name");
  if (input.columns.length > MAX_TABLE_FIELDS) {
    throw new AppError("invalid_column_count");
  }
  const seen = new Set<string>();
  const stored: DdlColumn[] = [];
  for (const column of input.columns) {
    assertUserColumn(column.name);
    if (seen.has(column.name)) {
      throw new AppError("duplicate_column");
    }
    seen.add(column.name);
    if (isWritableType(column.fieldType)) {
      stored.push({ name: column.name, fieldType: column.fieldType });
    }
  }
  return [
    ownerCall("tableurdb_create_table", input.table, JSON.stringify(stored)),
  ];
}

/**
 * Adds a field, empty on every row there is. Its default is set apart
 * (`buildSetDefault`): given here, it would be written on rows nobody
 * changed, with no trace of it (ADR 0254).
 */
export function buildAddColumn(input: {
  table: string;
  column: DdlColumn;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertUserColumn(input.column.name);
  if (!isWritableType(input.column.fieldType)) {
    throw new AppError("invalid_column");
  }
  return ownerCall(
    "tableurdb_add_column",
    input.table,
    input.column.name,
    input.column.fieldType,
    null,
  );
}

export function buildSetDefault(input: {
  table: string;
  column: DdlColumn;
  defaultValue: string | number | boolean | null;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertUserColumn(input.column.name);
  if (input.defaultValue !== null) physicalSqlType(input.column.fieldType);
  return ownerCall(
    "tableurdb_set_column_default",
    input.table,
    input.column.name,
    input.column.fieldType,
    input.defaultValue === null ? null : defaultText(input.defaultValue),
  );
}

export function buildDropColumn(input: {
  table: string;
  column: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  return ownerCall("tableurdb_drop_column", input.table, input.column);
}

/**
 * Gives a table the stamps listed and no other (ADR 0274): the whole list
 * at each call, whichever gesture changed it.
 */
export function buildSetStamps(input: {
  table: string;
  stamps: readonly FieldStamp[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  for (const stamp of input.stamps) {
    assertIdentifier(stamp.column, "column name");
    for (const field of stamp.fields) assertUserColumn(field);
  }
  return ownerCall(
    "tableurdb_set_stamps",
    input.table,
    JSON.stringify(input.stamps),
  );
}

export function buildDropTable(table: string): ParameterizedSql {
  assertIdentifier(table, "table name");
  return ownerCall("tableurdb_drop_table", table);
}

export function buildUniqueIndex(input: {
  table: string;
  column: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertUserColumn(input.column);
  return ownerCall("tableurdb_create_unique_index", input.table, input.column);
}

export function buildDropUniqueIndex(input: {
  table: string;
  column: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  return ownerCall("tableurdb_drop_unique_index", input.table, input.column);
}

/** Adds a nullable foreign key. The target table must already exist. */
export function buildAddForeignKeyColumn(input: {
  table: string;
  column: string;
  targetTable: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertUserColumn(input.column);
  assertIdentifier(input.targetTable, "table name");
  return ownerCall(
    "tableurdb_add_link_column",
    input.table,
    input.column,
    input.targetTable,
  );
}

/**
 * The index of a foreign key column. PostgreSQL makes none of its own: the
 * other side of the link reads the rows that point to each of its rows, and
 * deleting a row clears the ones that pointed to it; without the index both
 * read the whole table.
 */
export function buildForeignKeyIndex(input: {
  table: string;
  column: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertUserColumn(input.column);
  return ownerCall("tableurdb_create_link_index", input.table, input.column);
}

/**
 * The index that finds the rows holding a file, so that serving one never
 * reads the whole table. `concurrently` builds it beside the writes, for a
 * table that already has rows; it cannot run inside a transaction, so not
 * inside a function either: it stays a statement.
 */
export function buildFileIndex(input: {
  table: string;
  column: string;
  concurrently?: boolean;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertUserColumn(input.column);
  if (!input.concurrently) {
    return ownerCall("tableurdb_create_file_index", input.table, input.column);
  }
  return statement(
    `create index concurrently if not exists ${quoteIdent(indexName(input.table, input.column, "gin"))} on ${quoteIdent(input.table)} using gin (${quoteIdent(input.column)})`,
  );
}

/** Removes an index a build left unfinished, without blocking the table. */
export function buildDropIndexConcurrently(name: string): ParameterizedSql {
  assertIdentifier(name, "identifier");
  return statement(`drop index concurrently if exists ${quoteIdent(name)}`);
}

/** The whole-column GIN indexes of a table, and whether each is usable. */
export function buildFileIndexStates(table: string): ParameterizedSql {
  assertIdentifier(table, "table name");
  return {
    text: `select a.attname as "column", c.relname as "name", x.indisvalid as "valid" from pg_index x join pg_class c on c.oid = x.indexrelid join pg_am m on m.oid = c.relam join pg_attribute a on a.attrelid = x.indrelid and a.attnum = x.indkey[0] where x.indrelid = to_regclass($1) and m.amname = 'gin' and x.indnatts = 1 and x.indpred is null`,
    values: [quoteIdent(table)],
  };
}

/** The name of a sort index (ADR 0195): one per field and direction. */
export function sortIndexName(table: string, index: SortIndex): string {
  return indexName(
    table,
    index.column,
    index.direction === "desc" ? "sd" : "sa",
  );
}

/** A field's column, or the last change of chosen fields (ADR 0274). */
function assertSorted(column: string): void {
  if (isStampColumn(column)) assertIdentifier(column, "column name");
  else assertUserColumn(column);
}

/**
 * Builds a sort index through the owner's function, which reads the
 * column's type to index the value as reads order by it. It holds the
 * table's writes while it builds, and waits two seconds at most for them.
 */
export function buildSortIndex(
  table: string,
  index: SortIndex,
): ParameterizedSql {
  assertIdentifier(table, "table name");
  assertSorted(index.column);
  return ownerCall(
    "tableurdb_create_sort_index",
    table,
    index.column,
    index.direction,
  );
}

/** Drops a sort index through the owner's function, which drops nothing else. */
export function buildDropSortIndex(
  table: string,
  name: string,
): ParameterizedSql {
  assertIdentifier(table, "table name");
  assertIdentifier(name, "identifier");
  return ownerCall("tableurdb_drop_sort_index", table, name);
}

/**
 * What a sort index is built on, as the owner's function writes it: the
 * table, then the value, the place and the number. The tables' owner
 * builds it with {@link buildSortIndexConcurrently}, beside the writes.
 */
export function buildSortIndexTarget(
  table: string,
  index: SortIndex,
): ParameterizedSql {
  assertIdentifier(table, "table name");
  assertSorted(index.column);
  return {
    text: `select tableurdb_sort_index_target($1::text, $2::text, $3::text) as "target"`,
    values: [table, index.column, index.direction],
  };
}

/** A sort index built beside the writes, on what the owner's function gave. */
export function buildSortIndexConcurrently(
  name: string,
  target: string,
): ParameterizedSql {
  assertIdentifier(name, "identifier");
  if (!/^ON public\./.test(target)) throw new AppError("invalid_identifier");
  return statement(
    `create index concurrently if not exists ${quoteIdent(name)} ${target}`,
  );
}

/**
 * Every sort index of the instance's tables, whether it is usable, and the
 * size of its table, which says whether the application may build one
 * there while the writes wait.
 */
export function buildSortIndexStates(): ParameterizedSql {
  return statement(
    `select t.relname as "table", c.relname as "name", x.indisvalid as "valid" from pg_index x join pg_class c on c.oid = x.indexrelid join pg_class t on t.oid = x.indrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname ~ '^t_[a-z0-9_]+$' and c.relname ~ '^s[ad]_[a-z0-9_]{1,16}_[0-9a-f]{8}$'`,
  );
}

/** How many bytes each of these tables holds, its rows without their indexes. */
export function buildTableBytes(tables: readonly string[]): ParameterizedSql {
  for (const table of tables) assertIdentifier(table, "table name");
  return {
    text: `select t.name as "table", coalesce(pg_relation_size(to_regclass('public.' || quote_ident(t.name))), 0)::text as "bytes" from unnest($1::text[]) as t(name)`,
    values: [[...tables]],
  };
}

/**
 * Many-to-many junction of row ids, both sides cascading when a row is
 * removed: its primary key covers left→right lookups, a second index on
 * `right_id` the inverse scans of link columns that point the other way.
 */
export function buildCreateJunction(input: {
  junction: string;
  leftTable: string;
  rightTable: string;
}): ParameterizedSql[] {
  assertIdentifier(input.junction, "table name");
  assertIdentifier(input.leftTable, "table name");
  assertIdentifier(input.rightTable, "table name");
  return [
    ownerCall(
      "tableurdb_create_junction",
      input.junction,
      input.leftTable,
      input.rightTable,
    ),
  ];
}
