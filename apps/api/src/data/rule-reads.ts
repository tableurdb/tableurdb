import {
  AppError,
  type Binding,
  can,
  type CircuitDefinition,
  type ColumnConfig,
  type ColumnDefinition,
  fieldsSeenWhole,
  filterColumnNames,
  type FilterGroup,
  filterGroupSchema,
  followsFields,
  isComputedType,
  isListType,
  isMetadataConversion,
  isPrimaryType,
  isRelationType,
  mustBeAnswered,
  ownValue,
  PERMISSIONS,
  readsWhole,
  stateAllows,
  tableRules,
  writesWhole,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { hiddenColumnNames, type Reader, readerEngine } from "./acl.js";
import { type CatalogRows, columnConfig, type ColumnRow } from "./engine.js";
import { drawnFrom, linksTo, workedOutFrom } from "./field-walk.js";
import { mayOffer } from "./form-links.js";
import { type Change, letOutBesides, refusesRows } from "./let-out.js";
import {
  columnAsAsked,
  type ColumnUpdate,
  loadBaseRows,
  loadBaseRowsKept,
  nextPrimary,
  ownColumns,
  planColumn,
} from "./schema-ops.js";
import { offersRowsBy } from "./sharing.js";
import { circuitCounts, loadTableCircuit } from "./status-circuits.js";

/**
 * What, in a change of a field, may have others read something else. One added
 * to the change says so here, or does not compile.
 */
const SAYS_OTHERWISE: Record<keyof Omit<ColumnUpdate, "name">, boolean> = {
  fieldType: true,
  config: true,
  formulaSource: true,
  optionRenames: true,
  required: true,
  unique: true,
  label: false,
  description: false,
  requireReason: false,
  reason: false,
  timeZone: false,
  readsWhole: false,
  writesWhole: false,
  conditionUntold: false,
};

/**
 * What each setting of a field says of its values, the same way: "values", what
 * they are worked out from; "asked", what is asked of it apart (what a form
 * asks, a button's condition, the rows a link takes, the options, whose filters
 * follow); "shown", how they are written or typed, which chooses nothing.
 */
const SETTINGS: Record<keyof ColumnConfig, "values" | "asked" | "shown"> = {
  expr: "values",
  relation: "values",
  target: "values",
  fn: "values",
  filter: "values",
  watch: "values",
  options: "asked",
  defaultValue: "asked",
  button: "asked",
  selectFrom: "asked",
  // But for its zone, by which its days are read (`zoneOf`).
  date: "asked",
  inverseOf: "shown",
  preventNewOptions: "shown",
  appearance: "shown",
  number: "shown",
  min: "shown",
  max: "shown",
  maxLength: "shown",
  mask: "shown",
  durationFormat: "shown",
  ratingMax: "shown",
  ratingIcon: "shown",
  ratingColor: "shown",
  multiple: "shown",
  notify: "shown",
  accepts: "shown",
  richText: "shown",
  // A rule of its rows, which refuses some (`refusesRows`).
  check: "asked",
};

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
  change: ColumnUpdate,
): Promise<void> {
  const otherwise = Object.keys(change).some(
    (key) =>
      ownValue(SAYS_OTHERWISE, key) &&
      change[key as keyof ColumnUpdate] !== undefined,
  );
  if (!otherwise) return;
  const rows = await loadBaseRows(db, table.baseId);
  const column = ownColumns(rows, table.id).find(
    (item) => item.name === change.name,
  );
  // A name the table does not have is said by the change itself.
  if (!column) return;
  await assertOfferHeld(db, reader, column, change);
  await assertConditionSeen(db, reader, table, change.config, column);
  const kept = await loadBaseRowsKept(db, table.baseId);
  const changed = columnAsAsked(ownColumns(rows, table.id), column, change);
  // The names of rows follow their field where its values are others.
  const names = redefines(column, changed);
  const rezoned = zoneOf(column) !== zoneOf(changed);
  await assertChosenSeen(db, reader, table, column, changed);
  const reached = workedOutFrom(kept, [column], { names });
  const after = withColumn(kept, changed);
  if (names) assertButtonsHold(reader, table.baseId, after, reached);
  assertOwnRulesHold(kept, reader.bindings, table.baseId, reached);
  if (!isPrimaryType(changed.fieldType)) {
    await assertNamesLeft(db, reader, table, column, rows);
  }
  const [, ...others] = reached;
  // A type of its own keeps the field's values, and may empty some: what reads
  // it then says otherwise. A new list tells them all, as its options.
  const told =
    names && (isWorkedOut(changed.fieldType) || listsValues(column, changed));
  // Whoever writes the field could have given its rows the option themselves.
  const renamed =
    change.optionRenames !== undefined &&
    !writesWhole(reader.bindings, table, column.name);
  if (names || rezoned || renamed) {
    await assertSharedHold(db, reader, table.baseId, {
      after,
      // The filters that name an option renamed follow it.
      fields: names || rezoned ? reached : others,
      told: told ? reached : others,
      found: changed,
    });
  }
  const asked = mustBeAnswered(changed) && !mustBeAnswered(column);
  const once = changed.isUnique && !column.isUnique;
  const ruled = refusesRows(changed) && !refusesRows(column);
  if (asked || once || ruled) {
    await assertSharedHold(db, reader, table.baseId, {
      after,
      fields: [],
      ...(asked && { asked: changed }),
      ...(once && { once: changed }),
      ...(ruled && { ruled: changed }),
    });
  }
}

/**
 * Refuses a circuit that gives rows another state, or lets be written a field
 * that one kept, to someone who could not let out what then goes out by it: a
 * link that has a row completed tells what may be written there. What a state is
 * called says nothing of the rows: filters and formulas read its key.
 */
export async function assertStatesHold(
  db: Database,
  reader: Reader,
  table: {
    id: string;
    baseId: string;
    physicalName: string;
    storage: "native" | "external";
  },
  circuit: CircuitDefinition,
): Promise<void> {
  const current = await loadTableCircuit(db, table.id);
  const now = new Map(circuit.states.map((state) => [state.key, state]));
  const counts = await circuitCounts(db, { ...table, tableId: table.id });
  const moved = current.states.some(
    ({ key, isInitial }) =>
      ((counts[key] ?? 0) > 0 && !now.has(key)) ||
      // A client's row with no entry is in the first state, whichever it is.
      (table.storage === "external" && isInitial && !now.get(key)?.initial),
  );
  const after = await loadBaseRowsKept(db, table.baseId);
  const own = ownColumns(after, table.id);
  const lets = circuit.states.map((state) => ({
    key: state.key,
    rowWritable: state.writable,
    writableFields: state.writableFields,
    allowDelete: state.delete,
  }));
  // The rows of a state that is gone may be in any other, and a client's with
  // no entry in the first one.
  const first = (key: string) =>
    table.storage === "external" && now.get(key)?.initial === true;
  const opened = own.filter(({ name }) =>
    current.states.some(
      (state) =>
        !stateAllows(state, { fields: [name] }) &&
        lets.some(
          (item) =>
            (item.key === state.key ||
              !now.has(state.key) ||
              (state.isInitial && first(item.key))) &&
            stateAllows(item, { fields: [name] }),
        ),
    ),
  );
  const states = moved
    ? own.filter((item) => item.fieldType === "row_state")
    : [];
  if (states.length === 0 && opened.length === 0) return;
  const reached = workedOutFrom(after, states, { names: false });
  assertOwnRulesHold(after, reader.bindings, table.baseId, reached);
  await assertSharedHold(db, reader, table.baseId, {
    after,
    fields: reached,
    told: reached.slice(states.length),
    opened,
  });
}

/** Refuses a change that has somebody else let out what is not theirs to. */
async function assertSharedHold(
  db: Database,
  reader: Reader,
  baseId: string,
  change: Change,
): Promise<void> {
  if (await letOutBesides(db, reader, baseId, change)) {
    throw new AppError("field_in_shared_filter");
  }
}

/**
 * Whether somebody else changed what lets out the rows of a base since a
 * moment: a view, a link, a feed, a dashboard, a webhook or an automation.
 */
async function sharedSince(
  db: Database,
  baseId: string,
  userId: string,
  since: Date,
): Promise<boolean> {
  const changed = await db
    .with("mine", (cte) =>
      cte.selectFrom("dataTables").select("id").where("baseId", "=", baseId),
    )
    .with("boards", (cte) =>
      cte.selectFrom("dashboards").select("id").where("baseId", "=", baseId),
    )
    .with("ways", (cte) =>
      cte
        .selectFrom("views")
        .innerJoin("mine", "mine.id", "views.tableId")
        .select([sql<string>`'views'`.as("kind"), "views.id"])
        .unionAll(
          cte
            .selectFrom("webhooks")
            .innerJoin("mine", "mine.id", "webhooks.tableId")
            .select([sql<string>`'webhooks'`.as("kind"), "webhooks.id"]),
        )
        .unionAll(
          cte
            .selectFrom("automations")
            .innerJoin("mine", "mine.id", "automations.tableId")
            .select([sql<string>`'automations'`.as("kind"), "automations.id"]),
        )
        .unionAll(
          cte
            .selectFrom("boards")
            .select([sql<string>`'dashboards'`.as("kind"), "boards.id"]),
        )
        .unionAll(
          cte
            .selectFrom("dashboardWidgets as w")
            .innerJoin("boards", "boards.id", "w.dashboardId")
            .select([sql<string>`'dashboard_widgets'`.as("kind"), "w.id"]),
        )
        .unionAll(
          cte
            .selectFrom("delegatedAccesses as a")
            .leftJoin("views as v", "v.id", "a.viewId")
            .where((eb) =>
              eb.or([
                eb("a.baseId", "=", baseId),
                eb("v.tableId", "in", eb.selectFrom("mine").select("mine.id")),
                eb(
                  "a.dashboardId",
                  "in",
                  eb.selectFrom("boards").select("boards.id"),
                ),
              ]),
            )
            .select([sql<string>`'delegated_accesses'`.as("kind"), "a.id"]),
        ),
    )
    .selectFrom("ways")
    .innerJoin("auditEvents as e", (join) =>
      join
        .onRef("e.catalogTable", "=", "ways.kind")
        .on(
          sql<boolean>`coalesce(e.new_value ->> 'id', e.old_value ->> 'id') = ways.id::text`,
        ),
    )
    .select("e.id")
    .where("e.action", "=", "catalog")
    .where("e.occurredAt", ">", since)
    .where("e.userId", "<>", userId)
    // What stops by itself is written in its maker's name.
    .where("e.source", "is distinct from", "worker")
    .limit(1)
    .executeTakeFirst();
  return changed !== undefined;
}

/**
 * Refuses to bring back a field or a table to someone who could not let out
 * what it holds, where it goes out again: what they put in the trash
 * themselves, only where somebody else shared something of the base since.
 */
export async function assertBackHeld(
  db: Database,
  reader: Reader,
  baseId: string,
  item: { tableId: string } | { columnId: string },
): Promise<void> {
  const after = await loadBaseRowsKept(db, baseId);
  const whole = "tableId" in item;
  const id = whole ? item.tableId : item.columnId;
  const field = after.columns.find((column) => column.id === id);
  const back = whole ? id : field?.tableId;
  const backed = field ?? after.tables.find((table) => table.id === id);
  if (!backed || back === undefined) return;
  const { deletedAt, deletedBy } = backed;
  if (
    deletedBy === reader.userId &&
    deletedAt !== null &&
    !(await sharedSince(db, baseId, reader.userId, deletedAt))
  ) {
    return;
  }
  // What went to the trash with it comes back with it: the links that lead to a
  // table, the other side of a link.
  const columns = after.columns.filter(
    (column) =>
      column.id === id ||
      column.deletedWith === id ||
      (whole && column.tableId === id && column.deletedAt === null),
  );
  const reached = workedOutFrom(after, columns, { names: false });
  await assertSharedHold(db, reader, baseId, {
    after,
    fields: reached,
    told: reached,
    back,
  });
}

/**
 * Refuses a lookup or a rollup of a field hidden from whoever makes it, as one
 * the linked table does not have: it would show it to everyone else.
 */
async function assertLinkedSeen(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
  asked: { relation: string; names: readonly string[] },
): Promise<void> {
  const link = await db
    .selectFrom("relations as r")
    .innerJoin("dataColumns as c", "c.id", "r.fromColumnId")
    .select("r.toTableId")
    .where("c.tableId", "=", table.id)
    .where("c.name", "=", asked.relation)
    .executeTakeFirst();
  // A link the table does not have is said by the change itself.
  if (!link || asked.names.length === 0) return;
  const { bindings } = reader;
  if (!can(bindings, "rows.read", "table", link.toTableId, table.baseId)) {
    throw new AppError("access_denied");
  }
  const hidden = await hiddenColumnNames(db, reader, {
    id: link.toTableId,
    baseId: table.baseId,
  });
  const unseen = asked.names.find((name) => hidden.has(name));
  if (unseen !== undefined) throw new AppError("unknown_column", unseen);
}

/**
 * Refuses a lookup or a rollup to someone who does not see what it would read,
 * or who could not let it out where somebody else sends its table's rows whole.
 */
export async function assertBroughtHeld(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
  asked: {
    relation: string;
    target: string;
    filter?: FilterGroup | undefined;
  },
): Promise<void> {
  const { relation, target, filter } = asked;
  await assertLinkedSeen(db, reader, table, {
    relation,
    names: [target, ...(filter ? filterColumnNames(filter) : [])],
  });
  const kept = await loadBaseRowsKept(db, table.baseId);
  const link = ownColumns(kept, table.id).find(({ name }) => name === relation);
  // A link the table does not have is said by the change itself.
  if (!link) return;
  const made: ColumnRow = {
    ...blankBeside(link),
    fieldType: "lookup",
    config: { relation, target, ...(filter && { filter }) },
  };
  await assertSharedHold(db, reader, table.baseId, {
    after: { ...kept, columns: [...kept.columns, made] },
    fields: [made],
    told: [made],
  });
}

/** A field to be made in the table of another. */
const blankBeside = (column: ColumnRow): ColumnRow => ({
  ...column,
  id: randomUUID(),
  // No field holds it: what names one of its table's does not name this one.
  name: "",
  label: "",
  config: {},
  isPrimary: false,
  isUnique: false,
  required: false,
});

/**
 * Refuses a new rule of a table's rows to someone who could not let out what it
 * reads, where somebody else's form is told which rows are refused.
 */
export async function assertRuleHeld(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
  asked: ColumnDefinition,
): Promise<void> {
  const { fieldType, config } = asked;
  if (fieldType !== "formula" || config?.check !== true) return;
  const after = await loadBaseRows(db, table.baseId);
  const own = ownColumns(after, table.id);
  const [beside] = own;
  if (!beside) return;
  await assertSharedHold(db, reader, table.baseId, {
    after,
    fields: [],
    ruled: {
      ...blankBeside(beside),
      fieldType,
      config: planColumn(asked, own).config,
    },
  });
}

/** The same of one that exists, for what it is made to read otherwise. */
async function assertChosenSeen(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
  column: ColumnRow,
  changed: ColumnRow,
): Promise<void> {
  const { relation, target, filter } = columnConfig(changed);
  if (relation === undefined) return;
  const before = columnConfig(column);
  const moved = relation !== before.relation;
  await assertLinkedSeen(db, reader, table, {
    relation,
    names: [
      ...(target !== undefined && (moved || target !== before.target)
        ? [target]
        : []),
      ...(filter && (moved || !isDeepStrictEqual(filter, before.filter))
        ? filterColumnNames(filter)
        : []),
    ],
  });
}

/** A catalog with one of its fields as a change leaves it. */
function withColumn(rows: CatalogRows, changed: ColumnRow): CatalogRows {
  return {
    ...rows,
    columns: rows.columns.map((item) =>
      item.id === changed.id ? changed : item,
    ),
  };
}

/** Refuses to change what someone's own rules read, on the tables of a base. */
function assertOwnRulesHold(
  rows: CatalogRows,
  bindings: readonly Binding[],
  baseId: string,
  reached: readonly ColumnRow[],
): void {
  const read = new Map<string, ReadonlySet<string>>();
  for (const item of reached) {
    const names =
      read.get(item.tableId) ?? rulesRead(rows, bindings, item.tableId, baseId);
    read.set(item.tableId, names);
    if (names.has(item.name)) throw new AppError("field_in_rule");
  }
}

/**
 * Refuses to name a table's rows by another field to someone who does not
 * read it on every row, or who could not let out what it holds, where somebody
 * else lets out the names of these rows: the links to them, and what is worked
 * out from those, a form that offers them, a calendar's feed.
 */
export async function assertNamesHold(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
  name: string,
  /** The base's catalog, where it is read already. */
  loaded?: CatalogRows,
): Promise<void> {
  const rows = loaded ?? (await loadBaseRows(db, table.baseId));
  const own = ownColumns(rows, table.id);
  const column = own.find((item) => item.name === name);
  // A name the table does not have is said by the change itself.
  if (!column || column.isPrimary) return;
  const { engine } = await readerEngine(db, table.id, reader);
  if (!fieldsSeenWhole(engine, [name]))
    throw new AppError("primary_field_held");
  const kept = await loadBaseRowsKept(db, table.baseId);
  const naming = { ...column, isPrimary: true };
  const after = {
    ...kept,
    columns: kept.columns.map((item) => {
      if (item.id === column.id) return naming;
      return item.tableId === table.id ? { ...item, isPrimary: false } : item;
    }),
  };
  const fields = workedOutFrom(after, [], {
    names: true,
    named: linksTo(after, table.id),
  });
  assertOwnRulesHold(kept, reader.bindings, table.baseId, fields);
  const change = { after, fields, told: fields, naming };
  if (await letOutBesides(db, reader, table.baseId, change)) {
    throw new AppError("primary_field_held");
  }
}

/** The same, once `column` no longer names the rows, where it does. */
export async function assertNamesLeft(
  db: Database,
  reader: Reader,
  table: { id: string; baseId: string },
  column: Pick<ColumnRow, "name">,
  loaded?: CatalogRows,
): Promise<void> {
  const rows = loaded ?? (await loadBaseRows(db, table.baseId));
  const own = ownColumns(rows, table.id);
  const leaving = own.find((item) => item.name === column.name);
  if (!leaving?.isPrimary) return;
  // With none to follow it, the change itself is refused.
  const next = nextPrimary(own, leaving);
  if (next) await assertNamesHold(db, reader, table, next.name, rows);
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
  change: ColumnUpdate,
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
function assertButtonsHold(
  { bindings }: Reader,
  baseId: string,
  after: CatalogRows,
  reached: readonly ColumnRow[],
): void {
  const [changed] = reached;
  if (!changed) return;
  const read = after.columns.some((button) => {
    if (button.fieldType !== "button") return false;
    const when = columnConfig(button).button?.when;
    const names = when ? filterColumnNames(when) : [];
    return reached.some(
      (field) => field.tableId === button.tableId && names.includes(field.name),
    );
  });
  if (!read) return;
  const seen = drawnFrom(after)(changed).every(({ tableId, name }) =>
    readsWhole(bindings, { id: tableId, baseId }, name),
  );
  if (!seen) throw new AppError("field_in_shared_filter");
}

/**
 * Whether a change gives a field other values than those the rows hold: by
 * another type, but for one that takes them all as they are, or by another
 * definition of one that is worked out, and not by how it is shown. The options
 * of a list do not: a filter follows one renamed (ADR 0229), and is refused
 * when it names one removed.
 */
function redefines(column: ColumnRow, changed: ColumnRow): boolean {
  if (changed.fieldType !== column.fieldType) {
    return !isMetadataConversion(column.fieldType, changed.fieldType);
  }
  if (!isWorkedOut(column.fieldType)) return false;
  return !isDeepStrictEqual(
    definitionOf(columnConfig(changed)),
    definitionOf(columnConfig(column)),
  );
}

/** What a field's values are worked out from, by its settings. */
const definitionOf = (config: ColumnConfig) =>
  Object.fromEntries(
    Object.entries(config).filter(
      ([key]) =>
        ownValue(SETTINGS, key) === "values" &&
        config[key as keyof ColumnConfig] !== undefined,
    ),
  );

/** The zone in which a field's days are read, where it has one of its own. */
const zoneOf = (column: ColumnRow) => columnConfig(column).date?.timeZone;

/** Whether a change makes options of the values the rows hold. */
function listsValues(column: ColumnRow, changed: ColumnRow): boolean {
  return isListType(changed.fieldType) && !isListType(column.fieldType);
}

/** Whether a field's settings say what its values are worked out from. */
function isWorkedOut(fieldType: ColumnRow["fieldType"]): boolean {
  return isComputedType(fieldType) || followsFields(fieldType);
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
