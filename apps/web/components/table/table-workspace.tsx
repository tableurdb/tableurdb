import {
  cellFormatter,
  type FieldType,
  mustBeAnswered,
  stackField,
  groupsRows,
  type RowsKept,
} from "@tableurdb/core";
import { Button, Loading, Skeleton, SkeletonRows } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Additions } from "../../lib/additions";
import { toast } from "sonner";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { productTourDone } from "../../lib/product-tour";
import { useChannel, useCommentChanges, usePresence } from "../../lib/realtime";
import { useCatalog, useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { type CatalogColumn, grants, type RowItem } from "../../lib/types";
import { useWeekStart } from "../../lib/week";
import type { FieldEditorTarget } from "../fields/field-editor";
import { useCircuitStates } from "../fields/use-row-states";
import { GridTips } from "../grid/grid-tips";
import { GridView } from "../grid/grid-view";
import { LaterRowsError, RowsError } from "../grid/rows-error";
import { useOutOfReach } from "../record/panel-focus";
import { RecordPanel } from "../record/record-panel";
import type { PanelAsk, PanelTab } from "../record/panel-tab";
import { RowNotShown } from "../record/row-not-shown";
import { LoadFailed } from "../shell/load-failed";
import { NotShared } from "../shell/not-shared";
import { ProductTour } from "../shell/product-tour";
import { RowCards } from "../views/row-cards";
import { useOpenRowRead } from "../views/open-row";
import type { ViewProps } from "../views/view-common";
import { DEFAULT_FROZEN, orderColumns, visibleColumns } from "./column-layout";
import { fieldTakesChanges } from "./cell-lets";
import { EmptyTableHint } from "./empty-table-hint";
import { HiddenReadingNote } from "./hidden-reading";
import { emptyTableHint, type EmptyStartPlace } from "./empty-table-hint-model";
import {
  aggregatePatch,
  fieldMenuPatch,
  orderPatch,
  widthPatch,
} from "./field-menu";
import { rowContext } from "./filter-values";
import { NewRowDialog } from "./new-row-dialog";
import { useOpenedOnce } from "./pressed-again";
import { ReasonDialog } from "./reason-dialog";
import { templateOfRow, valuesOfTemplate } from "./row-template-model";
import { useRowTemplates } from "./row-templates";
import { resolveRowTint } from "./row-tint";
import { RowViews } from "./row-views";
import { TableContext, type TableContextValue } from "./table-context";
import { type TableDialog, TableDialogs } from "./table-dialogs";
import { KeyHeldNote } from "./key-held";
import { CopyNote, TableHeader } from "./table-header";
import { ForGoodDialog } from "./for-good-dialog";
import { managesWebhooks, tableRights } from "./table-rights";
import { arrangesRows } from "./taken-settings";
import { useAggregates } from "./use-aggregates";
import { useDuplicateView } from "./use-duplicate-view";
import { useForGood } from "./use-for-good";
import { useFieldChanges } from "./use-field-changes";
import { useNewRow } from "./use-new-row";
import { useAddOptions } from "./use-add-options";
import { useReason } from "./use-reason";
import { type DrawnOrder, sameOrder } from "./drawn-order";
import { useRecordPanel } from "./use-record-panel";
import { FigureBar } from "./figure-bar";
import { viewForFigure } from "./figure-scope";
import { LinkedBar } from "./linked-bar";
import { useFigureScope } from "./use-figure-scope";
import {
  type LinkedAddress,
  linkedFrom,
  linkedPrefill,
  linkedScope,
} from "./linked-scope";
import { useNameRow } from "./row-address";
import { useRowWrites } from "./use-row-writes";
import { useUndoKeys } from "./use-undo-keys";
import { useViewExport } from "./use-view-export";
import { useViewPrint } from "./use-view-print";
import { useViewRows } from "./use-view-rows";
import { useViewSettings } from "./use-view-settings";
import { PrintedView } from "./view-print";
import {
  prefillFromFigure,
  prefillFromFilter,
  shownSettings,
} from "./view-read";
import { ViewToolbar, type ViewPatch } from "./view-toolbar";
import { type SearchCourse, searchCourse } from "../../lib/kept-places";
import { useKeptSearch } from "../../lib/kept-search";
import { usePageTab } from "../../lib/page-tab";
import { readWidePanel, writeWidePanel } from "../../lib/wide-panel";
import { usePeople } from "../../lib/use-people";

/** A table not read yet has no field: one list, the same every time. */
const NO_COLUMNS: readonly CatalogColumn[] = [];

/**
 * A table's page, for a table the reader's catalog holds. One that is
 * not theirs, or does not exist, is said so here, before its views, its
 * people and its rows are asked for: the server refused each, and the
 * page offered to try again what it would refuse again.
 */
export function TableWorkspace(props: TableWorkspaceProps) {
  const catalog = useCatalog();
  const base = catalog.data?.find((item) => item.id === props.baseId);
  const theirs = base?.tables.some((table) => table.id === props.tableId);
  if (catalog.data && !theirs) {
    return <NotShared table baseId={base ? props.baseId : undefined} />;
  }
  return <OpenTable {...props} />;
}

type TableWorkspaceProps = {
  baseId: string;
  tableId: string;
  viewId?: string;
  /** A record to open in the side panel, from a link or a notification. */
  rowId?: string;
  /** The tab of its panel the address asks that row on. */
  rowTab?: "proposals" | undefined;
  /** The rows the address asks for alone, a link's or a figure's. */
  linked: LinkedAddress;
};

/**
 * The page itself: its header, the toolbar of the view shown, the view
 * itself, the panel of an open row, and the dialogs they call. What each
 * part needs is read and written by a hook of its own; this component
 * gives them to each other.
 *
 * It holds no `useMemo` and no `useCallback`: the React Compiler keeps
 * what it computes from one render to the next, the value the rows and
 * the cells read from its context among them.
 */
function OpenTable({
  baseId,
  tableId,
  viewId,
  rowId,
  rowTab,
  linked,
}: TableWorkspaceProps) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const navigate = useNavigate();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const session = useSession();
  const catalog = useCatalog();
  const base = catalog.data?.find((item) => item.id === baseId);
  const table = base?.tables.find((item) => item.id === tableId);
  const scope = linkedScope(base?.tables ?? [], tableId, linked);
  const states = useCircuitStates(tableId);
  const figure = useFigureScope({
    address: linked.behind,
    table,
    tableId,
    states,
  });
  // What the page keeps its rows to beside its view: what it reads, sums,
  // prints and exports.
  const only: RowsKept = {
    linkedFrom: linkedFrom(scope),
    behind: figure.state === "found" ? figure.behind : undefined,
  };
  const role = table?.role ?? base?.role ?? null;
  const views = useQuery(api.catalog.views.queryOptions({ tableId }));
  const refreshTemplates = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.rowTemplates.queryKey({ tableId }),
    });
  // A view someone else made, renamed, ordered or removed: the tabs are
  // read again.
  useChannel(baseId, {
    message: (message) => {
      if (message.type === "views" && message.tableId === tableId) {
        void views.refetch();
        void refreshTemplates();
      }
    },
    resync: () => {
      void views.refetch();
      void refreshTemplates();
    },
  });
  // What others say on the rows: the thread open in the panel, and how
  // many comments the grid's rows hold.
  useCommentChanges(tableId, () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.rows.comments.queryKey({ tableId }),
      }),
      queryClient.invalidateQueries({
        queryKey: api.rows.commentCounts.queryKey({ tableId }),
      }),
      // A change proposed or answered travels with them (ADR 0237).
      queryClient.invalidateQueries({
        queryKey: api.rows.proposals.queryKey({ tableId }),
      }),
      queryClient.invalidateQueries({
        queryKey: api.rows.proposalCounts.queryKey({ tableId }),
      }),
      queryClient.invalidateQueries({
        queryKey: api.rows.proposalsWaiting.queryKey({ tableId }),
      }),
    ]),
  );
  const { people, failed: peopleFault } = usePeople(baseId);
  const viewList = views.data?.views ?? [];
  // Which one shows a figure's rows is known once the figure is read.
  const activeView =
    viewList.find((view) => view.id === viewId) ??
    (figure.state === "waiting"
      ? undefined
      : figure.state === "found"
        ? viewForFigure(viewList, figure.viewId)
        : viewList[0]);
  usePageTab(activeView?.name, table?.name, base?.name);

  // The home lists the tables a person opened last; a failure there
  // changes nothing on this page.
  const openedId = table?.id;
  useEffect(() => {
    if (!openedId) return;
    void trpc.shortcuts.touchTable
      .mutate({ tableId: openedId })
      .then(() =>
        queryClient.invalidateQueries({
          queryKey: api.shortcuts.list.queryKey(),
        }),
      )
      .catch(() => undefined);
  }, [openedId, api, queryClient]);

  // An address without a view takes the one shown, and keeps the row it
  // names: links by mail, and the palette away from a table, name no view.
  useEffect(() => {
    if (!viewId && activeView)
      void navigate({
        to: "/b/$baseId/t/$tableId/{-$viewId}",
        params: { baseId: baseId, tableId: tableId, viewId: activeView.id },
        search: { row: rowId, ...(rowTab ? { on: rowTab } : {}), ...linked },
        replace: true,
      });
  }, [viewId, activeView, navigate, baseId, tableId, rowId, rowTab, linked]);

  // The view: its settings, its fields in its order, and its rows.
  const settings = useViewSettings({
    tableId,
    view: activeView,
    role,
    bound: views.data?.bound ?? false,
    columns: table?.columns,
    whole:
      figure.state === "waiting"
        ? undefined
        : figure.state === "found" && figure.viewId !== activeView?.id,
  });
  const { config } = settings;
  const patchView = settings.patch;
  const duplicateView = useDuplicateView({
    baseId,
    tableId,
    localOf: settings.localOf,
  });
  // What the person may do on the page, and to its rows.
  const external = table?.external ?? null;
  const rights = tableRights({
    role,
    external,
    takesChanges: table?.columns.some(fieldTakesChanges) ?? false,
    sorted: (config.sort?.length ?? 0) > 0,
  });
  const { writable, canAdd, canDelete, byHand } = rights;
  const [search, setSearch] = useKeptSearch(
    `/b/${baseId}/t/${tableId}`,
    session.data?.id,
  );
  // The product tour runs once; the grid's tips never show beside it.
  const [tourDone, setTourDone] = useState(() => productTourDone());
  const onTourFinished = useCallback(() => setTourDone(true), []);
  const viewType = activeView?.viewType ?? "grid";
  const isGrid = viewType === "grid";
  // A phone has no room for a grid's columns: its rows are cards.
  const narrow = useNarrowScreen();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const allColumns = table?.columns ?? NO_COLUMNS;
  const ordered = orderColumns(allColumns, config.fieldOrder);
  const visible = visibleColumns(ordered, config.hiddenFields);
  const groupBy = groupsRows(viewType) ? (config.groupBy ?? []) : [];
  // A field the view does not show still colours its rows, and holds its
  // buttons: the rows have it.
  const reading = rowContext(
    allColumns,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    session.data?.id,
    useWeekStart(),
  );
  const read = useViewRows({
    baseId,
    tableId,
    view: activeView,
    ready: views.data !== undefined && figure.state !== "waiting",
    config,
    local: settings.local,
    search,
    only,
    columns: ordered,
    tables: base?.tables,
    narrow,
  });
  const { rows } = read;
  // What was searched on the way to these rows: once it is cleared, the grid
  // goes to the row chosen in it, among those around it.
  const [course, setCourse] = useState<SearchCourse>();
  if (course?.reading !== rows.reading) {
    setCourse(
      searchCourse(course, {
        view: activeView?.id,
        reading: rows.reading,
        searching: search.trim() !== "",
        openRow: rowId,
      }),
    );
  }
  // The tour takes the keyboard: it waits for a table that opens with rows,
  // where over the first row someone adds it took what they were typing.
  const [openedWithRows, setOpenedWithRows] = useState<boolean>();
  if (openedWithRows === undefined && !rows.loading && !rows.error) {
    setOpenedWithRows(rows.total > 0);
  }
  // The row open in the panel. One opened by its address may sit outside
  // the pages read: the panel holds it, and a change or a copy of it starts
  // from there.
  const loaded = rows.loadedRows();
  const loadedById = new Map(loaded.map((row) => [row.id, row]));
  const [order, setOrder] = useState<DrawnOrder | null>(null);
  // A form keeps its answers until they are taken: sent again, they are the same.
  const [ofForm] = useState(() => new Additions());
  // Told again with each drawing of the view: the same one changes nothing.
  const tellOrder = useCallback(
    (next: DrawnOrder | null) =>
      setOrder((now) => (sameOrder(now, next) ? now : next)),
    [],
  );
  const record = useRecordPanel({
    person: session.data?.id,
    rowId,
    nameRow: useNameRow({ baseId, tableId, viewId }, linked),
    rowsById: loadedById,
    rows,
    order,
    days: read.shownDays && `${read.shownDays.from} ${read.shownDays.to}`,
  });
  useOpenRowRead(record.rowId, rows, read.layout !== "onePage");
  // A row asked for on one of its tabs: by a mark of the grid, or the list
  // of the changes proposed to the table's rows.
  const [panelAsk, setPanelAsk] = useState<PanelAsk | null>(null);
  const [widePanel, setWidePanel] = useState(readWidePanel);
  const viewCovered = useOutOfReach(
    widePanel && !narrow && record.row !== undefined,
  );
  const openedOnce = useOpenedOnce();
  const openRecord = (rowId: string, on?: PanelTab) => {
    openedOnce();
    setPanelAsk(on ? { ...on, rowId } : null);
    record.open(rowId);
  };
  // A notice or a mail names the row and its tab in the address: asked
  // once for each address, as a mark of the grid asks.
  const addressAsks =
    rowId !== undefined && rowTab ? `${rowTab} ${rowId}` : null;
  const [addressAsked, setAddressAsked] = useState<string | null>(null);
  if (addressAsks !== addressAsked) {
    setAddressAsked(addressAsks);
    if (rowId !== undefined && rowTab) setPanelAsk({ rowId, tab: rowTab });
  }
  const rowsById =
    record.row && !loadedById.has(record.row.id)
      ? new Map([...loadedById, [record.row.id, record.row]])
      : loadedById;
  const aggregates = useAggregates({
    tableId,
    query: read.query,
    config,
    // A stack's own field, or its lane's, says nothing of it.
    columns: visible.filter(
      ({ name }) => !read.stackedBy.some(({ column }) => column === name),
    ),
    ofEveryRow: isGrid && !narrow,
    groupBy: isGrid ? groupBy : read.stackedBy,
    version: rows.version,
  });

  // Who else is here, and on which cell.
  const [activeCell, setActiveCell] = useState<{
    rowId?: string;
    column?: string;
  }>({});
  const presence = usePresence(tableId, session.data?.id, {
    viewId: activeView?.id,
    ...activeCell,
  });
  const onActiveCell = (
    rowId: string | undefined,
    column: string | undefined,
  ) => setActiveCell({ rowId, column });

  // The changes the person makes. A row added takes what keeps it here: what
  // the view's filter asks, when it is on, and what the figure does, by the
  // filter of its own view and by its group.
  const asked = config.filtersDisabled ? undefined : config.filter;
  const readBy =
    figure.state === "found"
      ? viewList.find(({ id }) => id === figure.viewId)
      : undefined;
  const grouped = {
    ...prefillFromFilter(readBy?.config.filter, allColumns, people.members),
    ...prefillFromFigure(only.behind, allColumns, people.members),
  };
  const reason = useReason(allColumns);
  const { asking } = reason;
  const forGood = useForGood();
  const { asking: leaving } = forGood;
  const addOptions = useAddOptions(tableId);
  const writes = useRowWrites({
    tableId,
    columns: allColumns,
    rows,
    rowsById,
    people,
    external: external !== null,
    givesBack: external === null || external.givesBack,
    askForGood: forGood.ask,
    byHand,
    filter: asked,
    linked: { ...linkedPrefill(scope, allColumns), ...grouped },
    reason,
    onRemoved: record.onRemoved,
  });
  const { addRow, deleteRows, duplicateRow, duplicateRows, moveRows } = writes;
  useUndoKeys(writes.undo, writes.redo);

  // A row being added.
  // A client's table checks a new row as a whole, and a table with a
  // required field refuses an empty one: the row is filled first.
  const needed = allColumns
    .filter((column) => mustBeAnswered(column))
    .map(({ name }) => name);
  const fillFirst = external !== null || needed.length > 0;
  const newRow = useNewRow({
    fillFirst,
    addRow,
    openRecord: record.open,
    openLater: record.openLater,
    gesture: writes.gesture,
    readsEnd: rows.readsEnd,
    start: read.newRowValues,
  });

  // What an empty view says: under the grid's last line, or above every
  // other drawing of the rows (a phone's cards, a kanban, a gallery…).
  // A calendar, a timeline and a map read only part of the view: a month,
  // a period, the rows that have a place. Their total of zero is not an
  // empty table, and they already say what they hold.
  const scopedRead =
    viewType === "calendar" || viewType === "timeline" || viewType === "map";
  // A kanban with no field to stack by asks for that field: starting a
  // card would not show it.
  const kanbanUnready =
    viewType === "kanban" && !stackField(config, allColumns);
  const hint =
    scopedRead || kanbanUnready
      ? null
      : emptyTableHint({
          total: rows.total,
          loading: rows.loading,
          failed: Boolean(rows.error),
          grouped: groupBy.length > 0,
          searched: search.trim() !== "",
          // A filter the view cannot apply keeps every row out: the table is
          // not empty for that.
          filtered:
            rows.viewFilterBroken !== undefined ||
            // Nor is one that compares what they do not see.
            rows.hiddenReading === "filter" ||
            // Nor for a figure whose rows have gone since.
            figure.state === "found" ||
            (!config.filtersDisabled &&
              (config.filter?.conditions.length ?? 0) > 0),
          canAdd,
          canImport: rights.import,
        });
  // The dialogs the page opens.
  const [dialog, setDialog] = useState<TableDialog | null>(null);
  const editField = (target: FieldEditorTarget) =>
    setDialog({ kind: "field", target });
  const openDialog = (kind: "trash" | "proposals" | "take-settings") =>
    setDialog({ kind });
  // The open view, and those of rows it may take settings of, each as its
  // page shows it. A form has none to take, nor to give.
  const givers = viewList.filter(
    (view) => view.id !== activeView?.id && arrangesRows(view),
  );
  const taking =
    activeView && arrangesRows(activeView) && givers.length > 0
      ? {
          to: { view: activeView, config },
          others: givers.map((view) => ({
            view,
            config: settings.configOf(view),
          })),
        }
      : undefined;
  // What a new row may start from (ADR 0228): offered to who adds rows, and
  // written by who may change the views and sees more than some of them.
  const templates = useRowTemplates(tableId, canAdd && external === null);
  const writesTemplates =
    canAdd && grants(role, "views.manage") && templates.data?.editable === true;
  // The panel goes to the copy, which is what a row is copied for: on a
  // phone it covers the rows, and nothing told that one had been made.
  const duplicateOpenRow = async (rowId: string) => {
    const copy = await duplicateRow(rowId);
    if (copy && record.replace(rowId, copy)) {
      toast.success(t`Row duplicated: this is its copy`);
    }
  };
  const saveAsTemplate = (row: RowItem) =>
    setDialog({
      kind: "template",
      draft: { name: "", values: templateOfRow(row, allColumns) },
      listed: false,
    });
  // The automations, the status circuit and an import are pages of their
  // own under the table's address.
  const openPage = (page: "automations" | "circuit" | "import") => {
    const params = { baseId, tableId };
    void (page === "automations"
      ? navigate({
          to: "/b/$baseId/t/$tableId/automations/{-$automationId}",
          params,
        })
      : page === "circuit"
        ? navigate({ to: "/b/$baseId/t/$tableId/circuit", params })
        : navigate({ to: "/b/$baseId/t/$tableId/import", params }));
  };
  const startPlace: EmptyStartPlace =
    isGrid && !narrow
      ? "line-above"
      : viewType === "kanban" || viewType === "gallery"
        ? "add-card"
        : "add-row";
  const emptyHint = hint ? (
    <EmptyTableHint
      hint={hint}
      canImport={rights.import}
      onImport={() => openPage("import")}
      hasSearch={search.trim() !== ""}
      hasFilters={
        !config.filtersDisabled && (config.filter?.conditions.length ?? 0) > 0
      }
      onClearSearch={() => setSearch("")}
      onClearFilters={() => void patchView({ filter: null })}
      startPlace={startPlace}
    />
  ) : null;
  const [filterOpen, setFilterOpen] = useState(false);
  const fields = useFieldChanges({ tableId, refreshRows: rows.refresh });
  // A print and a file hold what the page shows.
  const shown = shownSettings(config, settings.local, viewType);
  const exportView = useViewExport({
    tableId,
    tableName: table?.name ?? "",
    viewId: activeView?.id,
    search,
    settings: shown,
    kept: only,
  });
  const viewPrint = useViewPrint({
    tableId,
    viewId: activeView?.id,
    viewName: activeView?.name,
    search,
    settings: shown,
    kept: only,
  });

  function onHeaderAction(action: string, column: CatalogColumn) {
    const patch = fieldMenuPatch(action, column, { config, visible });
    if (patch) {
      // A condition added to the filter opens ready to be filled.
      void patchView(patch).then(() => {
        if (action === "filter") setFilterOpen(true);
      });
      return;
    }
    switch (action) {
      case "insert-left":
      case "insert-right":
        editField({
          mode: "create",
          position: column.position + (action === "insert-right" ? 1 : 0),
        });
        return;
      case "primary":
        void fields.makePrimary(column);
        return;
      case "duplicate":
        fields.duplicate(column);
        return;
      case "delete":
        setDialog({ kind: "delete-field", column });
        return;
    }
  }

  if (!catalog.data || !views.data) {
    const failed = catalog.error ?? views.error;
    if (failed) {
      return <LoadFailed error={failed} />;
    }
    return (
      <Loading className="flex flex-1 flex-col gap-3 overflow-hidden p-3">
        <Skeleton className="h-6 w-48" />
        <SkeletonRows rows={12} columns={6} />
      </Loading>
    );
  }
  if (!base || !table) {
    return <NotShared table baseId={base ? baseId : undefined} />;
  }

  const contextValue: TableContextValue = {
    baseId,
    table,
    tables: base.tables,
    columns: allColumns,
    role,
    view: activeView ?? null,
    people,
    peopleFailed: peopleFault !== null,
    locale,
    search,
    updateCells: writes.updateCells,
    addFiles: writes.addFiles,
    gesture: writes.gesture,
    carryRow: writes.carryRow,
    askReason: reason.ask,
    setLinks: writes.setLinks,
    addOptions: rights.manage ? addOptions : undefined,
    reading,
    askFirst: (press) => setDialog({ kind: "press", press }),
    openRecord,
    openRowId: record.rowId,
    openRowLeft: record.daysLeft,
    rowsById,
    rowNow: writes.rowNow,
    holdPlaces: rows.holdPlaces,
    choicesFolded: narrow && !settingsOpen,
    saveStatus: writes.saveStatus,
    states,
    formatOf: cellFormatter(config.format, reading),
  };

  const tintOf = (row: RowItem) =>
    resolveRowTint(row, allColumns, config.color, reading);
  const viewProps: ViewProps = {
    ...(activeView
      ? { placeOf: { view: activeView.id, reading: rows.reading } }
      : {}),
    rows: loaded,
    total: rows.total,
    rowAt: rows.rowAt,
    indexOfRow: rows.indexOfRow,
    findPlace: rows.placeOf,
    ensure: rows.ensure,
    waitFor: rows.waitFor,
    readAgain: rows.readAgain,
    readsEnd: rows.readsEnd,
    onOrder: tellOrder,
    columns: visible,
    allColumns: ordered,
    config,
    canEdit: writable,
    canAdd,
    onPatch: (patch: ViewPatch) => void patchView(patch),
    // A card or a day added opens the new row with what it already knows.
    onCreate: newRow.addOne,
    onAnswer: (values, refused) =>
      addRow(values, { refused, again: false, additions: ofForm }),
    coming: newRow.coming,
    ...(external === null
      ? {
          onAddFilled: (values, how) =>
            addRow(values, { ...how, again: false }),
          needed,
        }
      : {}),
    tintOf,
    ...(byHand ? { onMoveRows: moveRows } : {}),
    groups: rows.groups,
    figures: aggregates,
    ...(read.counts ? { counts: read.counts } : {}),
    ...(read.dayQuery ? { dayQuery: read.dayQuery } : {}),
    ...(rights.manage && !external
      ? {
          onOpenFieldEditor: (fieldType: FieldType) =>
            editField({ mode: "create", fieldType }),
        }
      : {}),
  };
  const openRow = record.row;

  return (
    <TableContext.Provider value={contextValue}>
      <div className="flex min-h-0 flex-1 flex-col max-md:low:overflow-y-auto">
        <TableHeader
          baseId={baseId}
          table={table}
          views={viewList}
          seesEveryField={views.data.seesEveryField}
          bound={views.data.bound}
          activeId={activeView?.id}
          rowId={rowId}
          linked={linked}
          role={role}
          presence={presence}
          onDuplicateView={duplicateView}
          onTakeSettings={
            taking ? () => openDialog("take-settings") : undefined
          }
        />
        {table.external ? (
          <>
            <CopyNote external={table.external} locale={locale} />
            <KeyHeldNote tableId={table.id} held={table.external.keyHeld} />
          </>
        ) : null}
        {peopleFault ? (
          <div className="border-b border-border px-4 py-2">
            <LoadFailed error={peopleFault} part />
          </div>
        ) : null}
        <ViewToolbar
          config={config}
          columns={ordered}
          people={people}
          search={search}
          onSearch={setSearch}
          found={
            search.trim() === "" || rows.loading || rows.error
              ? undefined
              : {
                  total: rows.total,
                  estimated: rows.totalEstimated,
                  within: read.within,
                }
          }
          settingsOpen={settingsOpen}
          onSettingsOpen={setSettingsOpen}
          onPatch={(patch) => void patchView(patch)}
          canUndo={writes.canUndo}
          canRedo={writes.canRedo}
          onUndo={writes.undo}
          onRedo={writes.redo}
          onExport={rights.export ? exportView : undefined}
          onPrint={
            rights.export && viewType !== "form"
              ? () => void viewPrint.printView()
              : undefined
          }
          onImport={rights.import ? () => openPage("import") : undefined}
          onDashboard={
            grants(base.role, "dashboards.manage")
              ? () =>
                  void navigate({
                    to: "/b/$baseId/dashboards",
                    params: { baseId },
                    search: { table: tableId },
                  })
              : undefined
          }
          onTrash={rights.trash ? () => openDialog("trash") : undefined}
          onProposals={
            rights.proposals ? () => openDialog("proposals") : undefined
          }
          onAutomations={
            rights.automations ? () => openPage("automations") : undefined
          }
          // A client's rows have states when a key names them (ADR 0137);
          // without one, the editor says why.
          onCircuit={rights.manage ? () => openPage("circuit") : undefined}
          // Listed with the base's settings, which the base's role opens.
          onWebhooks={
            managesWebhooks(base.role) && managesWebhooks(role)
              ? () =>
                  void navigate({
                    to: "/b/$baseId/settings",
                    params: { baseId },
                    hash: `webhooks-${tableId}`,
                  })
              : undefined
          }
          onAddField={
            rights.manage ? () => editField({ mode: "create" }) : undefined
          }
          onEditField={
            rights.manage
              ? (column) => editField({ mode: "edit", column })
              : undefined
          }
          // A form adds its own rows, and draws none.
          onNewRow={
            canAdd && viewType !== "form" ? newRow.addAndOpen : undefined
          }
          templates={
            external
              ? undefined
              : {
                  items: templates.data?.templates ?? [],
                  onPick: (values) =>
                    newRow.addFrom(valuesOfTemplate(values, allColumns)),
                  onManage: writesTemplates
                    ? () => setDialog({ kind: "templates" })
                    : undefined,
                }
          }
          shape={isGrid ? "grid" : viewType === "form" ? "form" : "rows"}
          groups={groupsRows(viewType)}
          filterOpen={filterOpen}
          onFilterOpen={setFilterOpen}
          localSettings={
            !settings.editable && activeView
              ? {
                  why: settings.trial
                    ? "chosen"
                    : activeView.locked
                      ? "locked"
                      : "not-theirs",
                  onKeep:
                    Object.keys(settings.local).length > 0
                      ? () => duplicateView(activeView.id)
                      : undefined,
                  onSave: settings.trial?.changed
                    ? () => void settings.trial?.save()
                    : undefined,
                  onGiveUp: settings.trial?.giveUp,
                }
              : undefined
          }
          trial={settings.trial}
          savedAt={writes.savedAt}
          saveStatus={writes.saveStatus}
        />
        {scope && viewType !== "form" ? (
          <LinkedBar
            baseId={baseId}
            tableId={tableId}
            viewId={activeView?.id}
            scope={scope}
          />
        ) : null}
        {figure.state !== "none" && viewType !== "form" ? (
          <FigureBar
            baseId={baseId}
            table={table}
            viewId={activeView?.id}
            scope={figure}
            people={people}
            states={states}
          />
        ) : null}
        {rows.viewFilterBroken ? (
          <div
            role="status"
            className="flex flex-wrap items-center gap-2 border-b border-warning/40 bg-warning-surface px-3 py-2 text-sm"
          >
            <span className="min-w-0 flex-1">
              {rows.viewFilterBroken === "gone"
                ? t`This view filters on a field that was deleted: it shows no rows until its filter is saved without it.`
                : rows.viewFilterBroken === "unreadable"
                  ? t`This view's filter can no longer be read: it shows no rows until a filter is saved again.`
                  : t`A field this view filters on no longer takes what the filter compares: the view shows no rows until its filter is corrected.`}
            </span>
            {settings.editable && rows.viewFilterBroken !== "changed" ? (
              <Button
                variant="outline"
                size="sm"
                // What the page shows of the filter is what reads: saved,
                // it replaces the one that does not. The page asks for the
                // same rows as before, so they are read again.
                onClick={() =>
                  void patchView({ filter: config.filter ?? null }).then(
                    rows.refresh,
                  )
                }
              >
                {rows.viewFilterBroken === "gone"
                  ? t`Save the filter without it`
                  : t`Remove the filter`}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setFilterOpen(true)}
            >
              {t`Correct the filter`}
            </Button>
          </div>
        ) : null}
        {viewType === "form" ? null : (
          <HiddenReadingNote
            reading={rows.hiddenReading}
            className="border-b border-border bg-marked px-3 py-2 text-sm"
          />
        )}
        {settings.editable &&
        activeView?.config.unreadable?.some((key) => key !== "filter") ? (
          <div
            role="status"
            className="border-b border-warning/40 bg-warning-surface px-3 py-2 text-sm"
          >
            {t`Which fields this view shows or its form asks can no longer be read: its public link stays closed until they are saved again.`}
          </div>
        ) : null}
        {/* A row's panel is a dialog on a phone, and the tour one beside it:
            open together, each closed the other to every key and finger. */}
        {isGrid && openedWithRows && !tourDone && !openRow && !record.lacks ? (
          <ProductTour onFinished={onTourFinished} />
        ) : null}
        {isGrid && rows.total > 0 && (tourDone || !openedWithRows) ? (
          <GridTips canEdit={writable} />
        ) : null}
        <div
          className="relative flex min-h-0 flex-1 overflow-hidden max-md:low:flex-none"
          data-tour-anchor="rows"
        >
          <div
            className="flex min-h-0 min-w-0 flex-1 flex-col"
            // Under a panel that covers it, no key goes to the view.
            inert={viewCovered}
          >
            {emptyHint && viewType !== "form" && !(isGrid && !narrow) ? (
              <div className="shrink-0 border-b border-border px-4 py-3">
                {emptyHint}
              </div>
            ) : null}
            {rows.moreError && !rows.error && viewType !== "form" ? (
              <LaterRowsError
                error={rows.moreError}
                outdated={rows.outdated}
                onRetry={rows.refresh}
              />
            ) : null}
            {isGrid && narrow && rows.loading ? (
              // A phone draws the grid's rows as cards: their shape waits.
              <Loading className="flex flex-col gap-3 overflow-hidden p-3">
                {[0, 1, 2, 3].map((card) => (
                  <Skeleton key={card} className="h-24 rounded-md" />
                ))}
              </Loading>
            ) : isGrid && narrow && rows.error ? (
              <RowsError
                error={rows.error}
                onRetry={rows.refresh}
                tableId={table.external ? table.id : undefined}
              />
            ) : isGrid && narrow ? (
              <RowCards {...viewProps} groupBy={groupBy} />
            ) : isGrid ? (
              <GridView
                rows={rows}
                viewId={activeView?.id}
                searchCourse={course}
                columns={visible}
                allColumns={ordered}
                widths={config.columnWidths ?? {}}
                frozen={config.frozenColumns ?? DEFAULT_FROZEN}
                rowHeight={config.rowHeight ?? "short"}
                groupBy={groupBy}
                tintOf={tintOf}
                canEdit={writable}
                canAdd={canAdd}
                canDelete={canDelete}
                canManage={rights.manage}
                tableKeepsValues={!external || external.enrichable}
                aggregations={aggregates.asked}
                aggregateValues={aggregates.values}
                aggregatesFailed={aggregates.failed}
                groupFigures={aggregates.groups}
                presence={presence.filter(
                  (peer) => peer.viewId === activeView?.id,
                )}
                onActiveCell={onActiveCell}
                onAddRow={newRow.addWith}
                emptyHint={emptyHint}
                onPasteCells={writes.pasteCells}
                onDeleteRows={deleteRows}
                onDuplicateRows={duplicateRows}
                onSaveTemplate={writesTemplates ? saveAsTemplate : undefined}
                onInsertBeside={byHand && canAdd ? newRow.addBeside : undefined}
                onMoveRows={byHand ? moveRows : undefined}
                onResize={(resized) =>
                  void patchView(widthPatch(config, resized))
                }
                onReorder={(from, to) => {
                  const patch = orderPatch(ordered, from, to);
                  if (patch) void patchView(patch);
                }}
                onAggregate={(column, fn) =>
                  void patchView(aggregatePatch(config, column, fn))
                }
                onAddField={(position) =>
                  editField({ mode: "create", position })
                }
                onEditField={(column) => editField({ mode: "edit", column })}
                onHeaderAction={onHeaderAction}
              />
            ) : (
              <RowViews
                viewType={viewType}
                viewId={activeView?.id}
                view={viewProps}
                read={read}
                clientTableId={table.external ? table.id : undefined}
                canAdd={canAdd}
                canDesign={settings.editable}
              />
            )}
          </div>
          {openRow ? (
            <RecordPanel
              row={openRow}
              columns={visible}
              onClose={record.close}
              onPrevious={record.previous}
              onNext={record.next}
              commentDraft={record.commentDraft}
              onCommentDraft={record.onCommentDraft}
              filesComing={record.filesComing}
              onFilesComing={record.onFilesComing}
              onDuplicate={
                canAdd ? () => void duplicateOpenRow(openRow.id) : undefined
              }
              onSaveTemplate={
                writesTemplates ? () => saveAsTemplate(openRow) : undefined
              }
              onDelete={
                canDelete
                  ? () => {
                      record.close();
                      void deleteRows([openRow.id]);
                    }
                  : undefined
              }
              askReason={reason.ask}
              asking={asking !== undefined}
              asked={panelAsk?.rowId === openRow.id ? panelAsk : undefined}
              wide={widePanel}
              onWide={(wide) => {
                setWidePanel(wide);
                writeWidePanel(wide);
              }}
            />
          ) : record.lacks ? (
            <RowNotShown
              lacks={record.lacks}
              error={record.error}
              comment={record.commentDraft}
              onClose={record.close}
            />
          ) : null}
        </div>
      </div>

      <TableDialogs
        dialog={dialog}
        onClose={() => setDialog(null)}
        onOpen={setDialog}
        openRow={(rowId) => openRecord(rowId, { tab: "proposals" })}
        columns={ordered}
        table={table}
        tables={base.tables}
        removeField={fields.remove}
        refreshRows={rows.refresh}
        followKeys={writes.followKeys}
        askReason={() => reason.ask(reason.everyField)}
        taking={taking}
        onPatch={(patch) => void patchView(patch)}
        trial={settings.trial}
      />
      {asking ? (
        <ReasonDialog
          key={asking.key}
          onAnswer={(why) => reason.answer(asking, why)}
        />
      ) : null}
      {leaving ? (
        <ForGoodDialog
          count={leaving.count}
          onAnswer={(yes) => forGood.answer(leaving, yes)}
        />
      ) : null}
      {viewPrint.printed ? (
        <PrintedView
          printed={viewPrint.printed.sheet}
          baseName={base.name}
          viewName={viewPrint.printed.viewName}
          printedBy={session.data?.displayName ?? ""}
        />
      ) : null}
      {newRow.filling ? (
        <NewRowDialog
          open
          columns={ordered}
          external={external !== null}
          initial={{
            ...prefillFromFilter(asked, allColumns, people.members),
            ...grouped,
            ...newRow.filling,
          }}
          onClose={newRow.stopFilling}
          onCreate={(values, how) =>
            addRow(values, { place: newRow.place, again: false, ...how })
          }
        />
      ) : null}
    </TableContext.Provider>
  );
}
