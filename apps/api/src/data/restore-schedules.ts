/**
 * The restore points a base makes by itself (ADR 0263): each day or each
 * week, at an hour of its managers' choosing. The schedule is the base's,
 * not a person's: it goes on once whoever set it has left. Every minute what
 * is due is queued, and what has ended is written on the schedule; a point
 * that could not be made is told once, when they start to fail.
 */
import {
  nextScheduleRun,
  type RestoreOutcome,
  type RestoreSchedule,
  trimEndRun,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { queueSystemJob } from "../jobs.js";
import {
  deliverPersonNotices,
  type DeliverDeps,
} from "../notify/deliver-person.js";
import { holdersOf } from "./attributions.js";
import { withAudit } from "./audit-context.js";
import { ERASED_USER_ID } from "./erasure.js";
import { liveBase } from "./live.js";

/** Schedules one transaction takes: a night's hour is shared by many. */
const TAKEN_AT_ONCE = 20;

export type RestoreScheduleState = RestoreSchedule & {
  /** Who set it; null once their account is gone. */
  setBy: { id: string; name: string } | null;
  nextAt: string;
  /** A point is being made now. */
  running: boolean;
  /** How the last one ended; null before the first. */
  last: { at: string; outcome: RestoreOutcome; error: string | null } | null;
};

function nextOf(schedule: Omit<RestoreSchedule, "keep">, after: Date): Date {
  const { every, at, weekday, timeZone } = schedule;
  return nextScheduleRun(
    { type: "schedule", every, at, weekday, timeZone },
    after,
  );
}

/** A base's schedule and how its last point ended; null without one. */
export async function readRestoreSchedule(
  db: Database,
  baseId: string,
): Promise<RestoreScheduleState | null> {
  const row = await db
    .selectFrom("restoreSchedules as s")
    .leftJoin("users as u", "u.id", "s.setBy")
    .selectAll("s")
    .select(["u.id as setterId", "u.displayName as setterName"])
    .where("s.baseId", "=", baseId)
    .executeTakeFirst();
  if (!row) return null;
  return {
    every: row.every as RestoreSchedule["every"],
    at: row.at,
    weekday: row.weekday,
    timeZone: row.timeZone,
    keep: row.keep,
    setBy:
      row.setterId === null || row.setterId === ERASED_USER_ID
        ? null
        : { id: row.setterId, name: row.setterName ?? "" },
    nextAt: row.nextRunAt.toISOString(),
    running: row.jobId !== null,
    last:
      row.outcome && row.endedAt
        ? {
            at: row.endedAt.toISOString(),
            outcome: row.outcome as RestoreOutcome,
            error: row.errorCode,
          }
        : null,
  };
}

/**
 * Sets when a base makes its restore points, or stops them: those already
 * made stay until they end.
 */
export async function setRestoreSchedule(
  db: Database,
  input: { userId: string; baseId: string; schedule: RestoreSchedule | null },
  now: Date = new Date(),
): Promise<void> {
  const { userId, baseId, schedule } = input;
  await withAudit(db, { userId, source: "web" }, async (tx) => {
    if (!schedule) {
      await tx
        .deleteFrom("restoreSchedules")
        .where("baseId", "=", baseId)
        .execute();
      return;
    }
    const chosen = {
      ...schedule,
      setBy: userId,
      nextRunAt: nextOf(schedule, now),
    };
    await tx
      .insertInto("restoreSchedules")
      .values({ baseId, ...chosen })
      .onConflict((conflict) => conflict.column("baseId").doUpdateSet(chosen))
      .execute();
  });
}

/** Queues the restore points that are due; answers how many. */
export async function queueDueRestorePoints(
  db: Database,
  now: Date = new Date(),
): Promise<number> {
  let queued = 0;
  for (;;) {
    const taken = await db.transaction().execute(async (tx) => {
      const due = await tx
        .selectFrom("restoreSchedules as s")
        .innerJoin("bases as b", "b.id", "s.baseId")
        .selectAll("s")
        // A base in the trash keeps its schedule, for when it comes back.
        .where(liveBase("b"))
        .where("s.nextRunAt", "<=", now)
        .orderBy("s.nextRunAt")
        .limit(TAKEN_AT_ONCE)
        .forUpdate("s")
        .skipLocked()
        .execute();
      for (const row of due) {
        // One still being made is the one of this hour too.
        const job = row.jobId
          ? undefined
          : await queueSystemJob(tx, {
              kind: "restore_point",
              baseId: row.baseId,
              input: { baseId: row.baseId, scheduled: true },
            });
        await tx
          .updateTable("restoreSchedules")
          .set({
            nextRunAt: nextOf(
              { ...row, every: row.every as RestoreSchedule["every"] },
              now,
            ),
            ...(job ? { jobId: job.id } : {}),
          })
          .where("baseId", "=", row.baseId)
          .execute();
        if (job) queued += 1;
      }
      return due.length;
    });
    if (taken < TAKEN_AT_ONCE) return queued;
  }
}

/**
 * Writes on their schedules how the points queued before have ended, and
 * tells of those that began to fail: read from their jobs, so that one its
 * process left counts as any other. Answers how many had ended.
 */
export async function settleRestorePoints(deps: DeliverDeps): Promise<number> {
  const { db } = deps;
  const ended = await db
    .selectFrom("restoreSchedules as s")
    .innerJoin("jobs as j", "j.id", "s.jobId")
    .innerJoin("bases as b", "b.id", "s.baseId")
    .select([
      "s.baseId",
      "s.jobId",
      "s.setBy",
      "s.outcome as before",
      "b.name as baseName",
      "j.status",
      "j.finishedAt",
      "j.errorCode",
      sql<boolean>`coalesce(j.result ? 'restorePointId', false)`.as("made"),
    ])
    .where("j.status", "in", ["done", "failed", "cancelled"])
    .limit(TAKEN_AT_ONCE)
    .execute();
  for (const point of ended) {
    const outcome: RestoreOutcome =
      point.status !== "done" ? "failed" : point.made ? "made" : "unchanged";
    const written = await db
      .updateTable("restoreSchedules")
      .set({
        jobId: null,
        outcome,
        endedAt: point.finishedAt ?? new Date(),
        errorCode: outcome === "failed" ? point.errorCode : null,
      })
      .where("baseId", "=", point.baseId)
      .where("jobId", "=", point.jobId)
      .returning("baseId")
      .executeTakeFirst();
    if (written && outcome === "failed" && point.before !== "failed") {
      await tellFailure(deps, point).catch((error: unknown) =>
        deps.log(error, "restore point notice failed"),
      );
    }
  }
  return ended.length;
}

/** Tells whoever set the schedule, or who manages the base once they do not. */
async function tellFailure(
  deps: DeliverDeps,
  point: {
    baseId: string;
    baseName: string;
    setBy: string | null;
    errorCode: string | null;
  },
): Promise<void> {
  const managers = await holdersOf(
    deps.db,
    { baseId: point.baseId },
    "base.manage",
  );
  if (managers.length === 0) return;
  const able = await deps.db
    .selectFrom("users")
    .select("id")
    .where("id", "in", managers)
    .where("disabledAt", "is", null)
    .execute();
  const setter = able.filter(({ id }) => id === point.setBy);
  await deliverPersonNotices(
    deps,
    (setter.length > 0 ? setter : able).map(({ id }) => ({
      userId: id,
      event: "restore_point_failed",
      bellKind: "restore_point_failed",
      baseId: point.baseId,
      data: {
        baseId: point.baseId,
        base: point.baseName,
        ...(point.errorCode ? { error: point.errorCode } : {}),
      },
      link: `${trimEndRun(deps.webOrigin, "/")}/b/${point.baseId}/settings`,
    })),
  );
}
