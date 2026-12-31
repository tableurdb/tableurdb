import { cn, Tooltip } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useFolds } from "../../lib/kept-folds";
import { useKeptPlace } from "../../lib/kept-places";
import type { RowItem } from "../../lib/types";
import { drawnFields } from "./card-fields";
import { CellValueView } from "../fields/cell-value";
import { groupLevels } from "../grid/group-layout";
import { valuesForGroup } from "../grid/group-values";
import { formatClass } from "../table/cell-format";
import { useTellOrder } from "../table/drawn-order";
import { useTable } from "../table/table-context";
import { OPEN_LINE, useOpenRowInView } from "./open-row";
import {
  LIST_CEILING,
  listLines,
  parentColumn,
  parentColumns,
  placeInList,
  withAdded,
} from "./list-lines";
import { namedRow } from "./named-row";
import { type ComingRow, TitleForm, useComingRows } from "./title-form";
import {
  cardColumns,
  CardFieldsPicker,
  ColumnPicker,
  TitlePicker,
  titleField,
  useRowTitle,
  useTitleFormat,
  VIEW_BODY,
  ViewChoices,
  type ViewProps,
} from "./view-common";

const LINE_ESTIMATE = 44;
/** How far each level sits from the one above it. */
const INDENT = 20;
const startOf = (level: number) => 12 + (level - 1) * INDENT;
/** Where the next title is asked for, among the rows being added. */
const ASKED: ComingRow = { key: 0, title: "" };

/**
 * The rows one under another (ROADMAP #96): each under the row that a
 * link to the same table names, folded and unfolded by its arrow or from
 * the keyboard, as a tree is. Without such a link, a plain list.
 */
export function ListView(props: ViewProps) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const table = useTable();
  const titleName = props.config.titleColumn;
  const title = useRowTitle(titleName);
  const titleFormat = useTitleFormat(titleName);
  const parents = parentColumns(props.allColumns, table.table.id);
  const parent = parentColumn(props.config, parents);
  // What a row is under shows by where it is drawn.
  const exclude = parent ? [parent] : [];
  const fields = cardColumns(props.config, props.columns, exclude);
  const cardFields = props.config.cardFields;

  // A row is placed among all the others: the view reads its rows, page
  // after page, up to the ceiling.
  const read = Math.min(props.total, LIST_CEILING);
  const { ensure } = props;
  useEffect(() => {
    if (read > 0) ensure(0, read - 1);
  }, [ensure, read]);

  const folded = useFolds(props.placeOf?.view, parent ?? "");
  const lines = useMemo(
    () => listLines(props.rows, parent, folded),
    [props.rows, parent, folded],
  );

  // Rows are added by their titles, one after the other, under a row or
  // under none: where they go, the ones being saved and the next one's title.
  const { coming, addTitle } = useComingRows(props.readsEnd);
  const [adding, setAdding] = useState<Adding>({ open: false });
  const { drawn, placeOf } = useMemo(() => {
    const read = new Set(lines.map(({ row }) => row.id));
    const added = coming.filter(
      ({ rowId }) => rowId === undefined || !read.has(rowId),
    );
    return withAdded(
      lines,
      adding.open ? [...added, { ...ASKED, under: adding.under }] : added,
    );
  }, [lines, coming, adding]);
  const askedAt = drawn.findIndex(
    (item) => "added" in item && item.added.key === ASKED.key,
  );
  const asked = askedAt < 0 ? null : askedAt;
  // Its row folded away or gone, the title is asked for no more: it would
  // take the keyboard as that row comes back.
  if (adding.open && asked === null) setAdding({ open: false });

  const listId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  // A line keeps its height with its row: by its place, the lines under one
  // folded took the heights of those gone, and lay over one another.
  const lineKey = useCallback(
    (at: number) => {
      const item = drawn[at];
      if (!item) return at;
      if ("added" in item) return `added ${String(item.added.key)}`;
      return lines[item.line]?.row.id ?? at;
    },
    [lines, drawn],
  );
  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written; its manual memoization stays.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: drawn.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_ESTIMATE,
    getItemKey: lineKey,
    overscan: 12,
    // What is being typed stays there, however far the list is scrolled.
    rangeExtractor: (range) => {
      const inView = defaultRangeExtractor(range);
      return asked === null || inView.includes(asked)
        ? inView
        : [...inView, asked].sort((a, b) => a - b);
    },
  });
  // The title asked for is seen, under the rows added before it.
  useEffect(() => {
    if (asked !== null) virtualizer.scrollToIndex(asked, { align: "auto" });
  }, [asked, virtualizer]);
  // Asked for under another row, what is typed already goes there with it.
  const titleAsked = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (adding.open) titleAsked.current?.querySelector("input")?.focus();
  }, [adding]);

  useKeptPlace({
    at: props.placeOf,
    scroller: scrollRef,
    topLine: () =>
      virtualizer.getVirtualItemForOffset(scrollRef.current?.scrollTop ?? 0)
        ?.index ?? 0,
    goTo: (line) => {
      // Its rows come page after page, each placed among those read.
      if (line >= lines.length && props.rows.length < read) return false;
      if (line > 0) virtualizer.scrollToIndex(line, { align: "start" });
      else virtualizer.scrollToOffset(0);
      return true;
    },
  });

  const order = useMemo(
    () => ({ rows: lines.map(({ row }) => row.id) }),
    [lines],
  );
  useTellOrder(props.onOrder, order);
  useOpenRowInView(props.indexOfRow, (_place, rowId) => {
    const line = lines.findIndex(({ row }) => row.id === rowId);
    if (line >= 0) virtualizer.scrollToIndex(placeOf(line), { align: "auto" });
  });

  // One line takes the Tab key; the arrows move from it, as in a tree.
  const [active, setActive] = useState(0);
  const at = Math.min(active, Math.max(0, lines.length - 1));
  const focusNext = useRef(false);
  useEffect(() => {
    if (!focusNext.current) return;
    const line = scrollRef.current?.querySelector<HTMLElement>(
      `[data-line="${String(at)}"]`,
    );
    // A line far from here is drawn once the scroll has reached it.
    if (!line) return;
    focusNext.current = false;
    line.focus();
  });
  const go = (index: number) => {
    const next = Math.max(0, Math.min(lines.length - 1, index));
    focusNext.current = true;
    virtualizer.scrollToIndex(placeOf(next));
    setActive(next);
  };

  // A row under another holds it in the link the list nests by.
  const levels = groupLevels(
    parent ? [{ column: parent }] : [],
    props.allColumns,
  );
  const valuesUnder = (row: RowItem) =>
    valuesForGroup(
      [[{ id: row.id, label: title(row) }]],
      levels,
      props.allColumns,
    );
  const takesUnder =
    props.canAdd &&
    parent !== undefined &&
    valuesForGroup([[]], levels, props.allColumns) !== null;
  const titleOf = titleField(table.table.columns, titleName);
  const addButton = useRef<HTMLButtonElement>(null);
  const known = (row: RowItem | undefined) => (row && valuesUnder(row)) ?? {};
  function addEmpty(row: RowItem | undefined) {
    void props.onCreate(known(row)).then((id) => id && table.openRecord(id));
  }
  /** Asks for the title of a row under another, or under none. */
  function addUnder(row: RowItem | undefined) {
    // What is added there is seen.
    if (row && folded.has(row.id)) folded.toggle(row.id);
    if (namedRow(props, titleOf, known(row))) {
      setAdding({ open: true, under: row?.id });
    } else {
      addEmpty(row);
    }
  }
  const above = lines.findIndex(({ row }) => row.id === adding.under);
  const named = namedRow(props, titleOf, known(lines[above]?.row));

  function onKeyDown(event: KeyboardEvent, index: number) {
    const line = lines[index];
    if (!line || event.target !== event.currentTarget) return;
    switch (event.key) {
      case "ArrowDown":
        go(index + 1);
        break;
      case "ArrowUp":
        go(index - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(lines.length - 1);
        break;
      case "ArrowRight":
        // Unfolds; on a row already unfolded, goes to its first row.
        if (line.children === 0) return;
        if (line.folded) folded.toggle(line.row.id);
        else go(index + 1);
        break;
      case "ArrowLeft": {
        // Folds; on a row with nothing to fold, goes to the row above it.
        if (line.children > 0 && !line.folded) {
          folded.toggle(line.row.id);
          break;
        }
        let above = index - 1;
        while (above >= 0 && (lines[above]?.level ?? 0) >= line.level) {
          above -= 1;
        }
        if (above < 0) return;
        go(above);
        break;
      }
      case "Enter":
      case " ":
        table.openRecord(line.row.id);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-4 border-b border-border px-4 py-1.5">
        <ViewChoices>
          {parents.length > 0 ? (
            <ColumnPicker
              label={t`Rows under`}
              value={parent}
              columns={parents}
              allowNone
              onChange={(value) => props.onPatch({ parentColumn: value ?? "" })}
            />
          ) : null}
          <TitlePicker
            label={t`Row title`}
            value={titleName}
            columns={props.columns}
            onPatch={props.onPatch}
          />
          <CardFieldsPicker
            columns={props.columns}
            exclude={exclude}
            value={cardFields}
            onChange={(next) => props.onPatch({ cardFields: next })}
          />
        </ViewChoices>
        <span className="text-xs text-muted-foreground">
          {props.total > LIST_CEILING
            ? t`The first ${{ shown: formatNumber(LIST_CEILING, locale) }} of ${{ total: formatNumber(props.total, locale) }} rows`
            : plural(props.total, { one: `# row`, other: `# rows` })}
        </span>
        <ViewChoices>
          {parents.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              {t`To nest rows under one another, add a link to a row of this table.`}
            </span>
          ) : null}
        </ViewChoices>
      </div>
      <div ref={scrollRef} className={cn(VIEW_BODY, "overflow-y-auto")}>
        <div
          role="tree"
          aria-label={t`Rows`}
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map((virtual) => {
            const item = drawn[virtual.index];
            if (!item) return null;
            const index = "line" in item ? item.line : undefined;
            const line = index === undefined ? undefined : lines[index];
            const tint = line ? props.tintOf?.(line.row) : undefined;
            return (
              <div
                key={virtual.key}
                // Where the row sits: the tree holds its rows through it.
                role="none"
                data-index={virtual.index}
                ref={virtualizer.measureElement}
                className="absolute top-0 left-0 w-full border-b border-border"
                style={{ transform: `translateY(${String(virtual.start)}px)` }}
              >
                {"added" in item ? (
                  virtual.index === asked && named ? (
                    <div
                      ref={titleAsked}
                      role="treeitem"
                      aria-level={item.level}
                      aria-selected={false}
                      className="py-2 pr-4"
                      style={{ paddingLeft: startOf(item.level) + 24 }}
                    >
                      <span className="sr-only">{t`New row`}</span>
                      <TitleForm
                        className="max-w-2xl max-md:flex-col md:items-center"
                        label={named.label}
                        under={adding.under}
                        add={(text) => addTitle(text, named, adding.under)}
                        onOpen={table.openRecord}
                        onOpenEmpty={() => addEmpty(lines[above]?.row)}
                        findPlace={async (rowId) =>
                          placeInList(await props.findPlace?.(rowId))
                        }
                        onClose={(back) => {
                          setAdding((now) => ({ ...now, open: false }));
                          if (!back) return;
                          if (above >= 0) go(above);
                          // Drawn again once this is closed.
                          else
                            requestAnimationFrame(() =>
                              addButton.current?.focus(),
                            );
                        }}
                      />
                    </div>
                  ) : (
                    <ComingLine title={item.added.title} level={item.level} />
                  )
                ) : null}
                {line && index !== undefined ? (
                  <div
                    role="treeitem"
                    aria-level={line.level}
                    // By what it says, and not by what its button does.
                    aria-labelledby={`${listId}${line.row.id}`}
                    aria-expanded={line.children > 0 ? !line.folded : undefined}
                    aria-selected={false}
                    data-line={index}
                    tabIndex={index === at ? 0 : -1}
                    className={cn(
                      "group/line relative flex cursor-pointer items-start gap-1 py-2 pr-4 hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                      tint && `row-tint-${tint}`,
                      table.openRowId === line.row.id && OPEN_LINE,
                    )}
                    aria-current={
                      table.openRowId === line.row.id ? "true" : undefined
                    }
                    style={{ paddingLeft: startOf(line.level) }}
                    onClick={() => {
                      setActive(index);
                      table.openRecord(line.row.id);
                    }}
                    onFocus={() => setActive(index)}
                    onKeyDown={(event) => onKeyDown(event, index)}
                  >
                    {/* The arrow is the pointer's way; the keyboard has
                        the arrow keys, and the row says whether it is
                        unfolded. */}
                    <span
                      aria-hidden
                      className={cn(
                        "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground",
                        line.children > 0 && "hover:bg-muted",
                      )}
                      onClick={
                        line.children > 0
                          ? (event) => {
                              event.stopPropagation();
                              folded.toggle(line.row.id);
                            }
                          : undefined
                      }
                    >
                      {line.children === 0 ? null : line.folded ? (
                        <ChevronRight className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </span>
                    <span
                      id={`${listId}${line.row.id}`}
                      className="flex min-w-0 flex-1 flex-col gap-0.5"
                    >
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span
                          className={cn(
                            "truncate text-sm font-medium",
                            titleFormat(line.row),
                          )}
                        >
                          {title(line.row)}
                        </span>
                        {line.folded ? (
                          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                            {plural(line.children, {
                              one: `# row under it`,
                              other: `# rows under it`,
                            })}
                          </span>
                        ) : null}
                      </span>
                      <LineFields row={line.row} columns={fields} />
                    </span>
                    {takesUnder ? (
                      <Tooltip content={t`Add a row under this one`}>
                        <button
                          type="button"
                          aria-label={t`Add a row under ${{ name: title(line.row) }}`}
                          // One stop a line: Tab goes on from the line to it.
                          tabIndex={index === at ? 0 : -1}
                          onClick={(event) => {
                            event.stopPropagation();
                            addUnder(line.row);
                          }}
                          className="-my-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 group-focus-within/line:opacity-100 group-hover/line:opacity-100 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:opacity-100"
                        >
                          <Plus className="h-4 w-4" aria-hidden />
                        </button>
                      </Tooltip>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        {/* After the tree, not in it: a tree holds its rows and nothing
            else. */}
        {props.canAdd && !(adding.open && adding.under === undefined) ? (
          <button
            ref={addButton}
            type="button"
            onClick={() => addUnder(undefined)}
            className="flex h-11 w-full items-center gap-2 border-b border-border px-4 text-sm text-muted-foreground hover:bg-muted"
          >
            <Plus className="h-4 w-4" aria-hidden />
            {t`Add a row`}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Where rows are being added: under a row, or under none. */
type Adding = { open: boolean; under?: string | undefined };

/** A row whose title is typed, until it is read in its place. */
function ComingLine({ title, level }: { title: string; level: number }) {
  return (
    <div
      role="treeitem"
      aria-level={level}
      aria-selected={false}
      className="truncate py-2 pr-4 text-sm font-medium text-muted-foreground"
      style={{ paddingLeft: startOf(level) + 24 }}
    >
      {title}
    </div>
  );
}

/** A row's chosen fields, on one line under its title: a name, a value. */
function LineFields({
  row,
  columns,
}: {
  row: RowItem;
  columns: ReturnType<typeof cardColumns>;
}) {
  const table = useTable();
  const shown = drawnFields(row, columns);
  if (shown.length === 0) return null;
  return (
    // A link stands on a line that opens its row: tall enough to be pointed at.
    <span className="flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 text-xs [&_a]:-my-1 [&_a]:py-1">
      {shown.map(({ column, value, error }) => (
        <span key={column.name} className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 text-muted-foreground">{column.label}</span>
          <span
            className={cn(
              "flex min-w-0",
              formatClass(table.formatOf?.(row, column.name)),
            )}
          >
            <CellValueView
              value={value}
              column={column}
              locale={table.locale}
              people={table.people}
              inColumn={false}
              oneLine
              unticked
              error={error}
            />
          </span>
        </span>
      ))}
    </span>
  );
}
