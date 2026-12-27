import { type ChildProcess, fork } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  AppError,
  IMPORT_FORMATS,
  type ImportFormat,
  type InferredField,
  type StrayValues,
  ceilingOf,
  isFieldType,
  isWritableType,
  isIsoDate,
} from "@tableurdb/core";
import { EVENT_REFUSALS } from "./calendar-file.js";
import { confinedArgs } from "./confined-process.js";
import { folderPrefix } from "./files/local-folder.js";
import {
  type FileRefusal,
  IMPORT_LIMITS,
  type ImportPreview,
  type FileNames,
  type Inflation,
  isFileRefusal,
  type ReadChoice,
  type SheetRow,
  type SheetShape,
  TEXT_ENCODINGS,
  type WorkbookSheet,
} from "./import-file.js";
import { assertZipFileWithinLimits, type ZipLimits } from "./zip-limits.js";

/**
 * What reading an import file may use before it is stopped (ADRs 0025,
 * 0064, 0203): a heap of its own, a time for the first pass over the whole
 * file, and a time for each batch of the second, the writes between
 * batches apart.
 */
export const PARSE_LIMITS = {
  heapMb: ceilingOf("import.parse_heap_mb"),
  scanMs: ceilingOf("import.scan_ms"),
  batchMs: ceilingOf("import.batch_ms"),
  zip: {
    maxEntries: ceilingOf("import.zip_entries"),
    maxEntryBytes: ceilingOf("import.zip_entry_bytes"),
    maxTotalBytes: ceilingOf("import.zip_total_bytes"),
  },
} as const;

type ParseLimits = {
  heapMb: number;
  timeMs: number;
  zip?: ZipLimits;
  /** The reader's code, when it is not the one beside this file. */
  entry?: string;
};

/**
 * Files read at once for this process, each by a process with a heap of its
 * own. A first pass, which a person waits for, takes any free place or is
 * refused at once, as an upload is (`imports_busy`). An import's reading
 * waits its turn, and those that wait hold one place less than there are:
 * an import of a large file holds its place for minutes, and imports
 * alone would otherwise refuse every first pass while they read.
 */
export class ReadPlaces {
  private taken = 0;
  private takenByWaiters = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly ceiling: number) {}

  /** Those who wait for a place now. */
  get waiters(): number {
    return this.waiting.length;
  }

  /** A place, or undefined when every one is taken. */
  tryTake(): (() => void) | undefined {
    if (this.taken >= this.ceiling) return undefined;
    this.taken += 1;
    return this.giveBack(false);
  }

  /** A place, once there is one for those who wait: in the order asked. */
  async take(): Promise<() => void> {
    if (this.waiting.length === 0 && this.roomForWaiters()) {
      this.taken += 1;
      this.takenByWaiters += 1;
    } else {
      // Counted for it by `wake`, before it is woken.
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
      });
    }
    return this.giveBack(true);
  }

  private roomForWaiters(): boolean {
    return (
      this.taken < this.ceiling &&
      this.takenByWaiters < Math.max(1, this.ceiling - 1)
    );
  }

  /** Gives the place back once, and lets in who waits, if there is room. */
  private giveBack(waited: boolean): () => void {
    let given = false;
    return () => {
      if (given) return;
      given = true;
      this.taken -= 1;
      if (waited) this.takenByWaiters -= 1;
      this.wake();
    };
  }

  private wake(): void {
    while (this.waiting.length > 0 && this.roomForWaiters()) {
      this.taken += 1;
      this.takenByWaiters += 1;
      this.waiting.shift()?.();
    }
  }
}

export const READ_PLACES = new ReadPlaces(ceilingOf("import.reads_at_once"));

/** A place for a first pass, which a person waits for: now, or refused. */
function placeNow(): () => void {
  const place = READ_PLACES.tryTake();
  if (!place) throw new AppError("imports_busy");
  return place;
}

/** What the reader may let an archive inflate to: what it may declare. */
function inflationOf(zip: ZipLimits): Inflation {
  return { entryBytes: zip.maxEntryBytes, totalBytes: zip.maxTotalBytes };
}

/** What the reader is asked to do. */
export type ReaderTask =
  | {
      mode: "scan";
      format: ImportFormat;
      path: string;
      maxRows: number;
      names: FileNames;
      inflated: Inflation;
      choice: ReadChoice;
    }
  | {
      mode: "workbook";
      path: string;
      maxRows: number;
      blank: string;
      inflated: Inflation;
    }
  | {
      mode: "read";
      shape: SheetShape;
      path: string;
      size: number;
      maxRows: number;
      inflated: Inflation;
    };

const FORMATS = new Set<string>(IMPORT_FORMATS);
/** A cell arrives held to one character past the most a field keeps. */
const MAX_CELL = IMPORT_LIMITS.maxCell + 1;

/** A value the reader may send: JSON, and `undefined`, which its rows hold. */
function plainReply(value: unknown, depth: number): boolean {
  if (depth > 12) return false;
  if (value === undefined || value === null || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.length <= 2_000_000;
  if (Array.isArray(value)) {
    return (
      value.length <= 100_000 &&
      value.every((item) => plainReply(item, depth + 1))
    );
  }
  if (typeof value !== "object") return false;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= 200 &&
    entries.every(([, item]) => plainReply(item, depth + 1))
  );
}

function whole(value: unknown, max: number): number | undefined {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= max
    ? value
    : undefined;
}

function texts(
  value: unknown,
  max: number,
  longest = MAX_CELL,
): string[] | undefined {
  if (!Array.isArray(value) || value.length > max) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length > longest) return undefined;
    out.push(item);
  }
  return out;
}

/** The shape, rebuilt from the fields it keeps. Anything else is dropped. */
function cleanShape(value: unknown): SheetShape | undefined {
  if (!plainReply(value, 0) || value === null || typeof value !== "object") {
    return undefined;
  }
  const shape = value as Record<string, unknown>;
  const headers = texts(shape.headers, 500);
  const headerLine = whole(shape.headerLine, 1_000_000);
  const total = whole(shape.total, 1_000_000_000);
  if (
    typeof shape.format !== "string" ||
    !FORMATS.has(shape.format) ||
    !headers ||
    headerLine === undefined ||
    total === undefined
  ) {
    return undefined;
  }
  const built: SheetShape = {
    format: shape.format as ImportFormat,
    headers,
    headerLine,
    total,
  };
  if (shape.delimiter !== undefined) {
    if (
      shape.delimiter !== "," &&
      shape.delimiter !== ";" &&
      shape.delimiter !== "\t"
    ) {
      return undefined;
    }
    built.delimiter = shape.delimiter;
  }
  if (shape.sheet !== undefined) {
    const sheet = whole(shape.sheet, 10_000);
    if (sheet === undefined) return undefined;
    built.sheet = sheet;
  }
  if (shape.encoding !== undefined) {
    const encoding = encodingOf(shape.encoding);
    if (encoding === undefined || encoding === "utf-8") return undefined;
    built.encoding = encoding;
  }
  if (shape.until !== undefined) {
    if (typeof shape.until !== "string" || !isIsoDate(shape.until)) {
      return undefined;
    }
    built.until = shape.until;
  }
  return built;
}

/** The encoding a reader names, when it is one a file is read in. */
function encodingOf(value: unknown): ImportPreview["encoding"] | undefined {
  return TEXT_ENCODINGS.find((encoding) => encoding === value);
}

function counts(value: unknown): number[] | undefined {
  const list = Array.isArray(value) ? value : undefined;
  if (!list || list.length > 500) return undefined;
  const out: number[] = [];
  for (const item of list) {
    const count = whole(item, 1_000_000_000);
    if (count === undefined) return undefined;
    out.push(count);
  }
  return out;
}

/** The values that kept a column from a type; null when they are not that. */
function strayOf(value: unknown): StrayValues | undefined | null {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") return null;
  const { fieldType, count, of, first } = value as Record<string, unknown>;
  const misses = whole(count, 1_000_000_000);
  const seen = whole(of, 1_000_000_000);
  if (
    (fieldType !== "number" &&
      fieldType !== "date" &&
      fieldType !== "datetime") ||
    misses === undefined ||
    seen === undefined ||
    typeof first !== "string" ||
    first.length > 200
  ) {
    return null;
  }
  return { fieldType, count: misses, of: seen, first };
}

/** What a calendar's preview says of it; null when it is not that. */
function calendarOf(value: unknown): ImportPreview["calendar"] | null {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") return null;
  const { until, tasks } = value as Record<string, unknown>;
  const left = whole(tasks, 1_000_000_000);
  return typeof until === "string" && isIsoDate(until) && left !== undefined
    ? { until, tasks: left }
    : null;
}

/** The sample, rebuilt. A text, a number, or a key the answer does not have is none. */
function previewOf(value: unknown): ImportPreview | undefined {
  if (
    !plainReply(value, 0) ||
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const headers = texts(raw.headers, 500);
  const total = whole(raw.total, 1_000_000_000);
  const sampleRaw = Array.isArray(raw.sample) ? raw.sample : undefined;
  const sample: string[][] = [];
  if (!headers || total === undefined || !sampleRaw || sampleRaw.length > 50) {
    return undefined;
  }
  for (const row of sampleRaw) {
    const cells = texts(row, 500);
    if (!cells) return undefined;
    sample.push(cells);
  }
  const inferred: InferredField[] = [];
  if (raw.inferred !== undefined) {
    if (!Array.isArray(raw.inferred) || raw.inferred.length > 500) {
      return undefined;
    }
    for (const item of raw.inferred) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return undefined;
      }
      const field = item as { fieldType?: unknown };
      const named = field.fieldType;
      if (
        typeof named !== "string" ||
        !isFieldType(named) ||
        !isWritableType(named)
      ) {
        return undefined;
      }
      const stray = strayOf((item as { stray?: unknown }).stray);
      if (stray === null) return undefined;
      inferred.push({ fieldType: named, ...(stray ? { stray } : {}) });
    }
  }
  const encoding =
    raw.encoding === undefined ? "utf-8" : encodingOf(raw.encoding);
  const ambiguousNumbers = whole(raw.ambiguousNumbers ?? 0, 1_000_000_000);
  const ambiguousPoints = whole(raw.ambiguousPoints ?? 0, 1_000_000_000);
  const ambiguousDates = whole(raw.ambiguousDates ?? 0, 1_000_000_000);
  const emptyFormulas = whole(raw.emptyFormulas ?? 0, 1_000_000_000);
  const bare = whole(raw.bare ?? 0, 1_000_000_000);
  const longest = counts(raw.longest ?? []);
  const guarded = counts(raw.guarded ?? []);
  // A workbook's worksheets; any other file has none.
  const sheets = raw.sheets === undefined ? [] : texts(raw.sheets, 10_000);
  const sheet = raw.sheet === undefined ? "" : raw.sheet;
  const calendar = calendarOf(raw.calendar);
  if (
    !sheets ||
    calendar === null ||
    typeof sheet !== "string" ||
    encoding === undefined ||
    ambiguousNumbers === undefined ||
    ambiguousPoints === undefined ||
    ambiguousDates === undefined ||
    emptyFormulas === undefined ||
    bare === undefined ||
    !longest ||
    !guarded
  ) {
    return undefined;
  }
  return {
    headers,
    sample,
    total,
    inferred,
    ambiguousNumbers,
    ambiguousPoints,
    ambiguousDates,
    longest,
    encoding,
    guarded,
    bare,
    emptyFormulas,
    ...(sheets.length > 0 ? { sheet, sheets } : {}),
    ...(calendar ? { calendar } : {}),
  };
}

function listsOf(value: unknown): Record<number, string[]> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const out: Record<number, string[]> = {};
  for (const [key, item] of Object.entries(value)) {
    const index = whole(Number(key), 500);
    // A list's items are not clipped as a cell is: the bounds `plainReply`
    // already held the whole row to are theirs.
    const cells = texts(item, Infinity, Infinity);
    if (index === undefined || !cells || String(index) !== key)
      return undefined;
    out[index] = cells;
  }
  return out;
}

function sheetRow(value: unknown): SheetRow | undefined {
  if (!plainReply(value, 0) || value === null || typeof value !== "object") {
    return undefined;
  }
  const row = value as Record<string, unknown>;
  const line = whole(row.line, 1_000_000_000);
  const cells = texts(row.cells, 500);
  if (line === undefined || !cells) return undefined;
  const built: SheetRow = { line, cells };
  if (row.emptyFormulas !== undefined) {
    const count = whole(row.emptyFormulas, 1_000_000_000);
    if (count === undefined) return undefined;
    built.emptyFormulas = count;
  }
  if (row.unreadable !== undefined) {
    const columns = counts(row.unreadable);
    if (!columns) return undefined;
    built.unreadable = columns;
  }
  if (row.why !== undefined) {
    const why = EVENT_REFUSALS.find((code) => code === row.why);
    if (!why) return undefined;
    built.why = why;
  }
  if (row.lists !== undefined) {
    const lists = listsOf(row.lists);
    if (!lists) return undefined;
    built.lists = lists;
  }
  return built;
}

function workbookSheet(value: unknown): WorkbookSheet | undefined {
  if (!plainReply(value, 0) || value === null || typeof value !== "object") {
    return undefined;
  }
  const sheet = value as Record<string, unknown>;
  const index = whole(sheet.sheet, 10_000);
  const formulas = whole(sheet.formulas, 1_000_000_000);
  const emptyFormulas = whole(sheet.emptyFormulas, 1_000_000_000);
  const shape = cleanShape(sheet.shape);
  const preview = previewOf(sheet.preview);
  if (
    index === undefined ||
    typeof sheet.name !== "string" ||
    sheet.name.length > 200 ||
    typeof sheet.hidden !== "boolean" ||
    formulas === undefined ||
    emptyFormulas === undefined ||
    !shape ||
    !preview
  ) {
    return undefined;
  }
  return {
    sheet: index,
    name: sheet.name,
    hidden: sheet.hidden,
    formulas,
    emptyFormulas,
    shape,
    preview,
  };
}

/**
 * A reply from the reader, or none when it is not one: the process is
 * confined, and what it sends is read as data before anything is kept.
 */
export function readerReply(raw: unknown): ReaderReply | undefined {
  if (!plainReply(raw, 0) || raw === null || typeof raw !== "object") {
    return undefined;
  }
  const kind = (raw as { kind?: unknown }).kind;
  if (kind === "ready" || kind === "done") return { kind };
  if (kind === "error") {
    const { code, detail } = raw as { code?: unknown; detail?: unknown };
    if (!isFileRefusal(code)) return undefined;
    // A line or a limit, never a word of the file's: a number, or nothing.
    return typeof detail === "string" && /^\d{1,9}$/.test(detail)
      ? { kind, code, detail }
      : { kind, code };
  }
  if (kind === "scan") {
    const reply = raw as { shape?: unknown; preview?: unknown };
    const shape = cleanShape(reply.shape);
    const preview = previewOf(reply.preview);
    return shape && preview ? { kind, shape, preview } : undefined;
  }
  if (kind === "workbook") {
    const sheets = (raw as { sheets?: unknown }).sheets;
    if (!Array.isArray(sheets)) return undefined;
    const built: WorkbookSheet[] = [];
    for (const sheet of sheets) {
      const one = workbookSheet(sheet);
      if (!one) return undefined;
      built.push(one);
    }
    return { kind, sheets: built };
  }
  if (kind === "batch") {
    const rows = (raw as { rows?: unknown }).rows;
    if (!Array.isArray(rows)) return undefined;
    const built: SheetRow[] = [];
    for (const row of rows) {
      const one = sheetRow(row);
      if (!one) return undefined;
      built.push(one);
    }
    return { kind, rows: built };
  }
  return undefined;
}

/** What it answers. Only the refusals a person can act on cross over. */
export type ReaderReply =
  | { kind: "ready" }
  | { kind: "scan"; shape: SheetShape; preview: ImportPreview }
  | { kind: "workbook"; sheets: WorkbookSheet[] }
  | { kind: "batch"; rows: SheetRow[] }
  | { kind: "done" }
  | { kind: "error"; code: FileRefusal; detail?: string | undefined };

/** From sources (tsx, Vitest) the reader is TypeScript; in the bundle, not. */
function readerEntry(): string {
  const beside = import.meta.url.endsWith(".ts")
    ? "./import-reader.ts"
    : "./import-reader.js";
  return fileURLToPath(new URL(beside, import.meta.url));
}

/**
 * How the reader of `path` is started: confined to its own code, that file
 * and `folder` (`confinedArgs`). From sources it is compiled as it loads,
 * which takes a process and a cache of its own: only its heap is held.
 */
export function readerArgs(input: {
  entry: string;
  path: string;
  folder: string;
  heapMb: number;
}): string[] {
  const { entry, path, folder, heapMb } = input;
  return entry.endsWith(".ts")
    ? ["--import", "tsx", `--max-old-space-size=${String(heapMb)}`]
    : confinedArgs({
        entry,
        sample: "exceljs",
        heapMb,
        reads: [path],
        writes: [folder],
      });
}

/**
 * A process for one task, with a capped heap, and its replies in the order
 * they come. A reply waited for longer than `timeMs`, a crash, or an exit
 * ends it with `invalid_import`.
 */
class FileReader {
  private readonly child: ChildProcess;
  /** Once the process is there no more, or never was. */
  private readonly gone: Promise<void>;
  private readonly replies: ReaderReply[] = [];
  private failure: unknown;
  private waiting: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  /** Where its parser spills a sheet: a process killed cleans nothing. */
  private readonly folder: string;

  constructor(task: ReaderTask, { heapMb, entry }: ParseLimits) {
    const code = entry ?? readerEntry();
    this.folder = mkdtempSync(folderPrefix("parse"));
    const child = fork(code, [], {
      execArgv: readerArgs({
        entry: code,
        path: task.path,
        folder: this.folder,
        heapMb,
      }),
      // Nothing of the instance: no address, no key.
      env: { TMPDIR: this.folder, TMP: this.folder, TEMP: this.folder },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      // Rows hold what JSON would lose: `undefined`, sparse arrays.
      serialization: "advanced",
    });
    this.child = child;
    child.on("message", (raw) => {
      if (this.failure !== undefined) return;
      const reply = readerReply(raw);
      if (!reply) {
        this.fail(new AppError("invalid_import"));
        return;
      }
      if (reply.kind === "ready") {
        this.tell(task);
        return;
      }
      this.replies.push(reply);
      this.wake();
    });
    this.gone = new Promise((resolve) => {
      // Out of memory, or a crash inside the parser.
      child.once("exit", (status, signal) => {
        resolve();
        const cause = new Error(
          `The reader ended: ${signal ?? String(status)}`,
        );
        this.fail(new AppError("invalid_import", { cause }));
      });
      child.on("error", (cause) => {
        // A process that never started says so here, and never exits.
        if (child.pid === undefined) resolve();
        this.fail(new AppError("invalid_import", { cause }));
      });
    });
  }

  /** The next reply, within `timeMs` of asking for it. */
  async next(timeMs: number): Promise<ReaderReply> {
    if (this.replies.length === 0 && this.failure === undefined) {
      this.timer = setTimeout(() => {
        this.fail(new AppError("invalid_import"));
      }, timeMs);
      await new Promise<void>((resolve) => {
        this.waiting = resolve;
      });
    }
    const reply = this.replies.shift();
    if (reply) return reply;
    throw this.failure;
  }

  /** Lets the reader read its next batch. */
  more(): void {
    this.tell("next");
  }

  /** Ends the process, which has no say in it, and removes its folder. */
  async stop(): Promise<void> {
    clearTimeout(this.timer);
    this.child.kill("SIGKILL");
    await this.gone;
    await rm(this.folder, { recursive: true, force: true });
  }

  private tell(message: ReaderTask | "next"): void {
    // Told to a process that has just ended, it is its end that counts.
    this.child.send(message, () => undefined);
  }

  private fail(error: unknown): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    this.replies.length = 0;
    this.wake();
  }

  private wake(): void {
    clearTimeout(this.timer);
    const resolve = this.waiting;
    this.waiting = undefined;
    resolve?.();
  }
}

function refused(reply: ReaderReply): never {
  if (reply.kind !== "error") throw new AppError("invalid_import");
  throw new AppError(reply.code, reply.detail);
}

/**
 * The first pass over an uploaded file, in a process of its own: its
 * columns, how many rows it holds, and a sample. A spreadsheet's zip directory is
 * checked first, before anything is inflated.
 */
export async function scanImportFileIsolated(
  format: ImportFormat,
  path: string,
  maxRows: number,
  names: FileNames,
  limits?: ParseLimits,
  choice: ReadChoice = {},
): Promise<{ shape: SheetShape; preview: ImportPreview }> {
  const held = { ...PARSE_LIMITS, timeMs: PARSE_LIMITS.scanMs, ...limits };
  const { timeMs, zip } = held;
  const place = placeNow();
  try {
    if (format === "xlsx") await assertZipFileWithinLimits(path, zip);
    const reader = new FileReader(
      {
        mode: "scan",
        format,
        path,
        maxRows,
        names: { field: names.field, event: names.event },
        inflated: inflationOf(zip),
        choice,
      },
      held,
    );
    try {
      const reply = await reader.next(timeMs);
      if (reply.kind !== "scan") refused(reply);
      return { shape: reply.shape, preview: reply.preview };
    } finally {
      await reader.stop();
    }
  } finally {
    place();
  }
}

/**
 * The first pass over an uploaded workbook, in a process of its own:
 * each of its worksheets that holds a header (ADR 0078). Its zip directory is
 * checked first, before anything is inflated.
 */
export async function scanWorkbookIsolated(
  path: string,
  maxRows: number,
  blank: string,
  limits?: ParseLimits,
): Promise<WorkbookSheet[]> {
  const held = { ...PARSE_LIMITS, timeMs: PARSE_LIMITS.scanMs, ...limits };
  const { timeMs, zip } = held;
  const place = placeNow();
  try {
    await assertZipFileWithinLimits(path, zip);
    const reader = new FileReader(
      { mode: "workbook", path, maxRows, blank, inflated: inflationOf(zip) },
      held,
    );
    try {
      const reply = await reader.next(timeMs);
      if (reply.kind !== "workbook") refused(reply);
      return reply.sheets;
    } finally {
      await reader.stop();
    }
  } finally {
    place();
  }
}

/**
 * The file's rows, `size` at a time, read in a process of its own as the
 * first pass found them. The reader reads the next batch while the caller
 * writes this one, and never more.
 */
export async function* readImportFileIsolated(
  shape: SheetShape,
  path: string,
  size: number,
  maxRows: number,
  limits?: ParseLimits,
): AsyncGenerator<SheetRow[]> {
  const held = { ...PARSE_LIMITS, timeMs: PARSE_LIMITS.batchMs, ...limits };
  const { timeMs, zip } = held;
  const place = await READ_PLACES.take();
  try {
    if (shape.format === "xlsx") await assertZipFileWithinLimits(path, zip);
    const reader = new FileReader(
      { mode: "read", shape, path, size, maxRows, inflated: inflationOf(zip) },
      held,
    );
    try {
      for (;;) {
        const reply = await reader.next(timeMs);
        if (reply.kind === "done") return;
        if (reply.kind !== "batch") refused(reply);
        reader.more();
        yield reply.rows;
      }
    } finally {
      await reader.stop();
    }
  } finally {
    place();
  }
}
