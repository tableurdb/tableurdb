import { type AggregateFn, ownValue } from "@tableurdb/core";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Replace } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import type { Presence } from "../../lib/presence";
import { useFolds } from "../../lib/kept-folds";
import {
  type FoundRow,
  type SearchCourse,
  useKeptPlace,
} from "../../lib/kept-places";
import { chooseOnceRead, goToFoundRow } from "./found-row";
import type { RowPlace } from "../../lib/row-place";
import { useSubmitGuard } from "../../lib/submit-guard";
import { useTRPC } from "../../lib/trpc";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { DEFAULT_WIDTH } from "../fields/field-meta";
import { useScreenActions } from "../shell/screen-actions";
import type { CellUpdate } from "../table/row-writes";
import { useTable } from "../table/table-context";
import type { Figures } from "../table/use-aggregates";
import { useOpenRowInView } from "../views/open-row";
import { ChangeFieldDialog } from "./change-field-dialog";
import { cellWidths, fittedWidth } from "./column-fit";
import {
  COLUMN_WIDTH,
  createLabelMeasure,
  defaultColumnWidth,
} from "./column-width";
import { takesOneValue } from "./field-change";
import { CheckedRowsBar } from "./grid-checked-bar";
import { GridFooter } from "./grid-footer";
import { GridGroupRow } from "./grid-group-row";
import { sheetGeometry } from "./grid-geometry";
import { GridHeader } from "./grid-header";
import { GridMenuItems } from "./grid-menu";
import { type CellLayout, GridRowCells } from "./grid-row-cells";
import { isReplaceable } from "./grid-replace";
import { NewOptionsDialog } from "./new-options-dialog";
import { NumberPrompt } from "./number-prompt";
import { pressableButtons } from "./press-rows";
import { PressRowsDialog } from "./press-rows-dialog";
import { ReplaceDialog } from "./replace-dialog";
import { GRID_LIST, GridAddRow, GridDataRow, GridLimitRow } from "./grid-rows";
import { GridSkeleton } from "./grid-skeleton";
import {
  type GridItem,
  type GroupLevel,
  groupLevels,
  groupPath,
  hasStarts,
  positionOf,
  readPrefix,
  lineOfRow,
  rowFrom,
  unfoldOver,
  viewItems,
} from "./group-layout";
import { useRegroup } from "./use-regroup";
import { useGroupWords } from "./group-words";
import { isAgain, rowKeys } from "./row-keys";
import { useRowsInView } from "./rows-in-view";
import { ADD_FIELD_WIDTH, gutterWidth } from "./margin-column";
import { RowsError } from "./rows-error";
import {
  cellId,
  GridSelection,
  useEditedRowId,
  type Cell,
  type Chosen,
} from "./selection";
import { SelectionLost } from "./selection-lost";
import { SelectionSummaryBar } from "./selection-summary";
import { useAddedRow } from "./use-added-row";
import { useCellMenus } from "./use-cell-menus";
import { useCellPointer } from "./use-cell-pointer";
import { useFieldMove } from "./use-field-move";
import { useGridKeys } from "./use-grid-keys";
import { useHeldEdit } from "./use-held-edit";
import { type PasteCells, useRangeEdits } from "./use-range-edits";
import { useTickedRows } from "./use-ticked-rows";
import type { RowsState } from "./use-rows";
import { sayAndReport } from "../../lib/act";

const ROW_HEIGHTS = {
  short: 32,
  medium: 56,
  tall: 88,
  extra: 128,
} as const;
const HEADER = 32;
const FOOTER = 32;

type GridProps = {
  rows: RowsState;
  /** The view drawn, which keeps its place in the tab. */
  viewId: string | undefined;
  /** What is searched, or was just before: the grid goes to its row chosen. */
  searchCourse: SearchCourse | undefined;
  columns: readonly CatalogColumn[];
  widths: Readonly<Record<string, number>>;
  frozen: number;
  rowHeight: keyof typeof ROW_HEIGHTS;
  /** Those the view hides too: it may group by one. */
  allColumns: readonly CatalogColumn[];
  groupBy: ReadonlyArray<{ column: string; direction: "asc" | "desc" }>;
  /** Option colour name for a data row (select or colour rules). */
  tintOf?: (row: RowItem) => string | undefined;
  canEdit: boolean;
  /** Adding and deleting rows; a client's table enables them apart. */
  canAdd?: boolean;
  canDelete?: boolean;
  canManage: boolean;
  tableKeepsValues: boolean;
  aggregations: ReadonlyMap<string, AggregateFn>;
  aggregateValues: ReadonlyMap<string, unknown> | undefined;
  /** The summaries could not be read: the footer says so, rather than a dash. */
  aggregatesFailed?: boolean;
  /** The same of each group, by its path, when the view groups its rows. */
  groupFigures: Figures["groups"];
  presence: readonly Presence[];
  onActiveCell: (rowId: string | undefined, column: string | undefined) => void;
  /**
   * Adds a row, holding what its group says, and names it; nothing when it
   * is filled apart first.
   */
  onAddRow: (known?: Record<string, unknown>) => Promise<string | undefined>;
  onPasteCells: PasteCells;
  /** Both give the rows it was done to: a refusal midway leaves the others. */
  onDeleteRows: (rowIds: string[]) => Promise<string[]>;
  onDuplicateRows: (rowIds: string[]) => Promise<string[]>;
  onSaveTemplate: ((row: RowItem) => void) | undefined;
  /** A new row just above or just below another; unset where rows have no order of their own. */
  onInsertBeside?: (place: RowPlace) => Promise<string | undefined>;
  /**
   * Puts rows beside another by hand; unset while the view sorts its rows, or
   * where they cannot move.
   */
  onMoveRows?: (rowIds: string[], place: RowPlace) => Promise<boolean>;
  onResize: (widths: Readonly<Record<string, number>>) => void;
  onReorder: (from: string, to: string) => void;
  onAggregate: (column: string, fn: AggregateFn | null) => void;
  onAddField: (position?: number) => void;
  /** Said under the last line when no row is shown (`empty-table-hint`). */
  emptyHint?: ReactNode;
  onEditField: (column: CatalogColumn) => void;
  onHeaderAction: (
    action: string,
    column: CatalogColumn,
    index: number,
  ) => void;
};

/** Header labels measured once each, for the columns' default widths. */
const measureLabel = createLabelMeasure();

const NO_LEVELS: readonly GroupLevel[] = [];

/** No rows read so far: one array, so the layout is not drawn again. */
const NONE_READ: readonly RowItem[] = [];

/** A row id no table has: a disabled query still needs valid input. */
const EMPTY_ROW_ID = "00000000-0000-4000-8000-000000000000";

export function GridView(props: GridProps) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const canAdd = props.canAdd ?? props.canEdit;
  const canDelete = props.canDelete ?? props.canEdit;
  const table = useTable();
  const groupWords = useGroupWords(props.allColumns);
  const api = useTRPC();
  const { rows, columns, frozen } = props;
  const scroller = useRef<HTMLDivElement>(null);
  // The width the grid shows of its sheet, kept as the window changes:
  // the frozen columns are held to what leaves the others room to scroll.
  const [shown, setShown] = useState<number>();
  const attach = useCallback((node: HTMLDivElement | null) => {
    scroller.current = node;
    if (!node) return undefined;
    const measure = () => setShown(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      scroller.current = null;
    };
  }, []);
  // The selection lives outside React state: see selection.ts.
  const [selection] = useState(() => new GridSelection());
  const editedRowId = useEditedRowId(selection);
  const addingRow = useSubmitGuard();
  // What the bar over ticked rows does, one at a time.
  const actingOnTicked = useSubmitGuard();
  const gridId = useId();
  const collapsed = useFolds(
    props.viewId,
    props.groupBy.map(({ column }) => column).join(","),
  );
  const rowHeight = ROW_HEIGHTS[props.rowHeight];
  const grouped = props.groupBy.length > 0;
  const levels = useMemo(
    () => (grouped ? groupLevels(props.groupBy, props.allColumns) : NO_LEVELS),
    [grouped, props.groupBy, props.allColumns],
  );
  const regroup = useRegroup({
    levels,
    columns: props.allColumns,
    canEdit: props.canEdit,
    ordered: props.onMoveRows !== undefined,
  });
  const onMoveRows = grouped ? undefined : props.onMoveRows;
  const onInsertBeside = grouped ? undefined : props.onInsertBeside;

  const widths = columns.map(
    (column) =>
      ownValue(props.widths, column.name) ??
      defaultColumnWidth(
        column.fieldType,
        measureLabel(column.label),
        DEFAULT_WIDTH,
      ),
  );
  // The sheet ends after its last field, and the column that adds one; the
  // space past it only lets the last field scroll clear of the edge.
  const gutter = gutterWidth(rows.total);
  const { offsets, sheetWidth, totalWidth, frozenCount, frozenWidth } =
    sheetGeometry(
      gutter,
      widths,
      frozen,
      props.canManage ? ADD_FIELD_WIDTH : 0,
      shown,
    );

  // A grouped grid whose read said where each group starts places every
  // row at once; otherwise it lays out the rows read so far, in order, and
  // reads the next page as its end comes into view.
  const placed = grouped && hasStarts(rows.groups);
  const readSoFar = useMemo(
    () => (grouped && !placed ? readPrefix(rows.rowAt) : NONE_READ),
    [rows, grouped, placed],
  );
  const items: GridItem[] = useMemo(
    () =>
      viewItems({
        total: rows.total,
        levels,
        groups: rows.groups,
        readSoFar,
        collapsed,
        canAdd,
      }),
    [rows.total, rows.groups, levels, readSoFar, collapsed, canAdd],
  );

  // Counted since, a group not named has lost its last row.
  const { recounted } = rows;
  const groupCounts = useMemo(
    () =>
      recounted &&
      new Map(
        recounted.map(({ keys, depth, count }) => [
          groupPath(keys.slice(0, depth)),
          count,
        ]),
      ),
    [recounted],
  );
  const countOf = ({ key, count }: Extract<GridItem, { type: "group" }>) =>
    groupCounts ? (groupCounts.get(key) ?? 0) : count;

  // Collapsing the groups listed folds everything: inner groups of a
  // folded one are not listed.
  const groupKeys = items.flatMap((item) =>
    item.type === "group" ? [item.key] : [],
  );
  const allCollapsed =
    groupKeys.length > 0 &&
    items.every(
      (item) =>
        item.type !== "group" || item.depth > 0 || collapsed.has(item.key),
    );

  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written; its manual memoization stays.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) =>
      items[index]?.type === "group"
        ? 36
        : items[index]?.type === "add" || items[index]?.type === "limit"
          ? 34
          : rowHeight,
    overscan: 10,
    // Rows are drawn under the header, so HEADER lower than the virtualizer
    // places them: a row scrolled to is clear of the header as it is, and of
    // the footer once the header's height is counted too.
    scrollPaddingEnd: HEADER + FOOTER,
  });
  // The heights are kept by place: a row that goes from a group to another
  // moves the headers between them, as many lines as before.
  useEffect(() => {
    rowVirtualizer.measure();
  }, [rowHeight, items, rowVirtualizer]);

  const scrollable = columns.slice(frozenCount);
  /** Every column is drawn, on screen or not, for the time of a measure. */
  const [fitting, setFitting] = useState(false);
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: scrollable.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => widths[frozenCount + index] ?? 180,
    paddingStart: gutter + frozenWidth,
    overscan: 4,
  });
  const widthsKey = widths.join(",");
  useEffect(() => {
    columnVirtualizer.measure();
  }, [widthsKey, frozenCount, columnVirtualizer]);

  const virtualRows = rowVirtualizer.getVirtualItems();
  const virtualColumns = columnVirtualizer.getVirtualItems();
  // The columns drawn among those that scroll, and the room before them:
  // the same for the header, each row and the footer.
  const scrolled = fitting
    ? scrollable.map((_, index) => index + frozenCount)
    : virtualColumns.map((item) => item.index + frozenCount);
  const padStart = fitting
    ? 0
    : (virtualColumns[0]?.start ?? gutter + frozenWidth) - gutter - frozenWidth;
  // Comments on the rows on screen, for the badge in the row header. A
  // client's rows carry comments too: they are kept in TableurDB.
  const shownIds = virtualRows.flatMap((virtual) => {
    const item = items[virtual.index];
    const row = item?.type === "row" ? rows.rowAt(item.index) : undefined;
    return row ? [row.id] : [];
  });
  const commentCounts = useQuery({
    ...api.rows.commentCounts.queryOptions({
      tableId: table.table.id,
      rowIds: shownIds.length > 0 ? shownIds.slice(0, 500) : [EMPTY_ROW_ID],
    }),
    enabled: shownIds.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const counts: Readonly<Record<string, number>> =
    commentCounts.data?.counts ?? {};
  // Of these, the open threads of each cell: a corner of it says so.
  const commentedCells = commentCounts.data?.cells;
  const commentsAt = (rowId: string, column: string) =>
    ownValue(ownValue(commentedCells, rowId), column) ?? 0;
  // And the changes proposed to them that wait (ADR 0237), for the same
  // place: asked with the comments, in one request.
  const proposalCounts = useQuery({
    ...api.rows.proposalCounts.queryOptions({
      tableId: table.table.id,
      rowIds: shownIds.length > 0 ? shownIds.slice(0, 500) : [EMPTY_ROW_ID],
    }),
    enabled: shownIds.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const waiting = proposalCounts.data?.counts;
  // The rows on screen, by their place in the view, are read.
  const places = virtualRows.flatMap((virtual) => {
    const item = items[virtual.index];
    return item?.type === "row" ? [item.index] : [];
  });
  const lastIndex = virtualRows[virtualRows.length - 1]?.index ?? 0;
  const endInView = lastIndex >= items.length - 1 - (canAdd ? 1 : 0);
  const moreToRead =
    grouped && !placed && readSoFar.length < rows.total && endInView;
  useRowsInView(rows.ensure, places, moreToRead ? readSoFar.length : undefined);

  const visibleRowIndexes = useMemo(
    () => items.flatMap((item) => (item.type === "row" ? [item.index] : [])),
    [items],
  );
  const rowAtPosition = (position: number): RowItem | undefined => {
    const index = visibleRowIndexes[position];
    return index === undefined ? undefined : rows.rowAt(index);
  };
  const positionOfRow = (index: number) => positionOf(visibleRowIndexes, index);
  // Before any key or press, the selection is on the rows it was made on.
  useLayoutEffect(() => {
    selection.follow({
      count: rows.totalEstimated ? undefined : visibleRowIndexes.length,
      rowIdAt: (position) => {
        const index = visibleRowIndexes[position];
        return index === undefined ? undefined : rows.rowAt(index)?.id;
      },
      placesOf: (rowIds) => {
        const places = rows.indexesOf(rowIds);
        for (const [rowId, index] of places) {
          const place = positionOf(visibleRowIndexes, index);
          if (place < 0) places.delete(rowId);
          else places.set(rowId, place);
        }
        return places;
      },
      columns: columns.map(({ name }) => name),
    });
  }, [selection, rows, visibleRowIndexes, columns]);
  const moveRow = onMoveRows
    ? (rowId: string, place: RowPlace) => void onMoveRows([rowId], place)
    : undefined;
  /**
   * Reads the rows shown from one place to another, folded ones aside; says
   * no where others came to these places meanwhile.
   */
  const waitForPositions = async (from: number, to: number) => {
    const first = visibleRowIndexes[from];
    const last = visibleRowIndexes[Math.min(to, visibleRowIndexes.length - 1)];
    if (first === undefined || last === undefined) return true;
    const asked = selection.rowsAt(from, to);
    return (await rows.waitFor(first, last)) && selection.stillAt(asked);
  };
  const ticks = useTickedRows({
    rows,
    rowAt: rowAtPosition,
    positionOfRow,
    waitFor: waitForPositions,
  });
  const tickedIds = () => ticks.held.map((row) => row.id);

  /** Makes a cell active, if the row is still there and none is chosen. */
  const choose = (index: number, { rowId, column }: FoundRow): boolean => {
    const r = positionOfRow(index);
    const c =
      column === undefined
        ? 0
        : columns.findIndex((candidate) => candidate.name === column);
    if (r < 0 || c < 0 || selection.getState().active) return false;
    if (rows.rowAt(index)?.id !== rowId) return false;
    selection.update({ active: { r, c }, anchor: null });
    return true;
  };

  // Each view keeps its place and the cell the keyboard was on, while they
  // hold the same row: another view drawn here starts from its own.
  const { noteCell } = useKeptPlace({
    at: props.viewId
      ? {
          view: props.viewId,
          reading: rows.reading,
          cleared: props.searchCourse?.cleared,
        }
      : undefined,
    scroller,
    topLine: () =>
      rowFrom(
        items,
        rowVirtualizer.getVirtualItemForOffset(scroller.current?.scrollTop ?? 0)
          ?.index ?? 0,
      ),
    goTo: (row) => {
      if (rows.loading) return false;
      if (row > 0) {
        rowVirtualizer.scrollToIndex(lineOfRow(items, row), { align: "start" });
      } else rowVirtualizer.scrollToOffset(0);
      return true;
    },
    onBack: (place, sameView, found) => {
      const cell = place?.cell;
      // A cell stays on its row as the view reads others. Among the rows a
      // search finds, and after them, one starts anew.
      const course = props.searchCourse;
      const searched =
        course !== undefined &&
        (course.searched.length > 0 || course.cleared !== undefined);
      if (cell || !sameView || searched) {
        selection.update({ active: null, anchor: null });
      }
      const chooseBefore = () => {
        if (cell) void chooseOnceRead(cell.line, cell, { rows, choose });
      };
      if (!found) {
        chooseBefore();
        return;
      }
      void goToFoundRow(found, {
        node: scroller.current,
        rows,
        show: (index) => {
          if (positionOfRow(index) < 0) return false;
          rowVirtualizer.scrollToIndex(lineOfRow(items, index), {
            align: "center",
          });
          return true;
        },
        choose,
      }).then((there) => {
        if (!there) chooseBefore();
      });
    },
  });
  useOpenRowInView(
    rows.indexOfRow,
    (place) => {
      rowVirtualizer.scrollToIndex(lineOfRow(items, place), { align: "auto" });
    },
    (place) => unfoldOver(items, place, collapsed),
  );

  // Presence and the screen reader's active cell follow the selection
  // without re-rendering the grid.
  const { onActiveCell } = props;
  const announced = useRef("");
  useEffect(() => {
    const sync = () => {
      const { active } = selection.getState();
      const row = active ? rowAtPosition(active.r) : undefined;
      const column = active ? columns[active.c] : undefined;
      const key = `${row?.id ?? ""}:${column?.name ?? ""}`;
      if (key !== announced.current) {
        announced.current = key;
        onActiveCell(row?.id, column?.name);
      }
      const line = active ? visibleRowIndexes[active.r] : undefined;
      noteCell(
        row && column && line !== undefined
          ? { line, rowId: row.id, column: column.name }
          : undefined,
      );
      const grid = scroller.current;
      if (!grid) return;
      // A cell whose row or field went is named no more.
      if (active && active.r < visibleRowIndexes.length && column) {
        grid.setAttribute(
          "aria-activedescendant",
          cellId(gridId, active.r, active.c),
        );
      } else {
        grid.removeAttribute("aria-activedescendant");
      }
    };
    sync();
    // A cell that goes with its row is told of above, once the grid is drawn
    // with its rows: until then its place is among those it drew before.
    let choice = selection.getChoice();
    return selection.subscribe(() => {
      if (selection.getChoice() === choice) return;
      choice = selection.getChoice();
      sync();
    });
  });

  const heldEdit = useHeldEdit({
    selection,
    columns,
    rows,
    items,
    positionOfRow,
    rowVirtualizer,
    scroller,
  });
  const reorderField = useFieldMove({
    columns,
    frozenCount,
    columnVirtualizer,
    onReorder: props.onReorder,
  });
  const {
    selectedRows,
    selectedCount,
    readSelected,
    rowsToReplace,
    selectedCells,
    replaceCells,
    clearRange,
    fillDown,
    applyFill,
    continueSeries,
    seriesRoom,
    copyRange,
    dropFiles,
    newOptions,
    answerNewOptions,
  } = useRangeEdits({
    selection,
    grid: scroller,
    rows,
    columns,
    rowCount: visibleRowIndexes.length,
    rowAt: rowAtPosition,
    waitFor: waitForPositions,
    canEdit: props.canEdit,
    canInsert: !grouped && canAdd,
    onPasteCells: props.onPasteCells,
  });

  // The ticked rows' field is being changed, in its dialog.
  const [changing, setChanging] = useState(false);
  // A button is being pressed on the ticked rows, in its dialog.
  const [pressing, setPressing] = useState(false);
  const buttons = pressableButtons(columns, table.role);
  // The selection whose series goes on, as it was asked, and how far it can.
  const [series, setSeries] = useState<{ of: Chosen; room: number } | null>(
    null,
  );
  // The cells selected as the replacement was asked for, while it is open.
  const [replacing, setReplacing] = useState<{
    selected: ReturnType<typeof selectedCells>;
  } | null>(null);
  const openReplace =
    props.canEdit && columns.some(isReplaceable)
      ? () => setReplacing({ selected: selectedCells() })
      : undefined;
  useScreenActions(
    openReplace
      ? [
          {
            id: "table.replace",
            label: t`Find and replace`,
            icon: Replace,
            shortcut: "replace",
            run: openReplace,
          },
        ]
      : [],
  );

  const scrollTo = useCallback(
    (cell: Cell) => {
      const index = visibleRowIndexes[cell.r];
      const itemIndex = items.findIndex(
        (item) => item.type === "row" && item.index === index,
      );
      if (itemIndex >= 0)
        rowVirtualizer.scrollToIndex(itemIndex, { align: "auto" });
      if (cell.c >= frozenCount)
        columnVirtualizer.scrollToIndex(cell.c - frozenCount, {
          align: "auto",
        });
    },
    [visibleRowIndexes, items, rowVirtualizer, columnVirtualizer, frozenCount],
  );

  /** The keyboard goes back to the sheet once a dialog of its own closed. */
  const backToGrid = () => {
    requestAnimationFrame(() => {
      scroller.current?.focus({ preventScroll: true });
    });
  };
  const closeReplace = () => {
    setReplacing(null);
    backToGrid();
  };
  const closeChanging = () => {
    setChanging(false);
    backToGrid();
  };
  const closePressing = () => {
    setPressing(false);
    backToGrid();
  };

  const addLine = useRef<HTMLButtonElement>(null);
  /** The width of what each of these columns holds on screen, by its name. */
  const fits = (asked: readonly CatalogColumn[]): Record<string, number> => {
    const names = asked.map((column) => column.name);
    const cells = scroller.current && cellWidths(scroller.current, names);
    return Object.fromEntries(
      asked.map((column) => [
        column.name,
        fittedWidth(measureLabel(column.label), cells?.get(column.name) ?? []),
      ]),
    );
  };
  // The columns off screen are not drawn, so not measured: all are drawn,
  // then no longer, before anything of it is painted.
  const fitAll = () => {
    flushSync(() => setFitting(true));
    const fitted = Object.entries(fits(columns)).filter(
      ([name, width]) =>
        width !== widths[columns.findIndex((column) => column.name === name)],
    );
    flushSync(() => setFitting(false));
    if (fitted.length > 0) props.onResize(Object.fromEntries(fitted));
  };
  const { openFieldMenu, menuClosed, askedWidth, askWidth, widthClosed } =
    useCellMenus({ scroller, scrollTo });
  const { startEdit, endEdit, onKeyDown } = useGridKeys({
    selection,
    columns,
    rowCount: visibleRowIndexes.length,
    rowAt: rowAtPosition,
    scroller,
    scrollTo,
    canEdit: props.canEdit,
    goToAddLine: canAdd
      ? () => {
          rowVirtualizer.scrollToIndex(items.length - 1, { align: "auto" });
          addLine.current?.focus({ preventScroll: true });
        }
      : undefined,
    clearRange,
    fillDown,
    openFieldMenu,
    openReplace,
  });
  const { goToAdded, holdKey } = useAddedRow({
    selection,
    columns,
    rows,
    visibleRowIndexes,
    scroller,
    addLine,
    scrollTo,
    startEdit,
  });
  const pointer = useCellPointer({ selection, scroller, applyFill });

  const presenceByCell = useMemo(() => {
    const map = new Map<string, Presence>();
    for (const peer of props.presence) {
      if (typeof peer.rowId === "string" && peer.column)
        map.set(`${peer.rowId}:${peer.column}`, peer);
    }
    return map;
  }, [props.presence]);

  const cellLayout: CellLayout = {
    selection,
    grid: gridId,
    columns,
    widths,
    offsets,
    frozenCount,
    scrolled,
    padStart,
    height: rowHeight,
    wrap: props.rowHeight !== "short",
    canEdit: props.canEdit,
    peerAt: (rowId, column) => presenceByCell.get(`${rowId}:${column}`),
    commentsAt,
    onPointerDown: pointer.onPointerDown,
    onPointerEnter: pointer.onPointerEnter,
    onValueClick: pointer.onValueClick,
    onFiles: props.canEdit ? dropFiles : undefined,
    onEdit: startEdit,
    onEditDone: endEdit,
    onFillStart: () => {
      const range = selection.getRange();
      if (range) selection.update({ fillTo: range.r2 });
    },
  };

  const rowKey = useMemo(
    () => rowKeys(rows.loadedRows(), rows.indexOfRow),
    [rows],
  );
  /** One row of the table, at its place in the view. */
  function drawRow(
    index: number,
    position: number,
    row: RowItem | undefined,
    line: { top: number; height: number; width: number },
  ) {
    const key = row ? rowKey(row, index) : `r-${index}`;
    // Of a row read twice, one line is edited: a second editor would take the
    // keyboard, and the first save what it had of a word.
    const edits = isAgain(key, index) ? undefined : row?.id;
    const editedColumn =
      edits !== undefined && edits === editedRowId
        ? columns.findIndex(
            (column) => column.name === selection.getState().editing?.column,
          )
        : -1;
    return (
      <GridDataRow
        key={key}
        selection={selection}
        row={row}
        index={index}
        position={position}
        line={line}
        rowHeight={rowHeight}
        gutter={gutter}
        frozenCount={frozenCount}
        tint={row && props.tintOf ? props.tintOf(row) : undefined}
        open={row !== undefined && row.id === table.openRowId}
        checked={row ? ticks.has(row.id) : false}
        onCheck={(value, through) => {
          if (row) ticks.tick(row.id, position, value, through);
        }}
        comments={row ? (counts[row.id] ?? 0) : 0}
        proposals={row ? (ownValue(waiting, row.id) ?? 0) : 0}
        onOpen={() => {
          if (row) table.openRecord(row.id);
        }}
        onOpenProposals={() => {
          if (row) table.openRecord(row.id, { tab: "proposals" });
        }}
        slot={
          onMoveRows || regroup.canTake
            ? { list: GRID_LIST, index, seen: row && regroup.seenIn(row) }
            : undefined
        }
        beside={props.onMoveRows !== undefined}
        onPlace={grouped ? regroup.drop : moveRow}
      >
        <GridRowCells
          layout={cellLayout}
          row={row}
          position={position}
          edits={edits}
          editedColumn={editedColumn}
        />
      </GridDataRow>
    );
  }

  /**
   * The row being edited, when the lines drawn leave it out: scrolled away,
   * or moved past the rows read. Its editor stays open, and what is typed
   * still goes to it.
   */
  function heldRowLine() {
    if (editedRowId === undefined) return [];
    const index = rows.indexOfRow(editedRowId);
    const drawn = virtualRows.some((virtual) => {
      const item = items[virtual.index];
      return item?.type === "row" && item.index === index;
    });
    const held = drawn ? null : heldEdit(editedRowId);
    if (!held) return [];
    const position =
      index === undefined ? -1 : positionOf(visibleRowIndexes, index);
    return [
      drawRow(held.index, position, held.row, {
        top: held.top + HEADER,
        height: rowHeight,
        width: totalWidth,
      }),
    ];
  }

  /**
   * The rows the menu acts on: the ticked ones when it was opened on them,
   * else those under it, read or not.
   */
  const tickedUnder = () => {
    const under = selectedRows();
    return under.length > 0 &&
      under.length === selectedCount() &&
      under.every((row) => ticks.has(row.id))
      ? tickedIds()
      : undefined;
  };
  const onMenuRows = async (act: (rowIds: string[]) => Promise<void>) => {
    const rowIds =
      tickedUnder() ?? (await readSelected())?.map((row) => row.id);
    if (rowIds && rowIds.length > 0) await act(rowIds);
  };
  // Rows refused stay ticked, to try again.
  const duplicate = async (rowIds: string[]) => {
    ticks.set(await props.onDuplicateRows(rowIds), false);
  };
  const remove = async (rowIds: string[]) => {
    ticks.set(await props.onDeleteRows(rowIds), false);
  };
  const canChange =
    props.canEdit &&
    columns.some((column) =>
      takesOneValue(column, table.table.external !== null),
    );
  // Written, they stay ticked: another field may follow.
  const change = async (updates: CellUpdate[]) => {
    if (updates.length === 0) {
      toast.info(t`These rows hold this value already.`);
      return;
    }
    if (!(await table.updateCells(updates))) return;
    toast.success(
      plural(updates.length, { one: "# row changed", other: "# rows changed" }),
    );
  };

  if (rows.error) {
    return (
      <RowsError
        error={rows.error}
        onRetry={rows.refresh}
        tableId={table.table.external ? table.table.id : undefined}
      />
    );
  }
  if (rows.loading) {
    return <GridSkeleton />;
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {ticks.held.length > 0 ? (
        <CheckedRowsBar
          count={ticks.held.length}
          onDeselect={ticks.clear}
          onChange={canChange ? () => setChanging(true) : undefined}
          onPress={buttons.length > 0 ? () => setPressing(true) : undefined}
          onDuplicate={
            canAdd
              ? () => void actingOnTicked.guard(() => duplicate(tickedIds()))
              : undefined
          }
          onDelete={
            canDelete
              ? () => void actingOnTicked.guard(() => remove(tickedIds()))
              : undefined
          }
          busy={actingOnTicked.busy}
        />
      ) : null}
      <ContextMenu>
        <ContextMenuTrigger>
          <div
            ref={attach}
            role="grid"
            aria-label={t`Table rows`}
            aria-multiselectable
            // The header row, and the row header column of numbers.
            // The header row, the rows, and the summary row; the row
            // header, the fields, and the column that adds one.
            aria-rowcount={rows.total + 2}
            aria-colcount={columns.length + 1 + (props.canManage ? 1 : 0)}
            tabIndex={0}
            className="peer relative min-h-0 flex-1 overflow-auto outline-none select-none"
            // A control that takes the keyboard among the columns that
            // scroll is brought clear of those that stay, not under them.
            style={{ scrollPaddingLeft: gutter + frozenWidth }}
            onMouseDown={pointer.onMouseDown}
            onKeyDown={(event) => {
              if (!holdKey(event)) onKeyDown(event);
            }}
          >
            <div style={{ width: totalWidth, position: "relative" }}>
              <GridHeader
                columns={columns}
                widths={widths}
                offsets={offsets}
                gutter={gutter}
                frozenCount={frozenCount}
                virtualColumns={scrolled}
                padStart={padStart}
                width={totalWidth}
                canManage={props.canManage}
                tableKeepsValues={props.tableKeepsValues}
                allChecked={
                  ticks.held.length > 0 &&
                  ticks.held.length >= rows.loadedRows().length
                }
                loadedCount={rows.loadedRows().length}
                onToggleAll={(value) => {
                  if (value)
                    ticks.set(
                      rows.loadedRows().map((row) => row.id),
                      true,
                    );
                  else ticks.clear();
                }}
                onResize={props.onResize}
                onReorder={reorderField}
                fitOf={(column) => fits([column])[column.name] ?? 0}
                onFitAll={fitAll}
                onAskWidth={askWidth}
                onMenuClosed={menuClosed}
                onAddField={() => props.onAddField()}
                onEditField={props.onEditField}
                onAction={props.onHeaderAction}
              />
              {[
                ...virtualRows.map((virtual) => {
                  const item = items[virtual.index];
                  if (!item) return null;
                  const line = {
                    top: virtual.start + HEADER,
                    height: virtual.size,
                    width: totalWidth,
                  };
                  if (item.type === "group") {
                    // What a row added to the group holds: asked of the
                    // groups that hold rows, not of those that hold groups.
                    const known = canAdd ? regroup.valuesIn(item.values) : null;
                    return (
                      <GridGroupRow
                        key={`g-${item.key}`}
                        item={item}
                        title={groupWords.title(item)}
                        count={countOf(item)}
                        line={line}
                        columns={columns}
                        widths={widths}
                        offsets={offsets}
                        gutter={gutter}
                        frozenCount={frozenCount}
                        virtualColumns={scrolled}
                        padStart={padStart}
                        asked={props.groupFigures.asked}
                        values={props.groupFigures.values?.get(item.key)}
                        failed={props.groupFigures.failed}
                        folded={collapsed.has(item.key)}
                        onFold={() => collapsed.toggle(item.key)}
                        allFolded={allCollapsed}
                        onFoldAll={() =>
                          collapsed.only(allCollapsed ? [] : groupKeys)
                        }
                        onAdd={
                          known
                            ? () => {
                                // Folded, the group opens on the row added.
                                if (collapsed.has(item.key))
                                  collapsed.toggle(item.key);
                                void addingRow.guard(() =>
                                  goToAdded(() => props.onAddRow(known)),
                                );
                              }
                            : undefined
                        }
                        adding={addingRow.busy}
                        onTake={
                          regroup.canTake
                            ? (rowId, seen) =>
                                regroup.take(rowId, item.values, seen)
                            : undefined
                        }
                      />
                    );
                  }
                  if (item.type === "limit") {
                    return (
                      <GridLimitRow
                        key="group-limit"
                        line={line}
                        span={columns.length + 1}
                      />
                    );
                  }
                  if (item.type === "add") {
                    return (
                      <GridAddRow
                        key="add-row"
                        line={line}
                        span={columns.length + 1}
                        sheetWidth={sheetWidth}
                        gutter={gutter}
                        frozenCount={frozenCount}
                        adding={addingRow.busy}
                        onAdd={() =>
                          void addingRow.guard(() => goToAdded(props.onAddRow))
                        }
                        button={addLine}
                        onUp={() => {
                          const r = visibleRowIndexes.length - 1;
                          if (r >= 0) {
                            const c = selection.getState().active?.c ?? 0;
                            selection.update({
                              active: { r, c },
                              anchor: null,
                            });
                            scrollTo({ r, c });
                          }
                          scroller.current?.focus({ preventScroll: true });
                        }}
                      />
                    );
                  }
                  return drawRow(
                    item.index,
                    positionOfRow(item.index),
                    rows.rowAt(item.index),
                    line,
                  );
                }),
                ...heldRowLine(),
              ]}
              <div style={{ height: rowVirtualizer.getTotalSize() }} />
              <GridFooter
                columns={columns}
                widths={widths}
                offsets={offsets}
                gutter={gutter}
                frozenCount={frozenCount}
                virtualColumns={scrolled}
                padStart={padStart}
                width={totalWidth}
                trailingWidth={props.canManage ? ADD_FIELD_WIDTH : 0}
                total={rows.total}
                {...(rows.totalEstimated
                  ? {
                      estimated: {
                        onCount: () => {
                          rows.countExactly().catch((cause: unknown) => {
                            sayAndReport(cause, errorText);
                          });
                        },
                      },
                    }
                  : {})}
                aggregations={props.aggregations}
                values={props.aggregateValues}
                failed={props.aggregatesFailed}
                onAggregate={props.onAggregate}
              />
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent aria-label={t`Actions`}>
          <GridMenuItems
            selection={selection}
            rowAtPosition={rowAtPosition}
            columnAtPosition={(position) => columns[position]}
            commentsAt={commentsAt}
            canAdd={canAdd}
            canDelete={canDelete}
            onInsertBeside={
              onInsertBeside
                ? (place) => void goToAdded(() => onInsertBeside(place))
                : undefined
            }
            onMove={moveRow}
            seriesRoom={seriesRoom}
            onContinueSeries={
              props.canEdit
                ? (room) => {
                    const of = selection.held();
                    if (of) setSeries({ of, room });
                  }
                : undefined
            }
            onCopy={(how) => void copyRange(how)}
            onReplace={openReplace}
            count={tickedUnder()?.length ?? selectedCount()}
            onDuplicate={() => void onMenuRows(duplicate)}
            onSaveTemplate={props.onSaveTemplate}
            onDelete={() => void onMenuRows(remove)}
          />
        </ContextMenuContent>
      </ContextMenu>
      {/* The keyboard on the sheet before it is on a cell (Tab came in, or
          an edit was given up): the sheet is framed until an arrow takes
          its first cell. Drawn over it, where the frozen cells and the
          header would cover an outline of its own. */}
      <span
        aria-hidden
        data-testid="grid-focus"
        className="pointer-events-none absolute inset-0 z-mark hidden border-2 border-ring peer-[:focus-visible:not([aria-activedescendant])]:block"
      />
      {askedWidth ? (
        <NumberPrompt
          title={t`Width of ${{ name: askedWidth.label }}`}
          label={t`Width in pixels`}
          initial={
            widths[
              columns.findIndex((column) => column.name === askedWidth.name)
            ] ?? 180
          }
          min={COLUMN_WIDTH.min}
          max={COLUMN_WIDTH.max}
          onSubmit={(width) => props.onResize({ [askedWidth.name]: width })}
          onClose={widthClosed}
        />
      ) : null}
      {series ? (
        <NumberPrompt
          title={t`Continue the series`}
          label={t`Rows to fill below`}
          initial={1}
          min={1}
          max={series.room}
          onSubmit={(count) => void continueSeries(series.of, count)}
          onClose={() => {
            setSeries(null);
            backToGrid();
          }}
        />
      ) : null}
      {newOptions ? (
        <NewOptionsDialog
          asked={newOptions}
          onAnswer={(answer) => {
            answerNewOptions(answer);
            backToGrid();
          }}
        />
      ) : null}
      {replacing ? (
        <ReplaceDialog
          columns={columns}
          selected={replacing.selected}
          read={(selected) =>
            rowsToReplace(selected ? replacing.selected?.chosen : undefined)
          }
          onReplace={(updates, cells) => {
            closeReplace();
            void replaceCells(updates, cells);
          }}
          onClose={closeReplace}
        />
      ) : null}
      {changing ? (
        <ChangeFieldDialog
          columns={columns}
          rows={ticks.held}
          onChange={(updates) => {
            closeChanging();
            void change(updates);
          }}
          onClose={closeChanging}
        />
      ) : null}
      {pressing ? (
        <PressRowsDialog
          buttons={buttons}
          rows={ticks.held}
          onClose={closePressing}
        />
      ) : null}
      {props.emptyHint && rows.total === 0 ? (
        // Under the grid's lines, lined up with "Add a row"; outside the
        // grid itself, whose children are rows only.
        <div
          className="absolute right-4 max-w-md"
          style={{
            top: HEADER + (canAdd ? 34 : 0) + FOOTER + 24,
            left: gutter + 8,
          }}
        >
          {props.emptyHint}
        </div>
      ) : null}
      <SelectionLost selection={selection} />
      <SelectionSummaryBar
        selection={selection}
        columns={columns}
        rowAt={rowAtPosition}
      />
    </div>
  );
}
