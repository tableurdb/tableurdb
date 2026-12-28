import {
  AppError,
  automationActionSchema,
  automationFilters,
  automationTriggerSchema,
  type Binding,
  can,
  filterColumnNames,
  filterGroupSchema,
  isComputedType,
  isRelationType,
  type Permission,
  PERMISSIONS,
  tableRules,
  tablesTakenOut,
  writesWhole,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Reader } from "./acl.js";
import { type CatalogRows, columnConfig, type ColumnRow } from "./engine.js";
import { mayOffer } from "./form-links.js";
import { dependents, loadBaseRows, ownColumns } from "./schema-ops.js";
import { filtersOffering, offersRowsBy } from "./sharing.js";

/** What, in a change of a field, changes how its values are worked out. */
const DEFINING = [
  "fieldType",
  "config",
  "formulaSource",
  "optionRenames",
] as const;

type FieldChange = { name: string } & Partial<
  Record<(typeof DEFINING)[number], unknown>
>;

/**
 * Refuses to change how a field's values are worked out to someone whose
 * rules read it, or read a field worked out from it, here or through a
 * link: the rows they reach, or those a field is shown or written on,
 * would follow the change, and let them past the rule. Whoever no rule
 * keeps changes it; its name, description and checks change as before.
 */
export async function assertRulesHold(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
  change: FieldChange,
): Promise<void> {
  const { bindings } = reader;
  if (DEFINING.every((key) => change[key] === undefined)) return;
  const rows = await loadBaseRows(db, table.baseId);
  const column = ownColumns(rows, table.id).find(
    (item) => item.name === change.name,
  );
  // A name the table does not have is said by the change itself.
  if (!column) return;
  await assertOfferHeld(db, reader, column, change);
  const reached = workedOutFrom(rows, column);
  const read = new Map<string, ReadonlySet<string>>();
  for (const item of reached) {
    const names =
      read.get(item.tableId) ??
      rulesRead(rows, bindings, item.tableId, table.baseId);
    read.set(item.tableId, names);
    if (names.has(item.name)) throw new AppError("field_in_rule");
  }
  if (redefines(column, change)) {
    await assertSharedHold(db, bindings, table.baseId, reached);
  } else if (
    change.optionRenames !== undefined &&
    !writesWhole(bindings, table, column.name)
  ) {
    // The filters that name the options follow; a formula of them may not.
    await assertSharedHold(db, bindings, table.baseId, reached.slice(1));
  }
}

/**
 * Refuses to choose otherwise the rows a link field takes to someone who
 * could not have a form offer them, where one with an open link does (ADR
 * 0262): it opens with its maker's rights, and would offer them others.
 */
async function assertOfferHeld(
  db: Database,
  reader: Reader,
  column: ColumnRow,
  change: FieldChange,
): Promise<void> {
  if (change.config === undefined || !isRelationType(column.fieldType)) return;
  const { selectFrom } = z
    .object({ selectFrom: z.unknown() })
    .partial()
    .catch({})
    .parse(change.config);
  if (isDeepStrictEqual(selectFrom, columnConfig(column).selectFrom)) return;
  if (
    (await offersRowsBy(db, column)) &&
    !(await mayOffer(db, reader, column.tableId, [column.name]))
  ) {
    throw new AppError("link_offered", column.label);
  }
}

const now = () => sql<Date>`now()`;

/** A field first, then those worked out from it, here or through a link. */
function workedOutFrom(rows: CatalogRows, column: ColumnRow): ColumnRow[] {
  const reached = [column];
  for (const from of reached) {
    const next = [
      ...dependents(rows, from.tableId, from),
      ...choosingBy(rows, from),
    ];
    for (const field of next) {
      if (!reached.some((item) => item.id === field.id)) reached.push(field);
    }
  }
  return reached;
}

/** The lookups and rollups that choose their linked rows by a field. */
function choosingBy(rows: CatalogRows, field: ColumnRow): ColumnRow[] {
  const into = new Set(
    rows.relations
      .filter((relation) => relation.toTableId === field.tableId)
      .map((relation) => relation.fromColumnId),
  );
  const links = rows.columns.filter((column) => into.has(column.id));
  return rows.columns.filter((column) => {
    if (column.fieldType !== "lookup" && column.fieldType !== "rollup") {
      return false;
    }
    const { relation, filter } = columnConfig(column);
    return (
      filter !== undefined &&
      filterColumnNames(filter).includes(field.name) &&
      links.some(
        (link) => link.tableId === column.tableId && link.name === relation,
      )
    );
  });
}

/**
 * Whether a change gives a field other values than those the rows hold. The
 * options of a list do not: a filter follows one renamed (ADR 0229), and is
 * refused when it names one removed.
 */
function redefines(column: ColumnRow, change: FieldChange): boolean {
  return (
    change.formulaSource !== undefined ||
    (change.fieldType !== undefined && change.fieldType !== column.fieldType) ||
    (change.config !== undefined && isComputedType(column.fieldType))
  );
}

/**
 * Refuses the same to someone who may not say what leaves the base, when a
 * filter that says it reads one of the fields: a view's, behind a link or a
 * calendar feed, that of the rows a public form offers, a webhook's, or that
 * of an automation that sends values out. It would let out rows it keeps back.
 */
async function assertSharedHold(
  db: Database,
  bindings: readonly Binding[],
  baseId: string,
  fields: readonly ColumnRow[],
): Promise<void> {
  const reads = (tableId: string, stored: unknown) => {
    const filter = filterGroupSchema.safeParse(stored);
    if (!filter.success) return false;
    const names = filterColumnNames(filter.data);
    return fields.some(
      (field) => field.tableId === tableId && names.includes(field.name),
    );
  };
  const held = (permissions: readonly Permission[]) =>
    [...new Set(fields.map((field) => field.tableId))].filter(
      (id) =>
        !permissions.every((act) => can(bindings, act, "table", id, baseId)),
    );
  const viewed = held(["views.manage", "publish"]);
  if (viewed.length > 0) {
    const views = await db
      .selectFrom("views as v")
      .select(["v.tableId", "v.config"])
      .where("v.tableId", "in", viewed)
      .where("v.deletedAt", "is", null)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("delegatedAccesses as a")
            .select("a.id")
            .where("a.kind", "in", ["link", "feed"])
            .where("a.revokedAt", "is", null)
            .where((on) =>
              on.or([on("a.endsAt", "is", null), on("a.endsAt", ">", now())]),
            )
            .where((on) =>
              on.or([
                on("a.viewId", "=", on.ref("v.id")),
                on("a.baseId", "=", baseId),
                // A dashboard's link, whose figures are of the view's rows.
                on.exists(
                  on
                    .selectFrom("dashboardWidgets as w")
                    .select("w.id")
                    .whereRef("w.dashboardId", "=", "a.dashboardId")
                    .where(
                      sql<boolean>`w.config ->> 'viewId' = ${on.ref("v.id")}::text`,
                    ),
                ),
              ]),
            ),
        ),
      )
      .execute();
    if (views.some((view) => reads(view.tableId, view.config?.filter))) {
      throw new AppError("field_in_shared_filter");
    }
    const offering = await filtersOffering(db, viewed);
    if (offering.some((item) => reads(item.tableId, item.filter))) {
      throw new AppError("field_in_shared_filter");
    }
  }
  const sent = held(["webhooks.manage"]);
  if (sent.length > 0) {
    const hooks = await db
      .selectFrom("webhooks")
      .select(["tableId", "filter"])
      .where("tableId", "in", sent)
      .where("filter", "is not", null)
      .execute();
    if (hooks.some((hook) => reads(hook.tableId, hook.filter))) {
      throw new AppError("field_in_shared_filter");
    }
  }
  // An automation is its own table's, whichever table a loop of it reads.
  const automations = await db
    .selectFrom("automations as a")
    .innerJoin("dataTables as t", "t.id", "a.tableId")
    .select(["a.tableId", "a.trigger", "a.actions"])
    .where("t.baseId", "=", baseId)
    .execute();
  for (const { tableId, ...stored } of automations) {
    if (can(bindings, "automations.manage", "table", tableId, baseId)) continue;
    const trigger = automationTriggerSchema.safeParse(stored.trigger);
    const actions = z.array(automationActionSchema).safeParse(stored.actions);
    // One this version cannot read does not run.
    if (!trigger.success || !actions.success) continue;
    if (tablesTakenOut(actions.data, tableId).length === 0) continue;
    const filters = automationFilters({
      tableId,
      trigger: trigger.data,
      actions: actions.data,
    });
    if (filters.some((item) => reads(item.tableId, item.filter))) {
      throw new AppError("field_in_shared_filter");
    }
  }
}

/**
 * The fields someone's rules on a table read, whatever act they bound: the
 * rows each reaches, and those it shows each field on. The rows a field is
 * written on are among those (whoever writes rows reads them), by the same
 * filters.
 */
function rulesRead(
  rows: CatalogRows,
  bindings: readonly Binding[],
  tableId: string,
  baseId: string,
): ReadonlySet<string> {
  const rules = tableRules(bindings, tableId, baseId);
  if (!rules) return new Set();
  const fields = ownColumns(rows, tableId).map((item) => item.name);
  return new Set(
    [
      ...PERMISSIONS.map((act) => rules.rows(act)),
      ...fields.map((name) => rules.shownOn(name)),
    ].flatMap((filter) => (filter ? filterColumnNames(filter) : [])),
  );
}
