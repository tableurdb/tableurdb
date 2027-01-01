import { rulesOwner } from "./acting-context.js";
import {
  type AggregateFn,
  AppError,
  type Binding,
  effectiveTableRole,
  roleFor,
  roleGrants,
  buildAggregates,
  aggregateAddsUp,
  buildChartGroups,
  buildHistogram,
  type ChartPeriod,
  type ChartType,
  type CreateDashboardInput,
  type DashboardFilter,
  dashboardFiltersFor,
  dashboardFiltersSchema,
  dashboardWidgetConfigSchema,
  DEFAULT_HISTOGRAM_BINS,
  decimalToNumber,
  describeColumns,
  type EngineCatalog,
  MAX_CHART_CATEGORIES,
  MAX_CHART_SERIES,
  andFilters,
  type DaysCovered,
  type PeriodChoice,
  type PeriodCovered,
  periodsCompared,
  filterColumnNames,
  type FilterGroup,
  type MetricFn,
  type ReadSpec,
  type RowState,
  type UpsertWidgetInput,
  type WidgetMade,
  widgetSize,
  firstFreeSpot,
  movedAside,
  sameDocument,
  widgetsOverlap,
  isComputedType,
  isFieldType,
  widgetConfigForReader,
  fieldsKept,
  widgetFields,
  widgetRowsMin,
  ownValue,
  textPastFloat,
  widgetByDates,
} from "@tableurdb/core";
import type { Database, DashboardRow, WidgetRow } from "@tableurdb/db";
import { loadKeyColumnNames, readerAccess, readerEngine } from "./acl.js";
import { type AuditTx, withAudit } from "./audit-context.js";
import { everyDate } from "./chart-dates.js";
import { liveColumn, liveDashboard, liveTable, liveView } from "./live.js";
import {
  aggregateRows,
  guardingLongJoins,
  readPage,
  readTransaction,
  safeTimeZone,
  shownAmong,
} from "./rows.js";
import { applyControlPlaneReadSpec } from "../sources/control-plane-read-filter.js";
import { viewCounted } from "./view-read.js";
import {
  type GroupedColumn,
  groupedColumns,
  keyOrder,
  keyText,
  groupedPeople,
  nameGroups,
  orderedOptions,
} from "./group-keys.js";
import type { PersonNamed } from "./people-named.js";
import { type PivotTable, readPivot } from "./pivot.js";
import { assertAsOpened } from "./over-others.js";
import { isUniqueViolation } from "./schema-ops.js";
import { placesMoved } from "./whole-order.js";

export async function listDashboards(db: Database, baseId: string) {
  return db
    .selectFrom("dashboards")
    .select(["id", "name", "description", "position", "updatedAt"])
    .where("baseId", "=", baseId)
    .where(liveDashboard())
    .orderBy("position", "asc")
    .orderBy("createdAt", "asc")
    .execute();
}

/**
 * Of these dashboards of a base, those whose every widget reads a table
 * the reader may read: what someone reached through some of its tables
 * is shown of them (ADR 0131).
 */
export async function dashboardsReadable(
  db: Database,
  bindings: readonly Binding[],
  baseId: string,
  dashboardIds: readonly string[],
): Promise<Set<string>> {
  if (dashboardIds.length === 0) return new Set();
  const widgets = await db
    .selectFrom("dashboardWidgets")
    .select(["dashboardId", "kind", "config"])
    .where("dashboardId", "in", dashboardIds)
    .execute();
  const shown = new Set(dashboardIds);
  // A text reads no table: it is for whoever is shown what it stands by.
  const texts = widgets.filter(({ kind }) => kind === "text");
  const drawn = widgets.filter(({ kind }) => kind !== "text");
  const withFigures = new Set(drawn.map(({ dashboardId }) => dashboardId));
  for (const { dashboardId } of texts) {
    if (!withFigures.has(dashboardId)) shown.delete(dashboardId);
  }
  for (const widget of drawn) {
    const tableId = widget.config.tableId;
    if (
      typeof tableId !== "string" ||
      !roleGrants(effectiveTableRole(bindings, tableId, baseId), "rows.read")
    ) {
      shown.delete(widget.dashboardId);
    }
  }
  return shown;
}

/**
 * Whether a dashboard is shown to whoever holds these roles: to a role on its
 * base, or by its tables when they read them all (ADR 0131).
 */
export async function dashboardShownTo(
  db: Database,
  bindings: readonly Binding[],
  dashboard: Pick<DashboardRow, "id" | "baseId">,
): Promise<boolean> {
  const { id, baseId } = dashboard;
  const role = roleFor(bindings, "base", baseId);
  if (role) return roleGrants(role, "rows.read");
  return (await dashboardsReadable(db, bindings, baseId, [id])).has(id);
}

export async function getDashboard(db: Database, dashboardId: string) {
  const dashboard = await loadDashboard(db, dashboardId);
  const widgets = await db
    .selectFrom("dashboardWidgets")
    .selectAll()
    .where("dashboardId", "=", dashboardId)
    .orderBy("y", "asc")
    .orderBy("x", "asc")
    .execute();
  return { dashboard, widgets };
}

/** Who reads a dashboard, or saves it: what they are shown is theirs alone. */
type DashboardReader = { userId: string; bindings: readonly Binding[] };

/** A dashboard's widgets, saying nothing of a field hidden from the reader. */
export function widgetsForReader(
  reader: DashboardReader,
  baseId: string,
  widgets: readonly WidgetRow[],
  keys: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): WidgetRow[] {
  const tableOf = (widget: WidgetRow): string | undefined => {
    const id = widget.config.tableId;
    return typeof id === "string" ? id : undefined;
  };
  const tables = [...new Set(widgets.flatMap((item) => tableOf(item) ?? []))];
  const access = readerAccess(
    reader,
    tables.map((id) => ({ id, baseId })),
    keys,
  );
  if (!access) return [...widgets];
  return widgets.map((widget) => {
    const tableId = tableOf(widget);
    return tableId === undefined
      ? widget
      : {
          ...widget,
          config: widgetConfigForReader(widget.config, (name) =>
            access.hidden(tableId, name),
          ),
        };
  });
}

/** A dashboard's filters, saying nothing of a field its reader is not shown. */
export function filtersForReader(
  reader: DashboardReader,
  dashboard: DashboardRow,
  keys: ReadonlyMap<string, ReadonlySet<string>>,
): DashboardFilter[] {
  const filters = storedFilters(dashboard);
  const { baseId } = dashboard;
  const access = readerAccess(
    reader,
    filterTables(filters).map((id) => ({ id, baseId })),
    keys,
  );
  return dashboardFiltersFor(
    filters,
    (tableId, column) =>
      roleGrants(
        effectiveTableRole(reader.bindings, tableId, baseId),
        "rows.read",
      ) && access?.hidden(tableId, column) !== true,
  );
}

/** The widget as `get` gives it to whoever saves it; as stored for a revert. */
async function widgetShown(
  db: Database,
  baseId: string,
  widget: WidgetRow,
  reader: DashboardReader | undefined,
): Promise<WidgetRow> {
  const { tableId } = widget.config;
  if (!reader || typeof tableId !== "string") return widget;
  const keys = await loadKeyColumnNames(db, [tableId]);
  return widgetsForReader(reader, baseId, [widget], keys)[0] ?? widget;
}

/** The same of a dashboard's filters. */
async function filtersShown(
  db: Database,
  dashboard: DashboardRow,
  reader: DashboardReader | undefined,
): Promise<DashboardFilter[]> {
  const stored = storedFilters(dashboard);
  if (!reader) return stored;
  const keys = await loadKeyColumnNames(db, filterTables(stored));
  return filtersForReader(reader, dashboard, keys);
}

/** The tables a dashboard's filters name a field of. */
export function filterTables(filters: readonly DashboardFilter[]): string[] {
  return [
    ...new Set(
      filters.flatMap(({ fields }) => fields.map(({ tableId }) => tableId)),
    ),
  ];
}

export async function loadDashboard(
  db: Database,
  dashboardId: string,
): Promise<DashboardRow> {
  const row = await db
    .selectFrom("dashboards")
    .selectAll()
    .where("id", "=", dashboardId)
    .where(liveDashboard())
    .executeTakeFirst();
  if (!row) throw new AppError("unknown_dashboard");
  return row;
}

/** A write of a dashboard's name, which another of its base may have. */
export async function named<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (isUniqueViolation(error))
      throw new AppError("dashboard_already_exists", { cause: error });
    throw error;
  }
}

/** Makes a dashboard, with the widgets it starts from or not at all. */
export async function createDashboard(
  db: Database,
  userId: string,
  input: CreateDashboardInput,
  source = "web",
) {
  const { widgets = [] } = input;
  const fields: WidgetFields[] = [];
  for (const widget of widgets) {
    fields.push(await widgetFieldsOf(db, input.baseId, widget));
  }
  const existing = await db
    .selectFrom("dashboards")
    .select("position")
    .where("baseId", "=", input.baseId)
    .execute();
  const position =
    existing.length === 0
      ? 0
      : Math.max(...existing.map((row) => row.position)) + 1;
  const created = await named(
    withAudit(db, { userId, source }, async (tx) => {
      const board = await tx
        .insertInto("dashboards")
        .values({
          baseId: input.baseId,
          name: input.name,
          description: input.description,
          position,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      for (const [index, widget] of widgets.entries()) {
        const kept = fields[index];
        if (kept) await addWidget(tx, board.id, kept, widget);
      }
      return board;
    }),
  );
  return created;
}

export async function updateDashboard(
  db: Database,
  userId: string,
  input: {
    dashboardId: string;
    name?: string;
    description?: string | null;
    filters?: readonly DashboardFilter[];
    /** Those their editor was opened on, as `reader` is shown them. */
    opened?: readonly DashboardFilter[];
  },
  source = "web",
  reader?: DashboardReader,
) {
  const updated = await named(
    withAudit(db, { userId, source }, async (tx) => {
      const { filters, opened } = input;
      if (filters) {
        const board = await heldDashboard(tx, input.dashboardId);
        const shown = await filtersShown(tx, board, reader);
        assertAsOpened(shown, opened, filters);
        await assertFieldsFiltered(tx, board, filters);
      }
      return tx
        .updateTable("dashboards")
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
          ...(filters ? { filters: [...filters] } : {}),
          updatedAt: new Date(),
        })
        .where("id", "=", input.dashboardId)
        .where(liveDashboard())
        .returning("id")
        .executeTakeFirst();
    }),
  );
  if (!updated) throw new AppError("unknown_dashboard");
  return updated;
}

/** A dashboard held until the end: who changes it at once comes after. */
async function heldDashboard(
  tx: AuditTx,
  dashboardId: string,
): Promise<DashboardRow> {
  const board = await tx
    .selectFrom("dashboards")
    .selectAll()
    .where("id", "=", dashboardId)
    .where(liveDashboard())
    .forUpdate()
    .executeTakeFirst();
  if (!board) throw new AppError("unknown_dashboard");
  return board;
}

/** The filters a dashboard keeps; none where they no longer read. */
export function storedFilters(dashboard: { filters: unknown }) {
  const read = dashboardFiltersSchema.safeParse(dashboard.filters);
  return read.success ? read.data : [];
}

/**
 * Refuses a filter on a field its table does not have, or on a table of
 * another base. One the dashboard names already stays: a field in the trash
 * comes back with its filter.
 */
async function assertFieldsFiltered(
  tx: AuditTx,
  board: DashboardRow,
  filters: readonly DashboardFilter[],
): Promise<void> {
  if (filters.length === 0) return;
  const fields = await tx
    .selectFrom("dataColumns as c")
    .innerJoin("dataTables as t", "t.id", "c.tableId")
    .select(["c.tableId", "c.name as column"])
    .where("t.baseId", "=", board.baseId)
    .where("t.id", "in", filterTables(filters))
    .where(liveTable("t"))
    .where(liveColumn("c"))
    .execute();
  const known = new Set(
    [...fields, ...storedFilters(board).flatMap((filter) => filter.fields)].map(
      ({ tableId, column }) => `${tableId} ${column}`,
    ),
  );
  for (const { tableId, column } of filters.flatMap((item) => item.fields)) {
    if (!known.has(`${tableId} ${column}`)) {
      throw new AppError("unknown_column", column);
    }
  }
}

/**
 * A dashboard made again beside itself, in the same base: its description,
 * its filters and its widgets where they stand. Not its public links: what is
 * opened to everyone is chosen each time.
 */
export async function duplicateDashboard(
  db: Database,
  userId: string,
  dashboardId: string,
  nameOf: (dashboard: DashboardRow, taken: ReadonlySet<string>) => string,
): Promise<DashboardRow> {
  return named(
    withAudit(db, { userId, source: "web" }, async (tx) => {
      // One at a time in a base, as a field deleted for good is taken out of
      // its dashboards: a copy made meanwhile would keep its name.
      const base = await tx
        .selectFrom("bases")
        .select("id")
        .where("id", "=", (eb) =>
          eb
            .selectFrom("dashboards")
            .select("baseId")
            .where("id", "=", dashboardId),
        )
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (base) await heldInBase(tx, base.id);
      const source = await tx
        .selectFrom("dashboards")
        .selectAll()
        .where("id", "=", dashboardId)
        .where(liveDashboard())
        .executeTakeFirst();
      if (!source) throw new AppError("unknown_dashboard");
      const { baseId, description, filters } = source;
      const listed = await listDashboards(tx, baseId);
      const name = nameOf(source, new Set(listed.map((other) => other.name)));
      // Right after it in the list, whose next ones give way. Two may hold
      // one place, one of them back from the trash: the list says who is next.
      const order = listed.map(({ id }) => id);
      const position = order.indexOf(source.id) + 1;
      const copy = await tx
        .insertInto("dashboards")
        .values({ baseId, name, description, filters, position })
        .returningAll()
        .executeTakeFirstOrThrow();
      order.splice(position, 0, copy.id);
      await placeDashboards(tx, [...listed, copy], order);
      const widgets = await tx
        .selectFrom("dashboardWidgets")
        .select(["kind", "title", "x", "y", "w", "h", "config"])
        .where("dashboardId", "=", dashboardId)
        .execute();
      if (widgets.length > 0) {
        await tx
          .insertInto("dashboardWidgets")
          .values(
            widgets.map((widget) => ({ ...widget, dashboardId: copy.id })),
          )
          .execute();
      }
      return copy;
    }),
  );
}

/** To its base's trash, with its widgets and its links, which answer no more. */
export async function deleteDashboard(
  db: Database,
  userId: string,
  dashboardId: string,
) {
  const deleted = await withAudit(db, { userId, source: "web" }, (tx) =>
    tx
      .updateTable("dashboards")
      .set({ deletedAt: new Date(), deletedBy: userId })
      .where("id", "=", dashboardId)
      .where(liveDashboard())
      .returning("id")
      .executeTakeFirst(),
  );
  if (!deleted) throw new AppError("unknown_dashboard");
}

export async function reorderDashboards(
  db: Database,
  userId: string,
  baseId: string,
  order: readonly string[],
): Promise<void> {
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    // Held until the end: two people who move at once do it one after the other.
    await placeDashboards(tx, await heldInBase(tx, baseId), order);
  });
}

/** The dashboards of a base, held in one order whoever asks. */
async function heldInBase(tx: AuditTx, baseId: string) {
  return tx
    .selectFrom("dashboards")
    .select(["id", "position"])
    .where("baseId", "=", baseId)
    .where(liveDashboard())
    .orderBy("id")
    .forUpdate()
    .execute();
}

/** Each where `order` says: those already there are not written. */
async function placeDashboards(
  tx: AuditTx,
  items: ReadonlyArray<{ id: string; position: number }>,
  order: readonly string[],
): Promise<void> {
  for (const { id, position } of placesMoved(items, order)) {
    await tx
      .updateTable("dashboards")
      .set({ position, updatedAt: new Date() })
      .where("id", "=", id)
      .execute();
  }
}

async function assertTableInBase(
  db: Database,
  baseId: string,
  tableId: string,
): Promise<void> {
  const table = await db
    .selectFrom("dataTables")
    .select("id")
    .where("id", "=", tableId)
    .where("baseId", "=", baseId)
    .where(liveTable())
    .executeTakeFirst();
  if (!table) throw new AppError("unknown_table");
}

async function assertViewInTable(
  db: Database,
  tableId: string,
  viewId: string | undefined,
  /** Asked when a widget is saved: its view must be one every reader has. */
  shared = false,
): Promise<void> {
  if (!viewId) return;
  const view = await db
    .selectFrom("views")
    .select(["id", "ownerId"])
    .where("id", "=", viewId)
    .where("tableId", "=", tableId)
    .where(liveView())
    .executeTakeFirst();
  if (!view) throw new AppError("unknown_view");
  // A personal view is its owner's alone: a widget saved on one would be
  // drawn for them and refused to every other reader of the dashboard, as
  // a link to one is refused. One saved before is still read by its owner.
  if (shared && view.ownerId) throw new AppError("invalid_view");
}

/** Whether two widgets draw the same, whatever their names and their places. */
function sameDrawing(
  one: { kind: string; config: Record<string, unknown> },
  other: { kind: string; config: Record<string, unknown> },
): boolean {
  return one.kind === other.kind && sameDocument(one.config, other.config);
}

/** A text alone stands on a single row: what draws rows would be cut there. */
function assertTallEnough({ kind, h }: Pick<WidgetRow, "kind" | "h">): void {
  if (h < widgetRowsMin(kind)) throw new AppError("invalid_arguments");
}

type WidgetFields = Pick<WidgetMade, "kind" | "title" | "config">;

/** What is kept of a widget, once its table and its view are of the base. */
async function widgetFieldsOf(
  db: Database,
  baseId: string,
  { kind, title, config }: WidgetFields,
): Promise<WidgetFields> {
  const parsed = dashboardWidgetConfigSchema.parse({ kind, config });
  if (parsed.kind !== "text") {
    const { tableId, viewId } = parsed.config;
    await assertTableInBase(db, baseId, tableId);
    await assertViewInTable(db, tableId, viewId, true);
  }
  return { kind, title, config: parsed.config };
}

/** The widgets of a dashboard in the order they are read, by their place. */
async function widgetSpots(tx: AuditTx, dashboardId: string) {
  return tx
    .selectFrom("dashboardWidgets")
    .select(["id", "x", "y", "w", "h"])
    .where("dashboardId", "=", dashboardId)
    .orderBy("y")
    .orderBy("x")
    .orderBy("id")
    .execute();
}

/**
 * Moves each widget that one just placed now covers to the first free place:
 * whoever placed it may not have known of the other, added meanwhile.
 */
async function setAside(
  tx: AuditTx,
  dashboardId: string,
  placed: ReadonlySet<string>,
): Promise<void> {
  const spots = await widgetSpots(tx, dashboardId);
  for (const { id, x, y } of movedAside(spots, placed)) {
    await tx
      .updateTable("dashboardWidgets")
      .set({ x, y })
      .where("id", "=", id)
      .execute();
  }
}

/**
 * Adds a widget to a dashboard. One made with no place, or with one that is
 * taken, goes to the first free spot on the twelve-column grid (beside a
 * figure, not always under it).
 */
async function addWidget(
  tx: AuditTx,
  dashboardId: string,
  fields: WidgetFields,
  place: Pick<WidgetMade, "x" | "y" | "w" | "h">,
  /** The id it takes; without it, one is made for it. */
  id?: string,
): Promise<WidgetRow> {
  const shipped = widgetSize(fields);
  const size = { w: place.w ?? shipped.w, h: place.h ?? shipped.h };
  const others = await widgetSpots(tx, dashboardId);
  const { x, y } = place;
  const asked =
    x === undefined || y === undefined ? undefined : { x, y, ...size };
  const spot =
    asked && !others.some((other) => widgetsOverlap(asked, other))
      ? asked
      : firstFreeSpot(others, size);
  const made = await tx
    .insertInto("dashboardWidgets")
    .values({
      ...(id ? { id } : {}),
      dashboardId,
      ...fields,
      ...size,
      x: spot.x,
      y: spot.y,
    })
    // Another dashboard's: refused like any that cannot be used.
    .onConflict((conflict) => conflict.column("id").doNothing())
    .returningAll()
    .executeTakeFirst();
  if (!made) throw new AppError("unknown_widget");
  return made;
}

export async function upsertWidget(
  db: Database,
  userId: string,
  baseId: string,
  input: UpsertWidgetInput,
  source = "web",
  reader?: DashboardReader,
) {
  const fields = await widgetFieldsOf(db, baseId, input);
  const { dashboardId, widgetId, opened } = input;
  const named = widgetId ?? input.id;
  const saved = await withAudit(db, { userId, source }, async (tx) => {
    await heldDashboard(tx, dashboardId);
    const before =
      named &&
      (await tx
        .selectFrom("dashboardWidgets")
        .selectAll()
        .where("id", "=", named)
        .where("dashboardId", "=", dashboardId)
        .forUpdate()
        .executeTakeFirst());
    const touch = () =>
      tx
        .updateTable("dashboards")
        .set({ updatedAt: new Date() })
        .where("id", "=", dashboardId)
        .execute();
    if (!before) {
      if (widgetId) throw new AppError("unknown_widget");
      const made = await addWidget(tx, dashboardId, fields, input, input.id);
      await touch();
      return made;
    }
    // Nothing chosen for a text serves a figure, nor the other way round.
    if ((before.kind === "text") !== (input.kind === "text")) {
      throw new AppError("invalid_arguments");
    }
    // As it was sent: what is kept of it may be worded otherwise.
    const redrawn = !opened || !sameDrawing(input, opened);
    if (opened && redrawn) {
      const shown = await widgetShown(tx, baseId, before, reader);
      // Sent again, its answer lost, a save finds what it saved.
      if (!sameDrawing(shown, opened) && !sameDrawing(shown, fields)) {
        throw new AppError("saved_meanwhile");
      }
    }
    // What the caller said of the place and the size, and nothing else; one
    // made already stands where it was put.
    const { x, y, w, h }: Partial<UpsertWidgetInput> = widgetId ? input : {};
    const place = {
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(w === undefined ? {} : { w }),
      ...(h === undefined ? {} : { h }),
    };
    const change = {
      ...place,
      // What its editor left as it found it is nobody's change.
      ...(opened?.title === fields.title ? {} : { title: fields.title }),
      ...(redrawn ? { kind: fields.kind, config: fields.config } : {}),
    };
    if (Object.keys(change).length === 0) return before;
    const row = await tx
      .updateTable("dashboardWidgets")
      .set(change)
      .where("id", "=", before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    if (Object.keys(place).length > 0) {
      await setAside(tx, dashboardId, new Set([before.id]));
    }
    await touch();
    return row;
  });
  return widgetShown(db, baseId, saved, reader);
}

/**
 * The extension a widget of the dashboard draws; null for a widget that
 * draws none, or that is not there.
 */
export async function extensionDrawn(
  db: Database,
  dashboardId: string,
  widgetId: string,
): Promise<string | null> {
  const widget = await db
    .selectFrom("dashboardWidgets")
    .select(["kind", "config"])
    .where("id", "=", widgetId)
    .where("dashboardId", "=", dashboardId)
    .executeTakeFirst();
  if (widget?.kind !== "extension") return null;
  const drawn = dashboardWidgetConfigSchema.safeParse({
    kind: widget.kind,
    config: widget.config,
  });
  return drawn.success && drawn.data.kind === "extension"
    ? drawn.data.config.extensionId
    : null;
}

export async function deleteWidget(
  db: Database,
  userId: string,
  dashboardId: string,
  widgetId: string,
) {
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    await heldDashboard(tx, dashboardId);
    const deleted = await tx
      .deleteFrom("dashboardWidgets")
      .where("id", "=", widgetId)
      .where("dashboardId", "=", dashboardId)
      .returning("id")
      .execute();
    if (deleted.length === 0) throw new AppError("unknown_widget");
    await tx
      .updateTable("dashboards")
      .set({ updatedAt: new Date() })
      .where("id", "=", dashboardId)
      .execute();
  });
}

/**
 * Puts widgets where an arrangement says, all of them at once. One deleted
 * meanwhile from another page is passed over, and the others go on; refused
 * once none of them is there.
 */
export async function layoutWidgets(
  db: Database,
  userId: string,
  dashboardId: string,
  widgets: ReadonlyArray<{
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
  }>,
) {
  if (widgets.length === 0) return;
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    await heldDashboard(tx, dashboardId);
    const placed = new Set<string>();
    for (const widget of widgets) {
      const moved = await tx
        .updateTable("dashboardWidgets")
        .set({ x: widget.x, y: widget.y, w: widget.w, h: widget.h })
        .where("id", "=", widget.id)
        .where("dashboardId", "=", dashboardId)
        .returning(["kind", "h"])
        .executeTakeFirst();
      if (!moved) continue;
      assertTallEnough(moved);
      placed.add(widget.id);
    }
    if (placed.size === 0) throw new AppError("unknown_widget");
    await setAside(tx, dashboardId, placed);
    await tx
      .updateTable("dashboards")
      .set({ updatedAt: new Date() })
      .where("id", "=", dashboardId)
      .execute();
  });
}

/**
 * The rows a chart or a pivot table reads: its view's, as its reader may
 * read them; `null` when a filter on fields kept in TableurDB keeps no row
 * of a client's table. That filter resolves to row ids first, as in the
 * grid (ADR 0046).
 */
async function widgetScope(
  db: Database,
  engine: EngineCatalog,
  input: {
    tableId: string;
    viewId: string | undefined;
    userId: string;
    timeZone: string;
    filter: FilterGroup | undefined;
  },
): Promise<ReadSpec | null> {
  const spec = await viewFilterSpec(db, engine, input);
  const viewed: ReadSpec = {
    filter: spec.filter,
    ...(spec.within ? { within: spec.within } : {}),
    search: spec.search,
    timeZone: input.timeZone,
    me: spec.me,
    limit: 1,
  };
  return engine.table.external
    ? applyControlPlaneReadSpec(db, engine, viewed, shownAmong(db, engine))
    : viewed;
}

async function viewFilterSpec(
  db: Database,
  engine: EngineCatalog,
  input: {
    tableId: string;
    viewId: string | undefined;
    userId: string;
    timeZone: string;
    /** What the reader chose for the whole dashboard (ADR 0253). */
    filter: FilterGroup | undefined;
  },
): Promise<ReadSpec> {
  const { viewId, userId, timeZone } = input;
  // A widget counts the rows its view keeps, as the page that shows them
  // reads them (`keptReading`).
  const kept = viewId ? await viewCounted(db, engine, viewId, userId) : {};
  return {
    ...kept,
    filter: andFilters(kept.filter, input.filter),
    timeZone,
    me: rulesOwner(userId),
    limit: 1,
  };
}

/**
 * The value a field holds in the last of the rows read: the row whose
 * `orderBy` is the greatest and, among several, the one made last. A row
 * where either field is empty is passed over: a figure says the last
 * value known. One read of one row, where the rows live.
 */
export async function lastValue(
  db: Database,
  engine: EngineCatalog,
  spec: Omit<ReadSpec, "limit">,
  item: { column: string; orderBy: string },
): Promise<unknown> {
  const filled = [item.orderBy, item.column].map((column) => ({
    column,
    op: "is_not_empty" as const,
  }));
  const page = await readPage(
    db,
    engine,
    {
      ...spec,
      filter: {
        conjunction: "and",
        conditions: [...(spec.filter ? [spec.filter] : []), ...filled],
      },
      sort: [{ column: item.orderBy, direction: "desc" }],
      newestFirst: true,
      fields: [item.column],
      limit: 1,
    },
    { total: false, groups: "none" },
  );
  return ownValue(page.rows[0], item.column) ?? null;
}

export async function widgetData(
  deps: { db: Database },
  input: {
    widget: WidgetRow;
    userId: string;
    bindings: readonly Binding[];
    canReadTable: (tableId: string) => boolean;
    /** The reader's, as their browser says it; UTC for one that cannot. */
    timeZone: string | undefined;
    /** What the reader chose for the whole dashboard (ADR 0253). */
    filter?: FilterGroup | undefined;
    /** The period they chose there for a figure compared by it (ADR 0296). */
    chosen?: PeriodChoice | undefined;
    /** What they ask its dates to be grouped by (ADR 0300). */
    dates?: ChartPeriod | undefined;
  },
): Promise<
  /** Worked out from a field its reader is not shown: nothing is told of it. */
  | { kind: "withheld" }
  | {
      kind: "metric";
      value: unknown;
      fn: MetricFn;
      column: string;
      /** The days it is of, and what it was before them, when it is compared. */
      compared?: {
        days: DaysCovered;
        /** They are of the widget's own period, or of one as long. */
        own: boolean;
        before: {
          days: DaysCovered;
          toTheHour: boolean;
          value: unknown;
        } | null;
      };
    }
  | ({
      kind: "chart";
      chartType: ChartType;
      fn: AggregateFn;
      keyTypes: { category: string | null; series: string | null };
      /**
       * A histogram's least and greatest value: its bins share what lies
       * between them equally, and the reader's page names each bin.
       */
      bounds: { lo: number; hi: number } | null;
      /** Series side by side, where they would stand one on another. */
      sideBySide: boolean;
      /**
       * What a category of dates covers past a day: its key is the first
       * day of that week, month, quarter, or year.
       */
      period: Exclude<ChartPeriod, "day"> | null;
      states: readonly RowState[] | null;
      /** Whom its groups are of, when they are people. */
      named: readonly PersonNamed[];
    } & ReturnType<typeof chartSeries>)
  | ({
      kind: "pivot";
      fn: AggregateFn;
      /** The grouped fields' types: their keys read in the reader's language. */
      keyTypes: { row: string | null; column: string | null };
      /** What a line or a column of dates covers past a day. */
      periods: {
        row: Exclude<ChartPeriod, "day"> | null;
        column: Exclude<ChartPeriod, "day"> | null;
      };
      states: readonly RowState[] | null;
      /** Whom its lines and columns are of, when they are people. */
      named: readonly PersonNamed[];
    } & PivotTable)
  | { kind: "view_embed"; tableId: string; viewId: string }
  | {
      kind: "extension";
      tableId: string;
      viewId: string;
      extensionId: string;
      options: Record<string, string>;
    }
> {
  const set = dashboardWidgetConfigSchema.parse({
    kind: input.widget.kind,
    config: input.widget.config,
  });
  // A text is in the widget's settings: there is nothing to read for it.
  if (set.kind === "text") throw new AppError("invalid_arguments");
  if (!input.canReadTable(set.config.tableId)) {
    throw new AppError("access_denied");
  }

  if (set.kind === "view_embed" || set.kind === "extension") {
    // A view in the trash is said here, once: the page would ask for
    // its rows and be refused, again each time the table changes.
    await assertViewInTable(deps.db, set.config.tableId, set.config.viewId);
    // An extension's rows are read by the page that draws it, as a view's
    // are: the reader's own read, under their rules, and none of the
    // server's on the extension's behalf (ADR 0240).
    return set.kind === "view_embed"
      ? {
          kind: "view_embed",
          tableId: set.config.tableId,
          viewId: set.config.viewId,
        }
      : {
          kind: "extension",
          tableId: set.config.tableId,
          viewId: set.config.viewId,
          extensionId: set.config.extensionId,
          options: set.config.options,
        };
  }

  // Widgets read as the viewer: their roles, field rules, and row rules.
  const { engine, rows: catalog } = await readerEngine(
    deps.db,
    set.config.tableId,
    { userId: input.userId, bindings: input.bindings },
  );
  const parsed = input.dates
    ? widgetByDates(set, input.dates, describeColumns(engine))
    : set;
  const scope = {
    tableId: parsed.config.tableId,
    viewId: parsed.config.viewId,
    userId: input.userId,
    timeZone: safeTimeZone(input.timeZone),
    filter: input.filter,
  };
  // A field hidden from its reader reads as empty, and so does what is worked
  // out from it: a count of it would be a zero, and its groups one without a
  // value, as true to them as any other.
  const { access } = engine;
  if (fieldsKept(engine, widgetFields(parsed.config))) {
    return { kind: "withheld" };
  }

  const { chosen } = input;
  // Read as if nothing was chosen, it would give a figure of other rows.
  if (chosen && !("datedBy" in parsed.config && parsed.config.datedBy)) {
    throw new AppError("invalid_arguments");
  }

  if (parsed.kind === "metric") {
    const { column, fn, orderBy, datedBy, period, against } = parsed.config;
    // A count of the rows reads no field: the one it still names may be hidden.
    const shownColumn = access?.hidden(parsed.config.tableId, column)
      ? ""
      : column;
    const spec = await viewFilterSpec(deps.db, engine, scope);
    if (fn !== "last") {
      const measured = async (of?: PeriodCovered) => {
        const filter = andFilters(spec.filter, of?.filter);
        const [value] = await aggregateRows(
          deps.db,
          engine,
          { ...spec, filter },
          [{ column, fn }],
        );
        return value;
      };
      const figure = { kind: "metric", fn, column: shownColumn } as const;
      if (datedBy === undefined || period === undefined) {
        return { ...figure, value: await measured() };
      }
      // Asked by a page that read the widget before it had a period: the one
      // before would be held to the days chosen as well.
      if (input.filter && filterColumnNames(input.filter).includes(datedBy)) {
        throw new AppError("invalid_arguments");
      }
      const dated = describeColumns(engine).find(
        ({ name }) => name === datedBy,
      );
      const periods = periodsCompared(
        { period, against },
        dated && { ...dated, zone: dated.ownZone },
        chosen,
        {
          now: new Date(),
          timeZone: scope.timeZone,
          weekStart: engine.weekStart,
        },
      );
      if (!periods) {
        throw dated
          ? new AppError("figure_without_date", datedBy)
          : new AppError("unknown_column", datedBy);
      }
      const { now, before } = periods;
      const [value, was] = await Promise.all([
        measured(now),
        before && measured(before),
      ]);
      return {
        ...figure,
        value,
        compared: {
          days: now.days,
          own: periods.own,
          before: before && {
            days: before.days,
            toTheHour: before.toTheHour,
            value: was,
          },
        },
      };
    }
    if (!orderBy) throw new AppError("invalid_arguments");
    const value = await lastValue(deps.db, engine, spec, { column, orderBy });
    return { kind: "metric", value, fn, column: shownColumn };
  }

  const scoped = await widgetScope(deps.db, engine, scope);
  // The client formats keys in the reader's language: a checkbox, a date,
  // a person, whichever way the field came by them. A field that gives
  // dates without being one (a formula, a lookup) is told by what it gives:
  // its keys are days, grouped and read as a date's are.
  const given = new Map(
    describeColumns(engine).map((column) => [column.name, column.kind]),
  );
  const typeOf = (
    columns: readonly GroupedColumn[],
    name: string | undefined,
  ) => {
    const column = columns.find((item) => item.name === name);
    if (!column) return null;
    if (column.people) return "user";
    const kind = given.get(column.name);
    return (kind === "date" || kind === "datetime") &&
      isFieldType(column.fieldType) &&
      isComputedType(column.fieldType)
      ? kind
      : column.fieldType;
  };
  // Named as their circuit names them, when they are what it groups by.
  const statesOf = (keyTypes: Record<string, string | null>) =>
    Object.values(keyTypes).includes("row_state")
      ? (catalog.states?.get(parsed.config.tableId) ?? [])
      : null;

  if (parsed.kind === "pivot") {
    const pivot = parsed.config;
    const columns = groupedColumns(engine, [pivot.rowsBy, pivot.columnsBy]);
    const past = (period: ChartPeriod | undefined) =>
      period === undefined || period === "day" ? null : period;
    const keyTypes = {
      row: typeOf(columns, pivot.rowsBy),
      column:
        pivot.columnsBy === undefined ? null : typeOf(columns, pivot.columnsBy),
    };
    const table = await readPivot(deps.db, engine, scoped, pivot, columns);
    return {
      kind: "pivot",
      fn: pivot.fn,
      keyTypes,
      states: statesOf(keyTypes),
      periods: {
        row: past(pivot.rowsPeriod),
        column:
          pivot.columnsBy === undefined ? null : past(pivot.columnsPeriod),
      },
      named: groupedPeople(columns),
      ...table,
    };
  }

  const config = parsed.config;

  if (config.chartType === "histogram") {
    const column = config.column;
    if (!column) throw new AppError("invalid_arguments");
    const bins = config.bins ?? DEFAULT_HISTOGRAM_BINS;
    // The least and the greatest value, then the bins between them, read
    // in one transaction: a row written meanwhile is in both or neither.
    const found =
      scoped === null
        ? null
        : await guardingLongJoins(engine, (guarded) =>
            readTransaction(deps.db, guarded, async (run) => {
              const { limit: _limit, ...within } = scoped;
              const [edges] = await run(
                buildAggregates(guarded, within, [
                  { column, fn: "min" },
                  { column, fn: "max" },
                ]),
              );
              const lo = decimalToNumber(edges?.a0);
              const hi = decimalToNumber(edges?.a1);
              // No value at all, or one past what a chart's axis holds.
              if (
                lo === undefined ||
                hi === undefined ||
                !Number.isFinite(lo) ||
                !Number.isFinite(hi)
              ) {
                return null;
              }
              return {
                lo,
                hi,
                rows: await run(
                  buildHistogram(guarded, within, { column, lo, hi, bins }),
                ),
              };
            }),
          );
    return {
      kind: "chart",
      chartType: "histogram",
      fn: "count_all",
      keyTypes: {
        category: typeOf(engine.table.columns, column),
        series: null,
      },
      states: null,
      bounds: found ? { lo: found.lo, hi: found.hi } : null,
      sideBySide: false,
      named: [],
      period: null,
      ...histogramSeries(
        found?.rows.map((row) => ({ bin: row.k0, rows: row.a0 })) ?? [],
        // Every value the same: one bin holds them all.
        found ? (found.lo === found.hi ? 1 : bins) : 0,
      ),
    };
  }

  const groupBy = config.groupBy;
  if (!groupBy) throw new AppError("invalid_arguments");
  // Dates grouped by more than a day: the engine brings each back to
  // the first day of its week, month, quarter, or year.
  const span =
    config.period === undefined || config.period === "day"
      ? undefined
      : config.period;
  const groups = [
    groupBy,
    ...(config.seriesBy && config.seriesBy !== groupBy
      ? [config.seriesBy]
      : []),
  ];
  const columns = groupedColumns(engine, groups);
  // A funnel draws its field's options whether a row holds them or not.
  const steps = orderedOptions(columns, groupBy);
  if (config.chartType === "funnel" && !steps) {
    throw new AppError("no_funnel_steps");
  }
  // Shares are drawn largest first, whatever the field's own order.
  const drawn = {
    byValue: config.order === "value" || config.chartType === "pie",
    limit: config.limit ?? MAX_CHART_CATEGORIES,
  };
  // Computed by the engine the rows live in (ADR 0005): one aggregate per
  // group, not the rows themselves.
  const rows =
    scoped === null
      ? []
      : await guardingLongJoins(engine, (guarded) =>
          readTransaction(deps.db, guarded, (run) => {
            const { limit: _limit, ...within } = scoped;
            return run(
              buildChartGroups(guarded, within, {
                groups,
                item: { column: config.column ?? groupBy, fn: config.fn },
                second: config.secondFn && {
                  column: config.secondColumn ?? groupBy,
                  fn: config.secondFn,
                },
                spans: [span],
                ...drawn,
              }),
            );
          }),
        );
  await nameGroups(
    deps.db,
    columns,
    groupBy,
    rows.map((row) => row.k0),
  );
  await nameGroups(
    deps.db,
    columns,
    groups[1],
    rows.map((row) => row.k1),
  );
  const keyTypes = {
    category: typeOf(columns, groupBy),
    series: groups.length > 1 ? typeOf(columns, config.seriesBy) : null,
  };
  return {
    kind: "chart",
    chartType: config.chartType,
    fn: config.fn,
    keyTypes,
    states: statesOf(keyTypes),
    bounds: null,
    named: groupedPeople(columns),
    period: span ?? null,
    sideBySide: config.sideBySide === true,
    ...(config.chartType === "funnel"
      ? funnelSeries(steps ?? [], rows)
      : chartSeries(
          columns,
          {
            groupBy,
            seriesBy: groups[1],
            fn: config.fn,
            secondFn: config.secondFn,
            dated: ["date", "datetime"].includes(given.get(groupBy) ?? "")
              ? (span ?? "day")
              : undefined,
            ...drawn,
          },
          rows,
        )),
  };
}

/**
 * Two figures of the same measure, one after the other. A group whose
 * values are all empty has none: it draws nothing, rather than a bar at
 * zero.
 */
function added(before: number | null, value: number | null): number | null {
  return value === null ? before : (before ?? 0) + value;
}

/**
 * A funnel's steps in their order, each with the figure of the rows that
 * reached it: those that stand there, and those already past it. A step
 * none stands at was passed all the same; one no row reached has no
 * figure. Rows without a step, or on an option the list no longer has,
 * are at none.
 */
export function funnelSeries(
  steps: readonly string[],
  rows: ReadonlyArray<Record<string, unknown>>,
): ChartSeries {
  const held = new Map<string, number | null>();
  for (const row of rows) {
    const key = keyText(row.k0);
    if (key === null) continue;
    held.set(
      key,
      added(held.get(key) ?? null, decimalToNumber(row.a0) ?? null),
    );
  }
  const reached: Array<number | null> = [];
  for (const step of [...steps].reverse()) {
    reached.unshift(added(reached[0] ?? null, held.get(step) ?? null));
  }
  return {
    categories: steps.slice(0, MAX_CHART_CATEGORIES),
    series: [{ name: "", values: reached.slice(0, MAX_CHART_CATEGORIES) }],
    omitted: {
      categories: Math.max(0, steps.length - MAX_CHART_CATEGORIES),
      series: 0,
    },
    total: null,
  };
}

/**
 * A histogram's bins in their order, each named by its place from 0, with
 * the rows the database counted in it: a bin no row fell in holds none,
 * and draws at zero, which is what it says.
 */
export function histogramSeries(
  rows: ReadonlyArray<{ bin: unknown; rows: unknown }>,
  bins: number,
): ChartSeries {
  const counted = new Map<number, number>();
  for (const row of rows) {
    const bin = decimalToNumber(row.bin);
    const count = decimalToNumber(row.rows);
    if (bin === undefined || count === undefined) continue;
    counted.set(bin, (counted.get(bin) ?? 0) + count);
  }
  const places = Array.from({ length: bins }, (_, index) => index);
  return {
    categories: places.map(String),
    series: [{ name: "", values: places.map((bin) => counted.get(bin) ?? 0) }],
    omitted: { categories: 0, series: 0 },
    total: null,
  };
}

/** A chart as it is drawn: its categories, and a value of each per series. */
export type ChartSeries = {
  /** Each group's key, `null` for the rows that hold nothing. */
  categories: Array<string | null>;
  series: Array<{
    name: string | null;
    /** The series past the ones drawn, added up. */
    others?: true;
    values: Array<number | null>;
    /** By place, what the values above are too long to say whole. */
    exact?: Record<number, string>;
    /** The places no row stands at, whatever is drawn there: from 0. */
    bare?: number[];
  }>;
  /**
   * What is not drawn: `earlier` when it is the dates before those shown,
   * `between` when dates without a row are missing among them.
   */
  omitted: {
    categories: number;
    series: number;
    earlier?: true;
    between?: true;
  };
  /** The figure of every category, drawn or not, when it adds up. */
  total: number | null;
  /** A second figure of the same categories, for a chart that asks for one. */
  second?: {
    fn: AggregateFn;
    values: Array<number | null>;
    exact?: Record<number, string>;
  };
};

const isKey = (key: string | null): key is string => key !== null;

/**
 * The chart's categories and series from the groups `buildChartGroups`
 * chose: values as numbers, to draw, and beside them the text of one a float
 * rounds, for who reads it (ADR 0023).
 * Where no row stands, a figure that adds up is zero, and any other is none:
 * nothing was sold in July, and no sale has a mean. Dates in their order hold
 * those without a row too, as far as a chart draws them. Past eight series,
 * the smallest are one when the aggregate adds up, and are left out otherwise.
 */
export function chartSeries(
  columns: readonly GroupedColumn[],
  config: {
    groupBy: string;
    seriesBy?: string | undefined;
    fn: AggregateFn;
    /** The second figure's, when the chart draws one. */
    secondFn?: AggregateFn | undefined;
    /** What each covers when the categories are dates: the latest are drawn. */
    dated?: ChartPeriod | undefined;
    /** By value, greatest first; the field's own order otherwise. */
    byValue: boolean;
    /** The categories drawn, the first of that order. */
    limit: number;
  },
  rows: ReadonlyArray<Record<string, unknown>>,
): ChartSeries {
  const whole = (value: unknown) => decimalToNumber(value) ?? 0;
  const found = { categories: whole(rows[0]?.n0), series: whole(rows[0]?.n1) };
  // One place is kept for the others, once there are any.
  const fold = found.series > MAX_CHART_SERIES;
  const addsUp = aggregateAddsUp(config.fn);
  type Category = {
    /** The places the engine gave it: two keys may read alike. */
    places: Set<number>;
    values: Map<string | null, number | null>;
    /** Undefined while no row stands there. */
    others: number | null | undefined;
    second: number | null;
    /** Those of one row a float rounds: two rows are added as floats. */
    exact: Map<string | null, string>;
    exactSecond: string | undefined;
  };
  const byKey = new Map<string | null, Category>();
  const names = new Set<string | null>();
  for (const row of rows) {
    const key = keyText(row.k0);
    const category: Category = byKey.get(key) ?? {
      places: new Set(),
      values: new Map(),
      others: undefined,
      second: null,
      exact: new Map(),
      exactSecond: undefined,
    };
    byKey.set(key, category);
    category.exactSecond =
      category.places.size === 0 ? textPastFloat(row.a1) : undefined;
    category.places.add(whole(row.p0));
    category.second = added(category.second, decimalToNumber(row.a1) ?? null);
    const value = decimalToNumber(row.a0) ?? null;
    if (fold && whole(row.p1) >= MAX_CHART_SERIES) {
      category.others = added(category.others ?? null, value);
      continue;
    }
    const name = config.seriesBy === undefined ? "" : keyText(row.k1);
    names.add(name);
    const text = category.values.has(name) ? undefined : textPastFloat(row.a0);
    if (text === undefined) category.exact.delete(name);
    else category.exact.set(name, text);
    category.values.set(name, added(category.values.get(name) ?? null, value));
  }
  const ownOrder = keyOrder(columns, config.groupBy);
  const first = (category: Category | undefined) =>
    Math.min(...(category?.places ?? []));
  const chosen = [...byKey.keys()]
    .sort(
      config.byValue
        ? (left, right) => first(byKey.get(left)) - first(byKey.get(right))
        : ownOrder,
    )
    .slice(0, Math.min(config.limit, MAX_CHART_CATEGORIES));
  const drawn = chosen.reduce(
    (sum, key) => sum + (byKey.get(key)?.places.size ?? 0),
    0,
  );
  const left = found.categories - drawn;
  const { dated } = config;
  const days = dated && !config.byValue ? chosen.filter(isKey) : [];
  const every = dated && days.length > 1 ? everyDate(days, dated) : days;
  // The rows without a date stay where they stood, past the dates.
  const categories =
    every && every.length > days.length
      ? [...every, ...chosen.filter((key) => key === null)]
      : chosen;
  const nothing = (fn: AggregateFn) => (aggregateAddsUp(fn) ? 0 : null);
  const bareOf = (stands: (category: Category | undefined) => boolean) => {
    const bare = categories.flatMap((key, at) =>
      stands(byKey.get(key)) ? [] : [at],
    );
    return bare.length > 0 ? { bare } : {};
  };
  const exactOf = (read: (category: Category) => string | undefined) => {
    const exact = categories.flatMap((key, at) => {
      const category = byKey.get(key);
      const text = category && read(category);
      return text === undefined ? [] : [[at, text] as const];
    });
    return exact.length > 0 ? { exact: Object.fromEntries(exact) } : {};
  };
  const series: ChartSeries["series"] = [...names]
    .sort(keyOrder(columns, config.seriesBy))
    .map((name) => ({
      name,
      values: categories.map((key) => {
        const value = byKey.get(key)?.values.get(name);
        // Rows whose values are all empty have no sum: theirs is null.
        return value === undefined ? nothing(config.fn) : value;
      }),
      ...exactOf((category) => category.exact.get(name)),
      ...bareOf((category) => category?.values.has(name) === true),
    }));
  if (fold && addsUp) {
    series.push({
      name: null,
      others: true,
      values: categories.map((key) => {
        const value = byKey.get(key)?.others;
        return value === undefined ? 0 : value;
      }),
      ...bareOf((category) => category?.others !== undefined),
    });
  }
  return {
    categories,
    series,
    omitted: {
      categories: left,
      series: fold && !addsUp ? found.series - names.size : 0,
      ...(dated && !config.byValue && left > 0 ? { earlier: true } : {}),
      ...(every === null ? { between: true } : {}),
    },
    total: addsUp ? (decimalToNumber(rows[0]?.t0) ?? null) : null,
    ...(config.secondFn
      ? {
          second: {
            fn: config.secondFn,
            values: categories.map((key) => {
              const category = byKey.get(key);
              return category
                ? category.second
                : nothing(config.secondFn ?? "avg");
            }),
            ...exactOf((category) => category.exactSecond),
          },
        }
      : {}),
  };
}
