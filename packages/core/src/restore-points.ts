import { backupScheduleSchema } from "./backups";
import { ceilingOf } from "./limits";
import { z } from "zod";
import { labelSchema } from "./names";

/**
 * A base's restore points (ADR 0077): its snapshot, rows and files
 * included, kept in the instance's store for as long as the instance keeps
 * them (`restorePointDays`), listed on the base's page, and read back into
 * a new base in one step.
 */

/** Restore points made by hand that one base keeps at once. */
export const MAX_RESTORE_POINTS = ceilingOf("restore.points_per_base");

/** Restore points made by the base itself that it keeps at once, at most. */
export const MAX_AUTOMATIC_POINTS = ceilingOf(
  "restore.automatic_points_per_base",
);

/** What the person who made it says about a restore point. */
const restorePointNoteSchema = z.string().trim().min(1).max(200);

/** A restore point asked for by a person. */
export const restorePointInputSchema = z
  .object({ baseId: z.uuid(), note: restorePointNoteSchema.optional() })
  .strict();

/** The job that makes one: `scheduled` when its base's schedule asked. */
export const restorePointJobInputSchema = restorePointInputSchema.extend({
  scheduled: z.literal(true).optional(),
});

/** When a base makes a restore point by itself, and how many it keeps. */
export const restoreScheduleSchema = backupScheduleSchema.extend({
  keep: z.int().min(1).max(MAX_AUTOMATIC_POINTS).default(7),
});

export type RestoreSchedule = z.output<typeof restoreScheduleSchema>;

/** A base's schedule, or null for points made by hand alone. */
export const setRestoreScheduleInputSchema = z
  .object({ baseId: z.uuid(), schedule: restoreScheduleSchema.nullable() })
  .strict();

/** How the last point a base made by itself ended. */
export const RESTORE_OUTCOMES = ["made", "unchanged", "failed"] as const;
export type RestoreOutcome = (typeof RESTORE_OUTCOMES)[number];

export const restoreBaseJobInputSchema = z
  .object({ restorePointId: z.uuid(), name: labelSchema.optional() })
  .strict();

export const listRestorePointsInputSchema = z
  .object({ baseId: z.uuid() })
  .strict();

export const restorePointIdInputSchema = z
  .object({ restorePointId: z.uuid() })
  .strict();

/** A restore point as its base's page lists it. */
export type RestorePoint = {
  id: string;
  baseId: string;
  createdAt: string;
  expiresAt: string;
  createdBy: { id: string; name: string } | null;
  size: number;
  rows: number;
  files: number;
  note: string | null;
  /** Made by the base's schedule, and given up for a newer one. */
  automatic: boolean;
};
