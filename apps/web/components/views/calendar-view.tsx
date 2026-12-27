import { canDateBy, endField, startField } from "@tableurdb/core";
import { Button, Loading, SkeletonText } from "@tableurdb/ui";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useRef } from "react";
import { useRowDrag, useRowDrop } from "../../lib/drag";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useTRPC } from "../../lib/trpc";
import type { RowsQuery } from "../grid/use-rows";
import { LoadFailed } from "../shell/load-failed";
import type { RowItem } from "../../lib/types";
import { writtenDate } from "../table/field-roles";
import { cellLets } from "../table/cell-lets";
import { useTable } from "../table/table-context";
import {
  ColumnPicker,
  ViewChoices,
  useRowTitle,
  useTitleFormat,
  ViewSetupPrompt,
  type ViewProps,
} from "./view-common";
import { useLingui } from "@lingui/react/macro";
import { CalendarFeedButton } from "./calendar-feed";
import { formatNumber, intlLocale } from "../../lib/format";
import { droppedOnDay } from "./calendar-drop";
import {
  ChosenDay,
  DayCell,
  DayCount,
  DayRowNames,
  EventChip,
  MonthPage,
  MonthSteps,
  MoreOfDay,
  NAMED_ON_DAY,
  stepToDay,
  Weekdays,
} from "./calendar-parts";
import { withPlaced } from "./undated-rows-model";
import {
  UndatedButton,
  UndatedList,
  useUndatedRows,
  type UndatedRead,
} from "./undated-rows";
import {
  calendarDays,
  calendarWeeks,
  daysOf,
  dayToAdd,
  dayValue,
  inDayOrder,
  isoDay,
  monthDays,
  partOn,
  rowsByDay,
  undrawnOnDay,
  type DayPart,
} from "./view-days";

/** Rows the list of a day reads; past them, it says how many there are. */
const DAY_ROWS = 200;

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
  const { t } = useLingui();
  const { locale } = useLocale();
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
  const all = read.data?.total ?? rows.length;
  const shown = formatNumber(rows.length, locale);
  const total = formatNumber(all, locale);
  return (
    <DayRowNames
      dayName={props.dayName}
      rows={rows}
      title={props.title}
      timeOf={props.timeOf}
      onOpen={(row) => {
        props.onOpened();
        table.openRecord(row.id);
      }}
      before={
        <>
          {read.isLoading ? (
            <Loading className="p-3">
              <SkeletonText lines={3} />
            </Loading>
          ) : null}
          {read.isError ? <LoadFailed error={read.error} /> : null}
          {read.isSuccess && rows.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">
              {t`No rows on this day.`}
            </p>
          ) : null}
        </>
      }
      after={
        all > rows.length ? (
          <p className="border-t border-border px-3 py-1.5 text-micro text-muted-foreground">
            {t`The first ${shown} of ${total} rows`}
          </p>
        ) : null
      }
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
}) {
  const table = useTable();
  // By mouse or touch; from the keyboard, the date is edited in the record.
  const { dragProps, isDragging } = useRowDrag(row.id, label, draggable, {
    list: day,
    index: 0,
  });
  return (
    <EventChip
      {...dragProps}
      label={label}
      time={time}
      part={part}
      joined={joined}
      tint={tint}
      format={format}
      style={isDragging ? { opacity: 0.5 } : undefined}
      onClick={(event) => {
        event.stopPropagation();
        table.openRecord(row.id);
      }}
    />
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
  tableId: string;
  query: RowsQuery | undefined;
  title: (row: RowItem) => string;
  timeOf: (row: RowItem, day: string) => string;
  inOrder: (rows: readonly RowItem[]) => readonly RowItem[];
  partOf: (row: RowItem, day: string) => DayPart | undefined;
  titleFormat: (row: RowItem) => string;
  movable: (row: RowItem) => boolean;
  tintOf: ((row: RowItem) => string | undefined) | undefined;
  onCreate: (() => void) | undefined;
}) {
  const { t } = useLingui();
  return (
    <ChosenDay
      name={props.name}
      empty={props.rows.length === 0 && props.more === 0}
    >
      {props.rows.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {props.rows.map((row) => (
            <li key={row.id}>
              <Event
                row={row}
                label={props.title(row)}
                time={props.timeOf(row, props.day)}
                draggable={props.movable(row)}
                tint={props.tintOf?.(row)}
                format={props.titleFormat(row)}
                day={props.day}
                part={props.partOf(row, props.day)}
              />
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

/** A day of the month's page: it takes the rows carried to it. */
function Day({
  onCreate,
  onMove,
  children,
  ...cell
}: {
  day: string;
  /** The day in full, as it is read out: its events are heard under it. */
  name: string;
  inMonth: boolean;
  today: boolean;
  /** The day chosen for "Add a row" from the toolbar. */
  picked: boolean;
  /** The month's one stop for the Tab key. */
  tabStop: boolean;
  children: React.ReactNode;
  onCreate?: (() => void) | undefined;
  /** An event was dropped here: move row `rowId`, taken on `from`, to `day`. */
  onMove: (rowId: string, day: string, from: string | undefined) => void;
  /** Only a day of the month, for someone who may add a row, is chosen. */
  onPick?: () => void;
  onStep: (by: number) => void;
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
      ref={ref}
      lit={isDropTarget}
      onEnter={onCreate}
      onDoubleClick={onCreate}
    >
      {children}
    </DayCell>
  );
}

export function CalendarView(
  props: ViewProps & {
    /** The month's rows are being read: its days wait for them. */
    loading: boolean;
    month: Date;
    onMonth: (month: Date) => void;
    /** Day chosen for the toolbar's "Add a row", as a date field keeps it. */
    pickedDay: string | null;
    onPickDay: (day: string) => void;
    /** The view, for its private iCal feed. */
    viewId?: string;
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
  const monthRef = useRef<HTMLDivElement>(null);
  // A phone's day is too narrow to name its rows: it counts them, and the
  // chosen day lists them under the month.
  const narrow = useNarrowScreen();
  const titleColumn = props.config.titleColumn;
  const title = useRowTitle(titleColumn);
  const titleFormat = useTitleFormat(titleColumn);
  const dated = props.allColumns.filter(canDateBy);
  const start = startField(props.config, props.allColumns);
  const month = props.month;
  const setMonth = props.onMonth;
  if (!start) {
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
  const withTime = start.kind === "datetime";
  const startDay = { name: start.name, withTime };
  // Where a row ends, when the view names another date for it: the row is
  // then on every day from its start to that one.
  const named = endField(props.config, props.allColumns);
  const end = named && named.name !== start.name ? named : undefined;
  const endDay = end
    ? { name: end.name, withTime: end.kind === "datetime" }
    : undefined;
  const editable = props.canEdit && writtenDate(start) !== undefined;
  // A row carried to another day keeps its length: its end moves with its
  // start, unless the table works that end out.
  const endMoves = writtenDate(end) !== undefined;
  // A day takes the rows whose dates the reader may change, both of them.
  const movable = (row: RowItem) =>
    editable &&
    cellLets(row, start, table.states) &&
    (!end || !endMoves || cellLets(row, end, table.states));
  const addable = props.canAdd && writtenDate(start) !== undefined;
  const days = calendarDays(month);
  // A row without a date takes the day it is dropped on, and its start alone
  // is written: an end it already has stays.
  const datable = (row: RowItem) =>
    editable && cellLets(row, start, table.states);
  const byDay = rowsByDay(
    withPlaced(props.rows, undated.placing),
    startDay,
    endDay,
    calendarWeeks(month),
  );
  const ordered = (props.config.sort?.length ?? 0) > 0;
  const inOrder = (read: readonly RowItem[]) =>
    ordered ? read : inDayOrder(read, startDay, endDay);
  const rowsOf = (day: string) => inOrder(byDay.get(day) ?? []);
  const partOf = (row: RowItem, day: string) =>
    partOn(daysOf(row, startDay, endDay), day);
  const todayKey = isoDay(new Date());
  // The day "Add a row" would take is where the keyboard enters the month.
  const tabStop = dayToAdd(monthDays(month), new Date(), props.pickedDay);
  function stepDay(index: number, by: number) {
    const key = stepToDay(monthRef.current, days, month, index, by);
    if (key) props.onPickDay(key);
  }
  function move(rowId: string, day: string, from: string | undefined) {
    const row = props.rows.find((item) => item.id === rowId);
    if (!row) {
      const waiting = undated.rows.find((item) => item.id === rowId);
      if (waiting && start && datable(waiting)) {
        void undated.place(waiting, {
          [start.name]: dayValue(day, withTime, null),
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
  const intl = intlLocale(locale);
  const dayName = new Intl.DateTimeFormat(intl, { dateStyle: "full" });
  const createOn = (day: string) =>
    addable
      ? () =>
          void props
            .onCreate({ [start.name]: dayValue(day, withTime, null) })
            .then((id) => id && table.openRecord(id))
      : undefined;
  const hour = new Intl.DateTimeFormat(intl, { timeStyle: "short" });
  // The hour a row starts at is said on the day it starts.
  const timeOf = (row: RowItem, day: string) => {
    const value = row[start.name as keyof RowItem];
    return withTime &&
      typeof value === "string" &&
      (partOf(row, day)?.day ?? 1) === 1
      ? hour.format(new Date(value))
      : "";
  };
  const chosen = rowsOf(tabStop);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-1.5 max-md:gap-2 max-md:px-3">
        <MonthSteps month={month} onMonth={setMonth} />
        <ViewChoices>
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
        </ViewChoices>
        {props.total > props.rows.length ? (
          // The page read does not hold every row of these weeks: a day
          // says how many more it has, and opens them.
          <span className="text-xs text-muted-foreground">
            {t`The first ${{ shown: formatNumber(props.rows.length, locale) }} of ${{ total: formatNumber(props.total, locale) }} rows`}
          </span>
        ) : null}
        {props.loading ? (
          <Loading className="w-24">
            <SkeletonText lines={1} />
          </Loading>
        ) : null}
        <div className="ml-auto flex items-center gap-2 max-md:gap-1">
          <UndatedButton undated={undated} />
          {props.viewId ? <CalendarFeedButton viewId={props.viewId} /> : null}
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
      <div className="flex min-h-0 flex-1">
        {/* A phone has room for the month or for the list, not for both. */}
        {narrow && undated.open ? null : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <Weekdays />
            <MonthPage ref={monthRef} busy={props.loading} short={narrow}>
              {days.map((date, index) => {
                const key = isoDay(date);
                const inMonth = date.getMonth() === month.getMonth();
                const read = rowsOf(key);
                return (
                  <Day
                    key={key}
                    day={key}
                    name={dayName.format(date)}
                    inMonth={inMonth}
                    today={key === todayKey}
                    // On a phone the chosen day is the one listed, picked or not.
                    picked={narrow ? key === tabStop : props.pickedDay === key}
                    tabStop={key === tabStop}
                    short={narrow}
                    // On a phone anyone picks a day, to read its rows.
                    {...((editable || narrow) && inMonth
                      ? { onPick: () => props.onPickDay(key) }
                      : {})}
                    onStep={(by) => stepDay(index, by)}
                    onMove={move}
                    onCreate={createOn(key)}
                  >
                    {narrow ? (
                      <DayCount total={props.counts?.get(key) ?? read.length} />
                    ) : null}
                    {(narrow ? [] : read.slice(0, NAMED_ON_DAY)).map((row) => (
                      <Event
                        key={row.id}
                        row={row}
                        label={title(row)}
                        time={timeOf(row, key)}
                        draggable={movable(row)}
                        tint={props.tintOf?.(row)}
                        format={titleFormat(row)}
                        day={key}
                        part={partOf(row, key)}
                        joined
                      />
                    ))}
                    <MoreRows
                      more={
                        narrow
                          ? 0
                          : undrawnOnDay(
                              props.counts?.get(key),
                              read.length,
                              NAMED_ON_DAY,
                            )
                      }
                      tableId={table.table.id}
                      query={props.dayQuery?.(key)}
                      dayName={dayName.format(date)}
                      title={title}
                      timeOf={(row) => timeOf(row, key)}
                      inOrder={inOrder}
                    />
                  </Day>
                );
              })}
            </MonthPage>
            {narrow ? (
              <ChosenRows
                name={dayName.format(new Date(`${tabStop}T00:00:00`))}
                day={tabStop}
                rows={chosen}
                more={undrawnOnDay(
                  props.counts?.get(tabStop),
                  chosen.length,
                  chosen.length,
                )}
                tableId={table.table.id}
                query={props.dayQuery?.(tabStop)}
                title={title}
                timeOf={timeOf}
                inOrder={inOrder}
                partOf={partOf}
                titleFormat={titleFormat}
                movable={movable}
                tintOf={props.tintOf}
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
          />
        ) : null}
      </div>
    </div>
  );
}
