/**
 * The trails and the reports drawn from them.
 */
import type { AuthAction } from "@tableurdb/db";
import { CHANGE_ACTIONS, SIGN_IN_ACTIONS } from "@tableurdb/core";
import { z } from "zod";
import { trailCursorSchema } from "../trail-cursor.js";
import {
  accessReportCsv,
  auditEventsCsv,
  authEventCount,
  authEventsCsv,
  instanceAuthAudit,
} from "../admin-control.js";
import { recordExport } from "../data/export-audit.js";
import { instanceAudit } from "../admin.js";
import { readSettings } from "../settings.js";
import { handle } from "./guard.js";
import { asking, requireInstance } from "./admin-procedure.js";

const auditInputSchema = z.object({
  userId: z.uuid().optional(),
  tableId: z.uuid().optional(),
  action: z.enum(CHANGE_ACTIONS).optional(),
  source: z.string().trim().max(100).optional(),
  cursor: trailCursorSchema.optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  direction: z.enum(["asc", "desc"]).default("desc"),
  limit: z.int().min(1).max(200).default(50),
});

function withinRange<T extends { from?: string; to?: string }>(
  schema: z.ZodType<T>,
) {
  return schema.refine(
    (value) => !value.from || !value.to || value.from <= value.to,
    { path: ["from"] },
  );
}

const authActionSchema = z.enum(
  SIGN_IN_ACTIONS satisfies readonly AuthAction[],
);

const exportLimit = z.int().min(1).max(10_000).default(10_000);

/**
 * What a file left of its trail: where it ends, and the cursor the next one
 * begins at. An import writes more events in an instant than a file holds,
 * so no choice of dates gives them all.
 */
function leftOf(page: {
  events: readonly { occurredAt: string }[];
  next: string | null;
}) {
  const last = page.events.at(-1);
  return page.next !== null && last
    ? { next: page.next, at: last.occurredAt, events: page.events.length }
    : null;
}

export const adminTrailProcedures = {
  audit: asking({ asks: ["trails.read"] })
    .input(withinRange(auditInputSchema))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        return instanceAudit(ctx.db, {
          ...input,
          source: input.source || undefined,
        });
      }),
    ),
  /** The sign-in trail (ADR 0042), newest first. */
  authAudit: asking({ asks: ["trails.read"] })
    .input(
      z
        .object({
          userId: z.uuid().optional(),
          action: authActionSchema.optional(),
          cursor: trailCursorSchema.optional(),
          from: z.iso.datetime().optional(),
          to: z.iso.datetime().optional(),
          direction: z.enum(["asc", "desc"]).default("desc"),
          limit: z.int().min(1).max(200).default(50),
        })
        .refine((value) => !value.from || !value.to || value.from <= value.to, {
          path: ["from"],
        }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        const [page, total, settings] = await Promise.all([
          instanceAuthAudit(ctx.db, input),
          authEventCount(ctx.db),
          readSettings(ctx.db),
        ]);
        return { ...page, total, retentionDays: settings.authRetentionDays };
      }),
    ),
  /**
   * CSV downloads of both trails, as filtered, up to 10,000 events a file:
   * one that stops before the trail does says so.
   */
  exportAudit: asking({ asks: ["trails.export"] })
    .input(withinRange(auditInputSchema.extend({ limit: exportLimit })))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const page = await instanceAudit(ctx.db, {
          ...input,
          source: input.source || undefined,
        });
        await recordExport(ctx.db, {
          userId: admin.id,
          source: "web",
          export: {
            kind: "change_trail",
            format: "csv",
            rows: page.events.length,
          },
        });
        ctx.req.log.info({ actor: admin.id }, "audit exported");
        const more = leftOf(page);
        return { csv: auditEventsCsv(page.events, more !== null), more };
      }),
    ),
  exportAuthAudit: asking({ asks: ["trails.export"] })
    .input(
      z
        .object({
          userId: z.uuid().optional(),
          action: authActionSchema.optional(),
          cursor: trailCursorSchema.optional(),
          from: z.iso.datetime().optional(),
          to: z.iso.datetime().optional(),
          direction: z.enum(["asc", "desc"]).default("desc"),
          limit: exportLimit,
        })
        .refine((value) => !value.from || !value.to || value.from <= value.to, {
          path: ["from"],
        }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const page = await instanceAuthAudit(ctx.db, input);
        await recordExport(ctx.db, {
          userId: admin.id,
          source: "web",
          export: {
            kind: "sign_in_trail",
            format: "csv",
            rows: page.events.length,
          },
        });
        ctx.req.log.info({ actor: admin.id }, "sign-in trail exported");
        const more = leftOf(page);
        return { csv: authEventsCsv(page.events, more !== null), more };
      }),
    ),
  accessReport: asking({ asks: ["trails.export"] }).mutation(({ ctx }) =>
    handle(ctx, async () => {
      const admin = await requireInstance(ctx);
      const csv = await accessReportCsv(ctx.db);
      await recordExport(ctx.db, {
        userId: admin.id,
        source: "web",
        export: { kind: "access_report", format: "csv" },
      });
      ctx.req.log.info({ actor: admin.id }, "access report exported");
      return { csv };
    }),
  ),
};
