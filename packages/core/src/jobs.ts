import { z } from "zod";
import { LOCALES } from "./locales";
import { columnNameSchema, labelSchema } from "./names";
import {
  importIdSchema,
  importMappingSchema,
  linkedFromSchema,
  reasonSchema,
  updateColumnInputSchema,
  VIEW_EXPORTS,
} from "./schemas";
import {
  duplicateBaseJobInputSchema,
  exportSnapshotJobInputSchema,
  importSnapshotJobInputSchema,
} from "./snapshot";
import {
  restoreBaseJobInputSchema,
  restorePointJobInputSchema,
} from "./restore-points";
import { rowsBehindSchema } from "./rows-behind";
import { trashPurgeJobInputSchema } from "./trash";
import { pageSettingsSchema } from "./view-config";
import { importWorkbookJobInputSchema } from "./workbook";

/**
 * Background jobs: long imports, exports, and copies run in a worker
 * instead of the request, and report their progress to their author.
 */
export const JOB_KINDS = [
  "import",
  "export",
  "duplicate_table",
  "trash_purge",
  "export_snapshot",
  "import_snapshot",
  "import_airtable",
  "duplicate_base",
  "restore_point",
  "restore_base",
  "import_workbook",
  "account_export",
  "convert_column",
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const JOB_STATUSES = [
  "queued",
  "running",
  "done",
  "failed",
  "cancelled",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** A running job holds its lease this long without a heartbeat. */
export const JOB_LEASE_MS = 2 * 60_000;
export const JOB_HEARTBEAT_MS = 30_000;
/**
 * How many runs a job may have before one that is interrupted waits for its
 * author: a job that ends its own process stops ending it.
 */
export const JOB_RUNS = 3;
/** Progress is written and published at most this often. */
export const JOB_PROGRESS_INTERVAL_MS = 1_000;
export function isActiveJob(status: JobStatus): boolean {
  return status === "queued" || status === "running";
}

/** Share of the work done, from 0 to 1, or null while the total is unknown. */
export function jobFraction(done: number, total: number | null): number | null {
  if (total === null || total <= 0) return null;
  return Math.min(1, Math.max(0, done / total));
}

/**
 * Whether a progress report is worth writing: the first one, the last
 * one, or one at least `JOB_PROGRESS_INTERVAL_MS` after the previous.
 */
export function progressDue(
  last: number | undefined,
  now: number,
  done: number,
  total: number | null,
): boolean {
  if (last === undefined) return true;
  if (total !== null && done >= total) return true;
  return now - last >= JOB_PROGRESS_INTERVAL_MS;
}

export const exportJobInputSchema = z
  .object({
    tableId: z.uuid(),
    viewId: z.uuid().optional(),
    format: z.enum(VIEW_EXPORTS).default("csv"),
    search: z.string().trim().min(1).max(200).optional(),
    timeZone: z.string().max(64).optional(),
    /**
     * What the page holds of the view's settings, as a print takes them
     * (`withPageSettings`): the file holds what the page shows.
     */
    settings: pageSettingsSchema.optional(),
    linkedFrom: linkedFromSchema.optional(),
    behind: rowsBehindSchema.optional(),
  })
  .strict();

export type ExportJobInput = z.infer<typeof exportJobInputSchema>;

/**
 * An administrator's person-data archive for one account (ROADMAP #32).
 * The job writes the file under the administrator who asked.
 */
export const accountExportJobInputSchema = z
  .object({
    userId: z.uuid(),
  })
  .strict();

export type AccountExportJobInput = z.infer<typeof accountExportJobInputSchema>;

export const duplicateJobInputSchema = z
  .object({
    tableId: z.uuid(),
    /** The base the copy goes to, when it is not the table's. */
    baseId: z.uuid().optional(),
    /** Left out, the copy takes the first free name as it is made. */
    name: labelSchema.optional(),
    /** The language of that name: whoever asked for the copy's. */
    locale: z.enum(LOCALES).optional(),
    withData: z.boolean(),
  })
  .strict();
/**
 * An import as the worker runs it: the target table already exists, and
 * `created` names the columns made with it, in mapping order.
 */
export const importJobInputSchema = z
  .object({
    importId: importIdSchema,
    tableId: z.uuid(),
    mapping: z.array(importMappingSchema).min(1).max(200),
    upsertSource: z.int().min(0).max(199).optional(),
    addOptions: z.boolean(),
    reason: reasonSchema.optional(),
    created: z.array(columnNameSchema).max(200).optional(),
    decimalMark: z.enum([".", ","]).optional(),
    dayOrder: z.enum(["day-first", "month-first"]).optional(),
    timeZone: z.string().max(64).optional(),
    stripTextGuard: z.boolean().optional(),
    /**
     * The place, among the writes, of the last rename of the table's options
     * as it was asked; null before any. The file says the names of then.
     */
    asOf: z.string().regex(/^\d+$/).nullable().optional(),
  })
  .strict();
/** An Airtable base's id, as its address or the API writes it. */
const AIRTABLE_BASE = /\bapp[A-Za-z0-9]{14}\b/;

/** The base id in an Airtable address (`airtable.com/appX/...`) or alone. */
export function airtableBaseId(text: string): string | undefined {
  return AIRTABLE_BASE.exec(text)?.[0];
}

/** What a person gives to import an Airtable base. */
export const startAirtableImportInputSchema = z
  .object({
    /** The base's address, or its id (`app…`). */
    base: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine((text) => airtableBaseId(text) !== undefined),
    /** A personal access token with `data.records:read` and `schema.bases:read`. */
    token: z
      .string()
      .trim()
      .regex(/^pat[A-Za-z0-9._-]{20,200}$/),
    name: labelSchema.optional(),
    /** Where the base is created, as for `createBase`. */
    workspaceId: z.uuid().optional(),
    /** Whether the attached files are copied; else their names come. */
    files: z.boolean().default(true),
  })
  .strict();
/**
 * An Airtable import as the worker runs it. The token is sealed with the
 * instance's key, and the job drops it when it ends.
 */
export const importAirtableJobInputSchema = z
  .object({
    airtableBaseId: z.string().regex(/^app[A-Za-z0-9]{14}$/),
    name: labelSchema.optional(),
    workspaceId: z.uuid().optional(),
    files: z.boolean().default(true),
    token: z
      .object({
        ciphertext: z.string().min(1).max(2_000),
        nonce: z.string().min(1).max(64),
      })
      .strict()
      .optional(),
  })
  .strict();
/** A field's conversion, as the person asked it, with its options settled. */
export const convertColumnJobInputSchema = updateColumnInputSchema
  .extend({
    optionRenames: z
      .array(
        z.object({
          from: z.string().min(1).max(80),
          to: z.string().min(1).max(80),
        }),
      )
      .max(200)
      .optional(),
  })
  .strict();

export const jobInputSchemas = {
  import: importJobInputSchema,
  export: exportJobInputSchema,
  duplicate_table: duplicateJobInputSchema,
  trash_purge: trashPurgeJobInputSchema,
  export_snapshot: exportSnapshotJobInputSchema,
  import_snapshot: importSnapshotJobInputSchema,
  import_airtable: importAirtableJobInputSchema,
  duplicate_base: duplicateBaseJobInputSchema,
  restore_point: restorePointJobInputSchema,
  restore_base: restoreBaseJobInputSchema,
  import_workbook: importWorkbookJobInputSchema,
  account_export: accountExportJobInputSchema,
  convert_column: convertColumnJobInputSchema,
} as const satisfies Record<JobKind, z.ZodType>;

export const jobIdInputSchema = z.object({ jobId: z.uuid() }).strict();

export const listJobsInputSchema = z
  .object({ limit: z.int().min(1).max(50).default(20) })
  .strict();
