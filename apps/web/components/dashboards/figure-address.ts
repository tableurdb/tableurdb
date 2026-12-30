/**
 * How an address says that a table shows the rows behind a dashboard's figure
 * (ADR 0295): the widget, the figure's place in it, and what was chosen on the
 * dashboard, its filters and the detail of its dates. The rows themselves are worked out where the table is
 * opened, from the widget as it is then.
 */
import { type FigurePlace, figurePlaceSchema } from "@tableurdb/core";
import { z } from "zod";
import { dashboardSearchSchema } from "./dashboard-filter-model";

export const figureAddressSchema = figurePlaceSchema.extend({
  dashboard: z.uuid(),
  widget: z.uuid(),
  filters: dashboardSearchSchema.shape.filters,
  dates: dashboardSearchSchema.shape.dates,
});
export type FigureAddress = z.infer<typeof figureAddressSchema>;

/**
 * The same as an address may hold it: one that does not read, cut short on its
 * way, is told as a figure that is gone, and not passed over.
 */
export const figureSearchSchema = figureAddressSchema
  .or(z.literal("unreadable"))
  .optional()
  .catch("unreadable");
export type FigureSearch = z.infer<typeof figureSearchSchema>;

/** Where the rows of a figure are read: the table's page chooses the view. */
export type FigureTarget = {
  baseId: string;
  tableId: string;
  behind: FigureAddress;
};

/** Where a figure's rows are, by its place; none where they cannot be found. */
export type FigureOpens = (place: FigurePlace) => FigureTarget | undefined;
