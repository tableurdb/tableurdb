/**
 * The filters a whole dashboard shares (ADR 0253), through the real router
 * on a migrated database: what a choice keeps of each widget, whom a filter
 * is told to, and what becomes of one whose field goes.
 */
import { REMOVED_FIELD } from "@tableurdb/core";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { freeFormerNames } from "../data/former-fields.test-helpers.js";
import { purgeColumn } from "../data/schema-ops.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

describe("the filters of a dashboard", () => {
  let world: BaseWorld;
  const ids = { tasks: "", orders: "", board: "" };

  const call = () => world.owner.call();
  const table = async (name: string, status: string) => {
    const { id } = await call().catalog.createTable({
      baseId: world.baseId,
      name,
      columns: [
        { name: "team", label: "Team", fieldType: "text" },
        { name: "amount", label: "Amount", fieldType: "number" },
        { name: status, label: "State", fieldType: "text" },
      ],
    });
    await call().rows.insertMany({
      tableId: id,
      rows: [
        { team: "north", amount: 1, [status]: "open" },
        { team: "north", amount: 2, [status]: "closed" },
        { team: "south", amount: 4, [status]: "open" },
      ],
    });
    return id;
  };
  const metric = async (tableId: string, config: object = {}) =>
    (
      await call().dashboards.upsertWidget({
        dashboardId: ids.board,
        title: "Total",
        kind: "metric",
        config: { tableId, column: "amount", fn: "sum", ...config },
      })
    ).id;
  const purge = async (tableId: string, name: string) => {
    await call().catalog.deleteColumn({ tableId, name });
    const field = await world.db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", name)
      .executeTakeFirstOrThrow();
    await purgeColumn(world.db, world.ownerId, field.id);
    // What named it is asked to take up nothing by itself.
    await freeFormerNames(world.db);
  };
  const share = (
    id: string,
    label: string,
    fields: Array<{ tableId: string; column: string }>,
  ) => ({ id, label, fields });
  const keep = (filters: Array<ReturnType<typeof share>>) =>
    call().dashboards.update({ dashboardId: ids.board, filters });
  const told = async (who = world.owner) =>
    (await who.call().dashboards.get({ dashboardId: ids.board })).dashboard
      .filters;
  const north = {
    conjunction: "and" as const,
    conditions: [
      { column: "team", op: "is_any_of" as const, value: ["north"] },
    ],
  };

  beforeAll(async () => {
    world = await baseWorld("dashboard_filters", "Shop");
    ids.tasks = await table("Tasks", "state");
    ids.orders = await table("Orders", "step");
    ids.board = (
      await call().dashboards.create({ baseId: world.baseId, name: "Week" })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("keeps the rows chosen in a figure, a chart and a pivot table, within their view", async () => {
    const { id: viewId } = await call().catalog.createView({
      tableId: ids.tasks,
      name: "Open",
      viewType: "grid",
      config: {
        filter: {
          conjunction: "and",
          conditions: [{ column: "state", op: "is", value: "open" }],
        },
      },
    });
    const read = (widgetId: string, filter?: typeof north) =>
      call().dashboards.widgetData({
        dashboardId: ids.board,
        widgetId,
        timeZone: "UTC",
        ...(filter ? { filter } : {}),
      });
    const whole = await metric(ids.tasks);
    expect(await read(whole)).toMatchObject({ value: "7" });
    expect(await read(whole, north)).toMatchObject({ value: "3" });
    const open = await metric(ids.tasks, { viewId });
    expect(await read(open)).toMatchObject({ value: "5" });
    expect(await read(open, north)).toMatchObject({ value: "1" });
    const chart = await call().dashboards.upsertWidget({
      dashboardId: ids.board,
      title: "By state",
      kind: "chart",
      config: {
        tableId: ids.tasks,
        groupBy: "state",
        column: "amount",
        fn: "sum",
      },
    });
    expect(await read(chart.id, north)).toMatchObject({
      categories: ["closed", "open"],
      series: [{ values: [2, 1] }],
    });
    const pivot = await call().dashboards.upsertWidget({
      dashboardId: ids.board,
      title: "By team",
      kind: "pivot",
      config: { tableId: ids.tasks, rowsBy: "team", fn: "count_all" },
    });
    const { rows } = (await read(pivot.id, north)) as { rows: unknown[] };
    expect(rows).toHaveLength(1);
  });

  it("refuses a field its table does not have, or a table of another base", async () => {
    const other = await call().catalog.createBase({ name: "Elsewhere" });
    const away = await call().catalog.createTable({
      baseId: other.id,
      name: "Away",
      columns: [{ name: "team", label: "Team", fieldType: "text" }],
    });
    for (const place of [
      { tableId: ids.tasks, column: "colour" },
      { tableId: away.id, column: "team" },
    ]) {
      expect(await errorCode(keep([share("team", "Team", [place])]))).toBe(
        "unknown_column",
      );
    }
    expect(await told()).toEqual([]);
  });

  it("is changed by whoever arranges the dashboard, and by them alone", async () => {
    const filters = [
      share("team", "Team", [{ tableId: ids.tasks, column: "team" }]),
    ];
    expect(
      await errorCode(
        world.viewer
          .call()
          .dashboards.update({ dashboardId: ids.board, filters }),
      ),
    ).toBe("access_denied");
    await keep(filters);
    expect(await told(world.viewer)).toEqual(filters);
  });

  it("says nothing of a field hidden from its reader, nor answers one asked", async () => {
    const both = [
      share("team", "Team", [
        { tableId: ids.tasks, column: "team" },
        { tableId: ids.orders, column: "team" },
      ]),
      share("step", "Step", [{ tableId: ids.orders, column: "step" }]),
    ];
    await keep(both);
    // Reached through two tables of the base, with a rule on one.
    await withAudit(
      world.db,
      { userId: world.ownerId, source: "web" },
      async (tx) => {
        await tx
          .deleteFrom("attributions")
          .where("userId", "=", world.viewerId)
          .execute();
        await tx
          .insertInto("attributions")
          .values(
            [ids.tasks, ids.orders].map((scopeId) => ({
              userId: world.viewerId,
              role: "viewer" as const,
              scope: "table" as const,
              scopeId,
            })),
          )
          .execute();
      },
    );
    await call().catalog.setTableAcl({
      tableId: ids.orders,
      userId: world.viewerId,
      rowFilter: null,
      columns: [
        { column: "team", access: "hide" },
        { column: "step", access: "hide" },
        { column: "amount", access: "read" },
      ],
    });
    expect(await told(world.viewer)).toEqual([
      share("team", "Team", [{ tableId: ids.tasks, column: "team" }]),
    ]);
    const widgetId = await metric(ids.orders);
    // Asked by hand all the same, the field reads empty: no guess is told
    // from another, and none finds a row.
    const guess = (who: typeof world.owner, team: string) =>
      who.call().dashboards.widgetData({
        dashboardId: ids.board,
        widgetId,
        filter: {
          conjunction: "and",
          conditions: [{ column: "team", op: "is_any_of", value: [team] }],
        },
      });
    expect(await guess(world.owner, "north")).toMatchObject({ value: "3" });
    for (const team of ["north", "south", "nowhere"]) {
      expect(await guess(world.viewer, team)).toMatchObject({ value: null });
    }
    // Nor of a table that is not theirs.
    const third = await table("Payroll", "grade");
    const pay = share("grade", "Grade", [{ tableId: third, column: "grade" }]);
    await keep([...both, pay]);
    expect(await told(world.viewer)).toHaveLength(1);
    expect(await told()).toHaveLength(3);
  });

  it("is put back as it was from an earlier version", async () => {
    const before = [
      share("team", "Team", [{ tableId: ids.tasks, column: "team" }]),
    ];
    await keep(before);
    await keep([]);
    const { events } = await call().catalog.earlier({
      kind: "dashboard",
      id: ids.board,
    });
    const event = events.find((item) =>
      item.changes.some((change) => change.field === "filters"),
    );
    await call().catalog.revert({
      kind: "dashboard",
      id: ids.board,
      eventId: event?.id ?? "",
      field: "filters",
      seen: { name: "Week", description: null, filters: [] },
    });
    expect(await told()).toEqual(before);
  });

  it("leaves a field deleted for good to no field made later under its name", async () => {
    const widgetId = await metric(ids.tasks, {
      column: "state",
      fn: "count_filled",
    });
    await keep([
      share("team", "Team", [{ tableId: ids.tasks, column: "team" }]),
      share("state", "State", [
        { tableId: ids.tasks, column: "state" },
        { tableId: ids.orders, column: "step" },
      ]),
    ]);
    await purge(ids.tasks, "state");
    const readings = async () => ({
      filters: await told(),
      widget: await errorCode(
        call().dashboards.widgetData({ dashboardId: ids.board, widgetId }),
      ),
    });
    const gone = {
      filters: [
        share("team", "Team", [{ tableId: ids.tasks, column: "team" }]),
        share("state", "State", [
          { tableId: ids.tasks, column: REMOVED_FIELD },
          { tableId: ids.orders, column: "step" },
        ]),
      ],
      widget: "unknown_column",
    };
    expect(await readings()).toEqual(gone);
    const made = await call().catalog.addColumn({
      tableId: ids.tasks,
      label: "State",
      fieldType: "text",
    });
    expect(made.name).toBe("state");
    expect(await readings()).toEqual(gone);
    // Kept as it is, a dashboard with a field gone can still be arranged.
    await keep(gone.filters.reverse());
  });

  it("keeps the filters saved while a field they name is deleted for good", async () => {
    const returns = await table("Returns", "reason");
    const team = share("team", "Team", [{ tableId: returns, column: "team" }]);
    const reason = (column: string) =>
      share("reason", "Reason", [{ tableId: returns, column }]);
    await keep([reason("reason")]);
    // Another save under way: written, and not committed until the deletion
    // waits for it.
    let purged: Promise<void> | undefined;
    await withAudit(
      world.db,
      { userId: world.ownerId, source: "web" },
      async (tx) => {
        await tx
          .updateTable("dashboards")
          .set({ filters: [team, reason("reason")] })
          .where("id", "=", ids.board)
          .execute();
        purged = purge(returns, "reason");
        await vi.waitFor(
          async () => {
            const { rows } = await sql`
              select 1 from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'
            `.execute(world.db);
            expect(rows).toHaveLength(1);
          },
          { timeout: 10_000, interval: 25 },
        );
      },
    );
    await purged;
    expect(await told()).toEqual([team, reason(REMOVED_FIELD)]);
  });
});
