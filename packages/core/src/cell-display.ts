/**
 * A cell's value as a person reads it, in their language and the format its
 * field sets: one way for the grid, what is copied from it, and the
 * messages an automation sends.
 */
import { cellText } from "./csv";
import { isDecimalString } from "./decimal";
import type { ColumnConfig } from "./field-config";
import { keysIn } from "./held-keys";
import { jsonCellText } from "./json-text";
import { intlTag, type Locale } from "./locales";
import { type RowState, stateSaid } from "./state-words";

const DATE_STYLES: Record<string, Intl.DateTimeFormatOptions> = {
  eu: { year: "numeric", month: "2-digit", day: "2-digit" },
  us: { year: "numeric", month: "2-digit", day: "2-digit" },
  long: { year: "numeric", month: "long", day: "numeric" },
};

function localeTag(locale: Locale, format?: string): string {
  if (format === "us") return "en-US";
  if (format === "eu") return "fr-FR";
  return intlTag(locale);
}

/**
 * Intl formats a decimal string exactly, digit by digit; the library's types
 * this package is checked with only know that it takes a number.
 */
function numeric(value: number | string): number {
  return value as number;
}

/**
 * Formats a number for display. A decimal string is formatted exactly:
 * Intl reads it as written, without going through a float (ADR 0023).
 */
export type NumberFormat = {
  precision?: number;
  style?: "decimal" | "percent" | "currency";
  currency?: string;
  thousands?: boolean;
  /** The most decimals shown where no precision is set: 10 unless said. */
  maxDecimals?: number;
};

export function formatNumber(
  value: number | string,
  locale: Locale,
  format?: NumberFormat,
): string {
  const style = format?.style ?? "decimal";
  const options: Intl.NumberFormatOptions = {
    useGrouping: format?.thousands ?? true,
  };
  if (format?.precision !== undefined) {
    options.minimumFractionDigits = format.precision;
    options.maximumFractionDigits = format.precision;
  } else {
    options.maximumFractionDigits = format?.maxDecimals ?? 10;
  }
  if (style === "percent") {
    return `${new Intl.NumberFormat(localeTag(locale), options).format(numeric(value))} %`;
  }
  if (style === "currency") {
    try {
      return new Intl.NumberFormat(localeTag(locale), {
        ...options,
        style: "currency",
        currency: format?.currency ?? "EUR",
      }).format(numeric(value));
    } catch {
      return new Intl.NumberFormat(localeTag(locale), options).format(
        numeric(value),
      );
    }
  }
  return new Intl.NumberFormat(localeTag(locale), options).format(
    numeric(value),
  );
}

/** The day an instant falls on in a zone (the reader's when none). */
function dayIn(
  at: Date,
  timeZone: string | undefined,
): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value);
  return { year: part("year"), month: part("month"), day: part("day") };
}

/** That day, counted in days: two of them are as many days apart. */
function dayNumber(at: Date, timeZone: string | undefined): number {
  const { year, month, day } = dayIn(at, timeZone);
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

export function formatDate(
  value: string,
  locale: Locale,
  format?: { format?: string; hour12?: boolean; timeZone?: string },
  withTime = false,
): string {
  if (format?.format === "iso" && !withTime) {
    return value.slice(0, 10);
  }
  const date = withTime
    ? new Date(value)
    : new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  if (format?.format === "relative") {
    // Days of the calendar, not spans of 24 hours: a date is the day it
    // names, an instant the day it falls on where it is shown, and both
    // are counted from the reader's today there.
    const zone = withTime ? format.timeZone : undefined;
    const days =
      dayNumber(date, withTime ? zone : "UTC") - dayNumber(new Date(), zone);
    return new Intl.RelativeTimeFormat(localeTag(locale), {
      numeric: "auto",
    }).format(days, "day");
  }
  if (format?.format === "iso") {
    // With its time, in the field's zone: the day as ISO writes it, the
    // time as every other format does.
    const { year, month, day } = dayIn(date, format.timeZone);
    const two = (part: number) => String(part).padStart(2, "0");
    const time = new Intl.DateTimeFormat(localeTag(locale), {
      timeZone: format.timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: format.hour12 ?? false,
    }).format(date);
    return `${String(year).padStart(4, "0")}-${two(month)}-${two(day)} ${time}`;
  }
  const options: Intl.DateTimeFormatOptions = {
    ...(DATE_STYLES[format?.format ?? "eu"] ?? DATE_STYLES.eu),
    timeZone: withTime ? format?.timeZone : "UTC",
  };
  if (withTime) {
    options.hour = "2-digit";
    options.minute = "2-digit";
    options.hour12 = format?.hour12 ?? false;
  }
  return new Intl.DateTimeFormat(
    localeTag(locale, format?.format),
    options,
  ).format(date);
}

/** One letter for a day in a duration, as each language abbreviates it. */
const DAY_MARK: Record<Locale, string> = {
  en: "d",
  fr: "j",
  de: "T",
  es: "d",
  pt: "d",
};

export function formatDuration(
  seconds: number,
  locale: Locale,
  format = "h:mm",
): string {
  const total = Math.max(0, Math.round(seconds));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor(
    (format === "d h:mm" ? total % 86_400 : total) / 3600,
  );
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const two = (value: number) => String(value).padStart(2, "0");
  if (format === "h:mm:ss") return `${hours}:${two(minutes)}:${two(rest)}`;
  if (format === "d h:mm")
    return days > 0
      ? `${days}${DAY_MARK[locale]} ${hours}:${two(minutes)}`
      : `${hours}:${two(minutes)}`;
  return `${hours}:${two(minutes)}`;
}

/** A box, ticked or not, as each language says it. */
const YES_NO: Record<Locale, readonly [yes: string, no: string]> = {
  en: ["Yes", "No"],
  fr: ["Oui", "Non"],
  de: ["Ja", "Nein"],
  es: ["Sí", "No"],
  pt: ["Sim", "Não"],
};

/** A box's value said in a word: where no box is drawn, in a list or a message. */
export function yesOrNo(value: boolean, locale: Locale): string {
  const [yes, no] = YES_NO[locale];
  return value ? yes : no;
}

/** A row a link cell names, as a read gives it. */
export type LinkValue = { id: string; label: string };

export function isLinkArray(value: unknown): value is LinkValue[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        item && typeof item === "object" && "id" in item && "label" in item,
    )
  );
}

/** Who an account is, for what shows its name. */
export type NamesOfPeople = {
  get: (id: string) => { displayName: string } | undefined;
};

/** The names of the people a value holds, "?" for one who is not known. */
export function peopleNames(value: unknown, people: NamesOfPeople): string[] {
  return keysIn(value).map((id) => people.get(id)?.displayName ?? "?");
}

/** What writing a cell asks of its field: how it reads, and its format. */
export type ShownColumn = {
  fieldType: string;
  kind: string;
  config: ColumnConfig;
  /** What its values stand for, when they are keys. */
  holds: "people" | "files" | null;
  /** The format of the durations a lookup or a rollup brings. */
  duration: string | null;
  /** The format of the numbers a lookup or a rollup brings: its target's. */
  numberFormat: NumberFormat | null;
  /** The format of the dates a lookup or a rollup brings: its target's. */
  dateFormat: ColumnConfig["date"] | null;
  /** The kind of each item of a list. */
  elem: string | null;
  /** The states its values are keys of, its rows' or those a lookup brings. */
  states?: readonly RowState[] | null;
};

/** Plain text of a cell, as shown and as copied to the clipboard. */
export function cellDisplay(
  value: unknown,
  column: ShownColumn,
  locale: Locale,
  people: NamesOfPeople,
): string {
  if (value === null || value === undefined || value === "") {
    return "";
  }
  const config = column.config as Record<string, unknown> & {
    number?: Parameters<typeof formatNumber>[2];
    date?: Parameters<typeof formatDate>[2];
    durationFormat?: string;
  };
  const kind = column.kind;
  const number = config.number ?? column.numberFormat ?? undefined;
  const date = config.date ?? column.dateFormat ?? undefined;
  if (isLinkArray(value)) {
    return value.map((item) => item.label).join(", ");
  }
  if (column.holds === "people") {
    return peopleNames(value, people).join(", ");
  }
  if (column.fieldType === "row_state" || column.states) {
    return [value]
      .flat()
      .filter((key) => typeof key === "string")
      .map((key) => stateSaid(column.states, key, locale))
      .join(", ");
  }
  if (column.fieldType === "duration" && typeof value === "number") {
    return formatDuration(value, locale, config.durationFormat);
  }
  // A row's history holds a document as the object or the list it is.
  if (column.fieldType === "json") {
    return jsonCellText(value);
  }
  // A place is kept without a space; it is read more easily with one.
  if (column.fieldType === "place" && typeof value === "string") {
    return value.replace(",", ", ");
  }
  // A lookup's or a rollup's durations, in their field's format.
  const asSeconds = (item: unknown) =>
    typeof item === "number"
      ? item
      : isDecimalString(item)
        ? Number(item)
        : undefined;
  if (column.duration) {
    const items = Array.isArray(value) ? value : [value];
    const seconds = items.map(asSeconds);
    if (seconds.every((item) => item !== undefined)) {
      return seconds
        .map((item) =>
          formatDuration(item, locale, column.duration ?? undefined),
        )
        .join(", ");
    }
  }
  if (column.holds === "files" && Array.isArray(value)) {
    return attachmentList(value)
      .map((item) => item.filename)
      .join(", ");
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (
          typeof item === "number" ||
          (column.elem === "number" && isDecimalString(item))
        )
          return formatNumber(item, locale, number);
        if (typeof item === "string" && column.elem === "date")
          return formatDate(item, locale, date);
        if (typeof item === "string" && column.elem === "datetime")
          return formatDate(item, locale, date, true);
        // Each box said, the empty ones too.
        if (typeof item === "boolean") return yesOrNo(item, locale);
        return item === null ? "" : String(item);
      })
      .filter((item) => item !== "")
      .join(", ");
  }
  if (
    typeof value === "number" ||
    (kind === "number" && isDecimalString(value))
  ) {
    return formatNumber(value, locale, kind === "number" ? number : undefined);
  }
  if (typeof value === "boolean") {
    return value ? "✓" : "";
  }
  if (typeof value === "string" && kind === "date") {
    return formatDate(value, locale, date);
  }
  if (typeof value === "string" && kind === "datetime") {
    return formatDate(value, locale, date, true);
  }
  return cellText(value);
}

export type AttachmentValue = {
  key: string;
  filename: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  thumb: boolean;
};

export function attachmentList(value: unknown): AttachmentValue[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).flatMap((item) => {
    if (typeof item === "string") {
      return [
        {
          key: item,
          filename: item,
          mime: "application/octet-stream",
          size: 0,
          width: null,
          height: null,
          thumb: false,
        },
      ];
    }
    if (
      item &&
      typeof item === "object" &&
      "key" in item &&
      typeof item.key === "string"
    ) {
      return [item as AttachmentValue];
    }
    return [];
  });
}
