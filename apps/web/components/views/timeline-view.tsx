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
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useRowDrop } from "../../lib/drag";
import { useLocale, useWhen } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useWeekStart } from "../../lib/week";
import type { CatalogColumn, RowItem } from "../../lib/types";

import { dayField, writtenDate } from "../table/field-roles";
import { cellLets } from "../table/cell-lets";
import { useTable, type CellValue } from "../table/table-context";
import { OPEN_LINE, useOpenRowInView } from "./open-row";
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
  draggedDays,
  type BarGrip,
} from "./timeline-drag";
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
  thisMonth,
  type DayField,
} from "./view-days";
import {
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
const SCALE: Record<TimelineScale, number> = { day: 40, week: 12, month: 4 };
const ROW = 36;
/** The axis over the lines, in two lines of its own. */
const HEADER = 40;
/** The least room the name of a part of the axis takes, in pixels. */
const AXIS_NAME = 20;
/** The width of a bar's edge that takes one of its dates, in pixels. */
const GRIP = 6;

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
  const period = timelinePeriod(props.focus, scale);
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
  const lastDay = new Date(
    period.next.getFullYear(),
    period.next.getMonth(),
    0,
  );
  const periodLabel =
    scale === "day"
      ? new Intl.DateTimeFormat(intl, {
          month: "long",
          year: "numeric",
        }).format(period.first)
      : scale === "week"
        ? new Intl.DateTimeFormat(intl, {
            month: "short",
            year: "numeric",
          }).formatRange(period.first, lastDay)
        : new Intl.DateTimeFormat(intl, { year: "numeric" }).format(
            period.first,
          );
  const step = (direction: -1 | 1) =>
    props.onFocus(shiftPeriod(props.focus, scale, direction));
  // A row without a date takes the day it is dropped on, and its start
  // alone is written: an end it already has stays.
  const written = props.canEdit ? writtenDate(startColumn) : undefined;
  const datable = (row: RowItem) =>
    written !== undefined && cellLets(row, startColumn, table.states);
  function place(rowId: string, day: string) {
    const row = undated.rows.find((item) => item.id === rowId);
    if (!row || !written || !datable(row)) return;
    void undated.place(row, {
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
          onClick={() => props.onFocus(thisMonth())}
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
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            {t`Scale`}
            <Select
              className="h-7 w-28 text-xs"
              value={scale}
              onChange={(event) =>
                props.onPatch({
                  timelineScale: timelineScale(event.target.value),
                })
              }
            >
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
    /** A row of the list beside was dropped on a day of the axis. */
    onPlace: ((rowId: string, day: string) => void) | undefined;
  },
) {
  const { locale } = useLocale();
  const table = useTable();
  const { startColumn, endColumn, dependency, scale, period } = props;
  const start = dayField(startColumn);
  const end = endColumn && dayField(endColumn);
  const titleColumn = props.config.titleColumn;
  const title = useRowTitle(titleColumn);
  const titleFormat = useTitleFormat(titleColumn);
  // The column of names beside the axis (its own pane: bars never sit under it).
  const names = namesWidth(useNarrowScreen());
  const weekStart = useWeekStart();
  const scrollRef = useRef<HTMLDivElement>(null);
  const namesScrollRef = useRef<HTMLDivElement>(null);
  // A bar moves when its start is a date the row holds; its edges move
  // when its end is one too, another field than the start.
  const startMoves = props.canEdit ? writtenDate(startColumn) : undefined;
  const endMoves =
    startMoves && end?.name !== start.name ? writtenDate(endColumn) : undefined;
  const drag = startMoves ? { start: startMoves, end: endMoves } : undefined;
  // A bar stays put where the reader may not change every date it would.
  const dates = [startColumn, endMoves ? endColumn : undefined];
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
    count: props.total,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 10,
  });
  // The day a row carried from the list beside would take.
  const when = useWhen();
  const sheetRef = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<number | null>(null);
  const { onPlace } = props;
  const { dropProps } = useRowDrop(
    sheetRef,
    (rowId, _from, at) =>
      onPlace?.(rowId, dayAcross(at.across, perDay, period).day),
    {
      enabled: onPlace !== undefined,
      onOver: (at) => setOver(at ? at.across : null),
    },
  );
  const target = over === null ? null : dayAcross(over, perDay, period);
  const lines = virtualizer.getVirtualItems();
  useOpenRowInView(props.indexOfRow, (place) => {
    virtualizer.scrollToIndex(place, { align: "auto" });
  });
  const first = lines[0]?.index ?? 0;
  const last = lines.at(-1)?.index ?? 0;
  const { ensure } = props;
  useEffect(() => {
    if (lines.length > 0) ensure(first, last);
  }, [ensure, first, last, lines.length]);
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
    scale === "day" ? { weekday: "narrow" } : { month: "short" },
  );
  // Over a year they would be a stripe every few pixels.
  const weekends =
    scale === "month" ? [] : weekendsOf(period.from, period.days);
  const today = min + todayIn * DAY;
  const height = HEADER + virtualizer.getTotalSize();
  // The lines on screen, with what each comes after: a row drawn or not,
  // further up, or of another period.
  const linked = lines.flatMap((line) => {
    const row = props.rowAt(line.index);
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
            className="sticky top-0 z-sticky border-b border-border bg-card"
            style={{ height: HEADER }}
          />
          {lines.map((line) => {
            const row = props.rowAt(line.index);
            return (
              <div
                key={row?.id ?? line.key}
                className="absolute left-0 w-full"
                style={{ top: HEADER + line.start, height: ROW }}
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
        className="min-h-0 flex-1 overflow-auto"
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
          {lines.map((line) => {
            const row = props.rowAt(line.index);
            return (
              <div
                // By its row: one held stays in hand when others move.
                key={row?.id ?? line.key}
                className="absolute left-0 w-full border-b border-border/60"
                style={{ top: HEADER + line.start, height: ROW }}
              >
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
                    onOpen={() => table.openRecord(row.id)}
                    drag={dragOf(row)}
                    onMove={async (values, seen) => {
                      await table.updateCells([
                        { rowId: row.id, values, seen },
                      ]);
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
type Held = {
  grip: BarGrip;
  /** Where the pointer was pressed, in the page's pixels. */
  from: number;
  days: number;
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
  onOpen: () => void;
  /** The fields a drag writes; unset when the bar cannot move. */
  drag: { start: BarField; end: BarField | undefined } | undefined;
  onMove: (
    values: Record<string, string>,
    seen: Record<string, CellValue>,
  ) => Promise<void>;
}) {
  const { t } = useLingui();
  const when = useWhen();
  const [held, setHeld] = useState<Held | null>(null);
  // Drawn where it was dropped until the write is taken or refused.
  const [saving, setSaving] = useState<Record<string, string> | null>(null);
  // A press that became a drag does not open the row when it ends.
  const dragged = useRef(false);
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
  const shown = { ...props.row, ...(saving ?? moving ?? {}) };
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
  function release() {
    if (!held) return;
    dragged.current = held.moved;
    setHeld(null);
    if (!moving) return;
    const seen = Object.fromEntries(
      Object.keys(moving).map((name) => [
        name,
        ownValue(held.seen, name) ?? null,
      ]),
    );
    setSaving(moving);
    void props.onMove(moving, seen).finally(() => setSaving(null));
  }
  // The button is what opens the row, never narrower than a pointer's
  // target; the bar inside it is as wide as its days. A mouse or a pen
  // drags it; a finger scrolls the timeline, and the row's panel edits
  // its dates from the keyboard.
  return (
    // Its days: where a pointer rests, and read after its name.
    <Tooltip content={range()}>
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
            days: 0,
            moved: false,
            seen: Object.fromEntries(
              names.flatMap((name) => (name ? [[name, valueOf(name)]] : [])),
            ),
          });
        }}
        onPointerMove={(event) => {
          if (!held) return;
          const pixels = event.clientX - held.from;
          const moved = held.moved || Math.abs(pixels) >= DRAG_THRESHOLD;
          const days = moved ? draggedDays(pixels, props.perDay) : 0;
          if (moved !== held.moved || days !== held.days) {
            setHeld({ ...held, moved, days });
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
        )}
        style={{
          left: ((left - props.min) / DAY) * props.perDay,
          width: barTarget(width),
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
            {range()}
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
}
