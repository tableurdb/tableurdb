/**
 * Views of a table.
 */
import {
  copyName,
  AppError,
  type Binding,
  createViewInputSchema,
  deleteViewInputSchema,
  duplicateViewInputSchema,
  listBaseViewsInputSchema,
  listViewsInputSchema,
  reorderViewsInputSchema,
  roleGrants,
  updateViewInputSchema,
  viewAllowance,
} from "@tableurdb/core";
import { z } from "zod";
import { granted } from "../access/declaration.js";
import { loadEngine } from "../data/engine.js";
import { answersTaken } from "../data/form-places.js";
import {
  assertMayChangeLimit,
  canEditView,
  createView,
  duplicateView,
  listBaseViews,
  listViews,
  loadView,
  reorderViews,
  trashView,
  updateView,
  viewAuthor,
} from "../data/views.js";
import { hiddenColumnNames, readableTables } from "../data/acl.js";
import { publishViews } from "../realtime/channels.js";
import { logPublish } from "./catalog-shared.js";
import type { Context } from "./context.js";
import {
  authorize,
  grantedToPerson,
  guardBase,
  guardTable,
  handle,
  tableAccess,
} from "./guard.js";
import { asking, requestNames } from "./init.js";

/**
 * Whoever a list of views binds on a table changes none of its shared
 * views (ADR 0211): a view's filter and hidden fields are their rule.
 */
function assertSharedViewsOpen(
  bindings: readonly Binding[],
  table: { id: string; baseId: string },
): void {
  if (viewAllowance(bindings, table.id, table.baseId) !== null) {
    throw new AppError("access_denied");
  }
}

/**
 * Tells the open screens of a base that the views of a table changed, for
 * a view everyone of the table sees. A person's own view is theirs alone:
 * nobody else is told of it.
 */
async function tellViews(
  ctx: Context,
  table: { id: string; baseId: string },
  shared: boolean,
): Promise<void> {
  if (!shared) return;
  await publishViews(ctx.bus, table.baseId, table.id, logPublish(ctx));
}

export const catalogViewProcedures = {
  views: asking({ asks: ["rows.read"] })
    .input(listViewsInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, table } = await guardTable(
          ctx,
          input.tableId,
          "rows.read",
        );
        const hidden = await hiddenColumnNames(
          ctx.db,
          { userId: user.id, bindings },
          table,
        );
        return {
          views: await listViews(
            ctx.db,
            input.tableId,
            user.id,
            hidden,
            viewAllowance(bindings, table.id, table.baseId),
          ),
          /** Whether a view's earlier versions are theirs to see. */
          seesEveryField: hidden.size === 0,
        };
      }),
    ),
  /**
   * The views of a base, by name, for going to one from anywhere in it:
   * those of the tables this person reads, as each table lists them. A
   * role on one table is enough to be told that table's views.
   */
  baseViews: asking({ asks: ["rows.read"] })
    .input(listBaseViewsInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings } = await guardBase(
          ctx,
          input.baseId,
          "rows.read",
          false,
          "tables",
        );
        return {
          views: await listBaseViews(ctx.db, input.baseId, {
            userId: user.id,
            bindings,
          }),
        };
      }),
    ),
  createView: asking({ asks: ["views.manage"], also: ["rows.read"] })
    .input(createViewInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const personal = input.personal === true;
        const { user, bindings, table } = await guardTable(
          ctx,
          input.tableId,
          personal ? "rows.read" : "views.manage",
        );
        if (!personal) assertSharedViewsOpen(bindings, table);
        const { engine } = await loadEngine(
          ctx.db,
          input.tableId,
          readableTables(bindings, new Map()),
        );
        const made = await createView(
          ctx.db,
          engine,
          user.id,
          {
            tableId: input.tableId,
            name: input.name,
            viewType: input.viewType,
            config: input.config,
            ownerId: personal ? user.id : null,
          },
          await hiddenColumnNames(ctx.db, { userId: user.id, bindings }, table),
        );
        await tellViews(ctx, table, !personal);
        return made;
      }),
    ),
  /**
   * How many answers a form's links have taken and hold their place, for
   * whoever sets how many it takes.
   */
  formAnswers: asking({
    asks: ["rows.read"],
    also: ["views.manage", "schema.manage"],
  })
    .input(z.object({ viewId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user, role, table } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "rows.read",
          "unknown_view",
        );
        if (view.viewType !== "form") throw new AppError("unknown_view");
        if (
          !canEditView(view, user.id, role, {
            bindings: actor.bindings,
            table,
          })
        ) {
          throw new AppError("access_denied");
        }
        return {
          taken: await answersTaken(ctx.db, { viewId: view.id, table }),
        };
      }),
    ),
  updateView: asking({
    asks: ["rows.read"],
    also: [
      "views.manage",
      "schema.manage",
      "publish",
      "rows.write",
      "data.export",
      "members.manage",
    ],
  })
    .input(updateViewInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user, role, table } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "rows.read",
          "unknown_view",
        );
        if (
          !canEditView(view, user.id, role, {
            bindings: actor.bindings,
            table,
          }) ||
          (input.locked !== undefined && !granted(role, "schema.manage"))
        ) {
          throw new AppError("access_denied");
        }
        const { engine } = await loadEngine(ctx.db, view.tableId, () => true);
        const updated = await updateView(
          ctx.db,
          engine,
          await viewAuthor(
            ctx.db,
            { userId: user.id, bindings: actor.bindings },
            table,
            view,
            role,
            grantedToPerson(ctx, role, "members.manage"),
          ),
          view,
          input,
        );
        await tellViews(ctx, table, view.ownerId === null);
        return updated;
      }),
    ),
  duplicateView: asking({ asks: ["rows.read"], also: ["views.manage"] })
    .input(duplicateViewInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user, role, table } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "rows.read",
          "unknown_view",
        );
        const personal =
          !roleGrants(role, "views.manage") ||
          viewAllowance(actor.bindings, table.id, table.baseId) !== null;
        if (view.ownerId && view.ownerId !== user.id) {
          throw new AppError("access_denied");
        }
        const shared = !(personal || view.ownerId);
        const copy = await duplicateView(
          ctx.db,
          user.id,
          view,
          input.name ?? copyName(await requestNames(ctx), view.name),
          personal || view.ownerId ? user.id : null,
          await hiddenColumnNames(
            ctx.db,
            { userId: user.id, bindings: actor.bindings },
            table,
          ),
        );
        await tellViews(ctx, table, shared);
        return copy;
      }),
    ),
  reorderViews: asking({ asks: ["views.manage"] })
    .input(reorderViewsInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, table } = await guardTable(
          ctx,
          input.tableId,
          "views.manage",
        );
        assertSharedViewsOpen(bindings, table);
        await reorderViews(ctx.db, user.id, input.tableId, input.order);
        await tellViews(ctx, table, true);
        return { ok: true as const };
      }),
    ),
  deleteView: asking({
    asks: ["rows.read"],
    also: ["views.manage", "members.manage"],
  })
    .input(deleteViewInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const actor = await authorize(ctx);
        const view = await loadView(ctx.db, input.viewId);
        const { user, role, table } = await tableAccess(
          ctx,
          actor,
          view.tableId,
          "rows.read",
          "unknown_view",
        );
        if (
          !canEditView(view, user.id, role, { bindings: actor.bindings, table })
        ) {
          throw new AppError("access_denied");
        }
        await assertMayChangeLimit(
          ctx.db,
          view.id,
          grantedToPerson(ctx, role, "members.manage"),
        );
        await trashView(ctx.db, user.id, view);
        await tellViews(ctx, table, view.ownerId === null);
        return { ok: true as const };
      }),
    ),
};
