import { rowEventSchema } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { z } from "zod";
import { sqlArray } from "../auth/delegated.js";
import { calledSchema, TASKS } from "./jobs.js";
import { LIVENESS_SPACE } from "./liveness.js";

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
    .pick({ rowId: true, actorId: true, depth: true })
    .optional(),
  called: calledSchema.optional(),
  resumed: z.uuid().optional(),
});

/**
 * Releases the jobs held by workers whose process stopped (ADR 0170):
 * those whose lock (`holdLiveness`) no session holds. One with attempts
 * left runs again at once, rather than four hours later; one without is
 * failed with why, and an automation's run says so in its log, as it
 * would have had it ended: it is not run again, since it may already
 * have sent its mail or called its address.
 */
export async function releaseStoppedWorkers(
  db: Database,
): Promise<{ retried: number; failed: number }> {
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
    if (gone.length === 0) return { retried: 0, failed: 0 };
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
    if (spent.length === 0) return { retried: jobs.length, failed: 0 };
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
      await sql`
        update automations
        set last_run_at = now(), last_run_status = 'failed'
        where id = ${automationId}
      `.execute(tx);
      if (resumed) {
        // What followed its wait: the line of the history it goes on with.
        await sql`
          with gone as (
            delete from automation_waits where run_id = ${resumed}
          )
          update automation_runs
          set status = 'failed', error = ${PROCESS_STOPPED}, finished_at = now()
          where id = ${resumed} and status = 'waiting'
        `.execute(tx);
        continue;
      }
      const by = called?.triggeredBy ?? event?.actorId ?? null;
      await sql`
        insert into automation_runs
          (automation_id, row_id, trigger, status, steps, error, depth,
           triggered_by, finished_at)
        select id, ${called?.rowId ?? event?.rowId ?? null}, coalesce(trigger ->> 'type', 'row'),
          'failed', '[]'::jsonb, ${PROCESS_STOPPED}, ${called?.depth ?? event?.depth ?? 0},
          (select u.id from users as u where u.id = ${by}),
          now()
        from automations where id = ${automationId}
      `.execute(tx);
    }
    return { retried: jobs.length - spent.length, failed: spent.length };
  });
}
