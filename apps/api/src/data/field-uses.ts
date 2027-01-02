import {
  dashboardFiltersSchema,
  effectiveTableRole,
  forgetFieldInAutomation,
  forgetFieldInDashboard,
  forgetFieldInWidget,
  forgetInText,
  roleFor,
  roleGrants,
  viewAllowance,
  viewConfigColumns,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { readsWhole, type SavedParts } from "../automations.js";
import { fieldsNamedTo, type Reader } from "./acl.js";
import type { AuditTx } from "./audit-context.js";
import { dashboardsReadable } from "./dashboards.js";
import { columnConfig, type ColumnRow, type TableRow } from "./engine.js";
import { liveDashboard } from "./live.js";
import { loadBaseRows, rewriteSettings } from "./schema-ops.js";
import { goingWith } from "./trash.js";

type Named = { id: string; name: string };
type NamedField = { tableId: string; name: string; label: string };
/** A state or a step of a circuit, whose shipped names are translated. */
type Word = { key: string; label: string };

/** What uses a field, as far as whoever deletes it may be told. */
export type FieldUses = {
  /** The fields that read it: it is not deleted while one does. */
  blocking: NamedField[];
  /** Those of them its reader may not be told the name of. */
  blockingElsewhere: number;
  /** The views that filter, arrange or draw their rows by it, and the forms that ask it. */
  views: Named[];
  /** The automations that name it: they wait for it, and do nothing meanwhile. */
  automations: Named[];
  /** The dashboards one of whose widgets or filters reads it. */
  dashboards: Named[];
  /** The fields that choose the rows they offer or count by it. */
  choosing: NamedField[];
  /** The buttons whose condition names it: they act on no row without it. */
  buttons: NamedField[];
  /** The buttons whose address it fills. */
  addresses: NamedField[];
  /** The steps of the circuit that ask for its value: they go without. */
  steps: Word[];
  /** The states in which it may be changed though the row is closed. */
  states: Word[];
  /** The row templates that fill it in. */
  templates: Named[];
  /** The webhooks that choose or watch by it. */
  webhooks: number;
  /** The access rules that keep rows by it: those they limit read none without it. */
  rules: number;
  /** Those of them, webhooks and rules aside, they are not told the name of. */
  elsewhere: number;
};

/**
 * What uses a field, and the other side of its link that goes with it:
 * what keeps it from being deleted, and what stops or changes once it is.
 * Read by the walk that marks a field deleted for good (`rewriteSettings`),
 * so that whatever stores a field's name is found by both.
 */
export async function fieldUses(
  db: Database,
  table: TableRow,
  name: string,
  reader: Reader,
): Promise<FieldUses> {
  const rows = await loadBaseRows(db, table.baseId);
  const { column, inverse, blocking } = goingWith(rows, table.id, name);
  // A view opens for them as their list of views says it (`listBaseViews`).
  const opens = (view: { id: string; tableId: string; own: boolean }) => {
    const { bindings } = reader;
    const role = effectiveTableRole(bindings, view.tableId, table.baseId);
    if (!roleGrants(role, "rows.read")) return false;
    const allowed = viewAllowance(bindings, view.tableId, table.baseId);
    return view.own || allowed === null || allowed.includes(view.id);
  };
  // A circuit is read with its table's rows; templates, by whoever is not
  // limited to some of its views (`catalog.getCircuit`, `.rowTemplates`).
  const reads = (tableId: string) => {
    const { bindings } = reader;
    const role = effectiveTableRole(bindings, tableId, table.baseId);
    const rows = roleGrants(role, "rows.read");
    const whole = viewAllowance(bindings, tableId, table.baseId) === null;
    return { rows, templates: rows && whole };
  };
  const steps: Word[] = [];
  const states: Word[] = [];
  const templates: Named[] = [];
  const addressed = new Set<ColumnRow>();
  let untold = 0;
  const views = new Map<string, Named & { told: boolean }>();
  const automations = new Map<string, Named & { parts: SavedParts }>();
  const dashboards = new Map<string, Named>();
  const kept = {
    webhook: new Set<string>(),
    field: new Set<string>(),
    rule: new Set<string>(),
  };
  await db
    .transaction()
    .setAccessMode("read only")
    .execute(async (tx) => {
      for (const gone of inverse ? [column, inverse] : [column]) {
        await rewriteSettings(tx, gone.tableId, gone.name, {
          view: (config, view) => {
            // Someone else's own view is theirs to know of.
            const own = view.ownerId === reader.userId;
            const shown =
              view.deletedAt === null && (view.ownerId === null || own);
            if (shown && viewConfigColumns(config).includes(gone.name)) {
              const { id, name: called } = view;
              const told = opens({ id, tableId: gone.tableId, own });
              views.set(id, { id, name: called, told });
            }
            return config;
          },
          filter: (filter, keeper) => {
            kept[keeper.kind].add(keeper.id);
            return filter;
          },
          automation: (parts, automation) => {
            if (forgetFieldInAutomation(parts, gone.tableId, gone.name)) {
              const { id, name: called, createdBy: savedBy } = automation;
              const saved = { ...parts, savedBy };
              automations.set(id, { id, name: called, parts: saved });
            }
            return null;
          },
        });
        for (const id of await watching(tx, gone)) kept.webhook.add(id);
        for (const board of await drawing(tx, table.baseId, gone)) {
          dashboards.set(board.id, board);
        }
        for (const item of rows.columns) {
          const url =
            item.tableId === gone.tableId && columnConfig(item).button?.url;
          if (url && forgetInText(url, gone.name) !== url) addressed.add(item);
        }
        const may = reads(gone.tableId);
        const circuit = await naming(tx, gone);
        const filled = await filling(tx, gone);
        if (may.rows) {
          steps.push(...circuit.steps);
          states.push(...circuit.states);
        } else untold += circuit.steps.length + circuit.states.length;
        if (may.templates) templates.push(...filled);
        else untold += filled.length;
      }
    });

  const listed = [...automations.values()];
  const whole = await readsWhole(
    db,
    reader.userId,
    listed.map(({ parts }) => parts),
  );
  const manages = listed.filter(
    ({ parts }) =>
      roleGrants(
        effectiveTableRole(reader.bindings, parts.tableId, table.baseId),
        "automations.manage",
      ) && whole(parts),
  );
  const open = roleFor(reader.bindings, "base", table.baseId)
    ? new Set(dashboards.keys())
    : await dashboardsReadable(db, reader.bindings, table.baseId, [
        ...dashboards.keys(),
      ]);
  const opened = [...dashboards.values()].filter(({ id }) => open.has(id));
  const keeping = rows.columns.filter((item) => kept.field.has(item.id));
  const acting = keeping.filter((item) => item.fieldType === "button");
  const choosing = keeping.filter((item) => item.fieldType !== "button");
  const using = [...new Set([...keeping, ...addressed])];
  const named = await fieldsNamedTo(
    db,
    reader,
    table.baseId,
    [...blocking, ...using].map((item) => item.tableId),
  );
  const told = (columns: readonly ColumnRow[]): NamedField[] =>
    columns.filter(named).map(({ tableId, name: field, label }) => ({
      tableId,
      name: field,
      label,
    }));
  const fields = {
    blocking: told(blocking),
    choosing: told(choosing),
    buttons: told(acting),
    addresses: told([...addressed]),
  };
  const opening = [...views.values()].filter((view) => view.told);
  return {
    ...fields,
    blockingElsewhere: blocking.length - fields.blocking.length,
    views: opening.map(({ id, name: called }) => ({ id, name: called })),
    automations: manages.map(({ id, name: called }) => ({ id, name: called })),
    dashboards: opened,
    steps,
    states,
    templates,
    webhooks: kept.webhook.size,
    rules: kept.rule.size,
    elsewhere:
      untold +
      using.filter((item) => !named(item)).length +
      (views.size - opening.length) +
      (listed.length - manages.length) +
      (dashboards.size - opened.length),
  };
}

/** The webhooks that wait for a change of the field. */
async function watching(
  tx: AuditTx,
  field: { tableId: string; name: string },
): Promise<string[]> {
  const hooks = await tx
    .selectFrom("webhooks")
    .select(["id", "watchColumns"])
    .where("tableId", "=", field.tableId)
    .where("watchColumns", "is not", null)
    .execute();
  return hooks
    .filter((hook) => hook.watchColumns?.includes(field.name))
    .map((hook) => hook.id);
}

/** The steps of the table's circuit that ask for the field, the states that keep it open. */
async function naming(
  tx: AuditTx,
  field: { tableId: string; name: string },
): Promise<{ steps: Word[]; states: Word[] }> {
  const steps = await tx
    .selectFrom("statusTransitions as s")
    .innerJoin("statusCircuits as c", "c.id", "s.circuitId")
    .select(["s.key", "s.label", "s.requireFields"])
    .where("c.tableId", "=", field.tableId)
    .orderBy("s.position", "asc")
    .execute();
  const states = await tx
    .selectFrom("statusStates as s")
    .innerJoin("statusCircuits as c", "c.id", "s.circuitId")
    .select(["s.key", "s.label", "s.writableFields"])
    .where("c.tableId", "=", field.tableId)
    .orderBy("s.position", "asc")
    .execute();
  const word = ({ key, label }: Word): Word => ({ key, label });
  return {
    steps: steps
      .filter((step) => step.requireFields.includes(field.name))
      .map(word),
    states: states
      .filter((state) => state.writableFields?.includes(field.name))
      .map(word),
  };
}

/** The table's row templates that fill the field in, by name. */
function filling(
  tx: AuditTx,
  field: { tableId: string; name: string },
): Promise<Named[]> {
  return tx
    .selectFrom("rowTemplates")
    .select(["id", "name"])
    .where("tableId", "=", field.tableId)
    .where(sql<boolean>`field_values ? ${field.name}`)
    .orderBy("name")
    .execute();
}

/** The base's dashboards one of whose widgets or filters names the field. */
async function drawing(
  tx: AuditTx,
  baseId: string,
  field: { tableId: string; name: string },
): Promise<Named[]> {
  const boards = await tx
    .selectFrom("dashboards")
    .select(["id", "name", "filters"])
    .where("baseId", "=", baseId)
    .where(liveDashboard())
    .orderBy("position", "asc")
    .orderBy("id", "asc")
    .execute();
  if (boards.length === 0) return [];
  const widgets = await tx
    .selectFrom("dashboardWidgets")
    .select(["dashboardId", "config"])
    .where(
      "dashboardId",
      "in",
      boards.map((board) => board.id),
    )
    .execute();
  const drawn = new Set(
    widgets
      .filter(({ config }) =>
        forgetFieldInWidget(config, field.tableId, field.name),
      )
      .map((widget) => widget.dashboardId),
  );
  return boards
    .filter((board) => {
      if (drawn.has(board.id)) return true;
      const filters = dashboardFiltersSchema.safeParse(board.filters);
      return (
        filters.success &&
        forgetFieldInDashboard(filters.data, field.tableId, field.name) !== null
      );
    })
    .map(({ id, name }) => ({ id, name }));
}
