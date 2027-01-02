/**
 * What leaves a base: public links, calendar feeds, and webhooks.
 */
import {
  AppError,
  buildReadRows,
  columnNameSchema,
  createWebhookInputSchema,
  deleteWebhookInputSchema,
  embedOriginsInputSchema,
  filterColumnNames,
  type FilterGroup,
  type Grant,
  LINK_PERMISSIONS,
  type LinkKind,
  listWebhooksInputSchema,
  MAX_TABLE_FIELDS,
  normalizeViewConfig,
  retryDeliveriesInputSchema,
  retryDeliveryInputSchema,
  rowIdSchema,
  renewWebhookSecretInputSchema,
  SENT_AGAIN_DAYS,
  updateWebhookInputSchema,
  webhookDeliveriesInputSchema,
  webhookIdInputSchema,
} from "@tableurdb/core";
import type { ViewRow } from "@tableurdb/db";
import { z } from "zod";
import {
  changeShare,
  createBaseShare,
  createDashboardShare,
  createShare,
  type LinkTarget,
  listBaseShares,
  listDashboardShares,
  listRowShares,
  listShares,
  openRowLinks,
  revokeShare,
  shareTarget,
  showFieldsOnShare,
} from "../data/sharing.js";
import { dashboardOnLink } from "../data/dashboard-links.js";
import { loadDashboard } from "../data/dashboards.js";
import { fieldsWaiting, rowByForm } from "../data/open-share.js";
import { makeRowLink } from "../services/row-completion-links.js";
import { resolveSmtp } from "../integrations/smtp.js";
import { hiddenFrom, readerEngine, seesEveryField } from "../data/acl.js";
import { readByIds } from "../data/rows.js";
import { loadEngine } from "../data/engine.js";
import { loadView, type ViewAuthor, viewAuthor } from "../data/views.js";
import {
  createWebhook,
  deleteWebhook,
  listWebhooks,
  deliveryWebhookId,
  listDeliveries,
  testWebhook,
  updateWebhook,
  webhookSeenBy,
  webhooksSeenBy,
  webhookTableId,
} from "../webhooks.js";
import { renewWebhookSecret, stopFormerSecrets } from "../webhook-secrets.js";
import {
  countGivenUp,
  deliveriesLeft,
  retryDelivery,
  retryGivenUp,
} from "../outbound/deliveries.js";
import type { Context } from "./context.js";
import {
  assertGrants,
  assertGrantsAll,
  authorize,
  baseAccess,
  guardBase,
  guardTable,
  handle,
  rowsTheyRead,
  tableAccess,
} from "./guard.js";
import { asking } from "./init.js";
import {
  calendarFeedOf,
  changeCalendarFeed,
  MAX_SAID,
  renewCalendarFeed,
  revokeCalendarFeed,
} from "../data/calendar-feeds.js";
import { assertStoredFilter } from "../data/stored-filter.js";
import { assertTold } from "../data/watched-formulas.js";
import { logFault } from "../http.js";

/**
 * Watched columns must exist, be told of when they change, and a filter must
 * compile against the table. One of `watched`, which the webhook waits for already, may be gone since: taken
 * out with nothing left, it would have the webhook follow every field.
 */
export async function assertWebhookColumns(
  ctx: Context,
  tableId: string,
  userId: string,
  input: { filter?: FilterGroup; watchColumns?: string[] },
  watched: readonly string[] = [],
): Promise<void> {
  if (!input.filter && !input.watchColumns?.length) return;
  const { engine } = await loadEngine(ctx.db, tableId, () => true);
  // A field hidden from whoever says what the webhook sends is one the
  // table does not have, to them: its deliveries would carry it empty.
  const hidden = await hiddenFrom(ctx.db, userId, [tableId]);
  const names = new Set(
    engine.table.columns
      .map((column) => column.name)
      .filter((name) => !hidden(tableId, name)),
  );
  const added = (input.watchColumns ?? []).filter(
    (name) => !watched.includes(name),
  );
  const named = [
    ...added,
    ...(input.filter ? filterColumnNames(input.filter) : []),
  ];
  if (named.some((name) => !names.has(name))) {
    throw new AppError("invalid_webhook");
  }
  assertTold(engine.table, added);
  if (input.filter) {
    try {
      // As its deliveries will read it: a value its field does not take
      // is refused now, not skipped then.
      assertStoredFilter(engine, input.filter);
      buildReadRows(engine, { filter: input.filter, limit: 1 });
    } catch (error) {
      throw new AppError("invalid_webhook", { cause: error });
    }
  }
}

/** What a link opens: in the trash, the link is told as one never made. */
async function opened<T>(found: Promise<T>): Promise<T> {
  try {
    return await found;
  } catch (error) {
    throw error instanceof AppError ? new AppError("no_row") : error;
  }
}

/**
 * Who manages what a link opens: a view's rows by those who publish in its
 * table, a whole base by those who manage it, a dashboard by those who manage
 * the base's. Another is told that the link is not there.
 */
async function linkManager(
  ctx: Context,
  actor: Awaited<ReturnType<typeof authorize>>,
  target: LinkTarget,
): Promise<{ role: Grant; kind: LinkKind }> {
  if ("viewId" in target) {
    const view = await opened(loadView(ctx.db, target.viewId));
    const { role } = await tableAccess(
      ctx,
      actor,
      view.tableId,
      "publish",
      "no_row",
    );
    const form = view.viewType === "form" ? "form" : "view";
    return { role, kind: target.recordId === undefined ? form : "row" };
  }
  const kind = "baseId" in target ? "base" : "dashboard";
  const { role } = await baseAccess(
    ctx,
    actor,
    "baseId" in target
      ? target.baseId
      : (await opened(loadDashboard(ctx.db, target.dashboardId))).baseId,
    kind === "base" ? "base.manage" : "dashboards.manage",
    "base",
    "no_row",
  );
  return { role, kind };
}

/** A dashboard, for who may make a public link to it. */
async function dashboardLinker(ctx: Context, dashboardId: string) {
  const actor = await authorize(ctx);
  const dashboard = await loadDashboard(ctx.db, dashboardId);
  const access = await baseAccess(
    ctx,
    actor,
    dashboard.baseId,
    "dashboards.manage",
    "base",
    "unknown_dashboard",
  );
  assertGrantsAll(access.role, LINK_PERMISSIONS.dashboard);
  return { ...access, dashboard };
}

const linkPassword = z.string().min(8).max(128);
const linkDays = z.int().min(1).max(365);

/**
 * Whether they may have the links of a view show more fields: they could make
 * those links and, where a form's answers are corrected (ADR 0308), give out
 * the rows it then shows.
 */
function mayShowFields(author: ViewAuthor, view: ViewRow): boolean {
  const { form } = normalizeViewConfig(view.config, view.viewType);
  return (
    author.publishes && (form?.correctDays === undefined || author.completes())
  );
}

export const catalogSharingProcedures = {
  shares: asking({ asks: ["publish"], also: ["rows.write", "data.export"] })
    .input(z.object({ viewId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user, role, table } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "publish",
          "unknown_view",
        );
        const reader = { userId: user.id, bindings: actor.bindings };
        const listed = await listShares(ctx.db, input.viewId, user.id);
        const live = listed.some((share) => !share.revoked);
        const waiting = live
          ? await fieldsWaiting(ctx.db, reader, view)
          : () => [];
        const author = await viewAuthor(
          ctx.db,
          reader,
          table,
          view,
          role,
          false,
        );
        return {
          shares: listed.map(({ knownFields, ...share }) => ({
            ...share,
            // Fields its table gained since, which it does not show.
            waiting: share.revoked ? [] : waiting(knownFields),
          })),
          /** Whether they may have a link show them (`showFieldsOnShare`). */
          mayShowFields: mayShowFields(author, view),
          /** Links by which this form completes a row, listed on that row. */
          rowLinks: await openRowLinks(ctx.db, view.id),
        };
      }),
    ),
  /** The links by which a form of its table completes a row (ADR 0266). */
  rowShares: asking({
    asks: ["publish"],
    also: ["rows.read", "rows.write", "data.export"],
  })
    .input(z.object({ tableId: z.uuid(), rowId: rowIdSchema }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const { user, role, table } = await tableAccess(
          ctx,
          actor,
          input.tableId,
          "publish",
          "unknown_table",
        );
        const reader = { userId: user.id, bindings: actor.bindings };
        const { engine } = await readerEngine(ctx.db, table, reader);
        const [row] = await readByIds(ctx.db, engine, [input.rowId], "UTC", []);
        if (!row) throw new AppError("no_row");
        const links = await listRowShares(
          ctx.db,
          { tableId: table.id, recordId: row.id },
          user.id,
        );
        // Fields the table gained since, of each form with a link that opens.
        const waiting = new Map<
          string,
          Awaited<ReturnType<typeof fieldsWaiting>>
        >();
        let mayShowFields = false;
        for (const { viewId, revoked, ended } of links) {
          if (!viewId || revoked || ended || waiting.has(viewId)) continue;
          const view = await loadView(ctx.db, viewId);
          const asked = await rowByForm(ctx.db, reader, view, row.id);
          waiting.set(
            viewId,
            await fieldsWaiting(ctx.db, reader, view, asked?.fields ?? []),
          );
          mayShowFields ||= (
            await viewAuthor(ctx.db, reader, table, view, role, false)
          ).completes();
        }
        return {
          shares: links.map(({ viewId, knownFields, ...share }) => ({
            ...share,
            waiting:
              share.revoked || share.ended
                ? []
                : (waiting.get(viewId ?? "")?.(knownFields) ?? []),
          })),
          /** Whether they may have a link show them (`showFieldsOnShare`). */
          mayShowFields,
        };
      }),
    ),
  /**
   * Makes a link by which whoever holds it completes a row, through a form
   * opened on what it holds: a write of that row, and an export of it.
   */
  createRowShare: asking({
    asks: ["publish"],
    also: ["rows.write", "data.export"],
  })
    .input(
      z.object({
        viewId: z.uuid(),
        rowId: rowIdSchema,
        password: linkPassword.optional(),
        expiresInDays: linkDays.optional(),
        signedInOnly: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user, role } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "publish",
          "unknown_view",
        );
        assertGrantsAll(role, LINK_PERMISSIONS.row);
        return makeRowLink(
          ctx.db,
          { userId: user.id, bindings: actor.bindings },
          {
            tableId: view.tableId,
            viewId: view.id,
            rowId: input.rowId,
            password: input.password,
            days: input.expiresInDays,
            signedInOnly: input.signedInOnly,
          },
        );
      }),
    ),
  /**
   * Has a view's link show fields added to its table since it was made, for
   * who could have made that link as it will be: the rule that holds for the
   * fields its view hides (ADR 0198, ADR 0245).
   */
  showFieldsOnShare: asking({
    asks: ["publish"],
    also: ["rows.write", "data.export"],
  })
    .input(
      z.object({
        shareId: z.uuid(),
        fields: z.array(z.uuid()).min(1).max(MAX_TABLE_FIELDS),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const target = await shareTarget(ctx.db, input.shareId);
        if (!("viewId" in target)) throw new AppError("no_row");
        const view = await loadView(ctx.db, target.viewId);
        const { user, role, table } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "publish",
          "no_row",
        );
        const author = await viewAuthor(
          ctx.db,
          { userId: user.id, bindings: actor.bindings },
          table,
          view,
          role,
          false,
        );
        // On a row's own link (ADR 0266) the field comes with what it holds.
        if (
          target.recordId ? !author.completes() : !mayShowFields(author, view)
        ) {
          throw new AppError("view_linked");
        }
        await showFieldsOnShare(ctx.db, user.id, {
          ...input,
          tableId: view.tableId,
        });
        return { ok: true as const };
      }),
    ),
  createShare: asking({ asks: ["publish"], also: ["data.export"] })
    .input(
      z.object({
        viewId: z.uuid(),
        password: linkPassword.optional(),
        expiresInDays: linkDays.optional(),
        allowCopy: z.boolean().optional(),
        embedOrigins: embedOriginsInputSchema,
        signedInOnly: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user, role } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "publish",
          "unknown_view",
        );
        // A view's link shows its rows to whoever holds it: an export.
        assertGrantsAll(
          role,
          LINK_PERMISSIONS[view.viewType === "form" ? "form" : "view"],
        );
        if (view.ownerId) {
          throw new AppError("invalid_view");
        }
        return createShare(ctx.db, {
          viewId: view.id,
          createdBy: user.id,
          password: input.password,
          days: input.expiresInDays,
          allowCopy: input.allowCopy === true,
          embedOrigins: input.embedOrigins,
          signedInOnly: input.signedInOnly,
        });
      }),
    ),
  /** The person's private iCal feed of a calendar view, if any. */
  calendarFeed: asking({ asks: ["data.export"] })
    .input(z.object({ viewId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "data.export",
          "unknown_view",
        );
        return { feed: await calendarFeedOf(ctx.db, user.id, view.id) };
      }),
    ),
  /** A new feed address, shown once; the previous one stops working. */
  renewCalendarFeed: asking({ asks: ["data.export"] })
    .input(z.object({ viewId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "data.export",
          "unknown_view",
        );
        const token = await renewCalendarFeed(ctx.db, user.id, view.id);
        return { url: `${ctx.env.PUBLIC_URL}/ical/${token}.ics` };
      }),
    ),
  /** What the person's feed says of each row; its address stays. */
  changeCalendarFeed: asking({ asks: ["data.export"] })
    .input(
      z.object({
        viewId: z.uuid(),
        place: columnNameSchema.nullable().optional(),
        says: z.array(columnNameSchema).max(MAX_SAID).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "data.export",
          "unknown_view",
        );
        await changeCalendarFeed(ctx.db, user.id, view.id, {
          place: input.place,
          says: input.says,
        });
        return { ok: true as const };
      }),
    ),
  revokeCalendarFeed: asking({ asks: ["data.export"] })
    .input(z.object({ viewId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "data.export",
          "unknown_view",
        );
        await revokeCalendarFeed(ctx.db, user.id, view.id);
        return { ok: true as const };
      }),
    ),
  /**
   * Changes a link its author made, whose address stays: they need what
   * making it asks, today.
   */
  changeShare: asking({
    asks: ["publish", "data.export"],
    also: ["rows.write", "base.manage", "dashboards.manage"],
  })
    .input(
      z.object({
        shareId: z.uuid(),
        password: linkPassword.nullable().optional(),
        expiresInDays: linkDays.nullable().optional(),
        allowCopy: z.boolean().optional(),
        embedOrigins: embedOriginsInputSchema,
        signedInOnly: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const { role, kind } = await linkManager(
          ctx,
          actor,
          await shareTarget(ctx.db, input.shareId),
        );
        assertGrantsAll(role, LINK_PERMISSIONS[kind]);
        await changeShare(ctx.db, actor.user.id, input.shareId, {
          password: input.password,
          days: input.expiresInDays,
          allowCopy: input.allowCopy,
          embedOrigins: input.embedOrigins,
          signedInOnly: input.signedInOnly,
        });
        return { ok: true as const };
      }),
    ),
  /** Revokes a link, its author's or another's (`linkManager`). */
  revokeShare: asking({
    asks: ["publish"],
    also: ["base.manage", "dashboards.manage"],
  })
    .input(z.object({ shareId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        await linkManager(ctx, actor, await shareTarget(ctx.db, input.shareId));
        await revokeShare(ctx.db, actor.user.id, input.shareId);
        return { ok: true as const };
      }),
    ),
  /** A base's read-only links (ROADMAP row 93), for its managers. */
  baseShares: asking({ asks: ["base.manage"] })
    .input(z.object({ baseId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await guardBase(ctx, input.baseId, "base.manage");
        return {
          shares: await listBaseShares(ctx.db, input.baseId, user.id),
        };
      }),
    ),
  /**
   * A link that shows the whole base, read-only, as its creator reads it.
   * Its token is shown once.
   */
  createBaseShare: asking({ asks: ["base.manage", "publish", "data.export"] })
    .input(
      z.object({
        baseId: z.uuid(),
        password: linkPassword.optional(),
        expiresInDays: linkDays.optional(),
        signedInOnly: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, role } = await guardBase(
          ctx,
          input.baseId,
          "base.manage",
        );
        assertGrantsAll(role, LINK_PERMISSIONS.base);
        return createBaseShare(ctx.db, {
          baseId: input.baseId,
          createdBy: user.id,
          password: input.password,
          days: input.expiresInDays,
          signedInOnly: input.signedInOnly,
        });
      }),
    ),
  /**
   * A dashboard's links, for who may make one, and the widgets that a link of
   * theirs would leave out.
   */
  dashboardShares: asking({
    asks: ["dashboards.manage", "publish", "data.export"],
  })
    .input(z.object({ dashboardId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, dashboard } = await dashboardLinker(
          ctx,
          input.dashboardId,
        );
        const { leftOut } = await dashboardOnLink(
          ctx.db,
          { userId: user.id, bindings },
          dashboard,
        );
        return {
          shares: await listDashboardShares(ctx.db, dashboard.id, user.id),
          leftOut,
        };
      }),
    ),
  /**
   * A link that shows a dashboard, read-only, as its creator reads it: its
   * figures, and no list of rows (ADR 0265). Its token is shown once.
   */
  createDashboardShare: asking({
    asks: ["dashboards.manage", "publish", "data.export"],
  })
    .input(
      z.object({
        dashboardId: z.uuid(),
        password: linkPassword.optional(),
        expiresInDays: linkDays.optional(),
        embedOrigins: embedOriginsInputSchema,
        signedInOnly: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, dashboard } = await dashboardLinker(
          ctx,
          input.dashboardId,
        );
        return createDashboardShare(ctx.db, {
          dashboardId: dashboard.id,
          createdBy: user.id,
          password: input.password,
          days: input.expiresInDays,
          embedOrigins: input.embedOrigins,
          signedInOnly: input.signedInOnly,
        });
      }),
    ),
  webhooks: asking({ asks: ["webhooks.manage"] })
    .input(listWebhooksInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await guardTable(
          ctx,
          input.tableId,
          "webhooks.manage",
        );
        const listed = await listWebhooks(ctx.db, input.tableId);
        const whole = await webhooksSeenBy(ctx.db, user.id, input.tableId);
        const webhooks = listed.filter(whole);
        return {
          webhooks,
          // Those that name a field hidden from them: how many, and no more.
          withheld: listed.length - webhooks.length,
          // Whether their earlier versions are shown to them.
          earlier: await seesEveryField(ctx.db, user.id, [input.tableId]),
        };
      }),
    ),
  createWebhook: asking({ asks: ["data.export", "webhooks.manage"] })
    .input(createWebhookInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, role } = await guardTable(
          ctx,
          input.tableId,
          "webhooks.manage",
        );
        // A webhook sends the table's rows out of the instance: an export.
        assertGrants(role, "data.export");
        await assertWebhookColumns(ctx, input.tableId, user.id, input);
        return createWebhook(ctx.db, ctx.env.AUTH_ENCRYPTION_KEY, {
          ...input,
          createdBy: user.id,
        });
      }),
    ),
  updateWebhook: asking({ asks: ["data.export", "webhooks.manage"] })
    .input(updateWebhookInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const tableId = await webhookTableId(ctx.db, input.webhookId);
        const { user, role } = await tableAccess(
          ctx,
          actor,
          tableId,
          "webhooks.manage",
          "unknown_webhook",
        );
        await webhookSeenBy(ctx.db, user.id, input.webhookId);
        assertGrants(role, "data.export");
        const { watchColumns } = await ctx.db
          .selectFrom("webhooks")
          .select("watchColumns")
          .where("id", "=", input.webhookId)
          .executeTakeFirstOrThrow(() => new AppError("unknown_webhook"));
        await assertWebhookColumns(
          ctx,
          tableId,
          user.id,
          {
            filter: input.filter ?? undefined,
            watchColumns: input.watchColumns ?? undefined,
          },
          watchColumns ?? [],
        );
        await updateWebhook(
          ctx.db,
          ctx.env.AUTH_ENCRYPTION_KEY,
          user.id,
          input.webhookId,
          input,
        );
        return { ok: true as const };
      }),
    ),
  /** Another secret to sign its calls with, shown once: the last one stops, at once or in a while. */
  renewWebhookSecret: asking({ asks: ["data.export", "webhooks.manage"] })
    .input(renewWebhookSecretInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, role } = await tableAccess(
          ctx,
          await authorize(ctx),
          await webhookTableId(ctx.db, input.webhookId),
          "webhooks.manage",
          "unknown_webhook",
        );
        await webhookSeenBy(ctx.db, user.id, input.webhookId);
        assertGrants(role, "data.export");
        return {
          secret: await renewWebhookSecret(
            ctx.db,
            ctx.env.AUTH_ENCRYPTION_KEY,
            user.id,
            input.webhookId,
            input.keptHours,
          ),
        };
      }),
    ),
  /** Its former secrets sign nothing more, before their time is up. */
  stopFormerSecrets: asking({ asks: ["webhooks.manage"] })
    .input(webhookIdInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await tableAccess(
          ctx,
          await authorize(ctx),
          await webhookTableId(ctx.db, input.webhookId),
          "webhooks.manage",
          "unknown_webhook",
        );
        await webhookSeenBy(ctx.db, user.id, input.webhookId);
        await stopFormerSecrets(ctx.db, user.id, input.webhookId);
        return { ok: true as const };
      }),
    ),
  testWebhook: asking({
    asks: ["data.export", "webhooks.manage"],
    // The row it tells of is one the webhook's maker reads, or none.
    filters: ["rows.read"],
  })
    .input(webhookIdInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, role } = await tableAccess(
          ctx,
          await authorize(ctx),
          await webhookTableId(ctx.db, input.webhookId),
          "webhooks.manage",
          "unknown_webhook",
        );
        await webhookSeenBy(ctx.db, user.id, input.webhookId);
        assertGrants(role, "data.export");
        const { config: smtp } = await resolveSmtp(ctx.db, ctx.env);
        return testWebhook(
          {
            db: ctx.db,
            key: ctx.env.AUTH_ENCRYPTION_KEY,
            smtp,
            log: (error, message) => logFault(ctx.req, error, message),
          },
          input.webhookId,
        );
      }),
    ),
  webhookDeliveries: asking({
    asks: ["webhooks.manage"],
    filters: ["rows.read"],
  })
    .input(webhookDeliveriesInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await tableAccess(
          ctx,
          await authorize(ctx),
          await webhookTableId(ctx.db, input.webhookId),
          "webhooks.manage",
          "unknown_webhook",
        );
        await webhookSeenBy(ctx.db, access.user.id, input.webhookId);
        const deliveries = await listDeliveries(ctx.db, input.webhookId, input);
        const read = await rowsTheyRead(
          ctx,
          access,
          deliveries.map((delivery) => delivery.rowId),
        );
        return {
          // A delivery about a row their rule keeps from them does not
          // say which.
          deliveries: deliveries.map(({ rowId, ...delivery }) => ({
            ...delivery,
            row: rowId === null ? null : (read.get(rowId) ?? null),
          })),
          // How many it gave up may be sent again together, by how far back.
          givenUp: await countGivenUp(ctx.db, input.webhookId, SENT_AGAIN_DAYS),
          // How many stand in its line, one leaving after the other.
          waiting:
            (await deliveriesLeft(ctx.db, [input.webhookId])).get(
              input.webhookId,
            )?.waiting ?? 0,
        };
      }),
    ),
  /** Sends again together what a webhook gave up these last days. */
  retryDeliveries: asking({ asks: ["webhooks.manage"] })
    .input(retryDeliveriesInputSchema)
    .mutation(({ ctx, input: { webhookId, days } }) =>
      handle(ctx, async () => {
        const { user } = await tableAccess(
          ctx,
          await authorize(ctx),
          await webhookTableId(ctx.db, webhookId),
          "webhooks.manage",
          "unknown_webhook",
        );
        await webhookSeenBy(ctx.db, user.id, webhookId);
        return { queued: await retryGivenUp(ctx.db, webhookId, days) };
      }),
    ),
  retryDelivery: asking({ asks: ["webhooks.manage"] })
    .input(retryDeliveryInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const webhookId = await deliveryWebhookId(ctx.db, input.deliveryId);
        const { user } = await tableAccess(
          ctx,
          actor,
          await webhookTableId(ctx.db, webhookId),
          "webhooks.manage",
          "unknown_webhook",
        );
        await webhookSeenBy(ctx.db, user.id, webhookId);
        await retryDelivery(ctx.db, input.deliveryId, { webhookId });
        return { ok: true as const };
      }),
    ),
  deleteWebhook: asking({ asks: ["webhooks.manage"] })
    .input(deleteWebhookInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await tableAccess(
          ctx,
          await authorize(ctx),
          await webhookTableId(ctx.db, input.webhookId),
          "webhooks.manage",
          "unknown_webhook",
        );
        await webhookSeenBy(ctx.db, user.id, input.webhookId);
        await deleteWebhook(ctx.db, user.id, input.webhookId);
        return { ok: true as const };
      }),
    ),
};
