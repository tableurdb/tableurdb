import { attachmentList, intlTag, type Locale } from "@tableurdb/core";

// A cell's own text is written as everywhere else: the messages an
// automation sends say it alike.
export {
  aggregateKeepsFormat,
  attachmentList,
  type AttachmentValue,
  cellDisplay,
  durationFormatOf,
  formatAggregate,
  formatDate,
  formatDays,
  formatDuration,
  formatNumber,
  isLinkArray,
  type LinkValue,
  type NumberFormat,
  numberFormatOf,
  peopleNames,
  sharesOf,
} from "@tableurdb/core";

/**
 * The tag dates and numbers are written in, for the language the app is
 * read in: the day first and a clock of 24 hours, in English as in every
 * other language it speaks. Said in one place, so that an instant reads
 * the same on every screen: left to the browser, one screen wrote
 * `11/19/2026, 8:56 PM` and the next `19/11/2026, 20:56`, and the third
 * of April could be read as the fourth of March. A language the app does
 * not speak stays on the English tag.
 */
export function intlLocale(language: string): string {
  return intlTag(language);
}

/** Which of two names comes first in a list, as the reader's language does. */
export function byName(left: string, right: string, language: string): number {
  return left.localeCompare(right, intlLocale(language));
}

/** The words of a sentence's part, each an entry of a list. */
export function capitalised(text: string, language: string): string {
  return text.charAt(0).toLocaleUpperCase(intlLocale(language)) + text.slice(1);
}

type Instant = string | number | Date;

/** A day, as a cell writes it: some languages leave out the zeros unasked. */
const DAY = { day: "2-digit", month: "2-digit", year: "numeric" } as const;

/** An instant where the reader is: its day and its time, to the second. */
export function formatInstant(value: Instant, language: string): string {
  return new Date(value).toLocaleString(intlLocale(language), {
    ...DAY,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** The day of an instant, where the reader is. */
export function formatDay(value: Instant, language: string): string {
  return new Date(value).toLocaleDateString(intlLocale(language), DAY);
}

/** The time of an instant where the reader is, to the minute. */
export function formatClock(value: Instant, language: string): string {
  return new Date(value).toLocaleTimeString(intlLocale(language), {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * How long ago an instant was, in the largest unit that fits: now, then
 * minutes, hours, and days ("yesterday" past a day).
 */
export function formatAgo(
  value: string,
  locale: Locale,
  now: number = Date.now(),
): string {
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return value;
  const seconds = Math.round((at - now) / 1000);
  const format = new Intl.RelativeTimeFormat(intlLocale(locale), {
    numeric: "auto",
  });
  const size = Math.abs(seconds);
  if (size < 45) return format.format(0, "second");
  if (size < 3_600) return format.format(Math.round(seconds / 60), "minute");
  if (size < 86_400) return format.format(Math.round(seconds / 3_600), "hour");
  return format.format(Math.round(seconds / 86_400), "day");
}

const SPANS = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1000],
  ["millisecond", 1],
] as const;

/**
 * A length of time said whole, in the longest unit that takes it without a
 * rest: "24 hours" would be "1 day", and 90,000 ms are "90 seconds".
 */
export function formatSpan(milliseconds: number, language: string): string {
  const [unit, length] =
    SPANS.find(
      ([, size]) => milliseconds >= size && milliseconds % size === 0,
    ) ?? (["millisecond", 1] as const);
  return new Intl.NumberFormat(intlLocale(language), {
    style: "unit",
    unit,
    unitDisplay: "long",
  }).format(milliseconds / length);
}

/**
 * How long something took, about: in the longest unit it fills, with one
 * decimal under ten of them ("1.5 min", "38 sec").
 */
export function formatElapsed(milliseconds: number, language: string): string {
  const whole = Math.max(0, Math.round(milliseconds));
  const [unit, length] = SPANS.find(([, size]) => whole >= size) ?? [
    "millisecond" as const,
    1,
  ];
  const count = whole / length;
  return new Intl.NumberFormat(intlLocale(language), {
    style: "unit",
    unit,
    unitDisplay: "short",
    maximumFractionDigits: count < 10 && unit !== "millisecond" ? 1 : 0,
  }).format(count);
}

/** Shape a value for writing: attachment objects become keys, links stay with setLinks. */
export function toWriteValue(
  fieldType: string,
  value: unknown,
): string | number | boolean | null | string[] {
  if (value === undefined || value === null) return null;
  if (fieldType === "attachment")
    return attachmentList(value).map((item) => item.key);
  if (Array.isArray(value)) return value.map(String);
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  return null;
}
