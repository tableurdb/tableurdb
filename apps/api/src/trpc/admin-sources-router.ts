/**
 * Client databases, as an administrator declares them.
 */
import {
  AppError,
  roleFor,
  sourceInputSchema,
  sourceUpdateSchema,
} from "@tableurdb/core";
import { demand, holds } from "../access/declaration.js";
import { z } from "zod";
import {
  exposeTables,
  refreshExposedTable,
  setTableWrites,
} from "../sources/expose.js";
import { setTableWatch, watchColumns } from "../sources/watch.js";
import { indexAdvice } from "../sources/index-advice.js";
import { sortedColumns } from "../sources/sorted-columns.js";
import type { TableName } from "../sources/types.js";
import { setTableSync, syncNow } from "../sources/sync.js";
import { sourceImpact, sourceReachable } from "../sources/impact.js";
import {
  createSource,
  deleteSource,
  exposedIn,
  listSourceTables,
  listSources,
  recheckSource,
  testSourceChange,
  testSource,
  updateSource,
  type SourceDeps,
} from "../sources/sources.js";
import { publishCatalog, publishRows } from "../realtime/channels.js";
import { relaxationAllows } from "../relaxations.js";
import { loadBindings } from "../auth/access.js";
import type { Context } from "./context.js";
import { overOthers } from "../data/over-others.js";
import { handle } from "./guard.js";
import { requestNames, t } from "./init.js";
import { asking, requireInstance } from "./admin-procedure.js";
import { logFault } from "../http.js";

function sourceDeps(ctx: Context): SourceDeps {
  return {
    db: ctx.db,
    key: ctx.env.AUTH_ENCRYPTION_KEY,
    settings: ctx.sources,
  };
}

/**
 * Only an administrator of the instance relaxes a source's TLS, to try it
 * as to save it (ADR 0140): whoever manages sources keeps one relaxed, or
 * takes it back.
 */
async function assertMayRelax(
  ctx: Context,
  admin: Parameters<typeof holds>[0],
  wanted: boolean | undefined,
  sourceId?: string,
): Promise<void> {
  if (!wanted || holds(admin, "settings.manage")) return;
  if (
    sourceId &&
    (await relaxationAllows(ctx.db, "source.plaintext", sourceId))
  ) {
    return;
  }
  throw new AppError("access_denied");
}

/** What a source's account may read, as the administration page shows it. */
async function presentedTables(ctx: Context, id: string, search?: string) {
  // First, and alone: read beside the others, a source that is not there
  // failed two of them, and the first to fail chose the answer.
  const source = await ctx.db
    .selectFrom("sources")
    .select("engine")
    .where("id", "=", id)
    .executeTakeFirst();
  if (!source) throw new AppError("unknown_source");
  const [listing, exposed, keyed] = await Promise.all([
    listSourceTables(sourceDeps(ctx), id, {
      ...(search ? { scope: { search } } : {}),
    }),
    exposedIn(ctx.db, id),
    ctx.db
      .selectFrom("dataTables")
      .select(["id", "externalKey"])
      .where("sourceId", "=", id)
      .where("deletedAt", "is", null)
      .execute(),
  ]);
  const keys = new Map(keyed.map((table) => [table.id, table.externalKey]));
  const nameOf = (table: TableName) => `${table.schema}.${table.name}`;
  const live = (table: TableName) =>
    (exposed.get(nameOf(table)) ?? []).filter((exposure) => !exposure.sync);
  const sorted = await sortedColumns(
    ctx.db,
    new Map(
      listing.tables.flatMap((table) =>
        live(table).map(({ tableId }) => [tableId, nameOf(table)] as const),
      ),
    ),
    (error) => {
      logFault(ctx.req, error, "sorts of a client's table not read");
    },
  );
  return {
    truncated: listing.truncated,
    tables: listing.tables.map(({ indexes, partitioned, ...table }) => ({
      ...table,
      // What its links and its views' sorts are read without, where it is
      // read live (a copy has its own indexes): a link, beside the table
      // whose primary key it holds.
      indexAdvice: indexAdvice(
        source.engine,
        { ...table, indexes, ...(partitioned ? { partitioned } : {}) },
        {
          linked: ({ target, targetColumns: [column] }) =>
            live(target).some(({ baseId, tableId }) => {
              const key = keys.get(tableId);
              return (
                key?.length === 1 &&
                key[0] === column &&
                live(table).some((one) => one.baseId === baseId)
              );
            }),
          sorted: sorted.get(nameOf(table)) ?? [],
        },
      ),
      changeTracking: table.changeTracking ?? false,
      // Columns that can tell changes made elsewhere (ADR 0031).
      watchColumns: watchColumns(source.engine, table),
      exposedIn: exposed.get(nameOf(table)) ?? [],
    })),
  };
}

/** Client databases (ADR 0026): declared and checked by administrators. */
export const sourcesRouter = t.router({
  settings: asking({ asks: ["sources.manage"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      return {
        allowedHosts: [...ctx.sources.allowedHosts],
        allowPlaintext: ctx.sources.allowPlaintext,
        impact: await sourceImpact(ctx.db, ctx.sources),
      };
    }),
  ),
  list: asking({ asks: ["sources.manage"] }).query(({ ctx }) =>
    handle(ctx, async () => {
      await requireInstance(ctx);
      const rows = await listSources(ctx.db);
      return rows.map((row) => ({
        ...row,
        hostAllowed: sourceReachable(ctx.sources.allows, row),
        // The primary is on the list, and its replica is what refuses it.
        replicaBlocked:
          ctx.sources.allows(row.host) &&
          !sourceReachable(ctx.sources.allows, row),
      }));
    }),
  ),
  test: asking({ asks: ["sources.manage"], also: ["settings.manage"] })
    .input(sourceInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await assertMayRelax(ctx, admin, input.allowPlaintext);
        return testSource(sourceDeps(ctx), input);
      }),
    ),
  create: asking({ asks: ["sources.manage"], also: ["settings.manage"] })
    .input(sourceInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await assertMayRelax(ctx, admin, input.allowPlaintext);
        const created = await createSource(
          sourceDeps(ctx),
          admin.id,
          input,
          ctx.req.ip,
        );
        ctx.req.log.info(
          { actor: admin.id, source: created.id },
          "source declared",
        );
        return created;
      }),
    ),
  update: asking({ asks: ["sources.manage"], also: ["settings.manage"] })
    .input(sourceUpdateSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await assertMayRelax(ctx, admin, input.allowPlaintext, input.id);
        return overOthers(() =>
          updateSource(sourceDeps(ctx), admin.id, input, ctx.req.ip),
        );
      }),
    ),
  // As `test`, for a source saved before: the password nobody typed again
  // is the one stored, so the proof is asked as for the change itself.
  testChange: asking({ asks: ["sources.manage"], also: ["settings.manage"] })
    .input(sourceUpdateSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await assertMayRelax(ctx, admin, input.allowPlaintext, input.id);
        return testSourceChange(sourceDeps(ctx), input);
      }),
    ),
  check: asking({ asks: ["sources.manage"] })
    .input(z.object({ id: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        return recheckSource(sourceDeps(ctx), input.id);
      }),
    ),
  expose: asking({
    asks: ["sources.manage"],
    also: ["bases.oversee", "schema.manage"],
  })
    .input(
      z.object({
        sourceId: z.uuid(),
        baseId: z.uuid(),
        tables: z
          .array(
            z.object({
              schema: z.string().min(1).max(128),
              name: z.string().min(1).max(128),
            }),
          )
          .min(1)
          .max(100),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        // A source manager brings tables into the bases it owns; an
        // administrator into any (ADR 0126).
        if (!holds(admin, "bases.oversee")) {
          const role = roleFor(
            await loadBindings(ctx.db, admin.id),
            "base",
            input.baseId,
          );
          demand(role, "schema.manage");
        }
        const result = await exposeTables(
          sourceDeps(ctx),
          admin.id,
          input,
          (await requestNames(ctx)).grid,
        );
        await publishCatalog(ctx.bus, input.baseId, (error) => {
          logFault(ctx.req, error, "catalog publish failed");
        });
        return result;
      }),
    ),
  setWrites: asking({ asks: ["sources.manage"] })
    .input(
      z.object({
        tableId: z.uuid(),
        update: z.boolean().optional(),
        insert: z.boolean().optional(),
        delete: z.boolean().optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const result = await setTableWrites(sourceDeps(ctx), admin.id, input);
        await publishCatalog(ctx.bus, result.baseId, (error) => {
          logFault(ctx.req, error, "catalog publish failed");
        });
        return result;
      }),
    ),
  refreshTable: asking({ asks: ["sources.manage"] })
    .input(z.object({ tableId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const result = await refreshExposedTable(
          sourceDeps(ctx),
          admin.id,
          input.tableId,
        );
        await publishCatalog(ctx.bus, result.baseId, (error) => {
          logFault(ctx.req, error, "catalog publish failed");
        });
        // The pages open on it hold rows by a key they no longer have.
        if (result.key) {
          await publishRows(ctx.bus, input.tableId, "refresh", [], (error) => {
            logFault(ctx.req, error, "realtime publish failed");
          });
        }
        return result;
      }),
    ),
  setWatch: asking({ asks: ["sources.manage"] })
    .input(
      z.object({
        tableId: z.uuid(),
        // Only what changes is given (ADR 0311); null stops watching.
        method: z.enum(["column", "change_tracking"]).nullable().optional(),
        column: z.string().min(1).max(128).optional(),
        intervalSeconds: z.int().min(5).max(86_400).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await setTableWatch(sourceDeps(ctx), admin.id, input);
        return { ok: true as const };
      }),
    ),
  setSync: asking({ asks: ["sources.manage"] })
    .input(
      z.object({
        tableId: z.uuid(),
        // How its page shows the table read; only what changes is given
        // besides (ADR 0311).
        opened: z.enum(["live", "copy"]).optional(),
        // Null reads the table live again.
        intervalMinutes: z.int().min(1).max(10_080).nullable().optional(),
        syncMode: z.enum(["full", "incremental"]).optional(),
        changeColumn: z.string().min(1).max(128).nullable().optional(),
        fullEvery: z.int().min(1).max(10_080).optional(),
      }),
    )
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        const { baseId } = await setTableSync(ctx.db, admin.id, input);
        await publishCatalog(ctx.bus, baseId, (error) => {
          logFault(ctx.req, error, "catalog publish failed");
        });
        return { ok: true as const };
      }),
    ),
  /**
   * Where each exposed table stands (writes, watch, copy), from TableurDB's
   * database only: cheap to read again while a refresh runs.
   */
  exposures: asking({ asks: ["sources.manage"] })
    .input(z.object({ id: z.uuid() }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        return Object.fromEntries(await exposedIn(ctx.db, input.id));
      }),
    ),
  syncNow: asking({ asks: ["sources.manage"] })
    .input(z.object({ tableId: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        await syncNow(ctx.db, input.tableId);
        return { ok: true as const };
      }),
    ),
  /**
   * What the source's account may read, whether the list was cut, and a
   * search to reach the rest. It goes out to the client's database: the
   * one read an auditor does not have (ADR 0071).
   */
  tableListing: asking({ asks: ["sources.browse"] })
    .input(
      z.object({
        id: z.uuid(),
        search: z.string().trim().min(1).max(128).optional(),
      }),
    )
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        await requireInstance(ctx);
        return presentedTables(ctx, input.id, input.search);
      }),
    ),
  delete: asking({ asks: ["sources.manage"] })
    .input(z.object({ id: z.uuid() }))
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const admin = await requireInstance(ctx);
        await deleteSource(sourceDeps(ctx), admin.id, input.id);
        return { ok: true as const };
      }),
    ),
});
