import { linksAbove, parentField } from "@tableurdb/core";
import { cn } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Plus } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { observeDown, useEndKeys } from "../../lib/scrolled-down";
import { useRowDrop } from "../../lib/drag";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useFolds } from "../../lib/kept-folds";
import { useKeptPlace } from "../../lib/kept-places";
import type { RowItem } from "../../lib/types";
import { cardColumns } from "./card-fields";
import { groupLevels } from "../grid/group-layout";
import { valuesForGroup } from "../grid/group-values";
import { rowKeys } from "../grid/row-keys";
import { useTellOrder } from "../table/drawn-order";
import { useTable } from "../table/table-context";
import { useKeyboardLeft } from "./keyboard-left";
import { ListLineView, nameAt } from "./list-line";
import { useOpenRowInView } from "./open-row";
import {
  LIST_CEILING,
  listLines,
  placeInList,
  rowsOver,
  withAdded,
} from "./list-lines";
import {
  type ListPlace,
  type ListWay,
  placeAtEnd,
  placeOnLine,
  rankOf,
  wayOfKeys,
  waysOf,
} from "./list-moves";
import { namedRow } from "./named-row";
import { type ComingRow, TitleForm, useComingRows } from "./title-form";
import { useListMoves } from "./use-list-moves";
import {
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
  const parents = linksAbove(props.allColumns, table.table.id);
  const parent = parentField(props.config, parents);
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

  const moves = useListMoves(
    props,
    parents.find(({ name }) => name === parent),
    title,
  );
  const { rows } = moves;
  const folded = useFolds(props.placeOf?.view, parent ?? "");
  const lines = useMemo(
    () => listLines(rows, parent, folded),
    [rows, parent, folded],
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
  // One line takes the Tab key; the arrows move from it, as in a tree. It is
  // held by its row, which may take another place, and by its place once that
  // row is drawn no more.
  const [active, setActive] = useState<{ rowId?: string; at: number }>({
    at: 0,
  });
  const heldAt = lines.findIndex(({ row }) => row.id === active.rowId);
  const at =
    heldAt >= 0 ? heldAt : Math.min(active.at, Math.max(0, lines.length - 1));
  // A row held by the pointer: its drag ends with the line it was taken from.
  const [carried, setCarried] = useState<string>();
  const carriedAt = lines.findIndex(({ row }) => row.id === carried);
  // The line the keyboard is on stays drawn too, wherever its row goes.
  const kept = [
    asked,
    carriedAt < 0 ? null : placeOf(carriedAt),
    lines.length > 0 ? placeOf(at) : null,
  ].filter((place) => place !== null);
  // Its row folded away or gone, the title is asked for no more: it would
  // take the keyboard as that row comes back. Nor is it once the list nests
  // by another link, or by none: the row would be written under it there.
  const elsewhere = adding.under !== undefined && adding.by !== parent;
  if (adding.open && (asked === null || elsewhere)) setAdding({ open: false });

  const listId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  // A line keeps its height with its row: by its place, the lines under one
  // folded took the heights of those gone, and lay over one another.
  const lineKey = useMemo(() => {
    const rowKey = rowKeys(
      lines.map(({ row }) => row),
      (rowId) => lines.findIndex(({ row }) => row.id === rowId),
    );
    return (at: number) => {
      const item = drawn[at];
      if (!item) return at;
      if ("added" in item) return `added ${String(item.added.key)}`;
      const row = lines[item.line]?.row;
      return row ? rowKey(row, item.line) : at;
    };
  }, [lines, drawn]);
  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written; its manual memoization stays.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: drawn.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_ESTIMATE,
    getItemKey: lineKey,
    observeElementOffset: observeDown,
    overscan: 12,
    // What is being typed, or carried, stays there however far the list is
    // scrolled.
    rangeExtractor: (range) =>
      [...new Set([...defaultRangeExtractor(range), ...kept])].sort(
        (a, b) => a - b,
      ),
  });
  useEndKeys(virtualizer);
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
  useOpenRowInView(
    // Its rows come page after page: until the last, one it is under may miss.
    props.rows.length < read ? undefined : props.indexOfRow,
    (_place, rowId) => {
      const line = lines.findIndex(({ row }) => row.id === rowId);
      if (line >= 0) {
        virtualizer.scrollToIndex(placeOf(line), { align: "auto" });
      }
    },
    (_place, rowId) => folded.show(rowsOver(rows, parent, rowId)),
  );

  // The row moved from the keyboard, until its move is saved and drawn, and
  // the line it was last followed to.
  const moving = useRef<string>(undefined);
  const followed = useRef<number>(undefined);
  const hold = (index: number) => {
    const rowId = lines[index]?.row.id;
    // Gone to another line meanwhile, the keyboard stays there.
    if (rowId !== moving.current) moving.current = undefined;
    if (rowId !== active.rowId || index !== active.at) {
      setActive({ ...(rowId === undefined ? {} : { rowId }), at: index });
    }
  };
  const addButton = useRef<HTMLButtonElement>(null);
  const lineAt = (index: number) =>
    scrollRef.current?.querySelector<HTMLElement>(
      `[data-line="${String(index)}"]`,
    );
  /** The row whose line the keyboard is to go to, once it is the one held. */
  const focusNext = useRef<string>(undefined);
  useEffect(() => {
    if (focusNext.current === undefined || focusNext.current !== active.rowId)
      return;
    const line = lineAt(at);
    // A line far from here is drawn once the scroll has reached it.
    if (!line) return;
    focusNext.current = undefined;
    line.focus();
  });
  const go = (index: number) => {
    const next = Math.max(0, Math.min(lines.length - 1, index));
    virtualizer.scrollToIndex(placeOf(next));
    // On the line held already, nothing is drawn again to wait for.
    const held = next === heldAt && lineAt(next);
    if (held) held.focus();
    else focusNext.current = lines[next]?.row.id;
    hold(next);
  };

  // A row changed on its line so that the view has it no more takes the
  // keyboard with it: the line that comes in its place has it next.
  const lineOf = (rowId: string) =>
    lines.findIndex(({ row }) => row.id === rowId);
  const leaves = useKeyboardLeft<{ rowId: string; near: readonly string[] }>({
    // Moved, it is followed: read again page by page, it may be in none.
    has: ({ rowId }) => rowId === moving.current || lineOf(rowId) >= 0,
    own: () => scrollRef.current,
    // Others may have left with it, or come before it.
    next: ({ near }) => {
      const beside = near.map(lineOf).find((line) => line >= 0);
      if (lines.length > 0) go(beside ?? at);
      else addButton.current?.focus();
    },
  });

  // It keeps the keyboard: its line is drawn elsewhere at once, and again
  // where the server has it.
  const [told, setTold] = useState("");
  useEffect(() => {
    const line = lines.findIndex(({ row }) => row.id === moving.current);
    if (line < 0) return;
    const on = document.activeElement;
    const own = scrollRef.current?.querySelector(
      `[data-line="${String(line)}"]`,
    );
    const dropped = !on || on === document.body;
    if (!dropped && !own?.contains(on)) return;
    // The rows are read again, page by page: still where it was followed to,
    // it is left out of sight when the person has scrolled away from it.
    const further = followed.current !== line;
    if (!further && !(dropped && own)) return;
    followed.current = line;
    const rowId = lines[line]?.row.id ?? "";
    // On one of its buttons, the keyboard stays there.
    focusNext.current = dropped || on === own ? rowId : undefined;
    if (further) virtualizer.scrollToIndex(placeOf(line), { align: "auto" });
    setActive({ rowId, at: line });
  }, [lines, placeOf, virtualizer]);

  /** The steps a row may take, each to where it leads. */
  const stepsOf = (row: RowItem) =>
    Object.entries(waysOf(moves.tree, row.id, moves.sides.places)).filter(
      ([, place]) => moves.goes(row, place),
    ) as Array<[ListWay, ListPlace]>;
  const wayLabel = (way: ListWay, row: RowItem, { under }: ListPlace) => {
    if (way === "up") return t`Move up`;
    if (way === "down") return t`Move down`;
    if (way === "in") {
      return t`Move under “${{ name: under ? moves.nameOf(under) : "" }}”`;
    }
    const holder = moves.tree.above(row.id);
    return t`Move out of “${{ name: holder ? title(holder) : "" }}”`;
  };
  function step(row: RowItem, way: ListWay) {
    const place = stepsOf(row).find(([one]) => one === way)?.[1];
    if (!place) return;
    // Under a folded row it would be out of sight.
    const { under } = place;
    if (under && folded.has(under.id)) folded.toggle(under.id);
    const name = title(row);
    const { nth, count } = rankOf(moves.tree, row.id, place);
    const said =
      way === "up" || way === "down"
        ? t`${{ name: name }}: ${{ nth: nth }} of ${{ count: count }}`
        : under
          ? t`${{ name: name }}: under “${{ holder: moves.nameOf(under) }}”`
          : t`${{ name: name }}: under no other row`;
    moving.current = row.id;
    followed.current = undefined;
    void moves.send(row.id, place).then((went) => {
      if (went) setTold(said);
      // Once what was read is drawn; another move may hold it since.
      requestAnimationFrame(() => {
        if (moving.current === row.id) moving.current = undefined;
      });
    });
  }
  /** Where a row held over a side of a line would go. */
  const placeAt = (
    rowId: string,
    line: (typeof lines)[number],
    side: Parameters<typeof placeOnLine>[3],
  ) => {
    const row = rows.find(({ id }) => id === rowId);
    const place = placeOnLine(
      moves.tree,
      rowId,
      { row: line.row, open: line.children > 0 && !line.folded },
      side,
      moves.sides.places,
    );
    return row && place && moves.goes(row, place) ? place : null;
  };
  function drop(
    rowId: string,
    line: (typeof lines)[number],
    side: Parameters<typeof placeOnLine>[3],
    seen: string | undefined,
  ) {
    const place = placeAt(rowId, line, side);
    if (!place || !moves.drop(rowId, place, seen)) return;
    const { under } = place;
    if (under && folded.has(under.id)) folded.toggle(under.id);
  }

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
  const known = (row: RowItem | undefined) => (row && valuesUnder(row)) ?? {};
  function addEmpty(row: RowItem | undefined) {
    void props.onCreate(known(row));
  }
  /** Asks for the title of a row under another, or under none. */
  function addUnder(row: RowItem | undefined) {
    // The title takes the keyboard, whatever is still being moved.
    moving.current = undefined;
    // What is added there is seen.
    if (row && folded.has(row.id)) folded.toggle(row.id);
    if (namedRow(props, titleOf, known(row))) {
      setAdding({ open: true, under: row?.id, by: parent });
    } else {
      addEmpty(row);
    }
  }
  const above = lines.findIndex(({ row }) => row.id === adding.under);
  const named = namedRow(props, titleOf, known(lines[above]?.row));

  function onKeyDown(event: KeyboardEvent, index: number) {
    const line = lines[index];
    const own = event.target === event.currentTarget;
    // A value keeps the keyboard once it is pressed: the line's keys go on
    // from there, but for those that press it.
    const onValue =
      event.target instanceof Element && event.target.closest("[data-value]");
    if (!line || (!own && !onValue)) return;
    const way = wayOfKeys(event);
    if (way) {
      event.preventDefault();
      step(line.row, way);
      return;
    }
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
        if (!own) return;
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
                      style={{ paddingLeft: nameAt(item.level) }}
                    >
                      <span className="sr-only">{t`New row`}</span>
                      <TitleForm
                        className="max-w-2xl max-md:flex-col md:items-center"
                        label={named.label}
                        under={adding.under}
                        add={(text, additions) =>
                          addTitle(text, named, additions, adding.under)
                        }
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
                  <ListLineView
                    id={`${listId}${line.row.id}`}
                    line={line}
                    index={index}
                    current={index === at}
                    name={title(line.row)}
                    nameClass={titleFormat(line.row)}
                    fields={fields}
                    mayChange={props.canEdit}
                    tint={tint}
                    moves={{
                      draggable: moves.movable(line.row),
                      seen: moves.seenIn(line.row.id),
                      sides: moves.sides,
                      carrying: carried !== undefined,
                      onCarry: setCarried,
                      takes: (rowId, side) =>
                        placeAt(rowId, line, side) !== null,
                      onDrop: (rowId, side, seen) =>
                        drop(rowId, line, side, seen),
                      ways: stepsOf(line.row).map(([way, place]) => ({
                        way,
                        label: wayLabel(way, line.row, place),
                      })),
                      onWay: (way) => step(line.row, way),
                    }}
                    onOpen={() => table.openRecord(line.row.id)}
                    onHold={() => hold(index)}
                    onChanging={() => {
                      hold(index);
                      const ids = lines.map(({ row }) => row.id);
                      leaves({
                        rowId: line.row.id,
                        // Those after it, then those it comes after.
                        near: [
                          ...ids.slice(index + 1),
                          ...ids.slice(0, index).toReversed(),
                        ],
                      });
                    }}
                    onToggle={() => folded.toggle(line.row.id)}
                    onAddUnder={
                      takesUnder ? () => addUnder(line.row) : undefined
                    }
                    onKeyDown={(event) => onKeyDown(event, index)}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
        {/* After the tree, not in it: a tree holds its rows and nothing
            else. */}
        <ListEnd
          enabled={moves.sides.nests || moves.sides.places}
          carrying={carried !== undefined}
          placeOf={(rowId) => {
            const row = rows.find(({ id }) => id === rowId);
            const place = placeAtEnd(moves.tree, rowId);
            return row && place && moves.goes(row, place) ? place : null;
          }}
          onDrop={moves.drop}
        >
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
        </ListEnd>
      </div>
      <p role="status" className="sr-only">
        {told}
      </p>
    </div>
  );
}

/** Under the list: a row dropped there goes last, and under no other. */
function ListEnd({
  enabled,
  carrying,
  placeOf,
  onDrop,
  children,
}: {
  enabled: boolean;
  /** Whether the pointer holds a row. */
  carrying: boolean;
  placeOf: (rowId: string) => ListPlace | null;
  onDrop: (rowId: string, place: ListPlace, seen: string | undefined) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  if (over && !carrying) setOver(false);
  const { dropProps } = useRowDrop(
    ref,
    (rowId, _from, { seen }) => {
      const place = placeOf(rowId);
      if (place) onDrop(rowId, place, seen);
    },
    {
      enabled,
      onOver: (at) =>
        setOver(Boolean(at?.carried && placeOf(at.carried.rowId))),
    },
  );
  return (
    <div
      ref={ref}
      {...dropProps}
      className={cn("min-h-11", over && "border-t-2 border-primary")}
    >
      {children}
    </div>
  );
}

/** Where rows are being added: under a row by a link, or under none. */
type Adding = {
  open: boolean;
  under?: string | undefined;
  by?: string | undefined;
};

/** A row whose title is typed, until it is read in its place. */
function ComingLine({ title, level }: { title: string; level: number }) {
  return (
    <div
      role="treeitem"
      aria-level={level}
      aria-selected={false}
      className="truncate py-2 pr-4 text-sm font-medium text-muted-foreground"
      style={{ paddingLeft: nameAt(level) }}
    >
      {title}
    </div>
  );
}
