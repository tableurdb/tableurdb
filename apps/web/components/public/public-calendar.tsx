import { ceilingOf, ownValue } from "@tableurdb/core";
import { cn, Loading, SkeletonText, Tooltip } from "@tableurdb/ui";
import { useSearch } from "../../lib/use-search";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Fragment, useRef, useState } from "react";
import { formatNumber, intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { NO_PEOPLE } from "../../lib/people";
import { useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { useWeekStart } from "../../lib/week";
import { LoadFailed } from "../shell/load-failed";
import { dayField } from "../table/field-roles";
import {
  ChosenDay,
  DayCell,
  DayCount,
  DayRowNames,
  EventChip,
  MonthPage,
  MoreOfDay,
  NAMED_ON_DAY,
  OnWeekends,
  PeriodSteps,
  ScalePicker,
  stepToDay,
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
  dayDate,
  daysOf,
  dayToAdd,
  inDayOrder,
  onlyEnds,
  partOn,
  rowsByDay,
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
  const { t } = useLingui();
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
  // The rows shown stay while those of another period, or of a search, are
  // read: a day draws only the rows that fall on it.
  const read = useQuery({
    ...api.share.rows.queryOptions({
      token,
      access,
      offset: 0,
      limit: ceilingOf("display.calendar_rows"),
      search: search.asked || undefined,
      timeZone: TIME_ZONE,
      days: period.drawn,
    }),
    placeholderData: keepPreviousData,
  });
  // Days refused: the link is no longer a calendar's that shows its
  // dates.
  useLinkAskedAgain(token, read.error, "invalid_filter");
  const rows: readonly LinkRow[] = read.data?.rows ?? [];
  const total = read.data?.total ?? rows.length;
  const { titleField, title, titleFormat } = useRowNames(columns, titleColumn);
  const byDay = rowsByDay(rows, start, end, period.drawn);
  // A view that orders its rows keeps that order within a day.
  const rowsOf = (day: string) => {
    const held = byDay.get(day) ?? [];
    return calendar.ordered ? held : inDayOrder(held, start, end);
  };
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
  /** The rows of a day it does not draw, given how many it does. */
  const moreOf = (day: string, drawn: number | null) => {
    const held = rowsOf(day);
    const name = dayName.format(dayDate(day));
    return (
      <MoreOfDay more={drawn === null ? 0 : held.length - drawn} dayName={name}>
        {(close) => (
          <DayRowNames
            dayName={name}
            rows={held}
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
          onDay={(day) =>
            setOpensOn(day && openedOn(day, scale, todayKey, weekStart))
          }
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
        {total > rows.length ? (
          // The page read does not hold every row of these days.
          <span className="text-xs text-muted-foreground">
            {t`The first ${{ shown: formatNumber(rows.length, locale) }} of ${{ total: formatNumber(total, locale) }} rows`}
          </span>
        ) : null}
        <OnWeekends
          rows={rowsUndrawn(byDay, days)}
          atLeast={total > rows.length}
          onShow={() => setHidden(false)}
        />
        {search.asked && read.data && !read.isPlaceholderData && total === 0 ? (
          <span role="status" className="text-xs text-muted-foreground">
            {t`No row matches this search.`}
          </span>
        ) : null}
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
                  // On a phone a day is picked, to read its rows.
                  onPick={
                    narrow && inMonth ? () => setPickedDay(key) : undefined
                  }
                >
                  {narrow ? <DayCount total={held.length} /> : null}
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
          empty={chosen.length === 0}
        >
          {chosen.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {chosen.map((row) => (
                <li key={String(row.id)}>{chip(row, chosenKey)}</li>
              ))}
            </ul>
          ) : null}
        </ChosenDay>
      ) : null}
      {opened ? (
        <OpenedRow
          row={opened}
          title={title(opened)}
          columns={columns.filter((column) => column !== titleField)}
          allowCopy={allowCopy}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </div>
  );
}
