/**
 * Changes proposed to a row (ADR 0237): kept beside the table, never in the
 * row, until someone who may write the row answers.
 */
import {
  AppError,
  ceilingOf,
  type EngineColumn,
  MAX_OPEN_PROPOSALS,
  ownValue,
  type ProposalDecision,
  type ProposalValues,
  proposalValuesShown,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { sqlArray } from "../auth/delegated.js";
import { holdKey } from "../sources/row-key.js";

/** Proposals of a row listed at once: those that wait, then its latest. */
const MAX_PROPOSALS_LISTED = ceilingOf("proposals.listed");

type Reads = Pick<Database, "selectFrom">;
type Writes = Pick<Database, "selectFrom" | "insertInto" | "updateTable">;

export type RowProposal = {
  id: string;
  proposedBy: string;
  proposedByName: string;
  createdAt: string;
  values: ProposalValues;
  /** Fields of it hidden from whoever reads it: it is theirs to read, not to accept. */
  partial: boolean;
  note: string | null;
  decision: ProposalDecision | null;
  decidedByName: string | null;
  decidedAt: string | null;
  answer: string | null;
};

/** A proposal as kept: where it is, who made it, what it holds. */
export type StoredProposal = {
  id: string;
  tableId: string;
  rowId: string;
  proposedBy: string;
  values: Readonly<Record<string, unknown>>;
  decision: string | null;
};

/** Names one of these fields, at least. */
function namesOneOf(fields: readonly string[], alias?: "p") {
  const column = alias
    ? sql.ref(`${alias}.field_values`)
    : sql.ref("field_values");
  return sql<boolean>`${column} ?| ${sqlArray(fields, "text")}`;
}

function held(values: unknown): Readonly<Record<string, unknown>> {
  return typeof values === "object" && values !== null && !Array.isArray(values)
    ? (values as Record<string, unknown>)
    : {};
}

/**
 * A row's proposals, the latest first, as someone who reads these fields of
 * the row finds them: one whose every field is hidden from them is left out.
 * Those that wait are all there, whatever was answered since: a row's count
 * names them, and they are answered from this list alone.
 */
export async function listRowProposals(
  db: Reads,
  place: { tableId: string; rowId: string },
  shown: readonly EngineColumn[],
): Promise<RowProposal[]> {
  const rows = await db
    .selectFrom("rowProposals as p")
    .innerJoin("users as u", "u.id", "p.proposedBy")
    .leftJoin("users as d", "d.id", "p.decidedBy")
    .select([
      "p.id",
      "p.proposedBy",
      "u.displayName as proposedByName",
      "p.createdAt",
      "p.fieldValues",
      "p.note",
      "p.decision",
      "d.displayName as decidedByName",
      "p.decidedAt",
      "p.answer",
    ])
    .where("p.tableId", "=", place.tableId)
    .where("p.rowId", "=", place.rowId)
    .orderBy(sql`p.decision is null`, "desc")
    .orderBy("p.createdAt", "desc")
    .orderBy("p.id", "desc")
    .limit(MAX_PROPOSALS_LISTED)
    .execute();
  rows.sort(
    (a, b) =>
      b.createdAt.getTime() - a.createdAt.getTime() ||
      (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
  return rows.flatMap((row) => {
    const kept = held(row.fieldValues);
    const values = proposalValuesShown(shown, kept);
    const count = Object.keys(values).length;
    if (count === 0) return [];
    return [
      {
        id: row.id,
        proposedBy: row.proposedBy,
        proposedByName: row.proposedByName,
        createdAt: row.createdAt.toISOString(),
        values,
        partial: count < Object.keys(kept).length,
        note: row.note,
        decision: row.decision as ProposalDecision | null,
        decidedByName: row.decidedAt ? row.decidedByName : null,
        decidedAt: row.decidedAt?.toISOString() ?? null,
        answer: row.answer,
      },
    ];
  });
}

/**
 * How many proposals wait on each of these rows. For a reader, those that
 * name one of the `fields` they are shown in the table: the others say
 * nothing to them, and are not counted for them.
 */
export async function countOpenProposals(
  db: Reads,
  tableId: string,
  rowIds: readonly string[],
  fields?: readonly string[],
): Promise<Record<string, number>> {
  if (rowIds.length === 0 || fields?.length === 0) return {};
  const rows = await db
    .selectFrom("rowProposals")
    .select(["rowId", sql<number>`count(*)::int`.as("count")])
    .where("tableId", "=", tableId)
    .where("rowId", "in", [...rowIds])
    .where("decision", "is", null)
    .$if(fields !== undefined, (query) => query.where(namesOneOf(fields ?? [])))
    .groupBy("rowId")
    .execute();
  return Object.fromEntries(rows.map((row) => [row.rowId, row.count]));
}

/** A proposal that waits, as a table's list names it: no value of it. */
export type WaitingProposal = {
  id: string;
  rowId: string;
  proposedByName: string;
  createdAt: string;
  /** The fields it names among those its reader is shown in the table. */
  fields: string[];
};

/**
 * A table's proposals that wait, the one waiting longest first, after the
 * one named: those that name one of these fields. Whether their rows are
 * still there, and their reader's to read, is the caller's to ask.
 */
export async function waitingProposals(
  db: Reads,
  tableId: string,
  fields: readonly string[],
  page: { after: string | undefined; limit: number },
): Promise<WaitingProposal[]> {
  if (fields.length === 0) return [];
  const shown = new Set(fields);
  const rows = await db
    .selectFrom("rowProposals as p")
    .innerJoin("users as u", "u.id", "p.proposedBy")
    .select([
      "p.id",
      "p.rowId",
      "u.displayName as proposedByName",
      "p.createdAt",
      "p.fieldValues",
    ])
    .where("p.tableId", "=", tableId)
    .where("p.decision", "is", null)
    .where(namesOneOf(fields, "p"))
    .$if(page.after !== undefined, (query) =>
      query.where("p.id", ">", page.after ?? ""),
    )
    // An identifier is made in the order of time: the oldest first.
    .orderBy("p.id")
    .limit(page.limit)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    rowId: row.rowId,
    proposedByName: row.proposedByName,
    createdAt: row.createdAt.toISOString(),
    fields: Object.keys(held(row.fieldValues)).filter((name) =>
      shown.has(name),
    ),
  }));
}

/** A proposal by its id; one that is not there is a row that is not. */
export async function storedProposal(
  db: Reads,
  proposalId: string,
): Promise<StoredProposal> {
  const row = await db
    .selectFrom("rowProposals")
    .select(["id", "tableId", "rowId", "proposedBy", "fieldValues", "decision"])
    .where("id", "=", proposalId)
    .executeTakeFirst();
  if (!row) throw new AppError("no_row");
  return {
    id: row.id,
    tableId: row.tableId,
    rowId: row.rowId,
    proposedBy: row.proposedBy,
    values: held(row.fieldValues),
    decision: row.decision,
  };
}

/**
 * Keeps a proposal. A row holds only so many unanswered: past that, those
 * who answer are behind, and one more would not be read.
 */
export async function addRowProposal(
  db: Database,
  input: {
    tableId: string;
    rowId: string;
    /** The key a client's row was read by (`holdKey`). */
    key?: readonly string[] | undefined;
    proposedBy: string;
    values: ProposalValues;
    note: string | undefined;
  },
): Promise<{ id: string }> {
  return db.transaction().execute(async (tx) => {
    await holdKey(tx, input.tableId, input.key);
    // One proposer at a time on a row: the count below is then the row's.
    await sql`select pg_advisory_xact_lock(hashtextextended(${`row_proposals:${input.tableId}:${input.rowId}`}, 0))`.execute(
      tx,
    );
    const open = await countOpenProposals(tx, input.tableId, [input.rowId]);
    if ((ownValue(open, input.rowId) ?? 0) >= MAX_OPEN_PROPOSALS) {
      throw new AppError("too_many_proposals");
    }
    const inserted = await tx
      .insertInto("rowProposals")
      .values({
        tableId: input.tableId,
        rowId: input.rowId,
        proposedBy: input.proposedBy,
        fieldValues: JSON.stringify(input.values),
        note: input.note || null,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { id: inserted.id };
  });
}

/**
 * Answers a proposal that waits. One already answered is refused: the first
 * answer stands, whoever gave it.
 */
export async function decideRowProposal(
  db: Writes,
  input: {
    proposalId: string;
    decision: ProposalDecision;
    decidedBy: string;
    answer?: string | undefined;
  },
): Promise<void> {
  const decided = await db
    .updateTable("rowProposals")
    .set({
      decision: input.decision,
      decidedBy: input.decidedBy,
      decidedAt: new Date(),
      answer: input.answer || null,
    })
    .where("id", "=", input.proposalId)
    .where("decision", "is", null)
    .returning("id")
    .execute();
  if (decided.length === 0) throw new AppError("proposal_decided");
}
