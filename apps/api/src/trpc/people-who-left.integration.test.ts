/**
 * Someone the rows of a base name who has no role on it any more, through
 * the real procedures on a migrated database: named wherever the rows are
 * read, never to a reader who does not read the field, kept in the cells
 * that name them, and taken into no other.
 */
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { withAudit } from "../data/audit-context.js";
import { bindRole, revokeMember } from "../data/members.js";
import { exportTable } from "../data-transfer.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

describe("people who left a base", () => {
  let world: BaseWorld;
  let tasks = "";
  let dashboardId = "";
  /** The row Vera made, which names her and Olive. */
  let dig = "";
  /** A row that names Olive alone. */
  let fill = "";
  let vera = { id: "", displayName: "Vera Viewer" };
  let olive = { id: "", displayName: "Olive Owner" };

  const byName = (people: ReadonlyArray<{ displayName: string }>) =>
    [...people].sort((a, b) => a.displayName.localeCompare(b.displayName));
  const widget = async (kind: "chart" | "pivot", config: object) => {
    const call = world.owner.call();
    const { id } = await call.dashboards.upsertWidget({
      dashboardId,
      title: "Who",
      kind,
      config: { tableId: tasks, ...config },
    });
    return call.dashboards.widgetData({ dashboardId, widgetId: id });
  };
  const write = (rowId: string, lead: string[]) =>
    errorCode(
      world.owner.call().rows.updateMany({
        tableId: tasks,
        updates: [{ rowId, values: { lead } }],
      }),
    );
  const leadsOf = async (rowId: string) => {
    const { rows } = await world.owner
      .call()
      .rows.get({ tableId: tasks, rowIds: [rowId] });
    return rows[0]?.lead;
  };

  beforeAll(async () => {
    world = await baseWorld("people_who_left", "Works");
    const { db, owner, ownerId, viewer, viewerId, baseId } = world;
    vera = { ...vera, id: viewerId };
    olive = { ...olive, id: ownerId };
    const call = owner.call();
    tasks = (
      await call.catalog.createTable({
        baseId,
        name: "Tasks",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          {
            name: "lead",
            label: "Lead",
            fieldType: "user",
            config: { multiple: true },
          },
          { name: "maker", label: "Maker", fieldType: "created_by" },
        ],
      })
    ).id;
    await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
      bindRole(tx, viewerId, "editor", baseId),
    );
    dig = (
      await viewer.call().rows.insert({
        tableId: tasks,
        values: { title: "Dig", lead: [viewerId, ownerId] },
      })
    ).id;
    fill = (
      await call.rows.insert({
        tableId: tasks,
        values: { title: "Fill", lead: [ownerId] },
      })
    ).id;
    dashboardId = (await call.dashboards.create({ baseId, name: "Who" })).id;
    await revokeMember(db, ownerId, { baseId, userId: viewerId });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("names them beside the rows that name them, and not among the base's people", async () => {
    const call = world.owner.call();
    const { users } = await call.catalog.collaborators({
      baseId: world.baseId,
    });
    expect(users).toEqual([olive]);
    const read = await call.rows.read({ tableId: tasks, limit: 10 });
    expect(byName(read.named)).toEqual([olive, vera]);
    const one = await call.rows.get({ tableId: tasks, rowIds: [fill] });
    expect(one.named).toEqual([olive]);
    const printed = await call.rows.print({ tableId: tasks });
    expect(byName(printed.named)).toEqual([olive, vera]);
  });

  it("names whom a group is of before any of its rows is read", async () => {
    const read = await world.owner.call().rows.read({
      tableId: tasks,
      limit: 1,
      groupBy: [{ column: "maker", direction: "asc" }],
      filter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is_not_empty" }],
      },
      sort: [{ column: "title", direction: "desc" }],
    });
    expect(read.groups).toHaveLength(2);
    expect(byName(read.named)).toEqual([olive, vera]);
  });

  it("names them in a chart, a pivot table and an export, in the order of the names", async () => {
    const { db, ownerId } = world;
    expect(
      await widget("chart", {
        chartType: "bar",
        groupBy: "maker",
        seriesBy: "maker",
      }),
    ).toMatchObject({
      categories: [olive.id, vera.id],
      named: [olive, vera].sort((a, b) => a.id.localeCompare(b.id)),
    });
    expect(await widget("pivot", { rowsBy: "maker" })).toMatchObject({
      rows: [olive.id, vera.id],
    });
    // No group of people: nobody is named.
    expect(
      await widget("chart", { chartType: "bar", groupBy: "title" }),
    ).toMatchObject({ named: [] });
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tasks)
      .executeTakeFirstOrThrow();
    const path = join(
      await mkdtemp(join(tmpdir(), "tableurdb-left-")),
      "tasks.csv",
    );
    await exportTable(
      { db },
      { userId: ownerId, bindings: await loadBindings(db, ownerId) },
      table,
      { format: "csv", settings: {} },
      { path, maxRows: 100 },
    );
    expect((await readFile(path, "utf8")).split(/\r?\n/).slice(1, 3)).toEqual([
      'Dig,"Vera Viewer, Olive Owner",Vera Viewer',
      "Fill,Olive Owner,Olive Owner",
    ]);
  });

  it("names nobody through a field its reader does not read", async () => {
    const { db, owner, ownerId, viewer, viewerId, baseId } = world;
    const { id: tableId } = await owner.call().catalog.createTable({
      baseId,
      name: "Reviews",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "judge", label: "Judge", fieldType: "user" },
      ],
    });
    await owner
      .call()
      .rows.insert({ tableId, values: { title: "First", judge: [ownerId] } });
    const role = await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: viewerId,
          role: "viewer",
          scope: "table",
          scopeId: tableId,
          fieldAccess: { title: "read" },
        })
        .returning("id")
        .executeTakeFirstOrThrow(),
    );
    const { rows, named } = await viewer
      .call()
      .rows.read({ tableId, limit: 10 });
    expect(rows).toMatchObject([{ title: "First" }]);
    expect(named).toEqual([]);
    await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
      tx.deleteFrom("attributions").where("id", "=", role.id).execute(),
    );
  });

  it("keeps them in a cell that names them, and takes them into no other", async () => {
    // Written beside whoever is there already, then taken out for good.
    expect(await write(dig, [vera.id])).toBe("ok");
    expect(await write(dig, [vera.id, olive.id])).toBe("ok");
    expect(await leadsOf(dig)).toEqual([vera.id, olive.id]);
    expect(await write(fill, [olive.id, vera.id])).toBe("invalid_cell");
    expect(await leadsOf(fill)).toEqual([olive.id]);
    expect(await write(dig, [olive.id])).toBe("ok");
    expect(await write(dig, [olive.id, vera.id])).toBe("invalid_cell");
    expect(await leadsOf(dig)).toEqual([olive.id]);
    expect(
      await errorCode(
        world.owner.call().rows.insert({
          tableId: tasks,
          values: { title: "New", lead: [vera.id] },
        }),
      ),
    ).toBe("invalid_cell");
  });
});
