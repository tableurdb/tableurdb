/**
 * Earlier versions of a catalog object, and putting one back (ADR 0089).
 * The trail holds the before. The write goes through the function that
 * already changes that object.
 */
import {
  AppError,
  asPayload,
  auditValue,
  automationActionSchema,
  type AutomationAction,
  type AutomationTrigger,
  type DashboardFilter,
  dashboardFiltersSchema,
  dashboardWidgetConfigSchema,
  earlierChanges,
  type EarlierChange,
  type FilterGroup,
  filterGroupSchema,
  normalizeViewConfig,
  isTrailAddressCut,
  restoreAddresses,
  renamesBack,
  REVERT_CATALOG_TABLE,
  type RevertKind,
  sameDocument,
  selectOptionNames,
  updateAutomationInputSchema,
  ownValue,
} from "@tableurdb/core";
import type { Database, TableRow, ViewRow } from "@tableurdb/db";
import { sql } from "kysely";
import { saveAutomation } from "../automations.js";
import type { KeyRing } from "../auth/key-ring.js";
import { storedFilters, updateDashboard, upsertWidget } from "./dashboards.js";
import { EarlierSettings } from "./earlier-settings.js";
import { columnConfig, loadEngine, type ColumnRow } from "./engine.js";
import { updateFolder } from "./folders.js";
import {
  liveBase,
  liveColumn,
  liveDashboard,
  liveFolder,
  liveTable,
  liveView,
} from "./live.js";
import { renamesSince } from "./option-renames.js";
import {
  type ColumnUpdate,
  updateBase,
  updateColumn,
  updateTable,
} from "./schema-ops.js";
import { updateView, type ViewAuthor } from "./views.js";
import { updateWebhook } from "../webhooks.js";

const SOURCE = "revert";

/**
 * What putting back an automation or a webhook asks of whoever puts it
 * back, beyond the permission its kind asks: what saving it asks, on the
 * version put back, since it is the same change (ADR 0198).
 */
export type RevertChecks = {
  automation: (
    table: TableRow,
    input: { trigger: AutomationTrigger; actions: AutomationAction[] },
  ) => Promise<void>;
  webhook: (
    tableId: string,
    input: { filter?: FilterGroup; watchColumns?: string[] },
  ) => Promise<void>;
  /** Asked in the change's own transaction, of the field as it then is. */
  column: (db: Database, table: TableRow, input: ColumnUpdate) => Promise<void>;
};

export type EarlierEvent = {
  id: string;
  occurredAt: string;
  displayName: string | null;
  verb: "created" | "edited" | "removed";
  source: string | null;
  changes: EarlierChange[];
  canRevertAll: boolean;
};

type Seen = Record<string, unknown>;

export type LoadedRevert = {
  baseId: string;
  tableId: string | null;
  /** What is stored now, in the names the API uses. */
  current: Seen;
  /** A personal view is not on the trail. */
  personal: boolean;
  table: TableRow | null;
  column: ColumnRow | null;
  view: ViewRow | null;
  /** Who asks, where it is a view. */
  author?: ViewAuthor;
};

export async function locateRevert(
  db: Database,
  kind: RevertKind,
  id: string,
): Promise<LoadedRevert> {
  switch (kind) {
    case "base": {
      const row = await db
        .selectFrom("bases")
        .selectAll()
        .where("id", "=", id)
        .where(liveBase())
        .executeTakeFirst();
      if (!row) throw new AppError("no_row");
      return blank({
        baseId: row.id,
        current: { name: row.name, description: row.description },
      });
    }
    case "table": {
      const table = await liveTableRow(db, id);
      return blank({
        baseId: table.baseId,
        tableId: table.id,
        current: { name: table.name, description: table.description },
        table,
      });
    }
    case "column": {
      const column = await db
        .selectFrom("dataColumns")
        .selectAll()
        .where("id", "=", id)
        .where(liveColumn())
        .executeTakeFirst();
      if (!column) throw new AppError("unknown_column");
      const table = await liveTableRow(db, column.tableId);
      return blank({
        baseId: table.baseId,
        tableId: table.id,
        current: {
          label: column.label,
          description: column.description,
          config: column.config,
          requireReason: column.requireReason,
          required: column.required,
          isUnique: column.isUnique,
          fieldType: column.fieldType,
        },
        table,
        column,
      });
    }
    case "view": {
      const view = await db
        .selectFrom("views")
        .selectAll()
        .where("id", "=", id)
        .where(liveView())
        .executeTakeFirst();
      if (!view) throw new AppError("no_row");
      const table = await liveTableRow(db, view.tableId);
      return blank({
        baseId: table.baseId,
        tableId: table.id,
        current: {
          name: view.name,
          config: view.config,
          viewType: view.viewType,
        },
        personal: view.ownerId !== null,
        table,
        view,
      });
    }
    case "folder": {
      const folder = await db
        .selectFrom("tableFolders")
        .selectAll()
        .where("id", "=", id)
        .where(liveFolder())
        .executeTakeFirst();
      if (!folder) throw new AppError("unknown_folder");
      return blank({
        baseId: folder.baseId,
        current: { name: folder.name },
      });
    }
    case "dashboard": {
      const row = await db
        .selectFrom("dashboards")
        .selectAll()
        .where("id", "=", id)
        .where(liveDashboard())
        .executeTakeFirst();
      if (!row) throw new AppError("unknown_dashboard");
      return blank({
        baseId: row.baseId,
        current: {
          name: row.name,
          description: row.description,
          filters: row.filters,
        },
      });
    }
    case "widget": {
      const widget = await db
        .selectFrom("dashboardWidgets")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirst();
      if (!widget) throw new AppError("unknown_widget");
      const dashboard = await db
        .selectFrom("dashboards")
        .select(["baseId"])
        .where("id", "=", widget.dashboardId)
        .where(liveDashboard())
        .executeTakeFirst();
      // As one that never was: who asks may hold no role on its base.
      if (!dashboard) throw new AppError("unknown_widget");
      return blank({
        baseId: dashboard.baseId,
        current: {
          title: widget.title,
          kind: widget.kind,
          config: widget.config,
          x: widget.x,
          y: widget.y,
          w: widget.w,
          h: widget.h,
          dashboardId: widget.dashboardId,
        },
      });
    }
    case "automation": {
      const row = await db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirst();
      if (!row) throw new AppError("no_row");
      const table = await liveTableRow(db, row.tableId);
      return blank({
        baseId: table.baseId,
        tableId: table.id,
        current: {
          name: row.name,
          description: row.description,
          enabled: row.enabled,
          trigger: row.trigger,
          actions: row.actions,
          updatedAt: row.updatedAt.toISOString(),
        },
        table,
      });
    }
    case "webhook": {
      const row = await db
        .selectFrom("webhooks")
        .selectAll()
        .where("id", "=", id)
        .executeTakeFirst();
      if (!row) throw new AppError("no_row");
      const table = await liveTableRow(db, row.tableId);
      return blank({
        baseId: table.baseId,
        tableId: table.id,
        current: {
          name: row.name,
          active: row.active,
          events: row.events,
          filter: row.filter,
          watchColumns: row.watchColumns,
          includeValues: row.includeValues,
          target: row.target,
          kind: row.kind,
        },
        table,
      });
    }
    default: {
      const exhaustive: never = kind;
      throw new AppError("revert_unavailable", exhaustive);
    }
  }
}

function blank(input: {
  baseId: string;
  tableId?: string | null;
  current: Seen;
  personal?: boolean;
  table?: TableRow | null;
  column?: ColumnRow | null;
  view?: ViewRow | null;
}): LoadedRevert {
  return {
    baseId: input.baseId,
    tableId: input.tableId ?? null,
    current: input.current,
    personal: input.personal ?? false,
    table: input.table ?? null,
    column: input.column ?? null,
    view: input.view ?? null,
  };
}

async function liveTableRow(db: Database, tableId: string): Promise<TableRow> {
  const table = await db
    .selectFrom("dataTables")
    .selectAll()
    .where("id", "=", tableId)
    .where(liveTable())
    .executeTakeFirst();
  if (!table) throw new AppError("no_row");
  return table;
}

export async function listEarlier(
  db: Database,
  kind: RevertKind,
  id: string,
  loaded: LoadedRevert,
): Promise<EarlierEvent[]> {
  if (loaded.personal) return [];
  const rows = await db
    .selectFrom("auditEvents as e")
    .innerJoin("users as u", "u.id", "e.userId")
    .leftJoin("users as p", "p.id", "e.impersonatedUserId")
    .select([
      "e.id",
      "e.occurredAt",
      "e.oldValue",
      "e.newValue",
      "e.source",
      "u.displayName",
      "p.displayName as actingName",
    ])
    .where("e.action", "=", "catalog")
    .where("e.catalogTable", "=", REVERT_CATALOG_TABLE[kind])
    .where(
      sql<boolean>`coalesce(e.new_value->>'id', e.old_value->>'id') = ${id}`,
    )
    .orderBy("e.occurredAt", "desc")
    .limit(200)
    .execute();
  return rows.map((row) => {
    const gates = eventGates(kind, row.oldValue, loaded.current);
    const listed = earlierChanges({
      kind,
      oldValue: row.oldValue,
      newValue: row.newValue,
      blocked: gates.blocked,
      closed: gates.closed,
    });
    const oldPayload = asPayload(row.oldValue);
    const nextPayload = asPayload(row.newValue);
    return {
      id: row.id,
      occurredAt: row.occurredAt.toISOString(),
      displayName: row.displayName,
      actingName: row.actingName,
      verb: !oldPayload ? "created" : !nextPayload ? "removed" : "edited",
      source: row.source,
      changes: listed.changes,
      canRevertAll: listed.canRevertAll,
    };
  });
}

function eventGates(
  kind: RevertKind,
  oldValue: unknown,
  current: Seen,
): { closed: boolean; blocked: Set<string> } {
  const old = asPayload(oldValue);
  const blocked = new Set<string>();
  if (kind === "column") {
    const then = auditValue(old, "fieldType");
    if (then !== undefined && then !== current.fieldType) {
      return { closed: true, blocked };
    }
  }
  if (kind === "view") {
    const then = auditValue(old, "viewType");
    if (then !== undefined && then !== current.viewType) {
      return { closed: true, blocked };
    }
  }
  if (kind === "webhook") {
    const then = auditValue(old, "kind");
    if (then !== undefined && then !== current.kind) {
      return { closed: true, blocked };
    }
    // The end of the address is not on the trail: without it, the webhook
    // would call without its key.
    if (isTrailAddressCut(auditValue(old, "target"))) blocked.add("target");
  }
  if (kind === "automation" && old !== null) {
    const then = automationActionSchema
      .array()
      .safeParse(auditValue(old, "actions"));
    if (
      !then.success ||
      !restoreAddresses(then.data, current.actions as AutomationAction[])
    ) {
      blocked.add("actions");
    }
  }
  if (kind === "widget") {
    const then = auditValue(old, "kind");
    if (then !== undefined && then !== current.kind) blocked.add("config");
  }
  return { closed: false, blocked };
}

export async function revertCatalog(
  db: Database,
  actorId: string,
  input: {
    kind: RevertKind;
    id: string;
    eventId: string;
    field?: string;
    seen: Seen;
  },
  loaded: LoadedRevert,
  key: KeyRing,
  checks: RevertChecks,
): Promise<void> {
  if (loaded.personal) throw new AppError("revert_unavailable");
  const event = await db
    .selectFrom("auditEvents")
    .select(["id", "oldValue", "newValue", "catalogTable"])
    .where("id", "=", input.eventId)
    .where("action", "=", "catalog")
    .where("catalogTable", "=", REVERT_CATALOG_TABLE[input.kind])
    .executeTakeFirst();
  const oldId = event ? payloadObjectId(event.oldValue, event.newValue) : null;
  if (!event || oldId !== input.id) throw new AppError("revert_unavailable");
  const fields = fieldsAsSeen(input, event, loaded.current);
  const old = asPayload(event.oldValue);
  if (!old) throw new AppError("revert_unavailable");
  try {
    await applyRevert(
      db,
      actorId,
      input.kind,
      input.id,
      loaded,
      {
        id: event.id,
        old,
        assertAsSeen: (current) => fieldsAsSeen(input, event, current),
      },
      fields,
      key,
      checks,
    );
  } catch (error) {
    // Saved by someone else once it was compared: no longer what was seen.
    if (error instanceof AppError && error.code === "saved_meanwhile") {
      throw new AppError("revert_stale");
    }
    throw error;
  }
}

/**
 * What is put back, and nothing of it where the event may not be taken back
 * from what is stored, or that is not what whoever asks was shown.
 */
function fieldsAsSeen(
  input: { kind: RevertKind; field?: string; seen: Seen },
  event: { oldValue: unknown; newValue: unknown },
  current: Seen,
): string[] {
  const gates = eventGates(input.kind, event.oldValue, current);
  const listed = earlierChanges({
    kind: input.kind,
    oldValue: event.oldValue,
    newValue: event.newValue,
    blocked: gates.blocked,
    closed: gates.closed,
  });
  const fields = fieldsToWrite(input.kind, input.field, listed);
  for (const field of fields) {
    if (!Object.hasOwn(input.seen, field)) throw new AppError("revert_stale");
    if (!sameDocument(ownValue(current, field), ownValue(input.seen, field))) {
      throw new AppError("revert_stale");
    }
  }
  return fields;
}

/**
 * The settings a field had, its options under the names they had: the rows
 * follow, as when someone renames them by hand. What it says of the options
 * of others is under the names these have now.
 */
async function earlierConfig(
  db: Database,
  settings: EarlierSettings,
  eventId: string,
  column: ColumnRow,
  then: Record<string, unknown>,
): Promise<Pick<ColumnUpdate, "config" | "optionRenames">> {
  const read = columnConfig({ ...column, config: then });
  const link = await db
    .selectFrom("relations as r")
    .innerJoin("dataColumns as c", "c.id", "r.fromColumnId")
    .select("r.toTableId")
    .where("c.tableId", "=", column.tableId)
    .where("c.name", "=", read.relation ?? column.name)
    .executeTakeFirst();
  const config = settings.field(column.tableId, link?.toTableId, read);
  const renames = await renamesSince(db, [eventId]);
  const back = renamesBack(
    selectOptionNames(config),
    renames(eventId, column.name),
    selectOptionNames(columnConfig(column)),
  );
  return { config, ...(back.length > 0 ? { optionRenames: back } : {}) };
}

function payloadObjectId(oldValue: unknown, newValue: unknown): string | null {
  const id = asPayload(newValue)?.id ?? asPayload(oldValue)?.id;
  return typeof id === "string" ? id : null;
}

function fieldsToWrite(
  kind: RevertKind,
  field: string | undefined,
  listed: { changes: EarlierChange[]; canRevertAll: boolean },
): string[] {
  if (field) {
    const change = listed.changes.find((item) => item.field === field);
    if (!change?.canRevert) throw new AppError("revert_unavailable");
    return [field];
  }
  if (!listed.canRevertAll) throw new AppError("revert_unavailable");
  if (kind === "widget") {
    const names = new Set(listed.changes.map((change) => change.field));
    if (names.has("kind") || names.has("config")) {
      return ["title", "kind", "config"];
    }
    return ["title"];
  }
  return listed.changes
    .filter((change) => change.canRevert)
    .map((change) => change.field);
}

async function applyRevert(
  db: Database,
  actorId: string,
  kind: RevertKind,
  id: string,
  loaded: LoadedRevert,
  event: {
    id: string;
    old: Record<string, unknown>;
    assertAsSeen: (current: Seen) => void;
  },
  fields: readonly string[],
  key: KeyRing,
  checks: RevertChecks,
): Promise<void> {
  const { old } = event;
  const value = (field: string) => auditValue(old, field);
  const settings = (from = db) =>
    EarlierSettings.at(from, loaded.baseId, event.id);
  switch (kind) {
    case "base":
      await updateBase(
        db,
        actorId,
        {
          baseId: id,
          ...(fields.includes("name")
            ? { name: requiredText(value("name")) }
            : {}),
          ...(fields.includes("description")
            ? { description: optionalText(value("description")) }
            : {}),
        },
        SOURCE,
      );
      return;
    case "table":
      await updateTable(
        db,
        actorId,
        {
          tableId: id,
          ...(fields.includes("name")
            ? { name: requiredText(value("name")) }
            : {}),
          ...(fields.includes("description")
            ? { description: optionalText(value("description")) }
            : {}),
        },
        SOURCE,
      );
      return;
    case "column": {
      const { table, column } = loaded;
      if (!table || !column) throw new AppError("unknown_column");
      const earlier = async (from: Database, now: ColumnRow) => ({
        name: now.name,
        ...(fields.includes("label")
          ? { label: requiredText(value("label")) }
          : {}),
        ...(fields.includes("description")
          ? { description: optionalText(value("description")) }
          : {}),
        ...(fields.includes("config")
          ? await earlierConfig(
              from,
              await settings(from),
              event.id,
              now,
              record(value("config")),
            )
          : {}),
        ...(fields.includes("requireReason")
          ? { requireReason: flag(value("requireReason")) }
          : {}),
        ...(fields.includes("required")
          ? { required: flag(value("required")) }
          : {}),
        ...(fields.includes("isUnique")
          ? { unique: flag(value("isUnique")) }
          : {}),
      });
      const change = await earlier(db, column);
      // Asked again once the change before this one has ended, of what it left.
      await updateColumn(db, actorId, table, change, SOURCE, async (tx) => {
        const now = await locateRevert(tx, kind, id);
        event.assertAsSeen(now.current);
        if (
          !now.column ||
          !sameDocument(await earlier(tx, now.column), change)
        ) {
          throw new AppError("revert_stale");
        }
        await checks.column(tx, table, change);
        return {};
      });
      return;
    }
    case "view": {
      const { author, table, view } = loaded;
      if (!author || !view || !table) throw new AppError("no_row");
      const { engine } = await loadEngine(db, table.id, () => true);
      await updateView(
        db,
        engine,
        author,
        view,
        {
          ...(fields.includes("name")
            ? { name: requiredText(value("name")) }
            : {}),
          ...(fields.includes("config")
            ? {
                config: (await settings()).view(
                  table.id,
                  normalizeViewConfig(value("config"), view.viewType),
                ),
              }
            : {}),
        },
        SOURCE,
      );
      return;
    }
    case "folder":
      await updateFolder(
        db,
        actorId,
        { folderId: id, name: requiredText(value("name")) },
        SOURCE,
      );
      return;
    case "dashboard":
      await updateDashboard(
        db,
        actorId,
        {
          dashboardId: id,
          ...(fields.includes("name")
            ? { name: requiredText(value("name")) }
            : {}),
          ...(fields.includes("description")
            ? { description: optionalText(value("description")) }
            : {}),
          ...(fields.includes("filters")
            ? {
                filters: earlierFilters(value("filters")),
                opened: storedFilters({ filters: loaded.current.filters }),
              }
            : {}),
        },
        SOURCE,
      );
      return;
    case "widget": {
      const kindName = fields.includes("kind")
        ? requiredText(value("kind"))
        : requiredText(loaded.current.kind);
      const config = fields.includes("config")
        ? record(value("config"))
        : record(loaded.current.config);
      const parsed = dashboardWidgetConfigSchema.safeParse({
        kind: kindName,
        config,
      });
      if (!parsed.success) throw new AppError("revert_unavailable");
      const dashboardId = requiredText(loaded.current.dashboardId);
      await upsertWidget(
        db,
        actorId,
        loaded.baseId,
        {
          dashboardId,
          widgetId: id,
          title: fields.includes("title")
            ? requiredText(value("title"))
            : requiredText(loaded.current.title),
          kind: parsed.data.kind,
          config: parsed.data.config,
          opened: {
            title: requiredText(loaded.current.title),
            kind: requiredText(loaded.current.kind),
            config: record(loaded.current.config),
          },
        },
        SOURCE,
      );
      return;
    }
    case "automation": {
      const table = loaded.table;
      if (!table) throw new AppError("no_row");
      const body = {
        automationId: id,
        name: fields.includes("name")
          ? requiredText(value("name"))
          : requiredText(loaded.current.name),
        // Put back as none, it is taken out: absent, it would stay.
        ...(fields.includes("description")
          ? { description: value("description") ?? "" }
          : {}),
        ...(fields.includes("enabled")
          ? { enabled: flag(value("enabled")) }
          : {}),
        trigger: fields.includes("trigger")
          ? value("trigger")
          : loaded.current.trigger,
        actions: fields.includes("actions")
          ? value("actions")
          : loaded.current.actions,
        opened: loaded.current.updatedAt,
      };
      const parsed = updateAutomationInputSchema.safeParse(body);
      if (!parsed.success) throw new AppError("revert_unavailable");
      if (
        fields.includes("actions") &&
        !restoreAddresses(
          parsed.data.actions,
          loaded.current.actions as AutomationAction[],
        )
      ) {
        throw new AppError("revert_unavailable");
      }
      const named = await (
        await settings()
      ).automation({
        tableId: table.id,
        trigger: parsed.data.trigger,
        actions: parsed.data.actions,
      });
      // What stays as it is names the options of now already.
      if (fields.includes("trigger")) parsed.data.trigger = named.trigger;
      if (fields.includes("actions")) parsed.data.actions = [...named.actions];
      await checks.automation(table, parsed.data);
      await saveAutomation(
        db,
        {
          id,
          tableId: table.id,
          createdBy: actorId,
          name: parsed.data.name,
          description: parsed.data.description,
          enabled: parsed.data.enabled,
          trigger: parsed.data.trigger,
          actions: parsed.data.actions,
          opened: parsed.data.opened,
          source: SOURCE,
        },
        key,
      );
      return;
    }
    case "webhook": {
      const target = fields.includes("target")
        ? requiredText(value("target"))
        : null;
      const events = fields.includes("events")
        ? stringList(value("events"))
        : undefined;
      const then = fields.includes("filter")
        ? storedFilter(value("filter"))
        : undefined;
      const filter =
        then && loaded.tableId
          ? (await settings()).rowFilter(loaded.tableId, then)
          : then;
      const watchColumns = fields.includes("watchColumns")
        ? stringListOrNull(value("watchColumns"))
        : undefined;
      if (!loaded.tableId) throw new AppError("no_row");
      await checks.webhook(loaded.tableId, {
        ...(filter ? { filter } : {}),
        ...(watchColumns ? { watchColumns } : {}),
      });
      await updateWebhook(db, key, actorId, id, {
        ...(fields.includes("name")
          ? { name: requiredText(value("name")) }
          : {}),
        ...(fields.includes("active") ? { active: flag(value("active")) } : {}),
        ...(events ? { events } : {}),
        ...(filter !== undefined ? { filter } : {}),
        ...(watchColumns !== undefined ? { watchColumns } : {}),
        ...(fields.includes("includeValues")
          ? { includeValues: flag(value("includeValues")) }
          : {}),
        ...(target !== null ? { target } : {}),
        source: SOURCE,
      });
      return;
    }
    default: {
      const exhaustive: never = kind;
      throw new AppError("revert_unavailable", exhaustive);
    }
  }
}

/** A webhook's filter as the trail kept it: none, or one that reads. */
function storedFilter(value: unknown): FilterGroup | null | undefined {
  if (value === null || value === undefined) return value;
  const parsed = filterGroupSchema.safeParse(value);
  if (!parsed.success) throw new AppError("revert_unavailable");
  return parsed.data;
}

function requiredText(value: unknown): string {
  if (typeof value === "string" && value.trim() !== "") return value;
  throw new AppError("revert_unavailable");
}

function optionalText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  throw new AppError("revert_unavailable");
}

/** The filters a dashboard had; refused where they no longer read. */
function earlierFilters(value: unknown): DashboardFilter[] {
  const read = dashboardFiltersSchema.safeParse(value);
  if (!read.success) throw new AppError("revert_unavailable");
  return read.data;
}

function flag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  throw new AppError("revert_unavailable");
}

function record(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function stringList(value: unknown): string[] {
  if (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string") &&
    value.length > 0
  ) {
    return value;
  }
  throw new AppError("revert_unavailable");
}

function stringListOrNull(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value;
  }
  throw new AppError("revert_unavailable");
}
