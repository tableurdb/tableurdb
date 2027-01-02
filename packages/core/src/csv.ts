import { isDecimalString } from "./decimal";
import { AppError } from "./errors";
/**
 * What a spreadsheet runs when a cell starts with it, after the
 * apostrophes a text may already start with: the export guards both, so
 * that taking one apostrophe off always gives the text back.
 */
const FORMULA_START = /^'*[=+\-@\t\r]/;
/** A cell an export guarded: an apostrophe before what it guards. */
const FORMULA_GUARDED = /^'+[=+\-@\t\r]/;

type DelimitedOptions = {
  delimiter?: "," | ";" | "\t";
  maxBytes?: number;
  maxRows?: number;
  maxColumns?: number;
  /** Fewest records accepted, header included. Defaults to 2. */
  minRows?: number;
  /**
   * Accept records shorter than the header, as spreadsheet exports write
   * them. A longer record is still refused unless its extra cells are empty.
   */
  ragged?: boolean;
};

const QUOTE = 0x22;
const LF = 0x0a;
const CR = 0x0d;

type DelimitedReaderOptions = {
  delimiter: "," | ";" | "\t";
  /** Characters a cell keeps: the rest of a longer cell is dropped. */
  maxCell?: number;
  /** Cells a record may have: one more refuses the text. */
  maxCells?: number;
};

/**
 * Reads RFC 4180 style text a piece at a time, as it arrives, and hands
 * back each record once its line ends. A quote opens a quoted cell only
 * at the start of a cell; inside one, two quotes are one. A line ends
 * with LF, CRLF, or a CR alone, and a byte order mark is skipped.
 */
export class DelimitedReader {
  private readonly delimiter: number;
  private readonly maxCell: number;
  private readonly maxCells: number;
  private row: string[] = [];
  private cell = "";
  /** Characters read into the cell, kept or not. */
  private read = 0;
  private quoted = false;
  /** A quote ended the last piece inside a quoted cell: closed or doubled. */
  private quoteAtEnd = false;
  /** A CR ended the last piece: an LF that opens the next belongs to it. */
  private crAtEnd = false;
  private started = false;
  /** Records handed back so far. */
  private given = 0;

  constructor(options: DelimitedReaderOptions) {
    this.delimiter = options.delimiter.charCodeAt(0);
    this.maxCell = options.maxCell ?? Number.POSITIVE_INFINITY;
    this.maxCells = options.maxCells ?? Number.POSITIVE_INFINITY;
  }

  /** The record whose quoted cell is still open, counted from 1, if any. */
  get openRecord(): number | undefined {
    return this.quoted ? this.given + 1 : undefined;
  }

  /** Reads the next piece of text; returns the records it completed. */
  push(piece: string): string[][] {
    const records: string[][] = [];
    let text = piece;
    if (!this.started && text.length > 0) {
      this.started = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    let index = 0;
    const length = text.length;
    if (this.crAtEnd && length > 0) {
      this.crAtEnd = false;
      if (text.charCodeAt(0) === LF) index = 1;
    }
    if (this.quoteAtEnd && length > 0) {
      this.quoteAtEnd = false;
      if (text.charCodeAt(0) === QUOTE) {
        this.append('"');
        index = 1;
      } else {
        this.quoted = false;
      }
    }
    while (index < length) {
      if (this.quoted) {
        const quote = text.indexOf('"', index);
        if (quote < 0) {
          this.append(text.slice(index));
          break;
        }
        this.append(text.slice(index, quote));
        if (quote + 1 === length) {
          this.quoteAtEnd = true;
          break;
        }
        if (text.charCodeAt(quote + 1) === QUOTE) {
          this.append('"');
          index = quote + 2;
        } else {
          this.quoted = false;
          index = quote + 1;
        }
        continue;
      }
      const code = text.charCodeAt(index);
      if (code === QUOTE && this.read === 0) {
        this.quoted = true;
        index += 1;
      } else if (code === this.delimiter) {
        this.endCell();
        index += 1;
      } else if (code === LF || code === CR) {
        this.endCell();
        records.push(this.row);
        this.given += 1;
        this.row = [];
        index += 1;
        if (code === CR) {
          if (index === length) this.crAtEnd = true;
          else if (text.charCodeAt(index) === LF) index += 1;
        }
      } else {
        let next = index + 1;
        while (next < length) {
          const following = text.charCodeAt(next);
          if (
            following === this.delimiter ||
            following === LF ||
            following === CR
          ) {
            break;
          }
          next += 1;
        }
        this.append(text.slice(index, next));
        index = next;
      }
    }
    return records;
  }

  /** The last record, when the text does not end with a line break. */
  end(): string[][] {
    if (this.quoteAtEnd) {
      this.quoteAtEnd = false;
      this.quoted = false;
    }
    if (this.quoted) {
      throw new AppError("invalid_csv");
    }
    if (this.read === 0 && this.row.length === 0) return [];
    this.endCell();
    const last = this.row;
    this.row = [];
    return [last];
  }

  private append(text: string): void {
    this.read += text.length;
    const room = this.maxCell - this.cell.length;
    if (room <= 0) return;
    this.cell += text.length > room ? text.slice(0, room) : text;
  }

  private endCell(): void {
    this.row.push(this.cell);
    this.cell = "";
    this.read = 0;
    if (this.row.length > this.maxCells) {
      throw new AppError("invalid_csv");
    }
  }
}

/**
 * RFC 4180 style parser for comma, semicolon, or tab separated text.
 * Every record must have the header's width, unless `ragged` is set.
 */
export function parseDelimited(
  source: string,
  options: DelimitedOptions = {},
): string[][] {
  const maxBytes = options.maxBytes ?? 1_000_000;
  const maxRows = options.maxRows ?? 1001;
  const maxColumns = options.maxColumns ?? 40;
  if (source.length === 0 || source.length > maxBytes) {
    throw new AppError("invalid_csv");
  }
  const reader = new DelimitedReader({
    delimiter: options.delimiter ?? ",",
  });
  const rows = [...reader.push(source), ...reader.end()];
  if (rows.length < (options.minRows ?? 2) || rows.length > maxRows) {
    throw new AppError("invalid_csv");
  }
  const width = rows[0]?.length ?? 0;
  if (width < 1 || width > maxColumns) {
    throw new AppError("invalid_csv");
  }
  for (const record of rows) {
    if (record.length === width) continue;
    const fits =
      options.ragged === true &&
      record.slice(width).every((extra) => extra.trim() === "");
    if (!fits) {
      throw new AppError("invalid_csv");
    }
  }
  return rows;
}

/**
 * Guesses the delimiter from the first line: tab, semicolon, or comma.
 * What sits inside a quoted cell is not counted, and the line ends where
 * the reader would end it.
 */
export function detectDelimiter(source: string): "," | ";" | "\t" {
  const counts = { "\t": 0, ";": 0, ",": 0 };
  let quoted = false;
  let cellStart = true;
  const from = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let index = from; index < source.length; index += 1) {
    const char = source.charAt(index);
    if (quoted) {
      if (char !== '"') continue;
      if (source.charAt(index + 1) === '"') index += 1;
      else quoted = false;
      continue;
    }
    if (char === "\n" || char === "\r") break;
    if (char === "\t" || char === ";" || char === ",") {
      counts[char] += 1;
      cellStart = true;
      continue;
    }
    if (char === '"' && cellStart) quoted = true;
    cellStart = false;
  }
  const { "\t": tabs, ";": semicolons, ",": commas } = counts;
  if (tabs > 0 && tabs >= semicolons && tabs >= commas) return "\t";
  if (semicolons > commas) return ";";
  return ",";
}

export function parseCsv(source: string): string[][] {
  return parseDelimited(source);
}

/** Plain text of a cell for CSV and clipboard: arrays and links become comma lists. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((item) =>
        item && typeof item === "object" && "label" in item
          ? cellText((item as { label: unknown }).label)
          : cellText(item),
      )
      .join(", ");
  }
  return "";
}

/** Whether a cell holds the apostrophe an export puts before a formula. */
export function isFormulaGuarded(text: string): boolean {
  return FORMULA_GUARDED.test(text);
}

/** Whether a cell begins as a formula without it: no export of ours did. */
export function isFormulaBare(text: string): boolean {
  return needsGuard(text) && !FORMULA_GUARDED.test(text);
}

/**
 * Whether a file of this format may carry the guard a CSV export writes: a
 * delimited text may; a workbook and a JSON file hold their texts as they
 * are.
 */
export function carriesGuard(format: string): boolean {
  return format === "csv" || format === "tsv";
}

/** A cell without the apostrophe an export put before it, if it holds one. */
export function unguarded(text: string): string {
  return FORMULA_GUARDED.test(text) ? text.slice(1) : text;
}

/** A plain decimal runs nothing: `-5` stays a number in a spreadsheet. */
function needsGuard(text: string): boolean {
  return FORMULA_START.test(text) && !isDecimalString(text);
}

/** Separates the items of a list written as one text. */
const LIST_SEPARATOR = /[,;\n]/;
/** An item `listItems` would not read back as it is. */
const LIST_QUOTED = /[,;\n]|^["\s]|\s$/;

/**
 * A list as one text, its items after commas, as an export writes it. An
 * item holding a comma, a semicolon or a line, starting with a double
 * quote, or starting or ending with a space is written in double quotes,
 * two quotes in it standing for one: `listItems` reads each back whole.
 */
export function listText(items: readonly string[]): string {
  return items
    .map((item) =>
      LIST_QUOTED.test(item) ? `"${item.replaceAll('"', '""')}"` : item,
    )
    .join(", ");
}

/**
 * The items a list written as one text holds: split at its commas,
 * semicolons and lines, each trimmed, an empty one left out. An item in
 * double quotes is read whole, two quotes in it standing for one; a quote
 * that does not close before the next separator is the item's own text.
 */
export function listItems(text: string, separator = LIST_SEPARATOR): string[] {
  const items: string[] = [];
  let at = 0;
  while (at <= text.length) {
    const quoted = quotedItem(text, at, separator);
    if (quoted) {
      if (quoted.item !== "") items.push(quoted.item);
      at = quoted.next;
      continue;
    }
    const rest = text.slice(at);
    const end = rest.search(separator);
    const item = (end < 0 ? rest : rest.slice(0, end)).trim();
    if (item !== "") items.push(item);
    at = end < 0 ? text.length + 1 : at + end + 1;
  }
  return items;
}

/** The quoted item at `at`, and where the next one starts; null if none is. */
function quotedItem(
  text: string,
  at: number,
  separator: RegExp,
): { item: string; next: number } | null {
  let index = at;
  while (index < text.length && isListSpace(text.charAt(index))) index += 1;
  if (text.charAt(index) !== '"') return null;
  let item = "";
  index += 1;
  for (;;) {
    const quote = text.indexOf('"', index);
    if (quote < 0) return null;
    item += text.slice(index, quote);
    if (text.charAt(quote + 1) !== '"') {
      index = quote + 1;
      break;
    }
    item += '"';
    index = quote + 2;
  }
  while (index < text.length && isListSpace(text.charAt(index))) index += 1;
  if (index < text.length && !separator.test(text.charAt(index))) {
    return null;
  }
  return { item, next: index + 1 };
}

/** A space around an item, which `trim` takes off: never a line, which separates. */
function isListSpace(char: string): boolean {
  return char !== "\n" && char.trim() === "";
}

function escapeCell(value: unknown): string {
  const raw = cellText(value);
  const guarded = needsGuard(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

/** One record of a CSV, each cell guarded and quoted where it must be. */
export function csvLine(cells: readonly unknown[]): string {
  return cells.map(escapeCell).join(",");
}

export function toCsv(
  headers: readonly string[],
  rows: readonly Record<string, unknown>[],
): string {
  const header = csvLine(headers);
  const records = toCsvRows(headers, rows);
  return rows.length === 0 ? header : `${header}\n${records}`;
}

/**
 * The records alone, without the header line: one page of a file written
 * page by page.
 */
export function toCsvRows(
  headers: readonly string[],
  rows: readonly Record<string, unknown>[],
): string {
  if (headers.length === 0 || headers.length > 500 || rows.length > 100_000) {
    throw new AppError("invalid_csv");
  }
  return rows
    .map((row) => csvLine(headers.map((header) => row[header])))
    .join("\n");
}
