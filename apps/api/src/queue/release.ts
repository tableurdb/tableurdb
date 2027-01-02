import { rowEventSchema } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { z } from "zod";
import { sqlArray } from "../auth/delegated.js";
import { calledSchema, TASKS } from "./jobs.js";
import { LIVENESS_SPACE } from "./liveness.js";
import { calledNow } from "../sources/row-key.js";

/**
 * How long a job is held before its worker is asked whether it lives: a
 * worker takes its lock as it starts, well within this.
 */
const SETTLED = "1 minute";

/** The tasks that are an automation's run. */
const RUNS: ReadonlySet<string> = new Set([
  TASKS.automationRun,
  TASKS.automationImport,
]);

/** What a job, and an automation's run, say of a run its process left. */
export const PROCESS_STOPPED = "Process stopped";

// What a run's job carries of its event, read as the event is written: a
// client table's row is named by its key, as text.
const leftRun = z.object({
  automationId: z.uuid(),
  event: rowEventSchema
    .pick({ rowId: true, key: true, actorId: true, depth: true })
    .optional(),
  called: calledSchema.optional(),
  resumed: z.uuid().optional(),
});

/** An automation's run that its process left, as the history now says it. */
export type StoppedRun = {
  automationId: string;
  trigger: string;
  triggeredBy: string | null;
  /** Whether it had waited, or failed, and gone on. */
  resumed: boolean;
};

/** What started a run, as its line of the history has it. */
type Started = Pick<StoppedRun, "trigger" | "triggeredBy">;

/**
 * Releases the jobs held by workers whose process stopped (ADR 0170):
 * those whose lock (`holdLiveness`) no session holds. One with attempts
 * left runs again at once, rather than four hours later; one without is
 * failed with why, and an automation's run says so in its log, as it
 * would have had it ended: it is not run again, since it may already
 * have sent its mail or called its address. Whoever is told of those runs is
 * told after (`tellStopped`).
 */
export async function releaseStoppedWorkers(
  db: Database,
): Promise<{ retried: number; failed: number; stopped: StoppedRun[] }> {
  return db.transaction().execute(async (tx) => {
    // A lock nobody holds is taken here, and let go at the commit.
    const { rows: gone } = await sql<{ worker: string }>`
      select worker from (
        select distinct locked_by as worker from graphile_worker.jobs
        where locked_by is not null
          and locked_at < now() - ${SETTLED}::interval
      ) as holding
      where pg_try_advisory_xact_lock(hashtext(${LIVENESS_SPACE}), hashtext(worker))
    `.execute(tx);
    const stopped: StoppedRun[] = [];
    if (gone.length === 0) return { retried: 0, failed: 0, stopped };
    const workers = sqlArray(
      gone.map((row) => row.worker),
      "text",
    );
    const { rows: jobs } = await sql<{
      id: string;
      task: string;
      spent: boolean;
    }>`
      select id::text as id, task_identifier as task,
        attempts >= max_attempts as spent
      from graphile_worker.jobs
      where locked_by = any(${workers})
    `.execute(tx);
    await sql`select graphile_worker.force_unlock_workers(${workers})`.execute(
      tx,
    );
    const spent = jobs.filter((job) => job.spent);
    if (spent.length === 0) {
      return { retried: jobs.length, failed: 0, stopped };
    }
    const ids = sql.join(spent.map((job) => sql`${job.id}::bigint`));
    // The library's view of its jobs leaves their payload out: the
    // function that fails them gives it back.
    const { rows: failed } = await sql<{ id: string; payload: unknown }>`
      select id::text as id, payload
      from graphile_worker.permanently_fail_jobs(
        array[${ids}]::bigint[], ${PROCESS_STOPPED}
      )
    `.execute(tx);
    const runs = new Set(
      spent.filter((job) => RUNS.has(job.task)).map((job) => job.id),
    );
    for (const job of failed) {
      if (!runs.has(job.id)) continue;
      const run = leftRun.safeParse(job.payload);
      if (!run.success) continue;
      const { automationId, event, called, resumed } = run.data;
      if (resumed && (await neverTaken(tx, resumed))) continue;
      const automation = await tx
        .updateTable("automations")
        .set({ lastRunAt: sql`now()`, lastRunStatus: "failed" })
        .where("id", "=", automationId)
        .returning("tableId")
        .executeTakeFirst();
      if (resumed) {
        // What followed its wait: the line of the history it goes on with.
        const { rows } = await sql<Started>`
          with gone as (
            delete from automation_waits where run_id = ${resumed}
            returning run_id, taken_at
          ), ended as (
            delete from automation_runs_begun as b
            using automation_runs as r
            where r.id = ${resumed}
              and b.automation_id = r.automation_id and b.row_id = r.row_id
          )
          update automation_runs as r
          set status = 'failed', error = ${PROCESS_STOPPED}, finished_at = now(),
              noted_at = clock_timestamp(), went_on_at = gone.taken_at
          from gone
          where r.id = gone.run_id and r.status = 'waiting'
          returning r.trigger, r.triggered_by as "triggeredBy"
        `.execute(tx);
        stopped.push(
          ...rows.map((row) => ({ automationId, ...row, resumed: true })),
        );
        continue;
      }
      const by = called?.triggeredBy ?? event?.actorId ?? null;
      const about = called ?? event;
      const rowId =
        automation && about?.rowId !== undefined
          ? await calledNow(tx, automation.tableId, about.key, about.rowId)
          : null;
      const { rows } = await sql<Started>`
        with ended as (
          delete from automation_runs_begun
          where automation_id = ${automationId} and row_id = ${rowId}
        )
        insert into automation_runs
          (automation_id, row_id, trigger, status, steps, error, depth,
           triggered_by, finished_at, noted_at)
        select id, ${rowId}, coalesce(trigger ->> 'type', 'row'),
          'failed', '[]'::jsonb, ${PROCESS_STOPPED}, ${called?.depth ?? event?.depth ?? 0},
          (select u.id from users as u where u.id = ${by}),
          now(), clock_timestamp()
        from automations where id = ${automationId}
        returning trigger, triggered_by as "triggeredBy"
      `.execute(tx);
      stopped.push(
        ...rows.map((row) => ({ automationId, ...row, resumed: false })),
      );
    }
    return {
      retried: jobs.length - spent.length,
      failed: spent.length,
      stopped,
    };
  });
}

/**
 * Whether a run that waited had not begun again as its process stopped: nothing
 * of the rest was done, and the scheduler gives it another turn.
 */
async function neverTaken(tx: Database, runId: string): Promise<boolean> {
  const { rows } = await sql`
    update automation_waits set queued_at = null
    where run_id = ${runId} and taken_at is null
    returning run_id
  `.execute(tx);
  return rows.length > 0;
}
