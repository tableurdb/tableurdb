import { ownValue } from "@tableurdb/core";
import type { RowEvent } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { isLinkMarker } from "../data/row-links.js";

/** Audit actions on rows, and the webhook event each one is. */
const EVENT_OF = {
  insert: "insert",
  update: "update",
  delete: "delete",
  submit: "status",
  lock: "status",
  unlock: "status",
  sign: "status",
  transition: "status",
} as const satisfies Record<string, RowEvent["event"]>;

type AuditAction = keyof typeof EVENT_OF;

type AuditEntry = {
  id: string;
  occurred_at: Date | string;
  user_id: string;
  action: AuditAction;
  table_id: string;
  record_id: string;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  source: string | null;
};

/** Bookkeeping columns that change with every write. */
function isBookkeeping(name: string): boolean {
  return name.startsWith("tableurdb_") && name !== "tableurdb_status";
}

/** Fields whose value differs between two versions of a row. */
export function changedColumns(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): string[] {
  const names = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  return [...names].filter(
    (name) =>
      name !== "id" &&
      !isBookkeeping(name) &&
      JSON.stringify(ownValue(before, name) ?? null) !==
        JSON.stringify(ownValue(after, name) ?? null),
  );
}

/** The states a step moved a row between, as the trail kept the row. */
function stepOf(entry: AuditEntry): Pick<RowEvent, "status"> {
  const from = entry.old_value?.["tableurdb_status"];
  const to = entry.new_value?.["tableurdb_status"];
  return typeof from === "string" && typeof to === "string"
    ? { status: { from: from.slice(0, 64), to: to.slice(0, 64) } }
    : {};
}

export function eventOf(entry: AuditEntry, depth: number): RowEvent {
  const event = EVENT_OF[entry.action];
  const at =
    entry.occurred_at instanceof Date
      ? entry.occurred_at.toISOString()
      : new Date(entry.occurred_at).toISOString();
  return {
    tableId: entry.table_id,
    event,
    rowId: entry.record_id,
    ...(event === "update" || event === "status"
      ? {
          columns: changedColumns(entry.old_value, entry.new_value).slice(
            0,
            500,
          ),
        }
      : {}),
    ...(event === "status" ? stepOf(entry) : {}),
    actorId: entry.user_id,
    ...(entry.source ? { source: entry.source.slice(0, 100) } : {}),
    ...(depth > 0 ? { depth } : {}),
    at,
    auditId: entry.id,
  };
}

/**
 * Whether an entry is told outside: a row moved among the others is in the
 * trail, and none of its fields changed.
 */
function changedSomething(event: RowEvent): boolean {
  return event.event !== "update" || event.columns?.length !== 0;
}

/**
 * The row events of one committed transaction, in the order they happened:
 * the entries that have its number and the moment it began, which is when
 * each says it occurred. The number alone also names the entries of a
 * transaction of the cluster the database was restored from.
 */
export async function transactionEvents(
  db: Database,
  transaction: { xact: string; at?: string | undefined },
  depth: number,
): Promise<RowEvent[]> {
  const { xact, at } = transaction;
  // Raw SQL, read without the camelCase mapping: the columns keep their names.
  const { rows } = await sql<AuditEntry>`
    select id, occurred_at, user_id, action, table_id, record_id,
      old_value, new_value, source
    from audit_events
    where xact_id = ${xact}::xid8
      and (${at ?? null}::timestamptz is null or occurred_at = ${at ?? null}::timestamptz)
      and table_id is not null
      and record_id is not null
      and action::text in (${sql.join(
        Object.keys(EVENT_OF).map((action) => sql`${action}`),
        sql`, `,
      )})
    order by occurred_at, write_order, id
  `.execute(db.withoutPlugins());
  const keyOf = (row: AuditEntry) => `${row.table_id} ${row.record_id}`;
  const added = new Set(
    rows.filter((row) => row.action === "insert").map(keyOf),
  );
  return (
    [...rows]
      // A delete keeps its many-to-many links in an internal entry: not an event.
      .filter((row) => !isLinkMarker(row.old_value))
      // A row added with its links has an entry for them too: told as added, it
      // is read with them, and nobody has changed it.
      .filter((row) => row.action !== "update" || !added.has(keyOf(row)))
      .map((row) => eventOf(row, depth))
      .filter(changedSomething)
  );
}
