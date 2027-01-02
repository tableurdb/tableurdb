import { AppError, ownValue } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { MAX_COPY_ROWS, readAll } from "./data-ops.js";
import {
  type ImportColumns,
  type ImportKey,
  prepareColumns,
} from "./import-columns.js";
import type { SheetRow } from "../import-file.js";
import {
  type ImportCheckpoint,
  type ImportCounts,
  ImportReport,
  type RefusedLine,
} from "./import-report.js";
import type { ImportRequest } from "./import-request.js";
import {
  allowedRows,
  FileKeys,
  labelOf,
  type KnownRow,
  matchKeys,
  readLines,
} from "./import-rows.js";
import { writeToClientTable, writeToTable } from "./import-writes.js";
import { readPage } from "./rows.js";
import { closedStates } from "./status-circuits.js";

type ImportResult = ImportCounts & {
  tableId: string;
  createdColumns: number;
  /** The field each source of the mapping went to, in its order. */
  columns: string[];
  /** The rows whose key left the file, for whoever asked (`findGone`). */
  gone?: string[];
};

/** The lines of a batch that an import taken up again had listed as refused. */
function refusedBefore(
  lines: readonly SheetRow[],
  { errors }: ImportCheckpoint,
): RefusedLine[] {
  return lines.flatMap(({ line, cells }) => {
    const refusals = errors.filter((error) => error.line === line);
    return refusals.length > 0 ? [{ line, cells, refusals }] : [];
  });
}

/** A client table's rows in a state that takes no change (ADR 0137). */
async function sealedRows(
  db: Database,
  tableId: string,
  closed: ReadonlySet<string>,
): Promise<Set<string>> {
  if (closed.size === 0) return new Set();
  const rows = await db
    .selectFrom("externalStatuses")
    .select("rowId")
    .where("tableId", "=", tableId)
    .where("status", "in", [...closed])
    .execute();
  return new Set(rows.map((row) => row.rowId));
}

/** The table's rows by their key, the first one of each. */
async function rowsByKey(
  db: Database,
  { table }: ImportRequest,
  { engine }: ImportColumns,
  key: ImportKey,
): Promise<Map<string, KnownRow>> {
  const counted = await readPage(
    db,
    engine,
    { limit: 1, fields: [] },
    { total: true, countUpTo: Infinity },
  );
  if ((counted.total ?? 0) > MAX_COPY_ROWS) {
    throw new AppError("key_too_many_rows");
  }
  const closed = await closedStates(db, table.id, { fields: [] });
  // A client's row is locked in TableurDB's database (ADR 0033).
  const sealed =
    table.storage === "external"
      ? await sealedRows(db, table.id, closed)
      : new Set();
  const known = new Map<string, KnownRow>();
  await readAll(db, engine, [key.name], (page) => {
    for (const row of page) {
      const held = key.spelled(ownValue(row, key.name));
      if (held === "") continue;
      const first = known.get(held);
      if (first) {
        (first.twins ??= []).push(row.id);
        continue;
      }
      known.set(held, {
        id: row.id,
        locked: closed.has(String(row.tableurdb_status)) || sealed.has(row.id),
        existing: true,
      });
    }
  });
  return known;
}

/**
 * Writes a file into a table as it is read (ADR 0064). Columns to create
 * are added first and select options found when they are needed, which
 * reads the file once before; then each batch of rows is coerced, checked
 * and written in its own transaction. A row with a bad cell is skipped and
 * reported on its line; the others are inserted, or updated when
 * `upsertSource` finds a row with the same value, in the table or among
 * the rows this import wrote.
 */
export async function importIntoTable(
  db: Database,
  input: ImportRequest,
): Promise<ImportResult> {
  const { source, table } = input;
  const external = table.storage === "external";
  const columns = await prepareColumns(db, input);
  const { key } = columns;
  const known = key
    ? await rowsByKey(db, input, columns, key)
    : new Map<string, KnownRow>();
  // Only an import that adds rows says, line by line, what it kept: one
  // by key is taken up from its start.
  const resume = key ? undefined : input.resume;
  const places = new Map(
    [...columns.targets].map(([at, name]) => [labelOf(columns, name), at]),
  );
  const report = new ImportReport(resume, (row, label) => {
    const at = places.get(label);
    return at === undefined ? "" : (row.cells[at] ?? "");
  });
  const write = external ? writeToClientTable : writeToTable;
  const keyColumn = key ? columns.importable.get(key.name) : undefined;
  const keys =
    input.findGone && key && keyColumn
      ? new FileKeys(input, keyColumn, key)
      : undefined;
  let unkeyed = false;
  let read = 0;
  await input.onProgress?.(0, source.total);
  for await (const lines of source.batches()) {
    read += lines.length;
    const batch = resume
      ? lines.filter((row) => row.line > resume.line)
      : lines;
    // Refused by an earlier attempt, whose file of them went with it.
    if (resume) await input.onRefused?.(refusedBefore(lines, resume));
    report.startBatch(batch);
    keys?.read(batch);
    const valid = readLines(input, columns, batch, report);
    const rows = await allowedRows(
      db,
      input,
      columns,
      key
        ? await matchKeys(db, input, columns, known, key, valid, report)
        : { inserts: valid, updates: [], keyed: [] },
      report,
    );
    // A line with no key adds a row that a second attempt from the start
    // would add again: said before it is written.
    if (key && !unkeyed && rows.inserts.some((item) => !item.key)) {
      unkeyed = true;
      await input.onUnkeyed?.();
    }
    const lastLine = batch.at(-1)?.line ?? 0;
    const ids = await write(db, input, columns, rows, lastLine, report);
    // A key this batch added finds its row in the batches after it.
    rows.inserts.forEach((item, index) => {
      const id = ids[index];
      if (item.key !== undefined && id !== undefined) {
        known.set(item.key, { id, locked: false, existing: false });
      }
    });
    report.settleKeys(rows.keyed);
    await input.onRefused?.(report.refusedLines());
    await input.onProgress?.(read, source.total);
  }
  return {
    tableId: table.id,
    createdColumns: columns.created,
    columns: input.mapping.flatMap(
      ({ source: from }) => columns.targets.get(from) ?? [],
    ),
    ...report.counts(),
    ...(keys ? { gone: keys.gone(known) } : {}),
  };
}
