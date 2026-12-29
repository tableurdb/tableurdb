/**
 * A base snapshot's rows, line by line (ADR 0076): read out of a table a
 * range of sequence numbers at a time, and written back keeping their
 * number, which pairs each row with the links that name it. No map of old
 * ids to new ones is held anywhere.
 */
import { ceilingOf } from "../limits";
import { AppError } from "../errors";
import type { FieldStamp } from "../field-stamp";
import { ownerCall } from "./ddl";
import { assertIdentifier, quoteIdent, type ParameterizedSql } from "./params";
import { MAX_READ_LIMIT } from "./read";

const SEQ = /^\d{1,19}$/;
const ROW_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Past this, a row's number or place is one nothing can follow for long: no
 * table reaches it by adding rows. What was imported there is brought back.
 */
export const FAR_ROW_NUMBER = "4503599627370496";

/** The most pairs one statement links: well inside the pool's time limit. */
export const MAX_SNAPSHOT_LINK_PAIRS = ceilingOf("snapshot.link_pairs");

function assertSeqs(values: readonly string[]): void {
  for (const value of values) {
    if (!SEQ.test(value)) throw new AppError("invalid_snapshot");
  }
}

function assertPairs(fromSeqs: readonly string[], toSeqs: readonly string[]) {
  if (
    fromSeqs.length === 0 ||
    fromSeqs.length !== toSeqs.length ||
    fromSeqs.length > MAX_SNAPSHOT_LINK_PAIRS
  ) {
    throw new AppError("invalid_limit");
  }
  assertSeqs(fromSeqs);
  assertSeqs(toSeqs);
}

/** An instant to the microsecond, in UTC, as a line keeps it. */
const instant = (column: string) =>
  `to_char(${quoteIdent(column)} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** What a table keeps of the last change of chosen fields, as text. */
function followedAs({ column, keeps }: FieldStamp): string {
  assertIdentifier(column, "column name");
  const name = quoteIdent(column);
  return `, ${keeps === "at" ? instant(column) : `${name}::text`} as ${name}`;
}

/**
 * The next rows of a table past `after`, by sequence number: each one's id,
 * number, and place, and with `state` its status, dates, and authors. A
 * snapshot reads a table this way so that a row is written once, whatever
 * is added or removed while it reads.
 */
export function buildSnapshotKeys(input: {
  table: string;
  after: string;
  limit: number;
  state?: boolean;
  /** With `state`: the last change of chosen fields too (ADR 0274). */
  followed?: readonly FieldStamp[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  assertSeqs([input.after]);
  if (
    !Number.isInteger(input.limit) ||
    input.limit < 1 ||
    input.limit > MAX_READ_LIMIT
  ) {
    throw new AppError("invalid_limit");
  }
  const state = input.state
    ? `, "tableurdb_status" as "status", ${instant("tableurdb_created_at")} as "createdAt", ${instant("tableurdb_updated_at")} as "updatedAt", "tableurdb_created_by"::text as "createdBy", "tableurdb_updated_by"::text as "updatedBy"${(input.followed ?? []).map(followedAs).join("")}`
    : "";
  return {
    text: `select "id", "tableurdb_seq"::text as "seq", "tableurdb_position"::text as "position"${state} from ${quoteIdent(input.table)} where "tableurdb_seq" > $1::bigint order by "tableurdb_seq" limit $2`,
    values: [input.after, input.limit],
  };
}

/**
 * Takes copied rows from their first state to another, by sequence number,
 * and says how many it took (ADR 0167). The table's trigger holds it to
 * the step the transaction asks for, and records it.
 */
export function buildCopiedStatus(input: {
  table: string;
  seqs: readonly string[];
  from: string;
  to: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  if (input.from === input.to) throw new AppError("invalid_status");
  if (input.seqs.length === 0 || input.seqs.length > MAX_SNAPSHOT_LINK_PAIRS) {
    throw new AppError("invalid_limit");
  }
  assertSeqs(input.seqs);
  return {
    text: `with moved as (update ${quoteIdent(input.table)} set "tableurdb_status" = $1 where "tableurdb_seq" = any($2::bigint[]) and "tableurdb_status" = $3 returning 1) select count(*)::int as "count" from moved`,
    values: [input.to, [...input.seqs], input.from],
  };
}

/** The ids of some rows of a table, by their sequence numbers. */
export function buildRowIdsBySeq(input: {
  table: string;
  seqs: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  if (input.seqs.length === 0 || input.seqs.length > MAX_SNAPSHOT_LINK_PAIRS) {
    throw new AppError("invalid_limit");
  }
  assertSeqs(input.seqs);
  return {
    text: `select "id"::text as "id", "tableurdb_seq"::text as "seq" from ${quoteIdent(input.table)} where "tableurdb_seq" = any($1::bigint[])`,
    values: [[...input.seqs]],
  };
}

/** The sequence numbers of some rows of a table, by their ids. */
export function buildRowSeqs(input: {
  table: string;
  ids: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  if (input.ids.length === 0 || input.ids.length > MAX_SNAPSHOT_LINK_PAIRS) {
    throw new AppError("invalid_limit");
  }
  for (const id of input.ids) {
    if (!ROW_ID.test(id)) throw new AppError("invalid_row_id");
  }
  return {
    text: `select "id", "tableurdb_seq"::text as "seq" from ${quoteIdent(input.table)} where "id" = any($1::uuid[])`,
    values: [[...input.ids]],
  };
}

/**
 * Moves the sequence that places new rows past the highest place of a
 * table's rows, so that a row added after a snapshot is read in goes after
 * them: the snapshot keeps the places of the instance it came from. Every
 * table shares this sequence: it never moves to a place past what a file
 * may hold.
 */
export function buildPositionsAfter(input: {
  table: string;
}): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  return ownerCall("tableurdb_advance_row_place", input.table);
}

/**
 * Brings a table's far places next to its other rows, those past the top
 * above them and those past the bottom below, in the order they had. The
 * rows in range do not move.
 */
export function buildPlacesInRange(input: { table: string }): ParameterizedSql {
  assertIdentifier(input.table, "table name");
  const table = quoteIdent(input.table);
  return {
    text: `with bounds as (select coalesce(max("tableurdb_position"), 0) as "top", coalesce(min("tableurdb_position"), 0) as "bottom" from ${table} where "tableurdb_position" between -${FAR_ROW_NUMBER} and ${FAR_ROW_NUMBER}), far as (select "id", "tableurdb_position" > 0 as "high", row_number() over (partition by "tableurdb_position" > 0 order by "tableurdb_position", "tableurdb_seq") as "n", count(*) over (partition by "tableurdb_position" > 0) as "total" from ${table} where "tableurdb_position" > ${FAR_ROW_NUMBER} or "tableurdb_position" < -${FAR_ROW_NUMBER}) update ${table} t set "tableurdb_position" = case when f."high" then b."top" + f."n"::numeric / (f."total" + 1) else b."bottom" - (f."total" - f."n" + 1)::numeric / (f."total" + 1) end from far f, bounds b where t."id" = f."id"`,
    values: [],
  };
}

/**
 * Points rows of `from` at rows of `to` through a one-to-many link, by
 * sequence number: `fromSeqs[i]` links to `toSeqs[i]`. The table's trigger
 * records each change. A number that names no row links nothing.
 */
export function buildSnapshotForeignKeys(input: {
  from: string;
  to: string;
  /** The link's foreign key, on `from`. */
  column: string;
  fromSeqs: readonly string[];
  toSeqs: readonly string[];
}): ParameterizedSql {
  assertIdentifier(input.from, "table name");
  assertIdentifier(input.to, "table name");
  assertIdentifier(input.column, "column name");
  assertPairs(input.fromSeqs, input.toSeqs);
  const from = quoteIdent(input.from);
  const to = quoteIdent(input.to);
  return {
    text: `update ${from} s set ${quoteIdent(input.column)} = t."id" from unnest($1::bigint[], $2::bigint[]) as p ("from_seq", "to_seq") join ${to} t on t."tableurdb_seq" = p."to_seq" where s."tableurdb_seq" = p."from_seq"`,
    values: [[...input.fromSeqs], [...input.toSeqs]],
  };
}

/**
 * Links rows of `from` to rows of `to` through a many-to-many junction, by
 * sequence number, and records each linked row's links in the trail as one
 * change of its field, as a person setting them would. A pair already
 * there, or a number that names no row, adds nothing.
 */
export function buildSnapshotJunction(input: {
  from: string;
  to: string;
  junction: string;
  /** The link field, as the trail names it. */
  field: string;
  userId: string;
  tableId: string;
  fromSeqs: readonly string[];
  toSeqs: readonly string[];
}): ParameterizedSql {
  for (const table of [input.from, input.to, input.junction]) {
    assertIdentifier(table, "table name");
  }
  assertIdentifier(input.field, "column name");
  assertPairs(input.fromSeqs, input.toSeqs);
  for (const id of [input.userId, input.tableId]) {
    if (!ROW_ID.test(id)) throw new AppError("invalid_body");
  }
  const from = quoteIdent(input.from);
  const to = quoteIdent(input.to);
  return {
    text: `with linked as (insert into ${quoteIdent(input.junction)} ("left_id", "right_id") select s."id", t."id" from unnest($1::bigint[], $2::bigint[]) as p ("from_seq", "to_seq") join ${from} s on s."tableurdb_seq" = p."from_seq" join ${to} t on t."tableurdb_seq" = p."to_seq" on conflict do nothing returning "left_id", "right_id") insert into "audit_events" ("user_id", "action", "table_id", "record_id", "old_value", "new_value", "source") select $3::uuid, 'update', $4::uuid, l."left_id", jsonb_build_object($5::text, '[]'::jsonb), jsonb_build_object($5::text, jsonb_agg(l."right_id" order by l."right_id")), 'snapshot' from linked l group by l."left_id"`,
    values: [
      [...input.fromSeqs],
      [...input.toSeqs],
      input.userId,
      input.tableId,
      input.field,
    ],
  };
}
