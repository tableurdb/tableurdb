/**
 * An automation's import of a file at an address (ADR 0227): the file is
 * read again at each run, its columns found by the names they had, and its
 * rows written into the automation's table as an import by key writes them.
 */
import { join } from "node:path";
import {
  AppError,
  carriesGuard,
  effectiveTableRole,
  type ImportFileAction,
  type ImportCommitInput,
  madeNames,
  roleGrants,
  type PeopleByName,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { granted } from "./access/declaration.js";
import { reachOf } from "./auth/access.js";
import { chunks } from "./chunks.js";
import { announceRows } from "./data/announce.js";
import { whileHeld } from "./data/held-lock.js";
import { importIntoTable } from "./data/import-commit.js";
import type { ImportCounts } from "./data/import-report.js";
import { IMPORT_BATCH } from "./data/import-request.js";
import { inTurn } from "./data/import-turn.js";
import { halves, writeKeepingRest } from "./data/import-writes.js";
import { lastRename } from "./data/option-renames.js";
import { localFolder } from "./files/local-folder.js";
import {
  detectImportFormat,
  IMPORT_LIMITS,
  maxImportBytes,
} from "./import-file.js";
import {
  readImportFileIsolated,
  scanImportFileIsolated,
} from "./import-isolated.js";
import { readLink } from "./import-link.js";
import type { Bus } from "./realtime/bus.js";
import { importCeiling, type RowsFixed } from "./row-ceilings.js";
import {
  deleteRows,
  loadRowScope,
  type RowScope,
  type WriteMeta,
} from "./services/rows.js";
import { madeNamesFor } from "./settings.js";
import { uploadSlots } from "./upload-slots.js";

/** The refused lines a run keeps, the first of them. */
const REFUSALS_KEPT = 20;

/** Rows sent to the trash in one transaction. */
const TRASH_BATCH = 200;

/** What a run keeps of an import: counts, and lines without their values. */
export type FollowedReport = Pick<
  ImportCounts,
  "inserted" | "updated" | "unchanged" | "failed"
> & {
  errors: Array<Omit<ImportCounts["errors"][number], "value">>;
  /** Rows gone from the file, put in the trash. */
  trashed?: number;
  /** Those that could not be: sealed, or out of their author's reach. */
  kept?: number;
};

/** Every line refused: the run failed, and what it read decides nothing. */
export function allRefused(
  counts: Pick<FollowedReport, "inserted" | "updated" | "unchanged" | "failed">,
): boolean {
  return (
    counts.failed > 0 &&
    counts.inserted + counts.updated + counts.unchanged === 0
  );
}

export type FollowDeps = {
  db: Database;
  bus: Bus;
  log: (error: unknown, message: string) => void;
  /** The rows of a file the environment fixes: they win when set. */
  rowsFixed?: RowsFixed;
};

/** Where each column of the file goes, found by the name it has in it. */
export function mappingByHeader(
  action: Pick<ImportFileAction, "fields" | "key">,
  headers: readonly string[],
): { mapping: ImportCommitInput["mapping"]; upsertSource: number } {
  const mapping = action.fields.map(({ header, column }) => {
    const source = headers.indexOf(header);
    // Read without it, a field would silently stop being brought up to date.
    if (source === -1) throw new AppError("import_column_gone", header);
    return { source, column };
  });
  const upsertSource = mapping.find(
    ({ column }) => column === action.key,
  )?.source;
  if (upsertSource === undefined) throw new AppError("invalid_automation");
  return { mapping, upsertSource };
}

/**
 * Files followed at once outside the queue, by a person who tries or runs
 * an automation, or presses its button: a few for the process, one each.
 * An import holds a connection of the pool while the address answers, and
 * the queue's own number bounds only what the queue starts.
 */
const byHand = uploadSlots(2, 1);

/** Does `work` in one of those places, when a person waits for it. */
async function inPlace<Result>(
  person: string | undefined,
  work: () => Promise<Result>,
): Promise<Result> {
  if (person === undefined) return work();
  const giveBack = byHand.take(person);
  if (!giveBack) throw new AppError("imports_busy");
  try {
    return await work();
  } finally {
    giveBack();
  }
}

/**
 * How long a run waits for another import into its table to end, holding one
 * of the queue's few workers: past that it says so, and the next run reads
 * the next file.
 */
const TURN_MS = 10 * 60_000;

/**
 * One import of an automation at a time: the next run finds the next file.
 * A trial writes nothing: it neither waits for one nor holds one back.
 */
async function alone<Result>(
  db: Database,
  automationId: string,
  work: (conn: Database) => Promise<Result>,
): Promise<Result> {
  const key = `tableurdb_automation_import:${automationId}`;
  const done = await whileHeld(db, key, work);
  if (!done) throw new AppError("import_still_running");
  return done.result;
}

/**
 * Puts rows in the trash as a person would, `TRASH_BATCH` at a time. A row
 * that cannot be deleted stays, and is met again at each run: it is found by
 * halves, so that it does not cost its batch a transaction a row each time.
 */
async function trash(
  deps: FollowDeps,
  scope: RowScope,
  rowIds: readonly string[],
  meta: WriteMeta,
): Promise<{ trashed: number; kept: number }> {
  const done = { trashed: 0, kept: 0 };
  const remove = async (part: ReadonlyArray<{ id: string }>) => {
    const ids = part.map((row) => row.id);
    done.trashed += (await deleteRows(deps, scope, ids, meta)).length;
    return ids;
  };
  const report = {
    refuseWrite: () => {
      done.kept += 1;
    },
  };
  const rows = rowIds.map((id, line) => ({ id, line }));
  for (const part of chunks(rows, TRASH_BATCH)) {
    // Whatever refuses a row, it stays and is counted.
    await writeKeepingRest(part, halves, remove, report, () => true);
  }
  return done;
}

/**
 * Reads the file and writes its rows, as `userId` and with the rights they
 * have now. A trial reads it too, finds its columns, and writes nothing.
 */
export async function importFollowed(
  deps: FollowDeps,
  input: {
    automationId: string;
    userId: string;
    scope: RowScope;
    action: ImportFileAction;
    /** What its writes say of themselves in the trail. */
    origin: {
      source: string;
      fixedReason: string;
      depth: number;
      /** Where the day is read: the one a new row takes. */
      timeZone: string;
    };
    people: PeopleByName;
    trial: boolean;
    /** Who waits for it, when a person started it and not the queue. */
    waiting?: string;
  },
): Promise<FollowedReport | undefined> {
  const { action, scope, userId } = input;
  const { table } = scope;
  const trashes = action.gone === "trash";
  const roleIn = ({ bindings }: RowScope) => {
    const role = effectiveTableRole(bindings, table.id, table.baseId);
    if (
      !granted(role, "data.import") ||
      (trashes && !granted(role, "rows.delete"))
    ) {
      throw new AppError("access_denied");
    }
    return role;
  };
  roleIn(scope);
  // It may have waited for another import, and lasts itself: their rights are
  // read again, with their row rule, which follows an option renamed since.
  const scopeNow = async (): Promise<RowScope> => {
    const { bindings } = await reachOf(deps.db, { author: userId });
    const now = {
      ...scope,
      ...(await loadRowScope(deps.db, { userId, bindings }, table)),
    };
    roleIn(now);
    return now;
  };
  const read = async (conn: Database) => {
    const folder = await localFolder("import");
    const written = { any: false };
    try {
      const path = join(folder.path, "upload");
      // The file says the names of now, however long it waits for its turn.
      const asOf = await lastRename(deps.db, table.id);
      const file = await readLink(undefined, {
        url: action.url,
        want: "sheet",
        path,
        maxBytes: IMPORT_LIMITS.maxTextBytes,
      });
      if (file.size === 0) throw new AppError("import_file_empty");
      const format = detectImportFormat(file.filename);
      if (file.size > maxImportBytes(format)) {
        throw new AppError("download_too_large");
      }
      const maxRows = await importCeiling(deps.db, deps.rowsFixed);
      const { shape } = await scanImportFileIsolated(
        format,
        path,
        maxRows,
        // Named as they were when the person chose where each one goes.
        action.locale ? madeNames(action.locale) : await madeNamesFor(deps.db),
        undefined,
        action.sheet === undefined ? {} : { sheet: action.sheet },
      );
      const { mapping, upsertSource } = mappingByHeader(action, shape.headers);
      if (input.trial) return undefined;
      const write = async () => {
        const now = await scopeNow();
        const result = await importIntoTable(deps.db, {
          userId,
          table,
          source: {
            headers: shape.headers,
            total: shape.total,
            batches: () =>
              readImportFileIsolated(shape, path, IMPORT_BATCH, maxRows),
            guarded: carriesGuard(shape.format),
          },
          mapping,
          upsertSource,
          // Read again and again, a line without a key would be added each time.
          keyRequired: true,
          addOptions: action.addOptions,
          canManage: roleGrants(roleIn(now), "schema.manage"),
          findGone: trashes,
          reason: input.origin.fixedReason,
          origin: input.origin.source,
          ...(action.decimalMark ? { decimalMark: action.decimalMark } : {}),
          ...(action.dayOrder ? { dayOrder: action.dayOrder } : {}),
          timeZone: action.timeZone ?? input.origin.timeZone,
          bornIn: input.origin.timeZone,
          ...(action.stripTextGuard ? { stripTextGuard: true } : {}),
          people: input.people,
          onWritten: () => {
            written.any = true;
          },
          eventKey: `automation:${input.automationId}:${String(Date.now())}`,
          asOf,
          rowScope: async () => (await scopeNow()).engine,
          bindings: now.bindings,
        });
        const gone =
          result.gone && !allRefused(result)
            ? await trash(deps, await scopeNow(), result.gone, input.origin)
            : {};
        return {
          ...gone,
          inserted: result.inserted,
          updated: result.updated,
          unchanged: result.unchanged,
          failed: result.failed,
          errors: result.errors
            .slice(0, REFUSALS_KEPT)
            .map(({ value: _value, ...refusal }) => refusal),
        };
      };
      // A person is told at once that another import is there; a run of the
      // queue waits for it, as long as it may keep a worker from the others.
      const until = input.waiting === undefined ? Date.now() + TURN_MS : 0;
      return await inTurn(conn, table.id, write, () => {
        if (Date.now() < until) return Promise.resolve();
        throw new AppError("import_still_running");
      });
    } finally {
      await folder.remove();
      if (written.any) await announceRows(deps, table.id, "refresh", []);
    }
  };
  return inPlace(input.waiting, () =>
    input.trial ? read(deps.db) : alone(deps.db, input.automationId, read),
  );
}
