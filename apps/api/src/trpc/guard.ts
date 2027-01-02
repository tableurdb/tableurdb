import {
  AppError,
  type Binding,
  bindingGrants,
  type ErrorCode,
  type Grant,
  type Permission,
  roleFor,
  roleGrants,
  tokenMay,
  viewAllowance,
} from "@tableurdb/core";
import type { ViewRow } from "@tableurdb/db";
import {
  demand,
  demandAll,
  granted,
  holds,
  noteDemand,
} from "../access/declaration.js";
import { openTable } from "../access/open-table.js";
import { assertEnrolled, reachOf, readingBindings } from "../auth/access.js";
import { type SessionUser, withActingRights } from "../auth/session.js";
import { readGateSettings } from "../settings.js";
import { readerEngine } from "../data/acl.js";
import type { TableRow } from "../data/engine.js";
import { liveBase } from "../data/live.js";
import { rowTitles } from "../data/rows.js";
import { loadView, opensView } from "../data/views.js";
import type { Context } from "./context.js";
import { callFactors, requireUser, sharedLookup } from "./init.js";
import { mapProcedureError } from "./map-error.js";

export type Actor = { user: SessionUser; bindings: Binding[] };

/** Runs a procedure body and maps its failure to a public tRPC error. */
export async function handle<T>(
  ctx: Context,
  body: () => Promise<T>,
): Promise<T> {
  try {
    return await body();
  } catch (error) {
    mapProcedureError(error, ctx.req.log);
  }
}

/**
 * Session or token user, their bindings, and the MFA gate. The procedures
 * of one request that ask at the same moment share one answer.
 */
export function authorize(ctx: Context, creatingBase = false): Promise<Actor> {
  return sharedLookup(ctx, creatingBase ? "actor:base" : "actor", () =>
    findActor(ctx, creatingBase),
  );
}

async function findActor(ctx: Context, creatingBase: boolean): Promise<Actor> {
  const account = await requireUser(ctx);
  const user = withActingRights(account);
  if (
    creatingBase &&
    (await readGateSettings(ctx.db)).baseCreation === "admins" &&
    !holds(user, "bases.create")
  ) {
    throw new AppError("base_creation_restricted");
  }
  const { held, bindings } = await reachOf(
    ctx.db,
    ctx.tokenScope
      ? { token: ctx.tokenScope, userId: user.id }
      : { session: user },
  );
  await assertEnrolled(
    ctx.db,
    account,
    held,
    creatingBase,
    await callFactors(ctx),
  );
  if (
    creatingBase &&
    ctx.tokenScope &&
    (ctx.tokenScope.baseIds || ctx.tokenScope.readOnly)
  ) {
    throw new AppError("access_denied");
  }
  return { user, bindings };
}

/**
 * Authenticated caller who already satisfies the instance MFA policy.
 * Use for personal surfaces (notifications, shortcuts) that must not
 * bypass enrollment the way `requireUser` alone would.
 */
export async function requireEnrolledUser(ctx: Context): Promise<SessionUser> {
  return (await authorize(ctx)).user;
}

export type TableAccess = Actor & { table: TableRow; role: Grant };

/** A row a log names: its title, or null once it is deleted. */
export type LoggedRow = { id: string; title: string | null };

/**
 * Of the rows a log names, those the person reads by their rules on the
 * table: a log of what changed (a webhook's deliveries, an automation's
 * runs) names, and shows what was done on, only these to them. A row that
 * is not found was deleted, unless a rule may keep it from them: nothing
 * then says which.
 */
export async function rowsTheyRead(
  ctx: Context,
  access: TableAccess,
  rowIds: readonly (string | null | undefined)[],
): Promise<ReadonlyMap<string, LoggedRow>> {
  const named = [...new Set(rowIds)].filter((id) => typeof id === "string");
  if (named.length === 0) return new Map();
  const { engine } = await readerEngine(ctx.db, access.table, {
    userId: access.user.id,
    bindings: access.bindings,
  });
  const ruled = Boolean(engine.access?.rowFilter(access.table.id));
  let titles: ReadonlyMap<string, string>;
  try {
    titles = await rowTitles(ctx.db, engine, named);
  } catch (error) {
    // A client's database that does not answer keeps no one from the log.
    if (!engine.table.external || !(error instanceof AppError)) throw error;
    titles = new Map(ruled ? [] : named.map((id) => [id, id]));
  }
  return new Map(
    named
      .filter((id) => titles.has(id) || !ruled)
      .map((id) => [id, { id, title: titles.get(id) ?? null }]),
  );
}

/**
 * For an act that needs a second permission besides the one its guard
 * asked (a base's public link is the base's and a publication; its
 * snapshot is the base's and an export): refused as the guard refuses.
 */
export function assertGrants(role: Grant, permission: Permission): void {
  demand(role, permission);
}

/** The same, for an act that asks several permissions besides its guard's. */
export function assertGrantsAll(
  role: Grant,
  permissions: readonly Permission[],
): void {
  demandAll(role, permissions);
}

/**
 * Rows read through a token are an extraction (ADR 0131, §6): a token, an
 * application's included, reads rows only where its role also exports. A
 * session reads them, the API console's included.
 */
export function assertTokenMayExport(ctx: Context, role: Grant | null): void {
  if (ctx.tokenScope) demand(role, "data.export");
}

/**
 * Reads what a table's rows hold: `rows.read` or what the read asks
 * instead, and an export for a token, which reads through the roles that
 * give it.
 */
export async function guardTableRows(
  ctx: Context,
  tableId: string,
  permission: Permission = "rows.read",
): Promise<TableAccess> {
  const access = await reachTable(
    ctx,
    await authorize(ctx),
    tableId,
    permission,
    { takesOut: Boolean(ctx.tokenScope) },
  );
  return {
    ...access,
    bindings: readingBindings(ctx.tokenScope, access.bindings),
  };
}

/** Authorizes `permission` on a table, with the base role as fallback. */
export async function guardTable(
  ctx: Context,
  tableId: string,
  permission: Permission,
): Promise<TableAccess> {
  return tableAccess(ctx, await authorize(ctx), tableId, permission);
}

/**
 * Who reaches a base is a person's decision (ADR 0151): a token, whatever
 * its role and scope, asks nothing a person alone does. Asked once the
 * caller is known, before anything is looked up.
 */
function refuseToken(ctx: Context, permission: Permission): void {
  if (ctx.tokenScope && !tokenMay(permission)) {
    throw new AppError("access_denied");
  }
}

/**
 * Whether the role a guard returned gives the caller a permission that
 * only a person acts with (`PERSON_ONLY`): never through a token, whatever
 * the role (ADR 0151). For what a procedure decides after its guard.
 */
export function grantedToPerson(
  ctx: Context,
  role: Grant | null,
  permission: Permission,
): boolean {
  return (
    granted(role, permission) && !(ctx.tokenScope && !tokenMay(permission))
  );
}

/**
 * A refusal heard as any other, answered `absent` to someone who holds no
 * role where the thing is.
 */
function refusal(error: unknown, absent: ErrorCode | undefined): unknown {
  return absent && error instanceof AppError ? new AppError(absent) : error;
}

/**
 * The same, for a caller already asked who they are. A procedure given the
 * id of something a table holds (a view, a webhook, a comment) asks
 * `authorize` first, finds the table, then comes here: someone who is not
 * signed in is told so, and nothing of whether the id names anything.
 *
 * `absent` is what the procedure answers for an id that names nothing:
 * whoever holds no role where the thing is gets that answer too, so that
 * an account with no right cannot tell an id that names something from
 * one that names nothing. Who holds a role there, without the one asked,
 * is refused as before: they may already see what the table holds.
 */
export function tableAccess(
  ctx: Context,
  actor: Actor,
  tableId: string,
  permission: Permission,
  absent?: ErrorCode,
): Promise<TableAccess> {
  return reachTable(ctx, actor, tableId, permission, { absent });
}

/**
 * `tableAccess` for a procedure given the id of a view. A view they do not
 * open answers as one that is not there, whatever it was asked for: someone
 * else's own, or a shared one left out of the views they are kept to (ADR
 * 0211), whose name and filter are not theirs to read by a copy or a link.
 */
export async function guardView(
  ctx: Context,
  viewId: string,
  permission: Permission,
  absent: ErrorCode = "unknown_view",
): Promise<TableAccess & { view: ViewRow }> {
  const actor = await authorize(ctx);
  const view = await loadView(ctx.db, viewId);
  const access = await tableAccess(
    ctx,
    actor,
    view.tableId,
    permission,
    absent,
  );
  const { user, bindings, table } = access;
  if (
    !opensView(view, user.id, viewAllowance(bindings, table.id, table.baseId))
  )
    throw new AppError(absent);
  return { ...access, view };
}

/**
 * `openTable` as a procedure answers it. A table that is not there (in the
 * trash, or in a base in the trash) is refused as one the caller has no
 * role on: another answer would tell someone with no right whether an id
 * names anything.
 */
async function reachTable(
  ctx: Context,
  actor: Actor,
  tableId: string,
  permission: Permission,
  options: { absent?: ErrorCode | undefined; takesOut?: boolean },
): Promise<TableAccess> {
  refuseToken(ctx, permission);
  const opened = await openTable(ctx.db, actor.bindings, tableId, permission, {
    takesOut: options.takesOut === true,
  });
  if (opened === "absent")
    throw new AppError(options.absent ?? "access_denied");
  if (opened === "refused") throw new AppError("access_denied");
  return { ...actor, ...opened };
}

/**
 * Who may search rows: on one base, as that base is reached; without a
 * base, a person who reads at least one table. The check is noted either
 * way, so a caller who reads none is refused as every guard refuses.
 */
export async function guardFind(
  ctx: Context,
  baseId: string | undefined,
): Promise<Actor> {
  if (baseId !== undefined) {
    return guardBase(ctx, baseId, "rows.read", false, "tables");
  }
  const actor = await authorize(ctx);
  refuseToken(ctx, "rows.read");
  const canRead = actor.bindings.some((binding) =>
    bindingGrants(binding, "rows.read"),
  );
  noteDemand("rows.read", canRead);
  if (!canRead) throw new AppError("access_denied");
  return actor;
}

export async function guardBase(
  ctx: Context,
  baseId: string,
  permission: Permission,
  creatingBase = false,
  reach: BaseReach = "base",
): Promise<Actor & { role: Grant }> {
  return baseAccess(
    ctx,
    await authorize(ctx, creatingBase),
    baseId,
    permission,
    reach,
  );
}

/**
 * How a base is reached: by a role on the base itself, or, for what shows
 * of a base only what reaches each table (its activity, its trash, a
 * shortcut, the dashboards of tables one reads), by a role on one of its
 * tables too (ADR 0131).
 */
export type BaseReach = "base" | "tables";

/** What a role on a table gives on its base: to see it, and no more. */
const SEES_BASE: Grant = {
  role: null,
  shipped: [],
  made: [],
  permissions: ["rows.read"],
};

async function seenThroughTables(
  ctx: Context,
  bindings: readonly Binding[],
  baseId: string,
): Promise<Grant | null> {
  const tables = bindings
    .filter(
      (binding) =>
        binding.scope === "table" && roleGrants(binding.role, "rows.read"),
    )
    .map((binding) => binding.scopeId);
  if (tables.length === 0) return null;
  const found = await ctx.db
    .selectFrom("dataTables")
    .select("id")
    .where("baseId", "=", baseId)
    .where("id", "in", tables)
    .executeTakeFirst();
  return found ? SEES_BASE : null;
}

/**
 * The same, for a caller already asked who they are: see `tableAccess`,
 * `absent` included.
 */
export async function baseAccess(
  ctx: Context,
  actor: Actor,
  baseId: string,
  permission: Permission,
  reach: BaseReach = "base",
  absent?: ErrorCode,
): Promise<Actor & { role: Grant }> {
  refuseToken(ctx, permission);
  const base = await ctx.db
    .selectFrom("bases")
    .select("id")
    .where("id", "=", baseId)
    .where(liveBase())
    .executeTakeFirst();
  // As for a table: a base that is not there is one the caller has no
  // role on.
  if (!base) {
    throw new AppError(absent ?? "access_denied");
  }
  const role =
    roleFor(actor.bindings, "base", baseId) ??
    (reach === "tables" && permission === "rows.read"
      ? await seenThroughTables(ctx, actor.bindings, baseId)
      : null);
  // Someone with a role on one of its tables sees the base, and is
  // refused as a member is; anyone else is told what an absent id is.
  const stranger =
    absent !== undefined &&
    role === null &&
    (await seenThroughTables(ctx, actor.bindings, baseId)) === null;
  try {
    demand(role, permission);
  } catch (error) {
    throw refusal(error, stranger ? absent : undefined);
  }
  return { ...actor, role };
}
