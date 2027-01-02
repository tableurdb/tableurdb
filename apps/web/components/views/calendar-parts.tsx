import {
  Button,
  Checkbox,
  cn,
  Loading,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SkeletonText,
} from "@tableurdb/ui";
import type { ShownDays } from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { formatNumber, intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { useWeekStart } from "../../lib/week";
import { LoadFailed } from "../shell/load-failed";
import {
  calendarPeriod,
  calendarScale,
  holdsDay,
  stepPeriod,
  type CalendarScale,
} from "./calendar-period";
import { dayDate, isWeekend, weekdayNames, type DayPart } from "./view-days";

/**
 * What a calendar's page is drawn with: the same for the calendar of a table,
 * where rows are carried from day to day, and for the calendar a public
 * link shows, which changes nothing. A month's squares are here; the hours of
 * a week or a day, in `hours-page.tsx`.
 */

/** Rows a day names; the others are counted under them. */
export const NAMED_ON_DAY = 6;

/** Rows the list of a day reads; past them, it says how many there are. */
export const DAY_ROWS = 200;

/** How a period is written over the calendar: a week, by its first and last days. */
function usePeriodName(day: string, scale: CalendarScale): string {
  const { locale } = useLocale();
  const intl = intlLocale(locale);
  const { own } = calendarPeriod(day, scale, useWeekStart());
  switch (scale) {
    case "month":
      return new Intl.DateTimeFormat(intl, {
        month: "long",
        year: "numeric",
      }).format(dayDate(day));
    case "week":
      return new Intl.DateTimeFormat(intl, {
        day: "numeric",
        month: "short",
        year: "numeric",
      }).formatRange(dayDate(own.from), dayDate(own.to));
    case "day":
      return new Intl.DateTimeFormat(intl, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(dayDate(day));
  }
}

/**
 * Brings today's day in sight, asked for by what it gives, once its period is
 * read: one may have left that page further down.
 */
export function useTodayBrought(
  page: RefObject<HTMLElement | null>,
  today: string,
  loading: boolean,
): () => void {
  const [asked, setAsked] = useState(0);
  const shown = useRef(0);
  useEffect(() => {
    if (loading || shown.current === asked) return;
    shown.current = asked;
    page.current
      ?.querySelector(`[data-day="${today}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [page, loading, today, asked]);
  return () => setAsked((times) => times + 1);
}

/** The period shown, and the steps to the one before, the next, today's. */
export function PeriodSteps({
  day,
  scale,
  onDay,
}: {
  /** A day of the period shown. */
  day: string;
  scale: CalendarScale;
  /** Opens the calendar on this day's period; on today's without one. */
  onDay: (day: string | undefined) => void;
}) {
  const { t } = useLingui();
  const name = usePeriodName(day, scale);
  const [before, after] = {
    month: [t`Previous month`, t`Next month`],
    week: [t`Previous week`, t`Next week`],
    day: [t`Previous day`, t`Next day`],
  }[scale];
  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        aria-label={before}
        onClick={() => onDay(stepPeriod(day, scale, -1))}
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </Button>
      <span className="min-w-40 text-center text-sm font-medium whitespace-nowrap first-letter:uppercase max-md:min-w-32">
        {name}
      </span>
      <Button
        size="icon"
        variant="ghost"
        aria-label={after}
        onClick={() => onDay(stepPeriod(day, scale, 1))}
      >
        <ChevronRight className="h-4 w-4" aria-hidden />
      </Button>
      <Button size="xs" variant="outline" onClick={() => onDay(undefined)}>
        {t`Today`}
      </Button>
    </>
  );
}

/** What the calendar shows at once: a month, a week or a day. */
export function ScalePicker({
  scale,
  onScale,
}: {
  scale: CalendarScale;
  onScale: (scale: CalendarScale) => void;
}) {
  const { t } = useLingui();
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      {t`Scale`}
      <Select
        className="h-7 w-auto text-xs"
        value={scale}
        onChange={(event) => onScale(calendarScale(event.target.value))}
      >
        <option value="month">{t`Month`}</option>
        <option value="week">{t`Week`}</option>
        <option value="day">{t`Day`}</option>
      </Select>
    </label>
  );
}

/**
 * Whether weekends are drawn. Left out, the rows on them alone are counted
 * beside the period: a press shows them again.
 */
export function WeekendsChoice({
  hidden,
  onHidden,
}: {
  hidden: boolean;
  onHidden: (hidden: boolean) => void;
}) {
  const { t } = useLingui();
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Checkbox
        checked={hidden}
        onChange={(event) => onHidden(event.target.checked)}
      />
      {t`Hide weekends`}
    </label>
  );
}

/**
 * What a calendar says when the page it reads does not hold every row of its
 * days. Each then says how many more it has, and opens them, unless they could
 * not be counted: there are too many pairs of a first and a last day, or it
 * took too long.
 */
export function RowsPastPage({
  read,
  total,
  counted,
}: {
  read: number;
  total: number;
  counted: boolean;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  if (total <= read) return null;
  const shown = formatNumber(read, locale);
  const all = formatNumber(total, locale);
  return (
    <span className="text-xs text-muted-foreground">
      {counted
        ? t`The first ${{ shown }} of ${{ total: all }} rows`
        : t`The first ${{ shown }} of ${{ total: all }} rows: a day counts these alone`}
    </span>
  );
}

/** How many rows are on weekends left out, and the way to them. */
export function OnWeekends({
  rows,
  atLeast,
  onShow,
}: {
  rows: number;
  /** They are those of a page that does not hold every row of the period. */
  atLeast: boolean;
  onShow: () => void;
}) {
  const { t } = useLingui();
  if (rows <= 0) return null;
  return (
    <Button size="xs" variant="ghost" onClick={onShow}>
      {atLeast
        ? t`${plural(rows, {
            one: "At least # row on a hidden weekend",
            other: "At least # rows on hidden weekends",
          })}`
        : t`${plural(rows, {
            one: "# row on a hidden weekend",
            other: "# rows on hidden weekends",
          })}`}
    </Button>
  );
}

/** The days of a week over the month's page, from its first. */
export function Weekdays({ weekends }: { weekends: boolean }) {
  const { locale } = useLocale();
  const weekdays = weekdayNames(
    intlLocale(locale),
    useNarrowScreen(),
    useWeekStart(),
    weekends,
  );
  return (
    <div
      className={cn(
        "grid border-b border-l border-b-strong-border border-l-rule bg-head text-xs text-muted-foreground",
        weekends ? "grid-cols-7" : "grid-cols-5",
      )}
    >
      {weekdays.map(({ whole, shown }) => (
        <div
          key={whole}
          className="border-r border-rule px-2 py-1 capitalize max-md:text-center"
        >
          <span aria-hidden>{shown}</span>
          <span className="sr-only">{whole}</span>
        </div>
      ))}
    </div>
  );
}

/** The hour before a row's title, for a row that has one. */
function Hour({ time, along }: { time: string; along?: boolean }) {
  if (!time) return null;
  // The space is read out, where a margin would join hour and title.
  return (
    <span
      className={cn(
        "font-medium tabular-nums",
        // Along the hours its place says it: too narrow for both, an event
        // keeps its width for its title.
        along && "@max-[3.5rem]:sr-only",
      )}
    >{`${time} `}</span>
  );
}

/**
 * A row on one of its days: what it shows, then, for a row of several
 * days, which of them this is.
 */
export function EventChip({
  label,
  time,
  part,
  joined,
  lines,
  tint,
  format,
  ends,
  ...button
}: {
  label: string;
  /** The hour it starts at, for a field that keeps one. */
  time: string;
  part?: DayPart | undefined;
  /** Drawn in a day of the month: a row that goes on reaches the day's edge. */
  joined?: boolean;
  /** Drawn along a day's hours: the lines of text its height has room for. */
  lines?: number | undefined;
  tint?: string | undefined;
  format: string;
  /** Its day is the one it ends on, and it does not say when it starts. */
  ends?: boolean;
} & Omit<
  ComponentProps<"button">,
  "type" | "className" | "aria-label" | "children" | "part"
>) {
  const { t } = useLingui();
  // What it shows, then which of its days this is: what its cut edges
  // say, for who does not see them (and its name holds what is written,
  // WCAG 2.5.3).
  const shown = time ? `${time} ${label}` : label;
  const nth = String(part?.day ?? 1);
  const count = String(part?.of ?? 1);
  return (
    <button
      type="button"
      {...button}
      aria-label={part ? t`${shown}, day ${nth} of ${count}` : undefined}
      className={cn(
        "min-h-6 w-full shrink-0 rounded bg-accent px-1.5 py-0.5 text-left text-xs text-accent-foreground",
        // Along the hours it fills its time, and its edge parts it from the
        // rows beside it.
        lines
          ? "flex h-full items-start overflow-hidden border border-card px-1"
          : "truncate",
        // A row that began the day before, or goes on the next, is cut
        // square on that side and reaches the day's edge: its days join.
        joined && part && part.day > 1 && "-ml-1 w-auto rounded-l-none pl-2.5",
        joined && part && part.day < part.of && "-mr-1 w-auto rounded-r-none",
        ends && "border border-dashed border-current",
        tint && `row-tint-${tint}`,
        format,
      )}
    >
      {lines ? (
        <span
          className="line-clamp-(--lines) min-w-0 break-words"
          style={{ "--lines": lines } as CSSProperties}
        >
          <Hour time={time} along />
          {label}
        </span>
      ) : (
        <>
          <Hour time={time} />
          {label}
        </>
      )}
    </button>
  );
}

/**
 * How many rows a day holds, where a phone has no room to name them: the
 * chosen day lists them under the month.
 */
export function DayCount({ total }: { total: number }) {
  const { t } = useLingui();
  if (total <= 0) return null;
  return (
    <span className="self-center rounded-full bg-accent px-1.5 text-micro text-accent-foreground">
      <span aria-hidden>{total}</span>
      <span className="sr-only">
        {t`${plural(total, { one: "# row", other: "# rows" })}`}
      </span>
    </span>
  );
}

/** How far an arrow key moves the chosen day, on a page of whole weeks. */
const monthKeys = (weekends: boolean): Record<string, number> => ({
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: weekends ? -7 : -5,
  ArrowDown: weekends ? 7 : 5,
});

/** Along a week drawn by its hours, which the other two arrows scroll. */
export const WEEK_KEYS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
};

/**
 * The day `by` days from the one at `index` of the days drawn, when it is one
 * of the period's own: it takes the keyboard, and is the day to choose.
 */
export function stepToDay(
  page: HTMLElement | null,
  days: readonly string[],
  own: ShownDays,
  index: number,
  by: number,
): string | undefined {
  const next = days[index + by];
  if (next === undefined || !holdsDay(own, next)) return undefined;
  page?.querySelector<HTMLElement>(`[data-day="${next}"]`)?.focus();
  return next;
}

/** A day of a calendar, as the keyboard and a screen reader find it. */
export type DayStop = {
  day: string;
  /** The day in full, as it is read out: its events are heard under it. */
  name: string;
  today: boolean;
  /** The period's one stop for the Tab key. */
  tabStop: boolean;
  /** Only a day that can be chosen takes the keyboard. */
  onPick?: (() => void) | undefined;
  onStep: (by: number) => void;
  /** Enter or the space bar on the day itself. */
  onEnter?: (() => void) | undefined;
};

/** What the element of a day takes to be that stop. */
export function dayStop(
  { day, name, today, tabStop, onPick, onStep, onEnter }: DayStop,
  keys: Readonly<Record<string, number>>,
) {
  return {
    role: "group",
    "aria-label": name,
    "aria-current": today ? ("date" as const) : undefined,
    "data-day": day,
    tabIndex: onPick ? (tabStop ? 0 : -1) : undefined,
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (event.target === event.currentTarget) onPick?.();
    },
    onClick: () => onPick?.(),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      // What the day holds keeps its keys: Enter on an event opens it.
      if (!onPick || event.target !== event.currentTarget) return;
      const by = keys[event.key];
      if (by !== undefined) {
        event.preventDefault();
        onStep(by);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onEnter?.();
      }
    },
  };
}

/** A day's number, marked when it is today's. */
export function dayMark(today: boolean): string {
  return cn(
    "rounded-full px-1.5 text-xs",
    today && "bg-primary text-primary-foreground",
  );
}

/** One day of a month's page, and what it holds. */
export function DayCell({
  day,
  name,
  inMonth,
  today,
  picked,
  tabStop,
  weekends,
  short,
  lit,
  onPick,
  onStep,
  onEnter,
  children,
  ...cell
}: DayStop & {
  inMonth: boolean;
  /** The day chosen: for "Add a row", or to list its rows on a phone. */
  picked: boolean;
  /** Its page draws weekends: a week is of seven days, or of five. */
  weekends: boolean;
  /** A phone's day: its rows are counted, and listed under the month. */
  short?: boolean | undefined;
  /** Something carried is over it. */
  lit?: boolean | undefined;
} & Omit<
    ComponentProps<"div">,
    keyof ReturnType<typeof dayStop> | "className"
  >) {
  return (
    <div
      {...cell}
      {...dayStop(
        { day, name, today, tabStop, onPick, onStep, onEnter },
        monthKeys(weekends),
      )}
      className={cn(
        // A day is a square of the sheet, ruled as the grid is; a day of
        // another month takes the sheet's header colour.
        "flex flex-col gap-1 overflow-hidden border-r border-b border-rule bg-card p-1 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
        short ? "min-h-12" : "min-h-28",
        isWeekend(day) && "bg-muted/35",
        !inMonth && "bg-head text-muted-foreground",
        picked && "bg-selection/40",
        lit && "bg-selection",
      )}
    >
      <span className={cn("self-end", dayMark(today))}>
        {Number(day.slice(8, 10))}
      </span>
      {children}
    </div>
  );
}

/**
 * The days of a month's page. A week is as tall as its fullest day, and
 * the month scrolls: a week of the height left to it cut the events past
 * its edge. On a phone the month keeps half the window, and the chosen
 * day's rows the rest.
 */
export function MonthPage({
  ref,
  busy,
  weekends,
  short,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  /** Its rows are being read. */
  busy: boolean;
  weekends: boolean;
  short: boolean;
  children: ReactNode;
}) {
  return (
    <div
      ref={ref}
      aria-busy={busy}
      className={cn(
        "grid auto-rows-[minmax(min-content,auto)] overflow-y-auto border-l border-rule",
        weekends ? "grid-cols-7" : "grid-cols-5",
        short ? "max-h-[50%] shrink-0" : "min-h-0 flex-1",
      )}
    >
      {children}
    </div>
  );
}

/**
 * The rows of a day that its square does not name: how many, and, behind
 * the count, what `children` lists of them. Without a list to open, the
 * count alone.
 */
export function MoreOfDay({
  more: undrawn,
  dayName: day,
  children,
}: {
  more: number;
  dayName: string;
  /** The list the count opens, given the way to close it. */
  children?: ((close: () => void) => ReactNode) | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const [open, setOpen] = useState(false);
  if (undrawn <= 0) return null;
  // Named as the sentence names them.
  const more = formatNumber(undrawn, locale);
  if (!children) {
    return <span className="text-micro text-muted-foreground">+{more}</span>;
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger>
        <button
          type="button"
          // The name holds the count as it is written (WCAG 2.5.3).
          aria-label={t`${plural(undrawn, {
            one: `+${more} row on ${day}`,
            other: `+${more} rows on ${day}`,
          })}`}
          // As large as a pointer needs, whatever the size of its text.
          className="inline-flex min-h-6 min-w-6 items-center self-start rounded px-1 text-micro text-muted-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          // The day under it takes a click to be picked, two to add a row,
          // and keys to move from day to day.
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          +{more}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        {open ? children(() => setOpen(false)) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A day's rows by their names, under the day's: each name opens its row. It
 * says what became of reading them, and how many the list leaves out.
 */
export function DayRowNames<Row extends Readonly<Record<string, unknown>>>({
  dayName,
  read,
  rows,
  total: all,
  title,
  timeOf,
  onOpen,
}: {
  dayName: string;
  read: {
    isLoading: boolean;
    isError: boolean;
    isSuccess: boolean;
    error: unknown;
  };
  rows: readonly Row[];
  /** How many the day holds. */
  total: number;
  title: (row: Row) => string;
  /** The hour a row starts at on that day, as its chip writes it. */
  timeOf: (row: Row) => string;
  onOpen: (row: Row) => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const shown = formatNumber(rows.length, locale);
  const total = formatNumber(all, locale);
  return (
    <div className="flex max-h-80 flex-col">
      <p className="border-b border-border px-3 py-2 text-xs font-semibold first-letter:uppercase">
        {dayName}
      </p>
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
      <ul className="overflow-y-auto p-1">
        {rows.map((row) => (
          <li key={String(row.id)}>
            <button
              type="button"
              className="w-full truncate rounded px-2 py-1 text-left text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => onOpen(row)}
            >
              <Hour time={timeOf(row)} />
              {title(row)}
            </button>
          </li>
        ))}
      </ul>
      {all > rows.length ? (
        <p className="border-t border-border px-3 py-1.5 text-micro text-muted-foreground">
          {t`The first ${shown} of ${total} rows`}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The chosen day's rows, under the month on a phone, where a day is too
 * narrow to name them.
 */
export function ChosenDay({
  name,
  empty,
  children,
}: {
  name: string;
  /** The day holds no row at all. */
  empty: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <section
      aria-label={name}
      className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto border-t border-strong-border px-3 py-2"
    >
      <h2 className="text-xs font-semibold first-letter:uppercase">{name}</h2>
      {empty ? (
        <p className="text-xs text-muted-foreground">{t`No rows on this day.`}</p>
      ) : null}
      {children}
    </section>
  );
}
