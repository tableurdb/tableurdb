import { pruneViewConfig, type RowSort } from "@tableurdb/core";
import type { CatalogColumn, ViewConfig } from "../../lib/types";

/** Upsert a column as the first sort/group level without dropping the rest. */
export function upsertFirstLevel(
  levels: readonly RowSort[],
  next: RowSort,
  max: number,
): RowSort[] {
  const rest = levels.filter((level) => level.column !== next.column);
  return [next, ...rest].slice(0, max);
}

/**
 * A view's settings without the levels it sorts or groups by whose field is
 * gone: the page may hold them from before someone deleted it.
 */
export function withLevelsLeft(
  config: ViewConfig,
  columns: readonly Pick<CatalogColumn, "name">[],
): ViewConfig {
  const { sort, groupBy, ...rest } = config;
  const levels = { ...(sort && { sort }), ...(groupBy && { groupBy }) };
  const known = new Set(columns.map(({ name }) => name));
  return { ...rest, ...pruneViewConfig(levels, known) } as ViewConfig;
}

/** What the list of orders offers: a direction, and where empty cells go. */
export const LEVEL_ORDERS = [
  "asc",
  "desc",
  "asc-empty-first",
  "desc-empty-first",
] as const;

export type LevelOrder = (typeof LEVEL_ORDERS)[number];

/** A checkbox is ticked or not: none is empty. */
export function ordersOf(
  field: { kind: string } | undefined,
): readonly LevelOrder[] {
  return field?.kind === "boolean" ? ["asc", "desc"] : LEVEL_ORDERS;
}

export function orderOf(level: RowSort): LevelOrder {
  return level.emptyFirst ? `${level.direction}-empty-first` : level.direction;
}

/** A level on this column in this order. */
export function levelOf(column: string, order: LevelOrder): RowSort {
  const direction = order.startsWith("desc") ? "desc" : "asc";
  return order.endsWith("empty-first")
    ? { column, direction, emptyFirst: true }
    : { column, direction };
}
