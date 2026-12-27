import { ceilingOf, ownValue } from "@tableurdb/core";
import { cn, Loading, SkeletonText } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Fragment, useRef, useState } from "react";
import { formatNumber, intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { LoadFailed } from "../shell/load-failed";
import { dayField } from "../table/field-roles";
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
} from "../views/calendar-parts";
import {
  calendarDays,
  calendarWeeks,
  daysOf,
  dayToAdd,
  inDayOrder,
  isoDay,
  monthDays,
  partOn,
  rowsByDay,
  thisMonth,
  todayOf,
  type DayField,
} from "../views/view-days";
import {
  copyGuard,
  OpenedRow,
  SearchField,
  TIME_ZONE,
  useLinkAskedAgain,
  useRowNames,
  useSearch,
  type LinkRow,
} from "./link-rows";

/**
 * A calendar's link, drawn as the calendar its maker sees: the month, each
 * row on the days it lasts. Nothing is carried or added from here; a row
 * opens on the fields the link shows of it.
 */
export function PublicCalendar({
  token,
  access,
  columns,
  calendar,
  titleColumn,
  allowCopy,
}: {
  token: string;
  access: string | undefined;
  columns: readonly CatalogColumn[];
  /** The dates the server places the rows by, and asks their days of. */
  calendar: { start: string; end?: string | undefined; ordered: boolean };
  titleColumn?: string | undefined;
  allowCopy: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const api = useTRPC();
  const pageRef = useRef<HTMLDivElement>(null);
  // A phone's day is too narrow to name its rows: it counts them, and the
  // chosen day lists them under the month.
  const narrow = useNarrowScreen();
  const [month, setMonth] = useState(thisMonth);
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [opened, setOpened] = useState<LinkRow | null>(null);
  const search = useSearch();
  const weeks = calendarWeeks(month);
  // The rows shown stay while those of another month, or of a search, are
  // read: a day draws only the rows that fall on it.
  const read = useQuery({
    ...api.share.rows.queryOptions({
      token,
      access,
      offset: 0,
      limit: ceilingOf("display.calendar_rows"),
      search: search.asked || undefined,
      timeZone: TIME_ZONE,
      days: weeks,
    }),
    placeholderData: keepPreviousData,
  });
  // Days refused: the link is no longer a calendar's that shows its
  // dates.
  useLinkAskedAgain(token, read.error, "invalid_filter");
  const rows: readonly LinkRow[] = read.data?.rows ?? [];
  const total = read.data?.total ?? rows.length;
  const placedBy = (name: string): DayField => {
    const column = columns.find((item) => item.name === name);
    return column ? dayField(column) : { name, withTime: false };
  };
  const start = placedBy(calendar.start);
  const end = calendar.end ? placedBy(calendar.end) : undefined;
  const { titleField, title, titleFormat } = useRowNames(columns, titleColumn);
  const byDay = rowsByDay(rows, start, end, weeks);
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
  const days = calendarDays(month);
  const todayKey = todayOf(start);
  // The day listed under the month on a phone: the one chosen, else today.
  const chosenKey = dayToAdd(monthDays(month), todayKey, pickedDay);
  const chosen = rowsOf(chosenKey);
  const guard = copyGuard(allowCopy);
  const chip = (row: LinkRow, day: string, joined: boolean) => (
    <EventChip
      label={title(row)}
      time={timeOf(row, day)}
      part={partOf(row, day)}
      joined={joined}
      format={titleFormat(row)}
      onClick={(event) => {
        event.stopPropagation();
        setOpened(row);
      }}
    />
  );
  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col", guard.className)}
      onCopy={guard.onCopy}
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-1.5">
        <MonthSteps month={month} onMonth={setMonth} />
        {/* Beside the month where there is room, under it on a phone. */}
        <div className="flex max-md:min-w-40 max-md:flex-1">
          <SearchField value={search.typed} onChange={search.setTyped} />
        </div>
        {total > rows.length ? (
          // The page read does not hold every row of these weeks.
          <span className="text-xs text-muted-foreground">
            {t`The first ${{ shown: formatNumber(rows.length, locale) }} of ${{ total: formatNumber(total, locale) }} rows`}
          </span>
        ) : null}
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
      <Weekdays />
      <MonthPage ref={pageRef} busy={read.isFetching} short={narrow}>
        {days.map((date, index) => {
          const key = isoDay(date);
          const inMonth = date.getMonth() === month.getMonth();
          const held = rowsOf(key);
          const name = dayName.format(date);
          return (
            <DayCell
              key={key}
              day={key}
              name={name}
              inMonth={inMonth}
              today={key === todayKey}
              picked={narrow && key === chosenKey}
              tabStop={key === chosenKey}
              short={narrow}
              // On a phone a day is picked, to read its rows.
              onPick={narrow && inMonth ? () => setPickedDay(key) : undefined}
              onStep={(by) => {
                const next = stepToDay(pageRef.current, days, month, index, by);
                if (next) setPickedDay(next);
              }}
            >
              {narrow ? <DayCount total={held.length} /> : null}
              {(narrow ? [] : held.slice(0, NAMED_ON_DAY)).map((row) => (
                <Fragment key={String(row.id)}>{chip(row, key, true)}</Fragment>
              ))}
              <MoreOfDay
                more={narrow ? 0 : held.length - NAMED_ON_DAY}
                dayName={name}
              >
                {(close) => (
                  <DayRowNames
                    dayName={name}
                    rows={held}
                    title={title}
                    timeOf={(row) => timeOf(row, key)}
                    onOpen={(row) => {
                      close();
                      setOpened(row);
                    }}
                  />
                )}
              </MoreOfDay>
            </DayCell>
          );
        })}
      </MonthPage>
      {narrow ? (
        <ChosenDay
          name={dayName.format(new Date(`${chosenKey}T00:00:00`))}
          empty={chosen.length === 0}
        >
          {chosen.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {chosen.map((row) => (
                <li key={String(row.id)}>{chip(row, chosenKey, false)}</li>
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
