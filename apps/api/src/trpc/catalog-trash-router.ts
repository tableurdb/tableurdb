/**
 * The trash of bases, tables, fields, views, and dashboards.
 */
import {
  AppError,
  effectiveTableRole,
  purgeTrashInputSchema,
  restoreInputSchema,
  roleGrants,
  roleFor,
  trashListInputSchema,
} from "@tableurdb/core";
import { demand, holds } from "../access/declaration.js";
import { enqueueJob } from "../jobs.js";
import {
  baseTrashItems,
  itemBaseId,
  listTrash,
  listTrashedBases,
  loadTrashedDashboard,
  loadTrashedTable,
  loadTrashedView,
  restoreBase,
  restoreColumn,
  restoreDashboard,
  restoreTable,
  restoreView,
  trashedColumnTable,
} from "../data/trash.js";
import { assertMayChangeLinked } from "../data/dashboard-links.js";
import { loadEngine } from "../data/engine.js";
import { assertBackHeld } from "../data/rule-reads.js";
import {
  assertMayChangeLimit,
  assertViewBackHeld,
  canEditView,
  viewAuthor,
} from "../data/views.js";
import { publishCatalog } from "../realtime/channels.js";
import {
  authorize,
  baseAccess,
  grantedToPerson,
  guardBase,
  handle,
  tableAccess,
} from "./guard.js";
import { asking } from "./init.js";
import { queueDeps } from "./jobs-router.js";
import { logPublish, standing } from "./catalog-shared.js";

export const catalogTrashProcedures = {
  /** What a base's trash holds that the caller may restore. */
  trash: asking({
    asks: ["rows.read"],
    filters: [
      "schema.manage",
      "views.manage",
      "dashboards.manage",
      "base.manage",
      "members.manage",
    ],
  })
    .input(trashListInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, role } = await guardBase(
          ctx,
          input.baseId,
          "rows.read",
          false,
          "tables",
        );
        const shapeBase = roleGrants(role, "schema.manage");
        const items = await listTrash(ctx.db, input.baseId, user.id);
        const tableRole = (tableId: string | null) =>
          tableId ? effectiveTableRole(bindings, tableId, input.baseId) : null;
        return {
          items: items.filter((item) => {
            if (item.kind === "table") return shapeBase;
            if (item.kind === "dashboard") {
              return roleGrants(role, "dashboards.manage");
            }
            if (item.kind === "column") {
              return roleGrants(tableRole(item.tableId), "schema.manage");
            }
            const on = tableRole(item.tableId);
            return (
              on !== null &&
              item.tableId !== null &&
              item.view !== undefined &&
              canEditView(item.view, user.id, on, {
                bindings,
                table: { id: item.tableId, baseId: input.baseId },
              }) &&
              (!item.view.limits || grantedToPerson(ctx, on, "members.manage"))
            );
          }),
          canPurge: roleGrants(role, "base.manage"),
        };
      }),
    ),
  /** Bases in the trash that the caller managed. */
  trashedBases: asking({ filters: ["base.manage"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      const { bindings } = await authorize(ctx);
      const managed = bindings
        .filter(
          (binding) =>
            binding.scope === "base" && roleGrants(binding.role, "base.manage"),
        )
        .map((binding) => binding.scopeId);
      return { items: await listTrashedBases(ctx.db, managed) };
    }),
  ),
  restore: asking({
    asks: ["base.manage"],
    also: [
      "schema.manage",
      "rows.read",
      "views.manage",
      "members.manage",
      "dashboards.manage",
      "publish",
      "data.export",
      "rows.write",
    ],
  })
    .input(restoreInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        // Who asks comes first, and whoever holds no role where the thing
        // is hears what an id that names nothing is answered.
        const actor = await authorize(ctx);
        switch (input.kind) {
          case "base": {
            const { user, bindings } = actor;
            demand(roleFor(bindings, "base", input.id), "base.manage");
            await restoreBase(ctx.db, user.id, input.id);
            await publishCatalog(ctx.bus, input.id, logPublish(ctx));
            return { baseId: input.id, tableId: null };
          }
          case "table": {
            const table = await loadTrashedTable(ctx.db, input.id);
            const { user } = await baseAccess(
              ctx,
              actor,
              table.baseId,
              "schema.manage",
              "base",
              "no_row",
            );
            await assertBackHeld(
              ctx.db,
              await standing(ctx, user),
              table.baseId,
              {
                tableId: table.id,
              },
            );
            await restoreTable(ctx.db, user.id, table.id);
            await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
            return { baseId: table.baseId, tableId: table.id };
          }
          case "column": {
            const owner = await trashedColumnTable(ctx.db, input.id);
            const { user } = await tableAccess(
              ctx,
              actor,
              owner.tableId,
              "schema.manage",
              "no_row",
            );
            await assertBackHeld(
              ctx.db,
              await standing(ctx, user),
              owner.baseId,
              {
                columnId: input.id,
              },
            );
            await restoreColumn(ctx.db, user.id, input.id);
            await publishCatalog(ctx.bus, owner.baseId, logPublish(ctx));
            return { baseId: owner.baseId, tableId: owner.tableId };
          }
          case "view": {
            const view = await loadTrashedView(ctx.db, input.id);
            const { user, role, bindings, table } = await tableAccess(
              ctx,
              actor,
              view.tableId,
              "rows.read",
              "no_row",
            );
            if (!canEditView(view, user.id, role, { bindings, table })) {
              throw new AppError("access_denied");
            }
            const managesMembers = grantedToPerson(ctx, role, "members.manage");
            await assertMayChangeLimit(ctx.db, view.id, managesMembers);
            const { engine } = await loadEngine(ctx.db, table.id, () => true);
            await assertViewBackHeld(
              ctx.db,
              engine,
              await viewAuthor(
                ctx.db,
                { userId: user.id, bindings },
                table,
                view,
                role,
                managesMembers,
              ),
              view,
            );
            await restoreView(ctx.db, user.id, view);
            return { baseId: table.baseId, tableId: table.id };
          }
          case "dashboard": {
            const dashboard = await loadTrashedDashboard(ctx.db, input.id);
            const { user, role } = await baseAccess(
              ctx,
              actor,
              dashboard.baseId,
              "dashboards.manage",
              "base",
              "no_row",
            );
            if (dashboard.deletedBy !== user.id) {
              const reader = await standing(ctx, user);
              await assertMayChangeLinked(ctx.db, reader, role, dashboard);
            }
            await restoreDashboard(ctx.db, user.id, dashboard);
            return { baseId: dashboard.baseId, tableId: null };
          }
        }
      }),
    ),
  /** Deletes items of a base's trash for good, in a background job. */
  purgeTrash: asking({ also: ["bases.oversee"], filters: ["base.manage"] })
    .input(purgeTrashInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings } = await authorize(ctx);
        demand(roleFor(bindings, "base", input.baseId), "base.manage");
        const items =
          input.items ?? (await baseTrashItems(ctx.db, input.baseId, user.id));
        if (items.length === 0) return { jobId: null };
        for (const item of items) {
          if ((await itemBaseId(ctx.db, item)) !== input.baseId) {
            throw new AppError("invalid_restore");
          }
        }
        if (input.dropSchema) {
          if (!holds(user, "bases.oversee"))
            throw new AppError("access_denied");
          const dropsBase = items.some(
            (item) => item.kind === "base" && item.id === input.baseId,
          );
          if (!dropsBase) throw new AppError("invalid_arguments");
          const home = await ctx.db
            .selectFrom("bases")
            .select("homeSchema")
            .where("id", "=", input.baseId)
            .executeTakeFirst();
          if (home?.homeSchema !== input.dropSchema) {
            throw new AppError("invalid_arguments");
          }
        }
        const job = await enqueueJob(queueDeps(ctx), {
          kind: "trash_purge",
          userId: user.id,
          baseId: input.baseId,
          input: {
            baseId: input.baseId,
            items,
            ...(input.dropSchema ? { dropSchema: input.dropSchema } : {}),
          },
        });
        return { jobId: job.id };
      }),
    ),
};
