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
  fieldsKept,
  filterColumnNames,
  groupsRows,
  type RowSort,
  inViewOrder,
  type LinkedFrom,
  normalizeViewConfig,
  type PageSettings,
  placingFields,
  readsAll,
  type ReadSpec,
  type RowsKept,
  type ViewConfig,
  viewFilter,
  withPageSettings,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type Reader, readerEngine } from "./acl.js";
import { rulesOwner } from "./acting-context.js";
import { safeTimeZone } from "./rows.js";
import {
  appliedStoredFilter,
  appliedViewFilter,
  limitedToView,
  viewScope,
} from "./stored-filter.js";
import { drawnColumns, readableView, settingsToRead } from "./views.js";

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
 * What a view settles by a field its reader does not see, if anything: its
 * rows, their order and groups, or where it places each.
 */
export type HiddenReading = "filter" | "order" | "place" | undefined;

type ViewRead = { id: string; viewType: string; config: ViewConfig };

/**
 * What a view settles by a field kept from its reader altogether, or worked
 * out from one: to them it reads as empty (ADR 0016), so the rows they are
 * shown, or their order and groups, are not those others see, and the page
 * says so. The filter of a view they are limited to is read on what the field
 * holds: it leaves them the rows it leaves others. A reader who set the view's
 * own aside (`own`) reads none of it, but where it places each row.
 */
export function readsHidden(
  engine: EngineCatalog,
  view: ViewRead,
  own: boolean,
): HiddenReading {
  if (readsAll(engine)) return undefined;
  const { config, viewType } = view;
  if (!own) {
    const filter = limitedToView(engine, view.id)
      ? undefined
      : viewFilter(config);
    if (filter && fieldsKept(engine, filterColumnNames(filter))) {
      return "filter";
    }
    const groupBy = groupsRows(viewType) ? config.groupBy : undefined;
    const ordering = [...(config.sort ?? []), ...(groupBy ?? [])];
    const names = ordering.map(({ column }) => column);
    if (fieldsKept(engine, names)) return "order";
  }
  return fieldsKept(engine, placedBy(engine, view)) ? "place" : undefined;
}

/**
 * The fields a view places its rows by on the page of who made it, from whom
 * none is hidden: the page of someone else takes another, or none.
 */
function placedBy(engine: EngineCatalog, view: ViewRead): string[] {
  const columns = drawnColumns(engine, () => true);
  return placingFields(view, columns, engine.table.id);
}

/**
 * What a page keeps the rows of its table to, beside its view (`RowsKept`),
 * added to a read of it: the rows a link names on one row, or those a figure
 * of a dashboard is worked out from.
 */
export async function keptReading<
  Read extends Pick<ReadSpec, "filter" | "within">,
>(
  db: Database,
  engine: EngineCatalog,
  spec: Read,
  { linkedFrom, behind }: RowsKept,
  reader: Reader,
): Promise<Read & Pick<ReadSpec, "linkedFrom" | "behind">> {
  const linked = await linkedReading(db, linkedFrom, reader);
  if (!behind) return { ...spec, ...linked };
  const { filter: asked, viewId, ...place } = behind;
  const view = viewId
    ? await viewCounted(db, engine, viewId, reader.userId)
    : undefined;
  const filter = andFilters(spec.filter, view?.filter, asked);
  const within = andFilters(spec.within, view?.within);
  return {
    ...spec,
    ...linked,
    ...(filter ? { filter } : {}),
    ...(within ? { within } : {}),
    behind: { ...place, ...(view?.search ? { search: view.search } : {}) },
  };
}

/**
 * The rows a view gives to what counts them from elsewhere: a figure of a
 * dashboard, and the rows behind it. Its filter is read though its reader set
 * it aside in the view, and refused unless it reads as written: never more
 * rows than it keeps.
 */
export async function viewCounted(
  db: Database,
  engine: EngineCatalog,
  viewId: string,
  userId: string,
): Promise<Pick<ReadSpec, "filter" | "within" | "search">> {
  const view = await readableView(db, engine.table.id, viewId, userId);
  const config = settingsToRead(
    engine,
    normalizeViewConfig(view.config, view.viewType),
  );
  const me = rulesOwner(userId);
  const { search } = config;
  // Filters set aside are no rule of the reader's: they are read as the
  // view's own.
  if (limitedToView(engine, viewId) && !config.filtersDisabled) {
    const { within } = viewScope(engine, { id: viewId, config }, me);
    return { ...(within ? { within } : {}), ...(search ? { search } : {}) };
  }
  const filter = appliedStoredFilter(engine, config, me);
  return { ...(filter ? { filter } : {}), ...(search ? { search } : {}) };
}

/**
 * The rows a link names on one row (`linkedFrom`): the table that holds the
 * link, as the same reader reads it. One they may not read and one that does
 * not exist are refused alike: the answer does not tell which tables there
 * are.
 */
async function linkedReading(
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
