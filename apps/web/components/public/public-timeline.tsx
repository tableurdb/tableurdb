import { ceilingOf } from "@tableurdb/core";
import { cn, Loading, SkeletonRows, Tooltip } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatNumber, intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { NO_PEOPLE } from "../../lib/people";
import { useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { useSearch } from "../../lib/use-search";
import { RowsFound } from "../table/rows-found";
import { useWeekStart } from "../../lib/week";
import { useGroupWordsOf } from "../grid/group-words";
import { LoadFailed } from "../shell/load-failed";
import { dayField } from "../table/field-roles";
import { whenSaid } from "../views/calendar-hours";
import { cardColumns } from "../views/card-fields";
import {
  GroupHeader,
  GroupLimit,
  useGroupedItems,
} from "../views/grouped-items";
import { RowSays } from "../views/row-says";
import {
  foldedPlaces,
  type GroupLine,
  linesRead,
} from "../views/timeline-groups";
import {
  arrowLines,
  arrowsBetween,
  barSpan,
  predecessorsOf,
} from "../views/timeline-links";
import {
  BarBody,
  barPlace,
  FoldedDays,
  FoldGroups,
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
} from "../views/timeline-parts";
import {
  barTarget,
  momentShown,
  shiftPeriod,
  timelinePeriod,
  type TimelineScale,
} from "../views/timeline-period";
import { useToday } from "../views/use-clock";
import { onlyEnds, thisDay, type DayField } from "../views/view-days";
import {
  copyGuard,
  type LinkRow,
  OpenedRow,
  SearchField,
  TIME_ZONE,
  useLinkAskedAgain,
  useRowNames,
} from "./link-rows";

/**
 * A timeline's link, drawn as the timeline its maker sees: each row's bar on
 * the days it lasts, in its group, with the arrows from the rows it comes
 * after. Nothing is carried or added from here; a row opens on the fields the
 * link shows of it.
 */
export function PublicTimeline({
  token,
  access,
  columns,
  timeline,
  opensAt,
  titleColumn,
  cardFields,
  dependency,
  allowCopy,
}: {
  token: string;
  access: string | undefined;
  columns: readonly CatalogColumn[];
  /** The dates the server places the rows by, and asks their days of. */
  timeline: { start: string; end?: string | undefined };
  /** What its maker's timeline shows at once: a visitor may choose another. */
  opensAt: TimelineScale;
  titleColumn?: string | undefined;
  /** What a bar tells of its row where it is pointed at. */
  cardFields?: readonly string[] | undefined;
  /** The link that says what a row comes after, when the link shows it. */
  dependency?: string | undefined;
  allowCopy: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const api = useTRPC();
  const placedBy = (name: string): DayField => {
    const column = columns.find((item) => item.name === name);
    return column ? dayField(column) : { name, withTime: false };
  };
  const start = placedBy(timeline.start);
  const end = timeline.end ? placedBy(timeline.end) : undefined;
  const [scale, setScale] = useState(opensAt);
  const [focus, setFocus] = useState(thisDay);
  const [opened, setOpened] = useState<LinkRow | null>(null);
  const search = useSearch();
  const period = timelinePeriod(focus, scale, useWeekStart());
  // The rows shown stay while those of another period, or of a search, are
  // read.
  const read = useQuery({
    ...api.share.rows.queryOptions({
      token,
      access,
      offset: 0,
      limit: ceilingOf("display.calendar_rows"),
      search: search.asked || undefined,
      timeZone: TIME_ZONE,
      days: { from: period.from, to: period.to },
    }),
    placeholderData: keepPreviousData,
  });
  // Days refused: the link is no longer a timeline's that shows its dates.
  useLinkAskedAgain(token, read.error, "invalid_filter");
  const rows: readonly LinkRow[] = read.data?.rows ?? [];
  const total = read.data?.total ?? rows.length;
  const names = useRowNames(columns, titleColumn);
  const groupBy = read.data?.groupBy ?? [];
  // Here and not with the lines, which a period without a row takes away: what
  // was folded is found so in the next one.
  const grouped = useGroupedItems(
    {
      rows,
      rowAt: (index) => rows[index],
      total: rows.length,
      groups: read.data?.groups ?? [],
      allColumns: [...columns],
      canAdd: false,
    },
    groupBy.map((column) => ({ column })),
    undefined,
  );
  // The page read does not hold every row of this period.
  const cut =
    total > rows.length
      ? t`The first ${{ shown: formatNumber(rows.length, locale) }} of ${{ total: formatNumber(total, locale) }} rows`
      : null;
  const guard = copyGuard(allowCopy);
  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col", guard.className)}
      onCopy={guard.onCopy}
    >
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-1.5">
        <TimelineSteps
          period={period}
          scale={scale}
          onStep={(step) => setFocus(shiftPeriod(focus, scale, step))}
          onToday={() => setFocus(thisDay())}
        />
        <TimelineScaleChoice
          scale={scale}
          onScale={(next) => {
            setFocus(momentShown(period, focus, thisDay()));
            setScale(next);
          }}
        />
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
        {cut ? (
          <span className="text-xs text-muted-foreground">{cut}</span>
        ) : null}
      </div>
      {read.isError ? (
        <div className="border-b border-border px-4 py-2">
          <LoadFailed error={read.error} part />
        </div>
      ) : null}
      {read.isLoading ? (
        <Loading className="flex-1 overflow-hidden p-3">
          <SkeletonRows rows={8} columns={4} />
        </Loading>
      ) : null}
      {read.data && !read.isPlaceholderData && total === 0 && !search.asked ? (
        <p role="status" className="p-6 text-sm text-muted-foreground">
          {t`No rows in this period.`}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <TimelineLines
          rows={rows}
          grouped={grouped}
          cut={cut}
          columns={columns}
          start={start}
          end={end}
          scale={scale}
          period={period}
          focus={focus}
          names={names}
          // Its name, its dates and its group are said already.
          told={cardColumns({ cardFields }, columns, [
            start.name,
            end?.name ?? "",
            names.titleField?.name ?? "",
            ...groupBy,
          ])}
          dependency={dependency}
          onOpen={setOpened}
        />
      ) : null}
      {opened ? (
        <OpenedRow
          row={opened}
          title={names.title(opened)}
          titleField={names.titleField}
          columns={columns}
          allowCopy={allowCopy}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </div>
  );
}

/** The lines of a period, under the bar that chooses it. */
function TimelineLines({
  rows,
  grouped,
  cut,
  columns,
  start,
  end,
  scale,
  period,
  focus,
  names,
  told,
  dependency,
  onOpen,
}: {
  rows: readonly LinkRow[];
  grouped: ReturnType<typeof useGroupedItems>;
  /** How many of the period's rows were read, where some were not. */
  cut: string | null;
  columns: readonly CatalogColumn[];
  start: DayField;
  end: DayField | undefined;
  scale: TimelineScale;
  period: ReturnType<typeof timelinePeriod>;
  focus: Date;
  names: ReturnType<typeof useRowNames>;
  told: readonly CatalogColumn[];
  dependency: string | undefined;
  onOpen: (row: LinkRow) => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const words = useBarWords();
  const groupWords = useGroupWordsOf(columns, {
    locale,
    people: NO_PEOPLE,
  });
  const { collapsed } = grouped;
  // Without groups, a line is its row's.
  const items = linesRead(grouped.items, rows.length);
  const panes = useTimelinePanes({
    period,
    scale,
    todayKey: useToday(start),
    focus,
  });
  // What was scrolled was the period before: another is read from its first
  // line.
  const { ref: axis } = panes.axis;
  useEffect(() => {
    axis.current?.scrollTo({ top: 0 });
  }, [axis, period.from, period.to]);
  const { lines: inSight, height } = useLinesInSight(panes, items.length);
  const lines = inSight.map(({ index, top }) => {
    const item = items[index];
    return {
      item,
      row: item?.type === "row" ? rows[item.index] : undefined,
      top,
      // By its row: a line keeps its place in the page when others move.
      key:
        item?.type === "group"
          ? `group-${item.key}`
          : item?.type === "row"
            ? String(rows[item.index]?.id)
            : `line-${String(index)}`,
    };
  });
  const drawn = lines.flatMap(({ row, top }) =>
    row ? [{ row, middle: top + ROW / 2 }] : [],
  );
  const rowOf = (id: string) => rows.find((row) => String(row.id) === id);
  const shown = arrowLines({
    lines: drawn,
    dependency,
    start,
    end,
    // One of another period is not said late: the link reads this one's.
    rowOf,
  });
  const earlyOf = new Map(shown.map((line) => [line.rowId, line.early]));
  const barOf = (row: LinkRow) => {
    const span = barSpan(row, start, end);
    const place = span && barPlace(span, panes);
    if (!place) return null;
    const label = names.title(row);
    const after = predecessorsOf(row, dependency, (id) => {
      const before = rowOf(id);
      return before && names.title(before);
    });
    const early = earlyOf.get(String(row.id));
    const ends = onlyEnds(row, start, end);
    return (
      <Tooltip
        content={
          <RowSays
            row={row}
            name={label}
            when={whenSaid(row, start, end, intlLocale(locale))}
            ends={ends}
            columns={told}
            people={NO_PEOPLE}
          />
        }
      >
        <button
          type="button"
          aria-label={words.name(label, after, early)}
          onClick={() => onOpen(row)}
          className="absolute top-1.5 h-6 text-left text-xs"
          style={{ left: place.left, width: barTarget(place.width) }}
        >
          <BarBody
            place={place}
            label={label}
            ends={ends}
            className={cn(
              names.titleFormat(row),
              early?.size && "outline-2 outline-offset-1 outline-danger",
            )}
          />
        </button>
      </Tooltip>
    );
  };
  /**
   * On a group's own line, its days while it is folded. One whose rows were
   * not all read says so, folded or not: they are not to be had here, and days
   * left out would look free.
   */
  const lineOf = (group: GroupLine) =>
    group.first + group.count > rows.length ? (
      <span className="sticky left-0 inline-block px-3 py-2 text-xs text-muted-foreground">
        {cut}
      </span>
    ) : collapsed.has(group.key) ? (
      <FoldedDays
        rows={foldedPlaces(group).map((at) => rows[at])}
        count={group.count}
        start={start}
        end={end}
        axis={panes}
      />
    ) : null;
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <NamesPane
        pane={panes.names}
        height={height + panes.bar}
        corner={
          grouped.levels.length > 0 ? (
            <FoldGroups
              allFolded={grouped.allFolded}
              onFold={grouped.foldAll}
            />
          ) : null
        }
      >
        {lines.map(({ item, row, top, key }) =>
          row ? (
            <NameLine
              key={key}
              top={top}
              name={names.title(row)}
              format={names.titleFormat(row)}
              onOpen={() => onOpen(row)}
            />
          ) : (
            <HeadLine key={key} top={top} group={item?.type === "group"}>
              {item?.type === "group" ? (
                <GroupHeader
                  group={item}
                  title={groupWords.title(item)}
                  collapsed={collapsed.has(item.key)}
                  onToggle={() => grouped.toggle(item.key)}
                />
              ) : (
                <GroupLimit searched />
              )}
            </HeadLine>
          ),
        )}
      </NamesPane>
      <div
        {...panes.axis}
        // Folded groups leave nothing on the axis to focus: it takes the
        // keyboard itself, for the arrows to scroll it.
        {...(drawn.length === 0
          ? { role: "region", "aria-label": t`Timeline`, tabIndex: 0 }
          : {})}
        className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <div
          className="relative min-h-full"
          style={{ width: panes.width, height }}
        >
          <TimelineAxis period={period} scale={scale} perDay={panes.perDay} />
          <TimelineArrows
            arrows={arrowsBetween({
              lines: shown,
              min: panes.min,
              max: panes.max,
              perDay: panes.perDay,
            })}
            width={panes.width}
            height={height}
          />
          <TodayLine
            todayIn={panes.todayIn}
            days={period.days}
            perDay={panes.perDay}
          />
          {lines.map(({ item, row, top, key }) => (
            <div
              key={key}
              className={cn(
                "absolute left-0 w-full border-b border-border/60",
                item?.type === "group" && "bg-muted/40",
              )}
              style={{ top, height: ROW }}
            >
              {row ? barOf(row) : null}
              {item?.type === "group" ? lineOf(item) : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
