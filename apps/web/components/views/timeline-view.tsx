import { canDateBy, endField, ownValue, startField } from "@tableurdb/core";
import {
  Button,
  cn,
  Loading,
  Select,
  SkeletonRows,
  Tooltip,
} from "@tableurdb/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useRowDrop } from "../../lib/drag";
import { useLocale, useWhen } from "../../lib/i18n";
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
import { GroupHeader, GroupLimit, useGroupedItems } from "./grouped-items";
import { useTable, type CellValue } from "../table/table-context";
import { OPEN_LINE, useOpenRowInView } from "./open-row";
import { RowSays } from "./row-says";
import { type AxisPart, axisParts, weekendsOf } from "./timeline-axis";
import {
  barHoldsName,
  barTarget,
  dayAcross,
  dayWidth,
  namesWidth,
  openingScroll,
  shiftPeriod,
  timelinePeriod,
  timelineScale,
  type TimelineScale,
} from "./timeline-period";
import {
  barDragValues,
  DRAG_THRESHOLD,
  carriedDays,
  draggedDays,
  type BarGrip,
} from "./timeline-drag";
import {
  FOLDED_ROWS,
  foldedPlaces,
  type GroupLine,
  type Lane,
  laneAt,
  takenDays,
} from "./timeline-groups";
import { LoadFailed } from "../shell/load-failed";
import { useToday } from "./use-clock";
import { useEarlierRows } from "./use-earlier-rows";
import {
  UndatedButton,
  UndatedList,
  useUndatedRows,
  type UndatedRead,
} from "./undated-rows";
import {
  dayDate,
  daysBetween,
  daysOf,
  dayValue,
  thisDay,
  type DayField,
} from "./view-days";
import {
  cardColumns,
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
import { intlLocale } from "../../lib/format";
import {
  arrowHead,
  arrowPath,
  arrowsBetween,
  barSpan,
  dependencyColumn,
  dependencyColumns,
  predecessorsOf,
  startsEarly,
} from "./timeline-links";

const DAY = 86_400_000;
const SCALE: Record<TimelineScale, number> = {
  weeks: 28,
  day: 40,
  week: 12,
  month: 4,
};
const ROW = 36;
/** The axis over the lines, in two lines of its own. */
const HEADER = 40;
/** The least room the name of a part of the axis takes, in pixels. */
const AXIS_NAME = 20;
/** The width of a bar's edge that takes one of its dates, in pixels. */
const GRIP = 6;
/** How a period is named at each scale, from its first day to its last. */
const PERIOD_NAMES: Record<TimelineScale, Intl.DateTimeFormatOptions> = {
  weeks: { day: "numeric", month: "short", year: "numeric" },
  day: { month: "long", year: "numeric" },
  week: { month: "short", year: "numeric" },
  month: { year: "numeric" },
};
const NO_LEVELS: never[] = [];

function utcDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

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
  const { locale } = useLocale();
  const table = useTable();
  const undated = useUndatedRows(props.undated);
  const folds = useState<ReadonlySet<string>>(() => new Set());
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
  const intl = intlLocale(locale);
  const periodLabel = new Intl.DateTimeFormat(
    intl,
    PERIOD_NAMES[scale],
  ).formatRange(period.first, period.last);
  const step = (direction: -1 | 1) =>
    props.onFocus(shiftPeriod(props.focus, scale, direction));
  // Another scale opens on today where this one shows it: from November, four
  // weeks begin with the current one, not with that of the first.
  const changeScale = (to: TimelineScale) => {
    const today = thisDay();
    if (period.first <= today && today <= period.last) props.onFocus(today);
    props.onPatch({ timelineScale: to });
  };
  // A row without a date takes the day it is dropped on, and its start
  // alone is written: an end it already has stays.
  const written = props.canEdit ? writtenDate(startColumn) : undefined;
  const datable = (row: RowItem) =>
    written !== undefined && cellLets(row, startColumn, table.states);
  function place(rowId: string, day: string, joins?: Joins) {
    const row = undated.rows.find((item) => item.id === rowId);
    if (!row || !written || !datable(row)) return;
    void undated.place(row, {
      ...joins?.(row),
      [written.name]: dayValue(day, written, null),
    });
  }
  const empty = !props.loading && props.total === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-1.5 max-md:gap-2 max-md:px-3">
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Previous period`}
          onClick={() => step(-1)}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </Button>
        <span className="min-w-40 text-center text-sm font-medium first-letter:uppercase max-md:min-w-32">
          {periodLabel}
        </span>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Next period`}
          onClick={() => step(1)}
        >
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => props.onFocus(thisDay())}
        >
          {t`Today`}
        </Button>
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
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            {t`Scale`}
            <Select
              className="h-7 w-28 text-xs"
              value={scale}
              onChange={(event) =>
                changeScale(timelineScale(event.target.value))
              }
            >
              <option value="weeks">{t`4 weeks`}</option>
              <option value="day">{t`Month`}</option>
              <option value="week">{t`Quarter`}</option>
              <option value="month">{t`Year`}</option>
            </Select>
          </label>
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
                folds={folds}
                onPlace={undated.open && written ? place : undefined}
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
          />
        ) : null}
      </div>
    </div>
  );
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

/** What a row holds to be in the group it was carried to. */
type Joins = (row: RowItem) => Record<string, HeldValue> | null;

/**
 * The lines of a period, under the bar that chooses it. They are drawn anew
 * for each period, from the first: what was scrolled was the one before.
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
    /** The groups folded, which stay so from a period to the next. */
    folds: NonNullable<Parameters<typeof useGroupedItems>[2]>;
    /** A row of the list beside was dropped on a day, in a group or not. */
    onPlace: ((rowId: string, day: string, joins?: Joins) => void) | undefined;
  },
) {
  const { t } = useLingui();
  const { locale } = useLocale();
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
  // The column of names beside the axis (its own pane: bars never sit under it).
  const narrow = useNarrowScreen();
  const names = namesWidth(narrow);
  const weekStart = useWeekStart();
  const scrollRef = useRef<HTMLDivElement>(null);
  const namesScrollRef = useRef<HTMLDivElement>(null);
  // A bar moves when its start is a date the row holds; its edges move
  // when its end is one too, another field than the start.
  const startMoves = props.canEdit ? writtenDate(startColumn) : undefined;
  const endMoves =
    startMoves && end?.name !== start.name ? writtenDate(endColumn) : undefined;
  const drag = startMoves ? { start: startMoves, end: endMoves } : undefined;
  // Grouped, a header goes before the lines of each group, and folds them.
  const groupBy = props.config.groupBy ?? NO_LEVELS;
  const grouped = groupBy.length > 0;
  const groupWords = useGroupWords(props.allColumns);
  const { items, levels, collapsed, toggle, allFolded, foldAll, readOn } =
    useGroupedItems(
      // Without groups, a line is its row's; a row is added from the bar.
      { ...props, canAdd: false, ...(grouped ? {} : { total: 0 }) },
      groupBy,
      props.folds,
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
    rowAt: props.rowAt,
    ordered: false,
  });
  // A bar stays put where the reader may not change every date it would.
  const dates = [startColumn, endMoves ? endColumn : undefined];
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
        !dates.includes(column) &&
        cellLets(row, column, table.states),
    );
  const dragOf = (row: RowItem) =>
    dates.every((date) => !date || cellLets(row, date, table.states))
      ? drag
      : undefined;
  // The axis as it shows: its width stretches a short period to fill it,
  // and its own scrollbar takes height the names must scroll by too, or
  // the two panes stop short of the last line.
  const [axisShown, setAxisShown] = useState({ width: 0, bar: 0 });
  const perDay = dayWidth({
    least: SCALE[scale],
    days: period.days,
    shown: axisShown.width,
  });
  // Every row of the period has its line, read as it comes into view.
  // TanStack Virtual hands back a mutable instance, so the React Compiler
  // leaves this component as written.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: grouped ? items.length : props.total,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 10,
  });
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
  const lines = virtualizer.getVirtualItems();
  useOpenRowInView(props.indexOfRow, (place) => {
    virtualizer.scrollToIndex(grouped ? lineOfRow(items, place) : place, {
      align: "auto",
    });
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
  // A period opens on today when it holds it, and "Today" goes back to it.
  const periodStart = utcDay(period.first);
  const todayIn = daysBetween(period.from, useToday(start));
  useEffect(() => {
    const axis = scrollRef.current;
    if (!axis) return;
    axis.scrollLeft = openingScroll({
      today: todayIn >= 0 && todayIn < period.days ? todayIn : null,
      perDay,
      shown: axis.clientWidth,
    });
  }, [periodStart, period.days, todayIn, perDay, props.focus]);
  useEffect(() => {
    const axis = scrollRef.current;
    if (!axis) return;
    const observer = new ResizeObserver(() =>
      setAxisShown({
        width: axis.clientWidth,
        bar: axis.offsetHeight - axis.clientHeight,
      }),
    );
    observer.observe(axis);
    return () => observer.disconnect();
  }, []);
  const intl = intlLocale(locale);
  const min = periodStart;
  const max = min + period.days * DAY;
  const width = period.days * perDay;
  const { over: above, under: below } = axisParts(period, scale, weekStart);
  // A month by its short name; over a day, the letter of its weekday.
  const named = new Intl.DateTimeFormat(
    intl,
    scale === "day" || scale === "weeks"
      ? { weekday: "narrow" }
      : { month: "short" },
  );
  // Over a year they would be a stripe every few pixels.
  const weekends =
    scale === "month" ? [] : weekendsOf(period.from, period.days);
  const today = min + todayIn * DAY;
  const height = HEADER + virtualizer.getTotalSize();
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
  const shownLines = linked.map(({ row, line, after }) => ({
    rowId: row.id,
    middle: HEADER + line.start + ROW / 2,
    span: barSpan(row, start, end),
    after: after.map((item) => item.id),
    early: new Set(
      after.flatMap(({ id }) => {
        const earlier = earlierRow(id);
        return earlier && id !== row.id && startsEarly(row, earlier, start, end)
          ? [id]
          : [];
      }),
    ),
  }));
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
  const FoldAll = allFolded ? ChevronsUpDown : ChevronsDownUp;
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div
        ref={namesScrollRef}
        className="shrink-0 overflow-x-hidden overflow-y-auto border-r border-border bg-card [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        style={{ width: names }}
        onScroll={(event) => {
          const axis = scrollRef.current;
          if (axis && axis.scrollTop !== event.currentTarget.scrollTop) {
            axis.scrollTop = event.currentTarget.scrollTop;
          }
        }}
      >
        <div className="relative" style={{ height: height + axisShown.bar }}>
          <div
            className="sticky top-0 z-sticky flex items-center border-b border-border bg-card px-1"
            style={{ height: HEADER }}
          >
            {grouped && items.length > 0 ? (
              <Button
                size="xs"
                variant="ghost"
                className="min-w-0 text-muted-foreground"
                onClick={foldAll}
              >
                <FoldAll className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="truncate">
                  {allFolded ? t`Expand all` : t`Collapse all`}
                </span>
              </Button>
            ) : null}
          </div>
          {laneShown}
          {lines.map((line) => {
            const item = itemAt(line.index);
            const at = { top: HEADER + line.start, height: ROW };
            if (item?.type === "group" || item?.type === "limit") {
              return (
                <div
                  key={item.type === "group" ? `group-${item.key}` : "limit"}
                  className={cn(
                    "absolute left-0 flex w-full flex-col justify-center border-b border-border px-1",
                    item.type === "group" && "bg-muted/40",
                  )}
                  style={at}
                >
                  {item.type === "group" ? headOf(item) : <GroupLimit />}
                </div>
              );
            }
            const row = rowOn(line.index);
            return (
              <div
                key={row?.id ?? line.key}
                className="absolute left-0 w-full"
                style={at}
              >
                {row ? (
                  <button
                    type="button"
                    onClick={() => table.openRecord(row.id)}
                    className={cn(
                      "relative block h-full w-full truncate border-b border-border px-3 text-left text-sm hover:bg-muted",
                      titleFormat(row),
                      table.openRowId === row.id && OPEN_LINE,
                    )}
                    aria-current={
                      table.openRowId === row.id ? "true" : undefined
                    }
                  >
                    {title(row)}
                  </button>
                ) : (
                  <span
                    aria-hidden
                    className="m-3 block h-3 w-2/3 animate-pulse rounded-sm bg-muted"
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div
        ref={scrollRef}
        // Folded groups leave nothing on the axis to focus: it takes the
        // keyboard itself, for the arrows to scroll it.
        {...(linked.length === 0
          ? { role: "region", "aria-label": t`Timeline`, tabIndex: 0 }
          : {})}
        className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        onScroll={(event) => {
          const namesPane = namesScrollRef.current;
          if (
            namesPane &&
            namesPane.scrollTop !== event.currentTarget.scrollTop
          ) {
            namesPane.scrollTop = event.currentTarget.scrollTop;
          }
        }}
      >
        <div
          {...dropProps}
          ref={sheetRef}
          className="relative min-h-full"
          style={{ width, height }}
        >
          {weekends.map((part) => (
            <div
              key={part.at}
              aria-hidden
              data-weekend
              className="absolute bottom-0 bg-muted/60"
              style={{
                top: HEADER,
                left: part.at * perDay,
                width: part.days * perDay,
              }}
            />
          ))}
          <div
            className="sticky top-0 z-sticky grid grid-rows-2 border-b border-border bg-muted text-xs text-muted-foreground"
            style={{ height: HEADER }}
          >
            <AxisLine
              parts={above}
              perDay={perDay}
              nameOf={(day) => named.format(dayDate(day))}
            />
            <AxisLine
              parts={below}
              perDay={perDay}
              nameOf={(day) => String(dayDate(day).getDate())}
            />
          </div>
          {arrows.length > 0 ? (
            <svg
              aria-hidden
              className="pointer-events-none absolute top-0 left-0 z-lifted overflow-visible"
              width={width}
              height={height}
            >
              {arrows.map((arrow) => (
                <g key={arrow.key}>
                  <path
                    d={arrowPath(arrow)}
                    fill="none"
                    strokeWidth={arrow.early ? 2 : 1.5}
                    className={
                      arrow.early ? "stroke-danger" : "stroke-muted-foreground"
                    }
                  />
                  <path
                    d={arrowHead(arrow)}
                    className={
                      arrow.early ? "fill-danger" : "fill-muted-foreground"
                    }
                  />
                </g>
              ))}
            </svg>
          ) : null}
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
          {today >= min && today < max ? (
            <div
              className="absolute bottom-0 w-px bg-primary opacity-60"
              style={{ top: HEADER, left: ((today - min) / DAY) * perDay }}
              aria-hidden
            />
          ) : null}
          {laneShown}
          {lines.map((line) => {
            const row = rowOn(line.index);
            const folded = foldedAt(line.index);
            return (
              <div
                // By its row: one held stays in hand when others move.
                key={row?.id ?? line.key}
                className={cn(
                  "absolute left-0 w-full border-b border-border/60",
                  itemAt(line.index)?.type === "group" && "bg-muted/40",
                )}
                style={{ top: HEADER + line.start, height: ROW }}
              >
                {folded ? (
                  <FoldedDays
                    rows={foldedPlaces(folded).map(props.rowAt)}
                    count={folded.count}
                    start={start}
                    end={end}
                    min={min}
                    max={max}
                    perDay={perDay}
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
                        columns={told}
                      />
                    )}
                    onOpen={() => table.openRecord(row.id)}
                    drag={dragOf(row)}
                    line={line.index}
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
                    onMove={async (dates, seen, to) => {
                      const joins =
                        to && regroup.valuesTo(row, to.group.values);
                      const values = { ...dates, ...joins };
                      // Grouped by one of its dates, it changes group along
                      // the axis.
                      const regroups = levels.some(({ column }) =>
                        Object.hasOwn(values, column),
                      );
                      if (!regroups) {
                        await table.updateCells([
                          { rowId: row.id, values, seen },
                        ]);
                        return;
                      }
                      // It stays where it was dropped until its new line is
                      // read.
                      if (await table.carryRow(row.id, values, undefined, seen))
                        await props.readsEnd?.();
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

/** One of the two lines of the axis: its parts, each under its name. */
function AxisLine(props: {
  parts: readonly AxisPart[];
  perDay: number;
  nameOf: (day: string) => string;
}) {
  return (
    <div className="relative">
      {props.parts.map((part) => (
        <span
          key={part.at}
          className="absolute inset-y-0 border-l border-border leading-5 capitalize"
          style={{
            left: part.at * props.perDay,
            width: part.days * props.perDay,
          }}
        >
          {/* A month longer than the screen keeps its name in sight. */}
          {part.days * props.perDay < AXIS_NAME ? null : (
            <span className="sticky left-0 inline-block pl-1">
              {props.nameOf(part.day)}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

/** Where a pointer took a bar, and how far it went. */
/**
 * The days a folded group's rows take, on its own line: who is free, and who
 * has two things at once. Its rows, unfolded, say the same one by one.
 */
function FoldedDays(props: {
  /** Those not read yet are missing. */
  rows: ReadonlyArray<RowItem | undefined>;
  count: number;
  start: DayField;
  end: DayField | undefined;
  min: number;
  max: number;
  perDay: number;
}) {
  const { t } = useLingui();
  const { min, max, perDay } = props;
  if (props.count > FOLDED_ROWS) {
    return (
      <span className="sticky left-0 inline-block px-3 py-2 text-xs text-muted-foreground">
        {t`Unfold to see its days`}
      </span>
    );
  }
  const spans = props.rows.flatMap((row) => {
    const span = row && barSpan(row, props.start, props.end);
    if (!span) return [];
    const from = Math.max(span.from, min);
    const until = Math.min(span.until, max);
    return from < until ? [{ from, until }] : [];
  });
  return (
    <div aria-hidden className="pointer-events-none">
      {props.rows.includes(undefined) ? (
        <span className="sticky left-3 my-3 block h-3 w-24 animate-pulse rounded-sm bg-muted" />
      ) : (
        takenDays(spans).map((days) => {
          const width = ((days.until - days.from) / DAY) * perDay;
          return (
            <span
              key={days.from}
              data-taken={days.rows}
              className={cn(
                "contrast-edge absolute top-2 flex h-5 items-center justify-center overflow-hidden text-xs",
                days.rows > 1
                  ? "bg-primary text-primary-foreground"
                  : "bg-primary/40",
              )}
              style={{ left: ((days.from - min) / DAY) * perDay, width }}
            >
              {days.rows > 1 && width >= 16 ? days.rows : null}
            </span>
          );
        })
      )}
    </div>
  );
}

type Held = {
  grip: BarGrip;
  /** Where the pointer was pressed, in the page's pixels. */
  from: number;
  fromY: number;
  days: number;
  /** How far down it went, for a bar that may change group. */
  down: number;
  /** The group it is over, when it is not its own. */
  lane: Lane | null;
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
}) {
  const { t } = useLingui();
  const when = useWhen();
  const [held, setHeld] = useState<Held | null>(null);
  // Drawn where it was dropped until the write is taken or refused.
  const [saving, setSaving] = useState<{
    values: Record<string, string>;
    line: number;
    down: number;
  } | null>(null);
  // A press that became a drag does not open the row when it ends.
  const dragged = useRef(false);
  // Let go of, or gone with its row, it is over no group.
  const leave = useEffectEvent(() => props.lanes?.onOver(null));
  const holding = held !== null;
  useEffect(() => (holding ? () => leave() : undefined), [holding]);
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
  const { from, until } = span;
  // A bar that crosses an edge of the period is cut there, square.
  const left = Math.max(from, props.min);
  const right = Math.min(until, props.max);
  if (right <= left) return null;
  const width = Math.max(props.perDay, ((right - left) / DAY) * props.perDay);
  const roomy = barHoldsName(width);
  const cutBefore = from < props.min;
  const cutAfter = until > props.max;
  // Its edges are taken by a grip of their own, when both dates move and
  // the bar leaves room to take its middle.
  const grips = props.drag?.end !== undefined && width >= 3 * GRIP;
  // What it comes after, said in its name, which starts with the one shown.
  const named = (items: typeof props.after) =>
    items.map((item) => item.label).join(", ");
  const rows = named(props.after);
  const early = named(props.after.filter((item) => props.early?.has(item.id)));
  const fullName =
    props.after.length === 0
      ? undefined
      : early
        ? t`${{ name: props.label }}, comes after ${{ rows }}, starts before ${{ early }} ends`
        : t`${{ name: props.label }}, comes after ${{ rows }}`;
  const range = () => {
    const days = daysOf(shown, props.start, props.end);
    if (!days) return "";
    const a = when.day(dayDate(days.from));
    const b = when.day(dayDate(days.to));
    return a === b ? a : `${a} – ${b}`;
  };
  // On its new line, once that is read, it is where it was let go of.
  const down = saving?.line === props.line ? saving.down : (held?.down ?? 0);
  function release() {
    if (!held) return;
    dragged.current = held.moved;
    setHeld(null);
    const { lane } = held;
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
          setHeld({
            grip: grip === "start" || grip === "end" ? grip : "move",
            from: event.clientX,
            fromY: event.clientY,
            days: 0,
            down: 0,
            lane: null,
            moved: false,
            seen: Object.fromEntries(
              names.flatMap((name) => (name ? [[name, valueOf(name)]] : [])),
            ),
          });
        }}
        onPointerMove={(event) => {
          if (!held) return;
          const pixels = event.clientX - held.from;
          const lanes = held.grip === "move" ? props.lanes : undefined;
          const down = lanes ? event.clientY - held.fromY : 0;
          const moved =
            held.moved ||
            Math.max(Math.abs(pixels), Math.abs(down)) >= DRAG_THRESHOLD;
          const lane = (moved && lanes?.under(event.clientY)) || null;
          const daysOf = lane ? carriedDays : draggedDays;
          const days = moved ? daysOf(pixels, props.perDay) : 0;
          if (
            moved !== held.moved ||
            days !== held.days ||
            down !== held.down
          ) {
            lanes?.onOver(lane);
            setHeld({ ...held, moved, days, down, lane });
          }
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
        )}
        style={{
          left: ((left - props.min) / DAY) * props.perDay,
          width: barTarget(width),
          ...(down === 0 ? {} : { transform: `translateY(${String(down)}px)` }),
        }}
      >
        <span
          className={cn(
            "block h-full truncate rounded-md bg-primary leading-6 text-primary-foreground",
            roomy && "px-2",
            props.format,
            cutBefore && "rounded-l-none",
            cutAfter && "rounded-r-none",
            props.tint && `row-tint-${props.tint}`,
            early && "outline-2 outline-offset-1 outline-danger",
          )}
          style={{ width }}
        >
          {/* Too short for the name, a bar keeps it for a screen reader. */}
          <span className={roomy ? undefined : "sr-only"}>{props.label}</span>
        </span>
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
        {held?.moved ? (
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
