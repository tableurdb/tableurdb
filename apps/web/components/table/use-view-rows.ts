import {
  endField,
  placeFields,
  type RowsKept,
  rowsAcross,
  rowsUndated,
  startField,
  type ViewConfigPatch,
} from "@tableurdb/core";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { keptDays } from "../../lib/kept-places";
import { useChannel, useTableChanges } from "../../lib/realtime";
import { useTRPC } from "../../lib/trpc";
import type {
  CatalogColumn,
  CatalogTable,
  ViewConfig,
  ViewItem,
} from "../../lib/types";
import { useWeekStart } from "../../lib/week";
import { useRows } from "../grid/use-rows";
import {
  calendarPeriod,
  calendarScale,
  showsWeekends,
} from "../views/calendar-period";
import { placeFilter } from "../views/map-places";
import { timelinePeriod, timelineScale } from "../views/timeline-period";
import { useToday } from "../views/use-clock";
import {
  countOnWeekends,
  countsAcross,
  dayDate,
  isoDay,
  thisDay,
} from "../views/view-days";
import { dayField } from "./field-roles";
import { fieldsAcross } from "./fields-across";
import type { RowsWithin } from "./rows-found";
import { readKey } from "./view-patch";
import {
  kanbanFields,
  pastOnePage,
  prefillForDays,
  rowsLayout,
  rowsQuery,
  standingOf,
} from "./view-read";

/**
 * The rows a view shows, read as its kind of view needs them: a grid page
 * after page, a calendar the days it shows, a timeline the period it
 * shows, a map the rows that have a place, a kanban stack by stack. A
 * setting changed locally and then stored asks for the same rows: they
 * are not read again, and the view keeps its place.
 */
export function useViewRows(input: {
  baseId: string;
  tableId: string;
  view: ViewItem | undefined;
  /** The table's views are known: before, which one is read is not. */
  ready: boolean;
  config: ViewConfig;
  /** The settings not stored yet (`useViewSettings`). */
  local: ViewConfigPatch;
  search: string;
  /** The rows the page is kept to beside its view, and no other. */
  only: RowsKept;
  /** The table's fields, in the view's order. */
  columns: readonly CatalogColumn[];
  /** The tables of its base, which its links lead to. */
  tables: readonly CatalogTable[] | undefined;
  /** A screen that draws a grid's rows as cards. */
  narrow: boolean;
}) {
  const { baseId, tableId, view, ready, config, local, search, columns } =
    input;
  const { linkedFrom, behind } = input.only;
  const only = useMemo<RowsKept>(
    () => ({
      ...(linkedFrom ? { linkedFrom } : {}),
      ...(behind ? { behind } : {}),
    }),
    [linkedFrom, behind],
  );
  const api = useTRPC();
  const viewType = view?.viewType ?? "grid";
  const grouped = (config.groupBy?.length ?? 0) > 0;

  // A calendar reads the rows of the days it shows, not a first page.
  const calendarName = `calendar:${tableId}`;
  const [calendarDay, setCalendarDay] = useState(() =>
    keptDays.of(calendarName),
  );
  // A day chosen on the calendar (pointer or keyboard) for "Add a row".
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const calendarField =
    viewType === "calendar" ? startField(config, columns) : undefined;
  const calendarStart = calendarField?.name;
  const today = useToday(
    calendarField ? dayField(calendarField) : { withTime: false },
  );
  const calendarFocus = calendarDay ?? today;
  const calendarAt = calendarScale(config.calendarScale);
  const weekStart = useWeekStart();
  const calendarShown = useMemo(
    () => calendarPeriod(calendarFocus, calendarAt, weekStart),
    [calendarFocus, calendarAt, weekStart],
  );
  // Where its rows end, when the view names another date for it: a row is
  // then on every day from its start to that one.
  const calendarNamedEnd = calendarStart
    ? endField(config, columns)?.name
    : undefined;
  const calendarEnd =
    calendarNamedEnd === calendarStart ? undefined : calendarNamedEnd;
  // A timeline reads the rows whose bars cross the period it shows.
  const timelineName = `timeline:${tableId}`;
  const [timelineFocus, setTimelineFocus] = useState(() => {
    const day = keptDays.of(timelineName);
    return day === undefined ? thisDay() : dayDate(day);
  });
  const timelineField =
    viewType === "timeline" ? startField(config, columns) : undefined;
  const timelineStart = timelineField?.name;
  const timelineEnd = timelineStart
    ? endField(config, columns)?.name
    : undefined;
  const timelineAt = timelineScale(config.timelineScale);
  // A map reads only the rows that have a place.
  const mapPlaces =
    viewType === "map" ? placeFields(config, columns) : undefined;
  const place = mapPlaces?.place;
  const latitude = mapPlaces?.latitude;
  const longitude = mapPlaces?.longitude;
  const timelineShown = useMemo(
    () => timelinePeriod(timelineFocus, timelineAt, weekStart),
    [timelineFocus, timelineAt, weekStart],
  );
  const scope = useMemo(
    () =>
      calendarStart
        ? rowsAcross(calendarStart, calendarEnd, calendarShown.drawn)
        : timelineStart
          ? rowsAcross(timelineStart, timelineEnd, timelineShown)
          : placeFilter({ place, latitude, longitude }),
    [
      calendarStart,
      calendarEnd,
      calendarShown,
      timelineStart,
      timelineEnd,
      timelineShown,
      place,
      latitude,
      longitude,
    ],
  );
  const askedQuery = useMemo(
    () =>
      rowsQuery({
        viewId: view?.id,
        search,
        config,
        local,
        scope,
        only,
      }),
    [view?.id, search, local, config, scope, only],
  );
  // A setting is read with its value kept locally, then saved: the rows
  // read then stay, and the view keeps its place, as long as what the
  // read asks for is the same.
  const asked = readKey({
    viewId: view?.id,
    search,
    filter: config.filtersDisabled ? undefined : config.filter,
    sort: config.sort,
    groupBy: config.groupBy,
    scope,
    linkedFrom,
    behind,
  });
  const [kept, setKept] = useState({ key: asked, query: askedQuery });
  if (kept.key !== asked) setKept({ key: asked, query: askedQuery });
  const query = kept.key === asked ? kept.query : askedQuery;
  // A kanban reads its rows grouped by its stack field, in each of its lanes
  // where it has some: each stack is the rows from where its group starts,
  // read as the stack scrolls.
  const [outer, inner] = kanbanFields(viewType, config, columns);
  const stackedBy = useMemo(
    () =>
      [outer, inner].flatMap((column) =>
        column ? [{ column, direction: "asc" as const }] : [],
      ),
    [outer, inner],
  );
  const stacked = stackedBy.length > 0;
  const readQuery = useMemo(
    () => (stacked ? { ...query, groupBy: stackedBy } : query),
    [query, stacked, stackedBy],
  );
  const layout = rowsLayout({ viewType, grouped, stacked });
  const among = search.trim() !== "" || Boolean(linkedFrom ?? behind);
  const { narrow, tables } = input;
  const across = useMemo(
    () => fieldsAcross(tables ?? [], tableId),
    [tables, tableId],
  );
  const standing = useMemo(
    () =>
      standingOf({
        viewType,
        layout,
        narrow,
        config,
        scope,
        stackedBy,
        across,
        columns,
        among,
      }),
    [
      viewType,
      layout,
      narrow,
      config,
      scope,
      stackedBy,
      across,
      columns,
      among,
    ],
  );
  const rows = useRows(tableId, readQuery, asked, layout, ready, standing);

  // A calendar shows a page of rows. While the page holds every row of
  // its days, a day counts those it has: what a row carried to
  // another day leaves is right at once. Past the page, its days count
  // every row as the database groups them: by the day they start and,
  // when the view names an end, by the day they end, so that a row counts
  // on each day it covers. A field that keeps a time is grouped by the
  // day where the reader is, as the calendar places its rows.
  const countedBy = pastOnePage(rows.total, rows.totalEstimated)
    ? calendarStart
    : undefined;
  const dayCounts = useQuery({
    ...api.rows.read.queryOptions({
      ...query,
      tableId,
      offset: 0,
      limit: 1,
      withTotal: false,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      groupBy: [countedBy ?? "", ...(calendarEnd ? [calendarEnd] : [])].map(
        (column) => ({ column, direction: "asc" as const }),
      ),
    }),
    enabled: countedBy !== undefined,
  });
  const { counts, weekendCount } = useMemo(() => {
    if (!countedBy || !dayCounts.data) return {};
    const { groups } = dayCounts.data;
    const across = [calendarEnd !== undefined, calendarShown.drawn] as const;
    return {
      counts: countsAcross(groups, ...across),
      weekendCount: countOnWeekends(groups, ...across),
    };
  }, [countedBy, calendarEnd, calendarShown, dayCounts.data]);
  // The counts are a figure of the table: read again once its rows have
  // changed, or a day went on counting a row that had left it.
  const countAgain = dayCounts.refetch;
  useTableChanges(countedBy ? tableId : undefined, () => void countAgain());
  // So they are once someone else filters the view: the query names the view
  // alone, and does not say it.
  const counted = countedBy !== undefined;
  useEffect(() => {
    if (counted) void countAgain({ cancelRefetch: false });
  }, [counted, asked, countAgain]);

  // A row added from the view's bar takes a day the view shows: without
  // one, a calendar or a timeline would not show the row it just made.
  const placedBy = calendarField ?? timelineField;
  const shownDays = useMemo(
    () =>
      calendarField
        ? calendarShown.own
        : timelineField
          ? timelineShown
          : undefined,
    [calendarField, calendarShown, timelineField, timelineShown],
  );
  const weekends =
    !calendarField || showsWeekends(calendarAt, config.hideWeekends);
  const newRowValues = useCallback(
    () => prefillForDays(placedBy, shownDays, new Date(), pickedDay, weekends),
    [placedBy, shownDays, pickedDay, weekends],
  );
  const onCalendarFocus = useCallback(
    (day: string | undefined) => {
      setCalendarDay(day);
      setPickedDay(null);
      keptDays.note(calendarName, day);
    },
    [calendarName],
  );
  const onFocus = useCallback(
    (moment: Date) => {
      setTimelineFocus(moment);
      const day = isoDay(moment);
      keptDays.note(timelineName, day === isoDay(thisDay()) ? undefined : day);
    },
    [timelineName],
  );

  // A field added, changed, or removed changes what the rows hold: a new
  // formula's values, a converted field's. Read them again, once for a
  // burst of changes, as for the rows others change.
  useChannel(baseId, {
    message: (message) => {
      if (message.type === "catalog") rows.refreshSoon();
    },
    resync: () => {
      rows.refreshSoon();
    },
  });

  // The rows of one day, as the view reads its weeks: its filter, its
  // search, its order; without one, as the day goes, so that a day of more
  // rows than its list reads gives the first of them.
  const dayQuery = useMemo(
    () =>
      calendarStart
        ? (day: string) => ({
            ...rowsQuery({
              viewId: view?.id,
              search,
              config,
              local,
              scope: rowsAcross(calendarStart, calendarEnd, {
                from: day,
                to: day,
              }),
              only,
            }),
            ...(config.sort?.length
              ? {}
              : {
                  sort: [{ column: calendarStart, direction: "asc" as const }],
                }),
          })
        : undefined,
    [calendarStart, calendarEnd, view?.id, search, config, local, only],
  );
  // The rows a calendar or a timeline cannot place, whatever it shows: the
  // view lists them beside its days (`useUndatedRows`).
  const placedByName = placedBy?.name;
  const endsByName = calendarStart ? calendarEnd : timelineEnd;
  const undatedQuery = useMemo(
    () =>
      placedByName
        ? rowsQuery({
            viewId: view?.id,
            search,
            config,
            local,
            scope: rowsUndated(placedByName, endsByName),
            only,
          })
        : undefined,
    [placedByName, endsByName, view?.id, search, config, local, only],
  );
  const within: RowsWithin = placedBy ? "period" : scope ? "places" : "all";
  return {
    rows,
    layout,
    /** Which of the view's rows are read: a search looks among them alone. */
    within,
    /** What the rows shown were asked with, and what a kanban groups them by. */
    query,
    stackedBy,
    undated: {
      tableId,
      query: undatedQuery,
      asked,
      // After the rows the view draws: they are what one waits for.
      ready: ready && !rows.loading,
      readView: rows.readAgain,
    },
    counts,
    weekendCount,
    /** Read, the days' counts do not say what each holds (`countsAcross`). */
    daysUncounted:
      countedBy !== undefined && dayCounts.data !== undefined && !counts,
    /** The days' counts could not be read: a day then counts only the rows drawn. */
    dayCountsFailed: countedBy !== undefined && dayCounts.isError,
    dayCountsError: dayCounts.error,
    dayQuery,
    today,
    calendarFocus,
    setCalendarFocus: onCalendarFocus,
    pickedDay,
    setPickedDay,
    timelineFocus,
    setTimelineFocus: onFocus,
    /** The days a calendar or a timeline shows. */
    shownDays,
    newRowValues,
  };
}
