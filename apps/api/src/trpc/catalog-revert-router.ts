import {
  AppError,
  earlierInputSchema,
  type ErrorCode,
  type FieldType,
  followsFields,
  isComputedType,
  isRelationType,
  type Permission,
  type RevertKind,
  revertCatalogInputSchema,
} from "@tableurdb/core";
import { loadBindings } from "../auth/access.js";
import { automationSeenBy } from "../automations.js";
import { seesEveryField, tablesOfBase } from "../data/acl.js";
import { webhookSeenBy } from "../webhooks.js";
import { assertRulesHold } from "../data/rule-reads.js";
import { assertMayChangeLinked } from "../data/dashboard-links.js";
import { canEditView, viewAuthor } from "../data/views.js";
import {
  listEarlier,
  locateRevert,
  revertCatalog,
  type RevertChecks,
} from "../data/revert.js";
import { publishCatalog } from "../realtime/channels.js";
import { assertSaving } from "./automations-router.js";
import { assertWebhookColumns } from "./catalog-sharing-router.js";
import {
  assertGrants,
  authorize,
  baseAccess,
  grantedToPerson,
  handle,
  tableAccess,
} from "./guard.js";
import type { Context } from "./context.js";
import { asking } from "./init.js";
import { logFault } from "../http.js";

function logPublish(ctx: Context) {
  return (error: unknown) => logFault(ctx.req, error, "catalog publish failed");
}

/**
 * What `locateRevert` answers for an id of each kind that names nothing:
 * whoever holds no role where it is gets the same answer.
 */
const REVERT_ABSENT = {
  base: "no_row",
  table: "no_row",
  column: "unknown_column",
  view: "no_row",
  folder: "unknown_folder",
  dashboard: "unknown_dashboard",
  widget: "unknown_widget",
  automation: "no_row",
  webhook: "no_row",
} as const satisfies Record<RevertKind, ErrorCode>;

/**
 * What reading and putting back each kind's earlier versions asks: what
 * changing it asks, since putting one back is the same change (ADR 0198).
 * A view asks what its own change asks, apart.
 */
const CHANGE_ASKS = {
  base: "base.manage",
  table: "schema.manage",
  column: "schema.manage",
  folder: "schema.manage",
  dashboard: "dashboards.manage",
  widget: "dashboards.manage",
  automation: "automations.manage",
  webhook: "webhooks.manage",
} as const satisfies Record<Exclude<RevertKind, "view">, Permission>;

/** Whether a field's settings name others, here or through a link. */
const readsOthers = (fieldType: FieldType) =>
  fieldType === "button" ||
  followsFields(fieldType) ||
  isComputedType(fieldType) ||
  isRelationType(fieldType);

async function assertSeesEvery(
  ctx: Context,
  userId: string,
  tableIds: readonly string[],
): Promise<void> {
  if (!(await seesEveryField(ctx.db, userId, tableIds))) {
    throw new AppError("access_denied");
  }
}

async function guarded(
  ctx: Context,
  kind: (typeof earlierInputSchema)["_output"]["kind"],
  id: string,
) {
  const actor = await authorize(ctx);
  const loaded = await locateRevert(ctx.db, kind, id);
  const absent = REVERT_ABSENT[kind];
  if (kind === "view") {
    if (!loaded.tableId || !loaded.view) throw new AppError("no_row");
    const { user, role, bindings, table } = await tableAccess(
      ctx,
      actor,
      loaded.tableId,
      "rows.read",
      absent,
    );
    if (
      loaded.personal ||
      !canEditView(loaded.view, user.id, role, { bindings, table })
    ) {
      throw new AppError("access_denied");
    }
    // An earlier version is shown and put back whole, with what it says of
    // the fields their rules hide: it is for those who see every field.
    const author = await viewAuthor(
      ctx.db,
      { userId: user.id, bindings },
      table,
      loaded.view,
      role,
      grantedToPerson(ctx, role, "members.manage"),
    );
    if (author.hidden.size > 0) throw new AppError("access_denied");
    return { userId: user.id, role, loaded: { ...loaded, author } };
  }
  if (loaded.tableId) {
    const { user, role } = await tableAccess(
      ctx,
      actor,
      loaded.tableId,
      CHANGE_ASKS[kind],
      absent,
    );
    // One they are not shown is not there for them. An earlier version is
    // shown and put back whole, with every field it named: it is for those
    // who see each of them, as a view's is. An automation may name any
    // table of its base.
    if (kind === "automation") {
      await automationSeenBy(ctx.db, user.id, id);
      await assertSeesEvery(
        ctx,
        user.id,
        await tablesOfBase(ctx.db, loaded.baseId),
      );
    } else if (kind === "webhook") {
      await webhookSeenBy(ctx.db, user.id, id);
      await assertSeesEvery(ctx, user.id, [loaded.tableId]);
    } else if (loaded.column && readsOthers(loaded.column.fieldType)) {
      // What it reads may be worked out from any table of the base.
      await assertSeesEvery(
        ctx,
        user.id,
        await tablesOfBase(ctx.db, loaded.baseId),
      );
    }
    return { userId: user.id, role, loaded };
  }
  const { user, role } = await baseAccess(
    ctx,
    actor,
    loaded.baseId,
    CHANGE_ASKS[kind],
    "base",
    absent,
  );
  return { userId: user.id, role, loaded };
}

/** What saving an automation or a webhook asks, of the version put back. */
function savingChecks(ctx: Context, userId: string): RevertChecks {
  return {
    // Whoever puts back an automation reads every field of its base
    // (`assertSeesEvery`): what is aside in it names nothing hidden from them.
    automation: (table, input) =>
      assertSaving(ctx, table, input, userId, input.actions),
    webhook: (tableId, input) =>
      assertWebhookColumns(ctx, tableId, userId, input),
    column: async (table, input) =>
      assertRulesHold(
        ctx.db,
        { userId, bindings: await loadBindings(ctx.db, userId) },
        table,
        input,
      ),
  };
}

/** The permissions a kind other than the plain call's (a base) asks. */
const KINDS_ALSO = [
  "schema.manage",
  "dashboards.manage",
  "automations.manage",
  "webhooks.manage",
  "rows.read",
  "views.manage",
  "publish",
  "rows.delete",
  "data.import",
  "data.export",
  "members.manage",
] as const satisfies readonly Permission[];

export const catalogRevertProcedures = {
  earlier: asking({ asks: ["base.manage"], also: KINDS_ALSO })
    .input(earlierInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { loaded } = await guarded(ctx, input.kind, input.id);
        return {
          events: await listEarlier(ctx.db, input.kind, input.id, loaded),
        };
      }),
    ),
  revert: asking({
    asks: ["base.manage"],
    // What saving an automation put back asks of the tables it writes.
    also: [...KINDS_ALSO, "rows.write"],
  })
    .input(revertCatalogInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { userId, role, loaded } = await guarded(
          ctx,
          input.kind,
          input.id,
        );
        // A webhook sends the table's rows out of the instance: an export,
        // as its change asks.
        if (input.kind === "webhook") assertGrants(role, "data.export");
        // What a dashboard's link shows changes with the version put back.
        const dashboardId =
          input.kind === "dashboard"
            ? input.id
            : input.kind === "widget"
              ? loaded.current.dashboardId
              : undefined;
        if (typeof dashboardId === "string") {
          await assertMayChangeLinked(
            ctx.db,
            { userId, bindings: await loadBindings(ctx.db, userId) },
            role,
            { id: dashboardId, baseId: loaded.baseId },
          );
        }
        await revertCatalog(
          ctx.db,
          userId,
          input,
          loaded,
          ctx.env.AUTH_ENCRYPTION_KEY,
          savingChecks(ctx, userId),
        );
        await publishCatalog(ctx.bus, loaded.baseId, logPublish(ctx));
        return { ok: true as const };
      }),
    ),
};
