/**
 * A client row's history: the writes made through TableurDB (ADR 0007)
 * and the steps and seals of its statuses (ADR 0033), two trails read at
 * once, newest first. Its latest events only: when earlier ones exist,
 * `cut` says so, and the screen says it too. Of one `field`, the writes that
 * changed it and the changes found on it: a step changes no value.
 */
import { plainMentions } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { listComments } from "../data/comments.js";
import type { ReadBudget } from "../read-budget.js";
import { HISTORY_PAGE } from "../trail-cursor.js";
import { readStatusEvents } from "./statuses.js";
import { readExternalAudit } from "./writes.js";

/** A comment on a row that is gone, as the history of its key tells it. */
type FormerComment = { displayName: string; body: string; createdAt: string };

export async function readClientHistory(
  db: Database,
  tableId: string,
  rowId: string,
  hidden: (column: string) => boolean = () => false,
  budget?: ReadBudget,
  field?: string,
) {
  const writes = await readExternalAudit(
    db,
    tableId,
    rowId,
    hidden,
    budget,
    field,
  );
  const read = await readStatusEvents(db, tableId, rowId, hidden, budget);
  const statuses =
    field === undefined
      ? read
      : read.filter((event) => Object.hasOwn(event.oldValue ?? {}, field));
  const events = [
    ...writes.map((event) => ({
      ...event,
      actingName: null as string | null,
      fingerprint: null as string | null,
      missing: false,
      replaced: null,
    })),
    ...statuses.map((event) => ({
      ...event,
      actingName: null as string | null,
    })),
  ].sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
  const page = events.slice(0, HISTORY_PAGE);
  const said = await saidBefore(db, tableId, page, hidden);
  // Each trail gave one more than a page when it holds more.
  return {
    events: page.map((event) => ({
      ...event,
      comments: said.get(event) ?? [],
    })),
    cut: events.length > HISTORY_PAGE || read.length > HISTORY_PAGE,
  };
}

/** What was said of the rows that had this one's key, by the entry that ends each. */
async function saidBefore<Event extends { replaced: string | null }>(
  db: Database,
  tableId: string,
  events: readonly Event[],
  hidden: (column: string) => boolean,
) {
  const said = new Map<Event, FormerComment[]>();
  const ends = events.filter((event) => event.replaced !== null);
  if (ends.length === 0) return said;
  const fields = await db
    .selectFrom("dataColumns")
    .select("name")
    .where("tableId", "=", tableId)
    .where("deletedAt", "is", null)
    .execute();
  const shown = fields.map(({ name }) => name).filter((name) => !hidden(name));
  for (const event of ends) {
    const comments = await listComments(
      db,
      tableId,
      event.replaced ?? "",
      shown,
    );
    said.set(
      event,
      comments
        .filter((comment) => !comment.deleted)
        .map(({ displayName, body, createdAt }) => ({
          displayName,
          body: plainMentions(body),
          createdAt,
        })),
    );
  }
  return said;
}
