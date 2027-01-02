/**
 * What a person or a file wrote, read as a number, a day, or an instant.
 * Each reader answers the one value the text says, or nothing: a text
 * that could say two things is not settled by guessing.
 */
import { toDecimalString } from "./decimal";
import {
  INSTANT_DIGITS,
  isIsoDate,
  isIsoDateTime,
  utcMillis,
} from "./iso-date";
import type { Locale } from "./locales";

/** What separates a number's decimals where the text was written. */
export type DecimalMark = "." | ",";

/** Which comes first in a day written with numbers. */
export type DayOrder = "day-first" | "month-first";

const GROUPS_BY_COMMA = /^\d{1,3}(?:,\d{3})+$/;
const GROUPS_BY_POINT = /^\d{1,3}(?:\.\d{3})+$/;
const GROUPS_BY_SPACE = /^\d{1,3}(?: \d{3})+$/;
/** `1.234`: where a comma is the decimal mark, this point groups thousands. */
const ONE_GROUP_BY_POINT = /^[1-9]\d{0,2}\.\d{3}$/;
const DIGITS = /^\d+$/;
/** `1'234.50`, as Switzerland writes it: a space's place, an apostrophe's. */
const GROUPS_BY_APOSTROPHE = /^\d{1,3}(?:['’]\d{3})+(?:[.,]\d+)?$/;

/**
 * What an amount is written with, before it or after: a currency's sign, the
 * country's letters against it (`US$`, `$CA`, `CN¥`), or the letters some
 * currencies go by. A percentage is written the same way.
 */
const MARK = String.raw`(?:[A-Z]{0,3}\p{Sc}[A-Z]{0,2}|F ?CFA|CFPF|FCFP|Cg\.|[Ff]r\.|kr\.?|zł|Kč|Ft|lei|%)`;
const MARK_FIRST = new RegExp(`^${MARK} ?`, "u");
const MARK_LAST = new RegExp(` ?${MARK}$`, "u");
/** A currency's code, a space away: `GEL5` is a reference, not an amount. */
const CODE_FIRST = /^([A-Z]{3}) (?=[-+−\d.,])/;
const CODE_LAST = /(?<=\d) ([A-Z]{3})$/;

let currencies: ReadonlySet<string> | undefined;

/** Whether three letters are the code of a currency. */
function isCurrency(code: string | undefined): boolean {
  currencies ??= new Set(Intl.supportedValuesOf("currency"));
  return code !== undefined && currencies.has(code);
}

/** An amount without the one mark of its currency, at either end. */
function withoutMark(text: string): string {
  for (const mark of [MARK_FIRST, MARK_LAST]) {
    if (mark.test(text)) return text.replace(mark, "");
  }
  for (const code of [CODE_FIRST, CODE_LAST]) {
    if (isCurrency(code.exec(text)?.[1])) return text.replace(code, "");
  }
  return text;
}

/** Whole digits and decimals as a plain decimal; nothing if either is not. */
function joined(whole: string, decimals: string): string | undefined {
  return DIGITS.test(whole) && DIGITS.test(decimals)
    ? `${whole}.${decimals}`
    : undefined;
}

/** A number holding a single comma and nothing else that separates. */
function oneComma(
  body: string,
  comma: number,
  mark: DecimalMark | undefined,
): string | undefined {
  const whole = body.slice(0, comma);
  const after = body.slice(comma + 1);
  // Three digits after one to three, the first not a zero: `1,234` is a
  // thousand and more in English, a little over one in French.
  const twoReadings =
    after.length === 3 && whole.length <= 3 && !whole.startsWith("0");
  if (!twoReadings || mark === ",") return joined(whole, after);
  if (mark === undefined || !DIGITS.test(whole) || !DIGITS.test(after)) {
    return undefined;
  }
  return `${whole}${after}`;
}

/** `1,5E+03`: beside an exponent, no comma groups thousands. */
const SCIENTIFIC_BY_COMMA = /^\d+,\d+[eE][-+]?\d{1,4}$/;

/** The body of a number, once its separators are read, as plain digits. */
function plainBody(
  body: string,
  mark: DecimalMark | undefined,
): string | undefined {
  if (SCIENTIFIC_BY_COMMA.test(body)) return body.replace(",", ".");
  const comma = body.lastIndexOf(",");
  const point = body.lastIndexOf(".");
  if (body.includes(" ")) {
    const at = Math.max(comma, point);
    const whole = at === -1 ? body : body.slice(0, at);
    if (!GROUPS_BY_SPACE.test(whole)) return undefined;
    const digits = whole.replace(/ /g, "");
    return at === -1 ? digits : joined(digits, body.slice(at + 1));
  }
  if (comma === -1) {
    if (mark !== ",") return body;
    if (ONE_GROUP_BY_POINT.test(body)) return undefined;
    // Two points or more group thousands, where none of them is a decimal
    // point: elsewhere `192.168.100` is no number.
    return body.indexOf(".") !== point && GROUPS_BY_POINT.test(body)
      ? body.replace(/\./g, "")
      : body;
  }
  if (point !== -1) {
    const whole = body.slice(0, Math.max(comma, point));
    const grouped = comma > point ? GROUPS_BY_POINT : GROUPS_BY_COMMA;
    if (!grouped.test(whole)) return undefined;
    return joined(
      whole.replace(/[.,]/g, ""),
      body.slice(Math.max(comma, point) + 1),
    );
  }
  if (body.indexOf(",") !== comma) {
    return GROUPS_BY_COMMA.test(body) ? body.replace(/,/g, "") : undefined;
  }
  return oneComma(body, comma, mark);
}

/** A text and the sign it starts with; the minus sign proper is a minus. */
function signApart(text: string): { sign: string; rest: string } {
  const sign = /^[-+−]/.exec(text)?.[0] ?? "";
  return {
    sign: sign === "−" ? "-" : sign,
    rest: text.slice(sign.length).trimStart(),
  };
}

/** `(1,234.50)` and `1.234,50-`, as accounts and their exports write a loss. */
const LOSS = /^\((.+)\)$|^([^-−]+?) ?[-−]$/;

/** What a loss is written around, its currency's mark in it or beside it. */
function lossApart(text: string): string | undefined {
  const loss = LOSS.exec(text) ?? LOSS.exec(withoutMark(text));
  return (loss?.[1] ?? loss?.[2])?.trim();
}

/** Whether a number says it is a loss without a sign before it. */
export function isWrittenAsLoss(text: string): boolean {
  return lossApart(text.trim()) !== undefined;
}

/**
 * A number's text without its currency's mark, its sign set apart: `-$5` and
 * `$-5` are written both ways, and `($5)` is the same. No body where a loss
 * has a sign of its own, which could say two things.
 */
function signedBody(raw: string): { sign: string; body: string } {
  const text = raw.trim().replace(/\s+/g, " ");
  const loss = lossApart(text);
  const outer = signApart(loss ?? text);
  const bare = withoutMark(outer.rest);
  const { sign, rest } = outer.sign
    ? { sign: outer.sign, rest: bare }
    : signApart(bare);
  if (loss !== undefined && sign !== "") return { sign, body: "" };
  return {
    sign: loss === undefined ? sign : "-",
    body: GROUPS_BY_APOSTROPHE.test(rest) ? rest.replace(/['’]/g, " ") : rest,
  };
}

/**
 * The exact decimal a text writes: its currency's mark goes, and its
 * separators are read. `1,234` alone reads two ways, and needs `mark` to say which.
 * Where the mark is a comma, `1.234` reads two ways too, and is refused;
 * `1.234.567` reads one, and is a number there alone.
 */
export function readNumberText(
  raw: string,
  mark?: DecimalMark,
): string | undefined {
  const { sign, body } = signedBody(raw);
  if (body === "") return undefined;
  const plain = plainBody(body, mark);
  return plain === undefined ? undefined : toDecimalString(`${sign}${plain}`);
}

/** Whether a text is a number only once its decimal mark is known. */
export function isAmbiguousNumber(text: string): boolean {
  return (
    text.includes(",") &&
    readNumberText(text) === undefined &&
    readNumberText(text, ".") !== undefined
  );
}

/** Whether a text is `1.234`, which a comma's language would read as 1234. */
export function isAmbiguousPoint(text: string): boolean {
  return text.includes(".") && ONE_GROUP_BY_POINT.test(signedBody(text).body);
}

/**
 * `1.234` as the thousand and more that a field showing this number as
 * `shown` means by it, which its reader copies or types again; nothing where
 * the field shows it otherwise.
 */
export function readNumberAsShown(
  text: string,
  shown: (value: string) => string,
): string | undefined {
  if (!isAmbiguousPoint(text)) return undefined;
  const { sign, body } = signedBody(text);
  const whole = body.replace(".", "");
  return signedBody(shown(whole)).body === body ? `${sign}${whole}` : undefined;
}

/** Whether a text is a number whose decimals follow a point: `2.5`. */
export function hasPointDecimals(text: string): boolean {
  return (
    text.includes(".") &&
    !text.includes(",") &&
    readNumberText(text, ",")?.includes(".") === true
  );
}

/**
 * The months as people write them in each language the app speaks, without
 * their accents: the name, then its short forms. One entry a month.
 */
const MONTH_NAMES: Record<Locale, readonly string[]> = {
  en: [
    ...["january jan", "february feb", "march mar", "april apr"],
    ...["may", "june jun", "july jul", "august aug"],
    ...["september sep sept", "october oct", "november nov", "december dec"],
  ],
  fr: [
    ...["janvier janv", "fevrier fevr fev", "mars", "avril avr"],
    ...["mai", "juin", "juillet juil", "aout"],
    ...["septembre sept", "octobre oct", "novembre nov", "decembre dec"],
  ],
  de: [
    ...["januar jan", "februar feb", "marz mar mrz", "april apr"],
    ...["mai", "juni jun", "juli jul", "august aug"],
    ...["september sep sept", "oktober okt", "november nov", "dezember dez"],
  ],
  es: [
    ...["enero ene", "febrero feb", "marzo mar", "abril abr"],
    ...["mayo may", "junio jun", "julio jul", "agosto ago"],
    ...["septiembre setiembre sep sept", "octubre oct", "noviembre nov"],
    ...["diciembre dic"],
  ],
  pt: [
    ...["janeiro jan", "fevereiro fev", "marco mar", "abril abr"],
    ...["maio mai", "junho jun", "julho jul", "agosto ago"],
    ...["setembro set", "outubro out", "novembro nov", "dezembro dez"],
  ],
};

const MONTHS = new Map<string, number>(
  Object.values(MONTH_NAMES).flatMap((months) =>
    months.flatMap((names, index) =>
      names.split(" ").map((name): [string, number] => [name, index + 1]),
    ),
  ),
);

function monthNamed(name: string): number | undefined {
  return MONTHS.get(name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase());
}

function isoDay(year: string, month: number, day: string): string | undefined {
  const text = `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
  return isIsoDate(text) ? text : undefined;
}

const NUMBERS_YEAR_LAST = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/;
const NUMBERS_YEAR_FIRST = /^(\d{4})([/.])(\d{1,2})\2(\d{1,2})$/;
const NAME_THEN_DAY = /^(\p{L}+)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/u;
/** `14 March 2026`, `1er mars 2026`, `14. März 2026`, `14 de marzo de 2026`. */
const DAY_THEN_NAME =
  /^(\d{1,2})(?:st|nd|rd|th|er|\.?º|\.)? (?:de )?(\p{L}+)\.?,? (?:de )?(\d{4})$/u;

/** The two days a text in numbers can name: day first, and month first. */
function bothReadings(numbers: RegExpExecArray): {
  dayFirst: string | undefined;
  monthFirst: string | undefined;
} {
  const [, first = "", , second = "", year = ""] = numbers;
  return {
    dayFirst: isoDay(year, Number(second), first),
    monthFirst: isoDay(year, Number(first), second),
  };
}

/**
 * The day a text writes, with a year of four digits: in numbers, or with
 * the month's name in any language the app speaks.
 * `order` is what the field or the reader declares, and is followed.
 * Without one, a text with a single valid reading has that one, and
 * `03/04/2026`, which has two, has none.
 */
export function readDayText(raw: string, order?: DayOrder): string | undefined {
  const text = raw.trim().replace(/\s+/g, " ");
  if (isIsoDate(text)) return text;
  if (isIsoDateTime(text)) return text.slice(0, 10);
  const numbers = NUMBERS_YEAR_LAST.exec(text);
  if (numbers) {
    const { dayFirst, monthFirst } = bothReadings(numbers);
    if (order === "day-first") return dayFirst;
    if (order === "month-first") return monthFirst;
    return dayFirst && monthFirst && dayFirst !== monthFirst
      ? undefined
      : (dayFirst ?? monthFirst);
  }
  const yearFirst = NUMBERS_YEAR_FIRST.exec(text);
  if (yearFirst) {
    const [, year = "", , month = "", day = ""] = yearFirst;
    return isoDay(year, Number(month), day);
  }
  const named = NAME_THEN_DAY.exec(text);
  if (named) {
    const [, name = "", day = "", year = ""] = named;
    const month = monthNamed(name);
    return month === undefined ? undefined : isoDay(year, month, day);
  }
  const dayFirst = DAY_THEN_NAME.exec(text);
  if (dayFirst) {
    const [, day = "", name = "", year = ""] = dayFirst;
    const month = monthNamed(name);
    return month === undefined ? undefined : isoDay(year, month, day);
  }
  return undefined;
}

/**
 * Whether a text starts with a day in numbers that is two valid, different
 * days, as `03/04/2026` is. A time may follow it.
 */
export function isAmbiguousDate(text: string): boolean {
  const [head = ""] = text.trim().split(/\s/, 1);
  const numbers = NUMBERS_YEAR_LAST.exec(head);
  if (!numbers) return false;
  const { dayFirst, monthFirst } = bothReadings(numbers);
  return Boolean(dayFirst && monthFirst && dayFirst !== monthFirst);
}

const DAY_MS = 86_400_000;

const ZONE_FORMATS = new Map<string, Intl.DateTimeFormat>();

function zoneFormat(timeZone: string): Intl.DateTimeFormat {
  let format = ZONE_FORMATS.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      era: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    if (ZONE_FORMATS.size >= 512) ZONE_FORMATS.clear();
    ZONE_FORMATS.set(timeZone, format);
  }
  return format;
}

/** How far ahead of UTC a zone's clocks are at an instant, in ms. */
function zoneOffset(timeZone: string, at: number): number {
  if (timeZone === "UTC") return 0;
  const parts = zoneFormat(timeZone).formatToParts(at);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const era = parts.find((part) => part.type === "era")?.value;
  const year = era === "BC" ? 1 - get("year") : get("year");
  const clock = utcMillis(
    year,
    get("month"),
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return clock - Math.floor(at / 1_000) * 1_000;
}

/**
 * The instants a zone's clocks show a wall-clock time, earliest first:
 * none when they skip it, two when they go back over it.
 */
function instantsOf(timeZone: string, wall: number): number[] {
  const offsets = new Set([
    zoneOffset(timeZone, wall - DAY_MS),
    zoneOffset(timeZone, wall + DAY_MS),
  ]);
  return [...offsets]
    .map((offset) => wall - offset)
    .filter((at) => zoneOffset(timeZone, at) === wall - at)
    .sort((a, b) => a - b);
}

/**
 * What a zone's clocks show at an instant, as the milliseconds of that day
 * and time read in UTC: what a file that has no zones keeps of it.
 */
export function wallMillis(at: number, timeZone: string): number {
  return at + zoneOffset(timeZone, at);
}

/**
 * What a zone's clocks show at an instant they had shown already, with its
 * offset: the second passage of the hour that comes back in autumn. Without
 * it, the time would be read as the first. Undefined at any other instant.
 */
export function repeatedWallText(
  at: number,
  timeZone: string,
): string | undefined {
  const offset = zoneOffset(timeZone, at);
  const wall = at + offset;
  const before = zoneOffset(timeZone, wall - DAY_MS);
  if (before <= offset || zoneOffset(timeZone, wall - before) !== before) {
    return undefined;
  }
  return zonedWallText(at, timeZone);
}

/**
 * What a zone's clocks show at an instant, with its offset: `2026-10-25
 * 02:30 +01:00`. An offset of old that counts seconds has no such writing,
 * nor a year of more than four digits: the instant is then given in UTC.
 */
export function zonedWallText(at: number, timeZone: string): string {
  const offset = zoneOffset(timeZone, at);
  const clock = new Date(at + offset).toISOString();
  if (offset % 60_000 !== 0 || !/^\d{4}-/.test(clock)) {
    return new Date(at).toISOString();
  }
  const minutes = Math.abs(offset) / 60_000;
  const two = (value: number) => String(value).padStart(2, "0");
  const shown = clock.replace("T", " ").replace(/(?::00)?\.000Z$|Z$/, "");
  return `${shown} ${offset < 0 ? "-" : "+"}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/**
 * The instant a zone's clocks show a wall-clock time: the first of two where
 * they go back over it, and as far past the gap where they skip it.
 */
export function instantAtWall(wall: number, timeZone: string): number {
  return (
    instantsOf(timeZone, wall)[0] ?? wall - zoneOffset(timeZone, wall - DAY_MS)
  );
}

/** An instant as a cell keeps it, with the decimals of its second as given. */
export function instantText(at: number, fraction: string): string | undefined {
  const text = new Date(at).toISOString();
  const written = `${text.slice(0, 19)}${fraction ? `.${fraction}` : ""}Z`;
  return isIsoDateTime(written) ? written : undefined;
}

function wallOfDay(day: string): number {
  return utcMillis(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)),
    Number(day.slice(8, 10)),
  );
}

/** When a day begins in a zone: its midnight, or the hour clocks skip to. */
function startOfDay(day: string, timeZone: string): string | undefined {
  return instantText(instantAtWall(wallOfDay(day), timeZone), "");
}

const WRITTEN_ZONE =
  /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?) ?(Z|[+-]\d{2}(?::?\d{2})?)$/i;
const CLOCK = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,7}))?)?$/;
const MERIDIEM = / ?([ap])\.?m\.?$/i;

/** An offset as an instant writes it: `+02` and `+0200` are `+02:00`. */
function offsetText(zone: string): string {
  if (zone.toUpperCase() === "Z") return "Z";
  const digits = zone.slice(1).replace(":", "").padEnd(4, "0");
  return `${zone.slice(0, 1)}${digits.slice(0, 2)}:${digits.slice(2)}`;
}

/** Hours, minutes, seconds, and a fraction, from what a clock writes. */
function readClock(
  raw: string,
):
  | { hour: number; minute: number; second: number; fraction: string }
  | undefined {
  const meridiem = MERIDIEM.exec(raw);
  const clock = CLOCK.exec(
    (meridiem ? raw.slice(0, meridiem.index) : raw).trim(),
  );
  if (!clock) return undefined;
  let hour = Number(clock[1]);
  if (meridiem) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (meridiem[1]?.toLowerCase() === "p" ? 12 : 0);
  }
  if (hour > 23) return undefined;
  return {
    hour,
    minute: Number(clock[2]),
    second: Number(clock[3] ?? 0),
    fraction: clock[4] ?? "",
  };
}

/**
 * The instant a text writes. One that says its zone is taken as it is;
 * a day alone is midnight in `timeZone`, and a time without a zone is
 * read there. A time that zone's clocks skip does not exist.
 */
export function readInstantText(
  raw: string,
  options: { order?: DayOrder; timeZone: string; digits?: number | undefined },
): string | undefined {
  const text = raw.trim().replace(/\s+/g, " ");
  if (isIsoDateTime(text, options.digits)) return text;
  const zoned = WRITTEN_ZONE.exec(text);
  if (zoned) {
    const written = `${zoned[1]}T${zoned[2]}${offsetText(zoned[3] ?? "")}`;
    return isIsoDateTime(written, options.digits) ? written : undefined;
  }
  const day = readDayText(text, options.order);
  if (day) return startOfDay(day, options.timeZone);
  const meridiem = MERIDIEM.exec(text);
  const unmarked = meridiem ? text.slice(0, meridiem.index) : text;
  const at = Math.max(unmarked.lastIndexOf(" "), unmarked.lastIndexOf("T"));
  if (at <= 0) return undefined;
  const date = readDayText(text.slice(0, at), options.order);
  const clock = readClock(text.slice(at + 1));
  if (!date || !clock) return undefined;
  if (clock.fraction.length > (options.digits ?? INSTANT_DIGITS)) {
    return undefined;
  }
  const wall =
    wallOfDay(date) +
    clock.hour * 3_600_000 +
    clock.minute * 60_000 +
    clock.second * 1_000;
  const first = instantsOf(options.timeZone, wall)[0];
  return first === undefined ? undefined : instantText(first, clock.fraction);
}

/** The time of a duration written with its days: `1d 1:01`, `1j 1:01`, `1T 1:01`. */
export const DURATION_WITH_DAYS =
  /^(\d+) ?[djT] (\d+):([0-5]\d)(?::([0-5]\d(?:\.\d+)?))?$/;
