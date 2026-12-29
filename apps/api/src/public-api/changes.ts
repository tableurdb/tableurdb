/**
 * What changed in a table since a place (ADR 0232), for a program that
 * keeps a copy of it. The change trail says which rows; what they hold is
 * read as the caller reads it now.
 *
 * A place is a transaction's number and an event's id: the trail's events
 * of a table are read in that order, and only below the number of the
 * oldest transaction still writing. Past it an event may yet be written
 * under a lower number; below it none will be, so a place given once
 * misses nothing afterwards.
 */
import { createHash } from "node:crypto";
import { AppError, type EngineCatalog, isStampColumn } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import type { KeyRing } from "../auth/key-ring.js";
import { openSealedText, sealText } from "./sealed-text.js";

/** Where the changes are read from, and what the place was given for. */
export type ChangesPlace = {
  /** A transaction's number, as a decimal text: 64 bits. */
  xact: string;
  /** The id of the last event read of that transaction. */
  id: string;
  /** When everything before the place had been told, in seconds. */
  at: number;
  /** The database, the table and what the caller read of it, digested. */
  of: string;
};

/** After every event of a transaction: no id is greater. */
const LAST_ID = "ffffffff-ffff-ffff-ffff-ffffffffffff";

/**
 * How long a place stands. The trail keeps its events a year at least
 * (ADR 0069): a place older than this may ask for events that are gone,
 * with a day left for a transaction that was writing when it was given.
 */
export const PLACE_STANDS_SECONDS = 364 * 86_400;

const WRITTEN =
  /^(\d{1,20});([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12});(\d{1,12});([0-9a-f]{16})$/;

const USE = "changes-cursor" as const;

/**
 * The text an answer gives for the next call: the place, and a signature
 * only this instance can make. A program sends it back and reads nothing
 * in it.
 */
export function sealPlace(keys: KeyRing, place: ChangesPlace): string {
  return sealText(
    keys,
    USE,
    Buffer.from(
      `${place.xact};${place.id};${String(place.at)};${place.of}`,
    ).toString("base64url"),
  );
}

/** The place an answer's own text names, refused for any other text. */
export function openPlace(keys: KeyRing, text: string): ChangesPlace {
  const payload = openSealedText(keys, USE, text) ?? "";
  const [, xact, id, at, of] =
    WRITTEN.exec(Buffer.from(payload, "base64url").toString()) ?? [];
  if (
    xact === undefined ||
    id === undefined ||
    at === undefined ||
    of === undefined
  ) {
    throw new AppError("invalid_query", "since");
  }
  return { xact, id, at: Number(at), of };
}

/**
 * What a place is given for: the table, the database that holds it, and
 * what the caller reads of each record. A field added, changed, removed or
 * hidden changes what every record holds without an event for any, and a
 * database restored is another one: the place then stands for nothing.
 */
export function placeFor(
  tableId: string,
  store: string,
  engine: EngineCatalog,
): string {
  const fields = engine.table.columns
    .filter((column) => !engine.access?.hidden(engine.table.id, column.name))
    .map((column) => [
      column.name,
      column.label,
      column.fieldType,
      column.config,
      // A link whose table the caller does not read shows nothing.
      column.relation ? engine.readable(column.relation.targetTableId) : null,
    ]);
  return createHash("sha256")
    .update(JSON.stringify([tableId, store, fields]))
    .digest("hex")
    .slice(0, 16);
}

/** One event of the trail that names a row of the table. */
export type RowChange = {
  recordId: string;
  action: string;
  /** What an update changed, by column; null when it was not asked. */
  changed: string[] | null;
};

export type ChangesRead = {
  changes: RowChange[];
  /** Whether events remain under the horizon: the page was full. */
  more: boolean;
  /** Where the next call reads from. */
  xact: string;
  id: string;
  /** The database server's clock, in seconds. */
  now: number;
  /** The cluster and the database, which a restore changes. */
  store: string;
};

type ReadRow = {
  horizon: string;
  now: string;
  store: string;
  xact: string | null;
  id: string | null;
  recordId: string | null;
  action: string | null;
  changed: string[] | null;
};

/**
 * The events of a table past a place, oldest transaction first, up to
 * `limit` of them and never past the horizon; with no place, none, and the
 * place of now. One statement: the horizon is its own snapshot's, so every
 * event below it is one this statement sees.
 */
export async function readChanges(
  db: Database,
  asked: {
    tableId: string;
    since?: Pick<ChangesPlace, "xact" | "id"> | undefined;
    limit: number;
    /** Whether to say what each update changed. */
    changed: boolean;
  },
): Promise<ChangesRead> {
  // What an update changed is its new value against its old one, key by
  // key; a list of links keeps its field alone on both sides.
  const changed = asked.changed
    ? sql`case when e.action = 'update' then (
        select coalesce(array_agg(n.key), '{}')
        from jsonb_each(coalesce(e.new_value, '{}'::jsonb)) n
        where n.value is distinct from (e.old_value -> n.key)) end`
    : sql`null::text[]`;
  const events = asked.since
    ? sql`(
        select e.xact_id, e.id, e.record_id, e.action, ${changed} as changed
        from audit_events e
        where e.table_id = ${asked.tableId}::uuid
          and e.record_id is not null and e.xact_id is not null
          and e.xact_id < h.xmin
          and (e.xact_id, e.id) > (${asked.since.xact}::xid8, ${asked.since.id}::uuid)
        order by e.xact_id, e.id
        limit ${asked.limit}
      )`
    : sql`(
        select null::xid8 as xact_id, null::uuid as id, null::uuid as record_id,
          null::audit_action as action, null::text[] as changed
        where false
      )`;
  const { rows } = await sql<ReadRow>`
    with h as (
      select pg_snapshot_xmin(pg_current_snapshot()) as xmin
    )
    select h.xmin::text as "horizon",
      floor(extract(epoch from now()))::text as "now",
      (select c.system_identifier::text || ':' || d.oid::text
         from pg_control_system() c, pg_database d
        where d.datname = current_database()) as "store",
      e.xact_id::text as "xact", e.id::text as "id",
      e.record_id::text as "recordId", e.action::text as "action",
      e.changed as "changed"
    from h left join lateral ${events} e on true
    order by e.xact_id, e.id
  `.execute(db);
  const first = rows[0];
  if (!first) throw new Error("changes: no horizon");
  const changes = rows.flatMap((row) =>
    row.recordId === null || row.action === null
      ? []
      : [{ recordId: row.recordId, action: row.action, changed: row.changed }],
  );
  const more = asked.since !== undefined && changes.length === asked.limit;
  const last = rows.at(-1);
  return {
    changes,
    more,
    // A full page goes on after its last event. A short one read every
    // event under the horizon: the next call starts at the horizon itself.
    ...(more && last?.xact && last.id
      ? { xact: last.xact, id: last.id }
      : { xact: String(BigInt(first.horizon) - 1n), id: LAST_ID }),
    now: Number(first.now),
    store: first.store,
  };
}

/**
 * The rows a page of events tells of, each once, in the order first met.
 * An update that changed hidden fields and nothing the caller reads says
 * nothing: neither that the row changed, nor when.
 */
export function rowsTold(
  changes: readonly RowChange[],
  hidden: ReadonlySet<string>,
): string[] {
  const told = new Set<string>();
  for (const change of changes) {
    if (hidden.size > 0 && changesOnlyHidden(change, hidden)) continue;
    told.add(change.recordId);
  }
  return [...told];
}

/** The row's own stamps, which every update moves. */
const STAMPS = new Set(["tableurdb_updated_at", "tableurdb_updated_by"]);

/** Those, and the ones of chosen fields: what moved them is told, or is not. */
const isStamp = (name: string) => STAMPS.has(name) || isStampColumn(name);

function changesOnlyHidden(
  change: RowChange,
  hidden: ReadonlySet<string>,
): boolean {
  if (change.action !== "update" || change.changed === null) return false;
  const fields = change.changed.filter((name) => !isStamp(name));
  return fields.length > 0 && fields.every((name) => hidden.has(name));
}
