import {
  actionsDone,
  AppError,
  type AutomationAction,
  type AutomationTrigger,
  createAutomationInputSchema,
  effectiveTableRole,
  tryAutomationInputSchema,
  updateAutomationInputSchema,
  linksMade,
  MAX_PRESSED_ROWS,
  rowIdSchema,
  timeZoneInputSchema,
} from "@tableurdb/core";
import type { AutomationRow } from "@tableurdb/db";
import { z } from "zod";
import {
  askedNow,
  assertAutomation,
  assertCalled,
  automationSeenBy,
  automationTableId,
  countWaiting,
  createAutomation,
  deleteAutomation,
  listAutomations,
  readsWhole,
  endWaits,
  listRuns,
  RUNS_ALONE,
  pressButton,
  runAutomation,
  type RunLeft,
  runsLeft,
  takeUpRuns,
  tryAutomation,
  unsavedAutomation,
  renewAutomationWebhook,
  saveAutomation,
  savingAsks,
  storedParts,
  setAutomationEnabled,
  stepsOutline,
  withoutScriptWords,
  type AutomationDeps,
  type Step,
} from "../automations.js";
import { trailCursorSchema } from "../trail-cursor.js";
import { pressButtonOnRows } from "../button-rows.js";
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
import { assertRowsInScope, rowsInScope } from "../data/rows.js";
import { resolveSmtp } from "../integrations/smtp.js";
import { logFault } from "../http.js";
import { findLiveTable } from "../services/rows.js";

/** What a press asks: to write the row, and what a run of its automations asks. */
const PRESS_ASKS = {
  asks: ["rows.write"],
  also: [
    "rows.read",
    "rows.delete",
    "data.import",
    "data.export",
    "publish",
    "automations.manage",
  ],
} as const satisfies Parameters<typeof asking>[0];

const pressInputSchema = z.object({
  tableId: z.uuid(),
  column: z.string().max(63),
  /** The zone the days of the button's condition are in. */
  timeZone: timeZoneInputSchema.optional(),
});

/** The table, read as whoever presses reads it, once its button is theirs. */
async function guardPress(
  ctx: Context,
  input: z.infer<typeof pressInputSchema>,
) {
  const { user, bindings, table } = await guardTable(
    ctx,
    input.tableId,
    "rows.write",
  );
  const { engine } = await readerEngine(ctx.db, table.id, {
    userId: user.id,
    bindings,
  });
  if (engine.access?.hidden(table.id, input.column)) {
    throw new AppError("invalid_automation");
  }
  const column = await ctx.db
    .selectFrom("dataColumns")
    .select("fieldType")
    .where("tableId", "=", table.id)
    .where("name", "=", input.column)
    .where(liveColumn())
    .executeTakeFirst();
  if (column?.fieldType !== "button") throw new AppError("invalid_automation");
  const reader = { userId: user.id, bindings };
  const readsWhole = await readsWholeBase(ctx.db, reader, table.baseId);
  return { userId: user.id, table, engine, readsWhole };
}

export async function automationDeps(ctx: Context): Promise<AutomationDeps> {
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
 * too, and what its actions ask (`savingAsks`). Of an action set aside, its
 * names alone, unless the automation `had` it just so: the save that puts it
 * back is asked the rest. Wherever it is saved from: an earlier version put
 * back is the same change (ADR 0198).
 */
export async function assertSaving(
  ctx: Context,
  table: TableRow,
  input: { trigger: AutomationTrigger; actions: AutomationAction[] },
  authorId: string,
  had: Parameters<typeof assertAutomation>[4] = {},
): Promise<void> {
  await assertAutomation(ctx.db, table, input, authorId, had);
  const actions = actionsDone(input.actions);
  if (input.trigger.type === "form_submitted") {
    await assertFormView(ctx, table.id, input.trigger.viewId);
  }
  await assertCalled(ctx.db, authorId, table.id, actions, (tableId) =>
    guardTable(ctx, tableId, "automations.manage"),
  );
  for (const { tableId, permission } of savingAsks(actions, table.id)) {
    await guardTable(ctx, tableId, permission);
  }
  const links = linksMade(actions, table.id);
  if (links.length > 0) {
    const policy = await readGateSettings(ctx.db);
    for (const { step } of links) {
      // A run has no password to give: it is told now, not at each run.
      // Where the instance asks people to be signed in, the run asks it.
      assertLinkAllowed(policy, { protected: false, signedInOnly: true });
      accessEnd(step.days, policy);
    }
  }
}

/** What an automation holds before a save of it. */
async function partsHad(ctx: Context, automationId: string) {
  const parts = await storedParts(ctx.db, [automationId]);
  return parts.get(automationId);
}

/** A saved automation, with its webhook address when one was just made. */
function withAddress(
  ctx: { env: { PUBLIC_URL: string } },
  saved: { id: string; updatedAt: Date; webhookToken?: string },
): { id: string; updatedAt: string; webhookUrl?: string } {
  return {
    id: saved.id,
    updatedAt: saved.updatedAt.toISOString(),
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

/**
 * The runs that failed and that a person may have go on, by their id: on a row
 * they read, still there unless its deletion is what started the run, and not
 * started now by somebody else, as whom it would act.
 */
async function runsTheyTakeUp(
  ctx: Context,
  access: TableAccess,
  automationId: string,
): Promise<{ automation: AutomationRow; runs: ReadonlyMap<string, RunLeft> }> {
  const automation = await ctx.db
    .selectFrom("automations")
    .selectAll()
    .where("id", "=", automationId)
    .executeTakeFirst();
  if (!automation) throw new AppError("no_row");
  const left = (await runsLeft(ctx.db, automation)).filter(
    ({ trigger, starterId }) =>
      trigger !== "manual" || starterId === access.user.id,
  );
  const read = await rowsTheyRead(
    ctx,
    access,
    left.map(({ rowId }) => rowId),
  );
  const theirs = left.filter(({ rowId, trigger }) => {
    if (rowId === null) return true;
    const row = read.get(rowId);
    return row && (row.title !== null || trigger === "row_deleted");
  });
  return { automation, runs: new Map(theirs.map((run) => [run.runId, run])) };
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
          savedBy: automation.savedBy,
          trigger: automation.trigger,
          actions: automation.actions,
        });
        const whole = await readsWhole(ctx.db, user.id, listed.map(parts));
        const automations = listed
          .filter((item) => whole(parts(item)))
          .map(({ savedBy: _account, ...shown }) => shown);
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
          await createAutomation(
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
        const had = await partsHad(ctx, input.automationId);
        await assertSaving(ctx, table, input, user.id, had);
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
  // What its author may do is asked as its condition or its figure is read.
  setEnabled: asking({
    asks: ["automations.manage"],
    also: ["rows.write", "data.export"],
  })
    .input(z.object({ automationId: z.uuid(), enabled: z.boolean() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await automationAccess(ctx, input.automationId);
        const { was, updatedAt } = await setAutomationEnabled(
          ctx.db,
          user.id,
          input.automationId,
          input.enabled,
        );
        return {
          ok: true as const,
          was: was.toISOString(),
          updatedAt: updatedAt.toISOString(),
        };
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
        // Those that wait alone, the first to go on first; those that failed
        // and may go on, left out of them all or not; those that failed; or
        // those that went on after an action that failed.
        only: z.enum(RUNS_ALONE).optional(),
        cursor: trailCursorSchema.optional(),
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await automationAccess(ctx, input.automationId);
        const left = await runsTheyTakeUp(ctx, access, input.automationId);
        const { runs, next } = await listRuns(ctx.db, input.automationId, {
          limit: input.limit,
          only: input.only,
          among: [...left.runs.keys()],
          cursor: input.cursor,
        });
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
        const apart = [...left.runs.values()].filter((run) => run.ranSince);
        return {
          next,
          // Of those that failed, how many they may have go on together, and
          // how many are left out of them: asked for one at a time.
          left: left.runs.size - apart.length,
          leftOut: apart.length,
          // How many wait, whether or not they are among those listed.
          waiting: await countWaiting(ctx.db, input.automationId),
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
                goesOnAt: null,
                ranSince: false,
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
              goesOnAt: left.runs.get(run.id)?.goesOnAt ?? null,
              ranSince: left.runs.get(run.id)?.ranSince ?? false,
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
   * Ends runs that wait before what is left of them is done: one, or all
   * those of the automation. Answers how many: one that has just gone on is
   * not among them.
   */
  stopWaiting: asking({ asks: ["automations.manage"] })
    .input(z.object({ automationId: z.uuid(), runId: z.uuid().optional() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        await automationAccess(ctx, input.automationId);
        return { stopped: await endWaits(ctx.db, input, "Stopped by hand") };
      }),
    ),
  /**
   * Has runs that failed go on from the action that failed: one, or all those
   * the person may, but where the automation has run on the row since: what is
   * left may be done already, which somebody looks at first. Each acts as it did, its automation's author or whoever
   * started it now, with their rights as they are then. Answers how many.
   */
  takeUp: asking({ asks: ["automations.manage"], filters: ["rows.read"] })
    .input(z.object({ automationId: z.uuid(), runId: z.uuid().optional() }))
    .mutation(({ ctx, input: { automationId, runId } }) =>
      handle(ctx, async () => {
        const access = await automationAccess(ctx, automationId);
        const at = await askedNow(ctx.db, automationId);
        const { automation, runs } = await runsTheyTakeUp(
          ctx,
          access,
          automationId,
        );
        const ids = [...runs.values()]
          .filter((run) =>
            runId === undefined ? !run.ranSince : run.runId === runId,
          )
          .map((run) => run.runId);
        const asked = { by: access.user.id, at };
        return { takenUp: await takeUpRuns(ctx.db, automation, ids, asked) };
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
   * sending, or keeping a run (`tryAutomation`): it is held to what a save
   * holds it to, asks what `runNow` asks, and reads only what whoever tries it reads.
   */
  try: asking(BY_HAND)
    .input(tryAutomationInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = input.automationId
          ? await automationAccess(ctx, input.automationId)
          : await guardTable(ctx, input.tableId, "automations.manage");
        if (table.id !== input.tableId) throw new AppError("no_row");
        const { automationId: id, ...shown } = input;
        const had = id ? await partsHad(ctx, id) : undefined;
        await assertSaving(ctx, table, input, user.id, had);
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
  pressButton: asking(PRESS_ASKS)
    .input(pressInputSchema.extend({ rowId: rowIdSchema }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { engine, ...presser } = await guardPress(ctx, input);
        await assertRowsInScope(ctx.db, engine, [input.rowId], "rows.write");
        const results = await pressButton(await automationDeps(ctx), {
          ...presser,
          rowId: input.rowId,
          column: input.column,
          timeZone: input.timeZone,
        });
        return { results };
      }),
    ),
  /**
   * The same button on several rows, one after the other. Answers for the
   * first of them, as many as a request has time for: the rest is asked again,
   * a little later when `paced` says this minute's runs are all taken.
   */
  pressButtonOnRows: asking(PRESS_ASKS)
    .input(
      pressInputSchema.extend({
        rowIds: z.array(rowIdSchema).min(1).max(MAX_PRESSED_ROWS),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { engine, ...presser } = await guardPress(ctx, input);
        const rowIds = [...new Set(input.rowIds)];
        return pressButtonOnRows(await automationDeps(ctx), {
          ...presser,
          rowIds,
          reached: new Set(
            await rowsInScope(ctx.db, engine, rowIds, "rows.write"),
          ),
          column: input.column,
          timeZone: input.timeZone,
        });
      }),
    ),
});
