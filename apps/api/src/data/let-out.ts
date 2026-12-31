import {
  automationActionSchema,
  automationFilters,
  automationsCalled,
  automationTriggerSchema,
  type Binding,
  can,
  dashboardFiltersSchema,
  fieldsWritten,
  filterColumnNames,
  filterGroupSchema,
  filtersChosen,
  forgetFieldInAutomation,
  formFields,
  isRelationType,
  isWritableType,
  mustBeAnswered,
  normalizeViewConfig,
  type Permission,
  readsWhole,
  tablesTakenOut,
  tablesToldWhole,
  takingOut,
  widgetFields,
  writesWhole,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type RawBuilder, sql } from "kysely";
import { z } from "zod";
import { type Reader, readsWholeTable } from "./acl.js";
import { type CatalogRows, columnConfig, type ColumnRow } from "./engine.js";
import { drawnFrom } from "./field-walk.js";
import { dashboardFiltersOf } from "./schema-ops.js";
import { filtersOffering, makesLinksOf, readsBoard } from "./sharing.js";

/** Whether the access `a` is an address that opens, now or once links are on. */
const isOpen = sql<boolean>`(a.kind in ('link', 'feed')
  and a.revoked_at is null and (a.ends_at is null or a.ends_at > now()))`;

/** Whether somebody else than `userId` sends a dashboard's figures. */
const sentBesides = (dashboard: RawBuilder<unknown>, userId: string) =>
  sql<boolean>`(
    exists (
      select from delegated_accesses a
       where a.dashboard_id = ${dashboard}
         and a.author_id <> ${userId}
         and ${isOpen})
    or exists (
      select from automations m
       where m.created_by <> ${userId} and ${readsBoard(dashboard)}))`;

/** Whether such figures are of the rows a view keeps. */
const countedBesides = (view: RawBuilder<unknown>, userId: string) =>
  sql<boolean>`exists (
    select from dashboard_widgets w
     where w.config ->> 'viewId' = ${view}::text
       and ${sentBesides(sql.ref("w.dashboard_id"), userId)})`;

/** Whether somebody else's automation makes links to rows through a form. */
const madeBesides = (form: RawBuilder<unknown>, userId: string) =>
  sql<boolean>`exists (
    select from automations m
     where m.created_by <> ${userId} and ${makesLinksOf(form)})`;

/** A view that rows and values leave by, with somebody else's rights. */
type ViewLetOut = {
  tableId: string;
  filter: unknown;
  /** Whether a word looked for chooses its rows, as in a dashboard's figures. */
  searched: boolean;
  /** Whether a calendar's feed names its rows by the table's primary field. */
  named: boolean;
  /** Whether a link of its own tells the values of a field. */
  linked: (field: ColumnRow) => boolean;
  /** Whether one that has a row completed asks a field, and so tells it. */
  completed: (field: ColumnRow) => boolean;
  /** Whether a form that opens takes its answer. */
  answered: (field: ColumnRow) => boolean;
  /** Whether whoever opens it writes rows, and is told which are refused. */
  written: boolean;
  /** Whether a calendar's feed tells the values of a field. */
  fed: (field: ColumnRow) => boolean;
};

/**
 * The views of these tables whose rows somebody else than `userId` lets out:
 * by a link or a calendar feed of theirs, a form an automation of theirs makes
 * links by, or in the figures of a dashboard they send. The link of a whole base
 * opens no view. A view in the trash counts: it comes back with its links.
 */
async function viewsLetOut(
  db: Database,
  tableIds: readonly string[],
  userId: string,
): Promise<ViewLetOut[]> {
  const views = await db
    .selectFrom("views as v")
    .select([
      "v.id",
      "v.tableId",
      "v.viewType",
      "v.config",
      countedBesides(sql.ref("v.id"), userId).as("counted"),
      madeBesides(sql.ref("v.id"), userId).as("made"),
    ])
    .where("v.tableId", "in", tableIds)
    .execute();
  if (views.length === 0) return [];
  const opened = await db
    .selectFrom("delegatedAccesses as a")
    .select([
      "a.viewId",
      "a.kind",
      "a.recordId",
      "a.knownFields",
      "a.dayField",
      "a.placeField",
      "a.saidFields",
    ])
    .where(
      "a.viewId",
      "in",
      views.map((view) => view.id),
    )
    .where("a.authorId", "<>", userId)
    .where(isOpen)
    .execute();
  return views.flatMap((view) => {
    const own = opened.filter((access) => access.viewId === view.id);
    if (own.length === 0 && !view.counted && !view.made) return [];
    const config = normalizeViewConfig(view.config, view.viewType);
    const links = own.filter(({ kind }) => kind === "link");
    const feeds = own.filter(({ kind }) => kind === "feed");
    const { startColumn, endColumn, titleColumn } = config;
    const dated = [startColumn, endColumn, titleColumn];
    const form = view.viewType === "form";
    // A row is told by a link made for it, or by the answer it came from.
    const completes =
      view.made ||
      config.form?.correctDays !== undefined ||
      links.some(({ recordId }) => recordId !== null);
    const hidden = new Set(config.hiddenFields);
    const sorted = new Set(config.sort?.map(({ column }) => column));
    const named = formFields(config.form?.fields);
    const asked = new Set(
      named.flatMap(({ column, hidden: aside }) => (aside ? [] : [column])),
    );
    /** Whether the links know a field, made before it or told to show it. */
    const known = ({ id }: ColumnRow) =>
      links.some(({ knownFields }) => knownFields?.includes(id) ?? true);
    // As `linkedView` has it: what a form names, and its table requires, or
    // all it can ask where it names nothing. A link's rows, once it is named.
    const asks = (field: ColumnRow) =>
      isWritableType(field.fieldType)
        ? asked.has(field.name) ||
          mustBeAnswered(field) ||
          (!config.form?.fields?.length && known(field))
        : isRelationType(field.fieldType) && asked.has(field.name);
    return [
      {
        tableId: view.tableId,
        filter: view.config?.filter,
        searched: view.counted && Boolean(config.search?.trim()),
        named: feeds.length > 0 && titleColumn === undefined,
        // A form tells the options of the lists it asks, and what the row it
        // completes holds. Any other view shows its fields once its link knows
        // them, and its rows in their order.
        linked: (field) =>
          form
            ? asks(field)
            : links.length > 0 &&
              (sorted.has(field.name) ||
                (!hidden.has(field.name) && known(field))),
        completed: (field) => form && completes && asks(field),
        answered: (field) => form && asks(field),
        written: form && (links.length > 0 || view.made),
        // One keeps the day it told last, by which it goes on; one of before
        // that was kept takes it once read. It says what its person chose too.
        fed: ({ id, name }) =>
          feeds.some(
            ({ dayField, placeField, saidFields }) =>
              dated.includes(name) ||
              dayField === id ||
              placeField === id ||
              saidFields?.includes(id) ||
              (dayField === null && startColumn === undefined),
          ),
      },
    ];
  });
}

/** What the dashboards of a base somebody else sends read, table by table. */
async function figuresLetOut(
  db: Database,
  baseId: string,
  userId: string,
): Promise<Array<{ tableId: string; fields: string[] }>> {
  // One in the trash counts: its links answer again once it is put back.
  const boards = await db
    .selectFrom("dashboards as d")
    .select(["d.id", "d.filters"])
    .where("d.baseId", "=", baseId)
    .where(sentBesides(sql.ref("d.id"), userId))
    .execute();
  if (boards.length === 0) return [];
  const widgets = await db
    .selectFrom("dashboardWidgets")
    .select("config")
    .where(
      "dashboardId",
      "in",
      boards.map((board) => board.id),
    )
    .execute();
  return [
    ...widgets.flatMap(({ config }) =>
      typeof config.tableId === "string"
        ? [{ tableId: config.tableId, fields: widgetFields(config) }]
        : [],
    ),
    ...boards.flatMap(({ filters }) =>
      (dashboardFiltersSchema.safeParse(filters).data ?? []).flatMap((filter) =>
        filter.fields.map(({ tableId, column }) => ({
          tableId,
          fields: [column],
        })),
      ),
    ),
  ];
}

/** Whether somebody else's link opens a whole base. */
async function baseLetOut(
  db: Database,
  baseId: string,
  userId: string,
): Promise<boolean> {
  const link = await db
    .selectFrom("delegatedAccesses as a")
    .select("a.id")
    .where("a.baseId", "=", baseId)
    .where("a.authorId", "<>", userId)
    .where(isOpen)
    .limit(1)
    .executeTakeFirst();
  return link !== undefined;
}

/** What a change of a base's fields gives others to read. */
export type Change = {
  /** The base's catalog as the change leaves it, with its trash. */
  after: CatalogRows;
  /** The fields whose values change: a filter on one chooses other rows. */
  fields: readonly ColumnRow[];
  /** Those whose values, once told, would be others than was chosen. */
  told?: readonly ColumnRow[];
  /** The field that comes to name the rows of its table. */
  naming?: ColumnRow;
  /** One whose text changes, by which a search finds other rows. */
  found?: ColumnRow;
  /** One its table comes to require, which a form then asks whatever it names. */
  asked?: ColumnRow;
  /** One that comes to hold each value once: a refused answer says it is there. */
  once?: ColumnRow;
  /** One that comes to refuse the rows by which it reads false. */
  ruled?: ColumnRow;
  /** Those a state of their row comes to let be written. */
  opened?: readonly ColumnRow[];
  /** The table that comes back, or that a field comes back to. */
  back?: string;
};

/** Whether a field shows what other rows hold. */
const bringsOthers = ({ fieldType }: ColumnRow) =>
  isRelationType(fieldType) || fieldType === "lookup" || fieldType === "rollup";

/** Whether a field is a rule of its table's rows (ADR 0233). */
export const refusesRows = (column: ColumnRow) =>
  column.fieldType === "formula" && columnConfig(column).check === true;

/** What one way out asks of whoever would let the same out themselves. */
type Asks = readonly Permission[];
const VIEWED: Asks = ["views.manage", "publish"];
const LINKED: Asks = ["publish"];
const FED: Asks = [];
const HOOKED: Asks = ["webhooks.manage"];
const AUTOMATED: Asks = ["automations.manage"];
const ANY: Asks = [...VIEWED, ...HOOKED, ...AUTOMATED];

/**
 * Whether a change has somebody else let out what whoever makes it could not,
 * by that same way: rows, where a filter reads a field that changes (a view's,
 * behind a link, a calendar feed or a dashboard's figures, that of the rows a
 * public form offers, a webhook's, or that of an automation that sends values
 * out); or values shown, counted or written in a message, where these are drawn
 * from rows and fields kept from them, or that they may not take out.
 */
export async function letOutBesides(
  db: Database,
  { userId, bindings }: Reader,
  baseId: string,
  change: Change,
): Promise<boolean> {
  const { after, fields, told = [], opened = [], back } = change;
  const { naming, found, asked, once, ruled } = change;
  const out = takingOut(bindings);
  const may = (tableId: string, asks: Asks) =>
    asks.every((act) => can(bindings, act, "table", tableId, baseId));
  /** Whether they could let out any row of a table, and all it holds. */
  const givesRows = (tableId: string, asks: Asks) =>
    readsWholeTable(out, { id: tableId, baseId }) && may(tableId, asks);
  const draws = drawnFrom(after);
  /** Whether they could let out all that a field's values are drawn from. */
  const gives = (
    field: ColumnRow,
    asks: Asks,
    held: readonly Binding[] = out,
  ) =>
    draws(field).every(
      ({ tableId, name }) =>
        readsWhole(held, { id: tableId, baseId }, name) && may(tableId, asks),
    );
  const names = [...told.filter((field) => field.isPrimary)];
  if (naming) names.push(naming);
  const concerned = [
    ...fields,
    ...told,
    ...names,
    ...opened,
    ...[found, asked, once, ruled].flatMap((field) => field ?? []),
  ];
  const tables = [...new Set(concerned.map((field) => field.tableId))];
  if (
    tables.every((tableId) => givesRows(tableId, ANY)) &&
    concerned.every((field) => gives(field, ANY))
  ) {
    return false;
  }
  // What sends a whole row sends all that its table holds already: a field
  // that comes back there, or brings what other rows hold, is one more.
  const added = back === undefined ? told.filter(bringsOthers) : told;

  /** The fields that change among those of a table. */
  const among = (tableId: string, columns: readonly string[]) =>
    fields.filter(
      (field) => field.tableId === tableId && columns.includes(field.name),
    );
  /** Those by which a filter chooses its rows. */
  const read = (tableId: string, stored: unknown) => {
    const filter = filterGroupSchema.safeParse(stored);
    return filter.success ? among(tableId, filterColumnNames(filter.data)) : [];
  };
  /**
   * Whether it then chooses rows that are not theirs to give, or by a value that
   * is not: the rows that come and go would tell it.
   */
  const chooses = (tableId: string, stored: unknown, asks: Asks) =>
    read(tableId, stored).some(
      (field) => !givesRows(tableId, asks) || !gives(field, asks),
    );
  /** Whether a way out tells a value of these that is not theirs to give. */
  const tells = (
    tableId: string,
    asks: Asks,
    of: readonly ColumnRow[] = told,
  ) => of.some((field) => field.tableId === tableId && !gives(field, asks));

  if (
    back !== undefined &&
    !givesRows(back, LINKED) &&
    (await baseLetOut(db, baseId, userId))
  ) {
    return true;
  }
  /** The rules that refuse rows otherwise: a refusal says what they read. */
  const others = new Set([...fields, ...told].map(({ id }) => id));
  const rules = after.columns.filter(
    (field) => others.has(field.id) && refusesRows(field),
  );
  if (ruled) rules.push(ruled);
  const views = await viewsLetOut(db, tables, userId);
  if (
    views.some(
      ({ tableId, filter, searched, named, linked, fed, ...form }) =>
        chooses(tableId, filter, VIEWED) ||
        (searched &&
          [...fields, ...told, ...(found ? [found] : [])].some(
            (field) =>
              field.tableId === tableId &&
              (!givesRows(tableId, LINKED) || !gives(field, LINKED)),
          )) ||
        (named && tells(tableId, FED, names)) ||
        tells(tableId, LINKED, told.filter(linked)) ||
        tells(tableId, LINKED, opened.filter(form.completed)) ||
        (once !== undefined &&
          form.answered(once) &&
          tells(tableId, LINKED, [once])) ||
        (form.written && tells(tableId, LINKED, rules)) ||
        (asked !== undefined &&
          !linked({ ...asked, required: false }) &&
          linked(asked) &&
          tells(tableId, LINKED, [asked])) ||
        tells(tableId, FED, told.filter(fed)),
    )
  ) {
    return true;
  }
  const offering = await filtersOffering(db, tables, userId);
  if (
    offering.some(({ tableId, filter }) => chooses(tableId, filter, VIEWED))
  ) {
    return true;
  }
  // A figure is of the rows a field sorts, dates or chooses, too.
  const moved = [...new Set([...told, ...fields])];
  const figures =
    moved.length > 0 ? await figuresLetOut(db, baseId, userId) : [];
  if (
    figures.some(({ tableId, fields: drawn }) => {
      const counted = moved.filter((field) => drawn.includes(field.name));
      return (
        tells(tableId, LINKED, counted) ||
        (!givesRows(tableId, LINKED) &&
          counted.some((field) => field.tableId === tableId))
      );
    })
  ) {
    return true;
  }
  const hooks = await db
    .selectFrom("webhooks")
    .select(["tableId", "filter", "includeValues"])
    .where("tableId", "in", tables)
    .where("createdBy", "<>", userId)
    .execute();
  if (
    hooks.some(
      ({ tableId, filter, includeValues }) =>
        chooses(tableId, filter, HOOKED) ||
        (includeValues && tells(tableId, HOOKED, added)),
    )
  ) {
    return true;
  }
  // An automation is its own table's, whichever table a loop of it reads. It
  // acts with its author's access, on what they read: its messages say it, and
  // what it writes, which others may share in turn.
  const automations = await db
    .selectFrom("automations as a")
    .innerJoin("dataTables as t", "t.id", "a.tableId")
    .select(["a.tableId", "a.trigger", "a.actions"])
    .where("t.baseId", "=", baseId)
    .where("a.createdBy", "<>", userId)
    .execute();
  if (automations.length === 0) return false;
  const boards = await dashboardFiltersOf(db, baseId);
  return automations.some(({ tableId, ...stored }) => {
    const trigger = automationTriggerSchema.safeParse(stored.trigger);
    const actions = z.array(automationActionSchema).safeParse(stored.actions);
    // One this version cannot read does not run.
    if (!trigger.success || !actions.success) return false;
    const parts = { tableId, trigger: trigger.data, actions: actions.data };
    // One it calls sends what its own author may.
    const leaves =
      tablesTakenOut(actions.data, tableId).length > 0 ||
      automationsCalled(actions.data, tableId).length > 0;
    const whole = tablesToldWhole(actions.data, tableId);
    const written = fieldsWritten(actions.data, tableId);
    // What it writes, whoever writes there could put by hand, and whoever makes
    // public links could show from where it is.
    const writes = written.every(({ tableId: id, column }) =>
      writesWhole(bindings, { id, baseId }, column),
    );
    /** Whether they could have an automation of theirs take up any row. */
    const takes = (id: string) =>
      (leaves
        ? givesRows(id, AUTOMATED)
        : readsWholeTable(bindings, { id, baseId })) &&
      (writes || givesRows(id, LINKED));
    /** And say, or write, what a field shows. */
    const theirs = (field: ColumnRow) =>
      takes(field.tableId) &&
      (leaves ? gives(field, AUTOMATED) : gives(field, [], bindings)) &&
      (writes || gives(field, LINKED));
    return (
      told.some(
        (field) =>
          !theirs(field) &&
          ((added.includes(field) && whole.includes(field.tableId)) ||
            forgetFieldInAutomation(parts, field.tableId, field.name) !== null),
      ) ||
      ((leaves || written.length > 0) &&
        [
          ...automationFilters(parts).flatMap((item) =>
            read(item.tableId, item.filter),
          ),
          ...filtersChosen(actions.data, (id) => boards.get(id) ?? []).flatMap(
            ({ tableId: of, column }) => among(of, [column]),
          ),
        ].some((field) => !theirs(field)))
    );
  });
}
