import { rulesOwner } from "../data/acting-context.js";
import {
  acceptRowProposalInputSchema,
  addCommentInputSchema,
  andFilters,
  AppError,
  auditReadInputSchema,
  declineRowProposalInputSchema,
  deleteCommentInputSchema,
  deleteRowsInputSchema,
  type EngineCatalog,
  importCommitInputSchema,
  importJobInputSchema,
  insertRowInputSchema,
  insertRowsInputSchema,
  linkCandidatesInputSchema,
  listCommentsInputSchema,
  listRowProposalsInputSchema,
  moveRowsInputSchema,
  normalizeViewConfig,
  parseMentions,
  type ReadSpec,
  proposeRowChangeInputSchema,
  resolveCommentInputSchema,
  restoreRowsInputSchema,
  revertRowInputSchema,
  roleGrants,
  rowsAggregateInputSchema,
  rowsFindInputSchema,
  rowsGetInputSchema,
  rowPlaceInputSchema,
  rowsPrintInputSchema,
  rowsReadInputSchema,
  setLinksInputSchema,
  setStatusInputSchema,
  transitionRowInputSchema,
  trashInputSchema,
  updateCommentInputSchema,
  withdrawRowProposalInputSchema,
  updateRowsInputSchema,
  viewAllowance,
  viewFilter,
  takingOut,
  ownValue,
  fieldsHolding,
  followRowInputSchema,
  type RowsKept,
} from "@tableurdb/core";
import {
  type FilterFault,
  StoredFilterRefused,
  viewFilterFault,
  type ViewScope,
  viewScope,
  limitedToView,
} from "../data/stored-filter.js";
import { granted } from "../access/declaration.js";
import {
  commentPlace,
  type CommentPlace,
  deleteComment,
} from "../data/comments.js";
import { releaseLater } from "../files/release.js";
import { followRow, followsRow } from "../data/row-followers.js";
import {
  assertJobCapacity,
  enqueueJob,
  jobOfFile,
  type JobRow,
} from "../jobs.js";
import { readerEngine } from "../data/acl.js";
import { findInBase } from "../data/base-find.js";
import { readingBindings } from "../auth/access.js";
import { splitRowFields } from "../data/split-row-fields.js";
import { listExternalTrash } from "../sources/writes.js";
import { readClientHistory } from "../sources/row-history.js";
import { attachExternalStatuses, type Drift } from "../sources/statuses.js";
import { loadEngine, type CatalogRows } from "../data/engine.js";
import { eventView, newTableColumns } from "../data/import-options.js";
import { lastRename } from "../data/option-renames.js";
import { keepStagedImport, loadStagedImport } from "../data/import-staging.js";
import { assertColumnsAddable, insertTable } from "../data/schema-ops.js";
import { linkCandidates } from "../data/link-candidates.js";
import { createView } from "../data/views.js";
import {
  aggregateByGroup,
  aggregateRows,
  assertFieldsWritable,
  assertRowExists,
  assertRowsInScope,
  hiddenInPast,
  attachSignatures,
  listTrash,
  readAudit,
  readByIds,
  readPage,
  rowPlace,
  rowsInScope,
  safeTimeZone,
  visibleFields,
  writeColumns,
  type RowRecord,
} from "../data/rows.js";
import { revertRow } from "../services/revert-row.js";
import { cellsUndone } from "../services/undo-cells.js";
import {
  announceComments,
  assertCommentReached,
  type CommentDeps,
  commentCounts,
  commentOnRow,
  reviseComment,
  commentsOf,
  settleThread,
} from "../services/row-comments.js";
import {
  acceptRowProposal,
  declineRowProposal,
  proposalAnsweredNotice,
  proposalFieldsShown,
  proposalMadeNotices,
  proposalsOfRow,
  proposalsWaiting,
  proposeRowChange,
  withdrawRowProposal,
} from "../services/row-proposals.js";
import {
  countOpenProposals,
  type StoredProposal,
  storedProposal,
} from "../data/row-proposals.js";
import { fieldNames, readableView, settingsToRead } from "../data/views.js";
import { proveSigner } from "../auth/proofs.js";
import { recordExport } from "../data/export-audit.js";
import { historyTitles } from "../data/history-links.js";
import { peopleNamed, type PersonNamed } from "../data/people-named.js";
import { readViewPrint } from "../data/view-print.js";
import {
  type HiddenReading,
  keptReading,
  readsHidden,
} from "../data/view-read.js";
import { onceByKey } from "../public-api/creation-key.js";
import { publishCatalog } from "../realtime/channels.js";
import { enrichAttachments } from "../attachments.js";
import {
  commentNotifications,
  notify,
  type NotifyDeps,
} from "../notifications.js";
import {
  trashScope,
  changeStatus,
  createRows,
  deleteRows,
  loadRowScope,
  moveRows,
  putBackRows,
  replaceLinks,
  restoreRows,
  takeBackRows,
  transitionRowAs,
  updateRows,
  type RowScope,
  type RowServiceDeps,
  type WriteMeta,
} from "../services/rows.js";
import type { Context } from "./context.js";
import { queueDeps } from "./jobs-router.js";
import {
  assertGrants,
  authorize,
  guardBase,
  guardFind,
  guardTable,
  guardTableRows,
  handle,
  tableAccess,
  type TableAccess,
} from "./guard.js";
import { asking, requestNames, requireUser, t } from "./init.js";

import { resolveSmtp } from "../integrations/smtp.js";
import { logFault } from "../http.js";

/** TableurDB's own rows are named by a uuid. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The engine for the caller: their roles, and their field and row rules. */
async function engineFor(
  ctx: Context,
  access: TableAccess,
): Promise<{ engine: EngineCatalog; rows: CatalogRows }> {
  return readerEngine(ctx.db, access.table, {
    userId: access.user.id,
    bindings: access.bindings,
  });
}

/**
 * Who may act on a comment: one who may comment on its row, a row their
 * rules let them act on. Who asks comes first, then the comment.
 */
async function commentAccess(
  ctx: Context,
  commentId: string,
): Promise<{ access: TableAccess; place: CommentPlace }> {
  const actor = await authorize(ctx);
  const place = await commentPlace(ctx.db, commentId);
  if (!place) throw new AppError("no_row");
  const access = await tableAccess(
    ctx,
    actor,
    place.tableId,
    "rows.comment",
    "no_row",
  );
  const { engine } = await engineFor(ctx, access);
  await assertCommentReached(ctx.db, engine, place);
  return { access, place };
}

/**
 * Who may act on a proposal: one who may do this on its row, a row their
 * rules let them act on. Who asks comes first, then the proposal.
 */
async function proposalAccess(
  ctx: Context,
  proposalId: string,
  permission: "rows.comment" | "rows.write",
): Promise<{
  access: TableAccess;
  proposal: StoredProposal;
  engine: EngineCatalog;
}> {
  const actor = await authorize(ctx);
  const proposal = await storedProposal(ctx.db, proposalId);
  const access = await tableAccess(
    ctx,
    actor,
    proposal.tableId,
    permission,
    "no_row",
  );
  const { engine } = await engineFor(ctx, access);
  await assertRowsInScope(ctx.db, engine, [proposal.rowId], permission);
  return { access, proposal, engine };
}

/** What a comment's change asks of a request, and whom it tells. */
function commentDeps(ctx: Context): CommentDeps {
  return {
    db: ctx.db,
    bus: ctx.bus,
    log: (error, message) => logFault(ctx.req, error, message),
    notify: async (items) => {
      await notify(await notifyDeps(ctx), items);
    },
  };
}

/** What the row service needs from a request. */
function serviceDeps(ctx: Context): RowServiceDeps {
  return {
    db: ctx.db,
    bus: ctx.bus,
    log: (error, message) => logFault(ctx.req, error, message),
    proveSigner: (userId, signature, given) =>
      proveSigner(ctx, userId, signature, given),
  };
}

function scopeOf(ctx: Context, access: TableAccess): Promise<RowScope> {
  return loadRowScope(
    ctx.db,
    {
      userId: access.user.id,
      bindings: access.bindings,
      noDelete: ctx.tokenScope?.allowDelete === false,
    },
    access.table,
  );
}

/** The caller's view of a table they may write, or delete from. */
async function writeScope(
  ctx: Context,
  tableId: string,
  permission: "rows.write" | "rows.delete" = "rows.write",
): Promise<RowScope> {
  // A token kept from deleting is refused by what it was entrusted; it
  // is told why, which says nothing of the table. Who calls is read first:
  // the token's scope comes with it.
  await requireUser(ctx);
  if (permission === "rows.delete" && ctx.tokenScope?.allowDelete === false) {
    throw new AppError("token_cannot_delete");
  }
  return scopeOf(ctx, await guardTable(ctx, tableId, permission));
}

async function notifyDeps(ctx: Context): Promise<NotifyDeps> {
  const { config: smtp } = await resolveSmtp(ctx.db, ctx.env);
  return {
    db: ctx.db,
    bus: ctx.bus,
    smtp,
    webOrigin: ctx.env.PUBLIC_URL,
    log: (error, message) => logFault(ctx.req, error, message),
    keys: ctx.env.AUTH_ENCRYPTION_KEY,
  };
}

async function readSpec(
  ctx: Context,
  access: TableAccess,
  input: {
    viewId?: string;
    filter?: ReadSpec["filter"];
    search?: string;
    sort?: ReadSpec["sort"];
    groupBy?: string | ReadSpec["groupBy"];
    fields?: readonly string[];
    offset?: number;
    limit: number;
    rowIds?: readonly string[];
    timeZone?: string;
    ignoreViewFilter?: boolean;
  } & RowsKept,
  engine: EngineCatalog,
): Promise<{ spec: ReadSpec; hiddenReading: HiddenReading }> {
  let config = normalizeViewConfig({});
  const me = rulesOwner(access.user.id);
  let kept: ViewScope = {};
  let hiddenReading: HiddenReading;
  if (input.viewId) {
    const view = await readableView(
      ctx.db,
      access.table.id,
      input.viewId,
      access.user.id,
    );
    const live = fieldNames(engine);
    config = settingsToRead(
      engine,
      normalizeViewConfig(view.config, view.viewType),
    );
    // A view's filter that does not read as written keeps every row out:
    // its page says why, and its rows are never read without it.
    const fault = input.ignoreViewFilter
      ? undefined
      : viewFilterFault(engine, config, live, me);
    if (fault) throw new StoredFilterRefused(fault);
    if (!input.ignoreViewFilter) {
      // Its filter reads as written: the fault above says when not.
      kept = limitedToView(engine, view.id)
        ? viewScope(engine, { id: view.id, config }, me)
        : { filter: viewFilter(config) };
    }
    hiddenReading = readsHidden(
      engine,
      { id: view.id, viewType: view.viewType, config },
      input.ignoreViewFilter === true,
    );
  }
  const groupBy =
    typeof input.groupBy === "string"
      ? [{ column: input.groupBy, direction: "asc" as const }]
      : (input.groupBy ?? (input.viewId ? config.groupBy : undefined));
  const fields = visibleFields(engine, input.fields);
  const spec: ReadSpec = {
    ...kept,
    filter: andFilters(kept.filter, input.filter),
    // What a figure is worked out from is not what this view searches for.
    search:
      input.search ??
      (input.viewId && !input.behind ? config.search : undefined),
    sort:
      input.sort ??
      (input.viewId && !input.ignoreViewFilter ? config.sort : undefined),
    groupBy,
    fields,
    offset: input.offset ?? 0,
    limit: input.limit,
    ...(input.rowIds ? { rowIds: input.rowIds } : {}),
    timeZone: safeTimeZone(input.timeZone),
    me,
  };
  const reader = { userId: access.user.id, bindings: access.bindings };
  return {
    spec: await keptReading(ctx.db, engine, spec, input, reader),
    hiddenReading,
  };
}

/**
 * Statuses, signatures, and attachment metadata, added after the SQL read.
 * A client's row gets its status from TableurDB's database, and `tableurdb_drift`
 * when a check found it changed since it was sealed (ADR 0033). Both carry
 * the `tableurdb_` no field can be named, so a client's column named `signature`
 * or `drift` keeps its value (ADR 0118).
 */
async function withSignatures(
  ctx: Context,
  engine: EngineCatalog,
  rows: RowRecord[],
) {
  await enrichAttachments(ctx.db, fieldsHolding(engine, "files"), rows);
  const drifts = await attachExternalStatuses(ctx.db, engine, rows);
  const signed = await attachSignatures(
    ctx.db,
    { id: engine.table.id, external: engine.table.external !== undefined },
    rows,
  );
  return signed.map((row) =>
    Object.assign(row, {
      tableurdb_drift: drifts.get(row.id) ?? (null as Drift | null),
    }),
  );
}

/** The fields a change held before or after it, when it is one of a row. */
function valuesOf(side: unknown): Array<Record<string, unknown>> {
  return typeof side === "object" && side !== null && !Array.isArray(side)
    ? [side as Record<string, unknown>]
    : [];
}

/** What an import answers once its job is queued: the job, and its table. */
function importBegun(job: Pick<JobRow, "id" | "input">) {
  const { tableId } = importJobInputSchema.parse(job.input);
  return { jobId: job.id, tableId };
}

export const rowsRouter = t.router({
  read: asking({ asks: ["rows.read"], also: ["data.export"] })
    .input(rowsReadInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTableRows(ctx, input.tableId);
        const { engine } = await engineFor(ctx, access);
        let spec: ReadSpec;
        let hiddenReading: HiddenReading;
        try {
          ({ spec, hiddenReading } = await readSpec(
            ctx,
            access,
            input,
            engine,
          ));
        } catch (error) {
          if (!(error instanceof StoredFilterRefused)) throw error;
          // The page opens with no rows and says why (`FilterFault`).
          return {
            rows: [],
            total: 0,
            totalEstimated: false,
            groups: [],
            named: [] as PersonNamed[],
            offset: input.offset,
            viewFilterBroken: error.fault as FilterFault | undefined,
            hiddenReading: undefined as HiddenReading,
          };
        }
        const page = await readPage(ctx.db, engine, spec, {
          total: input.withTotal,
          ...(input.exactTotal ? { countUpTo: Infinity } : {}),
          groups: input.withGroups,
          budget: ctx.readBudget,
        });
        return {
          rows: await withSignatures(ctx, engine, page.rows),
          // Null when the page was read without its count.
          total: page.total,
          totalEstimated: page.totalEstimated,
          groups: page.groups,
          named: await peopleNamed(ctx.db, engine, page.rows, {
            by: spec.groupBy ?? [],
            groups: page.groups,
          }),
          offset: spec.offset ?? 0,
          viewFilterBroken: undefined as FilterFault | undefined,
          hiddenReading,
        };
      }),
    ),
  /**
   * Rows that hold the text, in the tables this person may read: of one
   * base, or of every base they read when none is named. A role on one
   * table is enough to search that table. Rows read through a token are
   * an extraction, as every read of rows is: a token reads with the roles
   * that export, and so searches only their tables.
   */
  find: asking({ asks: ["rows.read"], also: ["data.export"] })
    .input(rowsFindInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardFind(ctx, input.baseId);
        return findInBase(
          ctx.db,
          {
            userId: access.user.id,
            bindings: readingBindings(ctx.tokenScope, access.bindings),
          },
          input.search,
          {
            limit: input.limit,
            ...(input.baseId ? { baseId: input.baseId } : {}),
            ...(ctx.readBudget ? { budget: ctx.readBudget } : {}),
          },
        );
      }),
    ),
  get: asking({ asks: ["rows.read"], also: ["data.export"] })
    .input(rowsGetInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTableRows(ctx, input.tableId);
        const { engine } = await engineFor(ctx, access);
        const rows = await readByIds(
          ctx.db,
          engine,
          input.rowIds,
          safeTimeZone(input.timeZone),
          visibleFields(engine),
          ctx.readBudget,
        );
        return {
          rows: await withSignatures(ctx, engine, rows),
          named: await peopleNamed(ctx.db, engine, rows),
        };
      }),
    ),
  /**
   * Where a row stands among those a read gives, to scroll to it: none for
   * one it leaves out, nor where that is not `known`.
   */
  place: asking({ asks: ["rows.read"], also: ["data.export"] })
    .input(rowPlaceInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTableRows(ctx, input.tableId);
        const { engine } = await engineFor(ctx, access);
        if (!engine.table.external && !UUID.test(input.rowId)) {
          return { before: null, known: true };
        }
        let spec: ReadSpec;
        try {
          ({ spec } = await readSpec(
            ctx,
            access,
            { ...input, limit: 1 },
            engine,
          ));
        } catch (error) {
          if (!(error instanceof StoredFilterRefused)) throw error;
          return { before: null, known: false };
        }
        const before = await rowPlace(ctx.db, engine, spec, input.rowId);
        return { before: before ?? null, known: before !== undefined };
      }),
    ),
  aggregate: asking({ asks: ["rows.read"], also: ["data.export"] })
    .input(rowsAggregateInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTableRows(ctx, input.tableId);
        const { engine } = await engineFor(ctx, access);
        const asked = { ...input, limit: 1 };
        let spec: ReadSpec;
        try {
          ({ spec } = await readSpec(ctx, access, asked, engine));
        } catch (error) {
          if (!(error instanceof StoredFilterRefused)) throw error;
          return { values: input.items.map(() => null), groups: [] };
        }
        if (input.by !== undefined) {
          const groups = await aggregateByGroup(
            ctx.db,
            engine,
            spec,
            input.by,
            input.items,
            ctx.readBudget,
          );
          return { values: [], groups };
        }
        const values = await aggregateRows(ctx.db, engine, spec, input.items);
        return { values, groups: [] };
      }),
    ),
  /**
   * A view printed (ADR 0153): its rows whole, for a person at a screen,
   * who may take them out of the base. Kept on the change trail as an
   * export is, with how many rows it held.
   */
  print: asking({ asks: ["rows.read", "data.export"] })
    .input(rowsPrintInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.read");
        assertGrants(access.role, "data.export");
        const bindings = takingOut(access.bindings);
        const { engine } = await engineFor(ctx, { ...access, bindings });
        const printed = await readViewPrint(
          ctx.db,
          engine,
          access.user.id,
          { ...input, bindings },
          ctx.readBudget,
        );
        await recordExport(ctx.db, {
          userId: access.user.id,
          tableId: access.table.id,
          source: "web",
          export: {
            kind: "print",
            format: "print",
            rows: printed.rows.length,
            ...(input.viewId ? { viewId: input.viewId } : {}),
          },
        });
        return printed;
      }),
    ),
  insert: asking({ asks: ["rows.write"], also: ["rows.read"] })
    .input(insertRowInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const scope = await writeScope(ctx, input.tableId);
        const row = splitRowFields(scope.engine, input.values);
        const [id] = await createRows(
          serviceDeps(ctx),
          scope,
          [
            {
              values: row.values,
              ...(row.links.length > 0 ? { links: row.links } : {}),
            },
          ],
          { reason: input.reason, source: "web", timeZone: input.timeZone },
          input.place,
        );
        if (!id) throw new AppError("no_row");
        return { id };
      }),
    ),
  insertMany: asking({ asks: ["rows.write"], also: ["rows.read"] })
    .input(insertRowsInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const scope = await writeScope(ctx, input.tableId);
        const { attempt, tableId, rows, reason, timeZone, place } = input;
        const write = (made?: WriteMeta["made"]) =>
          createRows(
            serviceDeps(ctx),
            scope,
            rows.map((values) => {
              const row = splitRowFields(scope.engine, values);
              return {
                values: row.values,
                ...(row.links.length > 0 ? { links: row.links } : {}),
              };
            }),
            { reason, source: "web", timeZone, made },
            place,
          );
        if (attempt === undefined) return { ids: await write() };
        // Where they go and why may have changed since: the rows are the same.
        const { rowIds } = await onceByKey(
          ctx.db,
          { userId: scope.actorId, key: attempt, request: [tableId, rows] },
          write,
        );
        return { ids: rowIds };
      }),
    ),
  move: asking({ asks: ["rows.write"] })
    .input(moveRowsInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const scope = await writeScope(ctx, input.tableId);
        let change = "";
        const moved = await moveRows(
          serviceDeps(ctx),
          scope,
          input.rowIds,
          input.place,
          { source: "web", changed: (made) => (change = made) },
          input.since,
        );
        return { ...moved, change };
      }),
    ),
  updateMany: asking({ asks: ["rows.write"], also: ["rows.read"] })
    .input(updateRowsInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const scope = await writeScope(ctx, input.tableId);
        const updates = input.updates.map((update) => {
          const row = splitRowFields(scope.engine, update.values);
          return {
            rowId: update.rowId,
            values: row.values,
            ...(row.links.length > 0 ? { links: row.links } : {}),
            ...(update.expected !== undefined
              ? { expected: update.expected }
              : {}),
            asOf: update.asOf,
          };
        });
        const written = input.undoes
          ? await cellsUndone(ctx.db, scope, updates)
          : { scope, updates };
        let asOf = null as string | null;
        const ids = await updateRows(
          serviceDeps(ctx),
          written.scope,
          written.updates,
          {
            reason: input.reason,
            source: "web",
            // No option is renamed while the write holds the table.
            also: async (tx) => {
              asOf = await lastRename(tx, scope.table.id);
            },
          },
        );
        return { ids, asOf };
      }),
    ),
  deleteMany: asking({ asks: ["rows.delete"] })
    .input(deleteRowsInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const scope = await writeScope(ctx, input.tableId, "rows.delete");
        const meta = { reason: input.reason, source: "web" };
        if (input.takesBack) {
          return takeBackRows(serviceDeps(ctx), scope, input.rowIds, meta);
        }
        const ids = await deleteRows(
          serviceDeps(ctx),
          scope,
          input.rowIds,
          meta,
        );
        return { ids, kept: [] };
      }),
    ),
  trash: asking({ asks: ["rows.delete"], also: ["data.export"] })
    .input(trashInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTableRows(ctx, input.tableId, "rows.delete");
        const { engine } = await engineFor(ctx, access);
        const deletedBy = trashScope({
          actorId: access.user.id,
          table: access.table,
          engine,
        });
        // A deleted row is compared with no rule any more: a token held to
        // some rows is given no name, its author's own deletions included.
        const named = <T extends { rowId: string; label: string }>(
          rows: T[],
        ) =>
          ctx.tokenScope && engine.access?.rowFilter(access.table.id)
            ? rows.map((row) => ({ ...row, label: row.rowId }))
            : rows;
        // A client's rows: those deleted through TableurDB (ADR 0007).
        if (access.table.storage === "external") {
          return {
            own: false,
            rows: named(
              await listExternalTrash(
                ctx.db,
                engine,
                input.limit,
                input.offset,
              ),
            ),
          };
        }
        return {
          own: deletedBy !== undefined,
          rows: named(
            await listTrash(
              ctx.db,
              engine,
              {
                tableId: access.table.id,
                physicalName: access.table.physicalName,
              },
              input.limit,
              deletedBy,
              input.offset,
            ),
          ),
        };
      }),
    ),
  restore: asking({ asks: ["rows.delete"] })
    .input(restoreRowsInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const scope = await writeScope(ctx, input.tableId, "rows.delete");
        const meta = { reason: input.reason, source: "restore" };
        if (input.takesBack) {
          return putBackRows(serviceDeps(ctx), scope, input.rowIds, meta);
        }
        const back = await restoreRows(
          serviceDeps(ctx),
          scope,
          input.rowIds,
          meta,
        );
        return { ...back, left: [] };
      }),
    ),
  setLinks: asking({ asks: ["rows.write"], also: ["rows.read"] })
    .input(setLinksInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const scope = await writeScope(ctx, input.tableId);
        await replaceLinks(
          serviceDeps(ctx),
          scope,
          input.rowId,
          input.targetIds
            ? { column: input.column, targetIds: input.targetIds }
            : {
                column: input.column,
                add: input.add ?? [],
                remove: input.remove ?? [],
              },
          { reason: input.reason, source: "web" },
        );
        const [row] = await readByIds(
          ctx.db,
          scope.engine,
          [input.rowId],
          "UTC",
        );
        return { link: ownValue(row, input.column) ?? [] };
      }),
    ),
  linkCandidates: asking({ asks: ["rows.read"], also: ["data.export"] })
    .input(linkCandidatesInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTableRows(ctx, input.tableId);
        const { engine } = await engineFor(ctx, access);
        const column = engine.table.columns.find(
          (item) => item.name === input.column,
        );
        if (!column?.relation) {
          throw new AppError("invalid_relation");
        }
        return {
          rows: await linkCandidates(
            ctx.db,
            engine,
            column,
            { userId: access.user.id, bindings: access.bindings },
            input,
          ),
        };
      }),
    ),
  setStatus: asking({ asks: ["rows.transition"] })
    .input(setStatusInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        // Each move is a step of the circuit, given to whom the step names.
        const access = await guardTable(ctx, input.tableId, "rows.transition");
        const scope = await scopeOf(ctx, access);
        await changeStatus(
          serviceDeps(ctx),
          { ...scope, role: access.role },
          input.rowId,
          input.status,
          { source: "web" },
        );
        return { ok: true as const };
      }),
    ),
  transition: asking({ asks: ["rows.transition"] })
    .input(transitionRowInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.transition");
        const scope = await scopeOf(ctx, access);
        return transitionRowAs(
          serviceDeps(ctx),
          { ...scope, role: access.role },
          input,
          { source: "web" },
        );
      }),
    ),
  revert: asking({ asks: ["rows.write"], also: ["rows.read"] })
    .input(revertRowInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const scope = await writeScope(ctx, input.tableId);
        await revertRow(serviceDeps(ctx), scope, input);
        return { ok: true as const };
      }),
    ),
  audit: asking({ asks: ["rows.read"], also: ["data.export"] })
    .input(auditReadInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTableRows(ctx, input.tableId);
        const { engine } = await engineFor(ctx, access);
        await assertRowsInScope(ctx.db, engine, [input.recordId], "rows.read");
        const views = viewAllowance(
          access.bindings,
          access.table.id,
          access.table.baseId,
        );
        const hidden = await hiddenInPast(
          ctx.db,
          engine,
          input.recordId,
          views !== null,
        );
        // When a field changed is told only to whoever is shown it.
        if (input.field !== undefined && hidden(input.field)) {
          throw new AppError("unknown_column");
        }
        // A client's row: its latest events only, said when earlier exist.
        if (access.table.storage === "external") {
          const history = await readClientHistory(
            ctx.db,
            input.tableId,
            input.recordId,
            hidden,
            ctx.readBudget,
            input.field,
          );
          return { ...history, next: null, linked: {} };
        }
        if (!UUID.test(input.recordId)) {
          return { events: [], next: null, cut: false, linked: {} };
        }
        const page = await readAudit(
          ctx.db,
          input.tableId,
          input.recordId,
          hidden,
          ctx.readBudget,
          {
            cursor: input.cursor,
            field: input.field,
            documents: engine.table.columns
              .filter((column) => column.fieldType === "json")
              .map((column) => column.name),
          },
        );
        // A file by its name, as the row itself says it.
        await enrichAttachments(
          ctx.db,
          fieldsHolding(engine, "files"),
          page.events.flatMap((event) => [
            ...valuesOf(event.oldValue),
            ...valuesOf(event.newValue),
          ]),
        );
        return {
          events: page.events.map((event) => ({
            ...event,
            actingName: event.actingName,
            state: null,
            fingerprint: null as string | null,
            missing: false,
          })),
          next: page.next,
          cut: false,
          linked: await historyTitles(ctx.db, engine, page.events),
        };
      }),
    ),
  /**
   * Writes a file staged by `POST /api/import/preview`. A new table takes
   * its columns from the mapping; an existing one may get new columns and
   * select options when the caller manages it.
   */
  importCommit: asking({
    asks: ["data.import"],
    also: ["schema.manage", "bases.create"],
  })
    .input(importCommitInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        let access: TableAccess;
        let created: string[] | undefined;
        let canManage: boolean;
        const { id: userId } = await requireUser(ctx);
        // Sent again because its answer was lost: the import it began.
        const begun = await jobOfFile(ctx.db, {
          kind: "import",
          userId,
          fileId: input.importId,
        });
        if (begun) return importBegun(begun);
        await assertJobCapacity(ctx.db, userId);
        if (input.target.kind === "new") {
          const { user, role } = await guardBase(
            ctx,
            input.target.baseId,
            "schema.manage",
          );
          assertGrants(role, "data.import");
          const staged = await loadStagedImport(
            ctx.db,
            input.importId,
            user.id,
          );
          if (
            input.mapping.some(
              (entry) => entry.source >= staged.shape.headers.length,
            )
          ) {
            throw new AppError("invalid_mapping");
          }
          // A select takes its options from the file when the job reads it.
          const columns = newTableColumns(input.mapping);
          const table = await insertTable(ctx.db, user.id, {
            baseId: input.target.baseId,
            name: input.target.name,
            columns,
            viewName: (await requestNames(ctx)).grid,
          });
          access = await guardTable(ctx, table.id, "data.import");
          const { engine, rows } = await loadEngine(
            ctx.db,
            table.id,
            () => true,
          );
          const made = rows.columns
            .filter((column) => column.tableId === table.id)
            .sort((a, b) => a.position - b.position)
            .map((column) => column.name);
          created = made;
          // A calendar's events are read on a calendar, beside their grid.
          const calendar =
            staged.shape.format === "ics"
              ? eventView(input.mapping, made)
              : undefined;
          if (calendar) {
            await createView(ctx.db, engine, user.id, {
              tableId: table.id,
              name: (await requestNames(ctx)).calendar,
              viewType: "calendar",
              config: calendar,
              ownerId: null,
            });
          }
          canManage = true;
        } else {
          access = await guardTable(ctx, input.target.tableId, "data.import");
          canManage = roleGrants(access.role, "schema.manage");
          const { engine } = await engineFor(ctx, access);
          const writable = new Set(
            writeColumns(engine).map((column) => column.name),
          );
          if (
            input.mapping.some(
              (entry) => entry.column && !writable.has(entry.column),
            )
          ) {
            throw new AppError("invalid_mapping");
          }
          assertFieldsWritable(
            engine,
            input.mapping.flatMap((entry) =>
              entry.column ? [entry.column] : [],
            ),
          );
        }
        // The file must still be staged: fail now rather than in the worker.
        const staged = await loadStagedImport(
          ctx.db,
          input.importId,
          access.user.id,
        );
        if (
          input.mapping.some(
            (entry) => entry.source >= staged.shape.headers.length,
          )
        ) {
          throw new AppError("invalid_mapping");
        }
        if (
          !canManage &&
          input.mapping.some((entry) => entry.create && !created)
        ) {
          throw new AppError("access_denied");
        }
        // Said now, not by the job once it has made some of them.
        if (!created) {
          await assertColumnsAddable(
            ctx.db,
            access.table.id,
            newTableColumns(input.mapping),
          );
        }
        await keepStagedImport(ctx.db, input.importId);
        const job = await enqueueJob(queueDeps(ctx), {
          kind: "import",
          userId: access.user.id,
          baseId: access.table.baseId,
          tableId: access.table.id,
          input: {
            importId: input.importId,
            tableId: access.table.id,
            mapping: input.mapping,
            upsertSource: input.upsertSource,
            addOptions: input.addOptions,
            reason: input.reason,
            created,
            decimalMark: input.decimalMark,
            dayOrder: input.dayOrder,
            timeZone: input.timeZone,
            ...(input.stripTextGuard ? { stripTextGuard: true } : {}),
            asOf: await lastRename(ctx.db, access.table.id),
          },
        });
        if (created) {
          await publishCatalog(ctx.bus, access.table.baseId, (error) => {
            logFault(ctx.req, error, "realtime publish failed");
          });
        }
        return importBegun(job);
      }),
    ),
  comments: asking({ asks: ["rows.read"], also: ["data.export"] })
    .input(listCommentsInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTableRows(ctx, input.tableId);
        const { engine } = await engineFor(ctx, access);
        return {
          comments: await commentsOf(ctx.db, engine, input.rowId),
          following: await followsRow(ctx.db, {
            ...input,
            userId: access.user.id,
          }),
        };
      }),
    ),
  /**
   * Whether the caller is told of each comment on a row they read (ADR 0257):
   * a choice of theirs, which gives them nothing they could not read.
   */
  followRow: asking({ asks: ["rows.read"] })
    .input(followRowInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.read");
        const { engine } = await engineFor(ctx, access);
        if (input.follow) {
          await assertRowsInScope(ctx.db, engine, [input.rowId], "rows.read");
          await assertRowExists(ctx.db, engine, input.rowId);
        }
        await followRow(ctx.db, {
          ...input,
          key: engine.table.external?.key,
          userId: access.user.id,
        });
        return { ok: true as const };
      }),
    ),
  commentCounts: asking({ asks: ["rows.read"] })
    .input(rowsGetInputSchema.pick({ tableId: true, rowIds: true }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.read");
        const { engine } = await engineFor(ctx, access);
        // Only the rows the reader's rules let them read are counted.
        const shown = await rowsInScope(
          ctx.db,
          engine,
          input.rowIds,
          "rows.read",
        );
        return commentCounts(ctx.db, engine, shown);
      }),
    ),
  addComment: asking({ asks: ["rows.comment"] })
    .input(addCommentInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.comment");
        const { engine } = await engineFor(ctx, access);
        const { id, rowId, body, files, parentId, field } = input;
        return commentOnRow(commentDeps(ctx), engine, {
          id,
          rowId,
          authorId: access.user.id,
          body,
          files,
          parentId,
          field,
          source: "web",
        });
      }),
    ),
  updateComment: asking({ asks: ["rows.comment"] })
    .input(updateCommentInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { access, place } = await commentAccess(ctx, input.commentId);
        const before = await ctx.db
          .selectFrom("comments")
          .select("body")
          .where("id", "=", input.commentId)
          .executeTakeFirst();
        await reviseComment(ctx.db, access.table.id, {
          ...input,
          authorId: access.user.id,
        });
        await announceComments(commentDeps(ctx), access.table.id);
        // A file it no longer carries may be nobody's now (ADR 0136).
        if (input.files) await releaseLater(commentDeps(ctx), access.table.id);
        if (before) {
          await notify(
            await notifyDeps(ctx),
            commentNotifications({
              tableId: access.table.id,
              rowId: place.rowId,
              commentId: input.commentId,
              field: place.field ?? undefined,
              authorId: access.user.id,
              mentioned: parseMentions(input.body),
              alreadyMentioned: parseMentions(before.body),
            }),
          );
        }
        return { ok: true as const };
      }),
    ),
  /**
   * A thread resolved, or opened again, by anyone who may comment on its
   * row: a row the person's rules keep from them is not theirs to close.
   */
  resolveComment: asking({ asks: ["rows.comment"] })
    .input(resolveCommentInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { access } = await commentAccess(ctx, input.commentId);
        await settleThread(commentDeps(ctx), access.table.id, {
          commentId: input.commentId,
          userId: access.user.id,
          resolved: input.resolved,
          source: "web",
        });
        return { ok: true as const };
      }),
    ),
  deleteComment: asking({ asks: ["rows.comment"], also: ["base.manage"] })
    .input(deleteCommentInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { access } = await commentAccess(ctx, input.commentId);
        await deleteComment(
          ctx.db,
          input.commentId,
          access.user.id,
          granted(access.role, "base.manage"),
        );
        await announceComments(commentDeps(ctx), access.table.id);
        await releaseLater(commentDeps(ctx), access.table.id);
        return { ok: true as const };
      }),
    ),
  proposals: asking({ asks: ["rows.read"] })
    .input(listRowProposalsInputSchema)
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.read");
        const { engine } = await engineFor(ctx, access);
        await assertRowsInScope(ctx.db, engine, [input.rowId], "rows.read");
        return {
          proposals: await proposalsOfRow(ctx.db, engine, input.rowId),
        };
      }),
    ),
  proposalCounts: asking({ asks: ["rows.read"] })
    .input(rowsGetInputSchema.pick({ tableId: true, rowIds: true }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.read");
        const { engine } = await engineFor(ctx, access);
        // Only the rows the reader's rules let them read are counted.
        const shown = await rowsInScope(
          ctx.db,
          engine,
          input.rowIds,
          "rows.read",
        );
        return {
          counts: await countOpenProposals(
            ctx.db,
            input.tableId,
            shown,
            proposalFieldsShown(engine),
          ),
        };
      }),
    ),
  proposalsWaiting: asking({ asks: ["rows.read"] })
    .input(rowsGetInputSchema.pick({ tableId: true }))
    .query(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.read");
        const { engine } = await engineFor(ctx, access);
        return proposalsWaiting(ctx.db, engine);
      }),
    ),
  propose: asking({ asks: ["rows.comment"] })
    .input(proposeRowChangeInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const access = await guardTable(ctx, input.tableId, "rows.comment");
        const { engine } = await engineFor(ctx, access);
        await assertRowsInScope(ctx.db, engine, [input.rowId], "rows.comment");
        const created = await proposeRowChange(ctx.db, engine, {
          rowId: input.rowId,
          proposedBy: access.user.id,
          values: input.values,
          note: input.note,
          updatable:
            access.table.externalUpdate &&
            (access.table.externalKey ?? []).length > 0,
        });
        await announceComments(commentDeps(ctx), input.tableId);
        await notify(
          await notifyDeps(ctx),
          await proposalMadeNotices(
            ctx.db,
            access.table,
            input.rowId,
            access.user.id,
          ),
        );
        return created;
      }),
    ),
  acceptProposal: asking({ asks: ["rows.write"], also: ["rows.read"] })
    .input(acceptRowProposalInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { access, proposal } = await proposalAccess(
          ctx,
          input.proposalId,
          "rows.write",
        );
        await acceptRowProposal(
          serviceDeps(ctx),
          await scopeOf(ctx, access),
          proposal,
          { seen: input.seen, reason: input.reason, answer: input.answer },
        );
        await announceComments(commentDeps(ctx), access.table.id);
        await notify(
          await notifyDeps(ctx),
          proposalAnsweredNotice(proposal, access.user.id, "accepted"),
        );
        return { ok: true as const };
      }),
    ),
  declineProposal: asking({ asks: ["rows.write"] })
    .input(declineRowProposalInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { access, proposal, engine } = await proposalAccess(
          ctx,
          input.proposalId,
          "rows.write",
        );
        await declineRowProposal(ctx.db, engine, proposal, {
          decidedBy: access.user.id,
          answer: input.answer,
        });
        await announceComments(commentDeps(ctx), access.table.id);
        await notify(
          await notifyDeps(ctx),
          proposalAnsweredNotice(proposal, access.user.id, "declined"),
        );
        return { ok: true as const };
      }),
    ),
  withdrawProposal: asking({ asks: ["rows.comment"] })
    .input(withdrawRowProposalInputSchema)
    .mutation(({ ctx, input }) =>
      handle(ctx, async () => {
        const { access, proposal } = await proposalAccess(
          ctx,
          input.proposalId,
          "rows.comment",
        );
        await withdrawRowProposal(ctx.db, proposal, access.user.id);
        await announceComments(commentDeps(ctx), access.table.id);
        return { ok: true as const };
      }),
    ),
});
