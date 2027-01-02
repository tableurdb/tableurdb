import type { KeyRing } from "./auth/key-ring.js";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  type Permission,
  airtableToSnapshot,
  ceilingOf,
  AppError,
  type Binding,
  carriesGuard,
  duplicateBaseJobInputSchema,
  duplicateJobInputSchema,
  effectiveTableRole,
  exportJobInputSchema,
  exportSnapshotJobInputSchema,
  importJobInputSchema,
  importAirtableJobInputSchema,
  importSnapshotJobInputSchema,
  type JobKind,
  madeNames,
  MAX_SNAPSHOT_TABLES,
  resolveAttachmentMaxBytes,
  importWorkbookJobInputSchema,
  accountExportJobInputSchema,
  convertColumnJobInputSchema,
  restoreBaseJobInputSchema,
  restorePointJobInputSchema,
  type Grant,
  roleFor,
  roleGrants,
  trashPurgeJobInputSchema,
  takingOut,
  writesWhole,
  peopleByName,
} from "@tableurdb/core";
import {
  type Declaration,
  demand,
  granted,
  holds,
} from "./access/declaration.js";
import { isAdminOf, loadInstanceFlags } from "./auth/instance-roles.js";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { z } from "zod";
import type { AuditTx } from "./data/audit-context.js";
import { assertFieldAsOpened } from "./trpc/catalog-shared.js";
import type { Bus } from "./realtime/bus.js";
import { filenameOf } from "./attachments.js";
import { findLiveTable } from "./services/rows.js";
import { loadBindings, reachOf } from "./auth/access.js";
import { liveTokenScope } from "./auth/tokens.js";
import { readerEngine, readerRulesPrint } from "./data/acl.js";
import { announceRows } from "./data/announce.js";
import { runConversion } from "./data/conversion-job.js";
import {
  importBaseSnapshot,
  readSnapshotComments,
  readSnapshotLines,
  writeBaseSnapshot,
} from "./data/base-snapshot.js";
import { assertMayCopyRows, duplicateTable } from "./data/data-ops.js";
import type { TableRow } from "./data/engine.js";
import { exportViewFiles } from "./data/export-files.js";
import { importIntoTable } from "./data/import-commit.js";
import { inTurn } from "./data/import-turn.js";
import { type ImportCheckpoint } from "./data/import-report.js";
import { writesOutcome } from "./sources/writes.js";
import {
  IMPORT_BATCH,
  type ImportSource,
  importKeyed,
} from "./data/import-request.js";
import {
  copyStagedImport,
  dropStagedImport,
  loadStagedImport,
} from "./data/import-staging.js";
import { ERASED_USER_ID } from "./data/erasure.js";
import { liveBase, liveTable } from "./data/live.js";
import { assertFieldsWritable, listCollaborators } from "./data/rows.js";
import { assertRulesHold } from "./data/rule-reads.js";
import {
  dropStagedSnapshot,
  keepStagedSnapshot,
  openStagedSnapshot,
} from "./data/snapshot-stage.js";
import {
  findRestorePoint,
  makeAutomaticPoint,
  makeRestorePoint,
  purgeRestorePoints,
  restoreFromPoint,
} from "./data/restore-points.js";
import { dropStagedWorkbook, importWorkbook } from "./data/workbook-import.js";
import {
  baseTrashItems,
  dueTrashItems,
  itemBaseId,
  orderForPurge,
  purgeItem,
  type PurgeTarget,
} from "./data/trash.js";
import { recordExport } from "./data/export-audit.js";
import { EXPORT_MIME, exportTable } from "./data-transfer.js";
import {
  type JobOutcome,
  jobPause,
  type JobProgress,
  type JobRow,
  type JobRunner,
  JobStoppedAfter,
  noteRun,
} from "./jobs.js";
import { publishCatalog } from "./realtime/channels.js";
import { type FileStore, readFile as readStoredFile } from "./files/index.js";
import { localFolder } from "./files/local-folder.js";
import type { downloadOutbound } from "./outbound/index.js";
import { ZipReader } from "./data/zip.js";
import { readImportFileIsolated } from "./import-isolated.js";
import { RefusedLines } from "./data/refused-lines.js";
import { exportKey } from "./storage.js";
import { airtableFiles } from "./data/airtable-files.js";
import { readAirtableBase } from "./data/airtable-import.js";
import { decryptSecret } from "./auth/crypto.js";
import { madeNamesFor, readGateSettings } from "./settings.js";
import {
  exportCeiling,
  importCeiling,
  type RowsFixed,
} from "./row-ceilings.js";
import { writeAccountDataFile } from "./data/account-export.js";
import { recordAuthEvent } from "./auth/auth-events.js";
import { withPulse } from "./notify/pulse.js";

type RunnerDeps = {
  db: Database;
  bus: Bus;
  files: FileStore;
  log: (error: unknown, message: string) => void;
  /** The instance's key: it unseals a token a job carries (Airtable). */
  key?: KeyRing;
  /** How Airtable is reached: `fetch`, or a stand-in in tests. */
  airtableFetch?: typeof fetch;
  /** How the files of an Airtable base are read, or a stand-in in tests. */
  airtableDownload?: typeof downloadOutbound;
  /** The environment's attachment ceiling: it wins when set (ADR 0083). */
  envAttachmentMaxBytes?: number;
  /** The rows of a file the environment fixes: they win when set (ADR 0083). */
  rowsFixed?: RowsFixed;
};

async function attachmentCeiling(deps: RunnerDeps): Promise<number> {
  return resolveAttachmentMaxBytes(
    await readGateSettings(deps.db),
    deps.envAttachmentMaxBytes,
  );
}

/**
 * The author's current rights on the job's table. A job queued by
 * someone who has since lost access, or whose account was disabled,
 * stops here. A job a token started acts by that token, at each run:
 * within what the token was given, and not at all once it is revoked or
 * ends (ADR 0131, §5).
 */
async function activeAuthor(
  db: Database,
  job: Pick<JobRow, "userId" | "tokenId">,
): Promise<{ userId: string; bindings: Binding[] }> {
  if (!job.userId) throw new AppError("access_denied");
  const author = await db
    .selectFrom("users")
    .select(["id", "disabledAt", isAdminOf("users.id").as("isAdmin")])
    .where("id", "=", job.userId)
    .executeTakeFirst();
  if (!author || author.disabledAt) throw new AppError("access_denied");
  const scope = job.tokenId
    ? await liveTokenScope(db, job.tokenId, job.userId)
    : undefined;
  if (scope === null) throw new AppError("access_denied");
  // Without a token, a job is what its author asked for from their own
  // session: it reads the bases they have open as an administrator, as
  // their pages do, and only while the opening lasts (ADR 0074).
  const { bindings } = await reachOf(
    db,
    scope ? { token: scope, userId: author.id } : { session: author },
  );
  return { userId: author.id, bindings };
}

/**
 * A job that makes a base asks, as it runs, what making one asks then: an
 * instance that keeps bases to its administrators refuses anyone else.
 */
async function assertMayMakeBase(db: Database, userId: string): Promise<void> {
  if ((await readGateSettings(db)).baseCreation !== "admins") return;
  if (!holds(await loadInstanceFlags(db, userId), "bases.create")) {
    throw new AppError("base_creation_restricted");
  }
}

/** A base's snapshot carries its rows: the base's and an export. */
function canSnapshot(role: Grant | null): boolean {
  return granted(role, "base.manage") && granted(role, "data.export");
}

export async function authorTable(
  db: Database,
  job: Pick<JobRow, "userId" | "tokenId">,
  tableId: string,
  permission: Permission,
): Promise<{ userId: string; table: TableRow; bindings: Binding[] }> {
  const { userId, bindings } = await activeAuthor(db, job);
  // A table in the trash, or in a base in the trash, is gone for a job.
  const table = await findLiveTable(db, tableId);
  if (!table) throw new AppError("unknown_table");
  if (
    !granted(effectiveTableRole(bindings, table.id, table.baseId), permission)
  ) {
    throw new AppError("access_denied");
  }
  return { userId, table, bindings };
}

function catalogChanged(deps: RunnerDeps, baseId: string): Promise<void> {
  return publishCatalog(deps.bus, baseId, (error) =>
    deps.log(error, "realtime publish failed"),
  );
}

/** A line of an import's report, as the checkpoint keeps it. */
const importErrorSchema = z.object({
  line: z.int(),
  column: z.string(),
  value: z.string(),
  message: z.enum(["Invalid value", "Row locked", "Refused"]),
  code: z.string().optional(),
  detail: z.string().optional(),
});

const importLinesSchema = z.object({
  line: z.int().min(0),
  inserted: z.int().min(0),
  failed: z.int().min(0),
  emptyFormulas: z.int().min(0),
  errors: z.array(importErrorSchema),
});

/**
 * Where an import stands (ADR 0149): whether it can be taken up again,
 * the columns it made, and the lines done of one that only adds rows, or
 * the rows one by key has written, all its runs together.
 * Into a client's table (ADR 0236), `writing` is the transaction about to
 * commit there: where the import stands once it has, and the writes whose
 * trail tells whether it did.
 */
const importCheckpointSchema = z.object({
  resumable: z.boolean(),
  created: z.array(z.string()).optional(),
  lines: importLinesSchema.optional(),
  written: z
    .object({ inserted: z.int().min(0), updated: z.int().min(0) })
    .optional(),
  writing: z
    .object({
      from: z.int().min(0),
      lines: importLinesSchema,
      writes: z.array(z.uuid()).min(1),
    })
    .optional(),
});
type ImportJobCheckpoint = z.infer<typeof importCheckpointSchema>;

/** An import's note once its last transaction is settled, at `lines`. */
function settledAt(
  checkpoint: ImportJobCheckpoint,
  lines: ImportCheckpoint | undefined,
): ImportJobCheckpoint {
  return {
    resumable: checkpoint.resumable,
    ...(checkpoint.created ? { created: checkpoint.created } : {}),
    ...(lines ? { lines } : {}),
  };
}

const runImport =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress }) => {
    const input = importJobInputSchema.parse(job.input);
    const { userId, table, bindings } = await authorTable(
      deps.db,
      job,
      input.tableId,
      "data.import",
    );
    // Taken up again where it stood, as its last attempt noted (ADR 0149).
    const saved =
      job.checkpoint === null
        ? undefined
        : importCheckpointSchema.safeParse(job.checkpoint);
    if (saved && !saved.success) throw new AppError("job_not_retryable");
    // By key, it is taken up from its start: each line finds its row,
    // until a line with no key adds one. One that only adds rows says the
    // lines it kept: in each batch's transaction in TableurDB's own
    // database, around each one of a client's (ADR 0236).
    const byLine = !importKeyed(input.mapping, input.upsertSource);
    const resumable = saved?.data.resumable ?? true;
    let checkpoint: ImportJobCheckpoint = { ...saved?.data, resumable };
    const note = async (next: ImportJobCheckpoint, tx: AuditTx | Database) => {
      checkpoint = next;
      await noteRun(tx, job, checkpoint);
    };
    await note(checkpoint, deps.db);
    // It stopped between a client's commit and the note of it: the trail
    // of that transaction's writes says which lines are in. Nothing tells
    // of one that stopped as it committed, and its author is told which
    // lines to look for.
    const { writing } = checkpoint;
    if (writing) {
      const outcome = await writesOutcome(deps.db, writing.writes);
      if (outcome === "unknown") {
        await note({ ...checkpoint, resumable: false }, deps.db);
        throw new AppError(
          "import_lines_unsure",
          `${String(writing.from)}–${String(writing.lines.line)}`,
        );
      }
      await note(
        settledAt(
          checkpoint,
          outcome === "kept" ? writing.lines : checkpoint.lines,
        ),
        deps.db,
      );
    }
    // Taken up again, "drop the file again" would add its lines twice.
    const fileGone = async (error: unknown): Promise<never> => {
      if (
        saved &&
        error instanceof AppError &&
        error.code === "unknown_import"
      ) {
        await note({ ...checkpoint, resumable: false }, deps.db);
        throw new AppError("import_file_gone", { cause: error });
      }
      throw error;
    };
    const staged = await loadStagedImport(
      deps.db,
      input.importId,
      userId,
    ).catch(fileGone);
    // Field and row rules may have changed since the job was queued.
    const scopeOf = async (reader: readonly Binding[]) => {
      const { engine } = await readerEngine(deps.db, table.id, {
        userId,
        bindings: reader,
      });
      assertFieldsWritable(
        engine,
        input.mapping.flatMap((entry) => (entry.column ? [entry.column] : [])),
      );
      return engine;
    };
    await scopeOf(bindings);
    const people = await listCollaborators(deps.db, table.baseId);
    const folder = await localFolder("import");
    const refusedPath = join(folder.path, "refused");
    const refused = new RefusedLines(refusedPath, staged.shape.headers);
    let read = 0;
    // Taken up again, it already kept these.
    const before = checkpoint.written ?? { inserted: 0, updated: 0 };
    let written = byLine
      ? { inserted: checkpoint.lines?.inserted ?? 0, updated: 0 }
      : before;
    const withBefore = (now: { inserted: number; updated?: number }) => ({
      inserted: before.inserted + now.inserted,
      updated: before.updated + (now.updated ?? 0),
    });
    try {
      // The file is read from local disk as rows are written (ADR 0064).
      const path = join(folder.path, "upload");
      await copyStagedImport(deps.db, deps.files, staged, path).catch(fileGone);
      const maxRows = await importCeiling(deps.db, deps.rowsFixed);
      const source: ImportSource = {
        headers: staged.shape.headers,
        total: staged.shape.total,
        batches: () =>
          readImportFileIsolated(staged.shape, path, IMPORT_BATCH, maxRows),
        guarded: carriesGuard(staged.shape.format),
      };
      const write = () =>
        importIntoTable(deps.db, {
          userId,
          table,
          source,
          mapping: input.mapping,
          upsertSource: input.upsertSource,
          addOptions: input.addOptions,
          canManage: roleGrants(
            effectiveTableRole(bindings, table.id, table.baseId),
            "schema.manage",
          ),
          reason: input.reason,
          created: checkpoint.created ?? input.created,
          // Not taken up while its columns are being made: one made and not
          // yet noted would be made again.
          onColumns: (names, done) =>
            note(
              {
                ...checkpoint,
                created: [...names],
                resumable: done && resumable,
              },
              deps.db,
            ),
          onUnkeyed: () => note({ ...checkpoint, resumable: false }, deps.db),
          ...(byLine && checkpoint.lines ? { resume: checkpoint.lines } : {}),
          // One by key notes no line, which it does not go on from: the
          // rows it wrote, for who is told that it stopped.
          checkpoint: (tx, lines: ImportCheckpoint) =>
            note(
              byLine
                ? settledAt(checkpoint, lines)
                : { ...checkpoint, written: withBefore(lines) },
              tx,
            ),
          ...(byLine && table.storage === "external"
            ? {
                committing: ({ from, lines, writes }) =>
                  note(
                    {
                      ...checkpoint,
                      writing: { from, lines, writes: [...writes] },
                    },
                    deps.db,
                  ),
              }
            : {}),
          ...(input.decimalMark ? { decimalMark: input.decimalMark } : {}),
          ...(input.dayOrder ? { dayOrder: input.dayOrder } : {}),
          ...(input.timeZone ? { timeZone: input.timeZone } : {}),
          people: peopleByName(people),
          onProgress: async (done, total) => {
            read = done;
            await progress(done, total);
          },
          onWritten: (counts) => {
            written = byLine ? counts : withBefore(counts);
          },
          onRefused: (lines) => refused.add(lines),
          ...(input.stripTextGuard ? { stripTextGuard: true } : {}),
          eventKey: `job:${job.id}`,
          ...(input.asOf === undefined ? {} : { asOf: input.asOf }),
          rowScope: async () =>
            scopeOf(
              (await authorTable(deps.db, job, input.tableId, "data.import"))
                .bindings,
            ),
          bindings,
        });
      const result = byLine
        ? await write()
        : await inTurn(deps.db, table.id, write, () =>
            progress(0, staged.shape.total),
          );
      await dropStagedImport(deps.db, deps.files, input.importId);
      if (input.created || result.createdColumns > 0) {
        await catalogChanged(deps, table.baseId);
      }
      const kept = await refused.end();
      if (kept === 0) return { result: { ...result } };
      const fileKey = exportKey(job.id);
      try {
        await deps.files.putFile(fileKey, {
          body: createReadStream(refusedPath),
          size: (await stat(refusedPath)).size,
          contentType: "application/json; charset=utf-8",
        });
      } catch (error) {
        // Its rows are in: only the way to have the others back is lost.
        deps.log(error, "import's refused lines not kept");
        return { result: { ...result } };
      }
      return {
        fileKey,
        result: {
          ...result,
          refused: { lines: kept, filename: staged.filename },
        },
      };
    } catch (error) {
      // The same file would meet the same table: nothing to try again.
      if (error instanceof AppError && error.code === "key_too_many_rows") {
        await note({ ...checkpoint, resumable: false }, deps.db);
      }
      // Each batch commits alone: a failure, an interruption or a cancel
      // says what is already in.
      if (written.inserted + written.updated === 0) throw error;
      throw new JobStoppedAfter(error, { ...written });
    } finally {
      await refused.close();
      await folder.remove();
      // A cancelled import keeps the batches it wrote: tabs reload them.
      if (read > 0) {
        await announceRows(deps, table.id, "refresh", []);
      }
    }
  };

const runExport =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress }) => {
    const input = exportJobInputSchema.parse(job.input);
    const { userId, table, bindings } = await authorTable(
      deps.db,
      job,
      input.tableId,
      "data.export",
    );
    // Taken before the rows: a rule changed while they are read refuses
    // the file rather than serving what it now hides.
    const rulesPrint = await readerRulesPrint(
      deps.db,
      { userId, bindings: takingOut(bindings) },
      table.id,
    );
    // Written to a local file as the rows are read, then streamed to the
    // store: no page is held once written.
    const folder = await localFolder("export");
    try {
      const path = join(folder.path, "export");
      const { format, ...query } = input;
      const options = {
        path,
        maxRows: await exportCeiling(deps.db, deps.rowsFixed),
        onProgress: progress,
      };
      const { size, ...held } =
        format === "zip"
          ? await exportViewFiles(
              deps,
              { userId, bindings: takingOut(bindings) },
              table.id,
              query,
              options,
            )
          : await exportTable(
              deps,
              { userId, bindings },
              table,
              { ...query, format },
              options,
            );
      const key = exportKey(job.id);
      await deps.files.putFile(key, {
        body: createReadStream(path),
        size,
        contentType: format === "zip" ? "application/zip" : EXPORT_MIME[format],
      });
      await recordExport(deps.db, {
        userId,
        tableId: table.id,
        source: "web",
        export: {
          kind: format === "zip" ? "files" : "view",
          format,
          rows: held.rows,
          ...(input.viewId ? { viewId: input.viewId } : {}),
        },
      });
      return {
        fileKey: key,
        result: {
          ...held,
          format,
          filename: `${filenameOf(table.name)}.${format}`,
          size,
          ...(rulesPrint ? { rulesPrint } : {}),
        },
      };
    } finally {
      await folder.remove();
    }
  };

const runDuplicate =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress, making }) => {
    const input = duplicateJobInputSchema.parse(job.input);
    const { userId, table, bindings } = await authorTable(
      deps.db,
      job,
      input.tableId,
      "schema.manage",
    );
    const baseId = input.baseId ?? table.baseId;
    demand(roleFor(bindings, "base", table.baseId), "schema.manage");
    demand(roleFor(bindings, "base", baseId), "schema.manage");
    if (input.withData) {
      assertMayCopyRows({ userId, bindings }, table);
    }
    // Rows that leave their base are read by whoever reads the other, from
    // the first page of them: a copy that stops has let those out too.
    const leaves = input.withData && baseId !== table.baseId;
    let gone = 0;
    const tellTrail = (rows: number) =>
      recordExport(deps.db, {
        userId,
        tableId: table.id,
        source: "web",
        export: { kind: "table", format: "copy", rows, baseId },
      });
    const created = await duplicateTable(deps.db, userId, table, {
      files: deps.files,
      name: input.name,
      names: input.locale
        ? madeNames(input.locale)
        : await madeNamesFor(deps.db),
      withData: input.withData,
      into: {
        baseId,
        // The names of the rows linked leave with them: through the roles
        // that export, as in a file (ADR 0129).
        reader: { userId, bindings: leaves ? takingOut(bindings) : bindings },
      },
      onCreated: making("table"),
      onProgress: (done, total) => {
        gone = done;
        return progress(done, total);
      },
    }).catch(async (error: unknown) => {
      if (leaves && gone > 0) await tellTrail(gone);
      throw error;
    });
    if (leaves) await tellTrail(created.rows);
    await catalogChanged(deps, baseId);
    const { signaturesLeft, peopleDropped, textsCut, left } = created;
    const { filesMissing, filesNoRoom } = created;
    const report = {
      ...(signaturesLeft ? { signaturesLeft } : {}),
      ...(peopleDropped ? { peopleDropped } : {}),
      ...(textsCut ? { textsCut } : {}),
      ...(filesMissing ? { filesMissing } : {}),
      ...(filesNoRoom ? { filesNoRoom } : {}),
      ...(left.length > 0 ? { fieldsLeft: left } : {}),
    };
    return {
      result: {
        tableId: created.id,
        baseId,
        ...(Object.keys(report).length > 0 ? { report } : {}),
      },
    };
  };

/**
 * Empties chosen items, or a whole base's trash, for an author who still
 * manages the base; or, as a system job, purges what the trash no longer
 * keeps. An item that cannot go (its source is away, another object of the
 * database reads its table) keeps only itself: the rest goes, and the job
 * then fails with how many went.
 */
const purgeTrash =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress }) => {
    const input = trashPurgeJobInputSchema.parse(job.input);
    let targets: PurgeTarget[];
    if (input.due) {
      if (job.userId) throw new AppError("access_denied");
      targets = await dueTrashItems(deps.db, new Date());
    } else {
      const baseId = input.baseId;
      if (!baseId) throw new AppError("invalid_job");
      const { userId, bindings } = await activeAuthor(deps.db, job);
      demand(roleFor(bindings, "base", baseId), "base.manage");
      const items =
        input.items ?? (await baseTrashItems(deps.db, baseId, userId));
      for (const item of items) {
        if ((await itemBaseId(deps.db, item)) !== baseId) {
          throw new AppError("invalid_job");
        }
      }
      if (
        input.dropSchema &&
        !holds(await loadInstanceFlags(deps.db, userId), "bases.oversee")
      ) {
        throw new AppError("access_denied");
      }
      targets = orderForPurge(items).map((item) => ({
        ...item,
        actorId: userId,
        ...(input.dropSchema && item.kind === "base" && item.id === baseId
          ? { dropSchema: input.dropSchema }
          : {}),
      }));
    }
    await progress(0, targets.length);
    let purged = 0;
    const bases = new Set<string>();
    const failures: unknown[] = [];
    for (const [index, target] of targets.entries()) {
      try {
        const baseId = await itemBaseId(deps.db, target);
        if (await purgeItem(deps, target)) {
          purged += 1;
          if (baseId) bases.add(baseId);
        }
      } catch (error) {
        deps.log(error, "trash item not purged");
        failures.push(error);
      }
      await progress(index + 1, targets.length);
    }
    for (const baseId of bases) await catalogChanged(deps, baseId);
    // The nightly purge also removes the restore points past their date.
    if (input.due) {
      await purgeRestorePoints(deps.db, deps.files, (cause) =>
        deps.log(cause, "restore point file delete failed"),
      );
    }
    if (failures.length > 0) {
      throw new JobStoppedAfter(failures[0], { purged });
    }
    return { result: { purged } };
  };

/** The trash's purge; each night's beats for the monitors that watch it. */
const runTrashPurge = (deps: RunnerDeps): JobRunner => {
  const purge = purgeTrash(deps);
  const { db, key, log } = deps;
  return async (run) =>
    key && trashPurgeJobInputSchema.parse(run.job.input).due
      ? withPulse({ db, key, log }, "trash_purge", () => purge(run))
      : purge(run);
};

/**
 * A restore point of a base (ADR 0077): its snapshot with its data and
 * files, kept in the store and listed on the base until its date passes.
 */
const runRestorePoint =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress }) => {
    const input = restorePointJobInputSchema.parse(job.input);
    if (input.scheduled) return runAutomaticPoint(deps, input.baseId, progress);
    const { userId, bindings } = await activeAuthor(deps.db, job);
    demand(roleFor(bindings, "base", input.baseId), "base.manage");
    const made = await makeRestorePoint(
      {
        db: deps.db,
        files: deps.files,
        maxRows: await exportCeiling(deps.db, deps.rowsFixed),
      },
      {
        userId,
        baseId: input.baseId,
        ...(input.note ? { note: input.note } : {}),
        onProgress: progress,
      },
    );
    return {
      result: {
        restorePointId: made.id,
        baseId: input.baseId,
        rows: made.rows,
        size: made.size,
        files: made.files,
      },
    };
  };

/**
 * The point a base's schedule asks for (ADR 0263), in nobody's name: it
 * shows its rows to no one who could not read them. Nothing to do once the
 * schedule or the base's last table is gone, or the base in the trash.
 */
async function runAutomaticPoint(
  deps: RunnerDeps,
  baseId: string,
  onProgress: JobProgress,
): Promise<JobOutcome> {
  const schedule = await deps.db
    .selectFrom("restoreSchedules as s")
    .innerJoin("bases as b", "b.id", "s.baseId")
    .select(["s.keep", "s.setBy", "s.nextRunAt"])
    .where("s.baseId", "=", baseId)
    .where(liveBase("b"))
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("dataTables as t")
          .select("t.id")
          .whereRef("t.baseId", "=", "b.id")
          .where(liveTable("t")),
      ),
    )
    .executeTakeFirst();
  if (!schedule) return { result: { baseId } };
  const made = await makeAutomaticPoint(
    {
      db: deps.db,
      files: deps.files,
      maxRows: await exportCeiling(deps.db, deps.rowsFixed),
      onFileError: (error) =>
        deps.log(error, "restore point file delete failed"),
    },
    {
      userId: schedule.setBy ?? ERASED_USER_ID,
      baseId,
      keep: schedule.keep,
      nextAt: schedule.nextRunAt,
      onProgress,
    },
  );
  return {
    result: made
      ? {
          restorePointId: made.id,
          baseId,
          rows: made.rows,
          size: made.size,
          files: made.files,
        }
      : { baseId, unchanged: true },
  };
}

/**
 * A base read back from one of its restore points, as a new base: the
 * person who asks manages the base it was made of.
 */
const runRestoreBase =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress, making }) => {
    const input = restoreBaseJobInputSchema.parse(job.input);
    const { userId, bindings } = await activeAuthor(deps.db, job);
    const point = await findRestorePoint(deps.db, input.restorePointId);
    // Its rows come back in a new base its author owns: an export.
    if (
      !["base.manage" as const, "data.export" as const].every((asked) =>
        granted(roleFor(bindings, "base", point.baseId), asked),
      )
    ) {
      throw new AppError("access_denied");
    }
    const created = await restoreFromPoint(
      {
        db: deps.db,
        files: deps.files,
        maxRows: await importCeiling(deps.db, deps.rowsFixed),
        maxFileBytes: await attachmentCeiling(deps),
        names: await madeNamesFor(deps.db),
      },
      {
        userId,
        restorePointId: input.restorePointId,
        ...(input.name ? { name: input.name } : {}),
        onCreated: making("base"),
        onProgress: progress,
      },
    );
    await recordExport(deps.db, {
      userId,
      source: "web",
      export: {
        kind: "restore_point",
        format: "copy",
        rows: point.rows,
        baseId: point.baseId,
      },
    });
    await catalogChanged(deps, created.baseId);
    return { result: { baseId: created.baseId, report: created.report } };
  };

const runExportSnapshot =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress }) => {
    const input = exportSnapshotJobInputSchema.parse(job.input);
    const { userId, bindings } = await activeAuthor(deps.db, job);
    if (!canSnapshot(roleFor(bindings, "base", input.baseId))) {
      throw new AppError("access_denied");
    }
    const base = await deps.db
      .selectFrom("bases")
      .select(["id", "name"])
      .where("id", "=", input.baseId)
      .where(liveBase())
      .executeTakeFirst();
    if (!base) throw new AppError("unknown_base");
    // There is always a file store now: disk by default (ADR 0010).
    const fileKey = exportKey(job.id);
    const folder = await localFolder("snapshot");
    try {
      // With data, an archive written to a local file as the rows are
      // read, then streamed to the store.
      const written = await writeBaseSnapshot(
        deps.db,
        deps.files,
        input.baseId,
        {
          withData: input.withData,
          folder: folder.path,
          maxRows: await exportCeiling(deps.db, deps.rowsFixed),
          onProgress: progress,
        },
      );
      const packed = written.packed;
      let size: number;
      if (packed.kind === "json") {
        await deps.files.put(
          fileKey,
          packed.bytes,
          "application/json; charset=utf-8",
        );
        size = packed.bytes.length;
      } else {
        await deps.files.putFile(fileKey, {
          body: createReadStream(packed.path),
          size: packed.size,
          contentType: "application/zip",
        });
        size = packed.size;
      }
      await recordExport(deps.db, {
        userId,
        source: "web",
        export: {
          kind: "base",
          format: packed.kind,
          rows: written.rows,
          baseId: base.id,
        },
      });
      return {
        fileKey,
        result: {
          rows: written.rows,
          format: packed.kind,
          filename: packed.filename,
          size,
          files: written.files,
          baseId: base.id,
          baseName: base.name,
        },
      };
    } finally {
      await folder.remove();
    }
  };

const runImportSnapshot =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress, making }) => {
    const input = importSnapshotJobInputSchema.parse(job.input);
    const { userId } = await activeAuthor(deps.db, job);
    await assertMayMakeBase(deps.db, userId);
    const maxRows = await importCeiling(deps.db, deps.rowsFixed);
    const opened = await openStagedSnapshot(
      deps.db,
      deps.files,
      input.snapshotId,
      userId,
      maxRows,
    );
    await keepStagedSnapshot(deps.db, input.snapshotId);
    try {
      // The whole file first: a damaged one makes no base at all.
      await opened.verify(() => progress(0, null));
      const created = await importBaseSnapshot(
        deps.db,
        deps.files,
        userId,
        opened.snapshot,
        {
          name: input.name,
          place: { workspaceId: input.workspaceId },
          onCreated: making("base"),
          onProgress: progress,
          restoreMembers: input.restoreMembers,
          readFile: opened.readFile,
          readLines: opened.readLines,
          maxRows,
          maxFileBytes: await attachmentCeiling(deps),
          names: await madeNamesFor(deps.db),
        },
      );
      await dropStagedSnapshot(deps.db, deps.files, input.snapshotId);
      await catalogChanged(deps, created.baseId);
      return { result: { baseId: created.baseId, report: created.report } };
    } finally {
      await opened.close();
    }
  };

/**
 * A workbook as a new base (ADR 0078): a table for each chosen sheet,
 * its rows written as they are read. A failure, or a cancel, removes the
 * base begun and leaves the staged file to its deadline (ADR 0169), for its
 * author to ask for it again.
 */
const runImportWorkbook =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress, making }) => {
    const input = importWorkbookJobInputSchema.parse(job.input);
    const { userId } = await activeAuthor(deps.db, job);
    await assertMayMakeBase(deps.db, userId);
    const made = await importWorkbook(
      {
        db: deps.db,
        files: deps.files,
        maxRows: await importCeiling(deps.db, deps.rowsFixed),
        names: await madeNamesFor(deps.db),
      },
      {
        userId,
        importId: input.importId,
        name: input.name,
        workspaceId: input.workspaceId,
        sheets: input.sheets,
        ...(input.timeZone ? { timeZone: input.timeZone } : {}),
        eventKey: `job:${job.id}`,
        onCreated: making("base"),
        onProgress: progress,
      },
    );
    await dropStagedWorkbook(deps.db, deps.files, input.importId);
    await catalogChanged(deps, made.baseId);
    return { result: { baseId: made.baseId, report: made.report } };
  };

/**
 * An Airtable base as a new base: read through Airtable's Web API with
 * the token its author gave, converted to a snapshot, built by the
 * snapshot import, its files read as their table is filled (ADR 0312). The
 * report names what did not come over as it was.
 * The token leaves the job's input when the job ends, however it ends.
 */
const runImportAirtable =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress, making }) => {
    const input = importAirtableJobInputSchema.parse(job.input);
    try {
      const { userId } = await activeAuthor(deps.db, job);
      await assertMayMakeBase(deps.db, userId);
      if (!input.token || !deps.key)
        throw new AppError("airtable_unauthorized");
      const token = decryptSecret(
        Buffer.from(input.token.ciphertext, "base64"),
        Buffer.from(input.token.nonce, "base64"),
        deps.key,
        "job-token",
      );
      // One scale for both phases, so the bar never steps back: reading
      // fills [0, 500], building [500, 1000], each by its own share done.
      let reached = 0;
      const share = (offset: number, done: number, total: number | null) => {
        reached =
          offset + Math.round(500 * Math.min(1, total ? done / total : 0));
        return progress(reached, 1_000);
      };
      const airtable = await readAirtableBase(token, input.airtableBaseId, {
        onProgress: (done, total) => share(0, done, total),
        ...(deps.airtableFetch ? { fetcher: deps.airtableFetch } : {}),
      });
      const names = await madeNamesFor(deps.db);
      const { snapshot, report, files, left } = airtableToSnapshot({
        name: input.name ?? "Airtable",
        tables: airtable.tables,
        records: airtable.records,
        names,
        withFiles: input.files,
      });
      const maxRows = await importCeiling(deps.db, deps.rowsFixed);
      const maxFileBytes = await attachmentCeiling(deps);
      const folder = await localFolder("import");
      // A cancel is heard during a wait too.
      const pause = jobPause(() => progress(reached, 1_000), deps.log);
      const reading = airtableFiles({
        files,
        addresses: airtable.fileAddresses,
        folder: folder.path,
        onLeft: left.add,
        onUnread: (error) => deps.log(error, "airtable file not read"),
        pause,
        ...(deps.airtableDownload ? { download: deps.airtableDownload } : {}),
      });
      const created = await importBaseSnapshot(
        deps.db,
        deps.files,
        userId,
        snapshot,
        {
          ...(input.name ? { name: input.name } : {}),
          place: { workspaceId: input.workspaceId },
          onCreated: making("base"),
          onProgress: (done, total) => share(500, done, total),
          maxRows,
          readFile: reading.read,
          onFileLeft: reading.refused,
          pause,
          filesAtOnce: ceilingOf("import.files_at_once"),
          // A file is stored once for each table that names it.
          fileCount: [...files.values()].reduce(
            (sum, file) => sum + file.heldBy.size,
            0,
          ),
          maxFileBytes,
          names,
        },
      ).finally(folder.remove);
      await catalogChanged(deps, created.baseId);
      return {
        result: {
          baseId: created.baseId,
          tables: snapshot.tables.length,
          rows: snapshot.tables.reduce(
            (sum, table) => sum + (table.rows?.length ?? 0),
            0,
          ),
          files: created.report.files,
          // The files left first: they are still in Airtable alone.
          report: [...left.report(), ...report].slice(0, 500),
        },
      };
    } finally {
      await deps.db
        .updateTable("jobs")
        .set({ input: sql`input - 'token'` })
        .where("id", "=", job.id)
        .execute();
    }
  };

/** Units of a base copy's progress: reading, then writing, half each. */
const DUPLICATE_SCALE = 1_000;

/**
 * Copies a base for an author who still manages it: its snapshot, read
 * into a new base, with the files its cells name, read straight from the
 * store. People in user cells stay when they are members of the copy,
 * which starts with its author alone: giving the original's members their
 * roles back would skip its table roles and field rules. A half-made copy
 * goes away with the job.
 */
const runDuplicateBase =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress, making }) => {
    const input = duplicateBaseJobInputSchema.parse(job.input);
    const { userId, bindings } = await activeAuthor(deps.db, job);
    // A copy with its rows is the base's and an export, as its snapshot is.
    if (
      !(
        input.withData
          ? (["base.manage", "data.export"] as const)
          : (["base.manage"] as const)
      ).every((asked) =>
        granted(roleFor(bindings, "base", input.baseId), asked),
      )
    ) {
      throw new AppError("access_denied");
    }
    // Reading the base is the first half of the work, writing the copy
    // the second; each counts in its own units, so both report a share.
    const half =
      (offset: number) =>
      (done: number, total: number | null): Promise<void> =>
        total === null || total <= 0
          ? progress(offset, DUPLICATE_SCALE)
          : progress(
              offset +
                Math.round(
                  ((DUPLICATE_SCALE / 2) * Math.min(done, total)) / total,
                ),
              DUPLICATE_SCALE,
            );
    // The copy is a snapshot written to a local file and read back, its
    // files left in the store, where both bases find them by their key.
    const maxRows = Math.min(
      await exportCeiling(deps.db, deps.rowsFixed),
      await importCeiling(deps.db, deps.rowsFixed),
    );
    const folder = await localFolder("snapshot");
    try {
      const written = await writeBaseSnapshot(
        deps.db,
        deps.files,
        input.baseId,
        {
          withData: input.withData,
          folder: folder.path,
          maxRows,
          embedFiles: false,
          keepRowState: true,
          onProgress: half(0),
        },
      );
      const archive =
        written.packed.kind === "zip"
          ? await ZipReader.open(written.packed.path, {
              // Each table's rows, and its comments.
              maxEntries: 2 * MAX_SNAPSHOT_TABLES + 1,
            })
          : undefined;
      const created = await importBaseSnapshot(
        deps.db,
        deps.files,
        userId,
        written.snapshot,
        {
          name: input.name,
          place: { besideBaseId: input.baseId },
          onCreated: making("base"),
          onProgress: half(DUPLICATE_SCALE / 2),
          ...(archive
            ? {
                readLines: (key: string) =>
                  readSnapshotLines(archive, key, { own: true }),
                readComments: (key: string) =>
                  readSnapshotComments(archive, key),
              }
            : {}),
          keepRowState: true,
          maxRows,
          // The snapshot names each file by its key in this store.
          readFile: async (key, maxBytes) =>
            (await readStoredFile(deps.files, key, maxBytes))?.bytes,
          maxFileBytes: await attachmentCeiling(deps),
          names: await madeNamesFor(deps.db),
        },
      );
      // Its tables alone are not its rows.
      if (input.withData) {
        await recordExport(deps.db, {
          userId,
          source: "web",
          export: {
            kind: "base",
            format: "copy",
            rows: written.rows,
            baseId: input.baseId,
          },
        });
      }
      await catalogChanged(deps, created.baseId);
      return { result: { baseId: created.baseId, report: created.report } };
    } finally {
      await folder.remove();
    }
  };

const runAccountExport =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress }) => {
    const input = accountExportJobInputSchema.parse(job.input);
    const { userId: actorId } = await activeAuthor(deps.db, job);
    const admin = await loadInstanceFlags(deps.db, actorId);
    if (!holds(admin, "accounts.control") || admin.disabledAt !== null) {
      throw new AppError("access_denied");
    }
    const folder = await localFolder("export");
    try {
      const path = join(folder.path, "account.json");
      const written = await writeAccountDataFile(
        deps.db,
        input.userId,
        path,
        progress,
      );
      const fileKey = exportKey(job.id);
      await deps.files.putFile(fileKey, {
        body: createReadStream(path),
        size: written.size,
        contentType: "application/json; charset=utf-8",
      });
      await recordAuthEvent(deps.db, {
        action: "account_data_exported",
        userId: input.userId,
        actorId,
        method: "admin",
      });
      const filename = `account-export-${filenameOf(written.displayName)}.json`;
      return {
        fileKey,
        result: {
          format: "json",
          filename,
          size: written.size,
          userId: input.userId,
          writes: written.counts.writes,
          comments: written.counts.comments,
          accountEvents: written.counts.signIns,
        },
      };
    } finally {
      await folder.remove();
    }
  };

/** A field of a large table converted by batches (ADR 0116). */
const runConvertColumn =
  (deps: RunnerDeps): JobRunner =>
  async ({ job, progress }) => {
    const input = convertColumnJobInputSchema.parse(job.input);
    const { userId, table } = await authorTable(
      deps.db,
      job,
      input.tableId,
      "schema.manage",
    );
    // A rule given since it was asked holds as it would have then.
    const bindings = await loadBindings(deps.db, userId);
    await assertRulesHold(deps.db, { userId, bindings }, table, input);
    const { converted, lost } = await runConversion(deps.db, {
      userId,
      table,
      job,
      progress,
      writesWhole: writesWhole(bindings, table, input.name),
      // What somebody saved since it was asked, or since it failed, stays.
      allowed: async (db) => {
        const reader = { userId, bindings };
        await assertFieldAsOpened(db, reader, table, input, input.opened);
        return {};
      },
    });
    await catalogChanged(deps, table.baseId);
    return { result: { tableId: table.id, converted, lost } };
  };

/**
 * What each kind of job asks of its author when it runs, as their roles
 * stand then: a job that may no longer run ends refused.
 */
export const JOB_ASKS: Record<JobKind, Declaration> = {
  import: { asks: ["data.import"], also: ["schema.manage"] },
  export: { asks: ["data.export"] },
  duplicate_table: { asks: ["schema.manage"], also: ["data.export"] },
  trash_purge: {
    exception: "instance",
    also: ["base.manage", "bases.oversee"],
  },
  export_snapshot: { asks: ["base.manage", "data.export"] },
  import_snapshot: { asks: ["bases.create"] },
  import_airtable: { asks: ["bases.create"] },
  duplicate_base: { asks: ["base.manage"], also: ["data.export"] },
  restore_point: { asks: ["base.manage"] },
  restore_base: { asks: ["base.manage", "data.export"] },
  import_workbook: { asks: ["bases.create"] },
  account_export: { asks: ["accounts.control"] },
  convert_column: { asks: ["schema.manage"] },
};

export function jobRunners(deps: RunnerDeps): Record<JobKind, JobRunner> {
  return {
    import: runImport(deps),
    export: runExport(deps),
    duplicate_table: runDuplicate(deps),
    trash_purge: runTrashPurge(deps),
    export_snapshot: runExportSnapshot(deps),
    import_snapshot: runImportSnapshot(deps),
    import_airtable: runImportAirtable(deps),
    duplicate_base: runDuplicateBase(deps),
    restore_point: runRestorePoint(deps),
    restore_base: runRestoreBase(deps),
    import_workbook: runImportWorkbook(deps),
    account_export: runAccountExport(deps),
    convert_column: runConvertColumn(deps),
  };
}
