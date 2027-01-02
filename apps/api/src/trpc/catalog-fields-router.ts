/**
 * Fields: adding, changing, converting, ordering, and linking them.
 */
import {
  addColumnInputSchema,
  addLookupInputSchema,
  addOptionsInputSchema,
  addRelationInputSchema,
  addRollupInputSchema,
  AppError,
  type Binding,
  columnFromAddInput,
  conversionOptionsInputSchema,
  deleteColumnInputSchema,
  duplicateColumnInputSchema,
  fieldUsesInputSchema,
  previewConversionInputSchema,
  readsWhole,
  writesWhole,
  setPrimaryColumnInputSchema,
  updateColumnInputSchema,
} from "@tableurdb/core";
import { z } from "zod";
import { readingBindings } from "../auth/access.js";
import { insertComputed } from "../data/computed.js";
import { duplicateColumn } from "../data/data-ops.js";
import { addOptions } from "../data/field-options.js";
import { addRelation } from "../data/relations.js";
import {
  addColumn,
  planLongConversion,
  previewConversion,
  proposedOptions,
  setPrimaryColumn,
  updateColumn,
} from "../data/schema-ops.js";
import {
  assertBroughtHeld,
  assertRuleHeld,
  assertConditionSeen,
  assertNamesHold,
  assertNamesLeft,
  conditionUntold,
  assertRulesHold,
} from "../data/rule-reads.js";
import { fieldUses } from "../data/field-uses.js";
import { overOthers } from "../data/over-others.js";
import { trashColumn } from "../data/trash.js";
import { enqueueJob } from "../jobs.js";
import { publishCatalog, publishViews } from "../realtime/channels.js";
import type { Context } from "./context.js";
import { fieldsNamedTo, readableTables } from "../data/acl.js";
import { guardTable, handle } from "./guard.js";
import { queueDeps } from "./jobs-router.js";
import { asking, requestNames } from "./init.js";
import { assertFieldAsOpened, logPublish, standing } from "./catalog-shared.js";

/** The base of each table in one base: what a link inside it may reach. */
async function tablesOfBase(
  ctx: Context,
  baseId: string,
): Promise<Map<string, string>> {
  const rows = await ctx.db
    .selectFrom("dataTables")
    .select(["id", "baseId"])
    .where("baseId", "=", baseId)
    .execute();
  return new Map(rows.map((row) => [row.id, row.baseId]));
}

/** Whether the caller is told a field's values: read on every row. */
function readsField(
  ctx: Context,
  bindings: Binding[],
  table: { id: string; baseId: string },
  name: string,
): boolean {
  return readsWhole(readingBindings(ctx.tokenScope, bindings), table, name);
}

const reorderOptionsSchema = z.object({
  optionRenames: z
    .array(
      z.object({
        from: z.string().min(1).max(80),
        to: z.string().min(1).max(80),
      }),
    )
    .max(200)
    .optional(),
});

export const catalogFieldProcedures = {
  addColumn: asking({ asks: ["schema.manage"] })
    .input(addColumnInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        const reader = await standing(ctx, user);
        await assertConditionSeen(ctx.db, reader, table, input.config);
        const definition = columnFromAddInput(input);
        await assertRuleHeld(ctx.db, reader, table, definition);
        const created = await addColumn(
          ctx.db,
          user.id,
          table.id,
          definition,
          input.position,
        );
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return created;
      }),
    ),
  updateColumn: asking({ asks: ["schema.manage"] })
    .input(updateColumnInputSchema.extend(reorderOptionsSchema.shape))
    .mutation(({ ctx, input: { opened, ...input } }) =>
      handle(ctx, () =>
        overOthers(async () => {
          const { user, bindings, table } = await guardTable(
            ctx,
            input.tableId,
            "schema.manage",
          );
          const reader = { userId: user.id, bindings };
          await assertFieldAsOpened(ctx.db, reader, table, input, opened);
          await assertRulesHold(
            ctx.db,
            await standing(ctx, user),
            table,
            input,
          );
          const change = {
            ...input,
            readsWhole: readsField(ctx, bindings, table, input.name),
            writesWhole: writesWhole(bindings, table, input.name),
            conditionUntold:
              input.config?.button !== undefined &&
              (await conditionUntold(ctx.db, reader, table, input.name)),
          };
          // A long conversion goes to the background: its job says when it ends.
          const long = await planLongConversion(ctx.db, table, change);
          if (long) {
            const job = await enqueueJob(queueDeps(ctx), {
              kind: "convert_column",
              userId: user.id,
              baseId: table.baseId,
              tableId: table.id,
              input: { ...input, tableId: table.id },
            });
            return { ok: true as const, jobId: job.id };
          }
          await updateColumn(ctx.db, user.id, table, change);
          await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
          // Its views' filters followed: a page that is open reads them again.
          if (input.optionRenames?.length) {
            await publishViews(
              ctx.bus,
              table.baseId,
              table.id,
              logPublish(ctx),
            );
          }
          return { ok: true as const, jobId: null };
        }),
      ),
    ),
  /** A list's new options alone, from a cell or a paste. */
  addOptions: asking({ asks: ["schema.manage"] })
    .input(addOptionsInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        const options = await addOptions(ctx.db, user.id, table, input);
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return { options };
      }),
    ),
  duplicateColumn: asking({ asks: ["schema.manage"] })
    .input(duplicateColumnInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        const created = await duplicateColumn(
          ctx.db,
          user.id,
          table,
          input.name,
          await requestNames(ctx),
        );
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return created;
      }),
    ),
  previewConversion: asking({ asks: ["schema.manage"] })
    .input(previewConversionInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        const baseOf = await tablesOfBase(ctx, table.baseId);
        return previewConversion(ctx.db, table, input.name, input.fieldType, {
          ...(input.config ? { config: input.config } : {}),
          ...(input.timeZone ? { timeZone: input.timeZone } : {}),
          viewer: {
            userId: user.id,
            canRead: readableTables(bindings, baseOf),
            readsWhole: readsField(ctx, bindings, table, input.name),
          },
        });
      }),
    ),
  conversionOptions: asking({ asks: ["schema.manage"] })
    .input(conversionOptionsInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { bindings, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        // Options are the field's own values: told to who reads them all.
        return readsField(ctx, bindings, table, input.name)
          ? proposedOptions(ctx.db, table, input.name, input.fieldType)
          : { names: [], tooMany: false };
      }),
    ),
  /** What uses a field: asked before it is deleted, and changes nothing. */
  fieldUses: asking({ asks: ["schema.manage"] })
    .input(fieldUsesInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        return fieldUses(ctx.db, table, input.name, {
          userId: user.id,
          bindings,
        });
      }),
    ),
  deleteColumn: asking({ asks: ["schema.manage"] })
    .input(deleteColumnInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        await assertNamesLeft(ctx.db, await standing(ctx, user), table, input);
        const { views } = await trashColumn(
          ctx.db,
          user.id,
          table,
          input.name,
          await fieldsNamedTo(
            ctx.db,
            { userId: user.id, bindings },
            table.baseId,
            [...(await tablesOfBase(ctx, table.baseId)).keys()],
          ),
        );
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        if (views) {
          await publishViews(ctx.bus, table.baseId, table.id, logPublish(ctx));
        }
        return { ok: true as const };
      }),
    ),
  setPrimaryColumn: asking({ asks: ["schema.manage"] })
    .input(setPrimaryColumnInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        const reader = await standing(ctx, user);
        await assertNamesHold(ctx.db, reader, table, input.name);
        await setPrimaryColumn(ctx.db, user.id, table.id, input.name);
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return { ok: true as const };
      }),
    ),
  addRelation: asking({ asks: ["schema.manage"], also: ["rows.read"] })
    .input(addRelationInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        const target = await guardTable(
          ctx,
          input.targetTableId,
          input.twoWay ? "schema.manage" : "rows.read",
        );
        if (target.table.baseId !== table.baseId) {
          throw new AppError("invalid_relation");
        }
        const created = await addRelation(ctx.db, user.id, input);
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return created;
      }),
    ),
  addLookup: asking({ asks: ["schema.manage"] })
    .input(addLookupInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        await assertBroughtHeld(
          ctx.db,
          await standing(ctx, user),
          table,
          input,
        );
        const baseOf = await tablesOfBase(ctx, table.baseId);
        const created = await insertComputed(
          ctx.db,
          user.id,
          input,
          readableTables(bindings, baseOf),
        );
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return created;
      }),
    ),
  addRollup: asking({ asks: ["schema.manage"] })
    .input(addRollupInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        await assertBroughtHeld(
          ctx.db,
          await standing(ctx, user),
          table,
          input,
        );
        const baseOf = await tablesOfBase(ctx, table.baseId);
        const created = await insertComputed(
          ctx.db,
          user.id,
          input,
          readableTables(bindings, baseOf),
        );
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return created;
      }),
    ),
};
