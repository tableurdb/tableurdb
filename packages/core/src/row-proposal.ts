/**
 * A change to a row that one person proposes and another applies (ADR
 * 0237): values by field, and a note. Proposing writes nothing in the row.
 */
import { z } from "zod";
import {
  assertCellValue,
  type CellColumn,
  type CellValue,
} from "./cell-values";
import { aboutField, AppError } from "./errors";
import { canKeepValue, type KeptValues, keptValuesSchema } from "./kept-values";
import { ceilingOf } from "./limits";
import { ownValue } from "./own-value";
import { reasonSchema, rowIdSchema } from "./schemas";
import { sameAsSeen } from "./seen-cell";

/** The proposals a row holds unanswered, together. */
export const MAX_OPEN_PROPOSALS = ceilingOf("row.proposals_open");

export const PROPOSAL_DECISIONS = [
  "accepted",
  "declined",
  "withdrawn",
] as const;
export type ProposalDecision = (typeof PROPOSAL_DECISIONS)[number];

export const proposalValuesSchema = keptValuesSchema;
export type ProposalValues = KeptValues;

/** Why it is proposed, or why it is answered so. */
const proposalNoteSchema = z.string().trim().max(2_000);

export const listRowProposalsInputSchema = z.object({
  tableId: z.uuid(),
  rowId: rowIdSchema,
});

export const proposeRowChangeInputSchema = z.object({
  tableId: z.uuid(),
  rowId: rowIdSchema,
  values: proposalValuesSchema,
  note: proposalNoteSchema.optional(),
});

/**
 * `seen` holds what the fields showed to whoever accepts: the row is
 * written only if they still hold it (ADR 0103).
 */
export const acceptRowProposalInputSchema = z.object({
  proposalId: z.uuid(),
  seen: proposalValuesSchema,
  reason: reasonSchema.optional(),
  answer: proposalNoteSchema.optional(),
});

export const declineRowProposalInputSchema = z.object({
  proposalId: z.uuid(),
  answer: proposalNoteSchema.optional(),
});

export const withdrawRowProposalInputSchema = z.object({
  proposalId: z.uuid(),
});

/**
 * The values a proposal keeps: each checked as a cell's would be, and those
 * the row already holds left out. One that changes nothing is refused.
 */
export function assertProposalValues(
  columns: readonly (CellColumn & { name: string })[],
  current: Readonly<Record<string, unknown>>,
  values: ProposalValues,
): ProposalValues {
  const byName = new Map(columns.map((column) => [column.name, column]));
  const kept = Object.entries(values).filter(([name, value]) => {
    const column = byName.get(name);
    if (!column) throw new AppError("unknown_column", name);
    if (!canKeepValue(column)) throw new AppError("proposal_field", name);
    aboutField(name, () => {
      assertCellValue(column, value);
    });
    return !sameAsSeen(
      column.fieldType,
      ownValue(current, name) ?? null,
      value,
    );
  });
  if (kept.length === 0) throw new AppError("proposal_empty");
  return Object.fromEntries(kept);
}

/**
 * What a proposal still says to someone who reads these fields: a field
 * hidden from them, deleted or turned into one nobody writes is left out.
 */
export function proposalValuesShown(
  columns: readonly (CellColumn & { name: string })[],
  values: Readonly<Record<string, unknown>>,
): ProposalValues {
  const shown: ProposalValues = {};
  for (const column of columns) {
    if (!Object.hasOwn(values, column.name) || !canKeepValue(column)) {
      continue;
    }
    const value = proposalValuesSchema.safeParse({
      [column.name]: values[column.name],
    });
    if (value.success)
      shown[column.name] = value.data[column.name] as CellValue;
  }
  return shown;
}
