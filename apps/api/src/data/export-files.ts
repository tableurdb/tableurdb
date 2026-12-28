/**
 * The files a view's rows hold, in one archive: those of the fields of
 * files it shows, on the rows it keeps, for a reader who reads both. Each
 * is named after its row; where the view shows several such fields, each
 * has its folder.
 */
import {
  andFilters,
  AppError,
  type ErrorCode,
  type ExportJobInput,
  fieldsHolding,
  type FilterGroup,
  keysIn,
  MAX_SNAPSHOT_ARCHIVE_BYTES,
  MAX_SNAPSHOT_FILES,
  ownValue,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { loadAttachmentMeta } from "../attachments.js";
import { exportValue } from "../data-transfer.js";
import type { FileStore } from "../files/index.js";
import { readerEngine, type Reader } from "./acl.js";
import { readAll } from "./data-ops.js";
import { fileNamer } from "./file-names.js";
import { addNamesOf } from "./people-named.js";
import type { RowRecord } from "./rows.js";
import { linkedReading, viewReading } from "./view-read.js";
import { ZipError, ZipWriter } from "./zip.js";

/** What the archive holds: a file of a row, under the name it takes. */
type FileToPack = { key: string; entry: string };

export type ExportedFiles = {
  /** Files the archive holds. */
  files: number;
  /** Rows they are from. */
  rows: number;
  /** Files the rows name and the store no longer has. */
  missing: number;
  size: number;
};

const TOO_MANY: ErrorCode = "export_files_too_large";

/**
 * Writes the archive to `path`. A view that shows no file is refused, and
 * so is one whose files are too many or too heavy for one archive, before
 * any is read from the store.
 */
export async function exportViewFiles(
  deps: { db: Database; files: FileStore },
  reader: Reader,
  tableId: string,
  query: Omit<ExportJobInput, "tableId" | "format">,
  options: {
    path: string;
    maxRows: number;
    onProgress?: (done: number, total: number | null) => Promise<void>;
  },
): Promise<ExportedFiles> {
  const { files, rows } = await filesOf(
    deps.db,
    reader,
    tableId,
    query,
    options.maxRows,
  );
  if (files.length === 0) throw new AppError("export_no_files");
  await options.onProgress?.(0, files.length);
  const writer = new ZipWriter(options.path);
  let missing = 0;
  try {
    for (const [index, file] of files.entries()) {
      const stored = await deps.files.open(file.key);
      if (stored) await writer.addStream(file.entry, stored.body);
      else missing += 1;
      await options.onProgress?.(index + 1, files.length);
    }
    const size = await writer.finish();
    return { files: files.length - missing, rows, missing, size };
  } catch (error) {
    writer.abort();
    throw error instanceof ZipError
      ? new AppError(TOO_MANY, { cause: error })
      : error;
  }
}

/** The files the view shows its reader, named, and how many rows hold some. */
async function filesOf(
  db: Database,
  reader: Reader,
  tableId: string,
  query: Omit<ExportJobInput, "tableId" | "format">,
  maxRows: number,
): Promise<{ files: FileToPack[]; rows: number }> {
  const { engine } = await readerEngine(db, tableId, reader);
  const { columns, groupBy, spec } = await viewReading(
    db,
    engine,
    reader.userId,
    query,
  );
  // The table's own: what a lookup brings is another table's.
  const holding = columns.filter((column) => column.fieldType === "attachment");
  if (holding.length === 0) throw new AppError("export_no_files");
  // Named by the field that names the row, where the view shows it.
  const naming = columns.find(
    (column) => column.name === engine.table.primaryColumn,
  );
  const held = fieldsHolding(engine, "people");
  const withFiles: FilterGroup = {
    conjunction: "or",
    conditions: holding.map(({ name }) => ({
      column: name,
      op: "is_not_empty",
    })),
  };
  const people = new Map<string, string>();
  const nameOf = fileNamer();
  const files: FileToPack[] = [];
  let rows = 0;
  let weight = 0;

  const take = async (page: RowRecord[]) => {
    if (naming) await addNamesOf(db, people, engine, page);
    const meta = await loadAttachmentMeta(
      db,
      page.flatMap((row) =>
        holding.flatMap(({ name }) => keysIn(ownValue(row, name))),
      ),
    );
    for (const row of page) {
      const title = naming
        ? titleOf(
            exportValue(
              { ...naming, people: held.has(naming.name) },
              ownValue(row, naming.name),
              people,
            ),
          )
        : "";
      const before = files.length;
      for (const column of holding) {
        for (const key of keysIn(ownValue(row, column.name))) {
          // A key of another table, or of an answer not sent yet, is no file
          // of this row's.
          const file = meta.get(key);
          if (file?.tableId !== tableId || file.staged) continue;
          weight += file.size;
          if (
            files.length >= MAX_SNAPSHOT_FILES ||
            weight > MAX_SNAPSHOT_ARCHIVE_BYTES
          ) {
            throw new AppError(TOO_MANY);
          }
          files.push({
            key,
            entry: nameOf(
              { title, filename: file.filename },
              holding.length > 1 ? column.label : undefined,
            ),
          });
        }
      }
      if (files.length > before) rows += 1;
    }
  };
  await readAll(
    db,
    engine,
    [...new Set([...(naming ? [naming] : []), ...holding])].map(
      (column) => column.name,
    ),
    take,
    {
      ...spec,
      filter: andFilters(spec.filter, withFiles),
      ...(await linkedReading(db, query.linkedFrom, reader)),
      groupBy,
    },
    maxRows,
    "export_too_large",
  );
  return { files, rows };
}

/** What names a row, as one line of a file's name. */
function titleOf(value: ReturnType<typeof exportValue>): string {
  return (Array.isArray(value) ? value.join(", ") : String(value ?? "")).trim();
}
