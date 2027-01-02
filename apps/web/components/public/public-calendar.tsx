import { ceilingOf, daysKept, ownValue } from "@tableurdb/core";
import { cn, Loading, SkeletonText, Tooltip } from "@tableurdb/ui";
import { useSearch } from "../../lib/use-search";
import { RowsFound } from "../table/rows-found";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Fragment, useRef, useState, type ComponentProps } from "react";
import { intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { NO_PEOPLE } from "../../lib/people";
import { useTRPC, type RouterInputs } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { useWeekStart } from "../../lib/week";
import { LoadFailed } from "../shell/load-failed";
import { dayField } from "../table/field-roles";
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
} from "../views/calendar-parts";
import {
  dayHours,
  dayRoom,
  endAlongHours,
  endInstant,
  whenSaid,
} from "../views/calendar-hours";
import {
  calendarPeriod,
  daysShown,
  holdsDay,
  openedOn,
  rowsUndrawn,
  showsWeekends,
  type CalendarScale,
} from "../views/calendar-period";
import {
  eventRoom,
  hourPlace,
  HoursDay,
  HoursPage,
  hoursSaid,
  NowLine,
} from "../views/hours-page";
import { cardColumns } from "../views/card-fields";
import { RowSays } from "../views/row-says";
import { useToday } from "../views/use-clock";
import {
  countOnWeekends,
  countsAcross,
  dayDate,
  daysOf,
  dayToAdd,
  inDayOrder,
  onlyEnds,
  partOn,
  rowsByDay,
  undrawnOnDay,
  type DayField,
} from "../views/view-days";
import {
  copyGuard,
  OpenedRow,
  SearchField,
  TIME_ZONE,
  useLinkAskedAgain,
  useRowNames,
  type LinkRow,
} from "./link-rows";

/** What a link's calendar asks its rows with, whatever the days. */
type CalendarLink = Pick<
  RouterInputs["share"]["rows"],
  "token" | "access" | "search" | "timeZone"
>;

/**
 * The rows of a day, when their count is opened: those of the calendar's
 * page where it holds them all, else the day's own, read then.
 */
function DayRows({
  link,
  day,
  byStart,
  held,
  count,
  inOrder,
  ...list
}: {
  link: CalendarLink;
  day: string;
  /** The date the day's first rows are told by; none, by their view's order. */
  byStart: string | undefined;
  /** The day's rows, among those of the calendar's page. */
  held: readonly LinkRow[];
  /** How many the day holds; null where that is not known. */
  count: number | null;
  /** The rows in the order the day draws them. */
  inOrder: (rows: readonly LinkRow[]) => readonly LinkRow[];
} & Pick<
  ComponentProps<typeof DayRowNames<LinkRow>>,
  "dayName" | "title" | "timeOf" | "onOpen"
>) {
  const api = useTRPC();
  const whole = count !== null && held.length >= count;
  const read = useQuery({
    ...api.share.rows.queryOptions({
      ...link,
      offset: 0,
      limit: DAY_ROWS,
      days: { from: day, to: day },
      sort: byStart ? [{ column: byStart, direction: "asc" }] : undefined,
    }),
    enabled: !whole,
  });
  return (
    <DayRowNames
      {...list}
      read={read}
      rows={whole ? held : inOrder(read.data?.rows ?? [])}
      total={whole ? count : (read.data?.total ?? 0)}
    />
  );
}

/**
 * A calendar's link, drawn as the calendar its maker sees: the month, the
 * week or the day, each row on the days it lasts. Nothing is carried or added
 * from here; a row opens on the fields the link shows of it.
 */
export function PublicCalendar({
  token,
  access,
  columns,
  calendar,
  opensAt,
  hidesWeekends,
  titleColumn,
  cardFields,
  allowCopy,
}: {
  token: string;
  access: string | undefined;
  columns: readonly CatalogColumn[];
  /** The dates the server places the rows by, and asks their days of. */
  calendar: { start: string; end?: string | undefined; ordered: boolean };
  /** What its maker's calendar shows at once: a visitor may choose another. */
  opensAt: CalendarScale;
  /** Whether it leaves weekends out: a visitor may show them. */
  hidesWeekends: boolean;
  titleColumn?: string | undefined;
  /** What an event tells of its row where it is pointed at. */
  cardFields?: readonly string[] | undefined;
  allowCopy: boolean;
}) {
  const { locale } = useLocale();
  const api = useTRPC();
  const pageRef = useRef<HTMLDivElement>(null);
  // A phone's day is too narrow to name its rows: it counts them, and the
  // chosen day lists them under the month.
  const narrow = useNarrowScreen();
  const placedBy = (name: string): DayField => {
    const column = columns.find((item) => item.name === name);
    return column ? dayField(column) : { name, withTime: false };
  };
  const start = placedBy(calendar.start);
  const todayKey = useToday(start);
  const [scale, setScale] = useState(opensAt);
  const [hidden, setHidden] = useState(hidesWeekends);
  const weekends = showsWeekends(scale, hidden);
  // As on a table's calendar: a phone draws a week's days as squares, over
  // the rows of the one chosen.
  const squares = scale === "month" || (scale === "week" && narrow);
  const endCell = calendar.end ? placedBy(calendar.end) : undefined;
  const end = squares ? endCell : endAlongHours(start, endCell);
  // Unset while it shows today: it does again tomorrow.
  const [opensOn, setOpensOn] = useState<string>();
  const focus = opensOn ?? todayKey;
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [opened, setOpened] = useState<LinkRow | null>(null);
  const search = useSearch();
  const weekStart = useWeekStart();
  const period = calendarPeriod(focus, scale, weekStart);
  const link: CalendarLink = {
    token,
    access,
    search: search.asked || undefined,
    timeZone: TIME_ZONE,
  };
  // The rows shown stay while those of another period, or of a search, are
  // read: a day draws only the rows that fall on it.
  const read = useQuery({
    ...api.share.rows.queryOptions({
      ...link,
      offset: 0,
      limit: ceilingOf("display.calendar_rows"),
      days: daysKept(period.drawn),
    }),
    placeholderData: keepPreviousData,
  });
  // Days refused: the link is no longer a calendar's that shows its
  // dates.
  useLinkAskedAgain(token, read.error, "invalid_filter");
  const bringToday = useTodayBrought(pageRef, todayKey, read.isFetching);
  const rows: readonly LinkRow[] = read.data?.rows ?? [];
  const total = read.data?.total ?? rows.length;
  const { titleField, title, titleFormat } = useRowNames(columns, titleColumn);
  const byDay = rowsByDay(rows, start, end, period.drawn);
  // Every row its days hold, where the page read does not hold them all.
  const groups = read.data?.days ?? [];
  const across = [calendar.end !== undefined, period.drawn] as const;
  const counts =
    groups.length > 0 ? countsAcross(groups, ...across) : undefined;
  // A day of a page that does not hold them all may then have more.
  const uncounted = total > rows.length && counts === undefined;
  const weekendCount =
    groups.length > 0 ? countOnWeekends(groups, ...across) : undefined;
  // A view that orders its rows keeps that order within a day.
  const inOrder = (held: readonly LinkRow[]) =>
    calendar.ordered ? held : inDayOrder(held, start, end);
  const rowsOf = (day: string) => inOrder(byDay.get(day) ?? []);
  const partOf = (row: LinkRow, day: string) =>
    partOn(daysOf(row, start, end), day);
  const intl = intlLocale(locale);
  const dayName = new Intl.DateTimeFormat(intl, { dateStyle: "full" });
  const hour = new Intl.DateTimeFormat(intl, {
    timeStyle: "short",
    timeZone: start.zone,
  });
  // The hour a row starts at is said on the day it starts.
  const timeOf = (row: LinkRow, day: string) => {
    const value = ownValue(row, start.name);
    return start.withTime &&
      typeof value === "string" &&
      (partOf(row, day)?.day ?? 1) === 1
      ? hour.format(new Date(value))
      : "";
  };
  const days = daysShown(period.drawn, weekends);
  // The day listed under the month on a phone: the one chosen, else today.
  const chosenKey = dayToAdd(period.own, todayKey, pickedDay, weekends);
  const chosen = rowsOf(chosenKey);
  const chosenCount = counts?.get(chosenKey) ?? chosen.length;
  // Its name and its dates are said already.
  const told = cardColumns({ cardFields }, columns, [
    start.name,
    endCell?.name ?? "",
    titleField?.name ?? "",
  ]);
  const guard = copyGuard(allowCopy);
  const chip = (
    row: LinkRow,
    day: string,
    drawn: { joined?: boolean; lines?: number; roomy?: boolean } = {},
  ) => {
    const time = timeOf(row, day);
    const ends = onlyEnds(row, start, end);
    return (
      <Tooltip
        content={
          <RowSays
            row={row}
            name={title(row)}
            when={whenSaid(row, start, endCell, intl)}
            ends={ends}
            columns={told}
            people={NO_PEOPLE}
          />
        }
      >
        <EventChip
          label={title(row)}
          time={
            time && drawn.lines
              ? hoursSaid({
                  hour,
                  starts: String(ownValue(row, start.name)),
                  ends: endInstant(row, start, end),
                  roomy: drawn.roomy === true,
                })
              : time
          }
          part={partOf(row, day)}
          joined={drawn.joined ?? false}
          lines={drawn.lines}
          format={titleFormat(row)}
          ends={ends}
          onClick={(event) => {
            event.stopPropagation();
            setOpened(row);
          }}
        />
      </Tooltip>
    );
  };
  const hoursOf = (day: string) =>
    dayHours(
      rowsOf(day),
      day,
      start,
      end,
      dayRoom(days.length, start.withTime),
    );
  /** What the keyboard and a screen reader find a day by. */
  const stopOf = (day: string, index: number) => ({
    day,
    name: dayName.format(dayDate(day)),
    today: day === todayKey,
    tabStop: day === chosenKey,
    onStep: (by: number) => {
      const next = stepToDay(pageRef.current, days, period.own, index, by);
      if (next) setPickedDay(next);
    },
  });
  /** The rows of a day it does not draw, given how many of those read it does. */
  const moreOf = (day: string, drawn: number | null) => {
    const held = rowsOf(day);
    const count = counts?.get(day);
    const name = dayName.format(dayDate(day));
    return (
      <MoreOfDay
        more={drawn === null ? 0 : undrawnOnDay(count, held.length, drawn)}
        dayName={name}
      >
        {(close) => (
          <DayRows
            link={link}
            day={day}
            byStart={calendar.ordered ? undefined : calendar.start}
            held={held}
            count={uncounted ? null : (count ?? held.length)}
            inOrder={inOrder}
            dayName={name}
            title={title}
            timeOf={(row) => timeOf(row, day)}
            onOpen={(row) => {
              close();
              setOpened(row);
            }}
          />
        )}
      </MoreOfDay>
    );
  };
  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col", guard.className)}
      onCopy={guard.onCopy}
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-1.5">
        <PeriodSteps
          day={focus}
          scale={scale}
          onDay={(day) => {
            setOpensOn(day && openedOn(day, scale, todayKey, weekStart));
            if (!day) bringToday();
          }}
        />
        <ScalePicker
          scale={scale}
          onScale={(next) => {
            const from = dayToAdd(period.own, todayKey, pickedDay);
            setScale(next);
            setOpensOn(openedOn(from, next, todayKey, weekStart));
          }}
        />
        {scale === "day" ? null : (
          <WeekendsChoice hidden={hidden} onHidden={setHidden} />
        )}
        {/* Beside the period where there is room, under it on a phone. */}
        <div className="flex max-md:min-w-40 max-md:flex-1">
          <SearchField value={search.typed} onChange={search.setTyped} />
        </div>
        {/* Their number beside a search alone: a period has its own. */}
        <RowsFound
          total={
            search.asked && !read.isPlaceholderData
              ? read.data?.total
              : undefined
          }
          within="period"
          searched
          className="text-muted-foreground"
        />
        <RowsPastPage read={rows.length} total={total} counted={!uncounted} />
        <OnWeekends
          rows={weekends ? 0 : (weekendCount ?? rowsUndrawn(byDay, days))}
          atLeast={weekendCount === undefined && total > rows.length}
          onShow={() => setHidden(false)}
        />
        {read.isLoading ? (
          <Loading className="w-24">
            <SkeletonText lines={1} />
          </Loading>
        ) : null}
      </div>
      {read.isError ? (
        <div className="border-b border-border px-4 py-2">
          <LoadFailed error={read.error} part />
        </div>
      ) : null}
      {squares ? (
        <>
          <Weekdays weekends={weekends} />
          <MonthPage
            ref={pageRef}
            busy={read.isFetching}
            weekends={weekends}
            short={narrow}
          >
            {days.map((key, index) => {
              const inMonth = holdsDay(period.own, key);
              const held = rowsOf(key);
              return (
                <DayCell
                  {...stopOf(key, index)}
                  key={key}
                  inMonth={inMonth}
                  weekends={weekends}
                  picked={narrow && key === chosenKey}
                  short={narrow}
                  // On a phone a day is picked, to read its rows. Wider, the
                  // month scrolls: the keyboard needs a stop in it.
                  onPick={inMonth ? () => setPickedDay(key) : undefined}
                >
                  {narrow ? (
                    <DayCount total={counts?.get(key) ?? held.length} />
                  ) : null}
                  {(narrow ? [] : held.slice(0, NAMED_ON_DAY)).map((row) => (
                    <Fragment key={String(row.id)}>
                      {chip(row, key, { joined: true })}
                    </Fragment>
                  ))}
                  {moreOf(key, narrow ? null : NAMED_ON_DAY)}
                </DayCell>
              );
            })}
          </MonthPage>
        </>
      ) : (
        <HoursPage
          scroller={pageRef}
          busy={read.isLoading}
          days={days.length}
          hours={start.withTime}
          firsts={days.flatMap((key) => hoursOf(key).firsts)}
        >
          {days.map((key, index) => {
            const { whole, timed, drawn } = hoursOf(key);
            return (
              <HoursDay
                {...stopOf(key, index)}
                key={key}
                head={days.length > 1}
                picked={false}
                // The page scrolls: the keyboard needs a stop in it.
                onPick={() => setPickedDay(key)}
                hours={start.withTime ? {} : undefined}
                whole={
                  <>
                    {whole.map((row) => (
                      <Fragment key={String(row.id)}>
                        {chip(row, key, { joined: true })}
                      </Fragment>
                    ))}
                    {moreOf(key, drawn)}
                  </>
                }
              >
                {timed.map(({ row, ...placed }) => (
                  <div
                    key={String(row.id)}
                    className="@container absolute"
                    style={hourPlace(placed)}
                  >
                    {chip(row, key, eventRoom(placed, days.length))}
                  </div>
                ))}
                {key === todayKey ? <NowLine kept={start} /> : null}
              </HoursDay>
            );
          })}
        </HoursPage>
      )}
      {narrow && squares ? (
        <ChosenDay
          name={dayName.format(dayDate(chosenKey))}
          empty={chosenCount === 0 && !uncounted}
        >
          {chosen.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {chosen.map((row) => (
                <li key={String(row.id)}>{chip(row, chosenKey)}</li>
              ))}
            </ul>
          ) : null}
          {moreOf(chosenKey, chosen.length)}
        </ChosenDay>
      ) : null}
      {opened ? (
        <OpenedRow
          row={opened}
          title={title(opened)}
          titleField={titleField}
          columns={columns}
          allowCopy={allowCopy}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </div>
  );
}
