/**
 * What the views of a client's tables sort by, for the advice given to who
 * administers its database (`index-advice.ts`): TableurDB makes the indexes
 * of its own tables (`data/sort-indexes.ts`), and none of a client's.
 */
import {
  ceilingOf,
  clientSortIndexOf,
  normalizeViewConfig,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { loadEngines } from "../data/engine.js";
import { liveView } from "../data/live.js";

/** At most this many a table: each is one more to write at every change. */
const MAX_SORTS = ceilingOf("view.sort_indexes");

/** The columns of an order, and how many views give it. */
type Sorted = { columns: string[]; views: number };

/**
 * The columns an index would need for each order that live views of these
 * tables give their rows, the most used first, by what `tables` calls each
 * table: a client's table shown in two bases goes by one name. A table whose
 * catalog cannot be read is told to `onError`, and sorts by nothing.
 */
export async function sortedColumns(
  db: Database,
  tables: ReadonlyMap<string, string>,
  onError: (error: unknown) => void,
): Promise<Map<string, string[][]>> {
  if (tables.size === 0) return new Map();
  const views = await db
    .selectFrom("views")
    .select(["tableId", "viewType", "config"])
    .where(liveView())
    .where("tableId", "in", [...tables.keys()])
    .execute();
  const orders = views
    .map(({ tableId, viewType, config }) => ({
      tableId,
      order: normalizeViewConfig(config, viewType),
    }))
    .filter(({ order }) => order.sort?.length);
  if (orders.length === 0) return new Map();
  const { engineOf } = await loadEngines(
    db,
    [...new Set(orders.map(({ tableId }) => tableId))],
    () => true,
  );
  const used = new Map<string, Map<string, Sorted>>();
  for (const { tableId, order } of orders) {
    const name = tables.get(tableId);
    if (name === undefined) continue;
    try {
      const columns = clientSortIndexOf(engineOf(tableId), order);
      if (!columns) continue;
      const own = used.get(name) ?? new Map<string, Sorted>();
      const key = JSON.stringify(columns);
      own.set(key, { columns, views: (own.get(key)?.views ?? 0) + 1 });
      used.set(name, own);
    } catch (error) {
      onError(error);
    }
  }
  return new Map(
    [...used].map(([name, own]) => [
      name,
      [...own.values()]
        .sort((a, b) => b.views - a.views)
        .slice(0, MAX_SORTS)
        .map(({ columns }) => columns),
    ]),
  );
}
