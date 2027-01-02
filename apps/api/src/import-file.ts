/**
 * Reads an import file from local disk as it goes (ADR 0064): a first
 * pass finds its columns, counts its rows, and keeps a sample; a second
 * hands its rows in batches, each with the line it came from. Neither
 * holds the whole file, except a JSON file, which is parsed whole.
 */
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Readable } from "node:stream";
import {
  cutTo,
  AppError,
  DelimitedReader,
  detectDelimiter,
  type ErrorCode,
  FieldGuess,
  holdsUnwritableText,
  type ImportFormat,
  inferFieldType,
  isDigitCode,
  isAmbiguousDate,
  isAmbiguousNumber,
  isAmbiguousPoint,
  isFormulaBare,
  isFormulaGuarded,
  type MadeNames,
  type InferredField,
  MAX_WORKBOOK_SHEETS,
  ceilingOf,
  ownValue,
  EVENT_COLUMNS,
} from "@tableurdb/core";
import ExcelJS from "exceljs";
import {
  datesUntil,
  type EventRow,
  EVENT_TYPES,
  readCalendar,
} from "./calendar-file.js";
import { dateText, ShownNumbers } from "./workbook-format.js";

export const IMPORT_LIMITS = {
  /** Text formats, read as they arrive. */
  maxTextBytes: ceilingOf("import.text_bytes"),
  /** A spreadsheet keeps its shared strings in memory while it is read. */
  maxXlsxBytes: ceilingOf("import.xlsx_bytes"),
  /** A JSON file is parsed whole. */
  maxJsonBytes: ceilingOf("import.json_bytes"),
  maxColumns: 200,
  maxCell: 20_000,
} as const;

const PREVIEW_ROWS = 20;
const INFER_SAMPLE = 1_000;
/** How much of a text file is read to find its delimiter. */
const DELIMITER_PROBE = 64 * 1024;
/** Cells past the last column a row may carry, when they are empty. */
const SPARE_CELLS = 50;

/** A data row of the file, with its line: the header is line 1. */
export type SheetRow = {
  line: number;
  cells: string[];
  /** Its cells holding a formula with no stored value: they stay empty. */
  emptyFormulas?: number;
  /** Columns whose value the file cannot state: refused on this line. */
  unreadable?: number[];
  /** A calendar's: why its event has no date, said once for the line. */
  why?: EventRow["why"];
  /**
   * Columns whose value the file holds as a list (a JSON array), with its
   * items: a list field takes them as they are, where `cells` joins them.
   */
  lists?: Record<number, string[]>;
};

/** How a text file's bytes are read. */
export const TEXT_ENCODINGS = [
  "utf-8",
  "windows-1252",
  "utf-16le",
  "utf-16be",
] as const;
type TextEncoding = (typeof TEXT_ENCODINGS)[number];

/**
 * What the first pass found, kept with the staged file so the second
 * reads it the same way: the columns, the delimiter of a text file, and
 * the line of a spreadsheet's header.
 */
export type SheetShape = {
  format: ImportFormat;
  headers: string[];
  delimiter?: "," | ";" | "\t";
  headerLine: number;
  /** Data rows, blank ones left out. */
  total: number;
  /** A workbook's worksheet, by its place in the file: the first if none. */
  sheet?: number;
  /** A text file that is not UTF-8. */
  encoding?: Exclude<TextEncoding, "utf-8">;
  /** A calendar's: until when the events that repeat are read. */
  until?: string;
};

/** What a person says of a file, where its first pass took it for granted. */
export type ReadChoice = {
  /** The worksheet to read, by its name; the first that holds something if none. */
  sheet?: string;
  /** The first row is data: the columns are named by their place. */
  noHeader?: boolean;
};

/** What names the columns a file leaves without a name of their own. */
export type FileNames = Pick<MadeNames, "field" | "event">;

export type ImportPreview = {
  /** A workbook's worksheets that are shown, as its tabs order them. */
  sheets?: string[];
  /** The one this was read from. */
  sheet?: string;
  headers: string[];
  sample: string[][];
  total: number;
  inferred: InferredField[];
  /** Cells whose number reads two ways until the file's mark is known. */
  ambiguousNumbers: number;
  /** Cells like `1.234`, refused if the file's mark is a comma. */
  ambiguousPoints: number;
  /** Cells whose date reads two ways until the file's order is known. */
  ambiguousDates: number;
  /** The longest cell of each column, to say which fields it will not fit. */
  longest: number[];
  /** How the file's text was read: Windows-1252 is said before importing. */
  encoding: TextEncoding;
  /** Cells of each column with the apostrophe an export puts before a formula. */
  guarded: number[];
  /** Cells that begin as a formula and carry none: no export wrote them. */
  bare: number;
  /** Formula cells with no stored value, which stay empty. */
  emptyFormulas: number;
  /** A calendar's: until when it is read, and its tasks left out. */
  calendar?: { until: string; tasks: number };
};

const EXTENSIONS: Record<string, ImportFormat> = {
  csv: "csv",
  tsv: "tsv",
  tab: "tsv",
  txt: "csv",
  json: "json",
  xlsx: "xlsx",
  ics: "ics",
  ical: "ics",
};

/** Picks the format from the file extension; the content is checked by the parser. */
export function detectImportFormat(filename: string): ImportFormat {
  const extension = filename.toLowerCase().split(".").pop() ?? "";
  const format = ownValue(EXTENSIONS, extension);
  if (!format) {
    throw new AppError(
      extension === "xls" ? "import_old_excel" : "import_format_unknown",
    );
  }
  return format;
}

/**
 * Why a file is not imported, as a person can act on it. `invalid_import`
 * is for what is left: a file cut short, or one no reader makes out.
 */
const FILE_REFUSALS = [
  "invalid_import",
  "import_too_large",
  "import_format_unknown",
  "import_old_excel",
  "import_file_empty",
  "import_encoding",
  "import_quote_open",
  "import_too_many_columns",
  "import_line_too_long",
  "import_json_invalid",
  "import_json_shape",
  "import_too_many_sheets",
] as const satisfies readonly ErrorCode[];
export type FileRefusal = (typeof FILE_REFUSALS)[number];

export function isFileRefusal(code: unknown): code is FileRefusal {
  return (FILE_REFUSALS as readonly unknown[]).includes(code);
}

const tooManyColumns = () =>
  new AppError("import_too_many_columns", String(IMPORT_LIMITS.maxColumns));

/** The types a server may give a file an import takes, by its format. */
const LINKED_TYPES: Record<string, ImportFormat> = {
  "text/csv": "csv",
  "application/csv": "csv",
  "text/tab-separated-values": "tsv",
  "application/json": "json",
  "text/calendar": "ics",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

const PAGE_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
]);

function knownExtension(name: string): boolean {
  const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
  return extension !== undefined && Object.hasOwn(EXTENSIONS, extension);
}

function lastPart(url: string): string | undefined {
  const part = new URL(url).pathname.split("/").pop() ?? "";
  try {
    return decodeURIComponent(part) || undefined;
  } catch {
    // An address badly encoded names no file: its type may still say one.
    return undefined;
  }
}

/**
 * The name a file read from a link is imported under (ADR 0188): the one
 * its server gives, else the last part of its address, when either ends
 * in a format an import takes; else the format its type says, after that
 * name or the address's host. A web page is said to be one before
 * anything else: a file shared behind a sign-in, or shown on a page of
 * its own, answers with one at an address that ends in `.csv`.
 */
export function linkedFilename(file: {
  url: string;
  filename: string | undefined;
  contentType: string | undefined;
}): string {
  if (file.contentType && PAGE_TYPES.has(file.contentType)) {
    throw new AppError("download_is_a_page");
  }
  const last = lastPart(file.url);
  if (file.filename && knownExtension(file.filename)) return file.filename;
  if (last && knownExtension(last)) return last;
  const name = file.filename ?? last ?? "";
  const format = file.contentType
    ? ownValue(LINKED_TYPES, file.contentType)
    : undefined;
  if (!format) {
    const old = /\.xls$/i.test(name);
    throw new AppError(old ? "import_old_excel" : "invalid_import");
  }
  const stem = name.replace(/\.[^.]*$/, "");
  return `${stem || new URL(file.url).hostname}.${format}`;
}

/** The largest file of a format an import takes. */
export function maxImportBytes(format: ImportFormat): number {
  switch (format) {
    case "csv":
    case "tsv":
      return IMPORT_LIMITS.maxTextBytes;
    case "xlsx":
      return IMPORT_LIMITS.maxXlsxBytes;
    // Both are parsed whole.
    case "json":
    case "ics":
      return IMPORT_LIMITS.maxJsonBytes;
  }
}

/**
 * A cell is held to one character past the most a field keeps: the memory
 * stays bounded, and a value too long is still seen as one and refused on
 * its line instead of arriving cut.
 */
const KEPT_CELL = IMPORT_LIMITS.maxCell + 1;

function clip(text: string): string {
  return cutTo(text, KEPT_CELL);
}

const MAX_HEADER = ceilingOf("import.field_name_chars");

/**
 * Blank headers get a name and their position, the name in the language of
 * the person who imports (`MadeNames.field`); repeated ones a counter.
 */
export function cleanHeaders(raw: readonly string[], blank: string): string[] {
  const taken = new Set<string>();
  return raw.map((value, index) => {
    const base =
      cutTo(value.replace(/\s+/g, " ").trim(), MAX_HEADER) ||
      cutTo(`${blank} ${index + 1}`, MAX_HEADER);
    let name = base;
    for (let count = 2; taken.has(name.toLowerCase()); count += 1) {
      const suffix = ` (${count})`;
      name = `${cutTo(base, MAX_HEADER - suffix.length).trimEnd()}${suffix}`;
    }
    taken.add(name.toLowerCase());
    return name;
  });
}

function isBlank(cells: readonly string[]): boolean {
  return cells.every((cell) => cell.trim() === "");
}

/** Cells laid out under `width` columns, each clipped. */
function fit(cells: readonly string[], width: number): string[] {
  return Array.from({ length: width }, (_, index) => clip(cells[index] ?? ""));
}

/** Cells past the last trailing one that holds something. */
function usedWidth(cells: readonly string[]): number {
  let used = cells.length;
  while (used > 0 && (cells[used - 1] ?? "").trim() === "") used -= 1;
  return used;
}

/* ------------------------------------------------------------------ */
/* Records as each format gives them                                  */
/* ------------------------------------------------------------------ */

type RawRecord = {
  line: number;
  cells: string[];
  /** A worksheet's cells that hold a formula: their values come. */
  formulas?: number;
  /** Those with no stored value to bring. */
  emptyFormulas?: number;
  /** The places of those shown as a time alone: `08:30`, `26:15`. */
  clocks?: readonly number[];
};

/** Bytes Windows-1252 does not define: a file holding one is not in it. */
const UNDEFINED_IN_1252 = [0x81, 0x8d, 0x8f, 0x90, 0x9d];

/**
 * Follows a file's bytes as UTF-8 and says what it was: valid UTF-8, or
 * another encoding with no sequence of UTF-8 in it. A file holding both
 * was put together from two encodings, and neither reads all of it.
 */
class EncodingProbe {
  private needed = 0;
  private lowest = 0x80;
  private highest = 0xbf;
  private sequences = 0;
  private invalid = 0;
  private undefinedByte = false;

  push(bytes: Uint8Array): void {
    for (let index = 0; index < bytes.length; index += 1) {
      const byte = bytes[index] as number;
      if (this.needed === 0 && byte < 0x80) continue;
      if (UNDEFINED_IN_1252.includes(byte)) this.undefinedByte = true;
      if (this.needed > 0) {
        if (byte >= this.lowest && byte <= this.highest) {
          this.needed -= 1;
          this.lowest = 0x80;
          this.highest = 0xbf;
          if (this.needed === 0) this.sequences += 1;
          continue;
        }
        this.invalid += 1;
        this.needed = 0;
        this.lowest = 0x80;
        this.highest = 0xbf;
        if (byte < 0x80) continue;
      }
      if (byte >= 0xc2 && byte <= 0xdf) {
        this.needed = 1;
      } else if (byte >= 0xe0 && byte <= 0xef) {
        this.needed = 2;
        if (byte === 0xe0) this.lowest = 0xa0;
        if (byte === 0xed) this.highest = 0x9f;
      } else if (byte >= 0xf0 && byte <= 0xf4) {
        this.needed = 3;
        if (byte === 0xf0) this.lowest = 0x90;
        if (byte === 0xf4) this.highest = 0x8f;
      } else {
        this.invalid += 1;
      }
    }
  }

  /** The encoding, or nothing when no single one reads the whole file. */
  result(): TextEncoding | undefined {
    if (this.invalid === 0 && this.needed === 0) return "utf-8";
    return this.sequences === 0 && !this.undefinedByte
      ? "windows-1252"
      : undefined;
  }
}

/**
 * How a text file is encoded, read through once: UTF-8, UTF-16 where its
 * mark says so, as a spreadsheet saves "Unicode text", or Windows-1252,
 * which the preview announces. UTF-16 without its mark, and a file no single
 * encoding reads, are refused: nothing is replaced to make it fit.
 */
async function textEncoding(path: string): Promise<TextEncoding> {
  const stream = createReadStream(path, { highWaterMark: 1024 * 1024 });
  const probe = new EncodingProbe();
  let marked: "utf-16le" | "utf-16be" | undefined;
  let wide: TextDecoder | undefined;
  let first = true;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      if (first) {
        first = false;
        const mark = chunk.length >= 2 ? chunk.readUInt16BE(0) : 0;
        if (mark === 0xfffe) marked = "utf-16le";
        if (mark === 0xfeff) marked = "utf-16be";
        if (marked) wide = new TextDecoder(marked, { fatal: true });
      }
      if (wide) wide.decode(chunk, { stream: true });
      else probe.push(chunk);
    }
    wide?.decode();
  } catch (error) {
    // Half a character: the mark was not one.
    if (error instanceof TypeError) {
      throw new AppError("import_encoding", { cause: error });
    }
    throw error;
  } finally {
    stream.destroy();
  }
  if (marked) return marked;
  const encoding = probe.result();
  if (!encoding) throw new AppError("import_encoding");
  return encoding;
}

/** The file's text, a piece at a time; a byte order mark stays in it. */
async function* decodedText(
  path: string,
  encoding: TextEncoding,
): AsyncGenerator<string> {
  const stream = createReadStream(path, { highWaterMark: 1024 * 1024 });
  const decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      yield decoder.decode(chunk, { stream: true });
    }
    const rest = decoder.decode();
    if (rest !== "") yield rest;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new AppError("invalid_import", { cause: error });
    }
    throw error;
  } finally {
    stream.destroy();
  }
}

/**
 * Every record of a text file, the header first, numbered from 1. The
 * delimiter is the one given, the one a `sep=;` line names, as some
 * spreadsheets write on top of a file, or that of the first line that holds
 * something.
 */
async function* textRecords(
  path: string,
  format: "csv" | "tsv",
  encoding: TextEncoding,
  known?: "," | ";" | "\t",
): AsyncGenerator<RawRecord & { delimiter: "," | ";" | "\t" }> {
  let reader: DelimitedReader | undefined;
  let delimiter: "," | ";" | "\t" = known ?? (format === "tsv" ? "\t" : ",");
  let head = "";
  let line = 0;
  /** The line that names the separator is still to come: it is no record. */
  let separatorLine = false;
  const isRecord = (cells: string[]): boolean => {
    if (!separatorLine || isBlank(cells)) return true;
    separatorLine = false;
    return false;
  };
  /** The reader, once the first line has said how the file is cut. */
  const begin = (text: string): DelimitedReader => {
    const bare = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const written = bare.replace(/^(?:[ \t]*[\r\n])+/, "");
    const named = /^sep=([,;\t])[ \t]*(?:[\r\n]|$)/i.exec(written)?.[1];
    separatorLine = named !== undefined;
    if (!known && format === "csv") {
      delimiter =
        (named as typeof delimiter | undefined) ?? detectDelimiter(written);
    }
    const created = new DelimitedReader({
      delimiter,
      maxCell: KEPT_CELL,
      maxCells: IMPORT_LIMITS.maxColumns + SPARE_CELLS,
    });
    reader = created;
    return created;
  };
  try {
    for await (const chunk of decodedText(path, encoding)) {
      let records: string[][];
      if (reader) {
        records = reader.push(chunk);
      } else {
        head += chunk;
        const whole = /[\r\n]/.test(head.trimStart());
        if (!whole && head.length < DELIMITER_PROBE) continue;
        records = begin(head).push(head);
        head = "";
      }
      for (const cells of records) {
        line += 1;
        if (isRecord(cells)) yield { line, cells, delimiter };
      }
    }
    let tail: string[][];
    if (reader) {
      tail = reader.end();
    } else {
      const created = begin(head);
      tail = [...created.push(head), ...created.end()];
    }
    for (const cells of tail) {
      line += 1;
      if (isRecord(cells)) yield { line, cells, delimiter };
    }
  } catch (error) {
    if (error instanceof AppError && error.code === "invalid_csv") {
      const open = reader?.openRecord;
      throw open === undefined
        ? tooManyColumns()
        : new AppError("import_quote_open", String(open), { cause: error });
    }
    throw error;
  }
}

/**
 * Numbers as the file writes them. A double would round an identifier of
 * twenty digits, in a text field too: a number whose text a double does not
 * give back is kept as that text, in a raw value that `JSON.stringify`
 * writes unchanged. The others stay numbers, which hold far less memory.
 */
type RawNumber = { readonly rawJSON: string };
const EXACT_JSON = JSON as typeof JSON & {
  rawJSON(text: string): RawNumber;
  isRawJSON(value: unknown): value is RawNumber;
};

function keepNumberText(
  _key: string,
  value: unknown,
  context?: { source?: string },
): unknown {
  return typeof value === "number" &&
    context?.source !== undefined &&
    String(value) !== context.source
    ? EXACT_JSON.rawJSON(context.source)
    : value;
}

/** A record of the file: an object, and not a number kept as written. */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !EXACT_JSON.isRawJSON(value)
  );
}

/** Whether a value holds a number past what a double can say (`1e400`). */
function holdsOutOfRange(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const item = pending.pop();
    if (EXACT_JSON.isRawJSON(item)) {
      if (!Number.isFinite(Number(item.rawJSON))) return true;
    } else if (Array.isArray(item)) {
      for (const inner of item as unknown[]) pending.push(inner);
    } else if (typeof item === "object" && item !== null) {
      for (const inner of Object.values(item)) pending.push(inner);
    }
  }
  return false;
}

function jsonText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (EXACT_JSON.isRawJSON(value)) return value.rawJSON;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => jsonText(item)).join(", ");
  }
  return JSON.stringify(value);
}

/** An array of objects, or `{records: [...]}` / `{rows: [...]}` around one. */
async function jsonRecords(
  path: string,
  maxRows: number,
): Promise<Array<Record<string, unknown>>> {
  const bytes = await readFile(path);
  if (bytes.length > IMPORT_LIMITS.maxJsonBytes) {
    throw new AppError("invalid_import");
  }
  let parsed: unknown;
  try {
    // JSON is UTF-8: anything else is refused, and the mark is skipped.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(text, keepNumberText);
  } catch (error) {
    throw new AppError(
      error instanceof SyntaxError ? "import_json_invalid" : "import_encoding",
      { cause: error },
    );
  }
  const list = Array.isArray(parsed)
    ? parsed
    : isJsonObject(parsed)
      ? (parsed.records ?? parsed.rows)
      : undefined;
  if (!Array.isArray(list)) throw new AppError("import_json_shape");
  if (list.length > maxRows) throw new AppError("import_too_large");
  return list.map((item: unknown) => {
    if (!isJsonObject(item)) throw new AppError("import_json_shape");
    // REST-style `{id, fields: {...}}` records import their fields; a
    // record with keys of its own keeps them all.
    return isJsonObject(item.fields) &&
      Object.keys(item).every((key) => REST_RECORD_KEYS.has(key))
      ? item.fields
      : item;
  });
}

/** The keys a REST record holds around its `fields`. */
const REST_RECORD_KEYS = new Set(["id", "fields", "createdTime"]);

/** A JSON array of plain values, as its items. */
function jsonList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const item of value as unknown[]) {
    if (typeof item === "string") items.push(item);
    else if (typeof item === "number" || typeof item === "boolean") {
      items.push(String(item));
    } else if (EXACT_JSON.isRawJSON(item)) items.push(item.rawJSON);
    else return undefined;
  }
  return items;
}

/**
 * A record's cells under `keys`, those the file cannot state, and those it
 * holds as a list.
 */
function jsonCells(
  record: Record<string, unknown>,
  keys: readonly string[],
): Pick<SheetRow, "cells" | "unreadable" | "lists"> {
  const cells = keys.map((key) => jsonText(ownValue(record, key)));
  const unreadable = keys.flatMap((key, index) =>
    holdsOutOfRange(ownValue(record, key)) ? [index] : [],
  );
  const lists: Record<number, string[]> = {};
  for (const [index, key] of keys.entries()) {
    const items = jsonList(ownValue(record, key));
    if (items) lists[index] = items;
  }
  return {
    cells,
    ...(unreadable.length > 0 ? { unreadable } : {}),
    ...(Object.keys(lists).length > 0 ? { lists } : {}),
  };
}

/** Every key the records use, in the order they first appear. */
function jsonKeys(records: ReadonlyArray<Record<string, unknown>>): string[] {
  const keys = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (keys.has(key)) continue;
      if (keys.size >= IMPORT_LIMITS.maxColumns) throw tooManyColumns();
      keys.add(key);
    }
  }
  return [...keys];
}

/** A character a workbook's XML cannot hold, as the format escapes it. */
const EXCEL_ESCAPE = /_x([0-9A-Fa-f]{4})_/g;

/** What a calendar holds. The format is UTF-8, as JSON is. */
async function calendarRecords(
  path: string,
  until: string,
): Promise<ReturnType<typeof readCalendar>> {
  const bytes = await readFile(path);
  if (bytes.length > IMPORT_LIMITS.maxJsonBytes) {
    throw new AppError("invalid_import");
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new AppError("import_encoding", { cause: error });
  }
  return readCalendar(source, until);
}

/**
 * A workbook's number as a spreadsheet shows it: fifteen significant
 * digits. A cell computed from decimals keeps under it the binary's
 * seventeen (3 × 1.1 is 3.3000000000000003), which no sheet ever showed,
 * and which a filter, a unique field or a program would compare. A whole
 * number is left as it is.
 */
function asShown(value: number): number {
  return Number.isInteger(value) ? value : Number(value.toPrecision(15));
}

/** Text of one ExcelJS cell value. */
export function excelText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return dateText(value);
  if (typeof value === "string") {
    return value.replace(EXCEL_ESCAPE, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  }
  // A value left empty, as a program leaves the formulas it writes.
  if (Number.isNaN(value)) return "";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return String(asShown(value));
  if (typeof value === "object") {
    const cell = value as {
      richText?: Array<{ text?: unknown }>;
      text?: unknown;
      result?: unknown;
      error?: unknown;
    };
    if (Array.isArray(cell.richText)) {
      return cell.richText.map((part) => excelText(part.text)).join("");
    }
    if ("result" in cell) return excelText(cell.result);
    if (typeof cell.text === "string") return excelText(cell.text);
    if (cell.error !== undefined) return "";
  }
  return "";
}

/**
 * What a workbook's archive may inflate to, one part and all of them,
 * counted as it inflates: its headers may say less (ADR 0025).
 */
export type Inflation = { entryBytes: number; totalBytes: number };

const INFLATION: Inflation = {
  entryBytes: ceilingOf("import.zip_entry_bytes"),
  totalBytes: ceilingOf("import.zip_total_bytes"),
};

/** A workbook read as it goes, its strings and styles kept for its cells. */
function workbookReader(
  stream: Readable,
  inflated: Inflation,
): ExcelJS.stream.xlsx.WorkbookReader {
  return new ExcelJS.stream.xlsx.WorkbookReader(stream, {
    sharedStrings: "cache",
    styles: "cache",
    hyperlinks: "ignore",
    worksheets: "emit",
    entries: "emit",
    // Passed by the patched reader to its archive's parser.
    maxInflated: inflated,
  } as ExcelJS.stream.xlsx.WorkbookStreamReaderOptions);
}

/** A cell that holds a formula, whose value is what an import takes. */
function isFormula(value: unknown): value is { result?: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    ("formula" in value || "sharedFormula" in value)
  );
}

/** A formula whose file keeps no value for it, or only an error. */
function isEmptyFormula(value: unknown): boolean {
  return isFormula(value) && excelText(value) === "";
}

/** Whether a worksheet's workbook counts its days from 1904. */
function countsFrom1904(sheet: object): boolean {
  const { workbook } = sheet as {
    workbook?: { properties?: { model?: { date1904?: unknown } } };
  };
  return workbook?.properties?.model?.date1904 === true;
}

/**
 * The rows of one worksheet, numbered as the sheet numbers them, up to their
 * last cell that holds something. A date, a time alone, a percentage and a
 * code come as their cell shows them: under it is a number of days, a
 * fraction, or digits without their zeros.
 */
async function* sheetRecords(
  sheet: AsyncIterable<ExcelJS.Row>,
): AsyncGenerator<RawRecord> {
  const shown = new ShownNumbers(countsFrom1904(sheet));
  for await (const row of sheet) {
    const cells: string[] = [];
    const clocks: number[] = [];
    let formulas = 0;
    let emptyFormulas = 0;
    row.eachCell((cell, column) => {
      if (column > IMPORT_LIMITS.maxColumns + SPARE_CELLS) {
        throw tooManyColumns();
      }
      while (cells.length < column - 1) cells.push("");
      const { value } = cell;
      const held = isFormula(value) ? value.result : value;
      const read = shown.read(held, cell.numFmt);
      cells.push(clip(read?.text ?? excelText(held)));
      if (read?.clock) clocks.push(column - 1);
      if (isFormula(value)) formulas += 1;
      if (isEmptyFormula(value)) emptyFormulas += 1;
    });
    yield { line: row.number, cells, formulas, emptyFormulas, clocks };
  }
}

/** A worksheet's name and whether its workbook hides it, as the file says. */
function aboutSheet(sheet: object): { name: string; hidden: boolean } {
  const about = sheet as { name?: unknown; state?: unknown };
  return {
    name: typeof about.name === "string" ? about.name : "",
    hidden: about.state === "hidden" || about.state === "veryHidden",
  };
}

/**
 * The rows of one worksheet of a workbook, by its place in the file (the
 * first when none is named), numbered as the sheet numbers them. The
 * worksheets before it are read through.
 */
async function* workbookRecords(
  path: string,
  sheet: number,
  inflated: Inflation,
): AsyncGenerator<RawRecord> {
  const stream = createReadStream(path);
  try {
    let index = 0;
    for await (const worksheet of workbookReader(stream, inflated)) {
      const records = sheetRecords(worksheet);
      if (index === sheet) {
        yield* records;
        return;
      }
      // A sheet before the one asked is read through, and nothing kept.
      while (!(await records.next()).done) {
        // The reader moves on to the next sheet once this one is read.
      }
      index += 1;
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("invalid_import", { cause: error });
  } finally {
    stream.destroy();
  }
}

/* ------------------------------------------------------------------ */
/* First pass: columns, count, sample                                 */
/* ------------------------------------------------------------------ */

/** What a first pass gathers: the header, the width, the count, a sample. */
type Found = {
  rawHeader: string[] | undefined;
  headerLine: number;
  width: number;
  total: number;
  sample: string[][];
  delimiter?: "," | ";" | "\t";
  ambiguousNumbers: number;
  ambiguousPoints: number;
  ambiguousDates: number;
  longest: number[];
  guarded: number[];
  bare: number;
  /** Each column's first digits that are a code: `01000`, wherever it is. */
  codes: string[];
  emptyFormulas: number;
  /** Each column's cells that hold something, and those shown as a time. */
  filled: number[];
  clocks: number[];
  encoding: TextEncoding;
};

function nothingFound(): Found {
  return {
    rawHeader: undefined,
    headerLine: 0,
    width: 0,
    total: 0,
    sample: [],
    ambiguousNumbers: 0,
    ambiguousPoints: 0,
    ambiguousDates: 0,
    longest: [],
    guarded: [],
    bare: 0,
    codes: [],
    emptyFormulas: 0,
    filled: [],
    clocks: [],
    encoding: "utf-8",
  };
}

/** A data row found: counted toward the ceiling, and kept while sampling. */
function keepRow(
  found: Found,
  cells: string[],
  count: () => void,
  sampleSize: number,
): void {
  count();
  found.total += 1;
  if (found.sample.length < sampleSize) found.sample.push(cells);
  for (const [index, cell] of cells.entries()) {
    if (cell.trim() !== "") {
      found.filled[index] = (found.filled[index] ?? 0) + 1;
    }
    if (cell.length > (found.longest[index] ?? 0)) {
      found.longest[index] = cell.length;
    }
    if (isAmbiguousNumber(cell)) found.ambiguousNumbers += 1;
    if (isAmbiguousPoint(cell)) found.ambiguousPoints += 1;
    if (isAmbiguousDate(cell)) found.ambiguousDates += 1;
    if (isFormulaGuarded(cell)) {
      found.guarded[index] = (found.guarded[index] ?? 0) + 1;
    } else if (isFormulaBare(cell)) found.bare += 1;
    if (found.codes[index] === undefined && isDigitCode(cell)) {
      found.codes[index] = cell;
    }
  }
}

/** A column that holds times alone, which a duration keeps and adds up. */
function holdsClocks(found: Found, index: number): boolean {
  const clocks = found.clocks[index] ?? 0;
  return clocks > 0 && clocks === found.filled[index];
}

/**
 * What a first pass found, as the shape the second reads the file by and
 * a preview. Nothing that reads as columns is refused.
 */
function scanResult(
  format: ImportFormat,
  found: Found,
  blank: string,
): { shape: SheetShape; preview: ImportPreview } {
  if (!found.rawHeader || found.width === 0) {
    throw new AppError("import_file_empty");
  }
  if (found.width > IMPORT_LIMITS.maxColumns) throw tooManyColumns();
  // A header nothing can keep: another encoding, or not text at all.
  if (holdsUnwritableText(found.rawHeader)) {
    throw new AppError("import_encoding");
  }
  const headers = cleanHeaders(fit(found.rawHeader, found.width), blank);
  const rows = found.sample.map((cells) => fit(cells, found.width));
  return {
    shape: {
      format,
      headers,
      ...(found.delimiter ? { delimiter: found.delimiter } : {}),
      headerLine: found.headerLine,
      total: found.total,
      ...(found.encoding === "utf-8" ? {} : { encoding: found.encoding }),
    },
    preview: {
      headers,
      sample: rows.slice(0, PREVIEW_ROWS),
      total: found.total,
      // The preview asks what a comma is and which comes first in a date:
      // a column of `1,234` is a number, one of `03/04/2026` a date. A
      // code the sample stops before is read with it: in a number field
      // it would lose its zero, and no line would say so.
      inferred: headers.map((_, index) => {
        if (holdsClocks(found, index)) return { fieldType: "duration" };
        const sampled = rows.map((cells) => cells[index] ?? "");
        const code = found.codes[index];
        return inferFieldType(
          code === undefined || sampled.includes(code)
            ? sampled
            : [code, ...sampled],
          true,
        );
      }),
      ambiguousNumbers: found.ambiguousNumbers,
      ambiguousPoints: found.ambiguousPoints,
      ambiguousDates: found.ambiguousDates,
      longest: headers.map((_, index) => found.longest[index] ?? 0),
      encoding: found.encoding,
      guarded: headers.map((_, index) => found.guarded[index] ?? 0),
      bare: found.bare,
      emptyFormulas: found.emptyFormulas,
    },
  };
}

/**
 * The first row that holds something: the header, or data under columns
 * without a name, which the second pass then reads too.
 */
function takeHeader(
  found: Found,
  record: RawRecord,
  width: number,
  noHeader = false,
): void {
  found.rawHeader = noHeader ? [] : record.cells;
  found.headerLine = noHeader ? record.line - 1 : record.line;
  found.width = width;
}

/**
 * One worksheet's first pass: its first row that holds something is its
 * header, the rows after it that hold something are its data. Without a
 * header, that first row is data too. With `guesses`, every data cell goes
 * to its column's guess.
 */
async function scanSheet(
  records: AsyncIterable<RawRecord>,
  count: () => void,
  sampleSize: number,
  { guesses, noHeader }: { guesses?: FieldGuess[]; noHeader?: boolean } = {},
): Promise<Found & { formulas: number }> {
  const found = { ...nothingFound(), formulas: 0 };
  for await (const record of records) {
    found.formulas += record.formulas ?? 0;
    const empty = record.emptyFormulas ?? 0;
    if (isBlank(record.cells) && (empty === 0 || !found.rawHeader)) continue;
    if (!found.rawHeader) {
      takeHeader(found, record, usedWidth(record.cells), noHeader);
      if (!noHeader) continue;
    }
    found.emptyFormulas += empty;
    found.width = Math.max(found.width, usedWidth(record.cells));
    keepRow(found, record.cells, count, sampleSize);
    for (const index of record.clocks ?? []) {
      found.clocks[index] = (found.clocks[index] ?? 0) + 1;
    }
    if (guesses) {
      for (const [index, cell] of record.cells.entries()) {
        (guesses[index] ??= new FieldGuess()).add(cell);
      }
    }
  }
  return found;
}

/** Counts the rows read, and refuses past `maxRows`. */
function rowCounter(maxRows: number): () => void {
  let counted = 0;
  return () => {
    counted += 1;
    if (counted > maxRows) throw new AppError("import_too_large");
  };
}

/** A workbook's worksheets, as its tabs order them, those it hides too. */
function sheetTabs(reader: object): Array<{ name: string; hidden: boolean }> {
  const { model, workbookRels } = reader as {
    model?: {
      sheets?: Array<{ name?: unknown; rId?: unknown; state?: unknown }>;
    };
    workbookRels?: Array<{ Id?: unknown; Target?: unknown }>;
  };
  // A tab may hold a chart alone, which has no row to read.
  const ofRows = new Set(
    (workbookRels ?? [])
      .filter(({ Target }) => /^worksheets\//.test(String(Target)))
      .map(({ Id }) => Id),
  );
  return (model?.sheets ?? []).flatMap((sheet) =>
    typeof sheet.name === "string" && ofRows.has(sheet.rId)
      ? [aboutSheet(sheet)]
      : [],
  );
}

/** Those it shows. */
const shownSheets = (reader: object): string[] =>
  sheetTabs(reader).flatMap(({ name, hidden }) => (hidden ? [] : [name]));

type SheetRead = {
  found: Found;
  /** Its place in the file, from 0: what the second pass reads it by. */
  place: number;
  name: string;
  shown: string[];
};

/**
 * One worksheet's first pass, by its name, or the one picked among those
 * shown: an archive holds its sheets in the order they were made, not in
 * that of the tabs. The file's first is read when none is picked.
 */
async function scanNamedSheet(
  path: string,
  named: string | ((shown: string[]) => string | undefined),
  count: () => void,
  inflated: Inflation,
  noHeader: boolean | undefined,
): Promise<SheetRead | undefined> {
  const stream = createReadStream(path);
  try {
    const reader = workbookReader(stream, inflated);
    let place = 0;
    for await (const worksheet of reader) {
      const shown = shownSheets(reader);
      const wanted = typeof named === "string" ? named : named(shown);
      const { name } = aboutSheet(worksheet);
      const records = sheetRecords(worksheet);
      if (wanted === undefined || name === wanted) {
        const found = await scanSheet(records, count, INFER_SAMPLE, {
          noHeader,
        });
        return { found, place, name, shown };
      }
      while (!(await records.next()).done) {
        // The reader moves on to the next sheet once this one is read.
      }
      place += 1;
    }
    return undefined;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("invalid_import", { cause: error });
  } finally {
    stream.destroy();
  }
}

/**
 * The first tab that holds something, in one reading of the file however
 * many are empty. It stops there once every tab before it was read.
 */
async function firstFullSheet(
  path: string,
  inflated: Inflation,
): Promise<string | undefined> {
  const stream = createReadStream(path);
  try {
    const reader = workbookReader(stream, inflated);
    const full = new Map<string, boolean>();
    let waiting: string[] | undefined;
    for await (const worksheet of reader) {
      waiting ??= shownSheets(reader);
      let holds = false;
      for await (const { values } of worksheet) {
        holds ||=
          Array.isArray(values) && !isBlank(values.slice(1).map(excelText));
      }
      full.set(aboutSheet(worksheet).name, holds);
      const known = waiting.findIndex((name) => full.get(name) !== false);
      if (known === -1) return undefined;
      const next = waiting[known];
      if (next !== undefined && full.get(next)) return next;
      waiting = waiting.slice(known);
    }
    return undefined;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("invalid_import", { cause: error });
  } finally {
    stream.destroy();
  }
}

/**
 * The worksheet a person chose, or the first tab that holds something: a
 * workbook may open on an empty one.
 */
async function scanChosenSheet(
  path: string,
  count: () => void,
  inflated: Inflation,
  choice: ReadChoice,
): Promise<SheetRead> {
  const read = (named: Parameters<typeof scanNamedSheet>[1]) =>
    scanNamedSheet(path, named, count, inflated, choice.noHeader);
  if (choice.sheet !== undefined) {
    const chosen = await read(choice.sheet);
    if (!chosen) throw new AppError("invalid_import");
    return chosen;
  }
  const first = await read((shown) => shown[0]);
  if (first?.found.rawHeader) return first;
  const full = await firstFullSheet(path, inflated);
  const next = full === undefined ? undefined : await read(full);
  if (next) return next;
  // No tab names a sheet that holds something: the file's first, as it is.
  const any = await read(() => undefined);
  if (!any) throw new AppError("invalid_import");
  return any;
}

/**
 * Reads the whole file once: its columns, how many rows it holds, and its
 * first rows. Refuses a file past `maxRows` as soon as it gets there. A
 * blank header is named `names.field` and its position; a calendar's
 * columns are named by `names.event`.
 */
export async function scanImportFile(
  format: ImportFormat,
  path: string,
  maxRows: number,
  names: FileNames,
  inflated: Inflation = INFLATION,
  choice: ReadChoice = {},
): Promise<{ shape: SheetShape; preview: ImportPreview }> {
  const count = rowCounter(maxRows);
  const blank = names.field;
  switch (format) {
    case "csv":
    case "tsv": {
      const found = nothingFound();
      found.encoding = await textEncoding(path);
      for await (const record of textRecords(path, format, found.encoding)) {
        found.delimiter = record.delimiter;
        if (!found.rawHeader) {
          // As a workbook's, the lines left empty on top are no header.
          if (isBlank(record.cells)) continue;
          takeHeader(found, record, record.cells.length, choice.noHeader);
          if (!choice.noHeader) continue;
        }
        const used = usedWidth(record.cells);
        // No header says how many columns there are: the widest row does.
        if (choice.noHeader) found.width = Math.max(found.width, used);
        if (used > found.width) {
          throw new AppError("import_line_too_long", String(record.line));
        }
        if (!isBlank(record.cells)) {
          keepRow(found, record.cells, count, INFER_SAMPLE);
        }
      }
      return scanResult(format, found, blank);
    }
    case "xlsx": {
      const read = await scanChosenSheet(path, count, inflated, choice);
      const { shape, preview } = scanResult(format, read.found, blank);
      return {
        shape: { ...shape, sheet: read.place },
        preview: { ...preview, sheet: read.name, sheets: read.shown },
      };
    }
    case "json": {
      const records = await jsonRecords(path, maxRows);
      const keys = jsonKeys(records);
      const found = { ...nothingFound(), rawHeader: keys, headerLine: 1 };
      found.width = keys.length;
      for (const record of records) {
        const { cells } = jsonCells(record, keys);
        if (!isBlank(cells)) keepRow(found, cells, count, INFER_SAMPLE);
      }
      return scanResult(format, found, blank);
    }
    case "ics": {
      const until = datesUntil(new Date());
      const found = { ...nothingFound(), headerLine: 1 };
      found.rawHeader = EVENT_COLUMNS.map((column) => names.event[column]);
      found.width = EVENT_COLUMNS.length;
      const { rows, tasks } = await calendarRecords(path, until);
      for (const { cells } of rows) {
        keepRow(found, cells.map(clip), count, INFER_SAMPLE);
      }
      if (found.total === 0) throw new AppError("import_file_empty");
      const { shape, preview } = scanResult(format, found, blank);
      const inferred = preview.inferred.map((guess, index) => {
        const column = EVENT_COLUMNS[index];
        return (column && EVENT_TYPES[column]) ?? guess;
      });
      return {
        shape: { ...shape, until },
        preview: { ...preview, inferred, calendar: { until, tasks } },
      };
    }
  }
}

/** One worksheet of a workbook that holds a header, as the first pass found it. */
export type WorkbookSheet = {
  /** Its place in the file, from 0: what the second pass reads it by. */
  sheet: number;
  name: string;
  hidden: boolean;
  /** Its cells that hold a formula: their values come, not the formulas. */
  formulas: number;
  /** Those with no stored value: their cells stay empty. */
  emptyFormulas: number;
  shape: SheetShape;
  preview: ImportPreview;
};

/** Rows of each worksheet kept to infer its fields: a workbook has many. */
const WORKBOOK_SAMPLE = 200;

/**
 * Reads a workbook once, each worksheet in turn (ADR 0078): for each one
 * that holds a header, its name, its columns, how many rows and formulas
 * it holds, and a sample, in the order of its tabs. Each field's type is
 * guessed from every row of its sheet, not from the sample: the rows of a
 * new base must all fit it.
 * Refuses a workbook past `maxRows` rows in all, one with more sheets
 * than a base takes tables, or one with none.
 */
export async function scanWorkbook(
  path: string,
  maxRows: number,
  blank: string,
  inflated: Inflation = INFLATION,
): Promise<WorkbookSheet[]> {
  const count = rowCounter(maxRows);
  const sheets: WorkbookSheet[] = [];
  /** The name of each in its tab, by its place in the file. */
  const named = new Map<number, string>();
  let tabs: string[] = [];
  const stream = createReadStream(path);
  try {
    let index = 0;
    const reader = workbookReader(stream, inflated);
    for await (const worksheet of reader) {
      const about = aboutSheet(worksheet);
      named.set(index, about.name);
      const guesses: FieldGuess[] = [];
      const found = await scanSheet(
        sheetRecords(worksheet),
        count,
        WORKBOOK_SAMPLE,
        { guesses },
      );
      if (found.rawHeader) {
        if (sheets.length >= MAX_WORKBOOK_SHEETS) {
          throw new AppError(
            "import_too_many_sheets",
            String(MAX_WORKBOOK_SHEETS),
          );
        }
        const { shape, preview } = scanResult("xlsx", found, blank);
        sheets.push({
          sheet: index,
          name: cutTo(about.name.trim(), 100) || `#${index + 1}`,
          hidden: about.hidden,
          formulas: found.formulas,
          emptyFormulas: found.emptyFormulas,
          shape: { ...shape, sheet: index },
          preview: {
            ...preview,
            inferred: shape.headers.map((_, column) =>
              holdsClocks(found, column)
                ? { fieldType: "duration" }
                : (guesses[column]?.result() ?? { fieldType: "text" }),
            ),
          },
        });
      }
      index += 1;
    }
    tabs = sheetTabs(reader).map(({ name }) => name);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("invalid_import", { cause: error });
  } finally {
    stream.destroy();
  }
  if (sheets.length === 0) throw new AppError("import_file_empty");
  // The archive holds its sheets in the order they were made.
  const tab = ({ sheet }: WorkbookSheet) =>
    tabs.indexOf(named.get(sheet) ?? "");
  return sheets.sort((a, b) => tab(a) - tab(b));
}

/* ------------------------------------------------------------------ */
/* Second pass: rows in batches                                       */
/* ------------------------------------------------------------------ */

/**
 * The file's data rows, `size` at a time, read as the first pass found
 * them: under its columns, blank rows left out, each with its line.
 */
export async function* readImportFile(
  shape: SheetShape,
  path: string,
  size: number,
  maxRows: number,
  inflated: Inflation = INFLATION,
): AsyncGenerator<SheetRow[]> {
  const width = shape.headers.length;
  let batch: SheetRow[] = [];
  let total = 0;
  const take = (
    line: number,
    cells: string[],
    about: Omit<SheetRow, "line" | "cells"> = {},
  ): SheetRow[] | undefined => {
    if (isBlank(cells) && !about.emptyFormulas) return undefined;
    total += 1;
    if (total > maxRows) throw new AppError("import_too_large");
    batch.push({ line, cells: fit(cells, width), ...about });
    if (batch.length < size) return undefined;
    const full = batch;
    batch = [];
    return full;
  };
  switch (shape.format) {
    case "csv":
    case "tsv":
      for await (const record of textRecords(
        path,
        shape.format,
        shape.encoding ?? "utf-8",
        shape.delimiter,
      )) {
        if (record.line <= shape.headerLine) continue;
        if (usedWidth(record.cells) > width) {
          throw new AppError("import_line_too_long", String(record.line));
        }
        const full = take(record.line, record.cells);
        if (full) yield full;
      }
      break;
    case "xlsx":
      for await (const record of workbookRecords(
        path,
        shape.sheet ?? 0,
        inflated,
      )) {
        if (record.line <= shape.headerLine) continue;
        if (usedWidth(record.cells) > width) {
          throw new AppError("import_line_too_long", String(record.line));
        }
        const full = take(
          record.line,
          record.cells,
          record.emptyFormulas ? { emptyFormulas: record.emptyFormulas } : {},
        );
        if (full) yield full;
      }
      break;
    case "json": {
      const records = await jsonRecords(path, maxRows);
      const keys = jsonKeys(records);
      for (const [index, record] of records.entries()) {
        const { cells, ...about } = jsonCells(record, keys);
        const full = take(index + 2, cells, about);
        if (full) yield full;
      }
      break;
    }
    case "ics": {
      const until = shape.until ?? datesUntil(new Date());
      let line = 1;
      const { rows } = await calendarRecords(path, until);
      for (const { cells, ...about } of rows) {
        line += 1;
        const full = take(line, cells, about);
        if (full) yield full;
      }
      break;
    }
  }
  if (batch.length > 0) yield batch;
}
