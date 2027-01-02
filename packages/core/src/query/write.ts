import { ownValue } from "../own-value";
import { ceilingOf, MAX_TABLE_FIELDS } from "../limits";
import { assertCellValue, type CellColumn } from "../cell-values";
import {
  type FieldType,
  isRelationType,
  isWritableType,
  physicalSqlType,
} from "../field-types";
import { storedFromJson } from "./conversion";
import {
  assertIdentifier,
  quoteIdent,
  SqlParams,
  type ParameterizedSql,
} from "./params";
import { AppError } from "../errors";
import type { FieldStamp } from "../field-stamp";
import { newOptionNames, type OptionRename } from "../field-config";
import { compareCodeUnits } from "../text-order";
import { MAX_READ_LIMIT } from "./read";
import { FAR_ROW_NUMBER } from "./snapshot-rows";

export type WriteColumn = CellColumn & { name: string };

type Cell = string | number | boolean | null | readonly string[];

const ROW_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * A state's key, as a status circuit names it (ADR 0124). Which keys a
 * table has, and which moves between them, the database's trigger decides.
 */
const STATUS_KEY = /^[a-z][a-z0-9_]{0,63}$/;

export const MAX_BATCH_ROWS = ceilingOf("write.rows_per_call");

/** A row's place: a decimal, as PostgreSQL's numeric writes it. */
const POSITION = /^-?\d{1,19}(?:\.\d{1,16000})?$/;

/** A row's place, bound as the numeric it is. */
export function bindPosition(params: SqlParams, value: string): string {
  if (!POSITION.test(value)) {
    throw new AppError("invalid_place");
  }
  return `${params.bind(value)}::numeric`;
}

/** A row's sequence number, as `tableurdb_seq` keeps it. */
const SEQ = /^[1-9]\d{0,18}$/;

/**
 * A sequence number a row keeps from where it came from (a snapshot), bound
 * as the bigint it is.
 */
function bindSeq(params: SqlParams, value: string): string {
  if (!SEQ.test(value)) {
    throw new AppError("invalid_body");
  }
  return `${params.bind(value)}::bigint`;
}

export function assertRowId(value: string): void {
  if (!ROW_ID.test(value)) {
    throw new AppError("invalid_row_id");
  }
}

/** When and by whom a row was written, as a copy of it keeps them. */
export type KeptRowStamp = {
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
  /** The last change of chosen fields, by the column that keeps it. */
  fields?: Readonly<Record<string, string | null>> | undefined;
};

const ROW_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const STAMP_FIELDS = [
  `"tableurdb_created_at"`,
  `"tableurdb_updated_at"`,
  `"tableurdb_created_by"`,
  `"tableurdb_updated_by"`,
];
const STAMP_ALIASES = [`"kc"`, `"ku"`, `"kb"`, `"kw"`];

/**
 * A row's kept dates and authors, bound in the order of `STAMP_FIELDS`, then
 * those of its chosen fields, in the order of `followed`.
 */
function bindStamp(
  params: SqlParams,
  stamp: KeptRowStamp,
  followed: readonly FieldStamp[] = [],
): string[] {
  const instant = (value: string) => {
    if (!ROW_INSTANT.test(value)) throw new AppError("invalid_body");
    return `${params.bind(value)}::timestamptz`;
  };
  const author = (value: string | null) => {
    if (value === null) return "null::uuid";
    assertRowId(value);
    return `${params.bind(value)}::uuid`;
  };
  return [
    instant(stamp.createdAt),
    instant(stamp.updatedAt),
    author(stamp.createdBy),
    author(stamp.updatedBy),
    ...followed.map(({ column, keeps }) => {
      const value = ownValue(stamp.fields ?? {}, column) ?? null;
      if (keeps === "by") return author(value);
      return value === null ? "null::timestamptz" : instant(value);
    }),
  ];
}

/** The columns `bindStamp` fills, quoted. */
function stampFields(followed: readonly FieldStamp[] = []): string[] {
  return [
    ...STAMP_FIELDS,
    ...followed.map(({ column }) => {
      assertIdentifier(column, "column name");
      return quoteIdent(column);
    }),
  ];
}

export function assertIdList(ids: readonly string[], max = 10_000): void {
  if (ids.length < 1 || ids.length > max) {
    throw new AppError("invalid_limit");
  }
  for (const id of ids) {
    assertRowId(id);
  }
}

/** Bound value for a column, cast to its SQL type. Arrays travel as JSON. */
function bindCell(params: SqlParams, column: WriteColumn, value: Cell): string {
  if (value === null) {
    return "null";
  }
  const sqlType = physicalSqlType(column.fieldType);
  if (Array.isArray(value)) {
    return `array(select jsonb_array_elements_text(${params.bind(JSON.stringify(value))}::text::jsonb))::${sqlType}`;
  }
  return `${params.bind(value)}::${sqlType}`;
}

function assignments(
  params: SqlParams,
  columns: readonly WriteColumn[],
  values: Readonly<Record<string, Cell>>,
  // A list of rows needs each null in its field's type: PostgreSQL would
  // read a column of bare nulls as text.
  options: { typedNulls?: boolean } = {},
): Array<{ name: string; sql: string }> {
  const keys = Object.keys(values);
  if (keys.length > MAX_TABLE_FIELDS) {
    throw new AppError("invalid_column_count");
  }
  const known = new Map(columns.map((column) => [column.name, column]));
  return keys.map((key) => {
    assertIdentifier(key, "column name");
    const column = known.get(key);
    if (!column) {
      throw new AppError("unknown_column", key);
    }
    if (isRelationType(column.fieldType)) {
      throw new AppError("invalid_relation");
    }
    const value = ownValue(values, key) ?? null;
    assertCellValue(column, value);
    if (!isWritableType(column.fieldType)) {
      throw new AppError("invalid_column");
    }
    return {
      name: quoteIdent(key),
      sql:
        value === null && options.typedNulls
          ? `null::${physicalSqlType(column.fieldType)}`
          : bindCell(params, column, value),
    };
  });
}

export function buildInsert(input: {
  table: string;
  columns: readonly WriteColumn[];
  values: Readonly<Record<string, Cell>>;
  /** Where the row goes in the table's order (`row-order.ts`). */
  position?: string | undefined;
  /** The sequence number the row keeps; the sequence's next by default. */
  seq?: string | undefined;
  /** The dates and authors the row keeps, from a copy made here. */
  stamp?: KeptRowStamp | undefined;
  /** The columns of the table that keep the last change of chosen fields. */
  followed?: readonly FieldStamp[] | undefined;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  const params = new SqlParams();
  const assigned = assignments(params, input.columns, input.values);
  if (input.position !== undefined) {
    assigned.push({
      name: `"tableurdb_position"`,
      sql: bindPosition(params, input.position),
    });
  }
  if (input.seq !== undefined) {
    assigned.push({ name: `"tableurdb_seq"`, sql: bindSeq(params, input.seq) });
  }
  if (input.stamp) {
    const names = stampFields(input.followed);
    bindStamp(params, input.stamp, input.followed).forEach((sql, index) => {
      assigned.push({ name: names[index] ?? "", sql });
    });
  }
  if (assigned.length === 0) {
    return {
      text: `insert into ${quoteIdent(input.table)} default values returning "id"`,
      values: [],
    };
  }
  return {
    text: `insert into ${quoteIdent(input.table)} (${assigned.map((item) => item.name).join(", ")}) values (${assigned.map((item) => item.sql).join(", ")}) returning "id"`,
    values: params.values,
  };
}

/**
 * The most bound values one INSERT of many rows carries: well under the
 * 65,535 the protocol allows a statement.
 */
const MAX_INSERT_PARAMS = 20_000;

/**
 * One INSERT for rows that all set the same fields. The rows go in, and
 * their ids come back, in the order given: the rows are numbered and the
 * INSERT reads them sorted, which is the order PostgreSQL then gives each
 * its id and its sequence number.
 */
export function buildInsertMany(input: {
  table: string;
  columns: readonly WriteColumn[];
  rows: ReadonlyArray<Readonly<Record<string, Cell>>>;
  /** Where each row goes in the table's order, one per row. */
  positions?: readonly string[] | undefined;
  /** The sequence number each row keeps, one per row. */
  seqs?: readonly string[] | undefined;
  /** The dates and authors each row keeps, one per row. */
  stamps?: readonly KeptRowStamp[] | undefined;
  /** The columns of the table that keep the last change of chosen fields. */
  followed?: readonly FieldStamp[] | undefined;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  const first = input.rows[0];
  if (!first || input.rows.length > MAX_BATCH_ROWS) {
    throw new AppError("invalid_limit");
  }
  const names = Object.keys(first);
  if (names.length === 0) {
    throw new AppError("no_columns");
  }
  const { positions, seqs, stamps, followed } = input;
  if (positions && positions.length !== input.rows.length) {
    throw new AppError("invalid_place");
  }
  if (seqs && seqs.length !== input.rows.length) {
    throw new AppError("invalid_body");
  }
  if (stamps && stamps.length !== input.rows.length) {
    throw new AppError("invalid_body");
  }
  const params = new SqlParams();
  let fields: string[] = [];
  const tuples = input.rows.map((values, index) => {
    if (
      Object.keys(values).length !== names.length ||
      names.some((name) => !Object.hasOwn(values, name))
    ) {
      throw new AppError("invalid_column_count");
    }
    const assigned = assignments(
      params,
      input.columns,
      Object.fromEntries(
        names.map((name) => [name, ownValue(values, name) ?? null]),
      ),
      { typedNulls: true },
    );
    fields = assigned.map((item) => item.name);
    const position = positions
      ? [bindPosition(params, positions[index] ?? "")]
      : [];
    const seq = seqs ? [bindSeq(params, seqs[index] ?? "")] : [];
    const stamp = stamps?.[index]
      ? bindStamp(params, stamps[index], followed)
      : [];
    return `(${[...assigned.map((item) => item.sql), ...position, ...seq, ...stamp, String(index)].join(", ")})`;
  });
  const aliases = names.map((_, index) => `"c${String(index)}"`);
  if (positions) {
    fields.push(`"tableurdb_position"`);
    aliases.push(`"cp"`);
  }
  if (seqs) {
    fields.push(`"tableurdb_seq"`);
    aliases.push(`"cs"`);
  }
  if (stamps) {
    fields.push(...stampFields(followed));
    aliases.push(
      ...STAMP_ALIASES,
      ...(followed ?? []).map((_, index) => `"k${String(index)}"`),
    );
  }
  return {
    text: `insert into ${quoteIdent(input.table)} (${fields.join(", ")}) select ${aliases.join(", ")} from (values ${tuples.join(", ")}) as r (${[...aliases, '"n"'].join(", ")}) order by "n" returning "id"`,
    values: params.values,
  };
}

/** The fields a row sets, whatever the order it names them in. */
function shapeOf(values: Readonly<Record<string, Cell>>): string {
  return Object.keys(values).sort(compareCodeUnits).join("\u0000");
}

/**
 * The INSERTs that write some rows, in their order. Rows that follow each
 * other and set the same fields share one statement, within the bound on
 * its values: an import of a thousand rows is a few statements, not a
 * thousand. `rows` says how many ids each statement gives back.
 */
export function buildInserts(input: {
  table: string;
  columns: readonly WriteColumn[];
  rows: ReadonlyArray<Readonly<Record<string, Cell>>>;
  /** Where each row goes in the table's order; the sequence's next by default. */
  positions?: readonly string[] | undefined;
  /** The sequence number each row keeps; the sequence's next by default. */
  seqs?: readonly string[] | undefined;
  /** The dates and authors each row keeps, from a copy made here. */
  stamps?: readonly KeptRowStamp[] | undefined;
  /** The columns of the table that keep the last change of chosen fields. */
  followed?: readonly FieldStamp[] | undefined;
}): Array<{ statement: ParameterizedSql; rows: number }> {
  const { table, columns, positions, seqs, stamps, followed } = input;
  if (positions && positions.length !== input.rows.length) {
    throw new AppError("invalid_place");
  }
  if (seqs && seqs.length !== input.rows.length) {
    throw new AppError("invalid_body");
  }
  if (stamps && stamps.length !== input.rows.length) {
    throw new AppError("invalid_body");
  }
  const statements: Array<{ statement: ParameterizedSql; rows: number }> = [];
  let run: Array<Readonly<Record<string, Cell>>> = [];
  let start = 0;
  let shape = "";
  let bound = 0;
  const flush = () => {
    if (run.length === 0) return;
    const placed = positions?.slice(start, start + run.length);
    const numbered = seqs?.slice(start, start + run.length);
    const stamped = stamps?.slice(start, start + run.length);
    statements.push({
      statement:
        shape === ""
          ? // A row that sets nothing takes every default but its place.
            buildInsert({
              table,
              columns,
              values: {},
              position: placed?.[0],
              seq: numbered?.[0],
              stamp: stamped?.[0],
              followed,
            })
          : buildInsertMany({
              table,
              columns,
              rows: run,
              positions: placed,
              seqs: numbered,
              stamps: stamped,
              followed,
            }),
      rows: run.length,
    });
    start += run.length;
    run = [];
    bound = 0;
  };
  for (const values of input.rows) {
    const next = shapeOf(values);
    const cells =
      Object.values(values).filter((value) => value !== null).length +
      (positions ? 1 : 0) +
      (seqs ? 1 : 0) +
      (stamps ? STAMP_FIELDS.length + (followed?.length ?? 0) : 0);
    if (
      next !== shape ||
      next === "" ||
      run.length >= MAX_BATCH_ROWS ||
      bound + cells > MAX_INSERT_PARAMS
    ) {
      flush();
    }
    shape = next;
    run.push(values);
    bound += cells;
  }
  flush();
  return statements;
}

export function buildUpdate(input: {
  table: string;
  columns: readonly WriteColumn[];
  id: string;
  values: Readonly<Record<string, Cell>>;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertRowId(input.id);
  const params = new SqlParams();
  const assigned = assignments(params, input.columns, input.values);
  if (assigned.length === 0) {
    throw new AppError("no_columns");
  }
  const id = params.bind(input.id);
  return {
    text: `update ${quoteIdent(input.table)} set ${assigned.map((item) => `${item.name} = ${item.sql}`).join(", ")} where "id" = ${id}::uuid returning "id"`,
    values: params.values,
  };
}

/** The locked row's columns, to compare with what the person still sees. */
export function buildReadCells(input: {
  table: string;
  id: string;
  columns: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertRowId(input.id);
  if (input.columns.length < 1 || input.columns.length > MAX_TABLE_FIELDS) {
    throw new AppError("invalid_limit");
  }
  for (const column of input.columns) {
    assertIdentifier(column, "column name");
  }
  const params = new SqlParams();
  return {
    text: `select ${input.columns.map((column) => quoteIdent(column)).join(", ")} from ${quoteIdent(input.table)} where "id" = ${params.bind(input.id)}::uuid`,
    values: params.values,
  };
}

export function buildDelete(input: {
  table: string;
  id: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertRowId(input.id);
  return {
    text: `delete from ${quoteIdent(input.table)} where "id" = $1 returning "id"`,
    values: [input.id],
  };
}

export function buildReadStatus(input: {
  table: string;
  id: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertRowId(input.id);
  return {
    text: `select "tableurdb_status" from ${quoteIdent(input.table)} where "id" = $1 for update`,
    values: [input.id],
  };
}

/**
 * Locks some rows and reads their statuses in one statement. The rows are
 * locked in the order of their ids, so two writers that take the same rows
 * never wait on each other in a circle.
 */
export function buildReadStatuses(input: {
  table: string;
  ids: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdList(input.ids);
  const params = new SqlParams();
  return {
    text: `select "id", "tableurdb_status" from ${quoteIdent(input.table)} where "id" = any(${params.bindTextArray(input.ids)}::uuid[]) order by "id" for update`,
    values: params.values,
  };
}

/**
 * The row that holds each of these values in a field that keeps each value
 * once: one line a value, in their order (`n`, from 1), with the row's id or
 * null, and the first of the values equal to it (`first`), which is itself
 * unless one is given twice. The values are compared as the field's index
 * compares them, a number as a number and a day as a day.
 */
export function buildMatchKeys(input: {
  table: string;
  column: WriteColumn;
  values: ReadonlyArray<string | number>;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column.name, "column name");
  if (input.values.length < 1 || input.values.length > MAX_READ_LIMIT) {
    throw new AppError("invalid_limit");
  }
  for (const value of input.values) assertCellValue(input.column, value);
  const params = new SqlParams();
  const values = params.bindTextArray(input.values.map(String));
  const type = physicalSqlType(input.column.fieldType);
  return {
    text: `select k."n"::int as "n", (min(k."n") over (partition by k."v"))::int as "first", t."id" from (select g."v"::${type} as "v", g."n" from unnest(${values}) with ordinality as g("v", "n")) k left join ${quoteIdent(input.table)} t on t.${quoteIdent(input.column.name)} = k."v" order by k."n"`,
    values: params.values,
  };
}

export function buildSetStatus(input: {
  table: string;
  id: string;
  status: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertRowId(input.id);
  if (!STATUS_KEY.test(input.status)) {
    throw new AppError("invalid_status");
  }
  return {
    text: `update ${quoteIdent(input.table)} set "tableurdb_status" = $1 where "id" = $2 returning "id"`,
    values: [input.status, input.id],
  };
}

/** A cell `c.v` of the trail, as JSON a reader takes without rounding it. */
const HELD_CELL = `case jsonb_typeof(c.v) when 'number' then to_jsonb(c.v #>> '{}') when 'object' then to_jsonb(c.v::text) when 'array' then case when exists (select 1 from jsonb_array_elements(c.v) i where jsonb_typeof(i) <> 'string') then to_jsonb(c.v::text) else c.v end else c.v end`;

/**
 * A change as the trail numbers it: a transaction of the server's. A store
 * restored in another cluster keeps its numbers, and is given them again:
 * one names the last transaction that had it.
 */
export const CHANGE_ID = /^[1-9]\d{0,18}$/;

/**
 * What the `delete` events of the trail hold in these fields, as JSON a
 * reader can take without rounding anything: a number and a document as
 * their exact text, a list of names as it is.
 */
export function buildReadHeldCells(input: {
  events: readonly string[];
  columns: readonly string[];
}): ParameterizedSql {
  assertIdList(input.events);
  for (const name of input.columns) assertIdentifier(name, "column name");
  const params = new SqlParams();
  const events = params.bindTextArray(input.events);
  const names = params.bindTextArray(input.columns);
  return {
    text: `select e."id" as "event", (select jsonb_object_agg(c.k, ${HELD_CELL}) from jsonb_each(e."old_value") c(k, v) where c.k = any(${names})) as "held" from "audit_events" e where e."id" = any(${events}::uuid[]) and e."action" = 'delete'`,
    values: params.values,
  };
}

/**
 * What a table's rows held before and after the writes of the trail that
 * `of` names, in the order they were made: one event of one row, or what one
 * account changed in one call of the API (ADR 0255). Each cell is given as
 * `buildReadHeldCells` gives it.
 */
export function buildReadWrites(input: {
  tableId: string;
  of: { event: string; row: string } | { change: string; userId: string };
}): ParameterizedSql {
  const { of } = input;
  if ("change" in of && !CHANGE_ID.test(of.change)) {
    throw new AppError("not_found");
  }
  const params = new SqlParams();
  const table = params.bind(input.tableId);
  const held = (payload: string) =>
    `(select jsonb_object_agg(c.k, ${HELD_CELL}) from jsonb_each(case when jsonb_typeof(${payload}) = 'object' then ${payload} end) c(k, v))`;
  const ofChange = (change: string, userId: string) =>
    `e."xact_id" = ${change}::xid8 and e."occurred_at" = (select l."occurred_at" from "audit_events" l where l."table_id" = ${table}::uuid and l."xact_id" = ${change}::xid8 order by l."write_order" desc nulls last limit 1) and e."user_id" = ${userId}::uuid and e."source" = 'api' and e."record_id" is not null and e."write_order" is not null`;
  const which =
    "event" in of
      ? `e."id" = ${params.bind(of.event)}::uuid and e."record_id" = ${params.bind(of.row)}::uuid`
      : ofChange(params.bind(of.change), params.bind(of.userId));
  return {
    text: `select e."id" as "event", e."record_id" as "row", e."action"::text as "action", ${held('e."old_value"')} as "before", ${held('e."new_value"')} as "after" from "audit_events" e where e."table_id" = ${table}::uuid and ${which} order by e."write_order"`,
    values: params.values,
  };
}

/**
 * How the rows of a table, this one or another, name rows: by a key each
 * holds, or through a junction with the one that names on its left.
 */
export type NamedBy = {
  /** The table of the rows that name, and the field that does. */
  tableId: string;
  field: string;
} & ({ table: string } | { junction: string });

/**
 * Whether a row still names `r` by a write that `counts` accepts (`e`). Its
 * own trail says who linked it: that of `r` says nothing of it where its
 * table has no field for the other side.
 */
function namedSince(
  params: SqlParams,
  by: readonly NamedBy[],
  counts: string,
): string[] {
  return by.map((link) => {
    assertIdentifier(link.field, "column name");
    assertIdentifier(
      "junction" in link ? link.junction : link.table,
      "table name",
    );
    const from =
      "junction" in link
        ? `(select j."left_id" as "id" from ${quoteIdent(link.junction)} j where j."right_id" = r."id")`
        : `(select k."id" from ${quoteIdent(link.table)} k where k.${quoteIdent(link.field)} = r."id")`;
    const field = `${params.bind(link.field)}::text`;
    // A key, a list of ids, or what joined a long one (`linkChange`).
    const holds = (side: string) =>
      `lower((${side})::text)::jsonb @> to_jsonb(r."id"::text)`;
    return `exists (select 1 from ${from} h join "audit_events" e on e."table_id" = ${params.bind(link.tableId)}::uuid and e."record_id" = h."id" where ${holds(`coalesce(e."new_value" -> ${field} -> 'added', e."new_value" -> ${field})`)} and (${holds(`e."old_value" -> ${field}`)}) is not true and ${counts})`;
  });
}

/**
 * Whether what `e` wrote in a row of `table` came of a change of the table's
 * fields, under the name of who made it, and is work of nobody's on the row: an
 * option renamed, a field converted. Kept in one transaction with what the
 * field became, or, of a long conversion, under its own source. Its number
 * alone does not say which (`CHANGE_ID`).
 */
const ofItsFields = (table: string): string =>
  `(e."source" = 'conversion' or (e."xact_id", e."occurred_at") in (select f."xact_id", f."occurred_at" from "data_columns" c join "audit_events" f on f."action" = 'catalog' and f."catalog_table" = 'data_columns' and coalesce(f."new_value" ->> 'id', f."old_value" ->> 'id') = c."id"::text where c."table_id" = ${table}::uuid))`;

/**
 * Whether another write has touched one of these rows since a change: one
 * line when it has. A row written by the change was locked until it was
 * kept, so whatever touched it since took a later place on the trail. An
 * event whose old value holds `note` only keeps the links of a row in the
 * trash, and wrote nothing of the row; nor does a change of the table's fields
 * (`ofItsFields`). A row that another has named since (`namedBy`) is touched
 * too.
 */
export function buildFindLaterWrite(input: {
  tableId: string;
  rowIds: readonly string[];
  change: string;
  note: string;
  namedBy?: readonly NamedBy[];
}): ParameterizedSql {
  assertIdList(input.rowIds);
  if (!CHANGE_ID.test(input.change)) throw new AppError("not_found");
  const params = new SqlParams();
  const table = params.bind(input.tableId);
  const rows = params.bindTextArray(input.rowIds);
  const change = `${params.bind(input.change)}::xid8`;
  const since = `e."xact_id" <> pg_current_xact_id() and e."write_order" > (select max(w."write_order") from "audit_events" w where w."table_id" = ${table}::uuid and w."xact_id" = ${change})`;
  const own = `select 1 as "later" from "audit_events" e where e."table_id" = ${table}::uuid and e."record_id" = any(${rows}::uuid[]) and ${since} and jsonb_exists(e."old_value", ${params.bind(input.note)}) is not true and ${ofItsFields(table)} is not true`;
  const named = namedSince(
    params,
    input.namedBy ?? [],
    `${since} and e."xact_id" <> ${change}`,
  ).map(
    (found) =>
      ` union all select 1 from unnest(${rows}::uuid[]) as r("id") where ${found}`,
  );
  return { text: `${own}${named.join("")} limit 1`, values: params.values };
}

/**
 * Of these rows, those someone else has worked on since each came in the
 * table, added or put back, which is work of theirs too: a write of another
 * account on the trail, of the row or of one that names it (`namedBy`), an
 * answer a form's visitor gave, or a comment. What an automation wrote is
 * nobody's work: it may fill in every row that is added. Nor is what a change of
 * the table's fields wrote there (`ofItsFields`).
 */
export function buildFindOthersWork(input: {
  tableId: string;
  rowIds: readonly string[];
  userId: string;
  namedBy: readonly NamedBy[];
}): ParameterizedSql {
  assertIdList(input.rowIds);
  const params = new SqlParams();
  const table = params.bind(input.tableId);
  const rows = params.bindTextArray(input.rowIds);
  const me = params.bind(input.userId);
  const theirs = `e."write_order" >= came."place" and (e."user_id" <> ${me}::uuid or starts_with(e."source", 'form:')) and starts_with(e."source", 'automation:') is not true`;
  const worked = [
    `exists (select 1 from "audit_events" e where e."table_id" = ${table}::uuid and e."record_id" = r."id" and ${theirs} and ${ofItsFields(table)} is not true)`,
    `exists (select 1 from "comments" c where c."table_id" = ${table}::uuid and c."row_id" = r."id"::text and c."author_id" <> ${me}::uuid and c."deleted_at" is null and c."created_at" > came."at")`,
    ...namedSince(params, input.namedBy, theirs),
  ];
  return {
    text: `select r."id"::text as "id" from unnest(${rows}::uuid[]) as r("id") cross join lateral (select coalesce(max(i."write_order"), 0) as "place", coalesce(max(i."occurred_at"), '-infinity') as "at" from "audit_events" i where i."table_id" = ${table}::uuid and i."record_id" = r."id" and i."action" = 'insert') came where ${worked.join(" or ")}`,
    values: params.values,
  };
}

/**
 * Of these rows, those someone else has moved by hand since a change that
 * moved them.
 */
export function buildFindOthersMoves(input: {
  tableId: string;
  rowIds: readonly string[];
  change: string;
  userId: string;
}): ParameterizedSql {
  assertIdList(input.rowIds);
  if (!CHANGE_ID.test(input.change)) throw new AppError("not_found");
  const params = new SqlParams();
  const table = params.bind(input.tableId);
  const rows = params.bindTextArray(input.rowIds);
  const change = params.bind(input.change);
  return {
    text: `select distinct e."record_id"::text as "id" from "audit_events" e where e."table_id" = ${table}::uuid and e."record_id" = any(${rows}::uuid[]) and e."action" = 'update' and e."user_id" <> ${params.bind(input.userId)}::uuid and e."old_value" -> 'tableurdb_position' is distinct from e."new_value" -> 'tableurdb_position' and e."write_order" > (select max(m."write_order") from "audit_events" m where m."table_id" = e."table_id" and m."record_id" = e."record_id" and m."xact_id" = ${change}::xid8)`,
    values: params.values,
  };
}

/**
 * The rows whose file fields hold each of `keys`, a thousand a key at most:
 * each key is looked up on its own, through the fields' index.
 */
export function buildReadFileHolders(input: {
  table: string;
  columns: readonly string[];
  keys: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  if (input.columns.length < 1 || input.keys.length < 1) {
    throw new AppError("invalid_limit");
  }
  for (const name of input.columns) assertIdentifier(name, "column name");
  const params = new SqlParams();
  const keys = params.bindTextArray(input.keys);
  const held = input.columns
    .map((name) => `${quoteIdent(name)} @> array[k."key"]`)
    .join(" or ");
  return {
    text: `select k."key", h."id" from unnest(${keys}) as k("key") cross join lateral (select "id" from ${quoteIdent(input.table)} where ${held} limit ${MAX_READ_LIMIT}) h`,
    values: params.values,
  };
}

/**
 * Which of these files a row's own field held before, by the change trail:
 * each is asked of the one row and the one field it is named with.
 */
export function buildReadFilesHeld(input: {
  tableId: string;
  files: ReadonlyArray<{ rowId: string; field: string; key: string }>;
}): ParameterizedSql {
  assertRowId(input.tableId);
  if (input.files.length < 1) throw new AppError("invalid_limit");
  for (const { rowId, field } of input.files) {
    assertRowId(rowId);
    assertIdentifier(field, "column name");
  }
  const params = new SqlParams();
  const files = params.bind(JSON.stringify(input.files));
  const table = params.bind(input.tableId);
  return {
    text: `select f."rowId", f."field", f."key" from jsonb_to_recordset(${files}::text::jsonb) as f("rowId" uuid, "field" text, "key" text) where exists (select 1 from "audit_events" e where e."table_id" = ${table}::uuid and e."record_id" = f."rowId" and (e."old_value" -> f."field") ? f."key")`,
    values: params.values,
  };
}

/** How many of a cell's earlier values are looked through for one. */
const CELL_VALUES_READ = 50;

/**
 * What these cells held before each of their latest writes (`held`), and what
 * it left there (`left`), the last first, by the trail of the table or, for a
 * `client`'s, of what was written there through TableurDB, since a row was last
 * added under that key: before it, another had it. One put back from the trash
 * is the one it was. A cell is given as `buildReadHeldCells` gives it.
 */
export function buildReadCellsHeld(input: {
  tableId: string;
  client: boolean;
  cells: ReadonlyArray<{ rowId: string; field: string }>;
}): ParameterizedSql {
  assertRowId(input.tableId);
  if (input.cells.length < 1) throw new AppError("invalid_limit");
  for (const { rowId, field } of input.cells) {
    if (!input.client) assertRowId(rowId);
    assertIdentifier(field, "column name");
  }
  const params = new SqlParams();
  const cells = params.bind(JSON.stringify(input.cells));
  const table = params.bind(input.tableId);
  const rows = input.client
    ? params.bindTextArray([...new Set(input.cells.map(({ rowId }) => rowId))])
    : "";
  // A row added names its key once it has one: its write's step says it.
  const added = input.client
    ? ` left join (select s."detail" ->> 'rowId' as "rowId", max(i."write_order") as "place" from "external_writes" i join "external_write_steps" s on s."write_id" = i."id" and s."step" = 'applied' where i."table_id" = ${table}::uuid and i."action" = 'insert' and i."restores" is null and s."detail" ->> 'rowId' = any(${rows}) group by 1) came on came."rowId" = f."rowId"`
    : "";
  const writes = input.client
    ? `"external_writes" e where e."table_id" = ${table}::uuid and e."row_id" = f."rowId" and not exists (select 1 from "external_write_steps" s where s."write_id" = e."id" and s."step" = 'abandoned') and (came."place" is null or e."write_order" > came."place")`
    : `"audit_events" e where e."table_id" = ${table}::uuid and e."record_id" = f."rowId"::uuid`;
  const cell = (side: string) =>
    `(select ${HELD_CELL} from (values (h."${side}")) c(v)) as "${side}"`;
  return {
    text: `select f."rowId", f."field", h."event", ${cell("held")}, ${cell("left")} from jsonb_to_recordset(${cells}::text::jsonb) as f("rowId" text, "field" text)${added} cross join lateral (select e."id" as "event", e."write_order", e."old_value" -> f."field" as "held", e."new_value" -> f."field" as "left" from ${writes} and jsonb_exists(e."old_value", f."field") order by e."write_order" desc nulls last limit ${CELL_VALUES_READ}) h order by h."write_order" desc nulls last`,
    values: params.values,
  };
}

/**
 * Re-inserts a deleted row from the `delete` event of the trail that kept
 * it (`old_value`), keeping its id, sequence number, place, and creation
 * stamp. A place another row took meanwhile stays that row's: this one
 * comes just after it, since rows of one place leave no room between them
 * (`tableurdb_row_positions`). It always comes back as a draft. Columns that
 * no longer exist are ignored; new ones stay null. `values` are its fields
 * as they read now (`restoredCell`), a number as its exact text.
 */
export function buildRestoreRow(input: {
  table: string;
  columns: ReadonlyArray<{ name: string; fieldType: FieldType }>;
  /** What the table keeps of the last change of chosen fields (ADR 0274). */
  stamps?: readonly FieldStamp[];
  values: Readonly<Record<string, unknown>>;
  /** The row. */
  id: string;
  /** The event of the trail that holds it as it was deleted. */
  event: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertRowId(input.id);
  assertRowId(input.event);
  for (const column of input.columns) {
    assertIdentifier(column.name, "column name");
  }
  const stamps = input.stamps ?? [];
  for (const stamp of stamps) assertIdentifier(stamp.column, "column name");
  const list = [
    "id",
    "tableurdb_seq",
    "tableurdb_created_at",
    "tableurdb_created_by",
    ...stamps.map((stamp) => stamp.column),
    ...input.columns.map((column) => column.name),
    "tableurdb_position",
  ]
    .map(quoteIdent)
    .join(", ");
  // A row deleted before rows had a place of their own stood at its
  // sequence number. A number or a place nothing can follow is not given
  // back: the row takes the next one.
  const table = quoteIdent(input.table);
  const seq = `(s."o" ->> 'tableurdb_seq')::bigint`;
  const place = `coalesce((s."o" ->> 'tableurdb_position')::numeric, (s."o" ->> 'tableurdb_seq')::numeric)`;
  const row = [
    `(s."o" ->> 'id')::uuid`,
    `case when ${seq} <= ${FAR_ROW_NUMBER} then ${seq} else nextval(pg_get_serial_sequence('${table}', 'tableurdb_seq')) end`,
    `(s."o" ->> 'tableurdb_created_at')::timestamptz`,
    `(s."o" ->> 'tableurdb_created_by')::uuid`,
    ...stamps.map(
      ({ column, keeps }) =>
        `(s."o" ->> '${column}')::${keeps === "at" ? "timestamptz" : "uuid"}`,
    ),
    ...input.columns.map(({ name, fieldType }) =>
      storedFromJson(fieldType, `g."v" -> '${name}'`),
    ),
    `case when abs(p."at") > ${FAR_ROW_NUMBER} then nextval('tableurdb_row_position') when exists (select 1 from ${table} t where t."tableurdb_position" = p."at") then (tableurdb_row_positions(p."at", (select min(n."tableurdb_position") from ${table} n where n."tableurdb_position" > p."at"), 1))[1] else p."at" end`,
  ].join(", ");
  return {
    text: `with "held" as (select e."old_value" as "o" from "audit_events" e where e."id" = $1::uuid and e."record_id" = $2::uuid and e."action" = 'delete'), "given" as (select $3::text::jsonb as "v") insert into ${table} (${list}) select ${row} from "held" s cross join "given" g cross join lateral (select ${place} as "at") p returning "id"`,
    values: [input.event, input.id, JSON.stringify(input.values)],
  };
}

/** The number a table's next row would take, read and not drawn. */
export function buildNextRowNumber(table: string): ParameterizedSql {
  assertIdentifier(table, "table name");
  return {
    text: `select coalesce(pg_sequence_last_value(pg_get_serial_sequence($1, 'tableurdb_seq')::regclass), 0) + 1 as "n"`,
    values: [quoteIdent(table)],
  };
}

export function buildExistingIds(input: {
  table: string;
  ids: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdList(input.ids);
  return {
    text: `select "id" from ${quoteIdent(input.table)} where "id" = any(array(select jsonb_array_elements_text($1::text::jsonb)::uuid))`,
    values: [JSON.stringify(input.ids)],
  };
}

export function buildSetLink(input: {
  table: string;
  column: string;
  rowId: string;
  targetId: string | null;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  assertRowId(input.rowId);
  if (input.targetId !== null) {
    assertRowId(input.targetId);
  }
  return {
    text: `update ${quoteIdent(input.table)} set ${quoteIdent(input.column)} = $1 where "id" = $2 returning "id"`,
    values: [input.targetId, input.rowId],
  };
}

/** Inverse one-to-many: the rows of `table` whose foreign key points at `targetId`. */
export function buildReadReferencing(input: {
  table: string;
  column: string;
  targetId: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  assertRowId(input.targetId);
  return {
    text: `select "id", "tableurdb_status" from ${quoteIdent(input.table)} where ${quoteIdent(input.column)} = $1 order by "id" for update`,
    values: [input.targetId],
  };
}

/** The rows of `table` that point at `targetId`, read without locking them. */
export function buildReadReferencingIds(input: {
  table: string;
  column: string;
  targetId: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  assertRowId(input.targetId);
  return {
    text: `select "id" from ${quoteIdent(input.table)} where ${quoteIdent(input.column)} = $1 order by "id"`,
    values: [input.targetId],
  };
}

/** Rows locked together, each with its status and the key it holds. */
export function buildReadHolders(input: {
  table: string;
  column: string;
  ids: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  assertIdList(input.ids);
  const params = new SqlParams();
  return {
    text: `select "id", "tableurdb_status", ${quoteIdent(input.column)} as "key" from ${quoteIdent(input.table)} where "id" = any(${params.bindTextArray(input.ids)}::uuid[]) order by "id" for update`,
    values: params.values,
  };
}

/** Sets one foreign key on several rows, or clears it, in one statement. */
export function buildSetForeignKeys(input: {
  table: string;
  column: string;
  ids: readonly string[];
  targetId: string | null;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  assertIdList(input.ids);
  if (input.targetId !== null) assertRowId(input.targetId);
  const params = new SqlParams();
  const target = params.bind(input.targetId);
  return {
    text: `update ${quoteIdent(input.table)} set ${quoteIdent(input.column)} = ${target}::uuid where "id" = any(${params.bindTextArray(input.ids)}::uuid[]) returning "id"`,
    values: params.values,
  };
}

/** Takes some links of one row out of a junction. */
export function buildRemoveLinks(input: {
  junction: string;
  side: "left_id" | "right_id";
  id: string;
  ids: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.junction, "table name");
  assertRowId(input.id);
  assertIdList(input.ids);
  const far = input.side === "left_id" ? "right_id" : "left_id";
  const params = new SqlParams();
  const own = params.bind(input.id);
  return {
    text: `delete from ${quoteIdent(input.junction)} where "${input.side}" = ${own}::uuid and "${far}" = any(${params.bindTextArray(input.ids)}::uuid[])`,
    values: params.values,
  };
}

export function buildInsertLinks(input: {
  junction: string;
  leftIds: readonly string[];
  rightIds: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.junction, "table name");
  if (input.leftIds.length !== input.rightIds.length) {
    throw new AppError("invalid_link");
  }
  assertIdList(input.leftIds);
  assertIdList(input.rightIds);
  return {
    text: `insert into ${quoteIdent(input.junction)} ("left_id", "right_id") select l::uuid, r::uuid from unnest(array(select jsonb_array_elements_text($1::text::jsonb)), array(select jsonb_array_elements_text($2::text::jsonb))) as pairs(l, r) on conflict do nothing`,
    values: [JSON.stringify(input.leftIds), JSON.stringify(input.rightIds)],
  };
}

/** The links of several rows of one side of a junction, in one read. */
export function buildReadJunctionRows(input: {
  junction: string;
  side: "left_id" | "right_id";
  ids: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.junction, "table name");
  assertIdList(input.ids);
  const params = new SqlParams();
  return {
    text: `select "left_id", "right_id" from ${quoteIdent(input.junction)} where "${input.side}" = any(${params.bindTextArray(input.ids)}::uuid[])`,
    values: params.values,
  };
}

export function buildReadJunction(input: {
  junction: string;
  side: "left_id" | "right_id";
  id: string;
}): ParameterizedSql {
  assertIdentifier(input.junction, "table name");
  assertRowId(input.id);
  return {
    text: `select "left_id", "right_id" from ${quoteIdent(input.junction)} where "${input.side}" = $1`,
    values: [input.id],
  };
}

/**
 * A page of the rows where a field holds a value, with their ids, in the
 * order of their ids: the next page starts after the last one, along the
 * primary key, whatever the rows written meanwhile.
 */
export function buildNonNullValues(input: {
  table: string;
  column: string;
  limit: number;
  after?: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  if (
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > MAX_READ_LIMIT
  ) {
    throw new AppError("invalid_limit");
  }
  const column = quoteIdent(input.column);
  const where = `${column} is not null`;
  if (input.after === undefined) {
    return {
      text: `select "id", ${column} as "value" from ${quoteIdent(input.table)} where ${where} order by "id" limit $1`,
      values: [input.limit],
    };
  }
  assertRowId(input.after);
  return {
    text: `select "id", ${column} as "value" from ${quoteIdent(input.table)} where ${where} and "id" > $2::uuid order by "id" limit $1`,
    values: [input.limit, input.after],
  };
}

export function buildCountLocked(table: string): ParameterizedSql {
  assertIdentifier(table, "table name");
  return {
    text: `select count(*)::int as "count" from ${quoteIdent(table)} where "tableurdb_status" in ('locked', 'signed')`,
    values: [],
  };
}

/** Number of non-null values that would not survive a conversion. */
export function buildCountDuplicates(input: {
  table: string;
  column: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  return {
    text: `select count(*)::int as "count" from (select ${quoteIdent(input.column)} from ${quoteIdent(input.table)} where ${quoteIdent(input.column)} is not null group by 1 having count(*) > 1) d`,
    values: [],
  };
}

/**
 * Gives the stored values their options' new names, all at once: each is
 * read under the name it holds, so an option takes the name another leaves.
 * Two that take one name are one, in a cell too, where the first of them
 * was. Nothing when no name changes. Runs under the row audit trigger.
 */
export function buildRenameOptions(input: {
  table: string;
  column: string;
  multiple: boolean;
  renames: readonly OptionRename[];
}): ParameterizedSql | null {
  assertIdentifier(input.table, "table name");
  assertIdentifier(input.column, "column name");
  const names = newOptionNames(input.renames);
  if (names.size === 0) return null;
  const table = quoteIdent(input.table);
  const column = quoteIdent(input.column);
  const given = `jsonb_to_recordset($1::text::jsonb) as r("was" text, "now" text)`;
  return {
    text: input.multiple
      ? `update ${table} set ${column} = (select array_agg(d.v order by d.at) from (select coalesce(r."now", u.v) as v, min(u.ord) as at from unnest(${column}) with ordinality as u(v, ord) left join ${given} on r."was" = u.v group by 1) d) where ${column} && array(select r."was" from ${given})`
      : `update ${table} set ${column} = r."now" from ${given} where ${column} = r."was"`,
    values: [JSON.stringify([...names].map(([was, now]) => ({ was, now })))],
  };
}
