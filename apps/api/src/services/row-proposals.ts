/**
 * A change to a row that one person proposes and another applies (ADR
 * 0237). Proposing keeps values beside the table; accepting writes them
 * through the ordinary row write, as whoever accepts, who must read every
 * field of it and may write the row.
 */
import {
  AppError,
  assertProposalValues,
  canKeepValue,
  ceilingOf,
  type EngineCatalog,
  type EngineColumn,
  type ProposalValues,
  proposalValuesSchema,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { holdersOf } from "../data/attributions.js";
import {
  addRowProposal,
  decideRowProposal,
  listRowProposals,
  type RowProposal,
  type StoredProposal,
  type WaitingProposal,
  waitingProposals,
} from "../data/row-proposals.js";
import {
  assertFieldsInScope,
  assertFieldsWritable,
  fieldsHiddenOnRow,
  readByIds,
  rowTitles,
  visibleFields,
} from "../data/rows.js";
import type { NotificationInput } from "../notifications.js";
import { proposalAudience } from "./proposal-audience.js";
import { type RowScope, type RowServiceDeps, updateRows } from "./rows.js";

/** People told that a change waits for them; past it, the base's managers. */
const MAX_PEOPLE_TOLD = ceilingOf("proposal.people_told");

/** A table's waiting proposals listed at once. */
const MAX_PROPOSALS_LISTED = ceilingOf("proposals.listed");

/**
 * Parts of that size read to fill the list: under a rule of rows, or with
 * rows deleted since, a part may give fewer than it read.
 */
const WAITING_PARTS = 5;

/** The fields of one row that this engine's reader is shown. */
async function fieldsShownOnRow(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
): Promise<EngineColumn[]> {
  const visible = new Set(
    visibleFields(engine) ?? engine.table.columns.map((column) => column.name),
  );
  const hidden = await fieldsHiddenOnRow(db, engine, rowId);
  return engine.table.columns.filter(
    (column) => visible.has(column.name) && !hidden.has(column.name),
  );
}

/**
 * The fields a proposal can name that this engine's reader is shown in the
 * table. One shown on some rows only (ADR 0144) counts on every row: a count
 * and a list of rows are asked for many rows at once.
 */
export function proposalFieldsShown(engine: EngineCatalog): string[] {
  const visible = new Set(
    visibleFields(engine) ?? engine.table.columns.map((column) => column.name),
  );
  return engine.table.columns
    .filter((column) => visible.has(column.name) && canKeepValue(column))
    .map((column) => column.name);
}

/** A waiting proposal with the name of its row. */
export type ListedProposal = WaitingProposal & { label: string };

/**
 * A table's proposals that wait, the one waiting longest first, on rows
 * that are still there and that this engine's reader reads. Read a part at
 * a time, each part's rows asked of the read engine at once; past so many
 * parts, it says that more wait.
 */
export async function proposalsWaiting(
  db: Database,
  engine: EngineCatalog,
): Promise<{ proposals: ListedProposal[]; more: boolean }> {
  const fields = proposalFieldsShown(engine);
  const found: ListedProposal[] = [];
  let after: string | undefined;
  for (let part = 0; part < WAITING_PARTS; part += 1) {
    const read = await waitingProposals(db, engine.table.id, fields, {
      after,
      limit: MAX_PROPOSALS_LISTED,
    });
    const rows = [...new Set(read.map((proposal) => proposal.rowId))];
    const there = await rowTitles(db, engine, rows);
    for (const proposal of read) {
      const label = there.get(proposal.rowId);
      if (label !== undefined) found.push({ ...proposal, label });
    }
    if (found.length > MAX_PROPOSALS_LISTED) break;
    if (read.length < MAX_PROPOSALS_LISTED) {
      return { proposals: found, more: false };
    }
    after = read.at(-1)?.id;
  }
  return {
    proposals: found.slice(0, MAX_PROPOSALS_LISTED),
    // Stopped by the ceiling, or by the parts read: others may wait.
    more: true,
  };
}

/** A row's proposals as this engine's reader finds them, the latest first. */
export async function proposalsOfRow(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
): Promise<RowProposal[]> {
  return listRowProposals(
    db,
    { tableId: engine.table.id, rowId },
    await fieldsShownOnRow(db, engine, rowId),
  );
}

/**
 * Keeps what someone proposes for a row they read. Only fields they are
 * shown on that row are taken, the others being unknown to them, and only
 * values the row does not already hold.
 */
export async function proposeRowChange(
  db: Database,
  engine: EngineCatalog,
  input: {
    rowId: string;
    proposedBy: string;
    values: ProposalValues;
    note: string | undefined;
    /** Whether an administrator lets rows of a client's table be updated. */
    updatable: boolean;
  },
): Promise<{ id: string }> {
  // What nobody could apply is not kept: a copy of a client's table, or a
  // client's table whose rows TableurDB does not update.
  if (engine.table.external?.synced) {
    throw new AppError("external_table_synced");
  }
  if (engine.table.storage === "external" && !input.updatable) {
    throw new AppError("external_table_read_only");
  }
  const shown = await fieldsShownOnRow(db, engine, input.rowId);
  const [row] = await readByIds(
    db,
    engine,
    [input.rowId],
    "UTC",
    shown.map((column) => column.name),
  );
  if (!row) throw new AppError("no_row");
  return addRowProposal(db, {
    tableId: engine.table.id,
    rowId: input.rowId,
    proposedBy: input.proposedBy,
    values: assertProposalValues(shown, row, input.values),
    note: input.note,
  });
}

/**
 * The values of a proposal that waits, for whoever answers it. They answer
 * what they read: a field of it hidden from them, or gone, and it is not
 * theirs to accept nor to decline.
 */
async function valuesToAnswer(
  db: Database,
  engine: EngineCatalog,
  proposal: StoredProposal,
): Promise<ProposalValues> {
  if (proposal.decision !== null) throw new AppError("proposal_decided");
  const shown = new Set(
    (await fieldsShownOnRow(db, engine, proposal.rowId)).map(
      (column) => column.name,
    ),
  );
  const values = proposalValuesSchema.parse(proposal.values);
  const names = Object.keys(values);
  if (names.length === 0 || names.some((name) => !shown.has(name))) {
    throw new AppError("access_denied");
  }
  return values;
}

/**
 * Writes a proposal's values in its row, as whoever accepts. The row is written only if its fields still hold what
 * they saw, and the proposal is marked with the write: in its transaction
 * for a table of TableurDB's own, just after it for a client's.
 */
export async function acceptRowProposal(
  deps: RowServiceDeps,
  scope: RowScope,
  proposal: StoredProposal,
  input: {
    seen: Readonly<ProposalValues>;
    reason: string | undefined;
    answer: string | undefined;
  },
): Promise<void> {
  const values = await valuesToAnswer(deps.db, scope.engine, proposal);
  const names = Object.keys(values);
  const unseen = names.find((name) => !Object.hasOwn(input.seen, name));
  if (unseen !== undefined) throw new AppError("row_conflict", unseen);
  const decide = (db: Parameters<typeof decideRowProposal>[0]) =>
    decideRowProposal(db, {
      proposalId: proposal.id,
      decision: "accepted",
      decidedBy: scope.actorId,
      answer: input.answer,
    });
  const external = scope.table.storage === "external";
  await updateRows(
    deps,
    scope,
    [
      {
        rowId: proposal.rowId,
        values,
        expected: Object.fromEntries(
          names.map((name) => [name, input.seen[name] ?? null]),
        ),
      },
    ],
    {
      source: "proposal",
      ...(input.reason ? { reason: input.reason } : {}),
      ...(external ? {} : { also: decide }),
    },
  );
  if (external) await decide(deps.db);
}

/**
 * Declined by whoever could accept it: they read every field of it, and may
 * write each on this row. A state that holds the row does not keep them from
 * it, or the proposal would wait with nobody to answer.
 */
export async function declineRowProposal(
  db: Database,
  engine: EngineCatalog,
  proposal: StoredProposal,
  input: { decidedBy: string; answer: string | undefined },
): Promise<void> {
  const names = Object.keys(await valuesToAnswer(db, engine, proposal));
  assertFieldsWritable(engine, names);
  await assertFieldsInScope(db, engine, [proposal.rowId], names);
  await decideRowProposal(db, {
    proposalId: proposal.id,
    decision: "declined",
    ...input,
  });
}

/** Taken back by whoever made it, while nobody has answered. */
export async function withdrawRowProposal(
  db: Database,
  proposal: StoredProposal,
  userId: string,
): Promise<void> {
  if (proposal.proposedBy !== userId) throw new AppError("access_denied");
  await decideRowProposal(db, {
    proposalId: proposal.id,
    decision: "withdrawn",
    decidedBy: userId,
  });
}

/**
 * Who is told that a change waits on a row: those who may write the
 * table's rows. Where they are many, the base's managers alone.
 */
export async function proposalMadeNotices(
  db: Database,
  table: { id: string; baseId: string },
  rowId: string,
  proposedBy: string,
): Promise<NotificationInput[]> {
  const where = { baseId: table.baseId, tableId: table.id };
  const people = await proposalAudience(
    await holdersOf(db, where, "rows.write"),
    () => holdersOf(db, where, "base.manage"),
    MAX_PEOPLE_TOLD,
  );
  return people.map((userId) => ({
    userId,
    kind: "proposal" as const,
    actorId: proposedBy,
    tableId: table.id,
    rowId,
    data: { state: "made" },
  }));
}

/** The answer, told to whoever proposed. */
export function proposalAnsweredNotice(
  proposal: StoredProposal,
  decidedBy: string,
  state: "accepted" | "declined",
): NotificationInput[] {
  return [
    {
      userId: proposal.proposedBy,
      kind: "proposal",
      actorId: decidedBy,
      tableId: proposal.tableId,
      rowId: proposal.rowId,
      data: { state },
    },
  ];
}
