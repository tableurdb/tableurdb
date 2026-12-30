/**
 * The rows a table's page is kept to when its address names a dashboard's
 * figure (ADR 0295): those the figure is worked out from, as its widget is
 * now, and what says which.
 */
import {
  type DashboardFilter,
  dashboardFilterOn,
  type DaysCovered,
  figureDatedBy,
  filteredField,
  figureRows,
  type RowsBehind,
  selectOptionNames,
  widgetByDates,
} from "@tableurdb/core";
import type { CatalogTable, ViewItem } from "../../lib/types";
import type { FigureAddress, FigureSearch } from "../dashboards/figure-address";
import { zoneKept } from "./field-roles";

type NamedWidget = {
  id: string;
  kind: string;
  title: string;
  config: Record<string, unknown>;
};

export type FigureScope =
  /** The address names no figure. */
  | { state: "none" }
  /** Its dashboard is being read: which rows it asks for is not known. */
  | { state: "waiting" }
  /** No such figure, or none this reader is shown: the view is as it is. */
  | { state: "gone" }
  | {
      state: "found";
      address: FigureAddress;
      /** As its reader saw it, its dates by what they chose. */
      widget: NamedWidget;
      /** The view the figure reads, whose filter holds in any other. */
      viewId: string | undefined;
      behind: RowsBehind;
      /** The days of a figure compared with others. */
      days: DaysCovered | undefined;
    };

export function figureScope(input: {
  address: FigureSearch;
  dashboard:
    | {
        widgets: readonly NamedWidget[];
        filters: readonly DashboardFilter[];
      }
    | undefined;
  /** The dashboard was asked for, and refused. */
  refused: boolean;
  table: Pick<CatalogTable, "id" | "columns"> | undefined;
  /** The keys of the table's circuit, in their order, once they are read. */
  states: readonly string[] | undefined;
  /** Now, where its reader is: what a figure of this month is told by. */
  at: Parameters<typeof figureRows>[2]["at"];
}): FigureScope {
  const { address, dashboard, refused, table, states, at } = input;
  if (!address) return { state: "none" };
  if (refused || address === "unreadable") return { state: "gone" };
  if (!dashboard || !table) return { state: "waiting" };
  // The steps of a circuit are its states: without them, none is found.
  const circuit = table.columns.some((item) => item.fieldType === "row_state");
  if (circuit && !states) return { state: "waiting" };
  const set = dashboard.widgets.find(({ id }) => id === address.widget);
  if (!set) return { state: "gone" };
  const {
    dashboard: _dashboard,
    widget: _widget,
    filters = {},
    dates,
    ...place
  } = address;
  const widget = widgetByDates(set, dates, table.columns);
  const { filter, chosen } = dashboardFilterOn(dashboard.filters, filters, {
    id: table.id,
    fields: table.columns.map((column) => filteredField(column)),
    datedBy: figureDatedBy(widget),
  });
  const rows = figureRows(widget, place, {
    fields: table.columns.map((column) => ({
      name: column.name,
      kind: column.kind,
      zone: zoneKept(column),
    })),
    stepsOf: (name) => {
      const column = table.columns.find((item) => item.name === name);
      if (column?.fieldType === "row_state") return states ?? null;
      return column ? selectOptionNames(column.config) : null;
    },
    filter,
    chosen,
    at,
  });
  // A widget changed since may read another table.
  if (rows?.tableId !== table.id) return { state: "gone" };
  return {
    state: "found",
    address,
    widget,
    viewId: rows.viewId,
    behind: rows.behind,
    days: rows.days,
  };
}

/** Whether a view leaves rows out by itself. */
export function keepsRows(view: Pick<ViewItem, "config">): boolean {
  const { filter, filtersDisabled } = view.config;
  return !filtersDisabled && (filter?.conditions.length ?? 0) > 0;
}

/** The views that show some of their rows alone: those of a month, of a place. */
const PARTIAL: ReadonlySet<string> = new Set([
  "calendar",
  "timeline",
  "map",
  "form",
]);

/**
 * The view that shows the rows of a figure: the one it reads (`viewId`), where
 * it shows all of its rows; else a grid that leaves none out, else a grid. A
 * calendar would show those of a month, out of March when the figure is
 * March's.
 */
export function viewForFigure<
  View extends Pick<ViewItem, "id" | "viewType" | "config">,
>(views: readonly View[], viewId: string | undefined): View | undefined {
  const own = views.find(({ id }) => id === viewId);
  const listing = views.filter(({ viewType }) => !PARTIAL.has(viewType));
  const grids = listing.filter(({ viewType }) => viewType === "grid");
  return (
    listing.find((view) => view === own) ??
    grids.find((view) => !keepsRows(view)) ??
    grids[0] ??
    listing[0] ??
    own ??
    views.find(({ viewType }) => viewType !== "form") ??
    views[0]
  );
}
