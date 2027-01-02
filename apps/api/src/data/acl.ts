import { createHash } from "node:crypto";
import { rulesOwner } from "./acting-context.js";
import {
  aclSubjectOf,
  AppError,
  type AclSubject,
  effectiveTableRole,
  filterColumnNames,
  filterGroupSchema,
  filterWithin,
  REMOVED_FIELD,
  roleGrants,
  tableNarrowed,
  tableRules,
  viewAllowance,
  type AclRule,
  type Binding,
  type EngineAccess,
  type EngineCatalog,
  type FilterGroup,
  type TableAcl,
  type TableRules,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { reachOf } from "../auth/access.js";
import { sqlArray } from "../auth/delegated.js";
import { holderOf, liveAttribution } from "./attributions.js";
import { readGateSettings } from "../settings.js";
import { withAudit, type AuditTx } from "./audit-context.js";
import {
  aclColumnsOf,
  givenOf,
  MADE_COLUMNS,
  rowsOf,
  storedFieldAccess,
} from "./made-roles.js";
import { liveColumn, liveColumnNames } from "./live.js";
import { assertAsOpened } from "./over-others.js";
import {
  assembleEngine,
  indexCatalog,
  loadCatalogRows,
  loadEngine,
  type CatalogIndex,
  type CatalogRows,
  type ColumnRow,
  type TableRow,
} from "./engine.js";

/**
 * The columns of a client's key, by the names its fields go by. The row's
 * id is those columns, so a field rule must not hide them.
 */
export function keyColumnNames(
  tables: readonly Pick<TableRow, "id" | "externalKey">[],
  columns: readonly Pick<ColumnRow, "tableId" | "name" | "physicalName">[],
): Map<string, ReadonlySet<string>> {
  const byTable = new Map<string, typeof columns>();
  for (const column of columns) {
    const list = byTable.get(column.tableId) ?? [];
    byTable.set(column.tableId, [...list, column]);
  }
  const keys = new Map<string, ReadonlySet<string>>();
  for (const table of tables) {
    const physical = new Set(table.externalKey ?? []);
    if (physical.size === 0) continue;
    const names = new Set(
      (byTable.get(table.id) ?? [])
        .filter((column) => physical.has(column.physicalName))
        .map((column) => column.name),
    );
    if (names.size > 0) keys.set(table.id, names);
  }
  return keys;
}

/** A field, by the table it is in and its name there. */
type FieldPlace = { tableId: string; name: string };

/**
 * For each field that shows a link from its other side, the field that made
 * the link: the two show one link, and a rule on the maker holds for both.
 */
export function linkMakers(
  columns: readonly Pick<ColumnRow, "id" | "tableId" | "name" | "config">[],
): Map<string, ReadonlyMap<string, FieldPlace>> {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const makers = new Map<string, Map<string, FieldPlace>>();
  for (const column of columns) {
    const made = (column.config as { inverseOf?: unknown } | null)?.inverseOf;
    const maker = typeof made === "string" ? byId.get(made) : undefined;
    if (!maker) continue;
    const held = makers.get(column.tableId) ?? new Map<string, FieldPlace>();
    held.set(column.name, { tableId: maker.tableId, name: maker.name });
    makers.set(column.tableId, held);
  }
  return makers;
}

/**
 * The tables this reader's role only reads, whose links are shown in a table
 * where it writes: it changes them from there no more than from their own.
 */
function onlyReadMakers(
  reader: Reader,
  tables: ReadonlyArray<{ id: string; baseId: string }>,
  makers: ReadonlyMap<string, ReadonlyMap<string, FieldPlace>>,
): ReadonlySet<string> {
  if (makers.size === 0) return new Set();
  const kept = new Set(
    tables
      .filter(
        ({ id, baseId }) =>
          !roleGrants(
            effectiveTableRole(reader.bindings, id, baseId),
            "rows.write",
          ),
      )
      .map(({ id }) => id),
  );
  return new Set(
    [...makers]
      .filter(([tableId]) => !kept.has(tableId))
      .flatMap(([, fields]) => [...fields.values()])
      .map(({ tableId }) => tableId)
      .filter((tableId) => kept.has(tableId)),
  );
}

/**
 * Whether a field rule would hide a key column: by saying so, by showing
 * it on some rows only, or by naming other fields and leaving it out,
 * which hides every field not named.
 */
export function hidesKeyColumn(
  entries: readonly { column: string; access: string; rows?: unknown }[],
  keys: ReadonlySet<string>,
): boolean {
  if (keys.size === 0 || entries.length === 0) return false;
  const named = new Map(entries.map((entry) => [entry.column, entry]));
  for (const key of keys) {
    const entry = named.get(key);
    if (
      entry === undefined ||
      entry.access === "hide" ||
      entry.rows !== undefined
    ) {
      return true;
    }
  }
  return false;
}

/** `keyColumnNames` of these tables, read from the catalog. */
export async function loadKeyColumnNames(
  db: Database,
  tableIds: readonly string[],
): Promise<Map<string, ReadonlySet<string>>> {
  if (tableIds.length === 0) return new Map();
  const tables = await db
    .selectFrom("dataTables")
    .select(["id", "externalKey"])
    .where("id", "in", tableIds)
    .execute();
  const columns = await db
    .selectFrom("dataColumns")
    .select(["tableId", "name", "physicalName"])
    .where("tableId", "in", tableIds)
    .where(liveColumn())
    .execute();
  return keyColumnNames(tables, columns);
}

/** Where a subject's attribution is kept: its column, and the id there. */
function subjectColumn(
  subject: AclSubject,
): ["userId", string] | ["groupId", string] {
  return "userId" in subject
    ? ["userId", subject.userId]
    : ["groupId", subject.groupId];
}

/**
 * The rules on a table (ADR 0131): each role given on the table, to a
 * person or to a group, that narrows what it gives, to some rows and
 * field by field.
 */
export async function listTableAcls(
  db: Database,
  tableId: string,
): Promise<TableAcl[]> {
  const rows = await db
    .selectFrom("attributions")
    .select(["userId", "groupId", "rowFilter", "fieldAccess", "viewIds"])
    .where("scope", "=", "table")
    .where("scopeId", "=", tableId)
    .where((eb) =>
      eb.or([
        eb("rowFilter", "is not", null),
        eb("fieldAccess", "is not", null),
        eb("viewIds", "is not", null),
      ]),
    )
    .execute();
  return rows.flatMap((row) => {
    const subject: AclSubject | null =
      row.userId !== null
        ? { userId: row.userId }
        : row.groupId !== null
          ? { groupId: row.groupId }
          : null;
    if (!subject) return [];
    return [{ ...subject, ...ruleOf(row) }];
  });
}

/** What an attribution keeps of a rule, as the rule says it. */
function ruleOf(row: {
  rowFilter: unknown;
  fieldAccess: Parameters<typeof aclColumnsOf>[0];
  viewIds: string[] | null;
}): AclRule {
  return {
    rowFilter: rowsOf(row.rowFilter),
    columns: aclColumnsOf(row.fieldAccess) ?? [],
    viewIds: row.viewIds,
  };
}

/**
 * The fields of a client table's key that one of its rules would hide, by
 * their labels: a row's id is its key, which whoever reads the row is given.
 * Those of the key it had before are left out.
 */
export async function shownByKey(
  db: Database,
  tableId: string,
  before: readonly string[],
): Promise<string[]> {
  const rules = await listTableAcls(db, tableId);
  if (rules.length === 0) return [];
  const fields = await db
    .selectFrom("dataColumns as c")
    .innerJoin("dataTables as t", "t.id", "c.tableId")
    .select(["c.name", "c.label", "c.physicalName", "t.externalKey as key"])
    .where("c.tableId", "=", tableId)
    .where("c.deletedAt", "is", null)
    .execute();
  return fields.flatMap(({ name, label, physicalName, key }) =>
    key?.includes(physicalName) &&
    !before.includes(physicalName) &&
    rules.some(({ columns }) => hidesKeyColumn(columns, new Set([name])))
      ? [label]
      : [],
  );
}

/**
 * A rule narrows only the role it comes with: its subject must hold a role
 * given on this table, and nothing on its base that would give them the
 * table whole. For a person, that is their own role on the base or one a
 * group gives them; for a group, its own. A group's rule binds each member
 * who holds nothing wider: what reaches them otherwise adds to it.
 */
async function assertRuleNarrows(
  tx: AuditTx,
  table: { id: string; baseId: string },
  subject: AclSubject,
): Promise<void> {
  const reached = await tx
    .selectFrom("attributions as a")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select(["a.scope", "a.userId", "a.groupId", "a.role", ...MADE_COLUMNS])
    .where((eb) =>
      "userId" in subject
        ? holderOf(eb, subject.userId)
        : eb("a.groupId", "=", subject.groupId),
    )
    .where((eb) =>
      eb.or([
        eb.and([eb("a.scope", "=", "table"), eb("a.scopeId", "=", table.id)]),
        eb.and([
          eb("a.scope", "=", "base"),
          eb("a.scopeId", "=", table.baseId),
        ]),
      ]),
    )
    .where(liveAttribution)
    .execute();
  const [column, id] = subjectColumn(subject);
  const own = reached.find(
    (row) => row.scope === "table" && row[column] === id,
  );
  if (!own || reached.some((row) => row.scope === "base")) {
    throw new AppError("rule_needs_table_role");
  }
  // Whoever manages the table sets its rules, and none binds them.
  if (roleGrants(givenOf(own), "members.manage")) {
    throw new AppError("rule_binds_no_manager");
  }
}

/**
 * The views a rule is to name, once each: shared, of the table, and
 * showing rows, which a form does not. One the rule named already is kept
 * while it waits in the trash, so that it comes back with it, and is let
 * go once it is gone for good or is no longer shared.
 */
async function listedViews(
  tx: AuditTx,
  tableId: string,
  asked: readonly string[],
  before: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(asked)];
  if (ids.length === 0) return [];
  const found = await tx
    .selectFrom("views")
    .select(["id", "deletedAt"])
    .where("tableId", "=", tableId)
    .where("id", "in", ids)
    .where("ownerId", "is", null)
    .where("viewType", "<>", "form")
    .execute();
  const held = new Set(before);
  const named = new Set(
    found
      .filter((view) => view.deletedAt === null || held.has(view.id))
      .map((view) => view.id),
  );
  if (ids.some((id) => !named.has(id) && !held.has(id))) {
    throw new AppError("invalid_view");
  }
  return ids.filter((id) => named.has(id));
}

/** No rule: every row, every field, every shared view. */
const NO_RULE: AclRule = { rowFilter: null, columns: [], viewIds: null };

/** What a rule says, whatever the order it names the fields in. */
const saysOf = ({ rowFilter, columns, viewIds }: AclRule) => ({
  rowFilter,
  fields: storedFieldAccess(columns),
  viewIds,
});

/** The rule kept for one person or one group on a table, held until the end. */
async function heldRule(
  tx: AuditTx,
  tableId: string,
  subject: AclSubject,
): Promise<AclRule> {
  const [column, id] = subjectColumn(subject);
  const row = await tx
    .selectFrom("attributions")
    .select(["rowFilter", "fieldAccess", "viewIds"])
    .where(column, "=", id)
    .where("scope", "=", "table")
    .where("scopeId", "=", tableId)
    .forUpdate()
    .executeTakeFirst();
  return row ? ruleOf(row) : NO_RULE;
}

/**
 * Replaces one person's or one group's rules on a table, audited under the
 * manager. A rule is one whole: its rows, its fields and its views limit one
 * another, so it is refused once someone else saved another (ADR 0311).
 */
export async function setTableAcl(
  db: Database,
  actorId: string,
  input: AclSubject &
    Omit<AclRule, "viewIds"> & {
      tableId: string;
      viewIds?: AclRule["viewIds"];
      /** The rule as its editor was shown it. */
      opened?: AclRule;
    },
): Promise<void> {
  const subject = aclSubjectOf(input);
  await withAudit(
    db,
    { userId: actorId, tableId: input.tableId, source: "web" },
    async (tx) => {
      const table = await tx
        .selectFrom("dataTables")
        .select(["id", "baseId", "externalKey"])
        .where("id", "=", input.tableId)
        .executeTakeFirstOrThrow();
      await assertRuleNarrows(tx, table, subject);
      const columns = await tx
        .selectFrom("dataColumns")
        .select(["tableId", "name", "physicalName"])
        .where("tableId", "=", table.id)
        .where(liveColumn())
        .execute();
      if (
        hidesKeyColumn(
          input.columns,
          keyColumnNames([table], columns).get(table.id) ?? new Set(),
        )
      ) {
        throw new AppError("key_column_shown");
      }
      const held = await heldRule(tx, table.id, subject);
      const viewIds =
        input.viewIds == null
          ? input.viewIds
          : await listedViews(tx, table.id, input.viewIds, held.viewIds ?? []);
      assertAsOpened(
        saysOf(held),
        input.opened && saysOf(input.opened),
        saysOf({
          ...input,
          viewIds: viewIds === undefined ? held.viewIds : viewIds,
        }),
      );
      const [column, id] = subjectColumn(subject);
      await tx
        .updateTable("attributions")
        .set({
          rowFilter: input.rowFilter,
          fieldAccess: storedFieldAccess(input.columns),
          // A caller that says nothing of the views changes nothing there.
          ...(viewIds === undefined
            ? {}
            : {
                viewIds:
                  viewIds === null
                    ? null
                    : viewIds.length === 0
                      ? sql<string[]>`ARRAY[]::uuid[]`
                      : sqlArray(viewIds, "uuid"),
              }),
        })
        .where(column, "=", id)
        .where("scope", "=", "table")
        .where("scopeId", "=", input.tableId)
        .execute();
    },
  );
}

/**
 * Writes again the filters the rules on a table keep, those on its rows
 * and those on one field's: `rewrite` answers the new one, or nothing for
 * one that stays.
 */
export async function rewriteRules(
  tx: AuditTx,
  tableId: string,
  rewrite: (stored: unknown, ruleId: string) => FilterGroup | undefined,
): Promise<void> {
  const rules = await tx
    .selectFrom("attributions")
    .select(["id", "rowFilter", "fieldAccess"])
    .where("scope", "=", "table")
    .where("scopeId", "=", tableId)
    .execute();
  for (const rule of rules) {
    const rowFilter = rewrite(rule.rowFilter, rule.id);
    let fieldAccess = rule.fieldAccess;
    for (const [field, entry] of Object.entries(rule.fieldAccess ?? {})) {
      if (typeof entry !== "object") continue;
      const rows = rewrite(entry.rows, rule.id);
      if (rows) {
        fieldAccess = {
          ...fieldAccess,
          [field]: {
            ...entry,
            rows: rows as unknown as Record<string, unknown>,
          },
        };
      }
    }
    if (!rowFilter && fieldAccess === rule.fieldAccess) continue;
    await tx
      .updateTable("attributions")
      .set({
        ...(rowFilter
          ? { rowFilter: rowFilter as unknown as Record<string, unknown> }
          : {}),
        fieldAccess,
      })
      .where("id", "=", rule.id)
      .execute();
  }
}

/**
 * What the rules on a table say of the access to fields it no longer has
 * goes to a name no field can take: a field made later under one of theirs
 * is as any other the rules never named, hidden until they say otherwise.
 * An entry stays in their place, since a rule that names no field at all
 * shows every one.
 */
export async function forgetFieldAccess(
  tx: AuditTx,
  tableId: string,
  gone: (field: string) => boolean,
): Promise<void> {
  const rules = await tx
    .selectFrom("attributions")
    .select(["id", "fieldAccess"])
    .where("scope", "=", "table")
    .where("scopeId", "=", tableId)
    .where("fieldAccess", "is not", null)
    .execute();
  for (const rule of rules) {
    const entries = Object.entries(rule.fieldAccess ?? {});
    const kept = entries.filter(
      ([field]) => field === REMOVED_FIELD || !gone(field),
    );
    if (kept.length === entries.length) continue;
    await tx
      .updateTable("attributions")
      .set({
        fieldAccess: { ...Object.fromEntries(kept), [REMOVED_FIELD]: "hide" },
      })
      .where("id", "=", rule.id)
      .execute();
  }
}

/**
 * The rules brought with a copied table, once its fields are made: what
 * they say of a field the copy does not have is marked as once that field
 * is deleted for good, so that a field made later under that name never
 * takes it up: such a condition holds on no row until the rule is set again.
 */
export async function closeAbsentInRules(
  db: Database,
  userId: string,
  tableId: string,
): Promise<void> {
  await withAudit(db, { userId, tableId, source: "snapshot" }, async (tx) => {
    const known = new Set(
      (
        await tx
          .selectFrom("dataColumns")
          .select("name")
          .where("tableId", "=", tableId)
          .where(liveColumn())
          .execute()
      ).map((column) => column.name),
    );
    await rewriteRules(tx, tableId, (stored) => {
      const parsed = filterGroupSchema.safeParse(stored);
      return parsed.success &&
        filterColumnNames(parsed.data).some((name) => !known.has(name))
        ? filterWithin(parsed.data, known)
        : undefined;
    });
    await forgetFieldAccess(tx, tableId, (field) => !known.has(field));
  });
}

/** Takes away one person's or one group's rules on a table: the role there stays. */
export async function clearTableAcl(
  db: Database,
  actorId: string,
  tableId: string,
  subject: AclSubject,
  /** The rules as whoever takes them away was shown them. */
  opened?: AclRule,
): Promise<void> {
  const [column, id] = subjectColumn(subject);
  await withAudit(
    db,
    { userId: actorId, tableId, source: "web" },
    async (tx) => {
      assertAsOpened(
        saysOf(await heldRule(tx, tableId, subject)),
        opened && saysOf(opened),
        saysOf(NO_RULE),
      );
      await tx
        .updateTable("attributions")
        .set({ rowFilter: null, fieldAccess: null, viewIds: null })
        .where(column, "=", id)
        .where("scope", "=", "table")
        .where("scopeId", "=", tableId)
        .execute();
    },
  );
}

/** Who reads: the account and its roles, which decide the rules that apply. */
export type Reader = { userId: string; bindings: readonly Binding[] };

/** Which tables a reader may read: the engine hides the linked ones they may not. */
export function readableTables(
  bindings: readonly Binding[],
  baseOf: ReadonlyMap<string, string>,
): (tableId: string) => boolean {
  return (tableId) =>
    roleGrants(
      effectiveTableRole(bindings, tableId, baseOf.get(tableId)),
      "rows.read",
    );
}

/**
 * The reader's field and row rules over `tables`, or undefined when none
 * applies: what the attributions that reach each table narrow (ADR 0131).
 * Rows are read through the attributions that give reading, and changed
 * through those that give the act (`rowFilter(table, act)`).
 */
export function readerAccess(
  reader: Reader,
  tables: ReadonlyArray<{ id: string; baseId: string }>,
  /** Columns of a client's key, which stay visible: the row's id is them. */
  keys: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  /** The fields that show a link from its other side (`linkMakers`). */
  makers: ReadonlyMap<string, ReadonlyMap<string, FieldPlace>> = new Map(),
): EngineAccess | undefined {
  const rules = new Map<string, TableRules>();
  const limits = new Map<string, readonly string[] | null>();
  for (const table of tables) {
    const held = tableRules(reader.bindings, table.id, table.baseId);
    if (!held) continue;
    rules.set(table.id, held);
    limits.set(
      table.id,
      viewAllowance(reader.bindings, table.id, table.baseId),
    );
  }
  const onlyRead = onlyReadMakers(reader, tables, makers);
  if (rules.size === 0 && onlyRead.size === 0) return undefined;
  const isKey = (tableId: string, column: string) =>
    keys.get(tableId)?.has(column) === true;
  const closed = (tableId: string, column: string) => {
    const access = rules.get(tableId)?.access(column);
    return access === "hide" || access === "read";
  };
  return {
    hidden: (tableId, column) =>
      !isKey(tableId, column) && rules.get(tableId)?.access(column) === "hide",
    readOnly: (tableId, column) => {
      const maker = makers.get(tableId)?.get(column);
      return (
        (isKey(tableId, column) &&
          rules.get(tableId)?.access(column) === "hide") ||
        rules.get(tableId)?.access(column) === "read" ||
        (maker !== undefined &&
          (onlyRead.has(maker.tableId) || closed(maker.tableId, maker.name)))
      );
    },
    rowFilter: (tableId, act = "rows.read") => rules.get(tableId)?.rows(act),
    shownOn: (tableId, column) =>
      isKey(tableId, column) ? undefined : rules.get(tableId)?.shownOn(column),
    narrowsFields: (tableId) => rules.get(tableId)?.narrowed.fields === true,
    writableOn: (tableId, column) => rules.get(tableId)?.writableOn(column),
    limitedTo: (tableId) => limits.get(tableId) ?? null,
    me: rulesOwner(reader.userId),
  };
}

/**
 * A print of what a reader's rules leave them of a table and the tables it
 * links to, or null when no rule holds: two prints differ when a file
 * written under one may hold what the other hides. Which fields may be
 * written does not count, since a file only shows them.
 */
export async function readerRulesPrint(
  db: Database,
  reader: Reader,
  tableId: string,
): Promise<string | null> {
  const { tables: live, columns } = await loadCatalogRows(db, [tableId]);
  // A table in the trash is out of the catalog and still under its rules.
  const tables =
    live.length > 0
      ? live
      : await db
          .selectFrom("dataTables")
          .select(["id", "baseId", "externalKey"])
          .where("id", "=", tableId)
          .execute();
  const held = tables
    .map((table) => {
      const rules = tableRules(reader.bindings, table.id, table.baseId);
      const readable = roleGrants(
        effectiveTableRole(reader.bindings, table.id, table.baseId),
        "rows.read",
      );
      const names = columns
        .filter((column) => column.tableId === table.id)
        .map((column) => column.name);
      const keys = keyColumnNames([table], columns).get(table.id);
      return {
        table: table.id,
        readable,
        rows: rules?.rows("rows.read") ?? null,
        // Each field the reader sees, with the rows it is shown on when
        // not every row (ADR 0144). A key column stays visible.
        fields:
          rules?.narrows === true
            ? names
                .filter(
                  (name) => rules.access(name) !== "hide" || keys?.has(name),
                )
                .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
                .map((name) => {
                  if (keys?.has(name)) return name;
                  const shown = rules.shownOn(name);
                  return shown ? [name, shown] : name;
                })
            : null,
      };
    })
    .filter((rule) => !rule.readable || rule.rows || rule.fields)
    .sort((a, b) => (a.table < b.table ? -1 : 1));
  if (held.length === 0) return null;
  return createHash("sha256").update(JSON.stringify(held)).digest("hex");
}

/**
 * The fields of a table hidden from this reader, by name: none for whoever
 * owns the table or has no rule on it.
 */
export async function hiddenColumnNames(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
): Promise<ReadonlySet<string>> {
  const access = readerAccess(
    reader,
    [table],
    await loadKeyColumnNames(db, [table.id]),
  );
  if (!access) return new Set();
  const names = await liveColumnNames(db, table.id);
  return new Set([...names].filter((name) => access.hidden(table.id, name)));
}

/**
 * Which fields of a base's tables may be named to a reader: those of the
 * tables they read, less the ones their rules hide.
 */
export async function fieldsNamedTo(
  db: Database,
  reader: Reader,
  baseId: string,
  tableIds: readonly string[],
): Promise<(field: { tableId: string; name: string }) => boolean> {
  const reads = readableTables(
    reader.bindings,
    new Map(tableIds.map((id) => [id, baseId])),
  );
  const read = [...new Set(tableIds)].filter(reads);
  const access = readerAccess(
    reader,
    read.map((id) => ({ id, baseId })),
    await loadKeyColumnNames(db, read),
  );
  return ({ tableId, name }) =>
    read.includes(tableId) && access?.hidden(tableId, name) !== true;
}

/**
 * Whether a field of these tables is hidden from someone now, as what they
 * make reads it (their reach as an author, `reachOf`): their rules hide it,
 * or they do not read its table's rows at all. To the names they save, such
 * a field is one its table does not have: what they made would read it
 * empty, and a refusal set apart would tell them it exists.
 */
export async function hiddenFrom(
  db: Database,
  userId: string,
  tableIds: readonly string[],
): Promise<(tableId: string, name: string) => boolean> {
  if (tableIds.length === 0) return () => false;
  const tables = await db
    .selectFrom("dataTables")
    .select(["id", "baseId"])
    .where("id", "in", [...new Set(tableIds)])
    .execute();
  const { bindings } = await reachOf(db, { author: userId });
  const unread = new Set(
    tables
      .filter(
        (table) =>
          !roleGrants(
            effectiveTableRole(bindings, table.id, table.baseId),
            "rows.read",
          ),
      )
      .map((table) => table.id),
  );
  const access = readerAccess(
    { userId, bindings },
    tables,
    await loadKeyColumnNames(
      db,
      tables.map((item) => item.id),
    ),
  );
  return (tableId, name) =>
    unread.has(tableId) || access?.hidden(tableId, name) === true;
}

/** Every table of a base, the trash's included. */
export async function tablesOfBase(
  db: Database,
  baseId: string,
): Promise<string[]> {
  const tables = await db
    .selectFrom("dataTables")
    .select("id")
    .where("baseId", "=", baseId)
    .execute();
  return tables.map((table) => table.id);
}

/**
 * Whether none of these tables' fields is hidden from someone, in the
 * trash or out of it: what an earlier version may name is any of them. An
 * automation's are read so over its base, a webhook's over its table.
 */
export async function seesEveryField(
  db: Database,
  userId: string,
  tableIds: readonly string[],
): Promise<boolean> {
  if (tableIds.length === 0) return true;
  const hidden = await hiddenFrom(db, userId, tableIds);
  const columns = await db
    .selectFrom("dataColumns")
    .select(["tableId", "name"])
    .where("tableId", "in", [...new Set(tableIds)])
    .execute();
  return !columns.some((column) => hidden(column.tableId, column.name));
}

/** Whether someone reads every row and every field of a table. */
export function readsWholeTable(
  bindings: readonly Binding[],
  table: { id: string; baseId: string },
): boolean {
  const { id, baseId } = table;
  return (
    roleGrants(effectiveTableRole(bindings, id, baseId), "rows.read") &&
    !tableNarrowed(bindings, id, baseId)
  );
}

/**
 * Whether someone reads every row and every field of a base's tables: what
 * a script of another author wrote may quote any of them.
 */
export async function readsWholeBase(
  db: Database,
  reader: Reader,
  baseId: string,
): Promise<boolean> {
  return (await tablesOfBase(db, baseId)).every((id) =>
    readsWholeTable(reader.bindings, { id, baseId }),
  );
}

/** A reader's rules as their engine holds them, the day read at the instance. */
async function ruledAt(
  db: Database,
  access: EngineAccess | undefined,
): Promise<{ access?: EngineAccess }> {
  if (!access) return {};
  const { defaultTimeZone: timeZone } = await readGateSettings(db);
  return { access: { ...access, timeZone } };
}

/**
 * The read engine for one reader: tables they cannot read compile to
 * empty, and their field and row rules apply to every table it reads.
 * Every read on behalf of a person goes through here.
 */
export async function readerEngine(
  db: Database,
  table: string | TableRow,
  reader: Reader,
): Promise<{ engine: EngineCatalog; rows: CatalogRows }> {
  // A table a guard has just read, the call does not read again.
  const loaded =
    typeof table === "string"
      ? await loadEngine(db, table, () => true)
      : await loadEngine(db, table.id, () => true, { read: table });
  const baseOf = new Map(
    loaded.rows.tables.map((table) => [table.id, table.baseId]),
  );
  const access = readerAccess(
    reader,
    loaded.rows.tables,
    keyColumnNames(loaded.rows.tables, loaded.rows.columns),
    linkMakers(loaded.rows.columns),
  );
  const ruled = await ruledAt(db, access);
  return {
    engine: {
      ...loaded.engine,
      readable: readableTables(reader.bindings, baseOf),
      ...ruled,
    },
    rows: loaded.rows,
  };
}

/**
 * The read engines of several tables for one reader, from one read of the
 * catalog and of the reader's rules: what `readerEngine` gives for each
 * table, without the reads it makes for each. For a page that describes
 * many tables at once; a read of rows asks for its own table.
 */
export async function readerEngines(
  db: Database,
  tableIds: readonly string[],
  reader: Reader,
): Promise<{
  engineOf: (tableId: string) => EngineCatalog;
  rows: CatalogRows;
  index: CatalogIndex;
}> {
  const rows = await loadCatalogRows(db, tableIds);
  const index = indexCatalog(rows);
  const baseOf = new Map(rows.tables.map((table) => [table.id, table.baseId]));
  const access = readerAccess(
    reader,
    rows.tables,
    keyColumnNames(rows.tables, rows.columns),
    linkMakers(rows.columns),
  );
  const ruled = await ruledAt(db, access);
  const readable = readableTables(reader.bindings, baseOf);
  return {
    engineOf: (tableId) => ({
      ...assembleEngine(tableId, rows, () => true, index),
      readable,
      ...ruled,
    }),
    rows,
    index,
  };
}
