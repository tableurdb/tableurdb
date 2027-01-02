/**
 * What a workbook's number formats say: what they show of a number, for an
 * import, and how a field's numbers are shown, for an export.
 */
import {
  type ColumnConfig,
  type EngineColumn,
  formatDuration,
  isDecimalString,
} from "@tableurdb/core";

/** What a number format shows of the number in its cell, beside a number. */
type Shown =
  /** A day, with its time or not: `dd/mm/yyyy hh:mm`. */
  | { as: "date" }
  /** A time of day, or hours past a day's: `08:30`, `26:15`. */
  | { as: "clock"; fraction: boolean }
  /** Hours counted whole, however many days they make: `[h]:mm`. */
  | { as: "elapsed"; fraction: boolean }
  /** A hundred times the number: 0.2 is `20%`. */
  | { as: "percent" }
  /** Digits to a fixed count, as a code has and no quantity: `00000`. */
  | { as: "code"; pieces: readonly Piece[] }
  /** The number itself, whatever unit is beside it: `0.00 CHF`. */
  | { as: "number" };

/** A piece of a format: a text it writes as it is, or a symbol it reads. */
type Piece = { text: string; literal: boolean };

/** What one section of a format shows, and the numbers it says it is for. */
type Section = {
  when?: { sign: string; limit: number };
  /** Nothing where it writes a text in the number's place: `"-"`. */
  shown: Shown | undefined;
};

const DAY_MS = 86_400_000;
const DAY_SECONDS = 86_400;
/** Days a workbook counts from: 1900's, and the ones some older files use. */
const FROM_1900 = Date.UTC(1899, 11, 30);
const FROM_1904 = Date.UTC(1904, 0, 1);
/**
 * Counted from 1900, day 60 is a 29 February there never was: the days from
 * 1 January to 28 February, 1 to 59, are each one further than the count.
 */
const NO_SUCH_DAY = 60;
const FROM_MARCH_1900 = Date.UTC(1900, 2, 1);
/**
 * A year, in days. A time shown alone is a time of day or a count of hours
 * up to there, and past it the time of a day whose date its format leaves out.
 */
const YEAR = 366;
/** The days from 1900 to the end of 9999, past which no cell shows a date. */
const LAST_DAY = 2_958_465;
/** The first instant past them, whichever day the workbook counts from. */
const PAST_DATES = Date.UTC(10_000, 0, 1);

/**
 * Whether a cell can hold this day, or the time a clock shows on it, as the
 * date it is: from March 1900 to the end of 9999. Outside them a spreadsheet
 * shows another day, or none, and the cell holds the text of the date.
 */
export function hasSerial(time: number): boolean {
  return time >= FROM_MARCH_1900 && time < PAST_DATES;
}

/**
 * A format's pieces: a text in quotes or after a backslash, the room or the
 * fill it asks for (`_)`, `* `), what brackets hold, and any other character.
 */
const PIECES = /"([^"]*)"|\\(.)|[_*].|\[([^[\]]*)\]|./gsu;
const CONDITION = /^(<=|>=|<>|<|>|=) *(-?\d+(?:\.\d+)?)$/;
const ELAPSED = /^(?:h+|m+|s+)$/i;

function shownBy(pieces: readonly Piece[]): Shown | undefined {
  const symbols = pieces
    .map(({ text, literal }) => (literal ? "" : text))
    .join("");
  if (symbols.includes("general")) return { as: "number" };
  // A second's fraction, where it shows one: `mm:ss.0`.
  const fraction = /s\]?\.0/.test(symbols);
  if (/\[[hms]+\]/.test(symbols)) return { as: "elapsed", fraction };
  // A place for a digit, but a second's fraction, is a number's: `0.00 CHF`.
  const plain = symbols.replaceAll(/am\/pm|a\/p|(?<=s)\.0+/g, "");
  if (/[0#?@]/.test(plain)) {
    if (plain.includes("%")) return { as: "percent" };
    return isCode(pieces, plain) ? { as: "code", pieces } : { as: "number" };
  }
  if (/[hs]/.test(plain) && !/[ydbeg]|mmm/.test(plain)) {
    return { as: "clock", fraction };
  }
  return /[ymdhsbeg]/.test(plain) ? { as: "date" } : undefined;
}

/**
 * Whether a format gives its digits a fixed count: two places at least, the
 * first a `0`, with nothing a quantity has (a decimal, a currency, a unit
 * after them). What it writes before and between them is the code's.
 */
function isCode(pieces: readonly Piece[], symbols: string): boolean {
  if (!/^[-() ]*0[-() ]*[0#][-() 0#]*$/.test(symbols)) return false;
  const last = pieces.map(isPlace).lastIndexOf(true);
  return pieces.every(
    ({ text, literal }, at) =>
      !literal ||
      (at > last ? /^[-() ./]*$/.test(text) : !/\p{Sc}/u.test(text)),
  );
}

function isPlace({ text, literal }: Piece): boolean {
  return !literal && (text === "0" || text === "#");
}

/** The sections a format has for numbers: three at most, and a text's after. */
function sectionsOf(format: string): Section[] {
  const sections: Array<{ when?: Section["when"]; pieces: Piece[] }> = [];
  let section: (typeof sections)[number] = { pieces: [] };
  sections.push(section);
  for (const [whole, quoted, escaped, held] of format.matchAll(PIECES)) {
    if (whole === ";") {
      section = { pieces: [] };
      sections.push(section);
      continue;
    }
    const text = quoted ?? escaped;
    if (text !== undefined) section.pieces.push({ text, literal: true });
    else if (held !== undefined) {
      const asked = CONDITION.exec(held);
      if (asked) {
        section.when = { sign: asked[1] ?? "", limit: Number(asked[2]) };
      } else if (ELAPSED.test(held)) {
        section.pieces.push({ text: whole.toLowerCase(), literal: false });
      } else if (held.startsWith("$")) {
        // A currency's sign, and the language it is written for: `[$€-407]`.
        const [sign = ""] = held.slice(1).split("-", 1);
        section.pieces.push({ text: sign, literal: true });
      }
    } else if (whole.length === 1 || !/^[_*]/.test(whole)) {
      section.pieces.push({ text: whole.toLowerCase(), literal: false });
    }
  }
  return sections
    .filter(
      ({ pieces }, at) =>
        at < 3 &&
        (at === 0 ||
          !pieces.some(({ text, literal }) => !literal && text === "@")),
    )
    .map(({ when, pieces }) => ({
      ...(when ? { when } : {}),
      shown: shownBy(pieces),
    }));
}

function meets(value: number, { sign, limit }: NonNullable<Section["when"]>) {
  switch (sign) {
    case "<":
      return value < limit;
    case "<=":
      return value <= limit;
    case ">":
      return value > limit;
    case ">=":
      return value >= limit;
    case "=":
      return value === limit;
    default:
      return value !== limit;
  }
}

/**
 * What a format shows of a number: what the first section it meets does. With
 * no condition of their own, the first is for a positive number, the second
 * for a negative one, and the last for all others. One that writes a text in
 * a number's place (`"-"` for 0) says nothing of it: the others do.
 */
function shownOf(
  sections: readonly Section[],
  value: number,
): Shown | undefined {
  const last = sections.length - 1;
  const section = sections.find(({ when }, at) => {
    if (when) return meets(value, when);
    if (at === last) return true;
    if (at === 1) return value < 0;
    return last === 1 ? value >= 0 : value > 0;
  });
  return (
    section && (section.shown ?? sections.find(({ shown }) => shown)?.shown)
  );
}

/**
 * A number times a power of ten, its digits kept: a hundred times 0.07 is 7,
 * where the product gives 7.000000000000001.
 */
function shifted(value: number, places: number): number {
  const [digits = "", exponent = "0"] = String(value).split("e");
  return Number(`${digits}e${String(Number(exponent) + places)}`);
}

/**
 * A whole number in its format's places, filled from the last, with what is
 * written before and between them: `01 23 45 67 89`, `012-34-5678`. A `0`
 * with no digit left writes one, and the digits left come at the first place.
 */
function codeText(value: number, pieces: readonly Piece[]): string {
  const first = pieces.findIndex(isPlace);
  let left = value === 0 ? "" : String(value);
  let text = "";
  for (let at = pieces.length - 1; at >= 0; at -= 1) {
    const piece = pieces[at];
    if (!piece) continue;
    if (!isPlace(piece)) text = `${piece.text}${text}`;
    else if (at === first) text = `${left || "0"}${text}`;
    else {
      const digit = left.slice(-1) || (piece.text === "0" ? "0" : "");
      text = `${digit}${text}`;
      left = left.slice(0, -1);
    }
  }
  return text.trim();
}

function clockText(
  days: number,
  hourDigits: number,
  fraction: boolean,
): string {
  const finest = fraction ? 1000 : 1;
  const exact = Math.round(Math.abs(days) * DAY_MS);
  const parts = fraction ? exact : Math.round(exact / 1000);
  const seconds = Math.floor(parts / finest);
  const millis = parts % finest;
  const two = (part: number) => String(part).padStart(2, "0");
  const hours = String(Math.floor(seconds / 3600)).padStart(hourDigits, "0");
  const minutes = two(Math.floor(seconds / 60) % 60);
  const rest =
    millis > 0
      ? `:${two(seconds % 60)}.${String(millis).padStart(3, "0")}`
      : seconds % 60 > 0
        ? `:${two(seconds % 60)}`
        : "";
  return `${days < 0 && parts > 0 ? "-" : ""}${hours}:${minutes}${rest}`;
}

/**
 * The text of a workbook's date. It has no zone: a day is a day, and a time
 * is what the cell shows (`2026-07-01 14:30`), read where its field or its
 * reader is, as a CSV's is.
 */
export function dateText(date: Date): string {
  if (Number.isNaN(date.getTime())) return "";
  const iso = date.toISOString();
  if (iso.endsWith("T00:00:00.000Z")) return iso.slice(0, 10);
  return iso
    .replace("T", " ")
    .replace(/(?::00)?\.000Z$/, "")
    .replace("Z", "");
}

/** Reads what one worksheet's number formats show. */
export class ShownNumbers {
  private readonly formats = new Map<string, readonly Section[]>();
  private readonly start: number;

  /** `from1904`: the workbook counts its days from 1904. */
  constructor(from1904: boolean) {
    this.start = from1904 ? FROM_1904 : FROM_1900;
  }

  /**
   * The text of a number its format shows as a date, a time alone, a
   * percentage or a code, and whether a duration keeps it; nothing where the
   * value says it by itself, or is no day a sheet counts (`20260304`).
   */
  read(
    value: unknown,
    format: string | undefined,
  ): { text: string; clock: boolean } | undefined {
    if (!format || typeof value !== "number" || !Number.isFinite(value)) {
      return undefined;
    }
    let sections = this.formats.get(format);
    if (!sections) {
      sections = sectionsOf(format);
      this.formats.set(format, sections);
    }
    const shown = shownOf(sections, value);
    switch (shown?.as) {
      case "code":
        return Number.isSafeInteger(value) && value >= 0
          ? { text: codeText(value, shown.pieces), clock: false }
          : undefined;
      case "percent":
        // As one typed, pasted, or read from a CSV file: `20%` is 20.
        return { text: String(shifted(value, 2)), clock: false };
      case "date":
      case "clock":
      case "elapsed": {
        // That day's hours are its own.
        if (Math.abs(value) >= LAST_DAY + 1) return undefined;
        if (shown.as === "date") return this.day(value);
        const alone = shown.as === "clock";
        if (alone && Math.abs(value) >= YEAR) return this.day(value);
        return {
          text: clockText(value, alone ? 2 : 1, shown.fraction),
          // No duration is under zero: the sign would be refused.
          clock: value >= 0,
        };
      }
      default:
        return undefined;
    }
  }

  private day(days: number): { text: string; clock: boolean } | undefined {
    const early =
      this.start === FROM_1900 && days >= 1 && days < NO_SUCH_DAY ? 1 : 0;
    const time = this.start + Math.round((days + early) * DAY_MS);
    if (time >= PAST_DATES) return undefined;
    return { text: dateText(new Date(time)), clock: false };
  }
}

/** How an export writes a field's numbers: their cells' format and unit. */
export type WrittenNumbers = {
  format: string;
  /** The cell's number, from the field's. */
  cell: (value: number) => number;
  /** The format of a value the field's own would show cut short. */
  finer?: (value: number) => string | undefined;
  /**
   * An item of a list, a lookup's, written as the text a cell holds: as the
   * grid writes it, where the number alone would not say what it is.
   */
  item?: (text: string) => string;
};

/** Writes the numbers of a list so, and leaves any other item as it is. */
function listed(write: (value: string) => string) {
  return (text: string) => (isDecimalString(text) ? write(text) : text);
}

/**
 * The sign a currency is told by anywhere (`€`, `US$`, `CA$`, `CHF`), and the
 * decimals its amounts are written with: two for most, none for the yen.
 */
function currencyOf(currency: string): { sign: string; decimals: number } {
  const amounts = new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
  });
  const sign = amounts
    .formatToParts(0)
    .find((part) => part.type === "currency");
  return {
    sign: sign?.value ?? currency,
    decimals: amounts.resolvedOptions().minimumFractionDigits ?? 2,
  };
}

/**
 * How a workbook shows a field's numbers as the grid does: a duration in
 * hours, a percentage, an amount with its currency. Nothing for a field that
 * asks for no format of its own.
 */
export function writtenNumbers(
  column: Pick<EngineColumn, "fieldType" | "config"> & {
    duration?: string;
    numberFormat?: ColumnConfig["number"];
  },
): WrittenNumbers | undefined {
  const typed = column.fieldType === "duration";
  const duration =
    column.duration ??
    (typed ? (column.config.durationFormat ?? "h:mm") : undefined);
  if (duration) {
    const seconds = duration === "h:mm:ss";
    const written: WrittenNumbers = {
      // A workbook has no count of days past a month: the hours add up.
      format: seconds ? "[h]:mm:ss" : "[h]:mm",
      cell: (value) => value / DAY_SECONDS,
      item: listed((value) =>
        formatDuration(Number(value), "en", seconds ? "h:mm:ss" : "h:mm"),
      ),
    };
    // A spreadsheet that saves as CSV writes what it shows: 45 seconds would
    // be gone. A computed mean is for reading, and no import takes one.
    if (typed) {
      written.finer = (value) => {
        if (!Number.isInteger(value)) return "[h]:mm:ss.000";
        return value % 60 === 0 ? undefined : "[h]:mm:ss";
      };
    }
    return written;
  }
  const asked = column.config.number ?? column.numberFormat;
  if (!asked) return undefined;
  const { precision } = asked;
  const whole = asked.thousands === false ? "0" : "#,##0";
  /** The decimals asked for; else those the grid shows, `least` always. */
  const places = (least: number) => {
    if ((precision ?? least) === 0) return whole;
    return precision === undefined
      ? `${whole}.${"0".repeat(least)}${"#".repeat(10 - least)}`
      : `${whole}.${"0".repeat(precision)}`;
  };
  const written = (
    least: number,
    unit: string,
    cell: WrittenNumbers["cell"],
  ): WrittenNumbers => ({
    format: `${places(least)}${unit}`,
    cell,
    // `#` alone would leave `12.` of a whole number: a place always there
    // is for the others only.
    ...(precision === undefined && least === 0
      ? {
          finer: (value: number) =>
            Number.isInteger(value) ? undefined : `${places(1)}${unit}`,
        }
      : {}),
  });
  if (asked.style === "percent") {
    return {
      ...written(0, "%", (value) => shifted(value, -2)),
      item: listed((value) => `${value}%`),
    };
  }
  const same = (value: number) => value;
  if (asked.style === "currency") {
    const { sign, decimals } = currencyOf(asked.currency ?? "EUR");
    return written(decimals, `\\ [$${sign}]`, same);
  }
  return precision === undefined ? undefined : written(precision, "", same);
}
