/**
 * How a view's rows are read when they leave it whole, as a file or on
 * paper: under its filter, its sort and its search, with the fields it
 * shows in its order, less those the reader's rules hide.
 */
import {
  andFilters,
  AppError,
  type EngineCatalog,
  type EngineColumn,
  type RowSort,
  inViewOrder,
  type LinkedFrom,
  normalizeViewConfig,
  type PageSettings,
  type ReadSpec,
  type ViewConfig,
  withPageSettings,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type Reader, readerEngine } from "./acl.js";
import { rulesOwner } from "./acting-context.js";
import { safeTimeZone } from "./rows.js";
import { appliedViewFilter, viewScope } from "./stored-filter.js";
import { readableView, settingsToRead } from "./views.js";

/**
 * Visible columns of a view, in its order; every column without a view. A
 * field the view hides never leaves it, the primary included.
 */
export function viewColumns(
  engine: EngineCatalog,
  config: { fieldOrder?: string[]; hiddenFields?: string[] } | null,
): EngineColumn[] {
  const { columns, primaryColumn } = engine.table;
  if (!config) return [...columns];
  const hidden = new Set(config.hiddenFields ?? []);
  return inViewOrder(columns, config.fieldOrder, primaryColumn).filter(
    (column) => !hidden.has(column.name),
  );
}

/**
 * What keeps a read to the rows a link names on one row (`linkedFrom`): the
 * table that holds the link, as the same reader reads it. One they may not
 * read and one that does not exist are refused alike: the answer does not
 * tell which tables there are.
 */
export async function linkedReading(
  db: Database,
  asked: LinkedFrom | undefined,
  reader: Reader,
): Promise<Pick<ReadSpec, "linkedFrom">> {
  if (!asked) return {};
  const { engine } = await readerEngine(db, asked.tableId, reader).catch(
    (error: unknown) => {
      if (error instanceof AppError && error.code === "unknown_table") {
        throw new AppError("access_denied");
      }
      throw error;
    },
  );
  if (!engine.readable(asked.tableId)) throw new AppError("access_denied");
  const { column, rowId } = asked;
  return { linkedFrom: { from: engine, column, rowId } };
}

/**
 * The read of a table, or of one of its views, as `userId` reads it: a
 * personal view is its owner's alone. A search asked wins over the
 * view's own, and settings a page holds (`settings`) over those stored.
 * `columns` holds the fields the view shows that the reader may see; a
 * read that keeps none is refused with `export_no_columns`. `groupBy`
 * holds its groups, whose order comes before the sort's: none by a field
 * the reader may not see, which would tell its values.
 */
export async function viewReading(
  db: Database,
  engine: EngineCatalog,
  userId: string,
  query: {
    viewId?: string | undefined;
    search?: string | undefined;
    timeZone?: string | undefined;
    settings?: PageSettings | undefined;
  },
): Promise<{
  spec: Omit<ReadSpec, "limit">;
  config: ViewConfig | null;
  columns: EngineColumn[];
  groupBy: RowSort[];
}> {
  let stored: ViewConfig | null = null;
  if (query.viewId) {
    const view = await readableView(db, engine.table.id, query.viewId, userId);
    stored = normalizeViewConfig(view.config, view.viewType);
  }
  const config =
    stored === null && !query.settings
      ? null
      : settingsToRead(engine, withPageSettings(stored ?? {}, query.settings));
  const me = rulesOwner(userId);
  const spec: Omit<ReadSpec, "limit"> = {
    search: query.search ?? config?.search,
    timeZone: safeTimeZone(query.timeZone),
    me,
    ...(config
      ? {
          ...(query.viewId && !query.settings?.rows
            ? viewScope(engine, { id: query.viewId, config }, me)
            : { filter: andFilters(appliedViewFilter(engine, config, me)) }),
          sort: config.sort,
        }
      : {}),
  };
  // Fields a view hides in settings it no longer reads: none is known to
  // be shown, and none leaves.
  const columns =
    config?.unreadable?.hiddenFields !== undefined
      ? []
      : viewColumns(engine, config).filter(
          (column) => !engine.access?.hidden(engine.table.id, column.name),
        );
  if (columns.length === 0) throw new AppError("export_no_columns");
  const readable = new Set(
    engine.table.columns
      .map((column) => column.name)
      .filter((name) => !engine.access?.hidden(engine.table.id, name)),
  );
  const groupBy = (config?.groupBy ?? []).filter((group) =>
    readable.has(group.column),
  );
  return { spec, config, columns, groupBy };
}
