import {
  AppError,
  type AutomationAction,
  type AutomationTrigger,
  createAutomationInputSchema,
  effectiveTableRole,
  tryAutomationInputSchema,
  updateAutomationInputSchema,
  importsFile,
  linksMade,
  rowIdSchema,
  trashesGoneRows,
  tablesTakenOut,
  timeZoneInputSchema,
} from "@tableurdb/core";
import { z } from "zod";
import {
  assertAutomation,
  assertCalled,
  automationSeenBy,
  automationTableId,
  deleteAutomation,
  listAutomations,
  readsWhole,
  listRuns,
  pressButton,
  runAutomation,
  tryAutomation,
  unsavedAutomation,
  renewAutomationWebhook,
  saveAutomation,
  writtenTables,
  setAutomationEnabled,
  stepsOutline,
  withoutScriptWords,
  type AutomationDeps,
  type Step,
} from "../automations.js";
import type { Context } from "./context.js";
import {
  authorize,
  guardTable,
  handle,
  type LoggedRow,
  rowsTheyRead,
  type TableAccess,
  tableAccess,
} from "./guard.js";
import { asking, t } from "./init.js";
import { accessEnd } from "../auth/delegated.js";
import { readGateSettings } from "../settings.js";
import {
  readerEngine,
  readsWholeBase,
  seesEveryField,
  tablesOfBase,
} from "../data/acl.js";
import type { TableRow } from "../data/engine.js";
import { liveColumn, liveView } from "../data/live.js";
import { assertLinkAllowed } from "../data/sharing.js";
import { assertRowsInScope } from "../data/rows.js";
import { resolveSmtp } from "../integrations/smtp.js";
import { logFault } from "../http.js";
import { findLiveTable } from "../services/rows.js";

async function automationDeps(ctx: Context): Promise<AutomationDeps> {
  const { config: smtp } = await resolveSmtp(ctx.db, ctx.env);
  return {
    db: ctx.db,
    bus: ctx.bus,
    smtp,
    files: ctx.files,
    webOrigin: ctx.env.PUBLIC_URL,
    log: (error, message) => logFault(ctx.req, error, message),
    // A run started by hand opens its automation's secrets as any other.
    key: ctx.env.AUTH_ENCRYPTION_KEY,
    rowsFixed: ctx.env,
  };
}

async function assertFormView(ctx: Context, tableId: string, viewId?: string) {
  if (!viewId) return;
  const view = await ctx.db
    .selectFrom("views")
    .select("id")
    .where("id", "=", viewId)
    .where("tableId", "=", tableId)
    .where("viewType", "=", "form")
    .where(liveView())
    .executeTakeFirst();
  if (!view) throw new AppError("invalid_automation");
}

/**
 * What saving an automation asks of whoever saves it, who becomes its
 * author, beyond managing automations: its names read as they see the
 * table, its form a form of the table, the automations it calls managed
 * too, a write of each table it writes, an
 * import into its own when it brings a file in, a deletion there when it
 * takes out what left the file, and an export of each table its values
 * leave (into another table, or out of the instance). Wherever it is saved from: an earlier version put
 * back is the same change (ADR 0198).
 */
export async function assertSaving(
  ctx: Context,
  table: TableRow,
  input: { trigger: AutomationTrigger; actions: AutomationAction[] },
  authorId: string,
): Promise<void> {
  await assertAutomation(ctx.db, table, input, authorId);
  if (input.trigger.type === "form_submitted") {
    await assertFormView(ctx, table.id, input.trigger.viewId);
  }
  await assertCalled(ctx.db, authorId, table.id, input.actions, (tableId) =>
    guardTable(ctx, tableId, "automations.manage"),
  );
  for (const tableId of writtenTables(input.actions)) {
    await guardTable(ctx, tableId, "rows.write");
  }
  if (importsFile(input.actions)) {
    await guardTable(ctx, table.id, "data.import");
  }
  if (trashesGoneRows(input.actions)) {
    await guardTable(ctx, table.id, "rows.delete");
  }
  for (const tableId of tablesTakenOut(input.actions, table.id)) {
    await guardTable(ctx, tableId, "data.export");
  }
  const links = linksMade(input.actions, table.id);
  if (links.length > 0) {
    const policy = await readGateSettings(ctx.db);
    for (const { tableId, step } of links) {
      await guardTable(ctx, tableId, "publish");
      await guardTable(ctx, tableId, "rows.write");
      // A run has no password to give: it is told now, not at each run.
      // Where the instance asks people to be signed in, the run asks it.
      assertLinkAllowed(policy, { protected: false, signedInOnly: true });
      accessEnd(step.days, policy);
    }
  }
}

/** A saved automation, with its webhook address when one was just made. */
function withAddress(
  ctx: { env: { PUBLIC_URL: string } },
  saved: { id: string; webhookToken?: string },
): { id: string; webhookUrl?: string } {
  return {
    id: saved.id,
    ...(saved.webhookToken
      ? {
          webhookUrl: `${ctx.env.PUBLIC_URL}/hooks/automations/${saved.webhookToken}`,
        }
      : {}),
  };
}

/**
 * An automation, for whoever may manage its table's automations and reads
 * it whole; to anyone else, as an id that names nothing.
 */
async function automationAccess(ctx: Context, automationId: string) {
  const access = await tableAccess(
    ctx,
    await authorize(ctx),
    await automationTableId(ctx.db, automationId),
    "automations.manage",
    "no_row",
  );
  await automationSeenBy(ctx.db, access.user.id, automationId);
  return access;
}

/** What a run started by hand asks, for real or as a trial. */
const BY_HAND = {
  asks: ["automations.manage"],
  also: [
    "rows.read",
    "rows.write",
    "rows.delete",
    "data.import",
    "data.export",
    "publish",
  ],
} as const;

/** What says a run started by hand, or a trial, is as whoever starts it. */
const asThemselves = (userId: string) => ({
  depth: 0,
  triggeredBy: userId,
  as: userId,
});

/**
 * The loops' rows these runs stopped at, that their reader reads: of the
 * automation's own table, and of others of its base.
 */
async function loopRowsTheyRead(
  ctx: Context,
  access: TableAccess,
  runs: ReadonlyArray<{ steps: readonly Pick<Step, "row">[] | null }>,
): Promise<(row: Step["row"]) => LoggedRow | undefined> {
  const byTable = new Map<string, string[]>();
  for (const { row } of runs.flatMap((run) => run.steps ?? [])) {
    if (!row) continue;
    byTable.set(row.tableId, [...(byTable.get(row.tableId) ?? []), row.id]);
  }
  const read = new Map<string, ReadonlyMap<string, LoggedRow>>();
  for (const [tableId, rowIds] of byTable) {
    const table =
      tableId === access.table.id
        ? access.table
        : await findLiveTable(ctx.db, tableId);
    if (table?.baseId !== access.table.baseId) continue;
    const role = effectiveTableRole(access.bindings, table.id, table.baseId);
    if (!role) continue;
    read.set(
      tableId,
      await rowsTheyRead(ctx, { ...access, table, role }, rowIds),
    );
  }
  return (row) => (row ? read.get(row.tableId)?.get(row.id) : undefined);
}

export const automationsRouter = t.router({
  list: asking({ asks: ["automations.manage"] })
    .input(z.object({ tableId: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "automations.manage",
        );
        const listed = await listAutomations(ctx.db, input.tableId);
        const parts = (automation: (typeof listed)[number]) => ({
          tableId: input.tableId,
          trigger: automation.trigger,
          actions: automation.actions,
        });
        const whole = await readsWhole(ctx.db, user.id, listed.map(parts));
        const automations = listed.filter((item) => whole(parts(item)));
        return {
          automations,
          // Those that name a field hidden from them: how many, and no more.
          withheld: listed.length - automations.length,
          // Whether their earlier versions are shown to them.
          earlier: await seesEveryField(
            ctx.db,
            user.id,
            await tablesOfBase(ctx.db, table.baseId),
          ),
        };
      }),
    ),
  create: asking({
    asks: ["automations.manage"],
    also: [
      "rows.write",
      "rows.delete",
      "data.import",
      "data.export",
      "publish",
    ],
  })
    .input(createAutomationInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "automations.manage",
        );
        await assertSaving(ctx, table, input, user.id);
        return withAddress(
          ctx,
          await saveAutomation(
            ctx.db,
            { ...input, createdBy: user.id },
            ctx.env.AUTH_ENCRYPTION_KEY,
          ),
        );
      }),
    ),
  update: asking({
    asks: ["automations.manage"],
    also: [
      "rows.write",
      "rows.delete",
      "data.import",
      "data.export",
      "publish",
    ],
  })
    .input(updateAutomationInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await automationAccess(ctx, input.automationId);
        await assertSaving(ctx, table, input, user.id);
        return withAddress(
          ctx,
          await saveAutomation(
            ctx.db,
            {
              ...input,
              id: input.automationId,
              tableId: table.id,
              createdBy: user.id,
            },
            ctx.env.AUTH_ENCRYPTION_KEY,
          ),
        );
      }),
    ),
  /** A new secret address for a webhook automation, shown once. */
  renewWebhook: asking({ asks: ["automations.manage"] })
    .input(z.object({ automationId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await automationAccess(ctx, input.automationId);
        const token = await renewAutomationWebhook(
          ctx.db,
          user.id,
          input.automationId,
        );
        return {
          webhookUrl: `${ctx.env.PUBLIC_URL}/hooks/automations/${token}`,
        };
      }),
    ),
  setEnabled: asking({ asks: ["automations.manage"] })
    .input(z.object({ automationId: z.uuid(), enabled: z.boolean() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await automationAccess(ctx, input.automationId);
        await setAutomationEnabled(
          ctx.db,
          user.id,
          input.automationId,
          input.enabled,
        );
        return { ok: true as const };
      }),
    ),
  delete: asking({ asks: ["automations.manage"] })
    .input(z.object({ automationId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await automationAccess(ctx, input.automationId);
        await deleteAutomation(ctx.db, user.id, input.automationId);
        return { ok: true as const };
      }),
    ),
  runs: asking({ asks: ["automations.manage"], filters: ["rows.read"] })
    .input(
      z.object({
        automationId: z.uuid(),
        limit: z.int().min(1).max(200).default(50),
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await automationAccess(ctx, input.automationId);
        const runs = await listRuns(ctx.db, input.automationId, input.limit);
        const whole = await readsWholeBase(
          ctx.db,
          { userId: access.user.id, bindings: access.bindings },
          access.table.baseId,
        );
        const read = await rowsTheyRead(
          ctx,
          access,
          runs.map((run) => run.rowId),
        );
        const readInLoop = await loopRowsTheyRead(ctx, access, runs);
        return {
          // A run on a row their rule keeps from them: when, how it was
          // started and whether it held, not which row nor what its
          // scripts wrote of it. On any other, what its scripts wrote is
          // for whoever reads all they may have read, or started it now.
          runs: runs.map(({ starterId, rowId, ...run }) => {
            const row = rowId === null ? null : (read.get(rowId) ?? null);
            if (rowId !== null && row === null) {
              return {
                ...run,
                row,
                steps: stepsOutline(run.steps),
                error: null,
              };
            }
            const theirs =
              run.trigger === "manual" && starterId === access.user.id;
            const told = whole || theirs ? run : withoutScriptWords(run);
            return {
              ...told,
              row,
              steps:
                told.steps?.map(({ row: at, ...step }) => {
                  const found = readInLoop(at);
                  return found && at
                    ? { ...step, row: { ...found, tableId: at.tableId } }
                    : step;
                }) ?? null,
            };
          }),
        };
      }),
    ),
  /**
   * Runs an automation now, on one row when given, to try it out: as
   * whoever runs it, who reads, writes, deletes and exports only what they
   * may. It asks what a run the queue starts asks (`automation_run`): a
   * script reads the rows it makes and lists, and may delete some.
   */
  runNow: asking(BY_HAND)
    .input(z.object({ automationId: z.uuid(), rowId: rowIdSchema.optional() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await automationAccess(ctx, input.automationId);
        const automation = await ctx.db
          .selectFrom("automations")
          .selectAll()
          .where("id", "=", input.automationId)
          .executeTakeFirst();
        if (!automation) throw new AppError("no_row");
        return runAutomation(await automationDeps(ctx), automation, {
          rowId: input.rowId,
          trigger: "manual",
          ...asThemselves(user.id),
        });
      }),
    ),
  /**
   * Tries an automation as it is on screen, saved or not, without writing,
   * sending, calling, or keeping a run: it is held to what a save holds it
   * to, asks what `runNow` asks, and reads only what whoever tries it reads.
   */
  try: asking(BY_HAND)
    .input(tryAutomationInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = input.automationId
          ? await automationAccess(ctx, input.automationId)
          : await guardTable(ctx, input.tableId, "automations.manage");
        if (table.id !== input.tableId) throw new AppError("no_row");
        await assertSaving(ctx, table, input, user.id);
        const { automationId: id, ...shown } = input;
        return tryAutomation(
          await automationDeps(ctx),
          await unsavedAutomation(
            ctx.db,
            { ...shown, id, createdBy: user.id },
            ctx.env.AUTH_ENCRYPTION_KEY,
          ),
          asThemselves(user.id),
        );
      }),
    ),
  /**
   * A click on a button cell that runs automations, each as its author: on
   * a row the presser's rule lets them write, through a button they see.
   * Each run asks what a run the queue starts asks (`automation_run`).
   */
  pressButton: asking({
    asks: ["rows.write"],
    also: [
      "rows.read",
      "rows.delete",
      "data.import",
      "data.export",
      "publish",
      "automations.manage",
    ],
  })
    .input(
      z.object({
        tableId: z.uuid(),
        rowId: rowIdSchema,
        column: z.string().max(63),
        timeZone: timeZoneInputSchema.optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.write");
        const { user, table } = access;
        const { engine } = await readerEngine(ctx.db, table.id, {
          userId: user.id,
          bindings: access.bindings,
        });
        if (engine.access?.hidden(table.id, input.column)) {
          throw new AppError("invalid_automation");
        }
        await assertRowsInScope(ctx.db, engine, [input.rowId], "rows.write");
        const column = await ctx.db
          .selectFrom("dataColumns")
          .select("fieldType")
          .where("tableId", "=", table.id)
          .where("name", "=", input.column)
          .where(liveColumn())
          .executeTakeFirst();
        if (column?.fieldType !== "button")
          throw new AppError("invalid_automation");
        const results = await pressButton(await automationDeps(ctx), {
          userId: user.id,
          table,
          rowId: input.rowId,
          column: input.column,
          timeZone: input.timeZone,
        });
        return { results };
      }),
    ),
});
