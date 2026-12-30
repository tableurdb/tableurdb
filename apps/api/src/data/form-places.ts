/**
 * The answers a form's links have taken (ADR 0291). A form may take so many,
 * or one from each person: they are counted under a lock, in the write that
 * adds one, so that two people who send the last at once are not both taken.
 */
import {
  AppError,
  type ErrorCode,
  formWindow,
  type FormWindow,
  MAX_FORM_ANSWERS,
  type ViewConfig,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import type { WriteMeta } from "../services/rows.js";
import type { AuditTx } from "./audit-context.js";

/** Where a form's link stands for whoever opens it. */
export type FormStanding = FormWindow | "full" | "answered";

/** A form as one of its links takes an answer. */
export type FormTaken = {
  viewId: string;
  table: { storage: string; physicalName: string };
  form: ViewConfig["form"];
  /** Who is signed in, where the link asks that they are. */
  personId: string | null;
};

type Executor = Database | AuditTx;

/**
 * Whether an answer still holds its place: its row is there or, of a client's
 * table, whose rows are not looked for, its database did not refuse it.
 */
function holds({ table }: Pick<FormTaken, "table">) {
  return table.storage === "external"
    ? sql<boolean>`not exists (
        select from external_write_steps s
         where s.write_id = a.write_id and s.step = 'abandoned')`
    : sql<boolean>`exists (
        select from ${sql.table(table.physicalName)} r
         where r.id = a.row_id::uuid)`;
}

/** How many answers hold a place, `most` at the most. */
export async function answersTaken(
  db: Executor,
  taken: Pick<FormTaken, "viewId" | "table">,
  most: number = MAX_FORM_ANSWERS,
): Promise<number> {
  const { rows } = await sql<{ count: string }>`
    select count(*) as count from (
      select from form_answers a
       where a.view_id = ${taken.viewId} and ${holds(taken)}
       limit ${most}) held`.execute(db);
  return Number(rows[0]?.count ?? 0);
}

async function hasAnswered(
  db: Executor,
  taken: FormTaken,
  personId: string,
): Promise<boolean> {
  const { rows } = await sql`
    select from form_answers a
     where a.view_id = ${taken.viewId} and a.user_id = ${personId}
       and ${holds(taken)}
     limit 1`.execute(db);
  return rows.length > 0;
}

/** Whether a form has a place left for whoever answers it. */
async function placeLeft(
  db: Executor,
  taken: FormTaken,
): Promise<"open" | "full" | "answered"> {
  const { maxAnswers, oncePerPerson } = taken.form ?? {};
  if (
    oncePerPerson === true &&
    taken.personId !== null &&
    (await hasAnswered(db, taken, taken.personId))
  ) {
    return "answered";
  }
  return maxAnswers !== undefined &&
    (await answersTaken(db, taken, maxAnswers)) >= maxAnswers
    ? "full"
    : "open";
}

/** Where a form's link stands now: its time first, then its places. */
export async function formStanding(
  db: Executor,
  taken: FormTaken,
): Promise<FormStanding> {
  const window = formWindow(taken.form);
  return window === "open" ? placeLeft(db, taken) : window;
}

const REFUSED: Record<Exclude<FormStanding, "open">, ErrorCode> = {
  not_yet: "form_closed",
  ended: "form_closed",
  full: "form_full",
  answered: "form_answered",
};

/** Refuses what is asked of a form that takes no answer. */
export function assertTaking(standing: FormStanding): void {
  if (standing !== "open") throw new AppError(REFUSED[standing]);
}

/**
 * Notes an answer in the write that adds its row, once a place is seen to be
 * left: a refusal here takes the row back. The lock is the form's own, held
 * until that write ends; a form with no such limit takes none.
 */
export async function noteAnswer(
  db: Executor,
  taken: FormTaken,
  made: Parameters<NonNullable<WriteMeta["made"]>>[1],
): Promise<void> {
  const [rowId] = made.rowIds;
  if (rowId === undefined) return;
  const note = async (tx: Executor) => {
    if (
      taken.form?.maxAnswers !== undefined ||
      taken.form?.oncePerPerson === true
    ) {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`form_answers:${taken.viewId}`}, 0))`.execute(
        tx,
      );
      assertTaking(await placeLeft(tx, taken));
    }
    await tx
      .insertInto("formAnswers")
      .values({
        viewId: taken.viewId,
        rowId,
        userId: taken.personId,
        writeId: made.writeIds?.[0] ?? null,
      })
      .execute();
  };
  // A client's table is written in its own database: what is noted here is
  // kept before that one commits, in a transaction of its own.
  if (made.writeIds) await db.transaction().execute(note);
  else await note(db);
}
