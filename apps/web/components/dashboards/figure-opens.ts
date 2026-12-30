import {
  type ChartPeriod,
  type DashboardChoices,
  groupOpens,
  keyOpens,
} from "@tableurdb/core";
import type { CatalogTable } from "../../lib/types";
import type { FigureOpens } from "./figure-address";
import { configString } from "./widget-form-model";

/** The settings of a widget that name what its groups are made of. */
const GROUPING = ["groupBy", "seriesBy", "rowsBy", "columnsBy"] as const;

/**
 * What a widget's figures lead to, for a reader who has its table. None where
 * the engine cannot find the rows of a group again (`groupOpens`).
 */
export function figureOpens(input: {
  baseId: string;
  dashboardId: string;
  widget: { id: string; config: Record<string, unknown> };
  table: Pick<CatalogTable, "id" | "columns" | "external"> | undefined;
  choices: DashboardChoices;
  dates?: ChartPeriod | undefined;
}): FigureOpens | undefined {
  const { baseId, dashboardId, widget, table, choices, dates } = input;
  if (!table) return undefined;
  const grouping = GROUPING.flatMap(
    (key) => configString(widget.config, key) || [],
  );
  const found = grouping.every((name) =>
    groupOpens(
      table.columns.find((column) => column.name === name),
      table.external != null,
    ),
  );
  if (!found) return undefined;
  return (place) =>
    keyOpens(place.key) && keyOpens(place.series)
      ? {
          baseId,
          tableId: table.id,
          behind: {
            ...place,
            dashboard: dashboardId,
            widget: widget.id,
            ...(Object.keys(choices).length > 0 ? { filters: choices } : {}),
            ...(dates ? { dates } : {}),
          },
        }
      : undefined;
}

/** The measures that count rows, or a share of them: zero is none of them. */
const COUNTS = /^(count_|percent_|checked$|unchecked$)/;

/**
 * Whether a figure has rows to show: nothing is behind an empty one, nor
 * behind a count of none.
 */
export function hasRows(fn: string, value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  return !(COUNTS.test(fn) && Number(value) === 0);
}
