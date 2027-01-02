import {
  AppError,
  applyViewConfigPatch,
  type Binding,
  buildReadRows,
  describeColumns,
  effectiveTableRole,
  type EngineCatalog,
  feedsOtherwise,
  formFields,
  keepUnreadable,
  keepUnseenParts,
  letsOutOtherwise,
  LINK_PERMISSIONS,
  type LinkKind,
  normalizeViewConfig,
  pruneViewConfig,
  REMOVED_FIELD,
  roleGrants,
  startField,
  takingOut,
  type Grant,
  type ViewConfig,
  viewConfigColumns,
  viewConfigForReader,
  type ViewConfigPatch,
  viewConfigSchema,
  partialSettings,
  viewConfigShown,
  viewConfigToRead,
  viewConfigWithin,
  type ViewType,
  viewAllowance,
  ownZone,
  linksAbove,
  stackField,
} from "@tableurdb/core";
import { granted } from "../access/declaration.js";
import type { Database, ViewRow } from "@tableurdb/db";
import { sql as sqlTag } from "kysely";
import { isDeepStrictEqual } from "node:util";
import {
  hiddenColumnNames,
  type Reader,
  readerAccess,
  readsWholeTable,
} from "./acl.js";
import { sqlArray } from "../auth/delegated.js";
import { type AuditTx, withAudit } from "./audit-context.js";
import { mayOffer } from "./form-links.js";
import { overOthers, ReadMoved } from "./over-others.js";
import {
  liveColumnNames,
  liveTable,
  liveView,
  trashedColumnNames,
} from "./live.js";
import {
  countedByOpenLink,
  countedForAnother,
  fedToAnother,
  hasOpenLink,
  keepFeedDay,
  makesRowLinksBy,
  offersRowsOf,
  openRowLinks,
} from "./sharing.js";
import { queueSortIndexes } from "./sort-indexes.js";
import { clientFilter } from "../sources/control-plane-read-filter.js";

export type { ViewRow };

async function nextViewPosition(db: Database, tableId: string) {
  const row = await db
    .selectFrom("views")
    .select(sqlTag<number>`coalesce(max(position) + 1, 0)::int`.as("max"))
    .where("tableId", "=", tableId)
    .executeTakeFirst();
  return row?.max ?? 0;
}

const NO_FIELDS: ReadonlySet<string> = new Set();

/**
 * A view as clients see it. With `known`, references to fields outside
 * that set (fields in the trash) are left out, and so is what it says of
 * the fields in `hidden`, those the reader's rules hide. The stored config
 * keeps them all. Its narrowing settings it cannot apply as stored are
 * named (`config.unreadable`): it lets nothing of them out meanwhile. Those
 * given short of what is stored are named beside them (`partial`), so that the
 * settings read are settings a client may write back.
 */
function publicView(
  view: ViewRow,
  known?: ReadonlySet<string>,
  hidden: ReadonlySet<string> = NO_FIELDS,
) {
  const stored = normalizeViewConfig(view.config, view.viewType);
  const config = viewConfigShown(stored, known, hidden);
  const partial = partialSettings(stored, config);
  return {
    id: view.id,
    tableId: view.tableId,
    name: view.name,
    viewType: view.viewType,
    config,
    ...(partial.length > 0 ? { partial } : {}),
    position: view.position,
    personal: view.ownerId !== null,
    locked: view.locked,
  };
}

export async function loadView(db: Database, viewId: string): Promise<ViewRow> {
  const view = await db
    .selectFrom("views")
    .selectAll()
    .where("id", "=", viewId)
    .where(liveView())
    .executeTakeFirst();
  if (!view) {
    throw new AppError("unknown_view");
  }
  return view;
}

/** Whether someone opens a view: their own, or a shared one of `allowed`. */
export function opensView(
  view: Pick<ViewRow, "id" | "ownerId">,
  userId: string,
  /** The shared views they are kept to (`viewAllowance`). Null: every one. */
  allowed: readonly string[] | null,
): boolean {
  if (view.ownerId) return view.ownerId === userId;
  return allowed === null || allowed.includes(view.id);
}

/**
 * A view `userId` reads `tableId`'s rows through: of that table, and shared
 * or their own. Any other answers as one that does not read, whoever asks.
 */
export async function readableView(
  db: Database,
  tableId: string,
  viewId: string,
  userId: string,
): Promise<ViewRow> {
  const view = await loadView(db, viewId);
  if (view.tableId !== tableId || (view.ownerId && view.ownerId !== userId)) {
    throw new AppError("invalid_view");
  }
  return view;
}

/** The names of the fields of an engine's table, none in the trash. */
export function fieldNames(engine: EngineCatalog): Set<string> {
  return new Set(engine.table.columns.map((column) => column.name));
}

/**
 * A view's stored settings as a read applies them, wherever it is read: what
 * names a field in the trash or deleted is left out, its filter kept whole
 * (`viewConfigToRead`).
 */
export function settingsToRead(
  engine: EngineCatalog,
  config: ViewConfig,
): ViewConfig {
  return viewConfigToRead(config, fieldNames(engine));
}

/** Collaborative views plus the caller's personal ones, in tab order. */
export async function listViews(
  db: Database,
  tableId: string,
  userId: string,
  hidden: ReadonlySet<string> = NO_FIELDS,
  /** Shared views this reader may open. Null: every one. */
  allowed: readonly string[] | null = null,
) {
  const rows = await db
    .selectFrom("views")
    .selectAll()
    .where("tableId", "=", tableId)
    .where((eb) =>
      eb.or([eb("ownerId", "is", null), eb("ownerId", "=", userId)]),
    )
    .where(liveView())
    .orderBy("position", "asc")
    .orderBy("createdAt", "asc")
    .execute();
  const known = await liveColumnNames(db, tableId);
  return rows
    .filter((row) => opensView(row, userId, allowed))
    .map((row) => publicView(row, known, hidden));
}

/**
 * The views of a base that this reader may open, each named with its
 * table: the tables in the base's order, a table's views in its own. A
 * view is theirs to open as its table lists it: shared, unless their
 * role on the table names the views it opens (ADR 0211), or their own.
 * One statement whatever the number of tables, and no settings: a view's
 * are read with its table.
 */
export async function listBaseViews(
  db: Database,
  baseId: string,
  reader: Reader,
) {
  const rows = await db
    .selectFrom("views as v")
    .innerJoin("dataTables as t", "t.id", "v.tableId")
    .select(["v.id", "v.name", "v.viewType", "v.tableId", "v.ownerId"])
    .select(sqlTag<string | null>`v.config ->> 'description'`.as("description"))
    .where("t.baseId", "=", baseId)
    .where(liveTable("t"))
    .where(liveView("v"))
    .where((eb) =>
      eb.or([eb("v.ownerId", "is", null), eb("v.ownerId", "=", reader.userId)]),
    )
    .orderBy("t.position", "asc")
    .orderBy("t.name", "asc")
    .orderBy("t.id", "asc")
    .orderBy("v.position", "asc")
    .orderBy("v.createdAt", "asc")
    .execute();
  // What a role lets open is asked once a table, not once a view.
  const opens = new Map<string, readonly string[] | null | false>();
  const opensOf = (tableId: string) => {
    let open = opens.get(tableId);
    if (open === undefined) {
      open = roleGrants(
        effectiveTableRole(reader.bindings, tableId, baseId),
        "rows.read",
      )
        ? viewAllowance(reader.bindings, tableId, baseId)
        : false;
      opens.set(tableId, open);
    }
    return open;
  };
  return rows
    .filter((row) => {
      const open = opensOf(row.tableId);
      if (open === false) return false;
      return open === null || row.ownerId !== null || open.includes(row.id);
    })
    .map((row) => ({
      id: row.id,
      name: row.name,
      viewType: row.viewType,
      tableId: row.tableId,
      personal: row.ownerId !== null,
      ...(row.description ? { description: row.description } : {}),
    }));
}

/**
 * Rejects a configuration that names unknown columns or cannot compile.
 * Names in `reserved`, fields in the trash, may stay: they are skipped.
 */
function assertViewConfig(
  engine: EngineCatalog,
  stored: ViewConfig,
  reserved: ReadonlySet<string> = new Set(),
): void {
  const known = new Set(engine.table.columns.map((column) => column.name));
  for (const name of viewConfigColumns(stored)) {
    if (!known.has(name) && !reserved.has(name)) {
      throw new AppError("invalid_view");
    }
  }
  // Sent part by part, these may hold more than one is read back with.
  const { form, hiddenFields, collapsedStacks } = stored;
  const parted = { form, hiddenFields, collapsedStacks };
  if (!viewConfigSchema.safeParse(parted).success) {
    throw new AppError("invalid_view");
  }
  const config = pruneViewConfig(stored, known);
  try {
    // Fields kept in TableurDB filter a view apart from its query (ADR 0046).
    buildReadRows(engine, {
      limit: 1,
      filter: clientFilter(engine, config.filter),
      sort: config.sort,
      groupBy: config.groupBy,
    });
    for (const rule of [
      ...(config.color?.rules ?? []),
      ...(config.format ?? []),
    ]) {
      buildReadRows(engine, {
        limit: 1,
        filter: clientFilter(engine, rule.filter, { check: false }),
      });
    }
  } catch (error) {
    throw new AppError("invalid_view", { cause: error });
  }
}

/**
 * Whether someone may change a view: their own, or a shared one their role
 * lets them manage. Whoever a list of views binds on its table changes no
 * shared view there, whose filter and hidden fields are their rule (ADR
 * 0211).
 */
export function canEditView(
  view: Pick<ViewRow, "ownerId" | "locked">,
  userId: string,
  role: Grant,
  reach: {
    bindings: readonly Binding[];
    table: { id: string; baseId: string };
  },
): boolean {
  if (view.ownerId) {
    return view.ownerId === userId;
  }
  if (viewAllowance(reach.bindings, reach.table.id, reach.table.baseId)) {
    return false;
  }
  return granted(role, view.locked ? "schema.manage" : "views.manage");
}

/** Who changes a view, and how much of it is theirs to change. */
export type ViewAuthor = {
  userId: string;
  /** Fields their rules hide: what the view says of them stays. */
  hidden: ReadonlySet<string>;
  /**
   * Whether they could make the view's public link themselves and have it
   * show as much: one made by someone else opens with its maker's rights.
   */
  publishes: boolean;
  /**
   * Whether they could take every row of the table out themselves, as an
   * automation does whose messages say figures of the view (ADR 0307).
   */
  takesOut: () => boolean;
  /**
   * Whether they could make a link to a row by the form themselves, which
   * gives what the row holds in the fields the form asks (ADR 0266).
   */
  completes: () => boolean;
  /** Whether they could have a form offer the rows of these links itself. */
  mayOffer: (links: readonly string[]) => Promise<boolean>;
  /** Whether they manage the table's members, some of whom a view may limit. */
  managesMembers: boolean;
};

/** Whether a shared view is the rule of someone on its table (ADR 0211). */
async function limitsMembers(db: Database, viewId: string): Promise<boolean> {
  const rule = await db
    .selectFrom("attributions")
    .select("id")
    .where("viewIds", "is not", null)
    .where("viewIds", "@>", sqlArray([viewId], "uuid"))
    .limit(1)
    .executeTakeFirst();
  return rule !== undefined;
}

/**
 * Refuses to whoever does not manage the table's members what would change
 * the reach of those a view limits (ADR 0215): what it lets out, its
 * deletion, which closes the table to them, and its return.
 */
export async function assertMayChangeLimit(
  db: Database,
  viewId: string,
  managesMembers: boolean,
): Promise<void> {
  if (!managesMembers && (await limitsMembers(db, viewId))) {
    throw new AppError("view_limits");
  }
}

export async function viewAuthor(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
  view: ViewRow,
  role: Grant,
  /** Whether they manage the members, as a person (`grantedToPerson`). */
  managesMembers: boolean,
): Promise<ViewAuthor> {
  const makes = (kind: LinkKind, bindings: readonly Binding[]) =>
    readerAccess({ userId: reader.userId, bindings }, [table]) === undefined &&
    LINK_PERMISSIONS[kind].every((asked) => granted(role, asked));
  const letOut = takingOut(reader.bindings);
  return {
    userId: reader.userId,
    hidden: await hiddenColumnNames(db, reader, table),
    publishes:
      view.viewType === "form"
        ? makes("form", reader.bindings)
        : makes("view", letOut),
    takesOut: () => readsWholeTable(letOut, table),
    completes: () => makes("row", letOut),
    mayOffer: (links) => mayOffer(db, reader, table.id, links),
    managesMembers,
  };
}

/**
 * A kanban keeps the field its columns are the values of from the start, and a
 * list the link it nests its rows by: by the first of the table alone, a field
 * moved before it or deleted would have them drawn by another, which nobody
 * chose, and a link to the view would not follow.
 */
function withFirstField(
  config: ViewConfig,
  viewType: ViewType,
  columns: () => ReturnType<typeof drawnColumns>,
  tableId: string,
): ViewConfig {
  if (viewType === "kanban" && config.stackColumn === undefined) {
    const stack = stackField(config, columns());
    return stack ? { ...config, stackColumn: stack.name } : config;
  }
  if (viewType === "list" && config.parentColumn === undefined) {
    const [above] = linksAbove(columns(), tableId);
    return above ? { ...config, parentColumn: above.name } : config;
  }
  return config;
}

/**
 * Has the lists that nest their rows by the first link of their table, nobody
 * having chosen one, keep it when it is the field about to be deleted: they
 * would nest by the next. Whether there were any.
 */
export async function keepLinkAbove(
  tx: AuditTx,
  engine: EngineCatalog,
  name: string,
): Promise<boolean> {
  const [above] = linksAbove(
    drawnColumns(engine, () => true),
    engine.table.id,
  );
  if (above?.name !== name) return false;
  const kept = await tx
    .updateTable("views")
    .set({
      config: sqlTag`config || ${JSON.stringify({ parentColumn: name })}::jsonb`,
    })
    .where("tableId", "=", engine.table.id)
    .where("viewType", "=", "list")
    .where(sqlTag<boolean>`not config ? 'parentColumn'`)
    .returning("id")
    .execute();
  return kept.length > 0;
}

export async function createView(
  db: Database,
  engine: EngineCatalog,
  userId: string,
  input: {
    /** The one its page gave it; without it, one is made for it. */
    id?: string | undefined;
    tableId: string;
    name: string;
    viewType: ViewType;
    config?: ViewConfig;
    ownerId: string | null;
  },
  /** Fields the author's rules hide: a view they make says nothing of them. */
  hidden: ReadonlySet<string> = NO_FIELDS,
) {
  const asked = viewConfigForReader(
    normalizeViewConfig(input.config ?? {}, input.viewType),
    hidden,
  );
  const config = withFirstField(
    asked,
    input.viewType,
    () => drawnColumns(engine, (name) => !hidden.has(name)),
    engine.table.id,
  );
  // A copy keeps what its filter says of a field deleted for good: it
  // shows no row until that is saved again.
  assertViewConfig(engine, config, new Set([REMOVED_FIELD]));
  return overOthers(
    async () =>
      (input.id &&
        (await viewMade(db, engine, { ...input, id: input.id }, hidden))) ||
      insertView(db, engine, userId, { ...input, config }, hidden),
  );
}

/**
 * The view its page made under this id, whose answer was lost (ADR 0311). One
 * of another table, or that someone keeps for themselves, says no more of
 * itself than any id that cannot be used.
 */
async function viewMade(
  db: Database,
  engine: EngineCatalog,
  asked: { id: string; tableId: string; ownerId: string | null },
  hidden: ReadonlySet<string>,
) {
  const made = await db
    .selectFrom("views")
    .selectAll()
    .where("id", "=", asked.id)
    .executeTakeFirst();
  if (!made) return undefined;
  const here =
    made.tableId === asked.tableId &&
    made.ownerId === asked.ownerId &&
    made.deletedAt === null;
  if (!here) throw new AppError("invalid_view");
  const known = new Set(engine.table.columns.map((column) => column.name));
  return publicView(made, known, hidden);
}

/**
 * Adds a shared view of a copied table as it was where it comes from. What
 * it says of a field the copy lacks, one in the trash there, is forgotten as
 * when a field is deleted for good, and a filter that no longer reads stays:
 * the copy shows no more than the base did.
 */
export async function copyView(
  db: Database,
  engine: EngineCatalog,
  userId: string,
  input: {
    tableId: string;
    name: string;
    viewType: ViewType;
    config?: ViewConfig;
    locked?: boolean;
  },
) {
  const known = new Set(engine.table.columns.map((column) => column.name));
  return insertView(db, engine, userId, {
    ...input,
    config: viewConfigWithin(
      normalizeViewConfig(input.config ?? {}, input.viewType),
      known,
    ),
    ownerId: null,
  });
}

async function insertView(
  db: Database,
  engine: EngineCatalog,
  userId: string,
  input: {
    id?: string | undefined;
    tableId: string;
    name: string;
    viewType: ViewType;
    config: ViewConfig;
    ownerId: string | null;
    locked?: boolean;
  },
  hidden: ReadonlySet<string> = NO_FIELDS,
) {
  const known = new Set(engine.table.columns.map((column) => column.name));
  const position = await nextViewPosition(db, input.tableId);
  const inserted = await withAudit(
    db,
    { userId, tableId: input.tableId, source: "web" },
    async (tx) => {
      const row = await tx
        .insertInto("views")
        .values({
          ...(input.id ? { id: input.id } : {}),
          tableId: input.tableId,
          name: input.name,
          viewType: input.viewType,
          config: input.config as Record<string, unknown>,
          position,
          ownerId: input.ownerId,
          locked: input.locked ?? false,
        })
        // Sent twice at once: the other one is made by now.
        .onConflict((conflict) => conflict.column("id").doNothing())
        .returningAll()
        .executeTakeFirst();
      if (!row) throw new ReadMoved();
      await queueSortIndexes(tx, input.tableId);
      return row;
    },
  );
  return publicView(inserted, known, hidden);
}

/** The links a form asks, whose rows its public link offers (ADR 0262). */
function linksAsked(engine: EngineCatalog, config: ViewConfig): string[] {
  const links = new Set(
    engine.table.columns.flatMap(({ name, relation }) =>
      relation ? [name] : [],
    ),
  );
  return formFields(config.form?.fields).flatMap(({ column, hidden }) =>
    !hidden && links.has(column) ? [column] : [],
  );
}

/**
 * Refuses to choose what a view's links show, or have asked, to someone who
 * could not make them. `offered`: the links a form comes to ask.
 */
async function assertMayLetOut(
  db: Database,
  author: ViewAuthor,
  viewId: string,
  config: ViewConfig,
  offered: readonly string[],
): Promise<void> {
  const madeByRow = await makesRowLinksBy(db, viewId);
  if (
    (!(author.publishes && (await author.mayOffer(offered))) &&
      (madeByRow ||
        (await hasOpenLink(db, viewId)) ||
        (await offersRowsOf(db, viewId)))) ||
    (!author.completes() &&
      (madeByRow ||
        (await openRowLinks(db, viewId)) > 0 ||
        // Whoever sent an answer reads there what its row now holds.
        (config.form?.correctDays !== undefined &&
          (await hasOpenLink(db, viewId)))))
  ) {
    throw new AppError("view_linked");
  }
}

/**
 * Refuses to bring back a view somebody else put in the trash to someone who
 * could not let out what it shows, where that goes out again.
 */
export async function assertViewBackHeld(
  db: Database,
  engine: EngineCatalog,
  author: ViewAuthor,
  view: ViewRow,
): Promise<void> {
  if (view.deletedBy === author.userId) return;
  const config = normalizeViewConfig(view.config, view.viewType);
  await assertMayLetOut(
    db,
    author,
    view.id,
    config,
    linksAsked(engine, config),
  );
  if (author.takesOut()) return;
  if (await countedForAnother(db, view.id, author.userId)) {
    throw new AppError("dashboard_sent");
  }
  if (await fedToAnother(db, view.id, author.userId)) {
    throw new AppError("view_fed");
  }
}

/** The fields of a table a view may be drawn by, of those someone sees. */
export function drawnColumns(
  engine: EngineCatalog,
  sees: (name: string) => boolean,
) {
  return describeColumns(engine).flatMap((column) => {
    const own = engine.table.columns.find(({ name }) => name === column.name);
    return own && sees(own.name)
      ? [
          {
            ...column,
            id: own.id,
            label: own.label,
            controlPlane: own.physical?.controlPlane === true,
            fieldType: own.fieldType,
            config: own.config,
            relation: own.relation ?? null,
            /** The zone it keeps for itself, if it does. */
            zone: ownZone(own.config.date),
          },
        ]
      : [];
  });
}

/** Holds a view until the end, still as it was read, or refuses (`ReadMoved`). */
async function holdView(tx: AuditTx, read: ViewRow): Promise<void> {
  const now = await tx
    .selectFrom("views")
    .select(["name", "config", "locked", "ownerId"])
    .where("id", "=", read.id)
    .where(liveView())
    .forUpdate()
    .executeTakeFirst();
  const { name, config, locked, ownerId } = read;
  if (!isDeepStrictEqual(now, { name, config, locked, ownerId })) {
    throw new ReadMoved();
  }
}

/**
 * Changes a view from what was read of it: what is written is worked out from
 * that, and refused when it is no longer so (`overOthers`).
 */
export async function updateView(
  db: Database,
  engine: EngineCatalog,
  author: ViewAuthor,
  view: ViewRow,
  input: {
    name?: string;
    config?: ViewConfig;
    patch?: ViewConfigPatch;
    locked?: boolean;
  },
  source = "web",
) {
  const { userId, hidden } = author;
  const current = normalizeViewConfig(view.config, view.viewType);
  const base = input.config
    ? normalizeViewConfig(input.config, view.viewType)
    : current;
  const trashed = new Set(await trashedColumnNames(db, view.tableId));
  const live = new Set(engine.table.columns.map((column) => column.name));
  // What was saved was seen without the fields in the trash and those the
  // author's rules hide: their part of each setting saved stays.
  const keys = input.config ? "all" : Object.keys(input.patch ?? {});
  const next = keepUnreadable(
    current,
    keepUnseenParts(
      current,
      input.patch
        ? applyViewConfigPatch(
            base,
            input.patch,
            viewConfigShown(base, live, hidden),
          )
        : base,
      {
        hidden,
        trashed,
        fields: engine.table.columns.map((column) => column.name),
      },
      keys,
    ),
    Object.keys(input.config ?? input.patch ?? {}),
  );
  if (letsOutOtherwise(current, next)) {
    const before = new Set(linksAsked(engine, current));
    const offered = linksAsked(engine, next).filter(
      (name) => !before.has(name),
    );
    await assertMayLetOut(db, author, view.id, next, offered);
    await assertMayChangeLimit(db, view.id, author.managesMembers);
  }
  // A view's link applies no search of its own: a dashboard's figures do,
  // on its link and in an automation's messages.
  const searched = current.search !== next.search;
  if (
    (searched || letsOutOtherwise(current, next)) &&
    !author.takesOut() &&
    (await countedForAnother(db, view.id, userId))
  ) {
    throw new AppError("dashboard_sent");
  }
  if (
    feedsOtherwise(current, next) &&
    !author.takesOut() &&
    (await fedToAnother(db, view.id, userId))
  ) {
    throw new AppError("view_fed");
  }
  if (searched && !author.publishes && (await countedByOpenLink(db, view.id))) {
    throw new AppError("view_linked");
  }
  // A condition on a field deleted for good stays until its filter is
  // saved without it: what else is saved meanwhile is still taken.
  assertViewConfig(engine, next, new Set([...trashed, REMOVED_FIELD]));
  // Its feeds go on by the day its calendar is then drawn by.
  const day =
    next.startColumn === current.startColumn
      ? undefined
      : startField(
          next,
          drawnColumns(engine, (name) => !hidden.has(name)),
        );
  const updated = await withAudit(
    db,
    { userId, tableId: view.tableId, source },
    async (tx) => {
      await holdView(tx, view);
      const row = await tx
        .updateTable("views")
        .set({
          name: input.name ?? view.name,
          config: next as Record<string, unknown>,
          ...(input.locked !== undefined ? { locked: input.locked } : {}),
        })
        .where("id", "=", view.id)
        .returningAll()
        .executeTakeFirst();
      if (input.config || input.patch) {
        await queueSortIndexes(tx, view.tableId);
      }
      if (day) await keepFeedDay(tx, view.id, day.id);
      return row;
    },
  );
  if (!updated) {
    throw new AppError("no_row");
  }
  return publicView(updated, live, hidden);
}

export async function duplicateView(
  db: Database,
  userId: string,
  view: ViewRow,
  name: string,
  ownerId: string | null,
  hidden: ReadonlySet<string> = NO_FIELDS,
) {
  const position = await nextViewPosition(db, view.tableId);
  const inserted = await withAudit(
    db,
    { userId, tableId: view.tableId, source: "web" },
    async (tx) => {
      const row = await tx
        .insertInto("views")
        .values({
          tableId: view.tableId,
          name,
          viewType: view.viewType,
          config: view.config,
          position,
          ownerId,
        })
        .returningAll()
        .executeTakeFirst();
      await queueSortIndexes(tx, view.tableId);
      return row;
    },
  );
  if (!inserted) {
    throw new AppError("no_row");
  }
  return publicView(inserted, await liveColumnNames(db, view.tableId), hidden);
}

export async function reorderViews(
  db: Database,
  userId: string,
  tableId: string,
  order: readonly string[],
): Promise<void> {
  const rows = await db
    .selectFrom("views")
    .select("id")
    .where("tableId", "=", tableId)
    // Someone's own view is theirs to place, and unknown to anyone else.
    .where((eb) =>
      eb.or([eb("ownerId", "is", null), eb("ownerId", "=", userId)]),
    )
    .where(liveView())
    .execute();
  const ids = new Set(rows.map((row) => row.id));
  if (
    new Set(order).size !== order.length ||
    order.some((id) => !ids.has(id))
  ) {
    throw new AppError("invalid_order");
  }
  await withAudit(db, { userId, tableId, source: "web" }, async (tx) => {
    for (const [index, id] of order.entries()) {
      await tx
        .updateTable("views")
        .set({ position: index })
        .where("id", "=", id)
        .execute();
    }
  });
}

/** Moves a view to the trash. A table keeps at least one shared view. */
export async function trashView(
  db: Database,
  userId: string,
  view: ViewRow,
): Promise<void> {
  if (!view.ownerId) {
    const siblings = await db
      .selectFrom("views")
      .select("id")
      .where("tableId", "=", view.tableId)
      .where("ownerId", "is", null)
      .where(liveView())
      .execute();
    if (siblings.length < 2) {
      throw new AppError("invalid_view");
    }
  }
  await withAudit(
    db,
    { userId, tableId: view.tableId, source: "web" },
    async (tx) => {
      await tx
        .updateTable("views")
        .set({ deletedAt: new Date(), deletedBy: userId })
        .where("id", "=", view.id)
        .where(liveView())
        .execute();
      await queueSortIndexes(tx, view.tableId);
    },
  );
}
