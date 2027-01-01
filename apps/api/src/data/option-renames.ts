/**
 * The names the options of a field were given, beside the trail (ADR 0311).
 * The rows follow a rename as it is made; what was kept from before it, in
 * the trash or a row's history, follows as it is given back.
 */
import {
  newOptionNames,
  type OptionRename,
  type RenamesSince,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import type { AuditTx } from "./audit-context.js";

/**
 * Keeps what a change renamed, once the rows and the field's settings are
 * written: whatever the trail held before it comes back through it.
 */
export async function keepRenames(
  tx: AuditTx,
  columnId: string,
  renames: readonly OptionRename[],
): Promise<void> {
  const names = newOptionNames(renames);
  if (names.size === 0) return;
  await tx
    .insertInto("optionRenames")
    .values({
      columnId,
      renames: JSON.stringify([...names].map(([from, to]) => ({ from, to }))),
    })
    .execute();
}

/** Whether an option of this field ever lost one of these names. */
export async function everRenamed(
  db: Database | AuditTx,
  columnId: string,
  names: readonly string[],
): Promise<boolean> {
  if (names.length === 0) return false;
  const kept = await db
    .selectFrom("optionRenames")
    .select("renames")
    .where("columnId", "=", columnId)
    .execute();
  return kept.some(({ renames }) =>
    (renames as OptionRename[]).some(({ from }) => names.includes(from)),
  );
}

/**
 * What the options of each field of a table were renamed since events of its
 * trail, in order: what an event holds from before is read through them
 * (`readUnderNamesNow`).
 */
export async function renamesSince(
  db: Database | AuditTx,
  events: readonly string[],
): Promise<(event: string, field: string) => RenamesSince> {
  const byField = new Map<string, OptionRename[][]>();
  const key = (event: string, field: string) => `${event} ${field}`;
  if (events.length > 0) {
    const rows = await db
      .selectFrom("auditEvents as e")
      .innerJoin("dataColumns as c", "c.tableId", "e.tableId")
      .innerJoin("optionRenames as r", "r.columnId", "c.id")
      .select(["e.id as event", "c.name as field", "r.renames"])
      .where("e.id", "in", [...new Set(events)])
      // An event of before the trail's order was kept is older than any.
      .where((eb) =>
        eb.or([
          eb("e.writeOrder", "is", null),
          eb("e.writeOrder", "<", eb.ref("r.writeOrder")),
        ]),
      )
      .orderBy("r.writeOrder")
      .execute();
    for (const { event, field, renames } of rows) {
      const since = byField.get(key(event, field)) ?? [];
      since.push(renames as OptionRename[]);
      byField.set(key(event, field), since);
    }
  }
  return (event, field) => byField.get(key(event, field)) ?? [];
}

/** The place of the last rename of a table's options among the writes. */
export async function lastRename(
  db: Database,
  tableId: string,
): Promise<string | null> {
  const last = await db
    .selectFrom("optionRenames as r")
    .innerJoin("dataColumns as c", "c.id", "r.columnId")
    .select((eb) => eb.fn.max("r.writeOrder").as("place"))
    .where("c.tableId", "=", tableId)
    .executeTakeFirst();
  return last?.place ?? null;
}

/** What a table's options were renamed after a place, up to another, by field. */
export async function renamesBetween(
  db: Database,
  tableId: string,
  after: string | null,
  upTo: string | null,
): Promise<Map<string, OptionRename[][]>> {
  const byField = new Map<string, OptionRename[][]>();
  if (upTo === null || upTo === after) return byField;
  const rows = await db
    .selectFrom("optionRenames as r")
    .innerJoin("dataColumns as c", "c.id", "r.columnId")
    .select(["c.name as field", "r.renames"])
    .where("c.tableId", "=", tableId)
    .where("r.writeOrder", ">", after ?? "0")
    .where("r.writeOrder", "<=", upTo)
    .orderBy("r.writeOrder")
    .execute();
  for (const { field, renames } of rows) {
    const since = byField.get(field) ?? [];
    since.push(renames as OptionRename[]);
    byField.set(field, since);
  }
  return byField;
}
