/**
 * A base's activity, read by its members: who changed what,
 * and when, in the tables, fields, and rows each member may see. A table
 * where a row rule keeps some rows from them is left out, as the home
 * page leaves out its last change: its events could tell of those rows.
 * A field they may not see, or see on some rows only, is left out of an
 * edit, and an edit of such fields alone is not told. Field names only: values stay in each row's
 * history, behind its rights.
 */
import {
  cutTo,
  type ActivityEvent,
  type ActivityKind,
  type Binding,
  cellText,
  compareCodeUnits,
  effectiveTableRole,
  type EngineAccess,
  roleGrants,
  ownValue,
  viewAllowance,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type RawBuilder, sql } from "kysely";
import { keyColumnNames, readerAccess, readerEngine } from "./acl.js";
import { changedKeys } from "./audit-keys.js";
import { loadCatalogRows, type CatalogRows } from "./engine.js";
import { liveTable } from "./live.js";
import { readPage } from "./rows.js";

type Reader = { userId: string; bindings: readonly Binding[] };

const ROW_KINDS: Readonly<Record<string, ActivityKind>> = {
  insert: "row_added",
  update: "row_changed",
  delete: "row_deleted",
  submit: "row_submitted",
  lock: "row_locked",
  unlock: "row_unlocked",
  sign: "row_signed",
};

const ACTIONS = [...Object.keys(ROW_KINDS), "catalog", "open"];

/**
 * How many events of one kind one person may make in a table and a minute
 * and still be told each on its line. Past it they are one, with their
 * number: an import's rows would otherwise fill a thousand pages.
 */
const TOLD_APART = 5;

/** The edits of one row in a minute whose fields its one line names. */
const FIELDS_OF = 50;

/** Events a page may count before it stops short of its limit. */
const COUNTED_EVENTS = 200_000;

/**
 * Whether an edit of a field is named to the reader: not when it is hidden
 * from them, nor when they see it on some rows only (ADR 0144), since the
 * row it changed on may be one where it is hidden.
 */
function namedInEdits(
  access: EngineAccess | undefined,
  tableId: string,
  name: string,
): boolean {
  return (
    !access?.hidden(tableId, name) &&
    access?.shownOn?.(tableId, name) === undefined
  );
}

/**
 * Whether a field was deleted for good from a table where the reader's rules
 * keep some field from them, or that they read through some views alone: what
 * a rule said of it went with it, and it is not named to them, as in a row's
 * past (`hiddenInPast`). One in the trash is held to its rules still.
 */
async function goneUnderRules(
  db: Database,
  reader: Reader,
  baseId: string,
  tableIds: readonly string[],
  access: EngineAccess | undefined,
): Promise<(tableId: string, name: string) => boolean> {
  const ruled = tableIds.filter(
    (id) =>
      access?.narrowsFields?.(id) === true ||
      viewAllowance(reader.bindings, id, baseId) !== null,
  );
  if (ruled.length === 0) return () => false;
  const fields = await db
    .selectFrom("dataColumns")
    .select(["tableId", "name"])
    .where("tableId", "in", ruled)
    .execute();
  const known = new Map(ruled.map((id) => [id, new Set<string>()]));
  for (const { tableId, name } of fields) known.get(tableId)?.add(name);
  return (tableId, name) => known.get(tableId)?.has(name) === false;
}

/** A trail event as the page reads it, its instant to the microsecond. */
type TrailEvent = {
  id: string;
  at: string;
  userId: string;
  userName: string | null;
  action: string;
  tableId: string;
  recordId: string | null;
  oldValue: unknown;
  newValue: unknown;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** Where a page ends, and the next begins. */
function cursorOf(event: TrailEvent): string {
  return `${event.at}_${event.id}`;
}

type Described = Omit<ActivityEvent, "row">;

/**
 * What one trail event tells the reader, or nothing: a row's edit by the
 * fields they see, a field or a table's change by its name.
 */
function describe(
  event: TrailEvent,
  catalog: CatalogRows,
  access: EngineAccess | undefined,
  gone: (tableId: string, name: string) => boolean,
): Described | null {
  const table = catalog.tables.find((item) => item.id === event.tableId);
  if (!table) return null;
  const base = {
    id: event.id,
    at: new Date(event.at).toISOString(),
    by: { id: event.userId, name: event.userName ?? "" },
    count: 1,
    tableId: table.id,
    table: table.name,
    rowId: null,
    fields: [],
    field: null,
    before: null,
  };
  const hidden = (name: string) => access?.hidden(table.id, name) ?? false;
  const unnamed = (name: string) => !namedInEdits(access, table.id, name);
  const rowKind = ROW_KINDS[event.action];
  if (rowKind) {
    const own = new Map(
      catalog.columns
        .filter((column) => column.tableId === table.id)
        .map((column) => [column.name, column.label]),
    );
    if (rowKind !== "row_changed") {
      return { ...base, kind: rowKind, rowId: event.recordId };
    }
    const keys = changedKeys(event.oldValue, event.newValue);
    const fields = keys.flatMap((key) => {
      const label = own.get(key);
      return label !== undefined && !unnamed(key) ? [label] : [];
    });
    if (fields.length > 0) {
      return { ...base, kind: "row_changed", rowId: event.recordId, fields };
    }
    // Moved by hand (ADR 0060): its place changed, and nothing else seen.
    return keys.includes("tableurdb_position")
      ? { ...base, kind: "row_moved", rowId: event.recordId }
      : null;
  }
  if (event.action === "open") {
    return { ...base, kind: "table_opened" };
  }
  const before = record(event.oldValue);
  const after = record(event.newValue);
  const item = after ?? before;
  if (!item) return null;
  if ("field_type" in item) {
    const name = text(item.name);
    if (!name || hidden(name) || gone(table.id, name)) return null;
    const label = text(after?.label) ?? text(before?.label) ?? name;
    if (!before || (before.deleted_at && after && !after.deleted_at)) {
      return { ...base, kind: "field_added", field: label };
    }
    if (!after || (after.deleted_at && !before.deleted_at)) {
      return { ...base, kind: "field_deleted", field: label };
    }
    // A field moved among the others changed nothing of itself.
    const keys = changedKeys(before, after).filter((key) => key !== "position");
    if (keys.length === 0) return null;
    const previous = text(before.label);
    return {
      ...base,
      kind: "field_changed",
      field: label,
      before: previous !== label ? previous : null,
    };
  }
  if ("physical_name" in item && "base_id" in item) {
    if (!before) return after ? { ...base, kind: "table_added" } : null;
    const previous = text(before.name);
    return after && previous && previous !== text(after.name)
      ? { ...base, kind: "table_renamed", before: previous }
      : null;
  }
  return null;
}

/** The minute an instant is in, written as the trail's instants are. */
function minuteOf(at: string): string {
  return `${at.slice(0, 16)}:00.000000Z`;
}

/** The minute after the one an instant is in. */
function minuteAfter(at: string): string {
  const next = new Date(Date.parse(minuteOf(at)) + 60_000);
  return minuteOf(next.toISOString());
}

/** What every read of the trail here keeps of it. */
const TOLD = sql`
  a.action::text = any(${ACTIONS}::text[])
  -- A table's fields made with it are told by its creation: a table's own
  -- row is the one that names its base.
  and not (
    a.action = 'catalog' and a.old_value is null
    and a.new_value ? 'field_type'
    and exists (
      select 1 from audit_events m
      where m.table_id = a.table_id
        and m.occurred_at = a.occurred_at
        and m.action = 'catalog' and m.old_value is null
        and m.new_value ? 'base_id'
    )
  )`;

/** An event as `TrailEvent` names it, from `audit_events a` and its author. */
const AS_READ = sql`
  a.id,
  to_char(a.occurred_at at time zone 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
  a.user_id as "userId", u.display_name as "userName",
  a.action::text as action, a.table_id as "tableId",
  a.record_id as "recordId", a.old_value as "oldValue",
  a.new_value as "newValue"`;

/**
 * The newest events before an instant, newest first: by id and instant,
 * each table's by its own index; then their payloads, for those only.
 */
async function newestEvents(
  db: Database,
  tableIds: readonly string[],
  until: string | undefined,
  limit: number,
): Promise<TrailEvent[]> {
  const before = until ? sql`and a.occurred_at < ${until}::timestamptz` : sql``;
  const { rows } = await sql<TrailEvent>`
    with page as (
      select e.id, e.occurred_at
      from unnest(${tableIds}::uuid[]) as t(id)
      cross join lateral (
        select a.id, a.occurred_at
        from audit_events a
        where a.table_id = t.id and ${TOLD} ${before}
        order by a.occurred_at desc, a.id desc
        limit ${limit}
      ) e
      order by e.occurred_at desc, e.id desc
      limit ${limit}
    )
    select ${AS_READ}
    from page p
    join audit_events a on a.id = p.id
    left join users u on u.id = a.user_id
    order by p.occurred_at desc, p.id desc
  `.execute(db);
  return rows;
}

/** An event that stands for a burst: how many it is, and of how many rows. */
type Counted = TrailEvent & { total: number; rows: number };

/**
 * A whole minute of the trail, however much was written in it: what one
 * person did of a kind in a table is counted, and read itself only when it
 * is told apart, a burst by its oldest event alone, or by some of its edits
 * when they are all of one row. An edit counts when it changed a field of
 * `seen`, what the reader sees of each table, or else moved its row.
 */
async function minuteEvents(
  db: Database,
  minute: string,
  seen: Readonly<Record<string, readonly string[]>>,
): Promise<Counted[]> {
  const changed = (name: RawBuilder<unknown>) =>
    sql`coalesce(a.old_value -> ${name}, 'null')
      is distinct from coalesce(a.new_value -> ${name}, 'null')`;
  // Never folded into what reads it: it would be worked out again each time.
  const told = sql`
    cross join lateral (
      select case
        when a.action <> 'update' then a.action::text
        when exists (
          select 1 from unnest(s.names) as field(name)
          where ${changed(sql`field.name`)}
        ) then 'changed'
        when ${changed(sql`'tableurdb_position'`)} then 'moved'
      end as kind
      offset 0
    ) k`;
  const within = sql`
    a.occurred_at >= ${minute}::timestamptz
    and a.occurred_at < ${minute}::timestamptz + interval '1 minute'
    and ${TOLD}`;
  const { rows } = await sql<Counted>`
    with seen as materialized (
      select key::uuid as table_id,
        array(select jsonb_array_elements_text(value)) as names
      from jsonb_each(${JSON.stringify(seen)}::jsonb)
    ),
    -- By row first, then by kind: counting distinct rows would sort them.
    by_row as (
      select a.table_id, a.user_id, a.action, k.kind, a.record_id,
        count(*) as total, min(a.occurred_at) as first
      from seen s
      join audit_events a on a.table_id = s.table_id
      ${told}
      where ${within} and k.kind is not null
      group by a.table_id, a.user_id, a.action, k.kind, a.record_id
    ),
    done as (
      select table_id, user_id, action, kind, sum(total)::int as total,
        count(*)::int as rows, min(first) as first
      from by_row
      group by table_id, user_id, action, kind
    )
    select e.*, d.total, d.rows
    from done d
    join seen s on s.table_id = d.table_id
    cross join lateral (
      select ${AS_READ}
      from (
        select a.id, a.occurred_at
        from audit_events a
        where a.table_id = d.table_id and a.user_id = d.user_id
          and a.action = d.action and a.occurred_at >= d.first and ${within}
        order by a.occurred_at, a.id
      ) o
      join audit_events a on a.id = o.id
      ${told}
      left join users u on u.id = a.user_id
      where k.kind = d.kind
      order by o.occurred_at, o.id
      limit case
        when d.action in ('catalog', 'open') then null
        when d.total <= ${TOLD_APART} then d.total
        when d.rows = 1 then ${FIELDS_OF}
        else 1
      end
    ) e
  `.execute(db);
  return rows;
}

/** A line of the page, and where it stands in it. */
type Line = { cursor: string; told: Described };

/**
 * The events as the page tells them, newest first: each on its line, or a
 * burst (what one person did of a kind in a table and a minute, past
 * `TOLD_APART`) on one, with the number of its rows; one row edited many
 * times keeps its name, and the fields those edits changed.
 *
 * A burst stands at its oldest event: it keeps its place while it grows, and
 * events told apart on one page, then part of a burst when the next is read,
 * are told again there rather than lost.
 */
function linesOf(
  events: ReadonlyArray<TrailEvent | Counted>,
  tell: (event: TrailEvent) => Described | null,
): Line[] {
  type Group = { lines: Line[]; rows: Set<string | null>; counted?: Counted };
  const groups = new Map<string, Group>();
  const alone: Line[] = [];
  for (const event of events) {
    const told = tell(event);
    if (!told) continue;
    const line = { cursor: cursorOf(event), told };
    // A field or a table's change is told by its name: always apart.
    if (!ownValue(ROW_KINDS, event.action)) {
      alone.push(line);
      continue;
    }
    const key = [minuteOf(event.at), event.tableId, event.userId, told.kind];
    const group = groups.get(key.join()) ?? { lines: [], rows: new Set() };
    group.lines.push(line);
    group.rows.add(event.recordId);
    if ("total" in event) group.counted = event;
    groups.set(key.join(), group);
  }
  const bursts = [...groups.values()].flatMap(({ lines, rows, counted }) => {
    const total = counted?.total ?? lines.length;
    const oldestFirst = [...lines].sort((a, b) =>
      compareCodeUnits(a.cursor, b.cursor),
    );
    const [oldest] = oldestFirst;
    if (!oldest || total <= TOLD_APART) return lines;
    const count = counted?.rows ?? rows.size;
    const fields = oldestFirst
      .slice(0, FIELDS_OF)
      .flatMap(({ told }) => told.fields);
    const told =
      count > 1
        ? { ...oldest.told, count, rowId: null, fields: [] }
        : { ...oldest.told, fields: [...new Set(fields)] };
    return [{ ...oldest, told }];
  });
  return [...alone, ...bursts].sort((a, b) =>
    compareCodeUnits(b.cursor, a.cursor),
  );
}

/** After every event of a minute's start, and before all that came earlier. */
const NO_EVENT = "00000000-0000-0000-0000-000000000000";

/**
 * A page of the base's activity for the reader, newest first: up to `limit`
 * lines. Read as whole minutes, a few times at most: the newest events, then
 * the minute they were cut in, counted. An import of a large file or the
 * deletion of many rows is one line a minute, and a page that met several
 * stops short of its limit rather than count on. `next` says where to go on
 * from: the same minute is read again, less what was told of it.
 */
export async function baseActivity(
  db: Database,
  reader: Reader,
  input: { baseId: string; before?: string; limit: number },
): Promise<{ events: ActivityEvent[]; next: string | null }> {
  const ids = (
    await db
      .selectFrom("dataTables")
      .select("id")
      .where("baseId", "=", input.baseId)
      .where("storage", "=", "native")
      .where(liveTable())
      .execute()
  ).map((row) => row.id);
  const catalog = await loadCatalogRows(db, ids);
  const readable = catalog.tables.filter((table) =>
    roleGrants(
      effectiveTableRole(reader.bindings, table.id, table.baseId),
      "rows.read",
    ),
  );
  const access = readerAccess(
    reader,
    readable,
    keyColumnNames(readable, catalog.columns),
  );
  const tables = readable
    .filter((table) => !access?.rowFilter(table.id))
    .map((table) => table.id);
  if (tables.length === 0) return { events: [], next: null };

  const seen: Record<string, string[]> = Object.fromEntries(
    tables.map((id) => [id, []]),
  );
  for (const { tableId, name } of catalog.columns) {
    if (namedInEdits(access, tableId, name)) {
      ownValue(seen, tableId)?.push(name);
    }
  }
  const gone = await goneUnderRules(db, reader, input.baseId, tables, access);
  const tell = (event: TrailEvent) => describe(event, catalog, access, gone);

  const { before, limit } = input;
  const [from, fromId] = before?.split("_") ?? [];
  let until =
    from === undefined || fromId === NO_EVENT ? from : minuteAfter(from);
  const lines: Line[] = [];
  const take = (read: readonly Line[]) =>
    lines.push(...read.filter(({ cursor }) => !before || cursor < before));
  let more = true;
  let counted = 0;
  for (
    let reads = 0;
    more && lines.length <= limit && reads < 5 && counted < COUNTED_EVENTS;
    reads += 1
  ) {
    const events = await newestEvents(db, tables, until, limit * 3);
    const oldest = events.at(-1);
    more = events.length === limit * 3;
    const cut = more && oldest ? minuteOf(oldest.at) : undefined;
    take(
      linesOf(
        events.filter((event) => minuteOf(event.at) !== cut),
        tell,
      ),
    );
    if (!cut || lines.length > limit) break;
    const minute = await minuteEvents(db, cut, seen);
    counted += minute.reduce((sum, event) => sum + event.total, 0);
    take(linesOf(minute, tell));
    until = cut;
  }
  const page = lines.slice(0, limit);
  const last = page.at(-1);
  let next: string | null = null;
  if (lines.length > limit && last) {
    next = last.cursor;
  } else if (more && until) {
    const older = await newestEvents(db, tables, until, 1);
    if (older.length > 0) next = `${until}_${NO_EVENT}`;
  }
  return {
    events: await withRowNames(
      db,
      reader,
      page.map(({ told }) => told),
    ),
    next,
  };
}

/**
 * Each edited row's primary field, as the reader reads it now: a page of
 * rows a table, through their own field and row rules. A row since
 * deleted, or a primary field they may not see, names nothing.
 */
async function withRowNames(
  db: Database,
  reader: Reader,
  events: readonly Described[],
): Promise<ActivityEvent[]> {
  const byTable = new Map<string, Set<string>>();
  for (const event of events) {
    if (!event.rowId) continue;
    const ids = byTable.get(event.tableId) ?? new Set<string>();
    ids.add(event.rowId);
    byTable.set(event.tableId, ids);
  }
  const names = new Map<string, string>();
  for (const [tableId, ids] of byTable) {
    const { engine } = await readerEngine(db, tableId, reader);
    const primary = engine.table.primaryColumn;
    if (!primary || engine.access?.hidden(tableId, primary)) continue;
    const page = await readPage(
      db,
      engine,
      { rowIds: [...ids], limit: ids.size, fields: [primary] },
      { total: false },
    );
    for (const row of page.rows) {
      const name = cellText(ownValue(row, primary)).trim();
      if (name) names.set(row.id, cutTo(name, 200));
    }
  }
  return events.map((event) => ({
    ...event,
    row: event.rowId === null ? null : (names.get(event.rowId) ?? null),
  }));
}
