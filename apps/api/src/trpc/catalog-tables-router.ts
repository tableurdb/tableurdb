/**
 * Tables, and the folders they are kept in.
 */
import {
  AppError,
  createTableInputSchema,
  deleteTableInputSchema,
  duplicateTableInputSchema,
  assertCircuitDefinition,
  definitionOf,
  getTableCircuitInputSchema,
  isPrimaryType,
  isWritableType,
  listCircuitTemplatesInputSchema,
  saveCircuitInputSchema,
  reorderTablesInputSchema,
  updateTableInputSchema,
  roleGrants,
} from "@tableurdb/core";
import {
  circuitCounts,
  listCircuitTemplates,
  saveTableCircuit,
  loadTableCircuit,
  withoutFields,
} from "../data/status-circuits.js";
import { tellStepsGone } from "../automations.js";
import { logFault } from "../http.js";
import { enqueueJob } from "../jobs.js";
import {
  createFolder,
  createFolderInputSchema,
  deleteFolder,
  deleteFolderInputSchema,
  moveTableToFolder,
  moveTableToFolderInputSchema,
  reorderFolderTables,
  reorderFolderTablesInputSchema,
  reorderFolders,
  reorderFoldersInputSchema,
  updateFolder,
  updateFolderInputSchema,
} from "../data/folders.js";
import { insertTable, reorderTables, updateTable } from "../data/schema-ops.js";
import {
  assertMayCopyRows,
  assertTakesCopies,
  assertNameFree,
} from "../data/data-ops.js";
import { hiddenColumnNames } from "../data/acl.js";
import { assertStatesHold } from "../data/rule-reads.js";
import { trashTable } from "../data/trash.js";
import { publishCatalog } from "../realtime/channels.js";
import {
  authorize,
  baseAccess,
  guardBase,
  guardTable,
  handle,
} from "./guard.js";
import { asking, requestNames } from "./init.js";
import { automationDeps } from "./automations-router.js";
import { queueDeps } from "./jobs-router.js";
import { logPublish, standing } from "./catalog-shared.js";
import type { Context } from "./context.js";

/**
 * A folder of a base, for whoever may change the base's structure; to
 * anyone with no role there, as an id that names nothing.
 */
async function folderAccess(ctx: Context, folderId: string) {
  const actor = await authorize(ctx);
  const folder = await ctx.db
    .selectFrom("tableFolders")
    .select(["id", "baseId", "deletedAt"])
    .where("id", "=", folderId)
    .executeTakeFirst();
  if (!folder || folder.deletedAt) throw new AppError("unknown_folder");
  const { user } = await baseAccess(
    ctx,
    actor,
    folder.baseId,
    "schema.manage",
    "base",
    "unknown_folder",
  );
  return { user, folder };
}

export const catalogTableProcedures = {
  createTable: asking({ asks: ["schema.manage"] })
    .input(createTableInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await guardBase(ctx, input.baseId, "schema.manage");
        // A copy or an import keeps the fields it was given; a table made
        // here is told what it lacks.
        if (!input.columns.some((column) => isPrimaryType(column.fieldType))) {
          throw new AppError("primary_field_needed");
        }
        const created = await insertTable(ctx.db, user.id, {
          ...input,
          viewName: (await requestNames(ctx)).grid,
        });
        await publishCatalog(ctx.bus, input.baseId, logPublish(ctx));
        return created;
      }),
    ),
  /** Copies a table in the background; the job's result names the copy. */
  duplicateTable: asking({ asks: ["schema.manage"], also: ["data.export"] })
    .input(duplicateTableInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        const baseId = input.baseId ?? table.baseId;
        await guardBase(ctx, table.baseId, "schema.manage");
        if (baseId !== table.baseId) {
          await guardBase(ctx, baseId, "schema.manage");
          await assertTakesCopies(ctx.db, baseId);
        }
        if (input.withData) {
          assertMayCopyRows({ userId: user.id, bindings }, table);
        }
        if (input.name !== undefined) {
          await assertNameFree(ctx.db, baseId, input.name);
        }
        const job = await enqueueJob(queueDeps(ctx), {
          kind: "duplicate_table",
          userId: user.id,
          baseId: table.baseId,
          tableId: table.id,
          input: {
            tableId: table.id,
            baseId,
            name: input.name,
            locale: (await requestNames(ctx)).locale,
            withData: input.withData,
          },
        });
        return { jobId: job.id };
      }),
    ),
  updateTable: asking({ asks: ["schema.manage"] })
    .input(updateTableInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        await updateTable(ctx.db, user.id, input);
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return { ok: true as const };
      }),
    ),
  reorderTables: asking({ asks: ["schema.manage"] })
    .input(reorderTablesInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await guardBase(ctx, input.baseId, "schema.manage");
        await reorderTables(ctx.db, user.id, input.baseId, input.order);
        await publishCatalog(ctx.bus, input.baseId, logPublish(ctx));
        return { ok: true as const };
      }),
    ),
  createFolder: asking({ asks: ["schema.manage"] })
    .input(createFolderInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await guardBase(ctx, input.baseId, "schema.manage");
        const folder = await createFolder(ctx.db, user.id, input);
        await publishCatalog(ctx.bus, input.baseId, logPublish(ctx));
        return folder;
      }),
    ),
  updateFolder: asking({ asks: ["schema.manage"] })
    .input(updateFolderInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, folder } = await folderAccess(ctx, input.folderId);
        const updated = await updateFolder(ctx.db, user.id, input);
        await publishCatalog(ctx.bus, folder.baseId, logPublish(ctx));
        return updated;
      }),
    ),
  deleteFolder: asking({ asks: ["schema.manage"] })
    .input(deleteFolderInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, folder } = await folderAccess(ctx, input.folderId);
        await deleteFolder(ctx.db, user.id, input.folderId);
        await publishCatalog(ctx.bus, folder.baseId, logPublish(ctx));
        return { ok: true as const };
      }),
    ),
  moveTableToFolder: asking({ asks: ["schema.manage"] })
    .input(moveTableToFolderInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        await guardBase(ctx, table.baseId, "schema.manage");
        await moveTableToFolder(ctx.db, user.id, input);
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return { ok: true as const };
      }),
    ),
  reorderFolders: asking({ asks: ["schema.manage"] })
    .input(reorderFoldersInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user } = await guardBase(ctx, input.baseId, "schema.manage");
        await reorderFolders(ctx.db, user.id, input.baseId, input.order);
        await publishCatalog(ctx.bus, input.baseId, logPublish(ctx));
        return { ok: true as const };
      }),
    ),
  reorderFolderTables: asking({ asks: ["schema.manage"] })
    .input(reorderFolderTablesInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, folder } = await folderAccess(ctx, input.folderId);
        await reorderFolderTables(ctx.db, user.id, input.folderId, input.order);
        await publishCatalog(ctx.bus, folder.baseId, logPublish(ctx));
        return { ok: true as const };
      }),
    ),
  deleteTable: asking({ asks: ["schema.manage"] })
    .input(deleteTableInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, table } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        await trashTable(ctx.db, user.id, table);
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        return { ok: true as const };
      }),
    ),
  /** The table's status circuit (ADR 0124). */
  getCircuit: asking({ asks: ["rows.read"] })
    .input(getTableCircuitInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { user, bindings, table, role } = await guardTable(
          ctx,
          input.tableId,
          "rows.read",
        );
        const circuit = await loadTableCircuit(ctx.db, table.id);
        // Whoever may save it is given it whole: what its editor was not
        // told of would be lost there.
        if (roleGrants(role, "schema.manage")) return circuit;
        return withoutFields(
          circuit,
          await hiddenColumnNames(ctx.db, { userId: user.id, bindings }, table),
        );
      }),
    ),
  listCircuitTemplates: asking({ exception: "ownBases" })
    .input(listCircuitTemplatesInputSchema)
    .query(({ ctx }) =>
      handle(ctx, async () => {
        await authorize(ctx);
        return listCircuitTemplates(ctx.db);
      }),
    ),
  /** Rows of each state, for the editor to ask where those of a removed one go. */
  circuitCounts: asking({ asks: ["schema.manage"] })
    .input(getTableCircuitInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const { table } = await guardTable(ctx, input.tableId, "schema.manage");
        return circuitCounts(ctx.db, {
          tableId: table.id,
          physicalName: table.physicalName,
          storage: table.storage === "external" ? "external" : "native",
        });
      }),
    ),
  /**
   * Saves a table's circuit as its editor drew it, a template's included:
   * the fields it names are the table's own stored ones, the made roles
   * its steps name exist.
   */
  saveCircuit: asking({ asks: ["schema.manage"] })
    .input(saveCircuitInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { table, user } = await guardTable(
          ctx,
          input.tableId,
          "schema.manage",
        );
        assertCircuitDefinition(input.circuit);
        const before = await loadTableCircuit(ctx.db, table.id);
        const named = [
          ...input.circuit.states.flatMap(
            (state) => state.writableFields ?? [],
          ),
          ...input.circuit.steps.flatMap((step) => step.fields),
        ];
        if (named.length > 0) {
          const stored = new Set(
            (
              await ctx.db
                .selectFrom("dataColumns")
                .select(["name", "fieldType"])
                .where("tableId", "=", table.id)
                .where("deletedAt", "is", null)
                .execute()
            )
              .filter((column) => isWritableType(column.fieldType))
              .map((column) => column.name),
          );
          const unknown = named.filter((name) => !stored.has(name));
          if (unknown.length > 0) {
            // One the circuit names already may be in the trash since: the
            // screen does not show it, and it is kept until it is put back.
            const { states, steps } = definitionOf(before);
            const kept = new Set([
              ...states.flatMap((state) => state.writableFields ?? []),
              ...steps.flatMap((step) => step.fields),
            ]);
            if (unknown.some((name) => !kept.has(name))) {
              throw new AppError("invalid_column");
            }
          }
        }
        const made = [
          ...new Set(input.circuit.steps.flatMap((step) => step.madeRoles)),
        ];
        if (made.length > 0) {
          const found = await ctx.db
            .selectFrom("madeRoles")
            .select("id")
            .where("id", "in", made)
            .execute();
          if (found.length !== made.length) throw new AppError("unknown_role");
        }
        const storage = table.storage === "external" ? "external" : "native";
        await assertStatesHold(
          ctx.db,
          await standing(ctx, user),
          { ...table, storage },
          input.circuit,
        );
        const circuit = await saveTableCircuit(ctx.db, {
          userId: user.id,
          tableId: table.id,
          circuit: input.circuit,
          remap: input.remap,
          opened: input.opened,
          physicalName: table.physicalName,
          storage,
          keyed: (table.externalKey ?? []).length > 0,
        });
        await publishCatalog(ctx.bus, table.baseId, logPublish(ctx));
        // The circuit is saved: a notice that does not go is said in the log.
        try {
          const deps = await automationDeps(ctx);
          await tellStepsGone(deps, table.id, before, circuit);
        } catch (error) {
          logFault(ctx.req, error, "steps gone notice failed");
        }
        return circuit;
      }),
    ),
};
