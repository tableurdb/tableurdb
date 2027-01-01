/**
 * A date, or a date and time, typed segment by segment in the reader's
 * language or picked from a calendar (React Aria, ADR 0012). Screen
 * readers name each segment (day, month, hour), the arrows change it,
 * and the calendar is a grid of days under its month's name.
 */
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { createContext, type ReactNode, use } from "react";
import {
  Button as AriaButton,
  Calendar,
  CalendarCell,
  CalendarGrid,
  DateFieldStateContext,
  DateInput,
  DatePicker as AriaDatePicker,
  DateSegment,
  Dialog as AriaDialog,
  Group,
  Heading,
  I18nProvider,
  Popover as AriaPopover,
  type DateSegmentProps,
  type DateValue,
} from "react-aria-components";
import { cn } from "./cn";
import { type DateOrder, inOrder } from "./date-order";
import { readSeparators } from "./date-separators";

export type { DateOrder, DateValue };
export {
  CalendarDate,
  CalendarDateTime,
  getLocalTimeZone,
  now,
  parseAbsolute,
  parseDate,
  parseDateTime,
  toCalendarDate,
  toZoned,
} from "@internationalized/date";

/** The day a calendar's weeks start on; its language's own when undefined. */
type FirstDay = "mon" | "sun" | "sat";
const FirstDayContext = createContext<FirstDay | undefined>(undefined);

type DatePickerProps = {
  value: DateValue | null;
  onChange: (value: DateValue | null) => void;
  /** `day` for a date; `minute` adds the time. */
  granularity?: "day" | "minute";
  hourCycle?: 12 | 24;
  /** Hides the time zone a date and time is shown in. */
  hideTimeZone?: boolean;
  /** What an empty field starts from, such as today in its time zone. */
  placeholderValue?: DateValue;
  /** The order of its parts, when its field writes dates in another. */
  order?: DateOrder | undefined;
  isOpen?: boolean;
  onOpenChange?: (isOpen: boolean) => void;
  autoFocus?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  isRequired?: boolean;
  /** Its value is refused: drawn so, and said so to assistive technology. */
  isInvalid?: boolean;
  /** Shown, and not changed. */
  isDisabled?: boolean;
  /** `cell` covers a grid cell; `field` sits in a form. */
  variant?: "cell" | "field";
  className?: string;
};

// Each part is a target of its own, 24 pixels wide at least (WCAG 2.2,
// target size): French writes an empty day "jj", half as wide as "dd".
const segmentClass =
  "inline-block min-w-6 rounded px-0.5 text-center tabular-nums outline-none data-[placeholder]:text-muted-foreground data-[type=literal]:min-w-0 data-[type=literal]:px-0 data-[type=literal]:text-muted-foreground data-[focused]:bg-primary data-[focused]:text-primary-foreground data-[focused]:data-[placeholder]:text-primary-foreground";

const navButton =
  "inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-muted data-[focus-visible]:outline-2 data-[focus-visible]:outline-ring";

const dayClass =
  "flex h-8 w-8 cursor-default items-center justify-center rounded-md text-sm tabular-nums data-[outside-month]:hidden data-[hovered]:bg-muted data-[selected]:bg-primary data-[selected]:text-primary-foreground data-[focus-visible]:outline-2 data-[focus-visible]:outline-ring data-[disabled]:opacity-40 data-[unavailable]:line-through";

export function DatePicker(props: DatePickerProps) {
  const cell = props.variant === "cell";
  const firstDay = use(FirstDayContext);
  return (
    <AriaDatePicker
      value={props.value}
      onChange={props.onChange}
      granularity={props.granularity ?? "day"}
      hourCycle={props.hourCycle}
      hideTimeZone={props.hideTimeZone}
      placeholderValue={props.placeholderValue}
      isOpen={props.isOpen}
      onOpenChange={props.onOpenChange}
      autoFocus={props.autoFocus}
      id={props.id}
      aria-label={props["aria-label"]}
      aria-labelledby={props["aria-labelledby"]}
      aria-describedby={props["aria-describedby"]}
      isRequired={props.isRequired}
      isInvalid={props.isInvalid}
      isDisabled={props.isDisabled}
      shouldForceLeadingZeros
      // In a cell, the field grows past a narrow column to show it all.
      className={cn(cell && "h-full min-w-full w-max", props.className)}
    >
      <Group
        className={cn(
          "flex items-center gap-1 bg-card text-sm text-foreground",
          cell
            ? "h-full w-full gap-2 border-2 border-primary px-2 shadow-lg"
            : "h-9 w-full rounded-md border border-border px-2.5 data-[focus-within]:outline-2 data-[focus-within]:outline-ring data-[invalid]:border-danger data-[disabled]:opacity-60",
        )}
      >
        <DateInput
          ref={readSeparators}
          className={cn(
            "flex items-center whitespace-nowrap",
            !cell && "min-w-0 flex-1 overflow-hidden",
          )}
        >
          {(segment) => <PartInPlace segment={segment} order={props.order} />}
        </DateInput>
        <AriaButton className={cn(navButton, "h-6 w-6 shrink-0")}>
          <CalendarDays className="h-4 w-4" aria-hidden />
        </AriaButton>
      </Group>
      <AriaPopover
        placement="bottom start"
        // In a low window its month scrolls: the page does not, meanwhile.
        className="z-menu overflow-y-auto rounded-sm border border-border bg-card p-3 text-foreground shadow-lg outline-none"
      >
        <AriaDialog className="outline-none">
          <Calendar firstDayOfWeek={firstDay}>
            <header className="flex items-center justify-between gap-2 pb-2">
              <AriaButton slot="previous" className={navButton}>
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </AriaButton>
              <Heading className="text-sm font-medium" />
              <AriaButton slot="next" className={navButton}>
                <ChevronRight className="h-4 w-4" aria-hidden />
              </AriaButton>
            </header>
            <CalendarGrid className="border-separate border-spacing-0.5 [&_th]:pb-1 [&_th]:text-xs [&_th]:font-medium [&_th]:text-muted-foreground">
              {(date) => <CalendarCell date={date} className={dayClass} />}
            </CalendarGrid>
          </Calendar>
        </AriaDialog>
      </AriaPopover>
    </AriaDatePicker>
  );
}

/**
 * The part drawn where the reader's language writes `segment`. The parts
 * follow one another in the page in their field's order, which is how the
 * keyboard and a screen reader go through them.
 */
function PartInPlace(props: {
  segment: DateSegmentProps["segment"];
  order: DateOrder | undefined;
}) {
  const written = use(DateFieldStateContext)?.segments ?? [];
  const part = inOrder(written, props.order)[written.indexOf(props.segment)];
  return (
    <DateSegment segment={part ?? props.segment} className={segmentClass} />
  );
}

/**
 * The language of every React Aria component below it: their own words
 * (a calendar button's name) and how they write dates; and the day the
 * weeks of their calendars start on.
 */
export function AriaLocaleProvider(props: {
  locale: string;
  firstDay: FirstDay;
  children: ReactNode;
}) {
  return (
    <I18nProvider locale={props.locale}>
      <FirstDayContext value={props.firstDay}>{props.children}</FirstDayContext>
    </I18nProvider>
  );
}
