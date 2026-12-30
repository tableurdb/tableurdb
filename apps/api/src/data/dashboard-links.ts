/**
 * What a dashboard's public link shows (ADR 0265): the figures, the charts
 * and the pivot tables its maker reads, and the dashboard's filters. No list
 * of rows, no page of an extension, and nothing worked out from a field that
 * no link gives: one that holds people, or is hidden from the maker.
 */
import {
  AppError,
  type DashboardChoices,
  type DashboardFilter,
  dashboardFilterOn,
  figureDatedBy,
  dashboardFiltersFor,
  describeColumns,
  type EngineCatalog,
  fieldsHolding,
  type FilteredField,
  type Grant,
  LINK_PERMISSIONS,
  roleFor,
  takingOut,
  widgetFields,
} from "@tableurdb/core";
import type { DashboardRow, Database, WidgetRow } from "@tableurdb/db";
import { granted } from "../access/declaration.js";
import { reachOf } from "../auth/access.js";
import { type Reader, readerEngines, readsWholeBase } from "./acl.js";
import { getDashboard, storedFilters, widgetData } from "./dashboards.js";
import type { CatalogRows } from "./engine.js";
import { liveTable } from "./live.js";
import { givenFields } from "./open-share.js";
import {
  type LinkDoor,
  linkedByAnother,
  sentByAnother,
  resolveDashboardShare,
} from "./sharing.js";

/** Why a widget is not on its dashboard's links. */
export type WidgetLeftOut = "rows" | "extension" | "field" | "file";

/** A table the widgets of a dashboard read, as its link's maker reads it. */
type LinkedTable = {
  engine: EngineCatalog;
  /** The fields a link may give of it. */
  given: ReadonlySet<string>;
};

export type LinkedDashboard = {
  widgets: WidgetRow[];
  leftOut: { title: string; why: WidgetLeftOut }[];
  /** Its filters, on the fields a link may give. */
  filters: DashboardFilter[];
  tables: ReadonlyMap<string, LinkedTable>;
  rows: CatalogRows;
};

function tableOf(widget: WidgetRow): string {
  const { tableId } = widget.config;
  return typeof tableId === "string" ? tableId : "";
}

/** The tables among these that are there, as `reader` reads them. */
async function linkedTables(
  db: Database,
  reader: Reader,
  baseId: string,
  tableIds: readonly string[],
): Promise<Pick<LinkedDashboard, "tables" | "rows">> {
  const live =
    tableIds.length === 0
      ? []
      : await db
          .selectFrom("dataTables")
          .select("id")
          .where("baseId", "=", baseId)
          .where("id", "in", tableIds)
          .where(liveTable())
          .execute();
  const { engineOf, rows } = await readerEngines(
    db,
    live.map(({ id }) => id),
    reader,
  );
  const tables = new Map(
    live.flatMap(({ id }) => {
      const engine = engineOf(id);
      return engine.readable(id)
        ? [[id, { engine, given: new Set(givenFields(engine)) }] as const]
        : [];
    }),
  );
  return { tables, rows };
}

/** Why a link leaves a widget out, or null for one it shows. */
function whyLeftOut(
  widget: WidgetRow,
  tables: ReadonlyMap<string, LinkedTable>,
): WidgetLeftOut | null {
  if (widget.kind === "text") return null;
  if (widget.kind === "view_embed") return "rows";
  if (widget.kind === "extension") return "extension";
  const table = tables.get(tableOf(widget));
  const fields = widgetFields(widget.config);
  if (!table || !fields.every((name) => table.given.has(name))) return "field";
  // The last value of files is the files: a link has no way to one.
  const files = fieldsHolding(table.engine, "files");
  return widget.config.fn === "last" && files.has(String(widget.config.column))
    ? "file"
    : null;
}

/**
 * The fields of a table a visitor may choose in. Not a link's: they would be
 * offered the rows of another table by name.
 */
function chosenIn({ engine, given }: LinkedTable): FilteredField[] {
  const types = new Map(
    engine.table.columns.map((column) => [column.name, column.fieldType]),
  );
  return describeColumns(engine).flatMap(({ name, kind, noCompare }) =>
    given.has(name) && kind !== "links"
      ? [{ name, kind, noCompare, fieldType: types.get(name) ?? "" }]
      : [],
  );
}

/** What the links `reader` makes of a dashboard show of it. */
export async function dashboardOnLink(
  db: Database,
  reader: Reader,
  dashboard: DashboardRow,
): Promise<LinkedDashboard> {
  const board = await getDashboard(db, dashboard.id);
  const { tables, rows } = await linkedTables(
    db,
    { ...reader, bindings: takingOut(reader.bindings) },
    dashboard.baseId,
    [...new Set(board.widgets.map(tableOf))].filter(Boolean),
  );
  const widgets: WidgetRow[] = [];
  const leftOut: LinkedDashboard["leftOut"] = [];
  for (const widget of board.widgets) {
    const why = whyLeftOut(widget, tables);
    if (why) leftOut.push({ title: widget.title, why });
    else widgets.push(widget);
  }
  // A filter that no widget shown would follow is no filter of the page.
  const chosen = new Map(
    [...new Set(widgets.map(tableOf))].flatMap((id) => {
      const table = tables.get(id);
      return table
        ? [[id, new Set(chosenIn(table).map(({ name }) => name))] as const]
        : [];
    }),
  );
  return {
    widgets,
    leftOut,
    filters: dashboardFiltersFor(
      storedFilters(dashboard),
      (tableId, column) => chosen.get(tableId)?.has(column) === true,
    ),
    tables,
    rows,
  };
}

/**
 * When the oldest copy these widgets read was made: a table read from a copy
 * of a client's says nothing newer (ADR 0034). Null when none reads one.
 */
export async function oldestCopyRead(
  db: Database,
  widgets: readonly WidgetRow[],
): Promise<Date | null> {
  const read = [...new Set(widgets.map(tableOf))].filter(Boolean);
  if (read.length === 0) return null;
  const { at } = await db
    .selectFrom("externalSyncs")
    .select((eb) => eb.fn.min("syncedAt").as("at"))
    .where("tableId", "in", read)
    .executeTakeFirstOrThrow();
  return at;
}

/**
 * A link to a dashboard, opened as its maker: it stops while they may no
 * longer make it, and comes back if they may again.
 */
export async function openDashboardShare(
  deps: { db: Database } & LinkDoor,
  input: { token: string; password?: string; access?: string },
) {
  const resolved = await resolveDashboardShare(deps.db, deps, input);
  const { createdBy } = resolved.share;
  const { bindings } = await reachOf(deps.db, { author: createdBy });
  const held = roleFor(bindings, "base", resolved.dashboard.baseId);
  if (
    !granted(held, "rows.read") ||
    !LINK_PERMISSIONS.dashboard.every((asked) => granted(held, asked))
  ) {
    throw new AppError("unknown_share");
  }
  return { ...resolved, maker: { userId: createdBy, bindings } };
}

/**
 * The figures of one widget of an opened link. A visitor chooses in the
 * dashboard's filters and nothing else: a condition of their own would tell
 * them of fields the link does not show.
 */
export async function linkedWidgetData(
  db: Database,
  opened: { dashboard: DashboardRow; maker: Reader },
  input: {
    widgetId: string;
    choices: DashboardChoices;
    timeZone: string | undefined;
  },
) {
  const { widgets, filters, tables } = await dashboardOnLink(
    db,
    opened.maker,
    opened.dashboard,
  );
  const widget = widgets.find(({ id }) => id === input.widgetId);
  const table = widget && tables.get(tableOf(widget));
  if (!widget || !table) throw new AppError("unknown_widget");
  const { filter, chosen } = dashboardFilterOn(filters, input.choices, {
    id: table.engine.table.id,
    fields: chosenIn(table),
    datedBy: figureDatedBy(widget),
  });
  const data = await widgetData(
    { db },
    {
      widget,
      userId: opened.maker.userId,
      bindings: takingOut(opened.maker.bindings),
      timeZone: input.timeZone,
      filter,
      chosen,
      canReadTable: (tableId) => tables.has(tableId),
    },
  );
  if (data.kind === "view_embed" || data.kind === "extension") {
    throw new AppError("unknown_widget");
  }
  // What a figure counts by is not told: it may still name another field.
  return data.kind === "metric" ? { ...data, column: "" } : data;
}

/**
 * Refuses to change what a dashboard's link shows to someone who could not
 * make that link: opened with its maker's rights, it would show them, and
 * everyone, what they are not shown (the rule of a view's link, ADR 0198). So
 * would the messages of an automation that reads it as its author (ADR 0307).
 */
export async function assertMayChangeLinked(
  db: Database,
  reader: Reader,
  role: Grant | null,
  dashboard: { id: string; baseId: string },
): Promise<void> {
  const linked = await linkedByAnother(db, dashboard.id, reader.userId);
  const sent = await sentByAnother(db, dashboard.id, reader.userId);
  if (!linked && !sent) return;
  const takesOut = await readsWholeBase(
    db,
    { ...reader, bindings: takingOut(reader.bindings) },
    dashboard.baseId,
  );
  const publishes = LINK_PERMISSIONS.dashboard.every((asked) =>
    granted(role, asked),
  );
  if (linked && !(takesOut && publishes)) {
    throw new AppError("dashboard_linked");
  }
  if (sent && !takesOut) throw new AppError("dashboard_sent");
}
