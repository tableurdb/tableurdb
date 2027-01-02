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
  formConfigSchema,
  listBaseViewsInputSchema,
  listViewsInputSchema,
  reorderViewsInputSchema,
  roleGrants,
  rowValuesSchema,
  updateViewInputSchema,
  viewAllowance,
} from "@tableurdb/core";
import { z } from "zod";
import { granted } from "../access/declaration.js";
import { loadEngine } from "../data/engine.js";
import { answersTaken } from "../data/form-places.js";
import { offeredBy } from "../data/form-links.js";
import { formToTry } from "../data/open-share.js";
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
import { overOthers } from "../data/over-others.js";
import { hiddenColumnNames, readableTables } from "../data/acl.js";
import { publishViews } from "../realtime/channels.js";
import { tryAnswer } from "../services/form-answers.js";
import { logFault } from "../http.js";
import { linkColumns, logPublish } from "./catalog-shared.js";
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
import { publicConfig, ROWS_OFFERED } from "./share-config.js";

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

/** A form of whoever may set it, who holds `permission` on its table. */
async function formSet(
  ctx: Context,
  viewId: string,
  permission: "rows.read" | "rows.write",
) {
  const actor = await authorize(ctx);
  const view = await loadView(ctx.db, viewId);
  const { user, role, table } = await tableAccess(
    ctx,
    actor,
    view.tableId,
    permission,
    "unknown_view",
  );
  const { bindings } = actor;
  if (view.viewType !== "form") throw new AppError("unknown_view");
  if (!canEditView(view, user.id, role, { bindings, table })) {
    throw new AppError("access_denied");
  }
  return { user, bindings, view, table };
}

/** A form being tried: its settings are those of the screen it is set on. */
const formTriedSchema = z.object({ viewId: z.uuid(), form: formConfigSchema });

async function formTried(
  ctx: Context,
  { viewId, form }: z.infer<typeof formTriedSchema>,
) {
  const { user, bindings, ...set } = await formSet(ctx, viewId, "rows.write");
  return {
    ...(await formToTry(ctx.db, { userId: user.id, bindings }, set, form)),
    name: set.view.name,
    triedBy: user.displayName,
  };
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
        const allowed = viewAllowance(bindings, table.id, table.baseId);
        return {
          views: await listViews(
            ctx.db,
            input.tableId,
            user.id,
            hidden,
            allowed,
          ),
          /** Whether a view's earlier versions are theirs to see. */
          seesEveryField: hidden.size === 0,
          /** Whether these shared views are their rule: none is theirs to change. */
          bound: allowed !== null,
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
            id: input.id,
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
        const { view, table } = await formSet(ctx, input.viewId, "rows.read");
        return {
          taken: await answersTaken(ctx.db, { viewId: view.id, table }),
        };
      }),
    ),
  /**
   * A form as its visitors would find it, for whoever sets it: as it is on
   * their screen, saved yet or not (ADR 0302).
   */
  formToTry: asking({
    asks: ["rows.write"],
    also: ["views.manage", "schema.manage", "rows.read", "data.export"],
  })
    .input(formTriedSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const form = await formTried(ctx, input);
        return {
          name: form.name,
          form: publicConfig(form.config, form.fields).form ?? {},
          columns: linkColumns(
            form.engine,
            form.rows,
            form.fields,
            form.config.form ?? {},
          ),
          // What its link says now, which holds back no trial.
          window: form.standing,
          // Whom the page names as answering, where its link asks who does.
          visitor: form.visitor ? form.triedBy : null,
        };
      }),
    ),
  /** The rows that form offers in one of its fields, as a link of it would. */
  tryLinkRows: asking({
    asks: ["rows.write"],
    also: ["views.manage", "schema.manage", "rows.read", "data.export"],
  })
    .input(formTriedSchema.extend(ROWS_OFFERED))
    .query(({ ctx, input }) =>
      handle(ctx, async () => ({
        rows: await offeredBy(ctx.db, await formTried(ctx, input), input),
      })),
    ),
  /** What would become of an answer to that form: nothing of it is kept. */
  tryAnswer: asking({
    asks: ["rows.write"],
    also: ["views.manage", "schema.manage", "rows.read", "data.export"],
  })
    .input(
      formTriedSchema.extend({
        values: rowValuesSchema,
        timeZone: z.string().max(64).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () =>
        tryAnswer(
          {
            db: ctx.db,
            bus: ctx.bus,
            log: (error: unknown, message: string) =>
              logFault(ctx.req, error, message),
          },
          await formTried(ctx, input),
          input,
        ),
      ),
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
      handle(ctx, () =>
        overOthers(async () => {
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
    // A locked view is its table's, as its fields are.
    also: ["views.manage", "schema.manage", "members.manage"],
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
