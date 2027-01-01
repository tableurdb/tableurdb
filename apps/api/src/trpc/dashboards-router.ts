import {
  AppError,
  copyName,
  createDashboardInputSchema,
  deleteDashboardInputSchema,
  deleteWidgetInputSchema,
  duplicateDashboardInputSchema,
  effectiveTableRole,
  getDashboardInputSchema,
  layoutWidgetsInputSchema,
  listDashboardsInputSchema,
  reorderDashboardsInputSchema,
  roleFor,
  roleGrants,
  updateDashboardInputSchema,
  upsertWidgetInputSchema,
  widgetDataInputSchema,
} from "@tableurdb/core";
import { loadKeyColumnNames } from "../data/acl.js";
import {
  createDashboard,
  deleteDashboard,
  dashboardsReadable,
  deleteWidget,
  duplicateDashboard,
  getDashboard,
  layoutWidgets,
  listDashboards,
  reorderDashboards,
  loadDashboard,
  updateDashboard,
  extensionDrawn,
  filtersForReader,
  filterTables,
  storedFilters,
  upsertWidget,
  widgetData,
  widgetsForReader,
} from "../data/dashboards.js";
import {
  assertTokenMayExport,
  authorize,
  baseAccess,
  guardBase,
  handle,
} from "./guard.js";
import { readingBindings } from "../auth/access.js";
import { assertMayChangeLinked } from "../data/dashboard-links.js";
import { asking, requestNames, t } from "./init.js";
import type { Context } from "./context.js";

type Actor = Awaited<ReturnType<typeof authorize>>;

/**
 * A dashboard is read by whoever holds a role on its base, or by whoever
 * reaches the base through its tables when every widget reads a table they
 * read: no title nor field of another table shows to them.
 */
async function dashboardAccess(
  ctx: Context,
  actor: Actor,
  dashboard: { id: string; baseId: string },
): Promise<void> {
  await baseAccess(
    ctx,
    actor,
    dashboard.baseId,
    "rows.read",
    "tables",
    "unknown_dashboard",
  );
  if (roleFor(actor.bindings, "base", dashboard.baseId)) return;
  const shown = await dashboardsReadable(
    ctx.db,
    actor.bindings,
    dashboard.baseId,
    [dashboard.id],
  );
  if (!shown.has(dashboard.id)) throw new AppError("access_denied");
}

/** The extension a widget names, as installed here; null when it is not. */
function installedExtension(ctx: Context, id: string) {
  return ctx.extensions?.installed.find((item) => item.id === id) ?? null;
}

function assertInstalled(ctx: Context, id: string): void {
  if (!installedExtension(ctx, id)) throw new AppError("unknown_extension");
}

export const dashboardsRouter = t.router({
  /**
   * The extensions the operator installed (ADR 0240), for whoever may
   * place a widget on a dashboard of the base.
   */
  extensions: asking({ asks: ["dashboards.manage"] })
    .input(listDashboardsInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await guardBase(ctx, input.baseId, "dashboards.manage");
        return { extensions: [...(ctx.extensions?.installed ?? [])] };
      }),
    ),
  list: asking({ asks: ["rows.read"] })
    .input(listDashboardsInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { bindings } = await guardBase(
          ctx,
          input.baseId,
          "rows.read",
          false,
          "tables",
        );
        const dashboards = await listDashboards(ctx.db, input.baseId);
        if (roleFor(bindings, "base", input.baseId)) return { dashboards };
        // Reached through its tables: only the dashboards whose every
        // widget reads a table they read (ADR 0131).
        const shown = await dashboardsReadable(
          ctx.db,
          bindings,
          input.baseId,
          dashboards.map((dashboard) => dashboard.id),
        );
        return {
          dashboards: dashboards.filter((dashboard) => shown.has(dashboard.id)),
        };
      }),
    ),
  get: asking({ asks: ["rows.read"] })
    .input(getDashboardInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const dashboard = await loadDashboard(ctx.db, input.dashboardId);
        await dashboardAccess(ctx, actor, dashboard);
        const board = await getDashboard(ctx.db, input.dashboardId);
        const tableIds = new Set([
          ...board.widgets.flatMap((widget) => {
            const id = widget.config.tableId;
            return typeof id === "string" ? [id] : [];
          }),
          ...filterTables(storedFilters(board.dashboard)),
        ]);
        const reader = { userId: actor.user.id, bindings: actor.bindings };
        const keys = await loadKeyColumnNames(ctx.db, [...tableIds]);
        return {
          dashboard: {
            ...board.dashboard,
            filters: filtersForReader(reader, board.dashboard, keys),
          },
          widgets: widgetsForReader(
            reader,
            dashboard.baseId,
            board.widgets,
            keys,
          ),
        };
      }),
    ),
  create: asking({ asks: ["dashboards.manage"] })
    .input(createDashboardInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await guardBase(
          ctx,
          input.baseId,
          "dashboards.manage",
        );
        for (const { kind, config } of input.widgets ?? []) {
          if (kind === "extension") {
            assertInstalled(ctx, String(config.extensionId));
          }
        }
        return createDashboard(ctx.db, user.id, input);
      }),
    ),
  reorder: asking({ asks: ["dashboards.manage"] })
    .input(reorderDashboardsInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await guardBase(
          ctx,
          input.baseId,
          "dashboards.manage",
        );
        await reorderDashboards(ctx.db, user.id, input.baseId, input.order);
        return { ok: true as const };
      }),
    ),
  update: asking({
    asks: ["dashboards.manage"],
    // Of a dashboard that someone else's link shows.
    also: ["publish", "data.export"],
  })
    .input(updateDashboardInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const dashboard = await loadDashboard(ctx.db, input.dashboardId);
        const { user, role, bindings } = await baseAccess(
          ctx,
          actor,
          dashboard.baseId,
          "dashboards.manage",
          "base",
          "unknown_dashboard",
        );
        if (input.filters) {
          await assertMayChangeLinked(
            ctx.db,
            { userId: user.id, bindings },
            role,
            dashboard,
          );
        }
        return updateDashboard(ctx.db, user.id, input, "web", {
          userId: user.id,
          bindings,
        });
      }),
    ),
  duplicate: asking({ asks: ["dashboards.manage"] })
    .input(duplicateDashboardInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const dashboard = await loadDashboard(ctx.db, input.dashboardId);
        const { user } = await baseAccess(
          ctx,
          actor,
          dashboard.baseId,
          "dashboards.manage",
          "base",
          "unknown_dashboard",
        );
        const names = await requestNames(ctx);
        return duplicateDashboard(
          ctx.db,
          user.id,
          dashboard.id,
          ({ name }, taken) => input.name ?? copyName(names, name, taken),
        );
      }),
    ),
  delete: asking({ asks: ["dashboards.manage"] })
    .input(deleteDashboardInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const dashboard = await loadDashboard(ctx.db, input.dashboardId);
        const { user } = await baseAccess(
          ctx,
          actor,
          dashboard.baseId,
          "dashboards.manage",
          "base",
          "unknown_dashboard",
        );
        await deleteDashboard(ctx.db, user.id, input.dashboardId);
        return { ok: true as const };
      }),
    ),
  upsertWidget: asking({
    asks: ["dashboards.manage"],
    // Of a dashboard that someone else's link shows.
    also: ["publish", "data.export"],
  })
    .input(upsertWidgetInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const dashboard = await loadDashboard(ctx.db, input.dashboardId);
        const { user, role, bindings } = await baseAccess(
          ctx,
          actor,
          dashboard.baseId,
          "dashboards.manage",
          "base",
          "unknown_dashboard",
        );
        await assertMayChangeLinked(
          ctx.db,
          { userId: user.id, bindings },
          role,
          dashboard,
        );
        // A widget names an extension of this instance. One it already
        // draws and the instance no longer holds is kept (its title, its
        // view can still be changed); none is given to a widget anew.
        if (input.kind === "extension") {
          const named = String(input.config.extensionId);
          const kept =
            input.widgetId !== undefined &&
            (await extensionDrawn(
              ctx.db,
              input.dashboardId,
              input.widgetId,
            )) === named;
          if (!kept) assertInstalled(ctx, named);
        }
        return upsertWidget(ctx.db, user.id, dashboard.baseId, input, "web", {
          userId: user.id,
          bindings,
        });
      }),
    ),
  deleteWidget: asking({ asks: ["dashboards.manage"] })
    .input(deleteWidgetInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const dashboard = await loadDashboard(ctx.db, input.dashboardId);
        const { user } = await baseAccess(
          ctx,
          actor,
          dashboard.baseId,
          "dashboards.manage",
          "base",
          "unknown_dashboard",
        );
        await deleteWidget(ctx.db, user.id, input.dashboardId, input.widgetId);
        return { ok: true as const };
      }),
    ),
  layout: asking({ asks: ["dashboards.manage"] })
    .input(layoutWidgetsInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const dashboard = await loadDashboard(ctx.db, input.dashboardId);
        const { user } = await baseAccess(
          ctx,
          actor,
          dashboard.baseId,
          "dashboards.manage",
          "base",
          "unknown_dashboard",
        );
        await layoutWidgets(ctx.db, user.id, input.dashboardId, input.widgets);
        return { ok: true as const };
      }),
    ),
  widgetData: asking({ asks: ["rows.read"], also: ["data.export"] })
    .input(widgetDataInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const { user, bindings } = actor;
        const { dashboard, widgets } = await getDashboard(
          ctx.db,
          input.dashboardId,
        );
        await dashboardAccess(ctx, actor, dashboard);
        const widget = widgets.find((item) => item.id === input.widgetId);
        if (!widget) throw new AppError("unknown_widget");
        const read = widget.config.tableId;
        if (typeof read === "string") {
          assertTokenMayExport(
            ctx,
            effectiveTableRole(bindings, read, dashboard.baseId),
          );
        }
        const data = await widgetData(
          { db: ctx.db },
          {
            widget,
            userId: user.id,
            bindings: readingBindings(ctx.tokenScope, bindings),
            timeZone: input.timeZone,
            filter: input.filter,
            chosen: input.chosen,
            dates: input.dates,
            canReadTable: (tableId) =>
              roleGrants(
                effectiveTableRole(bindings, tableId, dashboard.baseId),
                "rows.read",
              ),
          },
        );
        return data.kind === "extension"
          ? { ...data, extension: installedExtension(ctx, data.extensionId) }
          : data;
      }),
    ),
});
