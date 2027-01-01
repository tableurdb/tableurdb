import { Button, cn, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import {
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
} from "lucide-react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, useState } from "react";
import { intlLocale } from "../../lib/format";
import { useLocale, useWhen } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useWeekStart } from "../../lib/week";
import { OPEN_LINE } from "./open-row";
import { type AxisPart, axisParts, weekendsOf } from "./timeline-axis";
import { FOLDED_ROWS, takenDays } from "./timeline-groups";
import { type Arrow, arrowHead, arrowPath, barSpan } from "./timeline-links";
import {
  barHoldsName,
  dayWidth,
  namesWidth,
  openingScroll,
  type timelinePeriod,
  timelineScale,
  type TimelineScale,
} from "./timeline-period";
import {
  type DatedRow,
  dayDate,
  daysBetween,
  daysOf,
  type DayField,
} from "./view-days";

/**
 * What a timeline is drawn with: the same for the timeline of a table, whose
 * bars are dragged, and for the one a public link shows, which changes
 * nothing.
 */

type Period = ReturnType<typeof timelinePeriod>;

export const DAY = 86_400_000;
/** The height of a line, in pixels. */
export const ROW = 36;
/** The axis over the lines, in two lines of its own. */
export const HEADER = 40;
/** The least a day takes at each scale, in pixels. */
const SCALE: Record<TimelineScale, number> = {
  weeks: 28,
  day: 40,
  week: 12,
  month: 4,
};
/** The least room the name of a part of the axis takes, in pixels. */
const AXIS_NAME = 20;
/** How a period is named at each scale, from its first day to its last. */
const PERIOD_NAMES: Record<TimelineScale, Intl.DateTimeFormatOptions> = {
  weeks: { day: "numeric", month: "short", year: "numeric" },
  day: { month: "long", year: "numeric" },
  week: { month: "short", year: "numeric" },
  month: { year: "numeric" },
};

function utcDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

/** The period shown, and the steps to the one before, the next, today's. */
export function TimelineSteps({
  period,
  scale,
  onStep,
  onToday,
}: {
  period: Period;
  scale: TimelineScale;
  onStep: (step: -1 | 1) => void;
  onToday: () => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const name = new Intl.DateTimeFormat(
    intlLocale(locale),
    PERIOD_NAMES[scale],
  ).formatRange(period.first, period.last);
  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        aria-label={t`Previous period`}
        onClick={() => onStep(-1)}
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </Button>
      <span className="min-w-40 text-center text-sm font-medium first-letter:uppercase max-md:min-w-32">
        {name}
      </span>
      <Button
        size="icon"
        variant="ghost"
        aria-label={t`Next period`}
        onClick={() => onStep(1)}
      >
        <ChevronRight className="h-4 w-4" aria-hidden />
      </Button>
      <Button size="xs" variant="outline" onClick={onToday}>
        {t`Today`}
      </Button>
    </>
  );
}

/** What the timeline shows at once: four weeks, a month, a quarter, a year. */
export function TimelineScaleChoice({
  scale,
  onScale,
}: {
  scale: TimelineScale;
  onScale: (scale: TimelineScale) => void;
}) {
  const { t } = useLingui();
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      {t`Scale`}
      <Select
        className="h-7 w-auto text-xs"
        value={scale}
        onChange={(event) => onScale(timelineScale(event.target.value))}
      >
        <option value="weeks">{t`4 weeks`}</option>
        <option value="day">{t`Month`}</option>
        <option value="week">{t`Quarter`}</option>
        <option value="month">{t`Year`}</option>
      </Select>
    </label>
  );
}

type Pane = Pick<HTMLDivElement, "scrollTop">;
type Scrolled = { currentTarget: HTMLDivElement };

/**
 * Brings the other pane to the line this one was scrolled to. `brought` holds
 * where each was last brought: a pane found there only follows, and answers
 * nothing. Sent back, its line held the one that leads, which had gone on
 * since: a turn of the wheel stopped after a line where scrolling is smooth.
 */
export function followPane(
  brought: WeakMap<Pane, number>,
  pane: Pane,
  other: Pane | null,
): void {
  const { scrollTop } = pane;
  if (!other || brought.get(pane) === scrollTop) return;
  brought.delete(pane);
  if (other.scrollTop === scrollTop) return;
  other.scrollTop = scrollTop;
  // As it was taken: a pane may round it, or stop short of it.
  brought.set(other, other.scrollTop);
}

/** Opens the axis on a day of its period, or on its first. */
function openOn(pane: HTMLElement | null, day: number | null, perDay: number) {
  if (!pane) return;
  const shown = pane.clientWidth;
  pane.scrollLeft = openingScroll({ today: day, perDay, shown });
}

/**
 * The two panes of a timeline, the names and the axis, which scroll down
 * together. The axis stretches a short period to its width, and opens on
 * today where the period holds it: asked for the same `focus` again, it goes
 * back there.
 */
export function useTimelinePanes({
  period,
  scale,
  todayKey,
  focus,
}: {
  period: Period;
  scale: TimelineScale;
  /** Today, as the field that places the rows counts its days. */
  todayKey: string;
  focus: Date;
}) {
  const names = useRef<HTMLDivElement>(null);
  const axis = useRef<HTMLDivElement>(null);
  const brought = useRef(new WeakMap<Pane, number>());
  // Its own scrollbar takes height the names must scroll by too, or the two
  // panes stop short of the last line.
  const [shown, setShown] = useState({ width: 0, bar: 0 });
  const perDay = dayWidth({
    least: SCALE[scale],
    days: period.days,
    shown: shown.width,
  });
  const min = utcDay(period.first);
  const todayIn = daysBetween(period.from, todayKey);
  const opensOn = todayIn >= 0 && todayIn < period.days ? todayIn : null;
  useEffect(() => {
    openOn(axis.current, opensOn, perDay);
  }, [min, period.days, opensOn, perDay, focus]);
  useEffect(() => {
    const pane = axis.current;
    if (!pane) return;
    const observer = new ResizeObserver(() =>
      setShown({
        width: pane.clientWidth,
        bar: pane.offsetHeight - pane.clientHeight,
      }),
    );
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  return {
    names: {
      ref: names,
      onScroll: ({ currentTarget }: Scrolled) =>
        followPane(brought.current, currentTarget, axis.current),
    },
    axis: {
      ref: axis,
      onScroll: ({ currentTarget }: Scrolled) =>
        followPane(brought.current, currentTarget, names.current),
    },
    /** Pixels a day takes. */
    perDay,
    /** The period, from its first day to the one after its last. */
    min,
    max: min + period.days * DAY,
    width: period.days * perDay,
    /** Today, in days from the period's first: outside it, or in it. */
    todayIn,
    /** The height the axis's own scrollbar takes. */
    bar: shown.bar,
    /** The axis has its width, and opened by it. */
    measured: shown.width > 0,
    /** Goes back to where it opened. */
    reopen: () => openOn(axis.current, opensOn, perDay),
    /** Brings a bar in sight across the axis, if none of it is. */
    bringBar: ({ left, width }: { left: number; width: number }) => {
      const pane = axis.current;
      if (!pane) return;
      const from = pane.scrollLeft;
      if (left + width <= from || left >= from + pane.clientWidth) {
        openOn(pane, left / perDay, perDay);
      }
    },
  };
}

/**
 * The lines in sight, among `count` of one height, each with where it starts
 * under the axis. TanStack Virtual hands back a mutable instance, so the React
 * Compiler leaves this hook as written; what it gives is plain.
 */
export function useLinesInSight(
  { axis, bar }: Pick<ReturnType<typeof useTimelinePanes>, "axis" | "bar">,
  count: number,
  /**
   * A line drawn wherever it is, as a pointer holds what it shows. Asked at
   * each drawing: rows read or gone above it move it, and nothing else says so.
   */
  kept?: () => number | undefined,
) {
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => axis.ref.current,
    estimateSize: () => ROW,
    overscan: 10,
    // The axis stands over the lines, and its scrollbar under them: a line
    // gone to is under neither.
    scrollPaddingEnd: HEADER + bar,
    rangeExtractor: (range) => {
      const drawn = defaultRangeExtractor(range);
      const line = kept?.();
      // Rows gone, the count says so before the pages past it are read again.
      if (line === undefined || line >= range.count || drawn.includes(line))
        return drawn;
      return [...drawn, line].sort((a, b) => a - b);
    },
  });
  return {
    lines: virtualizer
      .getVirtualItems()
      .map(({ index, start }) => ({ index, top: HEADER + start })),
    /** The height of them all, the axis over them included. */
    height: HEADER + virtualizer.getTotalSize(),
    /** The first line in sight. */
    top: () =>
      virtualizer.getVirtualItemForOffset(axis.ref.current?.scrollTop ?? 0)
        ?.index ?? 0,
    /** Brings a line in sight, if it is not; or to the top. */
    bring: (index: number, align: "auto" | "start" = "auto") =>
      virtualizer.scrollToIndex(index, { align }),
  };
}

/** The column of names beside the axis: a pane of its own, never under a bar. */
export function NamesPane({
  pane,
  height,
  corner,
  children,
}: {
  pane: ReturnType<typeof useTimelinePanes>["names"];
  /** The height of its lines, the axis's scrollbar counted. */
  height: number;
  /** What stands over the names, beside the axis. */
  corner?: React.ReactNode;
  children: React.ReactNode;
}) {
  const width = namesWidth(useNarrowScreen());
  return (
    <div
      {...pane}
      className="shrink-0 overflow-x-hidden overflow-y-auto border-r border-border bg-card [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      style={{ width }}
    >
      <div className="relative" style={{ height }}>
        <div
          className="sticky top-0 z-sticky flex items-center border-b border-border bg-card px-1"
          style={{ height: HEADER }}
        >
          {corner}
        </div>
        {children}
      </div>
    </div>
  );
}

/** A line of the names that holds no row: a group's header, or a word. */
export function HeadLine({
  top,
  group,
  children,
}: {
  top: number;
  group: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "absolute left-0 flex w-full flex-col justify-center border-b border-border px-1",
        group && "bg-muted/40",
      )}
      style={{ top, height: ROW }}
    >
      {children}
    </div>
  );
}

/** A row's name at the head of its line, which opens it. */
export function NameLine({
  top,
  name,
  format,
  marked,
  onOpen,
}: {
  top: number;
  /** Unset while the row is read. */
  name: string | undefined;
  format?: string;
  /** Its panel is open. */
  marked?: boolean;
  onOpen: () => void;
}) {
  return (
    <div className="absolute left-0 w-full" style={{ top, height: ROW }}>
      {name === undefined ? (
        <span
          aria-hidden
          className="m-3 block h-3 w-2/3 animate-pulse rounded-sm bg-muted"
        />
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className={cn(
            "relative block h-full w-full truncate border-b border-border px-3 text-left text-sm hover:bg-muted",
            format,
            marked && OPEN_LINE,
          )}
          aria-current={marked ? "true" : undefined}
        >
          {name}
        </button>
      )}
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

/** The axis over the lines, and the weekends tinted under them. */
export function TimelineAxis({
  period,
  scale,
  perDay,
}: {
  period: Period;
  scale: TimelineScale;
  perDay: number;
}) {
  const { locale } = useLocale();
  const { over, under } = axisParts(period, scale, useWeekStart());
  // A month by its short name; over a day, the letter of its weekday.
  const named = new Intl.DateTimeFormat(
    intlLocale(locale),
    scale === "day" || scale === "weeks"
      ? { weekday: "narrow" }
      : { month: "short" },
  );
  // Over a year they would be a stripe every few pixels.
  const weekends =
    scale === "month" ? [] : weekendsOf(period.from, period.days);
  return (
    <>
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
          parts={over}
          perDay={perDay}
          nameOf={(day) => named.format(dayDate(day))}
        />
        <AxisLine
          parts={under}
          perDay={perDay}
          nameOf={(day) => String(dayDate(day).getDate())}
        />
      </div>
    </>
  );
}

/** What folds every group at once, or opens them all, over their names. */
export function FoldGroups({
  allFolded,
  onFold,
}: {
  allFolded: boolean;
  onFold: () => void;
}) {
  const { t } = useLingui();
  const Icon = allFolded ? ChevronsUpDown : ChevronsDownUp;
  return (
    <Button
      size="xs"
      variant="ghost"
      className="min-w-0 text-muted-foreground"
      onClick={onFold}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="truncate">
        {allFolded ? t`Expand all` : t`Collapse all`}
      </span>
    </Button>
  );
}

/** The line of today, down a period that holds it. */
export function TodayLine({
  todayIn,
  days,
  perDay,
}: {
  todayIn: number;
  days: number;
  perDay: number;
}) {
  if (todayIn < 0 || todayIn >= days) return null;
  return (
    <div
      className="absolute bottom-0 w-px bg-primary opacity-60"
      style={{ top: HEADER, left: todayIn * perDay }}
      aria-hidden
    />
  );
}

/** The arrows from the bars that rows come after to theirs. */
export function TimelineArrows({
  arrows,
  width,
  height,
}: {
  arrows: readonly Arrow[];
  width: number;
  height: number;
}) {
  if (arrows.length === 0) return null;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 z-lifted overflow-visible"
      width={width}
      height={height}
    >
      {arrows.map((arrow) => (
        <g key={arrow.key}>
          <path
            d={arrowPath(arrow, ROW)}
            fill="none"
            strokeWidth={arrow.early ? 2 : 1.5}
            className={
              arrow.early ? "stroke-danger" : "stroke-muted-foreground"
            }
          />
          <path
            d={arrowHead(arrow)}
            className={arrow.early ? "fill-danger" : "fill-muted-foreground"}
          />
        </g>
      ))}
    </svg>
  );
}

/**
 * What a bar is called: its row, then the rows it comes after and those it
 * starts too soon for, which its arrows show; and the days it covers.
 */
export function useBarWords() {
  const { t } = useLingui();
  const when = useWhen();
  return {
    /** Unset for a row that comes after none: its name is on it. */
    name: (
      label: string,
      after: ReadonlyArray<{ id: string; label: string }>,
      early: ReadonlySet<string> | undefined,
    ): string | undefined => {
      if (after.length === 0) return undefined;
      const named = (items: typeof after) =>
        items.map((item) => item.label).join(", ");
      const rows = named(after);
      const soon = named(after.filter((item) => early?.has(item.id)));
      return soon
        ? t`${{ name: label }}, comes after ${{ rows }}, starts before ${{ early: soon }} ends`
        : t`${{ name: label }}, comes after ${{ rows }}`;
    },
    days: (row: DatedRow, start: DayField, end: DayField | undefined) => {
      const days = daysOf(row, start, end);
      if (!days) return "";
      const from = when.day(dayDate(days.from));
      const to = when.day(dayDate(days.to));
      return from === to ? from : `${from} – ${to}`;
    },
  };
}

/**
 * Where a bar is drawn along its period, and where an edge cuts it square. One
 * that is `held` stays at the edge it was carried past, a day long.
 */
export function barPlace(
  span: { from: number; until: number },
  axis: { min: number; max: number; perDay: number },
  held = false,
) {
  const { min, max, perDay } = axis;
  if (!held && (span.until <= min || span.from >= max)) return null;
  const from = Math.max(Math.min(span.from, max - DAY), min);
  const until = Math.min(Math.max(span.until, min + DAY), max);
  return {
    left: ((from - min) / DAY) * perDay,
    width: Math.max(perDay, ((until - from) / DAY) * perDay),
    cutBefore: span.from < min,
    cutAfter: span.until > max,
  };
}

/** A bar as wide as its days, over its row's name where it has room for it. */
export function BarBody({
  place,
  label,
  ends,
  className,
}: {
  place: NonNullable<ReturnType<typeof barPlace>>;
  label: string;
  /** Its day is the one it ends on, and it does not say when it starts. */
  ends: boolean;
  className?: string | undefined;
}) {
  const roomy = barHoldsName(place.width);
  return (
    <span
      className={cn(
        "block h-full truncate rounded-md bg-primary leading-6 text-primary-foreground",
        roomy && "px-2",
        ends &&
          "border-2 border-dashed border-primary bg-card leading-5 text-foreground",
        place.cutBefore && "rounded-l-none",
        place.cutAfter && "rounded-r-none",
        className,
      )}
      style={{ width: place.width }}
    >
      {/* Too short for the name, a bar keeps it for a screen reader. */}
      <span className={roomy ? undefined : "sr-only"}>{label}</span>
    </span>
  );
}

/**
 * The days a folded group's rows take, on its own line: who is free, and who
 * has two things at once. Its rows, unfolded, say the same one by one.
 */
export function FoldedDays(props: {
  /** Those not read yet are missing. */
  rows: ReadonlyArray<DatedRow | undefined>;
  count: number;
  start: DayField;
  end: DayField | undefined;
  axis: { min: number; max: number; perDay: number };
}) {
  const { t } = useLingui();
  const { min, max, perDay } = props.axis;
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
