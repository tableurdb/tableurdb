import {
  canDateBy,
  endField,
  ownValue,
  rowHidden,
  startField,
} from "@tableurdb/core";
import { Button, cn, Loading, SkeletonText, Tooltip } from "@tableurdb/ui";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import {
  type ComponentProps,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { type DropPoint, useRowDrag, useRowDrop } from "../../lib/drag";
import { useLocale } from "../../lib/i18n";
import { useKeptPlace } from "../../lib/kept-places";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useTRPC } from "../../lib/trpc";
import { useWeekStart } from "../../lib/week";
import type { RowsQuery } from "../grid/use-rows";
import { LoadFailed } from "../shell/load-failed";
import { grants, type RowItem } from "../../lib/types";
import { dayField, writtenDate } from "../table/field-roles";
import { cellLets, fieldTakesChanges } from "../table/cell-lets";
import { useTable } from "../table/table-context";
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
import { CalendarFeedButton } from "./calendar-feed";
import { cardColumns } from "./card-fields";
import { intlLocale } from "../../lib/format";
import { droppedOnDay } from "./calendar-drop";
import { useOpenRowDays, useOpenRowInView } from "./open-row";
import { tracedDates } from "./calendar-trace";
import {
  type Along,
  type PagePoint,
  pagePoint,
  pressedFree,
  usePageDrag,
  usePressedTwice,
} from "./page-drag";
import { RowSays } from "./row-says";
import { StretchEdge, useStretch } from "./stretch-edge";
import {
  dayHours,
  dayRoom,
  droppedAtMinute,
  endAlongHours,
  endInstant,
  instantAt,
  landsAt,
  pressedMinute,
  whenSaid,
  WHOLE_DAY,
} from "./calendar-hours";
import {
  ChosenDay,
  DAY_ROWS,
  DayCell,
  DayCount,
  DayRowNames,
  EventChip,
  MonthPage,
  MoreOfDay,
  NAMED_ON_DAY,
  OnWeekends,
  RowsPastPage,
  PeriodSteps,
  ScalePicker,
  stepToDay,
  useTodayBrought,
  Weekdays,
  WeekendsChoice,
  type DayStop,
} from "./calendar-parts";
import {
  calendarPeriod,
  calendarScale,
  daysShown,
  holdsDay,
  openedOn,
  rowsUndrawn,
  showsWeekends,
  type CalendarScale,
} from "./calendar-period";
import {
  bringMinute,
  eventRoom,
  hourPlace,
  HoursDay,
  HoursPage,
  hoursSaid,
  LandingLine,
  NewRowHours,
  NowLine,
} from "./hours-page";
import { datesMayGo, datesOff, withPlaced } from "./undated-rows-model";
import {
  UndatedButton,
  UndatedList,
  useUndatedRows,
  type UndatedRead,
} from "./undated-rows";
import {
  dayDate,
  daysOf,
  dayToAdd,
  dayValue,
  inDayOrder,
  lastDrawn,
  minuteInDay,
  onlyEnds,
  partOn,
  rowsByDay,
  undrawnOnDay,
  type DatedRow,
  type DayPart,
} from "./view-days";

/** A row on a day, with the edge its end is dragged by. */
const EDGED = "relative flex shrink-0 flex-col";

/** The rows of one day, read when its count is opened. */
function DayRows(props: {
  tableId: string;
  query: RowsQuery;
  dayName: string;
  title: (row: RowItem) => string;
  timeOf: (row: RowItem) => string;
  /** The rows in the order the day draws them. */
  inOrder: (rows: readonly RowItem[]) => readonly RowItem[];
  onOpened: () => void;
}) {
  const api = useTRPC();
  const table = useTable();
  const read = useQuery(
    api.rows.read.queryOptions({
      ...props.query,
      tableId: props.tableId,
      offset: 0,
      limit: DAY_ROWS,
    }),
  );
  const rows = props.inOrder(read.data?.rows ?? []);
  return (
    <DayRowNames
      dayName={props.dayName}
      read={read}
      rows={rows}
      total={read.data?.total ?? rows.length}
      title={props.title}
      timeOf={props.timeOf}
      onOpen={(row) => {
        props.onOpened();
        table.openRecord(row.id);
      }}
    />
  );
}

/**
 * The rows of a day that the calendar does not draw: how many, and the way
 * to them. A day draws a few rows, and may hold rows the calendar's page
 * did not read at all: its count opens them as the database gives them.
 */
function MoreRows(props: {
  more: number;
  tableId: string;
  query: RowsQuery | undefined;
  dayName: string;
  title: (row: RowItem) => string;
  timeOf: (row: RowItem) => string;
  /** The rows in the order the day draws them. */
  inOrder: (rows: readonly RowItem[]) => readonly RowItem[];
}) {
  const query = props.query;
  return (
    <MoreOfDay more={props.more} dayName={props.dayName}>
      {query
        ? (close) => (
            <DayRows
              tableId={props.tableId}
              query={query}
              dayName={props.dayName}
              title={props.title}
              timeOf={props.timeOf}
              inOrder={props.inOrder}
              onOpened={close}
            />
          )
        : undefined}
    </MoreOfDay>
  );
}

/** A row on one of its days: it opens its row, and is carried to another. */
function Event({
  row,
  label,
  time,
  draggable,
  tint,
  format,
  day,
  part,
  joined,
  lines,
  ends,
  says,
  onPressed,
}: {
  row: RowItem;
  label: string;
  /** The hour it starts at, for a field that keeps one. */
  time: string;
  draggable: boolean;
  tint?: string | undefined;
  format: string;
  /** The day it is drawn on: a row of several days is taken by one of them. */
  day: string;
  part?: DayPart | undefined;
  /** Drawn in a day of the month: a row that goes on reaches the day's edge. */
  joined?: boolean;
  /** Drawn along the hours, with room for as many lines. */
  lines?: number;
  /** Its day is the one it ends on, and it does not say when it starts. */
  ends: boolean;
  /** What it tells where it is pointed at. */
  says: React.ReactNode;
  /** Told of its row, just before it opens. */
  onPressed: (rowId: string) => void;
}) {
  const table = useTable();
  // By mouse or touch; from the keyboard, the date is edited in the record.
  const ref = useRef<HTMLButtonElement>(null);
  const { dragProps, isDragging } = useRowDrag(row.id, label, draggable, {
    list: day,
    index: 0,
    byTopOf: lines === undefined ? undefined : ref,
  });
  return (
    <Tooltip content={says}>
      <EventChip
        ref={ref}
        {...dragProps}
        label={label}
        time={time}
        part={part}
        joined={joined}
        lines={lines}
        tint={tint}
        format={format}
        ends={ends}
        style={isDragging ? { opacity: 0.5 } : undefined}
        onClick={(event) => {
          event.stopPropagation();
          onPressed(row.id);
          table.openRecord(row.id);
        }}
      />
    </Tooltip>
  );
}

/**
 * The chosen day's rows, under the month on a phone: each opens its row,
 * and may be carried to another day. The rows the month's page did not
 * read are counted, and opened.
 */
function ChosenRows(props: {
  name: string;
  day: string;
  rows: readonly RowItem[];
  more: number;
  /** It may have rows that were neither read nor counted. */
  uncounted: boolean;
  tableId: string;
  query: RowsQuery | undefined;
  title: (row: RowItem) => string;
  timeOf: (row: RowItem, day: string) => string;
  inOrder: (rows: readonly RowItem[]) => readonly RowItem[];
  /** A row's event on a day, as its page draws it. */
  eventOf: (row: RowItem, day: string) => ComponentProps<typeof Event>;
  onCreate: (() => void) | undefined;
}) {
  const { t } = useLingui();
  return (
    <ChosenDay
      name={props.name}
      empty={props.rows.length === 0 && props.more === 0 && !props.uncounted}
    >
      {props.rows.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {props.rows.map((row) => (
            <li key={row.id}>
              <Event {...props.eventOf(row, props.day)} />
            </li>
          ))}
        </ul>
      ) : null}
      <MoreRows
        more={props.more}
        tableId={props.tableId}
        query={props.query}
        dayName={props.name}
        title={props.title}
        timeOf={(row) => props.timeOf(row, props.day)}
        inOrder={props.inOrder}
      />
      {props.onCreate ? (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          onClick={props.onCreate}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t`Add a row`}
        </Button>
      ) : null}
    </ChosenDay>
  );
}

/** Whether a double click is of the day it falls on, by both its clicks. */
type PressedTwice = ReturnType<typeof usePressedTwice>;

/** A day was pressed where it is free: a row may be drawn from there. */
type OnTrace = (event: PointerEvent<HTMLElement>, along: Along) => void;

/** An event was dropped on a day: row `rowId`, taken on `from`. */
type OnMove = (rowId: string, day: string, from: string | undefined) => void;

/** A row is drawn from where a mouse or a pen presses a free day. */
function drawsFrom(onTrace: OnTrace | undefined, along: Along) {
  return (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || event.pointerType === "touch") return;
    if (pressedFree(event)) onTrace?.(event, along);
  };
}

/** A day of the month's page: it takes the rows carried to it. */
function Day({
  onCreate,
  pressedTwice,
  onTrace,
  onMove,
  traced,
  children,
  ...cell
}: Omit<DayStop, "onEnter"> & {
  inMonth: boolean;
  /** The day chosen for "Add a row" from the toolbar. */
  picked: boolean;
  weekends: boolean;
  children: React.ReactNode;
  onCreate?: (() => void) | undefined;
  pressedTwice: PressedTwice;
  onTrace?: OnTrace | undefined;
  /** The row being drawn takes this day. */
  traced: boolean;
  onMove: OnMove;
  /** A phone's day: its rows are counted, and listed under the month. */
  short?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { dropProps, isDropTarget } = useRowDrop(ref, (rowId, from) =>
    onMove(rowId, cell.day, from),
  );
  return (
    <DayCell
      {...dropProps}
      {...cell}
      onDoubleClick={(event) => {
        if (pressedTwice(event)) onCreate?.();
      }}
      onPointerDown={drawsFrom(onTrace, "days")}
      ref={ref}
      lit={isDropTarget || traced}
      onEnter={onCreate}
    >
      {children}
    </DayCell>
  );
}

/**
 * A day drawn by its hours: a row dropped over them keeps its own, one
 * dropped along them starts where it is dropped.
 */
function HoursColumn({
  onCreate,
  onCreateAt,
  pressedTwice,
  onTrace,
  traced,
  onMove,
  onMoveTo,
  landsAt,
  hours,
  ...day
}: Omit<
  React.ComponentProps<typeof HoursDay>,
  "onEnter" | "lit" | "top" | "hours"
> & {
  onCreate?: (() => void) | undefined;
  onCreateAt?: ((minute: number) => void) | undefined;
  pressedTwice: PressedTwice;
  onTrace?: OnTrace | undefined;
  /** The row being drawn stands over this day's hours. */
  traced: boolean;
  onMove: OnMove;
  /**
   * An event was dropped `down` pixels from midnight; `from` is the day it was
   * taken on when it was carried from along its hours.
   */
  onMoveTo: (
    rowId: string,
    day: string,
    down: number,
    from: string | undefined,
  ) => void;
  /** The minute the row carried over this day would start at. */
  landsAt: (at: DropPoint) => number;
  hours: boolean;
}) {
  const topRef = useRef<HTMLDivElement>(null);
  const hoursRef = useRef<HTMLDivElement>(null);
  const [landing, setLanding] = useState<number | null>(null);
  const top = useRowDrop(topRef, (rowId, from) => onMove(rowId, day.day, from));
  const along = useRowDrop(
    hoursRef,
    (rowId, from, at) =>
      onMoveTo(rowId, day.day, at.down, at.byTop ? from : undefined),
    {
      enabled: hours,
      onOver: (at) => setLanding(at ? landsAt(at) : null),
    },
  );
  return (
    <HoursDay
      {...day}
      onEnter={onCreate}
      lit={top.isDropTarget || traced}
      top={{
        ...top.dropProps,
        onDoubleClick: (event) => {
          if (pressedTwice(event)) onCreate?.();
        },
        onPointerDown: drawsFrom(onTrace, "days"),
        ref: topRef,
      }}
      hours={
        hours
          ? {
              ...along.dropProps,
              ref: hoursRef,
              onPointerDown: drawsFrom(onTrace, "hours"),
              onDoubleClick: (event) => {
                if (!pressedTwice(event)) return;
                const { top } = event.currentTarget.getBoundingClientRect();
                onCreateAt?.(pressedMinute(event.clientY - top));
              },
            }
          : undefined
      }
    >
      {day.children}
      {landing === null ? null : <LandingLine minute={landing} />}
    </HoursDay>
  );
}

export function CalendarView(
  props: ViewProps & {
    /** The period's rows are being read: its days wait for them. */
    loading: boolean;
    /** Today, as the field that places the rows counts its days. */
    today: string;
    /** A day of the period shown. */
    focus: string;
    /** Opens the calendar on a day's period; on today's without one. */
    onFocus: (day: string | undefined) => void;
    /** Day chosen for the toolbar's "Add a row", as a date field keeps it. */
    pickedDay: string | null;
    onPickDay: (day: string) => void;
    /** The view, for its private iCal feed. */
    viewId?: string;
    /** The rows on weekends alone, counted by the database as `counts` are. */
    weekendCount?: number | undefined;
    /** Read, they do not say what each day holds: it counts the rows drawn. */
    uncounted?: boolean;
    /** The days' counts could not be read: a day then counts the rows drawn. */
    countsFailed?: boolean;
    countsError?: unknown;
    /** What reads the rows no day holds. */
    undated: UndatedRead;
  },
) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const table = useTable();
  const undated = useUndatedRows(props.undated);
  const pageRef = useRef<HTMLDivElement>(null);
  // A phone's day is too narrow to name its rows: it counts them, and the
  // chosen day lists them under the month.
  const narrow = useNarrowScreen();
  const titleColumn = props.config.titleColumn;
  const title = useRowTitle(titleColumn);
  const titleFormat = useTitleFormat(titleColumn);
  const dated = props.allColumns.filter(canDateBy);
  const start = startField(props.config, props.allColumns);
  const scale = calendarScale(props.config.calendarScale);
  const weekStart = useWeekStart();
  const period = calendarPeriod(props.focus, scale, weekStart);
  // Where a row ends, when the view names another date for it: the row is
  // then on every day from its start to that one.
  const named = endField(props.config, props.allColumns);
  const end = named && named.name !== start?.name ? named : undefined;
  // A phone has no room for a week's hours: its days are squares there, as a
  // month's, over the rows of the one chosen.
  const squares = scale === "month" || (scale === "week" && narrow);
  const placing = start && dayField(start);
  const endCell = end ? dayField(end) : undefined;
  const endDay =
    squares || !placing ? endCell : endAlongHours(placing, endCell);
  // Its last day is dragged by its edge, to last longer or less.
  const stretch = useStretch({
    start: placing,
    end: endDay,
    onStretch: (row, values) => {
      const seen = Object.fromEntries(
        Object.keys(values).map((name) => {
          const had = ownValue(row, name);
          return [name, typeof had === "string" ? had : null];
        }),
      );
      void table.updateCells([{ rowId: row.id, values, seen }]);
    },
  });
  // One comes back where one was: to the weeks in sight of each month, and to
  // the hours, which stay from one week to the next.
  const { goesItself } = useKeptPlace({
    at: squares
      ? props.placeOf
      : props.placeOf && { view: props.placeOf.view, reading: "hours" },
    scroller: pageRef,
    topLine: () => Math.round(pageRef.current?.scrollTop ?? 0),
    goTo: (top) => {
      if (props.loading) return false;
      pageRef.current?.scrollTo({ top });
      return true;
    },
    opensItself: !squares,
  });
  useOpenRowDays(
    period.drawn,
    (row) => (placing ? daysOf(row, placing, endDay) : null),
    (day) => props.onFocus(openedOn(day, scale, props.today, weekStart)),
  );
  // By the week and by the day, the hour it starts at is in sight; null for one
  // that stands over the hours, which is. Pressed on its event, it stays there.
  const [pressed, setPressed] = useState<string>();
  if (pressed !== undefined && pressed !== table.openRowId) {
    setPressed(undefined);
  }
  // How far down one was as a row was asked for: gone on from there, one stays
  // where one is as it arrives.
  const askedAt = useRef<number | null>(null);
  useOpenRowInView(
    (rowId) => {
      if (squares || props.loading || !placing) return undefined;
      const row = props.rows.find(({ id }) => id === rowId);
      const on = row && daysOf(row, placing, endDay);
      const day = daysShown(period.drawn).find(
        (day) => on && holdsDay(on, day),
      );
      if (!row || !day) return undefined;
      const room = { over: 1, beside: 1 };
      const { timed } = dayHours([row], day, placing, endDay, room);
      return timed[0]?.from ?? null;
    },
    (minute, rowId) => {
      if (minute === null || pressed === rowId) return;
      const asked = askedAt.current;
      if (asked !== null && asked !== pageRef.current?.scrollTop) return;
      goesItself();
      bringMinute(pageRef.current, minute, asked !== null);
    },
  );
  const onTheirWay = (props.coming ?? []).length > 0;
  useEffect(() => {
    askedAt.current = onTheirWay ? (pageRef.current?.scrollTop ?? null) : null;
  }, [onTheirWay]);
  const bringToday = useTodayBrought(pageRef, props.today, props.loading);
  const tracedOn = (
    what: { from: PagePoint; along: Along },
    to: PagePoint | null,
  ) =>
    to && placing && endDay
      ? tracedDates({ ...what, to, start: placing, end: endDay })
      : null;
  const pressedTwice = usePressedTwice();
  // Drawn on free days or down free hours, a row is added with both dates.
  const trace = usePageDrag<{ from: PagePoint; along: Along }>((what, at) => {
    const values = tracedOn(what, at);
    if (values) void props.onCreate(values, true);
    return values !== null;
  });
  if (!start || !placing) {
    // A date is there, kept in TableurDB beside a client's rows: it
    // cannot choose the rows of a month, and another one would not either.
    return props.allColumns.some(
      (column) => column.kind === "date" || column.kind === "datetime",
    ) ? (
      <ViewSetupPrompt
        title={t`A field kept in TableurDB cannot place the rows of a live client table on a calendar.`}
        description={t`A calendar needs a date field that the client's database holds.`}
      />
    ) : (
      <ViewSetupPrompt
        title={t`Add a date field to show the calendar.`}
        onAddField={
          props.onOpenFieldEditor && (() => props.onOpenFieldEditor?.("date"))
        }
      />
    );
  }
  const startDay = placing;
  const editable = props.canEdit && writtenDate(start) !== undefined;
  // A row carried to another day keeps its length: its end moves with its
  // start, unless the table works that end out.
  const endMoves = writtenDate(end) !== undefined;
  // A day takes the rows whose dates the reader may change, both of them. A
  // start kept from them on a row reads empty: its end stays where it is, which
  // could be put before a start they never saw.
  const stretchable = (row: RowItem) =>
    props.canEdit &&
    end !== undefined &&
    endMoves &&
    !rowHidden(row, start.name) &&
    cellLets(row, end, table.states);
  // One that only ends is carried by its end.
  const movable = (row: RowItem) =>
    onlyEnds(row, startDay, endDay)
      ? stretchable(row)
      : editable &&
        cellLets(row, start, table.states) &&
        (!end || !endMoves || cellLets(row, end, table.states));
  const addable = props.canAdd && writtenDate(start) !== undefined;
  const hidden = props.config.hideWeekends === true;
  const weekends = showsWeekends(scale, hidden);
  const days = daysShown(period.drawn, weekends);
  const hideWeekends = (hide: boolean) =>
    props.onPatch({ hideWeekends: hide ? true : null });
  // A row without a date takes the day it is dropped on, as its start.
  const datable = (row: RowItem) =>
    editable && cellLets(row, start, table.states);
  const stretched = stretch.held?.row;
  const byDay = rowsByDay(
    withPlaced(props.rows, undated.placing).map((row) =>
      row.id === stretched?.id ? stretched : row,
    ),
    startDay,
    endDay,
    period.drawn,
  );
  const ordered = (props.config.sort?.length ?? 0) > 0;
  const inOrder = (read: readonly RowItem[]) =>
    ordered ? read : inDayOrder(read, startDay, endDay);
  const rowsOf = (day: string) => inOrder(byDay.get(day) ?? []);
  const partOf = (row: RowItem, day: string) =>
    partOn(daysOf(row, startDay, endDay), day);
  const todayKey = props.today;
  // The day "Add a row" would take is where the keyboard enters the page.
  const tabStop = dayToAdd(period.own, todayKey, props.pickedDay, weekends);
  function stepDay(index: number, by: number) {
    const key = stepToDay(pageRef.current, days, period.own, index, by);
    if (key) props.onPickDay(key);
  }
  /** Another scale opens on the day chosen, on today or on the first shown. */
  function onScale(next: CalendarScale) {
    const from = dayToAdd(period.own, todayKey, props.pickedDay);
    props.onPatch({ calendarScale: next });
    props.onFocus(openedOn(from, next, todayKey, weekStart));
    if (props.pickedDay === from) props.onPickDay(from);
  }
  function move(rowId: string, day: string, from: string | undefined) {
    const row = props.rows.find((item) => item.id === rowId);
    // Emptied here, a row is among those read until the view reads again: it
    // is one of the list.
    if (!row || !daysOf(row, startDay, endDay)) {
      const waiting = undated.rows.find((item) => item.id === rowId);
      if (waiting && start && datable(waiting)) {
        void undated.place(waiting, {
          [start.name]: dayValue(day, startDay, null),
        });
      }
      return;
    }
    const values = droppedOnDay({
      row,
      day,
      takenOn: from,
      start: startDay,
      end: endDay,
      endMoves,
    });
    if (values) void table.updateCells([{ rowId: row.id, values }]);
  }
  function moveTo(
    rowId: string,
    day: string,
    down: number,
    takenOn: string | undefined,
  ) {
    const row = props.rows.find((item) => item.id === rowId);
    const waiting = undated.rows.find((item) => item.id === rowId);
    if (row) {
      const values = droppedAtMinute({
        row,
        day,
        takenOn,
        down,
        start: startDay,
        end: endMoves ? endDay : undefined,
      });
      if (values) void table.updateCells([{ rowId: row.id, values }]);
    } else if (waiting && datable(waiting)) {
      const values = droppedAtMinute({
        row: waiting,
        day,
        down,
        start: startDay,
      });
      if (values) void undated.place(waiting, values);
    }
  }
  /** A row of the days, and what takes it off them if the reader may. */
  const offDays = (rowId: string) => {
    const row = props.rows.find(({ id }) => id === rowId);
    const values =
      row &&
      datesOff(row, [start, end], (date) => cellLets(row, date, table.states));
    return values ? { row, values } : null;
  };
  const drop = {
    takes: (rowId: string) => offDays(rowId) !== null,
    onTake: (rowId: string) => {
      const taken = offDays(rowId);
      if (taken) void undated.takeOff(taken.row, taken.values);
    },
  };
  const intl = intlLocale(locale);
  const dayName = new Intl.DateTimeFormat(intl, { dateStyle: "full" });
  const createOn = (day: string) =>
    addable
      ? () =>
          void props.onCreate({ [start.name]: dayValue(day, startDay, null) })
      : undefined;
  const createAt = (day: string) =>
    addable
      ? (minute: number) =>
          void props.onCreate({
            [start.name]: instantAt(day, minute, startDay),
          })
      : undefined;
  // A calendar without an end has nothing to draw: a row is of one day.
  const onTrace =
    addable && end && endMoves && fieldTakesChanges(end)
      ? (event: PointerEvent<HTMLElement>, along: Along) => {
          const from = pagePoint(event.clientX, event.clientY);
          if (from) trace.take({ from, along });
        }
      : undefined;
  // The row being drawn, and those on their way.
  const coming = props.coming ?? [];
  const drawing = trace.held && tracedOn(trace.held.what, trace.held.at);
  const drawn = drawing ? [...coming, drawing] : coming;
  const drawnOn = (day: string) =>
    drawn.filter((row) => {
      const days = daysOf(row, startDay, endDay);
      return days !== null && holdsDay(days, day);
    });
  /** Where each stands along a day's hours, or that it stands over them. */
  const drawnAlong = (day: string) => {
    const placed = drawnOn(day).map(
      (row) =>
        dayHours([row], day, startDay, endDay, { over: 1, beside: 1 }).timed[0],
    );
    return {
      along: placed.filter((row) => row !== undefined),
      over: placed.includes(undefined),
    };
  };
  const hour = new Intl.DateTimeFormat(intl, {
    timeStyle: "short",
    timeZone: startDay.zone,
  });
  // The hour a row starts at is said on the day it starts.
  const timeOf = (row: RowItem, day: string) => {
    const value = row[start.name as keyof RowItem];
    return startDay.withTime &&
      typeof value === "string" &&
      (partOf(row, day)?.day ?? 1) === 1
      ? hour.format(new Date(value))
      : "";
  };
  const hoursText = (row: DatedRow, roomy: boolean) =>
    hoursSaid({
      hour,
      starts: String(row[start.name]),
      ends: endInstant(row, startDay, endDay),
      roomy,
    });
  const chosen = rowsOf(tabStop);
  const hoursOf = (day: string) =>
    dayHours(
      rowsOf(day),
      day,
      startDay,
      endDay,
      dayRoom(days.length, startDay.withTime),
    );
  /** What the keyboard and a screen reader find a day by. */
  const stopOf = (day: string, index: number) => ({
    day,
    name: dayName.format(dayDate(day)),
    today: day === todayKey,
    tabStop: day === tabStop,
    onStep: (by: number) => stepDay(index, by),
  });
  // Its name and its dates are said already.
  const unsaid = [start.name, end?.name ?? "", titleColumn ?? ""];
  const told = cardColumns(props.config, props.columns, unsaid);
  const says = (row: RowItem) => (
    <RowSays
      row={row}
      name={title(row)}
      when={whenSaid(row, startDay, endDay, intl)}
      ends={onlyEnds(row, startDay, endDay)}
      columns={told}
      people={table.people}
    />
  );
  /** A row's event on a day, wherever that day draws it. */
  const eventOf = (row: RowItem, day: string) => ({
    row,
    label: title(row),
    time: timeOf(row, day),
    draggable: movable(row),
    tint: props.tintOf?.(row),
    format: titleFormat(row),
    day,
    part: partOf(row, day),
    ends: onlyEnds(row, startDay, endDay),
    says: says(row),
    onPressed: setPressed,
  });
  /** The edge a row is stretched by, on the last of the days it is drawn. */
  const edgeOf = (row: RowItem, day: string, along: "days" | "hours") => {
    const covered = daysOf(row, startDay, endDay);
    const last = covered !== null && lastDrawn(covered, weekends) === day;
    return last && stretchable(row) ? (
      <StretchEdge along={along} onTake={() => stretch.take(row, along, day)} />
    ) : null;
  };
  /** The minute a row stretched along the hours would end at, on its day. */
  const endsAt = (day: string) => {
    if (!stretched || stretch.held?.along !== "hours") return null;
    const ends = endInstant(stretched, startDay, endDay);
    if (!ends || daysOf(stretched, startDay, endDay)?.to !== day) return null;
    return minuteInDay(ends, startDay) || WHOLE_DAY;
  };
  /** The rows of a day it does not draw, given how many of those read it does. */
  const moreOf = (day: string, drawn: number | null) => (
    <MoreRows
      more={
        drawn === null
          ? 0
          : undrawnOnDay(props.counts?.get(day), rowsOf(day).length, drawn)
      }
      tableId={table.table.id}
      query={props.dayQuery?.(day)}
      dayName={dayName.format(dayDate(day))}
      title={title}
      timeOf={(row) => timeOf(row, day)}
      inOrder={inOrder}
    />
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-1.5 max-md:gap-2 max-md:px-3">
        <PeriodSteps
          day={props.focus}
          scale={scale}
          onDay={(day) => {
            props.onFocus(day && openedOn(day, scale, todayKey, weekStart));
            if (!day) bringToday();
          }}
        />
        <ViewChoices>
          <ScalePicker scale={scale} onScale={onScale} />
          {scale === "day" ? null : (
            <WeekendsChoice hidden={hidden} onHidden={hideWeekends} />
          )}
          <ColumnPicker
            label={t`Date`}
            value={start.name}
            columns={dated}
            onChange={(value) => props.onPatch({ startColumn: value })}
          />
          {dated.length > 1 ? (
            // With a date to end on, a row is on each of its days.
            <ColumnPicker
              label={t`End`}
              value={end?.name}
              columns={dated.filter((column) => column.name !== start.name)}
              allowNone
              onChange={(value) => props.onPatch({ endColumn: value })}
            />
          ) : null}
          <TitlePicker
            label={t`Row title`}
            value={titleColumn}
            columns={props.columns}
            onPatch={props.onPatch}
          />
          <CardFieldsPicker
            columns={props.columns}
            exclude={unsaid}
            value={props.config.cardFields}
            onChange={(next) => props.onPatch({ cardFields: next })}
            pointedAt
          />
        </ViewChoices>
        <RowsPastPage
          read={props.rows.length}
          total={props.total}
          counted={props.uncounted !== true}
        />
        {props.loading ? (
          <Loading className="w-24">
            <SkeletonText lines={1} />
          </Loading>
        ) : null}
        <div className="ml-auto flex items-center gap-2 max-md:gap-1">
          <OnWeekends
            rows={
              weekends ? 0 : (props.weekendCount ?? rowsUndrawn(byDay, days))
            }
            atLeast={
              props.weekendCount === undefined &&
              props.total > props.rows.length
            }
            onShow={() => hideWeekends(false)}
          />
          <UndatedButton undated={undated} />
          {/* A feed takes rows out: only for whoever may. */}
          {props.viewId && grants(table.table.role, "data.export") ? (
            <CalendarFeedButton
              viewId={props.viewId}
              columns={props.allColumns}
            />
          ) : null}
        </div>
      </div>
      {props.countsFailed ? (
        <div className="border-b border-border px-4 py-2">
          <LoadFailed error={props.countsError} part />
        </div>
      ) : null}
      {undated.error && !undated.open ? (
        <div className="border-b border-border px-4 py-2">
          <LoadFailed error={undated.error} part />
        </div>
      ) : null}
      <div
        className={cn(
          "flex",
          squares ? "min-h-0 flex-1" : VIEW_BODY,
          stretch.held &&
            (stretch.held.along === "days"
              ? "[&_*]:cursor-ew-resize"
              : "[&_*]:cursor-ns-resize"),
          // Drawn over, the days' own words are not chosen.
          trace.held && "select-none",
        )}
      >
        {/* A phone has room for the month or for the list, not for both. */}
        {narrow && undated.open ? null : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {squares ? (
              <>
                <Weekdays weekends={weekends} />
                <MonthPage
                  ref={pageRef}
                  busy={props.loading}
                  weekends={weekends}
                  short={narrow}
                >
                  {days.map((key, index) => {
                    const inMonth = holdsDay(period.own, key);
                    const read = rowsOf(key);
                    return (
                      <Day
                        {...stopOf(key, index)}
                        key={key}
                        inMonth={inMonth}
                        weekends={weekends}
                        // On a phone the chosen day is the one listed, picked
                        // or not.
                        picked={
                          narrow ? key === tabStop : props.pickedDay === key
                        }
                        short={narrow}
                        // On a phone anyone picks a day, to read its rows.
                        {...((editable || addable || narrow) && inMonth
                          ? { onPick: () => props.onPickDay(key) }
                          : {})}
                        onMove={move}
                        onCreate={createOn(key)}
                        pressedTwice={pressedTwice}
                        onTrace={onTrace}
                        traced={drawnOn(key).length > 0}
                      >
                        {narrow ? (
                          <DayCount
                            total={props.counts?.get(key) ?? read.length}
                          />
                        ) : null}
                        {(narrow ? [] : read.slice(0, NAMED_ON_DAY)).map(
                          (row) => (
                            <div key={row.id} className={EDGED}>
                              <Event {...eventOf(row, key)} joined />
                              {edgeOf(row, key, "days")}
                            </div>
                          ),
                        )}
                        {moreOf(key, narrow ? null : NAMED_ON_DAY)}
                      </Day>
                    );
                  })}
                </MonthPage>
              </>
            ) : (
              <HoursPage
                // Another calendar opens on its own first row.
                key={props.viewId}
                scroller={pageRef}
                busy={props.loading}
                days={days.length}
                hours={startDay.withTime}
                firsts={days.flatMap((key) => hoursOf(key).firsts)}
              >
                {days.map((key, index) => {
                  const { whole, timed, drawn } = hoursOf(key);
                  const endLine = endsAt(key);
                  const ghosts = drawnAlong(key);
                  return (
                    <HoursColumn
                      {...stopOf(key, index)}
                      key={key}
                      head={days.length > 1}
                      picked={props.pickedDay === key}
                      onPick={() => props.onPickDay(key)}
                      hours={startDay.withTime}
                      onMove={move}
                      onMoveTo={moveTo}
                      onCreate={createOn(key)}
                      onCreateAt={createAt(key)}
                      pressedTwice={pressedTwice}
                      onTrace={onTrace}
                      traced={ghosts.over}
                      landsAt={({ down, byTop, carried }) =>
                        landsAt({
                          row: props.rows.find(
                            ({ id }) => id === carried?.rowId,
                          ),
                          takenOn: byTop ? carried?.list : undefined,
                          down,
                          start: startDay,
                        })
                      }
                      whole={
                        <>
                          {whole.map((row) => (
                            <div key={row.id} className={EDGED}>
                              <Event {...eventOf(row, key)} joined />
                              {edgeOf(row, key, "days")}
                            </div>
                          ))}
                          {moreOf(key, drawn)}
                        </>
                      }
                    >
                      {timed.map(({ row, ...placed }) => {
                        const { lines, roomy } = eventRoom(placed, days.length);
                        const event = eventOf(row, key);
                        return (
                          <div
                            key={row.id}
                            className="@container absolute"
                            style={hourPlace(placed)}
                          >
                            <Event
                              {...event}
                              lines={lines}
                              time={event.time && hoursText(row, roomy)}
                            />
                            {endDay?.withTime
                              ? edgeOf(row, key, "hours")
                              : null}
                          </div>
                        );
                      })}
                      {ghosts.along.map((ghost, nth) => (
                        <NewRowHours
                          key={nth}
                          placed={ghost}
                          time={hoursText(ghost.row, true)}
                        />
                      ))}
                      {key === todayKey ? <NowLine kept={startDay} /> : null}
                      {endLine === null ? null : (
                        <LandingLine minute={endLine} />
                      )}
                    </HoursColumn>
                  );
                })}
              </HoursPage>
            )}
            {narrow && squares ? (
              <ChosenRows
                name={dayName.format(dayDate(tabStop))}
                day={tabStop}
                rows={chosen}
                more={undrawnOnDay(
                  props.counts?.get(tabStop),
                  chosen.length,
                  chosen.length,
                )}
                uncounted={props.uncounted === true}
                tableId={table.table.id}
                query={props.dayQuery?.(tabStop)}
                title={title}
                timeOf={timeOf}
                inOrder={inOrder}
                eventOf={eventOf}
                onCreate={createOn(tabStop)}
              />
            ) : null}
          </div>
        )}
        {undated.open ? (
          <UndatedList
            undated={undated}
            titleColumn={titleColumn}
            movable={datable}
            tintOf={props.tintOf}
            off={
              editable && !start.required
                ? { drop, offered: datesMayGo([start, end]) }
                : undefined
            }
          />
        ) : null}
      </div>
    </div>
  );
}
