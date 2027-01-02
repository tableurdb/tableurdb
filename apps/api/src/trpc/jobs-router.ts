import {
  exportJobInputSchema,
  jobIdInputSchema,
  listJobsInputSchema,
} from "@tableurdb/core";
import { readableView } from "../data/views.js";
import {
  cancelJob,
  enqueueJob,
  jobMakesBase,
  listJobs,
  loadOwnJob,
  presentJob,
  publicJob,
  retryJob,
  type QueueDeps,
} from "../jobs.js";
import type { Context } from "./context.js";
import { authorize, guardTable, handle } from "./guard.js";
import { asking, t } from "./init.js";
import { logFault } from "../http.js";

export function queueDeps(ctx: Context): QueueDeps {
  return {
    db: ctx.db,
    bus: ctx.bus,
    log: (error, message) => logFault(ctx.req, error, message),
    ...(ctx.tokenScope ? { tokenId: ctx.tokenScope.tokenId } : {}),
  };
}

export const jobsRouter = t.router({
  /**
   * The caller's recent jobs, newest first. A file still in date is
   * offered only if today's rights still give it (`presentJob`):
   * data.export, data.import for an import's rejected rows, and
   * base.manage for a base's snapshot.
   */
  list: asking({
    exception: "ownAccount",
    also: ["data.export", "data.import", "base.manage"],
  })
    .input(listJobsInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        return {
          jobs: await listJobs(ctx.db, actor, input.limit, ctx.tokenScope),
          /**
           * Whether an export can run as a job, its file kept until fetched:
           * always, since there is always a file store. A view of up to
           * 100,000 rows is also sent at once (`GET /api/export/:tableId`).
           */
          exportFiles: true,
        };
      }),
    ),
  get: asking({
    exception: "ownAccount",
    also: ["data.export", "data.import", "base.manage"],
  })
    .input(jobIdInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        return presentJob(
          ctx.db,
          await loadOwnJob(ctx.db, actor.user.id, input.jobId, ctx.tokenScope),
          actor,
        );
      }),
    ),
  cancel: asking({ exception: "ownAccount" })
    .input(jobIdInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await authorize(ctx);
        await loadOwnJob(ctx.db, user.id, input.jobId, ctx.tokenScope);
        await cancelJob(queueDeps(ctx), user.id, input.jobId);
        return { ok: true as const };
      }),
    ),
  /** Puts a failed or interrupted job back on the queue. */
  retry: asking({ exception: "ownAccount" })
    .input(jobIdInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await authorize(ctx);
        const job = await loadOwnJob(
          ctx.db,
          user.id,
          input.jobId,
          ctx.tokenScope,
        );
        // Started again, it makes a base: it asks what making one asks.
        if (jobMakesBase(job)) await authorize(ctx, true);
        // A retry has no file yet; the flag stays off until the run finishes.
        return publicJob(await retryJob(queueDeps(ctx), user.id, input.jobId));
      }),
    ),
  /** Exports a table or view in the background; its file waits for a while. */
  startExport: asking({ asks: ["data.export"] })
    .input(exportJobInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "data.export");
        if (input.viewId) {
          await readableView(
            ctx.db,
            access.table.id,
            input.viewId,
            access.user.id,
          );
        }
        const job = await enqueueJob(queueDeps(ctx), {
          kind: "export",
          userId: access.user.id,
          baseId: access.table.baseId,
          tableId: access.table.id,
          input,
        });
        return { jobId: job.id };
      }),
    ),
});
