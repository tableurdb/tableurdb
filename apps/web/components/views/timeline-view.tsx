import { canDateBy, endField, ownValue, startField } from "@tableurdb/core";
import { cn, Loading, SkeletonRows, Tooltip } from "@tableurdb/ui";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useRowDrop } from "../../lib/drag";
import { intlLocale } from "../../lib/format";
import { useWhen } from "../../lib/i18n";
import { useKeptPlace } from "../../lib/kept-places";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useWeekStart } from "../../lib/week";
import type { CatalogColumn, RowItem } from "../../lib/types";

import { type GridItem, lineOfRow } from "../grid/group-layout";
import { useGroupWords } from "../grid/group-words";
import { useRowsInView } from "../grid/rows-in-view";
import { useRegroup } from "../grid/use-regroup";
import { dayField, writtenDate } from "../table/field-roles";
import { cellLets } from "../table/cell-lets";
import type { HeldValue } from "../table/row-writes";
import { whenSaid } from "./calendar-hours";
import { cardColumns } from "./card-fields";
import { GroupHeader, GroupLimit, useGroupedItems } from "./grouped-items";
import { useTable, type CellValue } from "../table/table-context";
import { useOpenRowDays, useOpenRowInView } from "./open-row";
import { RowSays } from "./row-says";
import {
  barTarget,
  dayAcross,
  momentShown,
  shiftPeriod,
  timelinePeriod,
  timelineScale,
  type TimelineScale,
} from "./timeline-period";
import {
  BarBody,
  barPlace,
  FoldedDays,
  FoldGroups,
  HEADER,
  HeadLine,
  NameLine,
  NamesPane,
  ROW,
  TimelineArrows,
  TimelineAxis,
  TimelineScaleChoice,
  TimelineSteps,
  TodayLine,
  useBarWords,
  useLinesInSight,
  useTimelinePanes,
} from "./timeline-parts";
import {
  barDragValues,
  DRAG_THRESHOLD,
  carriedDays,
  draggedDays,
  type BarGrip,
} from "./timeline-drag";
import {
  foldedPlaces,
  type GroupLine,
  type Lane,
  laneAt,
} from "./timeline-groups";
import { LoadFailed } from "../shell/load-failed";
import { type PointerPlace, useEdgeScroll } from "./edge-scroll";
import { useToday } from "./use-clock";
import { useEarlierRows } from "./use-earlier-rows";
import { useFollowers } from "./use-followers";
import {
  UndatedButton,
  UndatedList,
  useUndatedRows,
  type UndatedRead,
} from "./undated-rows";
import { datesMayGo, datesOff } from "./undated-rows-model";
import {
  dayDate,
  daysOf,
  dayValue,
  onlyEnds,
  thisDay,
  type DayField,
} from "./view-days";
import {
  CardFieldsPicker,
  ColumnPicker,
  TitlePicker,
  useRowTitle,
  useTitleFormat,
  VIEW_BODY,
  ViewChoices,
  type ViewProps,
  ViewSetupPrompt,
} from "./view-common";
import { useLingui } from "@lingui/react/macro";
import {
  arrowLines,
  arrowsBetween,
  barSpan,
  dependencyColumn,
  dependencyColumns,
  endsLater,
  predecessorsOf,
} from "./timeline-links";

/** The width of a bar's edge that takes one of its dates, in pixels. */
const GRIP = 6;
const NO_LEVELS: never[] = [];

/** A date field a bar is drawn from, as a drag writes it. */
type BarField = DayField;

export function TimelineView(
  props: ViewProps & {
    /** The period's rows are being read: none is drawn, nor said missing. */
    loading: boolean;
    /** A month inside the period shown. */
    focus: Date;
    onFocus: (focus: Date) => void;
    /** What reads the rows no bar stands for. */
    undated: UndatedRead;
  },
) {
  const { t } = useLingui();
  const table = useTable();
  const undated = useUndatedRows(props.undated);
  // A bar carried over the list beside is not on the axis any more.
  const listRef = useRef<HTMLElement>(null);
  const [overList, setOverList] = useState(false);
  const narrow = useNarrowScreen();
  const dated = props.allColumns.filter(canDateBy);
  // The rows each row comes after, by a link the view chose (ROADMAP 10).
  const links = dependencyColumns(props.allColumns, table.table.id);
  const dependency = dependencyColumn(props.config, links);
  const startColumn = startField(props.config, props.allColumns);
  const endColumn = endField(props.config, props.allColumns);
  const view = props.config;
  const filtered =
    view.filtersDisabled !== true && (view.filter?.conditions.length ?? 0) > 0;
  const scale = timelineScale(props.config.timelineScale);
  const period = timelinePeriod(props.focus, scale, useWeekStart());
  // The moment "Today" asked for: its axis then opens on today, wherever one
  // had left it.
  const [todayAsked, setTodayAsked] = useState<Date>();
  useOpenRowDays(
    period,
    (row) =>
      startColumn
        ? daysOf(row, dayField(startColumn), endColumn && dayField(endColumn))
        : null,
    (day) => props.onFocus(dayDate(day)),
  );
  const moves = barMoves(props.canEdit, startColumn, endColumn, table.states);
  const offerFollowers = useFollowers({
    dependency,
    start: startColumn && dayField(startColumn),
    end: endColumn && dayField(endColumn),
    movable: moves.of,
    title: useRowTitle(props.config.titleColumn),
  });
  // Same setup prompt as the calendar and the kanban: the reason, and a
  // way to add the field when the person may change the schema.
  if (!startColumn) {
    return props.allColumns.some(
      (column) => column.kind === "date" || column.kind === "datetime",
    ) ? (
      <ViewSetupPrompt
        title={t`A field kept in TableurDB cannot place the rows of a live client table on a timeline.`}
        description={t`A timeline needs a date field that the client's database holds.`}
      />
    ) : (
      <ViewSetupPrompt
        title={t`Add a date field to show the timeline.`}
        onAddField={
          props.onOpenFieldEditor && (() => props.onOpenFieldEditor?.("date"))
        }
      />
    );
  }
  const step = (direction: -1 | 1) =>
    props.onFocus(shiftPeriod(props.focus, scale, direction));
  const changeScale = (to: TimelineScale) => {
    props.onFocus(momentShown(period, props.focus, thisDay()));
    props.onPatch({ timelineScale: to });
  };
  // A row without a date takes the day it is dropped on, as its start.
  const written = props.canEdit ? writtenDate(startColumn) : undefined;
  const datable = (row: RowItem) =>
    written !== undefined && cellLets(row, startColumn, table.states);
  function place(rowId: string, day: string, joins?: Joins) {
    const row = undated.rows.find((item) => item.id === rowId);
    if (!row || !written || !datable(row)) return;
    void undated
      .place(row, {
        ...joins?.(row),
        [written.name]: dayValue(day, written, null),
      })
      .then(() => offerFollowers(row.id));
  }
  const offDays = (row: RowItem) =>
    written
      ? datesOff(row, [startColumn, endColumn], (date) =>
          cellLets(row, date, table.states),
        )
      : null;
  const empty = !props.loading && props.total === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-1.5 max-md:gap-2 max-md:px-3">
        <TimelineSteps
          period={period}
          scale={scale}
          onStep={step}
          onToday={() => {
            const today = thisDay();
            setTodayAsked(today);
            props.onFocus(today);
          }}
        />
        <ViewChoices>
          <ColumnPicker
            label={t`Start`}
            value={startColumn.name}
            columns={dated}
            onChange={(value) => props.onPatch({ startColumn: value })}
          />
          <ColumnPicker
            label={t`End`}
            value={endColumn?.name}
            columns={dated}
            allowNone
            onChange={(value) => props.onPatch({ endColumn: value })}
          />
          {links.length > 0 ? (
            <ColumnPicker
              label={t`Comes after`}
              value={dependency}
              columns={links}
              allowNone
              onChange={(value) => props.onPatch({ dependencyColumn: value })}
            />
          ) : null}
          <TitlePicker
            label={t`Row title`}
            value={props.config.titleColumn}
            columns={props.columns}
            onPatch={props.onPatch}
          />
          <CardFieldsPicker
            columns={props.columns}
            exclude={toldByBar(props.config, [startColumn, endColumn])}
            value={props.config.cardFields}
            onChange={(next) => props.onPatch({ cardFields: next })}
            pointedAt
          />
          <TimelineScaleChoice scale={scale} onScale={changeScale} />
        </ViewChoices>
        <div className="ml-auto">
          <UndatedButton undated={undated} />
        </div>
      </div>
      {undated.error && !undated.open ? (
        <div className="border-b border-border px-4 py-2">
          <LoadFailed error={undated.error} part />
        </div>
      ) : null}
      <div className={cn(VIEW_BODY, "flex")}>
        {/* A phone has room for the axis or for the list, not for both. */}
        {narrow && undated.open ? null : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {props.loading ? (
              <Loading className="flex-1 overflow-hidden p-3">
                <SkeletonRows rows={8} columns={4} />
              </Loading>
            ) : null}
            {empty ? (
              <p className="p-6 text-sm text-muted-foreground">
                {table.search.trim() !== "" || filtered
                  ? t`No row matches this view's filters or search.`
                  : t`No rows in this period.`}
              </p>
            ) : null}
            {/* An axis without a bar still takes the rows that have no date. */}
            {!props.loading && (!empty || (undated.open && written)) ? (
              <TimelineLines
                {...props}
                startColumn={startColumn}
                endColumn={endColumn}
                dependency={dependency}
                scale={scale}
                period={period}
                toToday={props.focus === todayAsked}
                onPlace={undated.open && written ? place : undefined}
                moves={moves}
                onLater={(rowId) => void offerFollowers(rowId)}
                beside={{
                  takes: offDays,
                  holds: ({ x, y }) => {
                    const list = listRef.current?.getBoundingClientRect();
                    return (
                      list !== undefined &&
                      x >= list.left &&
                      x <= list.right &&
                      y >= list.top &&
                      y <= list.bottom
                    );
                  },
                  onOver: setOverList,
                  onTake: undated.takeOff,
                }}
              />
            ) : null}
          </div>
        )}
        {undated.open ? (
          <UndatedList
            undated={undated}
            titleColumn={props.config.titleColumn}
            movable={datable}
            tintOf={props.tintOf}
            // A bar is carried by the axis's own drag, which says it is here.
            off={{
              ref: listRef,
              lit: overList,
              offered:
                written !== undefined && datesMayGo([startColumn, endColumn]),
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

/** The dates a bar writes as it is carried, and the rows whose bar may be. */
function barMoves(
  canEdit: boolean,
  startColumn: CatalogColumn | undefined,
  endColumn: CatalogColumn | undefined,
  states: ReturnType<typeof useTable>["states"],
) {
  const start = canEdit ? writtenDate(startColumn) : undefined;
  // Its edges move when its end is another field than its start.
  const end =
    start && endColumn?.name !== start.name
      ? writtenDate(endColumn)
      : undefined;
  const dates = [startColumn, end ? endColumn : undefined].filter(
    (date) => date !== undefined,
  );
  return {
    dates,
    /**
     * None where the reader may not change every date it would, nor for a row
     * that only ends where its end does not move.
     */
    of: (row: RowItem) =>
      start &&
      dates.every((date) => cellLets(row, date, states)) &&
      (end || !onlyEnds(row, start, endColumn && dayField(endColumn)))
        ? { start, end }
        : undefined,
  };
}

/** The fields a bar tells by its name, its place or its group's header. */
function toldByBar(
  config: ViewProps["config"],
  dates: readonly (CatalogColumn | undefined)[],
): string[] {
  const groups = (config.groupBy ?? []).map(({ column }) => column);
  return [
    ...dates.flatMap((column) => (column ? [column.name] : [])),
    ...(config.titleColumn ? [config.titleColumn] : []),
    ...groups,
  ];
}

/** Where a bar leaves its days: the list beside, while it is open. */
type Beside = {
  /** What it writes to leave them; null for one that stays. */
  takes: (row: RowItem) => Record<string, null> | null;
  /** Whether a pointer is over the list. */
  holds: (at: PointerPlace) => boolean;
  onOver: (over: boolean) => void;
  onTake: (row: RowItem, values: Record<string, null>) => Promise<void>;
};

/** What a row holds to be in the group it was carried to. */
type Joins = (row: RowItem) => Record<string, HeldValue> | null;

/**
 * The lines of a period, under the bar that chooses it. They are drawn anew
 * for each period, from the first, or from where one was in it.
 */
function TimelineLines(
  props: ViewProps & {
    startColumn: CatalogColumn;
    endColumn: CatalogColumn | undefined;
    /** The link that says what a row comes after, if the view chose one. */
    dependency: string | undefined;
    scale: TimelineScale;
    period: ReturnType<typeof timelinePeriod>;
    /** The moment asked for: asked again, the axis goes back to today. */
    focus: Date;
    /** It was asked for by "Today". */
    toToday: boolean;
    /** The list of the rows without a date, a place to carry a bar to. */
    beside: Beside;
    /** A row of the list beside was dropped on a day, in a group or not. */
    onPlace: ((rowId: string, day: string, joins?: Joins) => void) | undefined;
    moves: ReturnType<typeof barMoves>;
    /** A bar was dropped where its row ends later than it did. */
    onLater: (rowId: string) => void;
  },
) {
  const { t } = useLingui();
  const table = useTable();
  const { startColumn, endColumn, dependency, scale, period } = props;
  const start = dayField(startColumn);
  const end = endColumn && dayField(endColumn);
  const titleColumn = props.config.titleColumn;
  const title = useRowTitle(titleColumn);
  const titleFormat = useTitleFormat(titleColumn);
  const told = cardColumns(
    props.config,
    props.columns,
    toldByBar(props.config, [startColumn, endColumn]),
  );
  const narrow = useNarrowScreen();
  const intl = intlLocale(table.locale);
  // Grouped, a header goes before the lines of each group, and folds them.
  const groupBy = props.config.groupBy ?? NO_LEVELS;
  const grouped = groupBy.length > 0;
  const groupWords = useGroupWords(props.allColumns);
  const { items, levels, collapsed, toggle, allFolded, foldAll, readOn } =
    useGroupedItems(
      // Without groups, a line is its row's; a row is added from the bar.
      { ...props, canAdd: false, ...(grouped ? {} : { total: 0 }) },
      groupBy,
      props.placeOf?.view,
    );
  const itemAt = (line: number): GridItem | undefined =>
    grouped ? items[line] : { type: "row", index: line };
  const rowOn = (line: number) => {
    const item = itemAt(line);
    return item?.type === "row" ? props.rowAt(item.index) : undefined;
  };
  const regroup = useRegroup({
    levels,
    columns: props.allColumns,
    canEdit: props.canEdit,
    ordered: false,
  });
  // It goes to another group where its row may take what that one holds,
  // but its own dates: those are the axis's to say.
  const groupedBy = levels.map(({ column }) =>
    props.allColumns.find(({ name }) => name === column),
  );
  const changesGroup = (row: RowItem) =>
    regroup.canTake &&
    groupedBy.every(
      (column) =>
        column !== undefined &&
        !props.moves.dates.includes(column) &&
        cellLets(row, column, table.states),
    );
  const panes = useTimelinePanes({
    period,
    scale,
    todayKey: useToday(start),
    focus: props.focus,
  });
  const { perDay, min, max, width } = panes;
  const lineOf = (place: number) => (grouped ? lineOfRow(items, place) : place);
  // The row whose bar a pointer holds: its line may scroll out of sight, and
  // is another once rows above it come or go.
  const [heldRow, setHeldRow] = useState<string | null>(null);
  // Every row of the period has its line, read as it comes into view.
  const { lines, height, top, bring } = useLinesInSight(
    panes,
    grouped ? items.length : props.total,
    () => {
      const at = heldRow === null ? undefined : props.indexOfRow?.(heldRow);
      return at === undefined ? undefined : lineOf(at);
    },
  );
  // The day a row carried from the list beside would take.
  const when = useWhen();
  const sheetRef = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<number | null>(null);
  // The group a row is carried over, to go to it.
  const [lane, setLane] = useState<Lane | null>(null);
  const laneDown = (down: number) =>
    regroup.canTake ? laneAt(items, Math.floor((down - HEADER) / ROW)) : null;
  const { onPlace } = props;
  const { dropProps } = useRowDrop(
    sheetRef,
    (rowId, _from, at) => {
      // From the keyboard, a day is chosen and no group.
      const to = at.pointed ? laneDown(at.down) : null;
      onPlace?.(
        rowId,
        dayAcross(at.across, perDay, period).day,
        to ? (row) => regroup.valuesTo(row, to.group.values) : undefined,
      );
    },
    {
      enabled: onPlace !== undefined,
      onOver: (at) => {
        setOver(at ? at.across : null);
        setLane(at?.pointed ? laneDown(at.down) : null);
      },
    },
  );
  const target = over === null ? null : dayAcross(over, perDay, period);
  useKeptPlace({
    at: props.placeOf,
    scroller: panes.axis.ref,
    topLine: top,
    goTo: (line) => {
      if (!panes.measured) return false;
      bring(line, "start");
      return true;
    },
    opensItself: true,
    onBack: () => {
      if (props.toToday) panes.reopen();
    },
  });
  useOpenRowInView(panes.measured ? props.indexOfRow : undefined, (place) => {
    bring(lineOf(place));
    const row = props.rowAt(place);
    const span = row && barSpan(row, start, end);
    const bar = span && barPlace(span, panes);
    if (bar) panes.bringBar(bar);
  });
  const foldedAt = (line: number): GroupLine | undefined => {
    const item = itemAt(line);
    return item?.type === "group" && collapsed.has(item.key) ? item : undefined;
  };
  // The rows of the lines drawn are read as they come into view, and those of
  // a folded group, whose days its line shows.
  const places = lines.flatMap(({ index }) => {
    const item = itemAt(index);
    if (item?.type === "row") return [item.index];
    const folded = foldedAt(index);
    return folded ? foldedPlaces(folded) : [];
  });
  const endInView = (lines.at(-1)?.index ?? 0) >= items.length - 1;
  useRowsInView(props.ensure, places, endInView ? readOn : undefined);
  // The lines on screen, with what each comes after: a row drawn or not,
  // further up, or of another period.
  const linked = lines.flatMap((line) => {
    const row = rowOn(line.index);
    return row ? [{ row, line, after: predecessorsOf(row, dependency) }] : [];
  });
  const earlierRow = useEarlierRows(
    props.rows,
    linked.flatMap(({ after }) => after.map((item) => item.id)),
  );
  const shownLines = arrowLines({
    lines: linked.map(({ row, line }) => ({
      row,
      middle: line.top + ROW / 2,
    })),
    dependency,
    start,
    end,
    rowOf: earlierRow,
  });
  const arrows = dependency
    ? arrowsBetween({ lines: shownLines, min, max, perDay })
    : [];
  const earlyOf = new Map(shownLines.map((line) => [line.rowId, line.early]));
  const laneShown = lane ? (
    <div
      aria-hidden
      data-lane
      className="pointer-events-none absolute left-0 w-full bg-selection"
      style={{
        top: HEADER + lane.first * ROW,
        height: (lane.last - lane.first + 1) * ROW,
      }}
    />
  ) : null;
  const headOf = (group: GroupLine) => {
    // On a phone the group's name takes the width: a row is added above.
    const known =
      props.canAdd && !narrow ? regroup.valuesIn(group.values) : null;
    return (
      <GroupHeader
        group={group}
        title={groupWords.title(group)}
        collapsed={collapsed.has(group.key)}
        onToggle={() => toggle(group.key)}
        onAdd={
          known
            ? () =>
                void props
                  .onCreate(known)
                  .then((id) => id && table.openRecord(id))
            : undefined
        }
      />
    );
  };
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <NamesPane
        pane={panes.names}
        height={height + panes.bar}
        corner={
          grouped && items.length > 0 ? (
            <FoldGroups allFolded={allFolded} onFold={foldAll} />
          ) : null
        }
      >
        {laneShown}
        {lines.map((line) => {
          const item = itemAt(line.index);
          const { top } = line;
          if (item?.type === "group" || item?.type === "limit") {
            return (
              <HeadLine
                key={item.type === "group" ? `group-${item.key}` : "limit"}
                top={top}
                group={item.type === "group"}
              >
                {item.type === "group" ? headOf(item) : <GroupLimit />}
              </HeadLine>
            );
          }
          const row = rowOn(line.index);
          return (
            <NameLine
              key={row?.id ?? `line-${String(line.index)}`}
              top={top}
              name={row && title(row)}
              format={row && titleFormat(row)}
              marked={row !== undefined && table.openRowId === row.id}
              onOpen={() => row && table.openRecord(row.id)}
            />
          );
        })}
      </NamesPane>
      <div
        {...panes.axis}
        // Folded groups leave nothing on the axis to focus: it takes the
        // keyboard itself, for the arrows to scroll it.
        {...(linked.length === 0
          ? { role: "region", "aria-label": t`Timeline`, tabIndex: 0 }
          : {})}
        className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <div
          {...dropProps}
          ref={sheetRef}
          className="relative min-h-full"
          style={{ width, height }}
        >
          <TimelineAxis period={period} scale={scale} perDay={perDay} />
          <TimelineArrows arrows={arrows} width={width} height={height} />
          {target ? (
            <div
              aria-hidden
              className="pointer-events-none absolute bottom-0 z-lifted bg-selection"
              style={{
                top: HEADER,
                left: target.index * perDay,
                width: perDay,
              }}
            >
              <span className="sticky top-12 z-mark inline-block rounded-sm border border-border bg-card px-1.5 py-0.5 text-xs whitespace-nowrap text-foreground shadow-sm">
                {when.day(dayDate(target.day))}
              </span>
            </div>
          ) : null}
          <TodayLine
            todayIn={panes.todayIn}
            days={period.days}
            perDay={perDay}
          />
          {laneShown}
          {lines.map((line) => {
            const row = rowOn(line.index);
            const folded = foldedAt(line.index);
            return (
              <div
                // By its row: one held stays in hand when others move.
                key={row?.id ?? `line-${String(line.index)}`}
                className={cn(
                  "absolute left-0 w-full border-b border-border/60",
                  itemAt(line.index)?.type === "group" && "bg-muted/40",
                )}
                style={{ top: line.top, height: ROW }}
              >
                {folded ? (
                  <FoldedDays
                    rows={foldedPlaces(folded).map(props.rowAt)}
                    count={folded.count}
                    start={start}
                    end={end}
                    axis={panes}
                  />
                ) : null}
                {row ? (
                  <Bar
                    row={row}
                    label={title(row)}
                    format={titleFormat(row)}
                    after={predecessorsOf(row, dependency)}
                    early={earlyOf.get(row.id)}
                    start={start}
                    end={end}
                    min={min}
                    max={max}
                    perDay={perDay}
                    tint={props.tintOf?.(row)}
                    intl={intl}
                    says={(when) => (
                      <RowSays
                        row={row}
                        name={title(row)}
                        when={when}
                        ends={onlyEnds(row, start, end)}
                        columns={told}
                        people={table.people}
                      />
                    )}
                    onOpen={() => table.openRecord(row.id)}
                    drag={props.moves.of(row)}
                    line={line.index}
                    pane={panes.axis.ref}
                    sheet={sheetRef}
                    onHold={(held) => setHeldRow(held ? row.id : null)}
                    lanes={
                      changesGroup(row)
                        ? {
                            under: (clientY) => {
                              const sheet =
                                sheetRef.current?.getBoundingClientRect();
                              const to = sheet && laneDown(clientY - sheet.top);
                              const takes =
                                to && regroup.valuesTo(row, to.group.values);
                              return takes && Object.keys(takes).length > 0
                                ? to
                                : null;
                            },
                            titleOf: ({ group }) => groupWords.title(group),
                            onOver: setLane,
                          }
                        : undefined
                    }
                    off={props.beside.takes(row)}
                    beside={props.beside}
                    onMove={async (dates, seen, to) => {
                      const joins =
                        to && regroup.valuesTo(row, to.group.values);
                      const values = { ...dates, ...joins };
                      // Grouped by one of its dates, it changes group along
                      // the axis.
                      const regroups = levels.some(({ column }) =>
                        Object.hasOwn(values, column),
                      );
                      const written = regroups
                        ? await table.carryRow(row.id, values, { seen })
                        : await table.updateCells([
                            { rowId: row.id, values, seen },
                          ]);
                      if (!written) return;
                      const was = { ...row, ...seen };
                      // An end that is worked out is not known yet: it goes
                      // where its start does.
                      const ends = props.moves.of(row)?.end && end;
                      if (endsLater({ ...was, ...dates }, was, start, ends))
                        props.onLater(row.id);
                      // It stays where it was dropped until its new line is
                      // read.
                      if (regroups) await props.readsEnd?.();
                    }}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Where a pointer took a bar, and how far it went. */
type Held = {
  grip: BarGrip;
  /** Where the pointer was pressed: on the page, then on the sheet. */
  pressed: PointerPlace;
  from: number;
  fromY: number;
  days: number;
  /** How far down it went, for a bar that may change group. */
  down: number;
  /** The group it is over, when it is not its own. */
  lane: Lane | null;
  /** Over the list beside: it leaves its days there, or stays on them. */
  off: boolean;
  /** Past the threshold: a drag, not a click. */
  moved: boolean;
  /** What the row held when it was taken (ADR 0103). */
  seen: Record<string, CellValue>;
};

function Bar(props: {
  row: RowItem;
  label: string;
  format: string;
  /** The rows it comes after (ROADMAP 10). */
  after: ReadonlyArray<{ id: string; label: string }>;
  /** Those of them it starts before the end of. */
  early: ReadonlySet<string> | undefined;
  start: DayField;
  end: DayField | undefined;
  min: number;
  max: number;
  perDay: number;
  tint: string | undefined;
  /** The language its dates are said in. */
  intl: string;
  /** What it tells where it is pointed at, after its days or its hours. */
  says: (when: string) => React.ReactNode;
  onOpen: () => void;
  /** The fields a drag writes; unset when the bar cannot move. */
  drag: { start: BarField; end: BarField | undefined } | undefined;
  /** The line it is drawn on, from the first. */
  line: number;
  /** What scrolls when it is carried to an edge, and the sheet it is on. */
  pane: RefObject<HTMLElement | null>;
  sheet: RefObject<HTMLElement | null>;
  /** It is held, or let go of. */
  onHold: (held: boolean) => void;
  /** The groups it may be carried to; unset when it stays in its own. */
  lanes:
    | {
        /** The one at this height of the page; null for one it is in. */
        under: (clientY: number) => Lane | null;
        titleOf: (lane: Lane) => string;
        onOver: (lane: Lane | null) => void;
      }
    | undefined;
  onMove: (
    values: Record<string, string>,
    seen: Record<string, CellValue>,
    to: Lane | null,
  ) => Promise<void>;
  /** What takes it off its days; null when it stays on them. */
  off: Record<string, null> | null;
  beside: Beside;
}) {
  const words = useBarWords();
  const [held, setHeld] = useState<Held | null>(null);
  // Drawn where it was dropped until the write is taken or refused.
  const [saving, setSaving] = useState<{
    values: Record<string, string | null>;
    line: number;
    down: number;
  } | null>(null);
  // A press that became a drag does not open the row when it ends.
  const dragged = useRef(false);
  // Let go of, or gone with its row, it is over no group.
  const leave = useEffectEvent(() => {
    props.lanes?.onOver(null);
    props.beside.onOver(false);
    props.onHold(false);
  });
  const holding = held !== null;
  useEffect(() => (holding ? () => leave() : undefined), [holding]);
  // Where the pointer that holds it was last, for a sheet that scrolls.
  const pointer = useRef<PointerPlace>({ x: 0, y: 0 });
  /** How far what is held went on the sheet, and what it is over. */
  function follow() {
    const sheet = props.sheet.current?.getBoundingClientRect();
    if (!held || !sheet) return;
    const at = pointer.current;
    const pixels = at.x - sheet.left - held.from;
    const off = held.grip === "move" && props.beside.holds(at);
    const lanes = held.grip === "move" && !off ? props.lanes : undefined;
    const down = lanes ? at.y - sheet.top - held.fromY : 0;
    const moved =
      held.moved ||
      off ||
      Math.max(Math.abs(pixels), Math.abs(down)) >= DRAG_THRESHOLD;
    const lane = (moved && lanes?.under(at.y)) || null;
    const daysOf = lane ? carriedDays : draggedDays;
    // Off the axis, it is drawn where it was.
    const days = moved && !off ? daysOf(pixels, props.perDay) : 0;
    if (
      moved !== held.moved ||
      off !== held.off ||
      days !== held.days ||
      down !== held.down
    ) {
      props.lanes?.onOver(lane);
      props.beside.onOver(off && props.off !== null);
      setHeld({ ...held, moved, off, days, down, lane });
    }
  }
  useEdgeScroll({
    pane: props.pane,
    sheet: props.sheet,
    head: HEADER,
    holding,
    at: () =>
      held?.moved && !held.off
        ? {
            ...pointer.current,
            pressed: held.pressed,
            down: held.grip === "move" && props.lanes !== undefined,
          }
        : null,
    onScrolled: follow,
  });
  const valueOf = (name: string): string | null => {
    const value = props.row[name as keyof RowItem];
    return typeof value === "string" ? value : null;
  };
  const dateOf = (field: BarField) => ({
    ...field,
    value: valueOf(field.name),
  });
  const moving =
    held?.moved && props.drag
      ? barDragValues({
          grip: held.grip,
          days: held.days,
          start: dateOf(props.drag.start),
          end: props.drag.end ? dateOf(props.drag.end) : undefined,
        })
      : null;
  const shown = { ...props.row, ...(saving?.values ?? moving ?? {}) };
  const span = barSpan(shown, props.start, props.end);
  if (!span) return null;
  // A bar that crosses an edge of the period is cut there, square. One in hand
  // is drawn past it too: gone, it would not hear that it is let go of.
  const place = barPlace(span, props, holding);
  if (!place) return null;
  const { width, cutBefore, cutAfter } = place;
  // Its edges are taken by a grip of their own, when both dates move and
  // the bar leaves room to take its middle.
  const grips = props.drag?.end !== undefined && width >= 3 * GRIP;
  const fullName = words.name(props.label, props.after, props.early);
  const range = () => words.days(shown, props.start, props.end);
  // On its new line, once that is read, it is where it was let go of.
  const down = saving?.line === props.line ? saving.down : (held?.down ?? 0);
  function release() {
    if (!held) return;
    dragged.current = held.moved;
    setHeld(null);
    const { lane } = held;
    if (held.off && props.off) {
      setSaving({ values: props.off, line: props.line, down: 0 });
      const row = { ...props.row, ...held.seen };
      void props.beside.onTake(row, props.off).finally(() => setSaving(null));
      return;
    }
    if (!moving && !lane) return;
    const values = moving ?? {};
    const seen = Object.fromEntries(
      Object.keys(values).map((name) => [
        name,
        ownValue(held.seen, name) ?? null,
      ]),
    );
    setSaving({ values, line: props.line, down: lane ? held.down : 0 });
    void props.onMove(values, seen, lane).finally(() => setSaving(null));
  }
  // The button is what opens the row, never narrower than a pointer's
  // target; the bar inside it is as wide as its days. A mouse or a pen
  // drags it; a finger scrolls the timeline, and the row's panel edits
  // its dates from the keyboard.
  return (
    // Its days first: where a pointer rests, and read after its name.
    <Tooltip
      content={props.says(whenSaid(shown, props.start, props.end, props.intl))}
    >
      <button
        type="button"
        aria-label={fullName}
        onClick={() => {
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          props.onOpen();
        }}
        onPointerDown={(event) => {
          // A drag the browser ended without a click leaves nothing to skip.
          dragged.current = false;
          if (!props.drag || event.button !== 0) return;
          if (event.pointerType === "touch") return;
          const grip = (event.target as HTMLElement).closest<HTMLElement>(
            "[data-grip]",
          )?.dataset.grip;
          event.currentTarget.setPointerCapture(event.pointerId);
          const names = [props.drag.start.name, props.drag.end?.name];
          const sheet = props.sheet.current?.getBoundingClientRect();
          pointer.current = { x: event.clientX, y: event.clientY };
          props.onHold(true);
          setHeld({
            grip: grip === "start" || grip === "end" ? grip : "move",
            pressed: pointer.current,
            from: event.clientX - (sheet?.left ?? 0),
            fromY: event.clientY - (sheet?.top ?? 0),
            days: 0,
            down: 0,
            lane: null,
            off: false,
            moved: false,
            seen: Object.fromEntries(
              names.flatMap((name) => (name ? [[name, valueOf(name)]] : [])),
            ),
          });
        }}
        onPointerMove={(event) => {
          pointer.current = { x: event.clientX, y: event.clientY };
          follow();
        }}
        onPointerUp={release}
        onPointerCancel={() => setHeld(null)}
        onKeyDown={(event) => {
          // Escape puts a bar being dragged back, and the release opens nothing.
          if (held && event.key === "Escape") {
            dragged.current = true;
            setHeld(null);
          }
        }}
        className={cn(
          "absolute top-1.5 h-6 text-left text-xs select-none",
          props.drag && (held?.moved ? "cursor-grabbing" : "cursor-grab"),
          down !== 0 && "z-lifted",
          held?.off && props.off && "opacity-50",
        )}
        style={{
          left: place.left,
          width: barTarget(width),
          ...(down === 0 ? {} : { transform: `translateY(${String(down)}px)` }),
        }}
      >
        <BarBody
          place={place}
          label={props.label}
          ends={onlyEnds(shown, props.start, props.end)}
          className={cn(
            props.format,
            props.tint && `row-tint-${props.tint}`,
            (props.early?.size ?? 0) > 0 &&
              "outline-2 outline-offset-1 outline-danger",
          )}
        />
        {grips && !cutBefore ? (
          <span
            data-grip="start"
            aria-hidden
            className="absolute inset-y-0 left-0 cursor-ew-resize"
            style={{ width: GRIP }}
          />
        ) : null}
        {grips && !cutAfter ? (
          <span
            data-grip="end"
            aria-hidden
            className="absolute inset-y-0 cursor-ew-resize"
            style={{ left: width - GRIP, width: GRIP }}
          />
        ) : null}
        {held?.moved && !held.off ? (
          <span
            aria-hidden
            className="pointer-events-none absolute bottom-full left-0 z-mark mb-0.5 rounded-sm border border-border bg-card px-1.5 py-0.5 whitespace-nowrap text-foreground shadow-sm"
          >
            {held.lane && props.lanes
              ? `${props.lanes.titleOf(held.lane)} · ${range()}`
              : range()}
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
}
