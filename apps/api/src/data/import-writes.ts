import { AppError } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { chunks } from "../chunks.js";
import type { SummaryEvent } from "../queue/jobs.js";
import { insertNativeBatch, updateNativeBatch } from "../services/rows.js";
import {
  type ExternalWriteContext,
  insertExternalRows,
  updateExternalRows,
} from "../sources/writes.js";
import type { AuditTx } from "./audit-context.js";
import {
  followFields,
  type ImportColumns,
  namedNow,
} from "./import-columns.js";
import type { ImportCheckpoint, ImportReport } from "./import-report.js";
import type { ImportRequest } from "./import-request.js";
import type { ImportRows } from "./import-rows.js";
import { valueTaken } from "./pg-error.js";
import type { WriteContext } from "./rows.js";

/** How long an import's event waits for the next batch to update it. */
const IMPORT_EVENT_DELAY_MS = 30_000;
/** Rows a client's database takes in one transaction during an import. */
const CLIENT_BATCH = 100;

/** What is said of one row of a batch, and stops no import. */
const ROW_REFUSALS =
  /^(source_value_|source_write_refused|source_conflict|source_row_missing|invalid_cell|no_row|row_locked|row_outside_rule|row_check_failed|value_duplicate|unique_value_too_long)/;

/** One row of a thousand is found in some ten writes, not a thousand. */
export function halves<Item>(part: readonly Item[]): Array<readonly Item[]> {
  const middle = Math.ceil(part.length / 2);
  return [part.slice(0, middle), part.slice(middle)];
}

function rowByRow<Item>(part: readonly Item[]): Array<readonly Item[]> {
  return part.map((item) => [item]);
}

/** Whether a refusal is of one row, and leaves the others to be written. */
function refusesRow(error: AppError): boolean {
  return ROW_REFUSALS.test(error.code);
}

/** A part written whole, or the refusal of one of its rows. */
async function attempt<Item>(
  part: readonly Item[],
  write: (part: readonly Item[]) => Promise<string[]>,
  ofRow: (error: AppError) => boolean,
): Promise<{ ids: string[] } | { refused: AppError }> {
  try {
    return { ids: await write(part) };
  } catch (error) {
    if (!(error instanceof AppError) || !ofRow(error)) throw error;
    return { refused: error };
  }
}

/**
 * Writes a batch, `write` keeping all of a part or none of it. A part
 * refused for one of its rows (a value another row holds, a row rule, a rule
 * of the table, a row deleted or locked since its key was found) is written
 * again in the parts `split` makes of it, in order, so the lines refused are
 * named and the others kept; any other refusal stops it, and `ofRow` says
 * which are a row's. Once a part's rows were all refused, the next part refused is
 * written row by row: halving a run of refusals again would write each of
 * its rows once a level. Returns each row's id, or undefined where it was
 * refused.
 */
export async function writeKeepingRest<Item extends { line: number }>(
  items: readonly Item[],
  split: (part: readonly Item[]) => Array<readonly Item[]>,
  write: (part: readonly Item[]) => Promise<string[]>,
  report: Pick<ImportReport, "refuseWrite">,
  ofRow: (error: AppError) => boolean = refusesRow,
): Promise<Array<string | undefined>> {
  const [first] = items;
  if (first === undefined) return [];
  const tried = await attempt(items, write, ofRow);
  if ("ids" in tried) return tried.ids;
  if (items.length === 1) {
    report.refuseWrite(first.line, tried.refused);
    return [undefined];
  }
  const ids: Array<string | undefined> = [];
  let refusedWhole = false;
  for (const part of split(items)) {
    const written: Array<string | undefined> = await writeKeepingRest(
      part,
      refusedWhole ? rowByRow : split,
      write,
      report,
      ofRow,
    );
    refusedWhole = written.every((id) => id === undefined);
    ids.push(...written);
  }
  return ids;
}

/**
 * The import's one event, with its count once `more` rows are written.
 * Each write commits on its own with it: a cancelled or interrupted import
 * reports what it wrote.
 */
function eventAfter(
  input: ImportRequest,
  report: ImportReport,
  more: number,
): SummaryEvent {
  return {
    event: {
      tableId: input.table.id,
      event: "import",
      count: report.inserted + report.updated + more,
      actorId: input.userId,
      source: input.origin ?? "import",
    },
    key: input.eventKey,
    delayMs: IMPORT_EVENT_DELAY_MS,
  };
}

/** Counts rows once they are committed, and says how many so far. */
function countWritten(
  input: ImportRequest,
  report: ImportReport,
  written: { inserted?: number; updated?: number },
): void {
  report.inserted += written.inserted ?? 0;
  report.updated += written.updated ?? 0;
  input.onWritten?.({ inserted: report.inserted, updated: report.updated });
}

/**
 * Writes a batch, up to `lastLine`, to TableurDB's own table. Returns the
 * id of each row added, or undefined where it was refused.
 */
export async function writeToTable(
  db: Database,
  input: ImportRequest,
  columns: ImportColumns,
  rows: ImportRows,
  lastLine: number,
  report: ImportReport,
): Promise<Array<string | undefined>> {
  const { checkpoint, table } = input;
  const context = (more: number, state: ImportCheckpoint): WriteContext => ({
    userId: input.userId,
    tableId: table.id,
    physicalName: table.physicalName,
    baseId: table.baseId,
    reason: columns.reason,
    source: input.origin ?? "import",
    born: columns.born,
    events: { summary: eventAfter(input, report, more) },
    ...(checkpoint ? { also: (tx: AuditTx) => checkpoint(tx, state) } : {}),
  });
  /**
   * A write whose refusal names the field another row's value is in, made
   * again with the fields as they are now when one changed meanwhile.
   */
  const written = async (write: () => Promise<string[]>): Promise<string[]> => {
    for (;;) {
      try {
        return await write();
      } catch (error) {
        const changed =
          error instanceof AppError && error.code === "field_changed";
        if (!changed || !(await followFields(db, input, columns))) {
          throw valueTaken(columns.writer.table, error);
        }
      }
    }
  };
  const ids = await writeKeepingRest(
    rows.inserts,
    halves,
    async (part) => {
      // The whole batch's write, or its last row's, ends the batch; a row
      // written alone before it ends at its own line.
      const end = part.at(-1);
      const line = !end || end === rows.inserts.at(-1) ? lastLine : end.line;
      const state = report.stateAt(line, report.inserted + part.length);
      const added = await written(() =>
        insertNativeBatch(
          db,
          columns.writer,
          context(part.length, state),
          part.map((item) => namedNow(columns, item.values)),
        ),
      );
      countWritten(input, report, { inserted: added.length });
      return added;
    },
    report,
  );
  await writeKeepingRest(
    rows.updates,
    halves,
    async (part) => {
      const state = report.stateAt(
        lastLine,
        report.inserted,
        report.updated + part.length,
      );
      const changed = await written(() =>
        updateNativeBatch(
          db,
          columns.writer,
          context(part.length, state),
          part.map(({ rowId, values }) => ({
            rowId,
            values: namedNow(columns, values),
          })),
        ),
      );
      countWritten(input, report, { updated: changed.length });
      return changed;
    },
    report,
  );
  return ids;
}

/**
 * Writes a batch to a client's table (ADR 0028), through the compared,
 * recorded write path, `CLIENT_BATCH` rows a transaction. A part refused
 * for one of its rows is written again row by row: each attempt leaves its
 * trace in the rows' trail. One that only adds rows notes where it stands
 * around each transaction (`committing`, then `checkpoint`), since no note
 * is written in the client's own (ADR 0236). Returns the id of each row
 * added, or undefined where it was refused.
 */
export async function writeToClientTable(
  db: Database,
  input: ImportRequest,
  columns: ImportColumns,
  rows: ImportRows,
  lastLine: number,
  report: ImportReport,
): Promise<Array<string | undefined>> {
  const { committing } = input;
  // By key, or with nothing to note, it only makes sure before each batch
  // that this run still has the job.
  if (!committing) {
    await input.checkpoint?.(db, report.stateAt(lastLine, report.inserted));
  }
  const context = (more: number): ExternalWriteContext => ({
    userId: input.userId,
    table: input.table,
    engine: columns.writer,
    catalog: columns.catalog,
    reason: columns.reason,
    source: input.origin ?? "import",
    depth: 0,
    summary: eventAfter(input, report, more),
  });
  const ids: Array<string | undefined> = [];
  for (const part of chunks(rows.inserts, CLIENT_BATCH)) {
    const written = await writeKeepingRest(
      part,
      rowByRow,
      async (items) => {
        // As in TableurDB's table: the batch's last row ends the batch, a
        // part before it ends at its own last line.
        const end = items.at(-1);
        const line = !end || end === rows.inserts.at(-1) ? lastLine : end.line;
        // The note's own failure stops the import as it is: inside the
        // client's transaction it would be read as the client's refusal,
        // and one of a row leaves the others to be written.
        const note: { failure?: unknown } = {};
        const made = await insertExternalRows(
          db,
          {
            ...context(items.length),
            ...(committing
              ? {
                  committing: (writes: readonly string[]) =>
                    committing({
                      from: items[0]?.line ?? line,
                      lines: report.stateAt(
                        line,
                        report.inserted + items.length,
                      ),
                      writes,
                    }).catch((error: unknown) => {
                      note.failure = error;
                      throw error;
                    }),
                }
              : {}),
          },
          items.map((item) => item.values),
        ).catch((error: unknown) => {
          throw "failure" in note ? note.failure : error;
        });
        countWritten(input, report, { inserted: made.length });
        if (committing) {
          await input.checkpoint?.(db, report.stateAt(line, report.inserted));
        }
        return made;
      },
      report,
    );
    ids.push(...written);
  }
  // The lines after the last row added, or a batch that added none.
  if (committing) {
    await input.checkpoint?.(db, report.stateAt(lastLine, report.inserted));
  }
  for (const part of chunks(rows.updates, CLIENT_BATCH)) {
    await writeKeepingRest(
      part,
      rowByRow,
      async (items) => {
        const changed = await updateExternalRows(
          db,
          context(items.length),
          items.map(({ rowId, values }) => ({ rowId, values })),
        );
        countWritten(input, report, { updated: changed.size });
        return [...changed.values()];
      },
      report,
    );
  }
  return ids;
}
