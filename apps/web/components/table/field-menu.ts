import {
  type AggregateFn,
  MAX_FROZEN_COLUMNS,
  MAX_VIEW_GROUPS,
  MAX_VIEW_SORTS,
} from "@tableurdb/core";
import type { CatalogColumn, ViewConfig } from "../../lib/types";
import { newCondition } from "./filter-builder";
import { upsertFirstLevel } from "./view-levels";
import type { ViewPatch } from "./view-toolbar";

/**
 * The change an entry of a field's menu makes to the view: sorted or
 * grouped by the field first, the field hidden, the columns frozen up to
 * it or all freed, a condition on it added to the filter. Nothing for an
 * entry that changes the table instead.
 */
export function fieldMenuPatch(
  action: string,
  column: CatalogColumn,
  view: { config: ViewConfig; visible: readonly CatalogColumn[] },
): ViewPatch | undefined {
  const { config } = view;
  switch (action) {
    case "sort-asc":
    case "sort-desc":
      return {
        sort: upsertFirstLevel(
          config.sort ?? [],
          {
            column: column.name,
            direction: action === "sort-asc" ? "asc" : "desc",
          },
          MAX_VIEW_SORTS,
        ),
      };
    case "group":
      return {
        groupBy: upsertFirstLevel(
          config.groupBy ?? [],
          { column: column.name, direction: "asc" },
          MAX_VIEW_GROUPS,
        ),
      };
    case "hide":
      return {
        hiddenFields: [
          ...new Set([...(config.hiddenFields ?? []), column.name]),
        ],
      };
    case "freeze": {
      const index = view.visible.findIndex((item) => item.name === column.name);
      if (index < 0) return undefined;
      return { frozenColumns: Math.min(MAX_FROZEN_COLUMNS, index + 1) };
    }
    case "unfreeze":
      return { frozenColumns: 0 };
    case "filter": {
      const current = config.filter ?? {
        conjunction: "and" as const,
        conditions: [],
      };
      return {
        filter: {
          ...current,
          conditions: [...current.conditions, newCondition(column)],
        },
      };
    }
    default:
      return undefined;
  }
}

/** The columns drawn at the widths a person gave them. */
export function widthPatch(
  config: ViewConfig,
  widths: Readonly<Record<string, number>>,
): ViewPatch {
  return { columnWidths: { ...(config.columnWidths ?? {}), ...widths } };
}

/**
 * The view's fields with one moved to where another stood, the others in
 * their order; nothing when either is not a field of the view.
 */
export function orderPatch(
  ordered: readonly { name: string }[],
  from: string,
  to: string,
): ViewPatch | undefined {
  const order = ordered.map((column) => column.name);
  const fromIndex = order.indexOf(from);
  const toIndex = order.indexOf(to);
  if (fromIndex < 0 || toIndex < 0) return undefined;
  order.splice(toIndex, 0, ...order.splice(fromIndex, 1));
  return { fieldOrder: order };
}

/**
 * The figure under a field changed, or taken away: a view left with none
 * stores none.
 */
export function aggregatePatch(
  config: ViewConfig,
  column: string,
  fn: AggregateFn | null,
): ViewPatch {
  const next = { ...(config.aggregations ?? {}) };
  if (fn) next[column] = fn;
  else Reflect.deleteProperty(next, column);
  return { aggregations: Object.keys(next).length > 0 ? next : null };
}
