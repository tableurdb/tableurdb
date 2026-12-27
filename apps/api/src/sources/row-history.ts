/**
 * A client row's history: the writes made through TableurDB (ADR 0007)
 * and the steps and seals of its statuses (ADR 0033), two trails read at
 * once, newest first. Its latest events only: when earlier ones exist,
 * `cut` says so, and the screen says it too. Of one `field`, the writes that
 * changed it and the changes found on it: a step changes no value.
 */
import type { Database } from "@tableurdb/db";
import type { ReadBudget } from "../read-budget.js";
import { HISTORY_PAGE } from "../trail-cursor.js";
import { readStatusEvents } from "./statuses.js";
import { readExternalAudit } from "./writes.js";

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
    })),
    ...statuses.map((event) => ({
      ...event,
      actingName: null as string | null,
    })),
  ].sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
  // Each trail gave one more than a page when it holds more.
  return {
    events: events.slice(0, HISTORY_PAGE),
    cut: events.length > HISTORY_PAGE || read.length > HISTORY_PAGE,
  };
}
