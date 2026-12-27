import {
  endField,
  type LinkedFrom,
  rowsAcross,
  rowsUndated,
  startField,
} from "@tableurdb/core";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { KeptMonths } from "../../lib/kept-places";
import { useChannel, useTableChanges } from "../../lib/realtime";
import { useTRPC } from "../../lib/trpc";
import type { CatalogColumn, ViewConfig, ViewItem } from "../../lib/types";
import { useRows } from "../grid/use-rows";
import { placeColumns, placeFilter } from "../views/map-places";
import { timelinePeriod, timelineScale } from "../views/timeline-period";
import {
  calendarWeeks,
  countsAcross,
  monthDays,
  thisMonth,
} from "../views/view-days";
import { readKey } from "./view-patch";
import {
  kanbanStack,
  pastOnePage,
  prefillForDays,
  rowsLayout,
  rowsQuery,
} from "./view-read";
import type { ViewPatch } from "./view-toolbar";

/** What a table's calendars and timelines show is found again. */
const months = new KeptMonths(thisMonth);

/**
 * The rows a view shows, read as its kind of view needs them: a grid page
 * after page, a calendar the six weeks it shows, a timeline the period it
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
  local: ViewPatch;
  search: string;
  /** The rows a link names on one row, and no other. */
  linkedFrom: LinkedFrom | undefined;
  /** The table's fields, in the view's order. */
  columns: readonly CatalogColumn[];
}) {
  const { baseId, tableId, view, ready, config, local, search, columns } =
    input;
  const { linkedFrom } = input;
  const api = useTRPC();
  const viewType = view?.viewType ?? "grid";
  const grouped = viewType === "grid" && (config.groupBy?.length ?? 0) > 0;

  // A calendar reads the rows of the six weeks it shows, not a first page.
  const calendarName = `calendar:${tableId}`;
  const [calendarMonth, setCalendarMonth] = useState(() =>
    months.of(calendarName),
  );
  // A day chosen on the calendar (pointer or keyboard) for "Add a row".
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const calendarField =
    viewType === "calendar" ? startField(config, columns) : undefined;
  const calendarStart = calendarField?.name;
  // Where its rows end, when the view names another date for it: a row is
  // then on every day from its start to that one.
  const calendarNamedEnd = calendarStart
    ? endField(config, columns)?.name
    : undefined;
  const calendarEnd =
    calendarNamedEnd === calendarStart ? undefined : calendarNamedEnd;
  // A timeline reads the rows whose bars cross the period it shows.
  const timelineName = `timeline:${tableId}`;
  const [timelineFocus, setTimelineFocus] = useState(() =>
    months.of(timelineName),
  );
  const timelineField =
    viewType === "timeline" ? startField(config, columns) : undefined;
  const timelineStart = timelineField?.name;
  const timelineEnd = timelineStart
    ? endField(config, columns)?.name
    : undefined;
  const timelineAt = timelineScale(config.timelineScale);
  // A map reads only the rows that have a place.
  const mapPlaces =
    viewType === "map" ? placeColumns(config, columns) : undefined;
  const place = mapPlaces?.place;
  const latitude = mapPlaces?.latitude;
  const longitude = mapPlaces?.longitude;
  const scope = useMemo(
    () =>
      calendarStart
        ? rowsAcross(calendarStart, calendarEnd, calendarWeeks(calendarMonth))
        : timelineStart
          ? rowsAcross(
              timelineStart,
              timelineEnd,
              timelinePeriod(timelineFocus, timelineAt),
            )
          : placeFilter({ place, latitude, longitude }),
    [
      calendarStart,
      calendarEnd,
      calendarMonth,
      timelineStart,
      timelineEnd,
      timelineFocus,
      timelineAt,
      place,
      latitude,
      longitude,
    ],
  );
  const askedQuery = useMemo(
    () =>
      rowsQuery({ viewId: view?.id, search, config, local, scope, linkedFrom }),
    [view?.id, search, local, config, scope, linkedFrom],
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
  });
  const [kept, setKept] = useState({ key: asked, query: askedQuery });
  if (kept.key !== asked) setKept({ key: asked, query: askedQuery });
  const query = kept.key === asked ? kept.query : askedQuery;
  // A kanban reads its rows grouped by its stack field: each stack is the
  // rows from where its group starts, read as the stack scrolls.
  const stack = kanbanStack(viewType, config, columns);
  const readQuery = useMemo(
    () =>
      stack
        ? {
            ...query,
            groupBy: [{ column: stack, direction: "asc" as const }],
          }
        : query,
    [query, stack],
  );
  const layout = rowsLayout({ viewType, grouped, stacked: Boolean(stack) });
  const rows = useRows(tableId, readQuery, asked, layout, ready);

  // A calendar shows a page of rows. While the page holds every row of
  // its six weeks, a day counts those it has: what a row carried to
  // another day leaves is right at once. Past the page, its days count
  // every row as the database groups them: by the day they start and,
  // when the view names an end, by the day they end, so that a row counts
  // on each day it covers. A field that keeps a time is grouped by the
  // day where the reader is, as the calendar places its rows.
  const dayField = pastOnePage(rows.total, rows.totalEstimated)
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
      groupBy: [dayField ?? "", ...(calendarEnd ? [calendarEnd] : [])].map(
        (column) => ({ column, direction: "asc" as const }),
      ),
    }),
    enabled: dayField !== undefined,
  });
  const counts = useMemo(
    () =>
      dayField && dayCounts.data
        ? countsAcross(
            dayCounts.data.groups,
            calendarEnd !== undefined,
            calendarWeeks(calendarMonth),
          )
        : undefined,
    [dayField, calendarEnd, calendarMonth, dayCounts.data],
  );
  // The counts are a figure of the table: read again once its rows have
  // changed, or a day went on counting a row that had left it.
  const countAgain = dayCounts.refetch;
  useTableChanges(dayField ? tableId : undefined, () => void countAgain());
  // So they are once someone else filters the view: the query names the view
  // alone, and does not say it.
  const counted = dayField !== undefined;
  useEffect(() => {
    if (counted) void countAgain({ cancelRefetch: false });
  }, [counted, asked, countAgain]);

  // A row added from the view's bar takes a day the view shows: without
  // one, a calendar or a timeline would not show the row it just made.
  const placedBy = calendarField ?? timelineField;
  const shownDays = useMemo(
    () =>
      calendarField
        ? monthDays(calendarMonth)
        : timelineField
          ? timelinePeriod(timelineFocus, timelineAt)
          : undefined,
    [calendarField, calendarMonth, timelineField, timelineFocus, timelineAt],
  );
  const newRowValues = useCallback(
    () => prefillForDays(placedBy, shownDays, new Date(), pickedDay),
    [placedBy, shownDays, pickedDay],
  );
  const onMonth = useCallback(
    (month: Date) => {
      setCalendarMonth(month);
      setPickedDay(null);
      months.note(calendarName, month);
    },
    [calendarName],
  );
  const onFocus = useCallback(
    (month: Date) => {
      setTimelineFocus(month);
      months.note(timelineName, month);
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
            }),
            ...(config.sort?.length
              ? {}
              : {
                  sort: [{ column: calendarStart, direction: "asc" as const }],
                }),
          })
        : undefined,
    [calendarStart, calendarEnd, view?.id, search, config, local],
  );
  // The rows a calendar or a timeline cannot place, whatever it shows: the
  // view lists them beside its days (`useUndatedRows`).
  const placedByName = placedBy?.name;
  const undatedQuery = useMemo(
    () =>
      placedByName
        ? rowsQuery({
            viewId: view?.id,
            search,
            config,
            local,
            scope: rowsUndated(placedByName),
          })
        : undefined,
    [placedByName, view?.id, search, config, local],
  );
  return {
    rows,
    layout,
    /** What the rows shown were asked with, and a kanban's stacks. */
    query,
    stack,
    undated: {
      tableId,
      query: undatedQuery,
      asked,
      // After the rows the view draws: they are what one waits for.
      ready: ready && !rows.loading,
      readView: rows.readAgain,
    },
    counts,
    /** The days' counts could not be read: a day then counts only the rows drawn. */
    dayCountsFailed: dayField !== undefined && dayCounts.isError,
    dayCountsError: dayCounts.error,
    dayQuery,
    calendarMonth,
    setCalendarMonth: onMonth,
    pickedDay,
    setPickedDay,
    timelineFocus,
    setTimelineFocus: onFocus,
    newRowValues,
  };
}
