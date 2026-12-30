/**
 * An answer corrected by whoever sent it (ADR 0308): the form's own link,
 * opened with the key its page sent the answer under, on the row that answer
 * made. All that link asks is asked again, and nothing more is given.
 */
import { AppError, type EngineTable, type ViewConfig } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { madeByKey } from "../public-api/creation-key.js";

const DAY_MS = 86_400_000;

/**
 * What an answer is known again by, sent under `key` by its page, and by the
 * account that answered where the link asks for one. A program's own key holds
 * no line break: none is ever an answer's.
 */
export function answerKey(
  { shareId, actorId }: { shareId: string; actorId: string },
  key: string,
) {
  return { userId: actorId, key: ["form", shareId, key].join("\n") };
}

/**
 * The row the answer sent under `key` made, while its form lets it be
 * corrected. A client's row is not: it is known by its key alone, which its
 * database may give to somebody else's without a word here.
 */
export async function rowToCorrect(
  db: Database,
  {
    shareId,
    config,
    table,
    actorId,
  }: {
    shareId: string;
    actorId: string;
    config: ViewConfig;
    table: EngineTable;
  },
  key: string,
): Promise<string> {
  const settled = new AppError("answer_settled");
  const days = config.form?.correctDays;
  if (days === undefined || table.external) throw settled;
  const made = await madeByKey(db, answerKey({ shareId, actorId }, key));
  const [rowId] = made?.rowIds ?? [];
  if (!made || rowId === undefined) throw settled;
  if (Date.now() >= made.at.getTime() + days * DAY_MS) throw settled;
  return rowId;
}
