/**
 * Fills one base of the demo from what `uses.ts` says it shows, through
 * the functions the app itself calls: what a person reads in the demo went
 * through the same checks and left the same trail as their own work will.
 */
import {
  AppError,
  definitionOf,
  mentionMarkup,
  type Role,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { saveAutomation } from "../automations.js";
import { setTableAcl } from "../data/acl.js";
import { renewCalendarFeed } from "../data/calendar-feeds.js";
import { addComment, resolveComment } from "../data/comments.js";
import { insertComputed } from "../data/computed.js";
import { createDashboard, upsertWidget } from "../data/dashboards.js";
import { applyTemplate } from "../data/data-ops.js";
import { loadEngine } from "../data/engine.js";
import { createFolder, moveTableToFolder } from "../data/folders.js";
import { liveTable, liveView } from "../data/live.js";
import { grantMember, splitBaseRole } from "../data/members.js";
import { addRelation, setLinks } from "../data/relations.js";
import {
  deleteRows,
  insertRows,
  readPage,
  transitionRow,
  updateRows,
} from "../data/rows.js";
import { addColumn, insertBase, updateColumn } from "../data/schema-ops.js";
import { createBaseShare, createShare } from "../data/sharing.js";
import {
  listCircuitTemplates,
  saveTableCircuit,
} from "../data/status-circuits.js";
import { createView, updateView } from "../data/views.js";
import { DEMO_PEOPLE } from "./people.js";
import type { BaseUses, DemoIds, Person } from "./uses.js";

const SOURCE = "demo";

/** More rows than any table of the demo has. */
const EVERY_ROW = 200;

/** What each person is on every base that does not say otherwise. */
const ROLES: Readonly<Record<Person, Role>> = {
  owner: "owner",
  reader: "viewer",
  editor: "editor",
  commenter: "commenter",
  contributor: "viewer",
  approver: "viewer",
  validator: "validator",
};

const rolesIn = (uses: BaseUses): Readonly<Record<Person, Role>> => ({
  ...ROLES,
  ...uses.roles,
});

export type Holders = Readonly<Record<Person, string>>;

/** A base being filled: who fills it, and what its names stand for. */
interface Filling extends DemoIds {
  db: Database;
  owner: string;
  baseId: string;
  password: string;
}

const every = () => true;

async function tableRow(filling: Filling, name: string) {
  const row = await filling.db
    .selectFrom("dataTables")
    .selectAll()
    .where("id", "=", filling.table(name))
    .where(liveTable())
    .executeTakeFirst();
  if (!row) throw new AppError("unknown_table");
  return row;
}

/** What a write of rows is told of the table, and of who makes it. */
async function writing(
  filling: Filling,
  name: string,
  reason: string | null = null,
) {
  const { id, physicalName } = await tableRow(filling, name);
  return {
    userId: filling.owner,
    tableId: id,
    physicalName,
    baseId: filling.baseId,
    reason,
    source: SOURCE,
  };
}

/** A table's rows by what their first field holds, in its order. */
async function rowsOf(
  filling: Filling,
  name: string,
): Promise<Map<string, string>> {
  const { engine } = await loadEngine(filling.db, filling.table(name), every);
  const [first] = engine.table.columns;
  if (!first) throw new AppError("unknown_column");
  const page = await readPage(
    filling.db,
    engine,
    {
      sort: [{ column: first.name, direction: "asc" }],
      fields: [first.name],
      limit: EVERY_ROW,
      offset: 0,
      timeZone: "UTC",
    },
    { total: false },
  );
  return new Map(page.rows.map((row) => [String(row[first.name]), row.id]));
}

function rowNamed(rows: ReadonlyMap<string, string>, name: string): string {
  const id = rows.get(name);
  if (!id) throw new AppError("no_row", name);
  return id;
}

async function addFields(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner } = filling;
  for (const { table, field } of uses.fields ?? []) {
    await addColumn(db, owner, filling.table(table), field);
  }
  for (const { table, ...change } of uses.settings ?? []) {
    await updateColumn(db, owner, await tableRow(filling, table), change);
  }
}

async function linkRows(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner } = filling;
  for (const { table, to, links, ...relation } of uses.relations ?? []) {
    const { name } = await addRelation(db, owner, {
      ...relation,
      tableId: filling.table(table),
      targetTableId: filling.table(to),
      twoWay: true,
    });
    const { engine } = await loadEngine(db, filling.table(table), every);
    const column = engine.table.columns.find((item) => item.name === name);
    if (!column) throw new AppError("invalid_relation");
    const from = await rowsOf(filling, table);
    const targets = await rowsOf(filling, to);
    const context = await writing(filling, table);
    for (const [row, linked] of Object.entries(links)) {
      await setLinks(db, engine, {
        ...context,
        column,
        rowId: rowNamed(from, row),
        targetIds: linked.map((target) => rowNamed(targets, target)),
      });
    }
  }
}

async function writeCells(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner } = filling;
  for (const { table, rows } of uses.cells ?? []) {
    const { engine } = await loadEngine(db, filling.table(table), every);
    const ids = await rowsOf(filling, table);
    await updateRows(
      db,
      engine,
      await writing(filling, table),
      Object.entries(rows(filling)).map(([row, values]) => ({
        rowId: rowNamed(ids, row),
        values,
      })),
    );
  }
  for (const { table, ...computed } of uses.computed ?? []) {
    await insertComputed(
      db,
      owner,
      { ...computed, tableId: filling.table(table) },
      every,
    );
  }
}

/** A correction is made before its row is locked, with its reason. */
async function correct(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner } = filling;
  if (!uses.correction) return;
  const { table, row, values, reason, comment } = uses.correction;
  const { engine } = await loadEngine(db, filling.table(table), every);
  const rowId = rowNamed(await rowsOf(filling, table), row);
  await updateRows(db, engine, await writing(filling, table, reason), [
    { rowId, values },
  ]);
  await addComment(db, {
    tableId: filling.table(table),
    rowId,
    authorId: owner,
    body: comment,
  });
}

async function walkCircuits(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner } = filling;
  const roles = rolesIn(uses);
  for (const circuit of uses.circuits ?? []) {
    const { table: name, shipped, validates = [], steps } = circuit;
    const table = await tableRow(filling, name);
    const template = (await listCircuitTemplates(db)).find(
      ({ key }) => key === shipped,
    );
    if (!template) throw new AppError("invalid_status");
    const definition = definitionOf(template);
    await saveTableCircuit(db, {
      userId: owner,
      tableId: table.id,
      circuit: {
        ...definition,
        steps: definition.steps.map((step) =>
          validates.includes(step.key)
            ? { ...step, roles: [...step.roles, "validator"] }
            : step,
        ),
      },
      physicalName: table.physicalName,
      storage: "native",
      keyed: true,
    });
    const rows = [...(await rowsOf(filling, name))];
    for (const [index, [row, rowId]] of rows.entries()) {
      for (const { key, by = "owner", meaning } of steps(row, index)) {
        await transitionRow(db, {
          userId: filling.person(by),
          role: roles[by],
          table,
          rowId,
          transitionKey: key,
          ...(meaning === undefined ? {} : { meaning }),
          // Made up with its base: nobody is asked for theirs.
          proved: definition.steps.find((step) => step.key === key)?.signature,
          source: SOURCE,
        });
      }
    }
  }
}

async function throwAway(filling: Filling, uses: BaseUses): Promise<void> {
  if (!uses.trashed) return;
  const { table, values, reason } = uses.trashed;
  const { db } = filling;
  const { engine } = await loadEngine(db, filling.table(table), every);
  const rowIds = await insertRows(db, engine, await writing(filling, table), [
    values,
  ]);
  await deleteRows(db, await writing(filling, table, reason), rowIds);
}

async function drawViews(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner } = filling;
  for (const { table, name, type, config, of } of uses.views ?? []) {
    const tableId = filling.table(table);
    const { engine } = await loadEngine(db, tableId, every);
    await createView(db, engine, owner, {
      tableId,
      name,
      viewType: type,
      config,
      ownerId: of ? filling.person(of) : null,
    });
  }
  for (const { table, view, patch, locked } of uses.viewSettings ?? []) {
    const tableId = filling.table(table);
    const { engine } = await loadEngine(db, tableId, every);
    const row = await db
      .selectFrom("views")
      .selectAll()
      .where("tableId", "=", tableId)
      .where("name", "=", view)
      .where(liveView())
      .executeTakeFirst();
    if (!row) throw new AppError("unknown_view", view);
    await updateView(
      db,
      engine,
      {
        userId: owner,
        hidden: new Set(),
        publishes: true,
        completes: () => true,
        takesOut: () => true,
        mayOffer: () => Promise.resolve(true),
        managesMembers: true,
      },
      row,
      { patch, ...(locked === undefined ? {} : { locked }) },
      SOURCE,
    );
  }
}

async function giveRoles(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner, baseId } = filling;
  for (const [who, role] of Object.entries(rolesIn(uses))) {
    if (who === "owner") continue;
    const { email } = DEMO_PEOPLE[who as Person];
    await grantMember(db, owner, { baseId, email, role });
  }
}

async function ruleReader(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner, baseId } = filling;
  const userId = filling.person("reader");
  // A rule narrows a role on a table, not one on the whole base.
  if (uses.readerRules) await splitBaseRole(db, owner, { baseId, userId });
  for (const { table, hidden, rows } of uses.readerRules ?? []) {
    const tableId = filling.table(table);
    const { engine } = await loadEngine(db, tableId, every);
    await setTableAcl(db, owner, {
      userId,
      tableId,
      rowFilter: rows ?? null,
      // A field a rule does not name is hidden too.
      columns: engine.table.columns.map(({ name }) => ({
        column: name,
        access: name === hidden ? "hide" : "read",
      })),
    });
  }
}

async function discuss(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner } = filling;
  for (const { table, row, field, thread, resolved } of uses.comments ?? []) {
    const rowId = rowNamed(await rowsOf(filling, table), row);
    const { engine } = await loadEngine(db, filling.table(table), every);
    const about = engine.table.columns.find((column) => column.name === field);
    let first: string | undefined;
    for (const { by, to, says } of thread) {
      const mention = to
        ? `${mentionMarkup(DEMO_PEOPLE[to].displayName, filling.person(to))} `
        : "";
      const { id } = await addComment(db, {
        tableId: filling.table(table),
        rowId,
        authorId: filling.person(by),
        body: mention + says,
        ...(first ? { parentId: first } : { columnId: about?.id }),
      });
      first ??= id;
    }
    if (first && resolved) {
      await resolveComment(db, {
        commentId: first,
        userId: owner,
        resolved: true,
      });
    }
  }
}

async function buildDashboards(
  filling: Filling,
  uses: BaseUses,
): Promise<void> {
  const { db, owner, baseId } = filling;
  for (const { widgets, ...dashboard } of uses.dashboards ?? []) {
    const { id } = await createDashboard(db, owner, { ...dashboard, baseId });
    for (const { title, kind, table, view, size, config } of widgets) {
      await upsertWidget(db, owner, baseId, {
        dashboardId: id,
        title,
        kind,
        w: size[0],
        h: size[1],
        config: {
          ...config,
          tableId: filling.table(table),
          ...(view ? { viewId: filling.view(table, view) } : {}),
        },
      });
    }
  }
}

async function automate(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner } = filling;
  for (const { table, ...automation } of uses.automations?.(filling) ?? []) {
    const { id } = await saveAutomation(db, {
      ...automation,
      tableId: filling.table(table),
      createdBy: owner,
      enabled: true,
      source: SOURCE,
    });
    if (automation.trigger.type !== "button") continue;
    // A button and its automation name each other.
    const { column } = automation.trigger;
    const label = uses.fields?.find(
      ({ table: of, field }) => of === table && field.name === column,
    )?.field.label;
    await updateColumn(db, owner, await tableRow(filling, table), {
      name: column,
      config: {
        button: {
          label: label ?? column,
          action: "run_automation",
          automationId: id,
        },
      },
    });
  }
}

async function share(filling: Filling, uses: BaseUses): Promise<void> {
  const { db, owner, baseId } = filling;
  for (const { view, password, days, copy, embed } of uses.links ?? []) {
    const link = {
      createdBy: owner,
      ...(password ? { password: filling.password } : {}),
      ...(days === undefined ? {} : { days }),
    };
    if (view) {
      await createShare(db, {
        ...link,
        viewId: filling.view(...view),
        allowCopy: copy ?? false,
        ...(embed ? { embedOrigins: embed } : {}),
      });
    } else {
      await createBaseShare(db, { ...link, baseId });
    }
  }
  for (const feed of uses.feeds ?? []) {
    await renewCalendarFeed(db, owner, filling.view(...feed));
  }
}

/** The base's tables and people, by name; its views once they are drawn. */
function named(
  tables: ReadonlyMap<string, string>,
  holders: Holders,
  views: ReadonlyMap<string, string>,
): DemoIds {
  const table = (name: string) => {
    const id = tables.get(name);
    if (!id) throw new AppError("unknown_table", name);
    return id;
  };
  return {
    table,
    view: (of, name) => {
      const id = views.get(`${table(of)} ${name}`);
      if (!id) throw new AppError("unknown_view", name);
      return id;
    },
    person: (who) => holders[who],
  };
}

export async function fillBase(
  db: Database,
  holders: Holders,
  workspaceId: string,
  uses: BaseUses,
  password: string,
): Promise<void> {
  const { owner } = holders;
  const { template, folder } = uses;
  const { id: baseId } = await insertBase(db, owner, {
    name: template.name,
    description: template.description,
    workspaceId,
  });
  const tableIds = await applyTemplate(db, owner, baseId, template);
  const tables = new Map(
    template.tables.map(({ name }, index) => [name, tableIds[index] ?? ""]),
  );
  const views = new Map<string, string>();
  const filling: Filling = {
    ...named(tables, holders, views),
    db,
    owner,
    baseId,
    password,
  };

  await giveRoles(filling, uses);
  // What a row holds comes before its circuit: a step of it may lock it.
  await addFields(filling, uses);
  await linkRows(filling, uses);
  await writeCells(filling, uses);
  await correct(filling, uses);
  await walkCircuits(filling, uses);
  await throwAway(filling, uses);

  await drawViews(filling, uses);
  for (const { id, tableId, name } of await db
    .selectFrom("views")
    .select(["id", "tableId", "name"])
    .where("tableId", "in", tableIds)
    .where(liveView())
    .execute()) {
    views.set(`${tableId} ${name}`, id);
  }
  const { id: folderId } = await createFolder(db, owner, {
    baseId,
    name: folder.name,
  });
  for (const name of folder.tables) {
    await moveTableToFolder(db, owner, {
      tableId: filling.table(name),
      folderId,
    });
  }

  await ruleReader(filling, uses);
  await discuss(filling, uses);
  await buildDashboards(filling, uses);
  await automate(filling, uses);
  await share(filling, uses);
}
