/**
 * A table copied with its rows inside the instance's own database (ADR
 * 0065): rows go from one table to the other in SQL, a range of sequence
 * numbers at a time, without leaving it. A copied row keeps its sequence
 * number, which pairs it with its source row: the links between the
 * copied rows are found through it. It keeps its dates and authors, and
 * takes its state back by a recorded step (ADR 0117, 0167).
 */
import { AppError } from "../errors";
import { ownerCall } from "./ddl";
import { assertIdentifier, quoteIdent, type ParameterizedSql } from "./params";
import { MAX_READ_LIMIT } from "./read";

/** Rows one statement copies: each is a transaction of its own. */
export const DUPLICATE_CHUNK = 5_000;

const SEQ = /^\d{1,19}$/;

/** What a copied row keeps of when and by whom it was written. */
const KEPT_STAMPS = [
  "tableurdb_created_at",
  "tableurdb_updated_at",
  "tableurdb_created_by",
  "tableurdb_updated_by",
] as const;

function assertSeq(value: string): void {
  if (!SEQ.test(value)) throw new AppError("invalid_body");
}

const TABLE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The key a file takes in the copy whose id is the statement's parameter
 * `table`: made from that id and its own, so that a file two rows hold is
 * copied once (ADR 0280; `keyInCopy`, in the API).
 */
function copiedKey(key: string, table: string): string {
  const digest = `encode(sha256(convert_to(${table}::uuid::text || ':' || ${key}, 'UTF8')), 'base64')`;
  return `'att' || translate(rtrim(${digest}, '='), '+/', '-_')`;
}

/** The files a cell or a comment names, as the copy has them: those there. */
function filesInCopy(keys: string, table: string): string {
  return `array(select a."key" from unnest(${keys}) with ordinality as f(key, place) join "attachments" a on a."key" = ${copiedKey("f.key", table)} and a."table_id" = ${table}::uuid order by f.place)`;
}

/** Of the files `from` names (`f.key`), those the copy does not have. */
function filesLeft(from: string, table: string): string {
  return `array(select distinct f.key from ${from} and not exists (select from "attachments" a where a."key" = ${copiedKey("f.key", table)} and a."table_id" = ${table}::uuid))`;
}

/** The comments of a range of rows, each with the row and field it goes on. */
function commentsOfRange(input: CommentRange): ParameterizedSql {
  assertIdentifier(input.from, "table name");
  assertIdentifier(input.to, "table name");
  assertSeq(input.after);
  assertSeq(input.upto);
  if (!TABLE_ID.test(input.fromTableId) || !TABLE_ID.test(input.toTableId)) {
    throw new AppError("invalid_body");
  }
  return {
    text: `with source as (select c.*, t."id" as "copy_row", gen_random_uuid() as "copy_id", g."id" as "copy_column" from "comments" c left join "data_columns" f on f."id" = c."column_id" left join "data_columns" g on g."table_id" = $2::uuid and g."name" = f."name" join ${quoteIdent(input.from)} s on s."id"::text = c."row_id" join ${quoteIdent(input.to)} t on t."tableurdb_seq" = s."tableurdb_seq" where c."table_id" = $1::uuid and s."tableurdb_seq" > $3::bigint and s."tableurdb_seq" <= $4::bigint and (c."column_id" is null or g."id" is not null))`,
    values: [input.fromTableId, input.toTableId, input.after, input.upto],
  };
}

type CommentRange = {
  from: string;
  to: string;
  fromTableId: string;
  toTableId: string;
  after: string;
  upto: string;
};

/** What a range's comments carry; one deleted has let its files go. */
const CARRIED = `source c, unnest(c."files") as f(key) where c."deleted_at" is null`;

/**
 * The files the comments of a range of rows carry, by the keys they have:
 * what is to be copied before `buildDuplicateComments` names it.
 */
export function buildFilesOfComments(input: CommentRange): ParameterizedSql {
  const { text, values } = commentsOfRange(input);
  return {
    text: `${text} select array(select distinct f.key from ${CARRIED}) as "files"`,
    values,
  };
}

/**
 * The comments of a range of a table's rows, copied onto the rows of its
 * copy that took the same numbers: each thread as it was, a reply on the
 * copy of what it answers, with its authors and dates (ADR 0122). One on a
 * field goes on the field of that name (ADR 0248), and stays behind when the
 * copy has none: one in the trash is not copied. `withFiles`, each carries
 * those of its files the copy has; answers the keys of the others.
 */
export function buildDuplicateComments(
  input: CommentRange & { withFiles: boolean },
): ParameterizedSql {
  const { text, values } = commentsOfRange(input);
  const files = input.withFiles
    ? filesInCopy(`c."files"`, "$2")
    : `'{}'::text[]`;
  const left = input.withFiles ? filesLeft(CARRIED, "$2") : `'{}'::text[]`;
  return {
    text: `${text}, copied as (insert into "comments" ("id", "table_id", "row_id", "author_id", "body", "parent_id", "created_at", "updated_at", "deleted_at", "resolved_at", "resolved_by", "column_id", "files") select c."copy_id", $2::uuid, c."copy_row"::text, c."author_id", c."body", p."copy_id", c."created_at", c."updated_at", c."deleted_at", c."resolved_at", c."resolved_by", c."copy_column", ${files} from source c left join source p on p."id" = c."parent_id") select ${left} as "files"`,
    values,
  };
}

function names(values: readonly string[]): string[] {
  for (const value of values) assertIdentifier(value, "column name");
  return values.map(quoteIdent);
}

/** The highest number a row of a table has, 0 when it has no row. */
export function buildLastNumber(table: string): ParameterizedSql {
  assertIdentifier(table, "table name");
  return {
    text: `select coalesce(max("tableurdb_seq"), 0)::text as "last" from ${quoteIdent(table)}`,
    values: [],
  };
}

/**
 * Copies the next rows of `from`, by sequence number past `after` and up to
 * `upto`, into `to`: a new id, the same sequence number, place, dates, and authors, and
 * each column's value as it is, from its name in `from` to its name in
 * `to`. Of a column that holds people, those of `people` alone go, when it
 * is given; of one that holds files, those the copy has. Answers how many it
 * copied, the last sequence number, and the keys of the files left out.
 */
export function buildDuplicateRows(input: {
  from: string;
  to: string;
  /** The copy, whose files are its own. */
  toTableId: string;
  columns: ReadonlyArray<{
    from: string;
    to: string;
    holdsPeople?: boolean;
    holdsFiles?: boolean;
  }>;
  /** The columns that keep the last change of chosen fields, alike in both. */
  stamps?: readonly string[];
  people?: readonly string[] | undefined;
  after: string;
  upto: string;
  limit: number;
}): ParameterizedSql {
  assertIdentifier(input.from, "table name");
  assertIdentifier(input.to, "table name");
  assertSeq(input.after);
  assertSeq(input.upto);
  if (!Number.isInteger(input.limit) || input.limit < 1) {
    throw new AppError("invalid_limit");
  }
  if (!TABLE_ID.test(input.toTableId)) throw new AppError("invalid_body");
  const values: unknown[] = [input.after, input.upto, input.limit];
  const bind = (value: unknown) => `$${String(values.push(value))}`;
  const holding = input.columns.filter((column) => column.holdsFiles);
  const table = holding.length > 0 ? bind(input.toTableId) : "";
  const people =
    input.people && input.columns.some((column) => column.holdsPeople)
      ? bind(input.people)
      : undefined;
  const into = [
    `"id"`,
    `"tableurdb_seq"`,
    `"tableurdb_position"`,
    ...KEPT_STAMPS.map((column) => `"${column}"`),
    ...names(input.stamps ?? []),
    ...names(input.columns.map((column) => column.to)),
  ].join(", ");
  const given = [
    "tableurdb_uuidv7()",
    `s."tableurdb_seq"`,
    `s."tableurdb_position"`,
    ...KEPT_STAMPS.map((column) => `s."${column}"`),
    ...names(input.stamps ?? []).map((column) => `s.${column}`),
    ...input.columns.map(({ from, holdsPeople, holdsFiles }) => {
      const value = `s.${names([from]).join("")}`;
      if (people && holdsPeople) {
        return `nullif(array(select p.id from unnest(${value}) with ordinality as p(id, place) where p.id = any(${people}::uuid[]) order by p.place), '{}')`;
      }
      return holdsFiles ? `nullif(${filesInCopy(value, table)}, '{}')` : value;
    }),
  ].join(", ");
  // Told by the statement that writes the rows, whatever they came to hold
  // since their files were listed.
  const files =
    holding.length > 0
      ? filesLeft(
          `${quoteIdent(input.from)} s, unnest(${filesHeld(holding.map((column) => column.from))}) as f(key) where s."tableurdb_seq" > $1::bigint and s."tableurdb_seq" <= c."last"`,
          table,
        )
      : `'{}'::text[]`;
  return {
    text: `with copied as (insert into ${quoteIdent(input.to)} (${into}) select ${given} from ${quoteIdent(input.from)} s where s."tableurdb_seq" > $1::bigint and s."tableurdb_seq" <= $2::bigint order by s."tableurdb_seq" limit $3 returning "tableurdb_seq") select c."count", c."last"::text as "last", ${files} as "files" from (select count(*)::int as "count", max("tableurdb_seq") as "last" from copied) c`,
    values,
  };
}

/** The files the cells of these columns hold together, on a row of `s`. */
function filesHeld(columns: readonly string[]): string {
  return names(columns)
    .map((column) => `coalesce(s.${column}, '{}')`)
    .join(" || ");
}

/**
 * The files the next `limit` rows of a table hold in these columns, by the
 * keys they have, and the last of those rows: what is to be copied before
 * `buildDuplicateRows` names it.
 */
export function buildFilesOfRows(input: {
  from: string;
  columns: readonly string[];
  after: string;
  upto: string;
  limit: number;
}): ParameterizedSql {
  assertIdentifier(input.from, "table name");
  assertSeq(input.after);
  assertSeq(input.upto);
  if (input.columns.length === 0) throw new AppError("invalid_body");
  if (!Number.isInteger(input.limit) || input.limit < 1) {
    throw new AppError("invalid_limit");
  }
  return {
    text: `with source as (select s."tableurdb_seq" as "seq", ${filesHeld(input.columns)} as "files" from ${quoteIdent(input.from)} s where s."tableurdb_seq" > $1::bigint and s."tableurdb_seq" <= $2::bigint order by s."tableurdb_seq" limit $3) select max(c."seq")::text as "last", array(select distinct f.key from source c, unnest(c."files") as f(key)) as "files" from source c`,
    values: [input.after, input.upto, input.limit],
  };
}

/**
 * How many files the cells of these columns and the rows' comments hold, and
 * their size in all: what a copy of the table's rows would take with it. A
 * comment on a field the copy lacks stays behind, and its files with it.
 */
export function buildFilesHeld(input: {
  table: string;
  tableId: string;
  toTableId: string;
  columns: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  const table = quoteIdent(input.table);
  const keys = [
    ...names(input.columns).map(
      (column) => `select unnest(s.${column}) from ${table} s`,
    ),
    `select unnest(c."files") from "comments" c join ${table} s on s."id"::text = c."row_id" where c."table_id" = $1::uuid and c."deleted_at" is null and (c."column_id" is null or exists (select from "data_columns" f join "data_columns" g on g."name" = f."name" where f."id" = c."column_id" and g."table_id" = $2::uuid))`,
  ].join(" union all ");
  return {
    text: `select count(*)::int as "count", coalesce(sum(a."size"), 0)::text as "size" from "attachments" a where a."table_id" = $1::uuid and a."key" in (${keys})`,
    values: [input.tableId, input.toTableId],
  };
}

/** How many people the columns of a table hold who are not of `people`. */
export function buildPeopleOutside(input: {
  table: string;
  columns: readonly string[];
  people: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  if (input.columns.length === 0) throw new AppError("invalid_body");
  const held = names(input.columns)
    .map((column) => `coalesce(s.${column}, '{}')`)
    .join(" || ");
  return {
    text: `select count(distinct p.id)::int as "count" from ${quoteIdent(input.table)} s, unnest(${held}) as p(id) where not (p.id = any($1::uuid[]))`,
    values: [input.people],
  };
}

/** Starts a table's sequence past `last`, the highest number it was given. */
export function buildSequenceAfter(input: {
  table: string;
  last: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertSeq(input.last);
  return ownerCall("tableurdb_set_row_number", input.table, input.last);
}

/**
 * The next copied rows past `after`, up to `upto`, whose source row is no
 * longer in the first state, with the state it is in (ADR 0167). A source
 * row written since it was copied is left out: its state is that of other
 * values.
 */
export function buildDuplicateStates(input: {
  from: string;
  to: string;
  first: string;
  after: string;
  upto: string;
  limit: number;
}): ParameterizedSql {
  assertIdentifier(input.from, "table name");
  assertIdentifier(input.to, "table name");
  assertSeq(input.after);
  assertSeq(input.upto);
  if (
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > MAX_READ_LIMIT
  ) {
    throw new AppError("invalid_limit");
  }
  return {
    text: `select s."tableurdb_seq"::text as "seq", s."tableurdb_status" as "status" from ${quoteIdent(input.from)} s join ${quoteIdent(input.to)} d on d."tableurdb_seq" = s."tableurdb_seq" where s."tableurdb_seq" > $1::bigint and s."tableurdb_seq" <= $2::bigint and s."tableurdb_status" <> $3 and d."tableurdb_updated_at" = s."tableurdb_updated_at" order by s."tableurdb_seq" limit $4`,
    values: [input.after, input.upto, input.first, input.limit],
  };
}

/**
 * Points a copied row's link to another row of the same table at that
 * row's copy, for the rows in (`after`, `upto`] by sequence number.
 */
export function buildDuplicateSelfLinks(input: {
  from: string;
  to: string;
  /** The link's column in the source table. */
  fromColumn: string;
  /** The same link's column in the copy. */
  toColumn: string;
  after: string;
  upto: string;
}): ParameterizedSql {
  assertIdentifier(input.from, "table name");
  assertIdentifier(input.to, "table name");
  assertSeq(input.after);
  assertSeq(input.upto);
  const [fromColumn, toColumn] = names([input.fromColumn, input.toColumn]);
  const from = quoteIdent(input.from);
  const to = quoteIdent(input.to);
  return {
    text: `update ${to} d set ${toColumn ?? ""} = t."id" from ${from} s join ${from} r on r."id" = s.${fromColumn ?? ""} join ${to} t on t."tableurdb_seq" = r."tableurdb_seq" where s."tableurdb_seq" = d."tableurdb_seq" and d."tableurdb_seq" > $1::bigint and d."tableurdb_seq" <= $2::bigint`,
    values: [input.after, input.upto],
  };
}

/**
 * Writes texts into copied rows, each found by its sequence number: `rows`
 * gives one text a column, in the order of `columns`, or none.
 */
export function buildDuplicateTexts(input: {
  to: string;
  columns: readonly string[];
  rows: ReadonlyArray<{ seq: string; texts: ReadonlyArray<string | null> }>;
}): ParameterizedSql {
  assertIdentifier(input.to, "table name");
  if (input.columns.length === 0) throw new AppError("invalid_body");
  for (const row of input.rows) {
    assertSeq(row.seq);
    if (row.texts.length !== input.columns.length) {
      throw new AppError("invalid_body");
    }
  }
  const set = names(input.columns)
    .map((column, index) => `${column} = v."texts" ->> ${index}`)
    .join(", ");
  return {
    text: `update ${quoteIdent(input.to)} d set ${set} from jsonb_to_recordset($1::jsonb) as v("seq" bigint, "texts" jsonb) where d."tableurdb_seq" = v."seq"`,
    values: [JSON.stringify(input.rows)],
  };
}

/**
 * Copies the many-to-many links of the rows in (`after`, `upto`] into the
 * copy's junction, toward the same rows or, for a link from the table to
 * itself, toward their copies. Each copied row's links are recorded in
 * the trail as one change of its field, as a person setting them would.
 */
export function buildDuplicateJunction(input: {
  from: string;
  to: string;
  fromJunction: string;
  toJunction: string;
  /** The link leads from the table to itself. */
  self: boolean;
  /** The copy's link field, as the trail names it. */
  field: string;
  userId: string;
  tableId: string;
  after: string;
  upto: string;
}): ParameterizedSql {
  for (const table of [
    input.from,
    input.to,
    input.fromJunction,
    input.toJunction,
  ]) {
    assertIdentifier(table, "table name");
  }
  assertIdentifier(input.field, "column name");
  assertSeq(input.after);
  assertSeq(input.upto);
  const from = quoteIdent(input.from);
  const to = quoteIdent(input.to);
  const far = input.self ? `t."id"` : `j."right_id"`;
  const self = input.self
    ? ` join ${from} r on r."id" = j."right_id" join ${to} t on t."tableurdb_seq" = r."tableurdb_seq"`
    : "";
  return {
    text: `with linked as (insert into ${quoteIdent(input.toJunction)} ("left_id", "right_id") select d."id", ${far} from ${quoteIdent(input.fromJunction)} j join ${from} s on s."id" = j."left_id" join ${to} d on d."tableurdb_seq" = s."tableurdb_seq"${self} where s."tableurdb_seq" > $1::bigint and s."tableurdb_seq" <= $2::bigint returning "left_id", "right_id") insert into "audit_events" ("user_id", "action", "table_id", "record_id", "old_value", "new_value", "source") select $3::uuid, 'update', $4::uuid, l."left_id", jsonb_build_object($5::text, '[]'::jsonb), jsonb_build_object($5::text, jsonb_agg(l."right_id" order by l."right_id")), 'duplicate' from linked l group by l."left_id"`,
    values: [input.after, input.upto, input.userId, input.tableId, input.field],
  };
}
