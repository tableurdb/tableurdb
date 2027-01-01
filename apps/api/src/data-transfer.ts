import { declaredRoute } from "./access/routes.js";
import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  cutTo,
  AppError,
  type Binding,
  cellText,
  type ColumnConfig,
  listText,
  type EngineColumn,
  type ErrorCode,
  EXPORT_FORMATS,
  type ExportFormat,
  exportJobInputSchema,
  MAX_SNAPSHOT_ARCHIVE_BYTES,
  linkedFromSchema,
  rowsBehindSchema,
  pageSettingsSchema,
  describeColumns,
  fieldsHolding,
  fieldZone,
  type FilterKind,
  type ImportFormat,
  keysIn,
  roleFor,
  snapshotSummary,
  toCsv,
  toCsvRows,
  takingOut,
  trimEndRun,
  ownValue,
  publicError,
  repeatedWallText,
  wallMillis,
  zonedWallText,
} from "@tableurdb/core";
import { granted, holds } from "./access/declaration.js";
import type { Database } from "@tableurdb/db";
import ExcelJS from "exceljs";
import type { MultipartFile } from "@fastify/multipart";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Bus } from "./realtime/bus.js";
import { z } from "zod";
import {
  cleanFilename,
  sentName,
  contentDisposition,
  filenameOf,
  denyBusy,
  enrichAttachments,
} from "./attachments.js";
import {
  cutIdleUpload,
  sentFile,
  uploadRefusal,
  type UploadSlots,
} from "./upload-slots.js";
import { requestActor } from "./auth/access.js";
import { SESSION_COOKIE } from "./auth/session.js";
import { MAX_COPY_ROWS, readAll } from "./data/data-ops.js";
import type { TableRow } from "./data/engine.js";
import {
  copyStagedImport,
  loadStagedImport,
  reshapeStagedImport,
  stageImport,
} from "./data/import-staging.js";
import { addNamesOf } from "./data/people-named.js";
import { readPage, type RowRecord } from "./data/rows.js";
import { keptReading, viewReading } from "./data/view-read.js";
import {
  detectImportFormat,
  IMPORT_LIMITS,
  isFileRefusal,
  maxImportBytes,
  type ReadChoice,
} from "./import-file.js";
import { type LinkReach, readLink } from "./import-link.js";
import {
  scanImportFileIsolated,
  scanWorkbookIsolated,
} from "./import-isolated.js";
import { stageWorkbook } from "./data/workbook-import.js";
import { madeNamesFor, readGateSettings } from "./settings.js";
import { stageSnapshotFile } from "./data/snapshot-stage.js";
import { localFolder } from "./files/local-folder.js";
import { openWrittenFile } from "./files/written-file.js";
import { jobFileReadableBy, loadOwnJob } from "./jobs.js";
import { readerEngine } from "./data/acl.js";
import { recordExport } from "./data/export-audit.js";
import type { FileStore } from "./files/index.js";
import {
  answerOnceFreed,
  errorBody,
  publicErrorBody,
  logFault,
} from "./http.js";
import { budgetFor } from "./read-budget.js";
import { onceGone } from "./response-gone.js";
import { importCeiling, type RowsFixed } from "./row-ceilings.js";
import {
  hasSerial,
  type WrittenNumbers,
  writtenNumbers,
} from "./workbook-format.js";
import { openTable } from "./access/open-table.js";

type Deps = {
  db: Database;
  bus: Bus;
  files: FileStore;
  /** Uploads read at once, shared with attachments. */
  uploads: UploadSlots;
  /** The rows of a file the environment fixes: they win when set (ADR 0083). */
  rowsFixed?: RowsFixed;
  /** How a file read from a link reaches its host: tests pin their own. */
  linkReach?: LinkReach;
};

/** What reading a link may answer a person, by the status it is sent with. */
const LINK_REFUSALS: Partial<Record<ErrorCode, 400 | 413>> = {
  download_address_refused: 400,
  download_unreadable: 400,
  download_is_a_page: 400,
  invalid_import: 400,
  import_old_excel: 400,
  download_too_large: 413,
};

type Actor = NonNullable<Awaited<ReturnType<typeof requestActor>>>;

const DATE_TYPES = new Set(["date"]);
const DATETIME_TYPES = new Set([
  "datetime",
  "created_time",
  "last_modified_time",
]);
const EXCEL_CELL = 32_767;
/** The rows a sheet holds under its header: 2^20 in all. */
const XLSX_ROWS = 1_048_575;

/**
 * How many rows an export may hold, and what it answers past them: the
 * instance's ceiling, and for a spreadsheet no more than one sheet holds.
 * A sheet's rows past that are a file no spreadsheet opens.
 */
export function exportRowCeiling(
  format: ExportFormat,
  maxRows: number,
): { max: number; over: "export_too_large" | "export_xlsx_rows" } {
  if (format === "xlsx" && maxRows > XLSX_ROWS) {
    return { max: XLSX_ROWS, over: "export_xlsx_rows" };
  }
  return { max: maxRows, over: "export_too_large" };
}

const MIME: Record<ExportFormat, string> = {
  csv: "text/csv; charset=utf-8",
  json: "application/json; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

/** Who calls: as `actorOf` in `attachments.ts`, a refusal answered as such. */
function actorOf(db: Database, request: FastifyRequest): Promise<Actor | null> {
  return requestActor(db, request.headers, request.cookies[SESSION_COOKIE]);
}

/** A token kept to reading or to some bases makes no base, so stages no file for one. */
function keptFromNewBases(actor: Actor): boolean {
  return Boolean(actor.scope?.readOnly || actor.scope?.baseIds);
}

/** An upload that could not be read: noted in the log, and refused. */
function refuseUpload(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  what: "import" | "workbook" | "snapshot",
) {
  const status = uploadRefusal(error);
  if (status === 500) logFault(request, error, `${what} upload failed`);
  else request.log.warn({ err: error }, `${what} upload refused`);
  if (what !== "snapshot") return deny(reply, status);
  return deny(
    reply,
    status,
    status === 413
      ? "too_large_snapshot"
      : status === 400
        ? "invalid_snapshot"
        : undefined,
  );
}

function deny(reply: FastifyReply, status: number, code?: ErrorCode) {
  return reply.code(status).send(publicErrorBody(status, code));
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

/** A field as an export writes it, `people` when that is who it holds. */
type ExportedColumn = EngineColumn & {
  people?: boolean;
  /** What its values are, a computed field's included. */
  kind?: FilterKind;
  /** The format of the durations a lookup or a rollup brings. */
  duration?: string;
  /** The format of the numbers a lookup or a rollup brings: its target's. */
  numberFormat?: ColumnConfig["number"];
  /** The format of the dates a lookup or a rollup brings: its zone's. */
  dateFormat?: ColumnConfig["date"];
};

/**
 * A cell as exported: people by name, links and attachments by label,
 * other arrays as lists. JSON keeps lists; CSV and XLSX write them as one
 * text (`listText`), which an import reads back item by item.
 */
export function exportValue(
  column: ExportedColumn,
  value: unknown,
  people: ReadonlyMap<string, string>,
): string | number | boolean | string[] | null {
  if (value === null || value === undefined) return null;
  if (column.people) {
    return keysIn(value).map((id) => people.get(id) ?? id);
  }
  if (Array.isArray(value)) {
    return value.map((item) => cellText([item]));
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return cellText(value);
}

/**
 * What a workbook's XML cannot hold, and an underscore that would read as
 * the escape of one: both written as the format escapes them (`_x0001_`).
 */
const XML_UNSAFE = /_(?=x[0-9A-Fa-f]{4}_)|[\p{Cc}\uFFFE\uFFFF]/gu;

function excelEscaped(text: string): string {
  return text.replace(XML_UNSAFE, (char) => {
    const code = char.charCodeAt(0);
    if (char === "\t" || char === "\n" || (code > 0x7f && code < 0xa0)) {
      return char;
    }
    return `_x${code.toString(16).toUpperCase().padStart(4, "0")}_`;
  });
}

/**
 * A text as a cell holds it, cut at the cell's limit, never inside an escape:
 * `onCut` is then called.
 */
function excelString(text: string, onCut: () => void): string {
  const escaped = excelEscaped(text);
  if (escaped.length <= EXCEL_CELL) return escaped;
  onCut();
  const cut = cutTo(escaped, EXCEL_CELL);
  const open = cut.lastIndexOf("_x");
  return open > EXCEL_CELL - 7 ? cut.slice(0, open) : cut;
}

/** Whether an instant says more than the milliseconds a date cell keeps. */
function isFinerThanMillis(value: string): boolean {
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? "";
  return /[1-9]/.test(fraction.slice(3));
}

/** The digits a spreadsheet keeps of a number. */
const EXCEL_DIGITS = 15;

/**
 * A number's text as the number a spreadsheet adds up, when it holds it to
 * the last digit: a long identifier stays the text it is.
 */
function excelNumber(text: string): number | undefined {
  const written = /^[+-]?(\d+)(?:\.(\d+))?(?:e[+-]?\d+)?$/i.exec(text);
  if (!written) return undefined;
  const digits = trimEndRun(
    `${written[1]}${written[2] ?? ""}`.replace(/^0+/, ""),
    "0",
  );
  const number = Number(text);
  return digits.length <= EXCEL_DIGITS &&
    Number.isFinite(number) &&
    (number !== 0 || digits === "")
    ? number
    : undefined;
}

/** The fields a number is worked out for: its last digits are no one's. */
const WORKED_OUT = new Set(["formula", "rollup"]);

/**
 * The number a cell holds of a field's, nothing when it keeps the text. A
 * mean comes with more digits than a sheet keeps, and is rounded as it would
 * round it; a whole number never is.
 */
function heldNumber(
  column: ExportedColumn,
  value: ReturnType<typeof exportValue>,
): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || column.kind !== "number") return undefined;
  const rounds =
    WORKED_OUT.has(column.fieldType) && /^-?\d{1,15}\.\d+$/.test(value);
  return excelNumber(value) ?? (rounds ? Number(value) : undefined);
}

/** What the product stamps on a row: the moment, not a value someone keeps. */
const STAMPED = new Set(["created_time", "last_modified_time"]);

function isDayColumn(column: ExportedColumn): boolean {
  return DATE_TYPES.has(column.fieldType) || column.kind === "date";
}

function isInstantColumn(column: ExportedColumn): boolean {
  return DATETIME_TYPES.has(column.fieldType) || column.kind === "datetime";
}

function excelValue(
  column: ExportedColumn,
  value: ReturnType<typeof exportValue>,
  timeZone: string | undefined,
  numbers: WrittenNumbers | undefined,
  onCut: () => void,
): string | number | boolean | Date | null {
  if (value === null) return null;
  if (Array.isArray(value)) {
    const item = numbers?.item;
    return excelString(listText(item ? value.map(item) : value), onCut);
  }
  if (typeof value === "string") {
    if (isDayColumn(column) && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const day = new Date(`${value}T00:00:00Z`);
      return hasSerial(day.getTime()) ? day : value;
    }
    if (
      isInstantColumn(column) &&
      (STAMPED.has(column.fieldType) || !isFinerThanMillis(value))
    ) {
      const time = Date.parse(value);
      // A sheet's cells have no zone: they hold what the grid shows, and
      // its offset too where the same time had come before, or where no
      // cell counts that day.
      if (Number.isFinite(time)) {
        const zone = fieldZone(
          column.dateFormat && !column.config.date
            ? { ...column.config, date: column.dateFormat }
            : column.config,
          timeZone ? { timeZone } : {},
        );
        const wall = wallMillis(time, zone);
        if (!hasSerial(wall)) return zonedWallText(time, zone);
        return repeatedWallText(time, zone) ?? new Date(wall);
      }
    }
  }
  const number = heldNumber(column, value);
  if (number !== undefined) return numbers ? numbers.cell(number) : number;
  return typeof value === "string" ? excelString(value, onCut) : value;
}

/**
 * Worksheet names allow 31 characters, none of `[]:*?/\`, no apostrophe at
 * either end, and not "History", which spreadsheet programs keep: a file
 * that names a sheet so is opened as a damaged one.
 */
export function sheetName(name: string): string {
  let allowed = name.replace(/[[\]:*?/\\]/g, " ").trim();
  while (allowed.startsWith("'")) allowed = allowed.slice(1).trimStart();
  allowed = cutTo(allowed, 31).trimEnd();
  while (allowed.endsWith("'")) allowed = allowed.slice(0, -1).trimEnd();
  if (/^history$/i.test(allowed)) return `${allowed} 1`;
  return allowed || "Export";
}

/** What writes an export to its file, one page of rows after another. */
type ExportWriter = {
  /** Writes the next rows, in order. */
  add(rows: readonly RowRecord[]): Promise<void>;
  /** Ends the file, and says its size in bytes and the texts it cut. */
  finish(): Promise<{ size: number; cut: number }>;
  /** Stops writing after a failure; the caller removes the file. */
  abandon(): void;
};

/**
 * Writes an export to `path` as its rows come: CSV and JSON as text, an
 * XLSX workbook through the writer that streams, its times as they show in
 * `timeZone` where their field names no zone. No page is kept once written.
 */
export function exportWriter(
  format: ExportFormat,
  path: string,
  tableName: string,
  columns: readonly ExportedColumn[],
  people: ReadonlyMap<string, string>,
  timeZone?: string,
): ExportWriter {
  const valuesOf = (row: RowRecord) =>
    columns.map((column) =>
      exportValue(column, ownValue(row, column.name), people),
    );
  if (format === "xlsx") {
    // The workbook writes to a file of ours: one it opened itself could
    // fail where nothing listens, between two pages.
    const file = openWrittenFile(path);
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: file.stream,
      useStyles: true,
      useSharedStrings: false,
    });
    workbook.creator = "TableurDB";
    const sheet = workbook.addWorksheet(sheetName(tableName), {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    const numbers = columns.map((column) => writtenNumbers(column));
    const numFmts = columns.map((column, at) => {
      if (isDayColumn(column)) return "yyyy-mm-dd";
      if (isInstantColumn(column)) return "yyyy-mm-dd hh:mm";
      return numbers[at]?.format;
    });
    sheet.columns = columns.map((column, at) => ({
      header: excelEscaped(column.label),
      key: column.name,
      width: Math.min(60, Math.max(10, column.label.length + 2)),
      style: numFmts[at] ? { numFmt: numFmts[at] } : {},
    }));
    sheet.getRow(1).font = { bold: true };
    let cut = 0;
    const onCut = () => {
      cut += 1;
    };
    return {
      async add(rows) {
        // A file that failed since the last page fails this one.
        await file.within(Promise.resolve());
        for (const row of rows) {
          const cells = valuesOf(row);
          const line = sheet.addRow(
            columns.map((column, at) =>
              excelValue(
                column,
                cells[at] ?? null,
                timeZone,
                numbers[at],
                onCut,
              ),
            ),
          );
          for (const [at, cell] of cells.entries()) {
            const column = columns[at];
            const number = column && heldNumber(column, cell);
            if (number === undefined) continue;
            const finer = numbers[at]?.finer?.(number);
            if (finer) line.getCell(at + 1).numFmt = finer;
          }
          line.commit();
        }
      },
      async finish() {
        sheet.commit();
        // The workbook waits for a file that ends; one that failed never does.
        await file.within(workbook.commit());
        return { size: (await stat(path)).size, cut };
      },
      abandon() {
        file.destroy();
      },
    };
  }
  const file = openWrittenFile(path);
  const headers = columns.map((column) => column.label);
  let written = 0;
  // The byte order mark lets spreadsheet programs read UTF-8.
  let opening: Promise<void> | undefined = file.write(
    format === "csv" ? `\uFEFF${toCsv(headers, [])}` : "[",
  );
  // Waited for by the first page, or the end: until then, not a failure.
  opening.catch(() => undefined);
  return {
    async add(rows) {
      await opening;
      opening = undefined;
      if (rows.length === 0) return;
      const values = rows.map(valuesOf);
      if (format === "csv") {
        await file.write(
          `\n${toCsvRows(
            headers,
            values.map((cells) =>
              Object.fromEntries(
                headers.map((header, at) => {
                  const cell = cells[at] ?? null;
                  return [header, Array.isArray(cell) ? listText(cell) : cell];
                }),
              ),
            ),
          )}`,
        );
      } else {
        const records = values.map((cells, index) => ({
          id: rows[index]?.id,
          ...Object.fromEntries(
            columns.map((column, at) => [column.label, cells[at] ?? null]),
          ),
        }));
        // As `JSON.stringify(all, null, 2)` would lay it out, one record
        // after another.
        await file.write(
          records
            .map(
              (record, index) =>
                `${written + index === 0 ? "\n" : ",\n"}${JSON.stringify(
                  record,
                  null,
                  2,
                )
                  // Line by line: a pattern's `^` would also stop after
                  // U+2028 and U+2029, inside a value.
                  .split("\n")
                  .map((line) => `  ${line}`)
                  .join("\n")}`,
            )
            .join(""),
        );
      }
      written += rows.length;
    },
    async finish() {
      await opening;
      if (format === "json") await file.write(written === 0 ? "]" : "\n]");
      await file.end();
      return { size: (await stat(path)).size, cut: 0 };
    },
    abandon() {
      file.destroy();
    },
  };
}

const exportParams = z.object({ tableId: z.uuid() });
const jobFileParams = z.object({ jobId: z.uuid() });

/** Table export or base snapshot file metadata on a finished job. */
const jobFileResultSchema = z.object({
  format: z.enum([...EXPORT_FORMATS, "json", "zip"] as const),
  filename: z.string().min(1).max(255),
});
/** An import's job tells its rows: its file is always this one. */
const REFUSED_LINES = { format: "json", filename: "refused-lines.json" };
/**
 * The direct download's query: the page's own settings come as JSON, and what
 * its rows are kept to, which a link's address cannot spell flat.
 */
const fromJson = (parameter: string) =>
  z
    .string()
    .max(16_384)
    .transform((text, check) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        check.addIssue({ code: "custom", message: parameter });
        return z.NEVER;
      }
    });
export const exportQuery = exportJobInputSchema.omit({ tableId: true }).extend({
  // The files its rows hold are packed by a job.
  format: z.enum(EXPORT_FORMATS).default("csv"),
  settings: fromJson("settings").pipe(pageSettingsSchema).optional(),
  linkedFrom: fromJson("linkedFrom").pipe(linkedFromSchema).optional(),
  behind: fromJson("behind").pipe(rowsBehindSchema).optional(),
});

export const EXPORT_MIME = MIME;

/**
 * Writes a table, or one of its views, with the reader's rights, to a
 * local file, page by page as the rows are read. Shared by the direct
 * download and the export job, which reports its progress. A view with
 * more rows than `maxRows` is refused before anything is written.
 */
export async function exportTable(
  deps: { db: Database },
  actor: { userId: string; bindings: readonly Binding[] },
  table: TableRow,
  query: z.infer<typeof exportQuery>,
  options: {
    path: string;
    maxRows: number;
    onProgress?: (done: number, total: number | null) => Promise<void>;
  },
): Promise<{
  rows: number;
  size: number;
  /** Texts longer than a workbook's cell, when there are some. */
  cut?: number;
}> {
  const reader = {
    userId: actor.userId,
    bindings: takingOut(actor.bindings),
  };
  const { engine } = await readerEngine(deps.db, table.id, reader);
  const reading = await viewReading(deps.db, engine, actor.userId, query);
  const { columns, groupBy } = reading;
  const spec = await keptReading(deps.db, engine, reading.spec, query, reader);
  // Counted as it is read: a search looks in the fields the file holds.
  // Exactly, since the statistics of a table grown since its last analysis
  // say fewer rows than it holds; the read refuses past the ceiling still.
  const counted = await readPage(
    deps.db,
    engine,
    { ...spec, limit: 1, fields: columns.map((column) => column.name) },
    { total: true, countUpTo: Infinity },
  );
  const total = counted.total ?? 0;
  const ceiling = exportRowCeiling(query.format, options.maxRows);
  if (total > ceiling.max) throw new AppError(ceiling.over);
  await options.onProgress?.(0, total);
  // Named as the rows are read, page after page.
  const people = new Map<string, string>();
  const files = fieldsHolding(engine, "files");
  const held = fieldsHolding(engine, "people");
  const described = new Map(
    describeColumns(engine).map((column) => [column.name, column]),
  );
  const writer = exportWriter(
    query.format,
    options.path,
    table.name,
    columns.map((column) => {
      const { kind, duration, numberFormat, dateFormat } =
        described.get(column.name) ?? {};
      return {
        ...column,
        people: held.has(column.name),
        ...(kind ? { kind } : {}),
        ...(duration ? { duration } : {}),
        ...(numberFormat ? { numberFormat } : {}),
        ...(dateFormat ? { dateFormat } : {}),
      };
    }),
    people,
    query.timeZone,
  );
  let rows = 0;
  try {
    await readAll(
      deps.db,
      engine,
      columns.map((column) => column.name),
      async (page) => {
        await enrichAttachments(deps.db, files, page);
        await addNamesOf(deps.db, people, engine, page);
        await writer.add(page);
        rows += page.length;
        await options.onProgress?.(rows, total);
      },
      { ...spec, groupBy },
      ceiling.max,
      ceiling.over,
    );
    const { size, cut } = await writer.finish();
    return { rows, size, ...(cut > 0 ? { cut } : {}) };
  } catch (error) {
    writer.abandon();
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

const previewQuery = z.union([
  z.object({ tableId: z.uuid() }).strict(),
  z.object({ baseId: z.uuid() }).strict(),
]);

const linkBody = z.object({ url: z.string().min(1).max(2_000) }).strict();

/** A file already staged, and how a person says it is to be read. */
const againBody = z
  .object({
    importId: z.uuid(),
    sheet: z.string().min(1).max(200).optional(),
    noHeader: z.boolean().default(false),
  })
  .strict();

/**
 * Whether the actor may import into what the query names: rows into a
 * table need the right to import there; a new table needs it on the base,
 * with the right to shape its tables.
 */
async function mayImportInto(
  db: Database,
  actor: Actor,
  query: z.infer<typeof previewQuery>,
): Promise<boolean> {
  if ("tableId" in query) {
    const opened = await openTable(
      db,
      actor.bindings,
      query.tableId,
      "data.import",
    );
    return typeof opened !== "string";
  }
  const role = roleFor(actor.bindings, "base", query.baseId);
  return granted(role, "schema.manage") && granted(role, "data.import");
}

/** Answers why a file is not imported, with the line or the limit at fault. */
function denyFile(reply: FastifyReply, error: AppError) {
  return reply.code(400).send(errorBody(publicError(error)));
}

/** Answers a first pass that failed: what a person may be told, else 500. */
function denyPreview(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
) {
  if (error instanceof AppError) {
    if (isFileRefusal(error.code)) return denyFile(reply, error);
    if (error.code === "unknown_import") return deny(reply, 404, error.code);
    if (error.code === "imports_busy") return denyBusy(reply, "imports_busy");
  }
  logFault(request, error, "import preview failed");
  return deny(reply, 500);
}

/** One first pass over a file, in a worker, under the instance's ceilings. */
async function scanFor(
  deps: Deps,
  request: FastifyRequest,
  file: { format: ImportFormat; path: string },
  choice: ReadChoice = {},
) {
  return scanImportFileIsolated(
    file.format,
    file.path,
    await importCeiling(deps.db, deps.rowsFixed),
    await madeNamesFor(deps.db, request.headers["accept-language"]),
    undefined,
    choice,
  );
}

/**
 * Reads a file received for an import once, in a worker, for its columns,
 * its count and a sample, stages it as it came, and gives what answers the
 * preview.
 */
async function answerPreview(
  deps: Deps,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  file: { path: string; filename: string; size: number },
): Promise<() => FastifyReply> {
  if (file.size === 0) return () => deny(reply, 400, "import_file_empty");
  try {
    const format = detectImportFormat(file.filename);
    if (file.size > maxImportBytes(format)) return () => deny(reply, 413);
    const scanned = await scanFor(deps, request, { format, path: file.path });
    const importId = await stageImport(deps.db, deps.files, {
      userId,
      filename: file.filename,
      path: file.path,
      size: file.size,
      shape: scanned.shape,
    });
    return () =>
      reply.send({
        importId,
        filename: file.filename,
        format,
        ...scanned.preview,
      });
  } catch (error) {
    return () => denyPreview(request, reply, error);
  }
}

/** Why the actor may not make a base, or nothing when they may. */
async function newBaseRefusal(
  db: Database,
  actor: Actor,
): Promise<ErrorCode | undefined> {
  if (keptFromNewBases(actor)) return "access_denied";
  if (
    (await readGateSettings(db)).baseCreation === "admins" &&
    !holds(actor.user, "bases.create")
  ) {
    return "base_creation_restricted";
  }
  return undefined;
}

/**
 * Reads a workbook received for a new base once, in a worker, for each of
 * its worksheets, stages it as it came, and gives what answers its sheets.
 */
async function answerWorkbook(
  deps: Deps,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  file: { path: string; filename: string; size: number },
): Promise<() => FastifyReply> {
  if (file.size === 0) return () => deny(reply, 400, "import_file_empty");
  try {
    if (detectImportFormat(file.filename) !== "xlsx") {
      return () => deny(reply, 400, "import_format_unknown");
    }
    const staged = await stageWorkbook(deps.db, deps.files, {
      userId,
      filename: file.filename,
      path: file.path,
      size: file.size,
      sheets: await scanWorkbookIsolated(
        file.path,
        await importCeiling(deps.db, deps.rowsFixed),
        (await madeNamesFor(deps.db, request.headers["accept-language"])).field,
      ),
    });
    return () =>
      reply.send({
        importId: staged.importId,
        filename: file.filename,
        sheets: staged.sheets.map((sheet) => ({
          sheet: sheet.sheet,
          name: sheet.name,
          hidden: sheet.hidden,
          rows: sheet.total,
          fields: sheet.headers.length,
          formulas: sheet.formulas,
          emptyFormulas: sheet.emptyFormulas,
        })),
      });
  } catch (error) {
    if (error instanceof AppError && isFileRefusal(error.code)) {
      return () => denyFile(reply, error);
    }
    if (error instanceof AppError && error.code === "imports_busy") {
      return () => denyBusy(reply, "imports_busy");
    }
    logFault(request, error, "workbook preview failed");
    return () => deny(reply, 500);
  }
}

/** Answers a link that gave no file: what a person may be told, else 500. */
function denyLink(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
) {
  const code = error instanceof AppError ? error.code : undefined;
  const status = code ? LINK_REFUSALS[code] : undefined;
  if (code && status) {
    request.log.warn({ err: error }, "import link refused");
    return deny(reply, status, code);
  }
  logFault(request, error, "import link failed");
  return deny(reply, 500);
}

export function registerDataTransferRoutes(
  app: FastifyInstance,
  deps: Deps,
): void {
  /**
   * Keeps an uploaded file for `rows.importCommit` (ADR 0064): written to
   * disk as it arrives, read once in a worker for its columns, its count,
   * and a sample, then staged as it came. Adding rows needs the right to
   * import into the table; a new table needs it on the base, with the
   * right to shape its tables.
   */
  app.post(
    "/api/import/preview",
    declaredRoute({ asks: ["data.import"], also: ["schema.manage"] }),
    async (request, reply) => {
      const query = previewQuery.safeParse(request.query);
      if (!query.success) return deny(reply, 400);
      const actor = await actorOf(deps.db, request);
      if (!actor) return deny(reply, 401);
      if (!(await mayImportInto(deps.db, actor, query.data))) {
        return deny(reply, 403);
      }
      return answerOnceFreed(request, async (hold) => {
        const release = deps.uploads.take(`user:${actor.user.id}`);
        if (!release) return () => denyBusy(reply);
        hold(release);
        const received = cutIdleUpload(request.raw, reply.raw);
        hold(received);
        const folder = await localFolder("import");
        hold(folder.remove);
        const path = join(folder.path, "upload");
        let filename: string;
        let size: number;
        try {
          const file = await sentFile(request, {
            fileSize: IMPORT_LIMITS.maxTextBytes,
            files: 1,
            fields: 2,
          });
          if (!file) return () => deny(reply, 400);
          filename = cleanFilename(sentName(file));
          await pipeline(
            file.file,
            createWriteStream(path, { flags: "wx", mode: 0o600 }),
          );
          size = (await stat(path)).size;
          if (file.file.truncated) return () => deny(reply, 413);
        } catch (error) {
          return () => refuseUpload(request, reply, error, "import");
        }
        received();
        release();
        return answerPreview(deps, request, reply, actor.user.id, {
          path,
          filename,
          size,
        });
      });
    },
  );

  /**
   * Reads a file from an address a person gives (ADR 0188), then answers
   * as `POST /api/import/preview` does, under the same rights. The address
   * is checked as every call out is (ADR 0125), never relaxed to a private
   * network (ADR 0140), and is neither kept nor written to the logs: it
   * may carry a key.
   */
  app.post(
    "/api/import/link",
    declaredRoute({ asks: ["data.import"], also: ["schema.manage"] }),
    async (request, reply) => {
      const query = previewQuery.safeParse(request.query);
      const body = linkBody.safeParse(request.body);
      if (!query.success || !body.success) return deny(reply, 400);
      const actor = await actorOf(deps.db, request);
      if (!actor) return deny(reply, 401);
      if (!(await mayImportInto(deps.db, actor, query.data))) {
        return deny(reply, 403);
      }
      return answerOnceFreed(request, async (hold) => {
        const release = deps.uploads.take(`user:${actor.user.id}`);
        if (!release) return () => denyBusy(reply);
        hold(release);
        const folder = await localFolder("import");
        hold(folder.remove);
        const path = join(folder.path, "upload");
        let file: { filename: string; size: number };
        try {
          file = await readLink(deps.linkReach, {
            url: body.data.url,
            want: "sheet",
            path,
            maxBytes: IMPORT_LIMITS.maxTextBytes,
          });
        } catch (error) {
          return () => denyLink(request, reply, error);
        }
        release();
        return answerPreview(deps, request, reply, actor.user.id, {
          path,
          ...file,
        });
      });
    },
  );

  /**
   * Reads a staged file again as a person says it is: another worksheet of
   * a workbook, or no header on top. It answers as the first preview did,
   * under the same rights, and the import then reads the file that way.
   */
  app.post(
    "/api/import/again",
    declaredRoute({ asks: ["data.import"], also: ["schema.manage"] }),
    async (request, reply) => {
      const query = previewQuery.safeParse(request.query);
      const body = againBody.safeParse(request.body);
      if (!query.success || !body.success) return deny(reply, 400);
      const actor = await actorOf(deps.db, request);
      if (!actor) return deny(reply, 401);
      if (!(await mayImportInto(deps.db, actor, query.data))) {
        return deny(reply, 403);
      }
      const { importId, sheet, noHeader } = body.data;
      return answerOnceFreed(request, async (hold) => {
        try {
          const folder = await localFolder("import");
          hold(folder.remove);
          const path = join(folder.path, "upload");
          const staged = await loadStagedImport(
            deps.db,
            importId,
            actor.user.id,
          );
          const { format } = staged.shape;
          await copyStagedImport(deps.db, deps.files, staged, path);
          const scanned = await scanFor(
            deps,
            request,
            { format, path },
            { sheet, noHeader },
          );
          await reshapeStagedImport(deps.db, staged, scanned.shape);
          return () =>
            reply.send({
              importId,
              filename: staged.filename,
              format,
              ...scanned.preview,
            });
        } catch (error) {
          return () => denyPreview(request, reply, error);
        }
      });
    },
  );

  /**
   * Keeps an uploaded workbook for `catalog.importWorkbook` (ADR 0078):
   * written to disk as it arrives, read once in a worker for each of its
   * worksheets, then staged as it came. Making a base needs the right to
   * make one, which the import asks again with its second factor.
   */
  app.post(
    "/api/import/workbook",
    declaredRoute({ asks: ["bases.create"] }),
    async (request, reply) => {
      const actor = await actorOf(deps.db, request);
      if (!actor) return deny(reply, 401);
      const refused = await newBaseRefusal(deps.db, actor);
      if (refused) return deny(reply, 403, refused);
      return answerOnceFreed(request, async (hold) => {
        const release = deps.uploads.take(`user:${actor.user.id}`);
        if (!release) return () => denyBusy(reply);
        hold(release);
        const received = cutIdleUpload(request.raw, reply.raw);
        hold(received);
        const folder = await localFolder("import");
        hold(folder.remove);
        const path = join(folder.path, "upload");
        let filename: string;
        let size: number;
        try {
          const file = await sentFile(request, {
            fileSize: IMPORT_LIMITS.maxXlsxBytes,
            files: 1,
            fields: 2,
          });
          if (!file) return () => deny(reply, 400);
          filename = cleanFilename(sentName(file));
          await pipeline(
            file.file,
            createWriteStream(path, { flags: "wx", mode: 0o600 }),
          );
          size = (await stat(path)).size;
          if (file.file.truncated) return () => deny(reply, 413);
        } catch (error) {
          return () => refuseUpload(request, reply, error, "workbook");
        }
        received();
        release();
        return answerWorkbook(deps, request, reply, actor.user.id, {
          path,
          filename,
          size,
        });
      });
    },
  );

  /**
   * Reads a workbook from an address a person gives (ADR 0188), a Google
   * Sheet's own read as the workbook it shows (ADR 0192), then answers as
   * `POST /api/import/workbook` does, under the same rights.
   */
  app.post(
    "/api/import/workbook/link",
    declaredRoute({ asks: ["bases.create"] }),
    async (request, reply) => {
      const body = linkBody.safeParse(request.body);
      if (!body.success) return deny(reply, 400);
      const actor = await actorOf(deps.db, request);
      if (!actor) return deny(reply, 401);
      const refused = await newBaseRefusal(deps.db, actor);
      if (refused) return deny(reply, 403, refused);
      return answerOnceFreed(request, async (hold) => {
        const release = deps.uploads.take(`user:${actor.user.id}`);
        if (!release) return () => denyBusy(reply);
        hold(release);
        const folder = await localFolder("import");
        hold(folder.remove);
        const path = join(folder.path, "upload");
        let file: { filename: string; size: number };
        try {
          file = await readLink(deps.linkReach, {
            url: body.data.url,
            want: "workbook",
            path,
            maxBytes: IMPORT_LIMITS.maxXlsxBytes,
          });
        } catch (error) {
          return () => denyLink(request, reply, error);
        }
        release();
        return answerWorkbook(deps, request, reply, actor.user.id, {
          path,
          ...file,
        });
      });
    },
  );

  /**
   * A table or one of its views as CSV, JSON, or XLSX, up to 100,000 rows:
   * written to a local file as it is read, then sent from it. A larger
   * view goes through an export job.
   */
  app.get(
    "/api/export/:tableId",
    declaredRoute({ asks: ["rows.read", "data.export"] }),
    async (request, reply) => {
      const params = exportParams.safeParse(request.params);
      const query = exportQuery.safeParse(request.query);
      if (!params.success || !query.success) return deny(reply, 400);
      const actor = await actorOf(deps.db, request);
      if (!actor) return deny(reply, 401);
      const opened = await openTable(
        deps.db,
        actor.bindings,
        params.data.tableId,
        "rows.read",
        { reads: true, takesOut: true },
      );
      if (opened === "absent") return deny(reply, 404);
      if (opened === "refused") return deny(reply, 403);
      const { table } = opened;
      const folder = await localFolder("export");
      const path = join(folder.path, "export");
      let size: number;
      try {
        // The file is written before any of it is sent: one given up is
        // not read to its last row. What it holds is not counted.
        const exported = await budgetFor(reply.raw).during(() =>
          exportTable(
            deps,
            { userId: actor.user.id, bindings: actor.bindings },
            table,
            query.data,
            { path, maxRows: MAX_COPY_ROWS },
          ),
        );
        size = exported.size;
        await recordExport(deps.db, {
          userId: actor.user.id,
          tableId: table.id,
          source: actor.scope ? "api" : "web",
          export: {
            kind: "view",
            format: query.data.format,
            rows: exported.rows,
            ...(query.data.viewId ? { viewId: query.data.viewId } : {}),
          },
        });
        request.log.info(
          {
            tableId: table.id,
            format: query.data.format,
            rows: exported.rows,
            max: MAX_COPY_ROWS,
          },
          "table exported",
        );
      } catch (error) {
        await folder.remove();
        // A refusal is the caller's, with its own status and code: a view
        // gone or whose filter no longer reads, a file past a ceiling.
        if (error instanceof AppError && error.status < 500) {
          return deny(reply, error.status, error.code);
        }
        logFault(request, error, "export failed");
        return error instanceof AppError
          ? deny(reply, error.status, error.code)
          : deny(reply, 500);
      }
      // The folder goes once the answer has left, or was cut short.
      onceGone(reply.raw, () => {
        void folder.remove();
      });
      return reply
        .header("Content-Type", MIME[query.data.format])
        .header("Content-Length", size)
        .header(
          "Content-Disposition",
          contentDisposition(
            `${filenameOf(table.name)}.${query.data.format}`,
            false,
          ),
        )
        .header("Cache-Control", "no-store")
        .send(createReadStream(path));
    },
  );

  /**
   * The file of a finished export or snapshot job, or the lines an import
   * refused, for the job's author, as long as an export is kept.
   */
  app.get(
    "/api/jobs/:jobId/file",
    declaredRoute({
      exception: "ownAccount",
      also: ["data.export", "data.import", "base.manage"],
    }),
    async (request, reply) => {
      const params = jobFileParams.safeParse(request.params);
      if (!params.success) return deny(reply, 400);
      const actor = await actorOf(deps.db, request);
      if (!actor) return deny(reply, 401);
      let job: Awaited<ReturnType<typeof loadOwnJob>>;
      try {
        job = await loadOwnJob(
          deps.db,
          actor.user.id,
          params.data.jobId,
          actor.scope,
        );
      } catch (error) {
        request.log.warn({ err: error }, "job file denied");
        return deny(reply, 404);
      }
      const result = jobFileResultSchema.safeParse(
        job.kind === "import" ? REFUSED_LINES : job.result,
      );
      if (
        (job.kind !== "export" &&
          job.kind !== "import" &&
          job.kind !== "export_snapshot" &&
          job.kind !== "account_export") ||
        job.status !== "done" ||
        !job.fileKey ||
        !job.fileExpiresAt ||
        job.fileExpiresAt.getTime() <= Date.now() ||
        !result.success ||
        !(await jobFileReadableBy(deps.db, job, actor))
      ) {
        return deny(reply, 404);
      }
      const type =
        result.data.format === "json"
          ? "application/json; charset=utf-8"
          : result.data.format === "zip"
            ? "application/zip"
            : MIME[result.data.format];
      let file: { body: Readable; size: number } | undefined;
      try {
        file = await deps.files.open(job.fileKey);
      } catch (error) {
        logFault(request, error, "job file read failed");
        return error instanceof AppError
          ? deny(reply, error.status, error.code)
          : deny(reply, 500);
      }
      if (!file) return deny(reply, 404);
      reply
        .header("Content-Type", type)
        .header(
          "Content-Disposition",
          contentDisposition(result.data.filename, false),
        )
        .header("Cache-Control", "no-store");
      reply.header("Content-Length", file.size);
      return reply.send(file.body);
    },
  );

  /**
   * Stages a base snapshot for `catalog.importSnapshot`: a JSON file, or
   * an archive with its files, written to a local file as it arrives.
   */
  app.post(
    "/api/snapshot/upload",
    declaredRoute({ asks: ["bases.create"] }),
    async (request, reply) => {
      const actor = await actorOf(deps.db, request);
      if (!actor) return deny(reply, 401);
      if (keptFromNewBases(actor)) return deny(reply, 403, "access_denied");
      return answerOnceFreed(request, async (hold) => {
        const release = deps.uploads.take(`user:${actor.user.id}`);
        if (!release) return () => denyBusy(reply);
        hold(release);
        const received = cutIdleUpload(request.raw, reply.raw);
        hold(received);
        const folder = await localFolder("snapshot");
        hold(folder.remove);
        const path = join(folder.path, "upload");
        let upload: MultipartFile | undefined;
        try {
          upload = await sentFile(request, {
            fileSize: MAX_SNAPSHOT_ARCHIVE_BYTES,
            files: 1,
            fields: 2,
          });
          if (!upload) return () => deny(reply, 400, "invalid_snapshot");
          await pipeline(
            upload.file,
            createWriteStream(path, { flags: "wx", mode: 0o600 }),
          );
        } catch (error) {
          return () => refuseUpload(request, reply, error, "snapshot");
        }
        received();
        const { size } = await stat(path);
        if (upload.file.truncated)
          return () => deny(reply, 413, "too_large_snapshot");
        if (size === 0) return () => deny(reply, 400, "invalid_snapshot");
        let staged: Awaited<ReturnType<typeof stageSnapshotFile>>;
        try {
          staged = await stageSnapshotFile(deps.db, deps.files, {
            userId: actor.user.id,
            path,
            size,
            filename: cleanFilename(sentName(upload) || "base.tableurdb.json"),
            maxRows: await importCeiling(deps.db, deps.rowsFixed),
          });
        } catch (error) {
          if (
            error instanceof AppError &&
            (error.code === "too_large_snapshot" ||
              error.code === "snapshot_too_many_rows")
          ) {
            const { code } = error;
            return () => deny(reply, 413, code);
          }
          if (
            (error instanceof AppError && error.code === "invalid_snapshot") ||
            (error instanceof Error && error.name === "ZodError")
          ) {
            return () => deny(reply, 400, "invalid_snapshot");
          }
          logFault(request, error, "snapshot upload failed");
          return () => deny(reply, 500);
        }
        const sent = {
          snapshotId: staged.snapshotId,
          ...snapshotSummary(staged.snapshot, actor.user.email),
        };
        return () => reply.send(sent);
      });
    },
  );
}
