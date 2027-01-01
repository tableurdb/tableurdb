import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import {
  useEffect,
  useRef,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import {
  HOUR_HEIGHT,
  hoursShowing,
  openingHours,
  type PlacedRow,
} from "./calendar-hours";
import { dayMark, dayStop, WEEK_KEYS, type DayStop } from "./calendar-parts";
import { useMinuteNow } from "./use-clock";
import { VIEW_BODY } from "./view-common";
import { dayDate, isWeekend, type DayKept } from "./view-days";

/**
 * A week or a day of a calendar: a column a day and, where the field that
 * places the rows keeps a time, its hours down the page. A field of days has
 * no hours: a column then lists its rows whole.
 */

const pixels = (minutes: number) => (minutes / 60) * HOUR_HEIGHT;

/**
 * What an event has room for along its hours: its lines of text, and whether
 * it may say both its hours. Beside others in a week, it is too narrow to.
 */
export function eventRoom(
  placed: Omit<PlacedRow<unknown>, "row">,
  days: number,
): { lines: number; roomy: boolean } {
  const height = pixels(placed.until - placed.from);
  const lines = Math.max(1, Math.floor((height - 6) / 16));
  return { lines, roomy: lines > 1 && (days === 1 || placed.lanes === 1) };
}

/** The hours down the left of the page. */
function Hours() {
  const { t } = useLingui();
  const { locale } = useLocale();
  const hour = new Intl.DateTimeFormat(intlLocale(locale), {
    timeStyle: "short",
    timeZone: "UTC",
  });
  return (
    <div
      // Each event says its own hour.
      aria-hidden
      className="sticky left-0 z-corner row-span-2 grid grid-rows-subgrid border-r border-rule bg-head text-right text-micro text-muted-foreground"
    >
      <span className="sticky top-0 z-corner flex items-end justify-end border-b border-strong-border bg-head px-1 py-1">
        {t`All day`}
      </span>
      <span className="relative" style={{ height: pixels(24 * 60) }}>
        {Array.from({ length: 23 }, (_, index) => (
          <span
            key={index}
            className="absolute right-1 -translate-y-1/2 whitespace-nowrap tabular-nums"
            style={{ top: pixels((index + 1) * 60) }}
          >
            {hour.format(Date.UTC(2024, 0, 1, index + 1))}
          </span>
        ))}
      </span>
    </div>
  );
}

export function HoursPage({
  scroller,
  busy,
  days,
  hours,
  firsts,
  children,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  /** Its rows are being read. */
  busy: boolean;
  days: number;
  /** The field that places the rows keeps a time. */
  hours: boolean;
  /** The minutes the rows shown start at: the page opens on the first. */
  firsts: readonly number[];
  children: ReactNode;
}) {
  // Opened once on its morning; where one scrolls to is then kept from one
  // week to the next.
  const opened = useRef(false);
  const opening = hours && !busy ? openingHours(firsts) : null;
  useEffect(() => {
    if (opened.current || opening === null) return;
    opened.current = true;
    scroller.current?.scrollTo({ top: opening });
  }, [opening, scroller]);
  return (
    <div
      ref={scroller}
      aria-busy={busy}
      className={cn(VIEW_BODY, "isolate grid overflow-auto")}
      style={{
        gridTemplateColumns: `${hours ? "4rem " : ""}repeat(${String(days)}, minmax(6rem, 1fr))`,
        // The page is shorter than its hours: rows that size themselves
        // would keep to the least, and what stands over the hours fall on them.
        gridTemplateRows: hours ? "max-content max-content" : "1fr",
      }}
    >
      {hours ? <Hours /> : null}
      {children}
    </div>
  );
}

/** Scrolls the page for a row that starts at `minute` to be read. */
export function bringMinute(
  page: HTMLElement | null,
  minute: number,
  least: boolean,
): void {
  const hours = page?.querySelector("[data-hours]");
  if (!page || !hours) return;
  const down = page.scrollTop;
  // What stands over the hours stays there, and leaves them the rest.
  const over =
    hours.getBoundingClientRect().top + down - page.getBoundingClientRect().top;
  const room = page.clientHeight - over;
  page.scrollTo({ top: hoursShowing(minute, { down, room, least }) });
}

/** What a part of a day takes to have rows dropped on it. */
type DropPart = Omit<
  ComponentProps<"div">,
  "className" | "children" | "style"
> & { ref?: RefObject<HTMLDivElement | null> };

/** One day of the page: the rows that last it whole, then its hours. */
export function HoursDay({
  picked,
  head,
  lit,
  top,
  whole,
  hours,
  children,
  ...stop
}: DayStop & {
  picked: boolean;
  /** Its name stands over it: a day alone has it in the bar. */
  head: boolean;
  /** Something carried is over the rows that last the day. */
  lit?: boolean;
  top?: DropPart;
  /** The rows over the hours; every row, for a field of days. */
  whole: ReactNode;
  /** Its hours, for a field that keeps a time. */
  hours?: DropPart | undefined;
  /** What stands along its hours. */
  children?: ReactNode;
}) {
  const { locale } = useLocale();
  const weekday = new Intl.DateTimeFormat(intlLocale(locale), {
    weekday: "short",
  });
  return (
    <div
      {...dayStop(stop, WEEK_KEYS)}
      className={cn(
        "grid min-w-0 grid-rows-subgrid border-r border-rule bg-card focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
        // Scrolled to, a day stands beside the hours, and not under them.
        hours && "row-span-2 scroll-ml-16",
      )}
    >
      <div
        {...top}
        className={cn(
          "flex min-w-0 flex-col gap-1 p-1",
          hours &&
            "sticky top-0 z-header min-h-8 border-b border-strong-border",
          lit ? "bg-selection" : "bg-card",
        )}
      >
        {head ? (
          <span
            className={cn(
              "flex items-center gap-1 text-xs text-muted-foreground",
              !hours && "sticky top-0 bg-card py-1",
            )}
          >
            <span className="capitalize">
              {weekday.format(dayDate(stop.day))}
            </span>
            <span className={dayMark(stop.today)}>
              {Number(stop.day.slice(8, 10))}
            </span>
          </span>
        ) : null}
        {whole}
      </div>
      {hours ? (
        <div
          {...hours}
          data-hours
          className={cn(
            "relative",
            isWeekend(stop.day) && "bg-muted/35",
            picked && "bg-selection/40",
          )}
          style={{
            height: pixels(24 * 60),
            backgroundImage: `repeating-linear-gradient(to bottom, transparent 0 ${String(HOUR_HEIGHT - 1)}px, var(--tdb-rule) ${String(HOUR_HEIGHT - 1)}px ${String(HOUR_HEIGHT)}px)`,
          }}
        >
          {/* Beside the rows, a strip of the day is always free to press. */}
          <div className="absolute inset-y-0 right-2 left-0">{children}</div>
        </div>
      ) : null}
    </div>
  );
}

/** Where a row stands along its day's hours. */
export function hourPlace(
  placed: Omit<PlacedRow<unknown>, "row">,
): CSSProperties {
  const width = 100 / placed.lanes;
  return {
    top: pixels(placed.from),
    height: pixels(placed.until - placed.from),
    left: `${String(placed.lane * width)}%`,
    width: `${String(width)}%`,
  };
}

/** The row being drawn down a day's hours, and those it would take. */
export function NewRowHours({
  placed,
  time,
}: {
  placed: Omit<PlacedRow<unknown>, "row">;
  time: string;
}) {
  return (
    <div
      aria-hidden
      data-new-row
      className="pointer-events-none absolute z-lifted overflow-hidden rounded border border-primary bg-selection px-1 py-0.5 text-xs font-medium text-foreground tabular-nums"
      style={hourPlace(placed)}
    >
      {time}
    </div>
  );
}

/** Where a row carried over the hours would start. */
export function LandingLine({ minute }: { minute: number }) {
  const { locale } = useLocale();
  const hour = new Intl.DateTimeFormat(intlLocale(locale), {
    timeStyle: "short",
    timeZone: "UTC",
  });
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 z-mark border-t-2 border-primary"
      style={{ top: pixels(minute) }}
    >
      <span className="absolute bottom-full left-0 mb-0.5 rounded-sm border border-border bg-card px-1.5 py-0.5 text-xs whitespace-nowrap text-foreground shadow-sm">
        {hour.format(Date.UTC(2024, 0, 1, 0, minute))}
      </span>
    </div>
  );
}

/** The time it is, across today's hours, by the clock the field keeps. */
export function NowLine({ kept }: { kept: DayKept }) {
  const minute = useMinuteNow(kept);
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute -right-2 left-0 z-lifted h-0.5 bg-margin contrast-own"
      style={{ top: pixels(minute) }}
    />
  );
}

/**
 * The hours an event says: the one it starts at and, when it has one and is
 * drawn with room for both, the one it ends at.
 */
export function hoursSaid(input: {
  hour: Intl.DateTimeFormat;
  starts: string;
  ends: string | undefined;
  roomy: boolean;
}): string {
  const { hour, starts, ends, roomy } = input;
  const from = hour.format(new Date(starts));
  // Not `formatRange`: past midnight it writes both dates out.
  return ends !== undefined && roomy
    ? `${from}–${hour.format(new Date(ends))}`
    : from;
}
