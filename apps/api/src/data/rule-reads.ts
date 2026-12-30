import {
  AppError,
  automationActionSchema,
  automationFilters,
  automationTriggerSchema,
  filtersChosen,
  type Binding,
  can,
  type ColumnConfig,
  definitionSeenWhole,
  fieldsSeenWhole,
  filterColumnNames,
  filterGroupSchema,
  followsFields,
  isComputedType,
  isRelationType,
  parseFormula,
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
import { hiddenColumnNames, type Reader, readerEngine } from "./acl.js";
import { type CatalogRows, columnConfig, type ColumnRow } from "./engine.js";
import { mayOffer } from "./form-links.js";
import {
  dashboardFiltersOf,
  dependents,
  formulaRefs,
  loadBaseRows,
  ownColumns,
} from "./schema-ops.js";
import { countedForSomeone, filtersOffering, offersRowsBy } from "./sharing.js";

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
  await assertConditionSeen(db, reader, table, change.config, column);
  await assertFollowedSeen(db, reader, table, change.config);
  const reached = workedOutFrom(rows, column);
  await assertButtonsHold(db, reader, rows, reached, change);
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

/**
 * Refuses a button's condition on a field its author does not see on every
 * row, or that is worked out from what is kept from them, as on one the
 * table does not have: the button would act or not by a value they do not
 * read, and so tell it. One left as it was is not theirs, and one they were
 * not told of is not theirs to change.
 */
export async function assertConditionSeen(
  db: Database,
  reader: Reader,
  table: { id: string },
  config: unknown,
  column?: ColumnRow,
): Promise<void> {
  // A condition that does not read is refused by the change itself.
  const asked = z
    .object({ button: z.object({ when: filterGroupSchema }) })
    .safeParse(config);
  if (!asked.success) return;
  const { when } = asked.data.button;
  const current = column && columnConfig(column).button?.when;
  if (isDeepStrictEqual(when, current)) return;
  const { engine } = await readerEngine(db, table.id, reader);
  if (current && !fieldsSeenWhole(engine, filterColumnNames(current))) {
    throw new AppError("condition_untold");
  }
  const unseen = filterColumnNames(when).find(
    (name) => !fieldsSeenWhole(engine, [name]),
  );
  if (unseen !== undefined) throw new AppError("unknown_column", unseen);
}

/**
 * Refuses to follow a field kept from whoever asks (ADR 0274), as one the
 * table does not have: its last change is told only to who reads it.
 */
export async function assertFollowedSeen(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
  config: unknown,
): Promise<void> {
  const asked = z.object({ watch: z.array(z.string()) }).safeParse(config);
  if (!asked.success || asked.data.watch.length === 0) return;
  const hidden = await hiddenColumnNames(db, reader, table);
  const unseen = asked.data.watch.find((name) => hidden.has(name));
  if (unseen !== undefined) throw new AppError("unknown_column", unseen);
}

/**
 * Whether a button's condition reads what is kept from someone: they are not
 * told of it, and their settings of the button come without it.
 */
export async function conditionUntold(
  db: Database,
  reader: Reader,
  table: { id: string },
  name: string,
): Promise<boolean> {
  const { engine } = await readerEngine(db, table.id, reader);
  const button = engine.table.columns.find((item) => item.name === name);
  const when = button?.config.button?.when;
  return (
    when !== undefined && !fieldsSeenWhole(engine, filterColumnNames(when))
  );
}

/**
 * Refuses to work out a field otherwise from what is kept from whoever asks,
 * where a button's condition reads it, here or through a link: the button
 * would act by it, as if the condition had been written on it.
 */
async function assertButtonsHold(
  db: Database,
  reader: Reader,
  rows: CatalogRows,
  reached: readonly ColumnRow[],
  change: FieldChange,
): Promise<void> {
  const [column] = reached;
  if (!column || !isWorkedOut(column.fieldType)) return;
  if (!redefines(column, change)) return;
  const read = rows.columns.some((button) => {
    if (button.fieldType !== "button") return false;
    const when = columnConfig(button).button?.when;
    const names = when ? filterColumnNames(when) : [];
    return reached.some(
      (field) => field.tableId === button.tableId && names.includes(field.name),
    );
  });
  if (!read) return;
  const { engine } = await readerEngine(db, column.tableId, reader);
  const definition = {
    config: definedBy(column, change, ownColumns(rows, column.tableId)),
  };
  if (!definitionSeenWhole(engine, definition)) {
    throw new AppError("field_in_shared_filter");
  }
}

/** What a computed field would be worked out from once changed. */
function definedBy(
  column: ColumnRow,
  change: FieldChange,
  own: readonly ColumnRow[],
): ColumnConfig {
  const given = z
    .record(z.string(), z.unknown())
    .catch({})
    .parse(change.config);
  const { formulaSource } = change;
  return columnConfig({
    fieldType: column.fieldType,
    config: {
      ...column.config,
      ...given,
      ...(typeof formulaSource === "string" && formulaSource !== ""
        ? { expr: parseFormula(formulaSource, formulaRefs(own, column)) }
        : {}),
    },
  });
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
    (change.config !== undefined && isWorkedOut(column.fieldType))
  );
}

/** Whether a field's settings say what its values are worked out from. */
function isWorkedOut(fieldType: ColumnRow["fieldType"]): boolean {
  return isComputedType(fieldType) || followsFields(fieldType);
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
        eb.or([
          // An automation's messages say its figures (ADR 0307).
          countedForSomeone(sql.ref("v.id")),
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
        ]),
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
  const boards = await dashboardFiltersOf(db, baseId);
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
    const chosen = filtersChosen(actions.data, (id) => boards.get(id) ?? []);
    if (
      filters.some((item) => reads(item.tableId, item.filter)) ||
      chosen.some(({ tableId: of, column }) =>
        fields.some((field) => field.tableId === of && field.name === column),
      )
    ) {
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
