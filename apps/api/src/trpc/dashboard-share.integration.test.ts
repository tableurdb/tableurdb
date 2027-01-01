/**
 * A dashboard's public link (ADR 0265), through the real router on a migrated
 * database: the figures it shows and nothing past them, what is left out of it
 * and why, when it stops, and who may change what it shows.
 */
import { sql } from "kysely";
import type { DashboardChoices, FilterGroup } from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listAccesses } from "../data/accesses.js";
import { instanceAudit } from "../admin.js";
import { withAudit } from "../data/audit-context.js";
import { createMadeRole } from "../data/made-roles.js";
import { setMemberRole } from "../data/members.js";
import { listBaseOverview } from "../data/outbound.js";
import { revokeShare, shareEmbedOriginsForToken } from "../data/sharing.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  errorCode,
  plainBrowsers,
  type TestBrowser,
} from "./caller.test-helpers.js";

const LINK_PASSWORD = "a long passphrase";

describe("a dashboard's public link", () => {
  let world: BaseWorld;
  let nobody: TestBrowser;
  const ids = {
    orders: "",
    open: "",
    board: "",
    total: "",
    byTeam: "",
    cross: "",
    count: "",
  };

  const call = () => world.owner.call();
  const visit = () => nobody.call();
  const widget = async (
    title: string,
    kind: "metric" | "chart" | "pivot" | "view_embed" | "text",
    config: object,
    dashboardId = ids.board,
  ) =>
    (
      await call().dashboards.upsertWidget({
        dashboardId,
        title,
        kind,
        config: {
          ...(kind === "text" ? {} : { tableId: ids.orders }),
          ...config,
        },
      })
    ).id;
  const link = (more: object = {}, dashboardId = ids.board) =>
    call().catalog.createDashboardShare({ dashboardId, ...more });
  const figure = (
    token: string,
    widgetId: string,
    choices: DashboardChoices = {},
  ) => visit().share.dashboardWidget({ token, widgetId, choices });
  const leftOut = async (dashboardId = ids.board) =>
    (await call().catalog.dashboardShares({ dashboardId })).leftOut;
  const where = (column: string, value: string): FilterGroup => ({
    conjunction: "and",
    conditions: [{ column, op: "is", value }],
  });

  beforeAll(async () => {
    world = await baseWorld("dashboard_share", "Shop");
    nobody = plainBrowsers(() => world.db)();
    ids.orders = (
      await call().catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: [
          { name: "team", label: "Team", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "state", label: "State", fieldType: "text" },
          { name: "asker", label: "Asker", fieldType: "user" },
          { name: "papers", label: "Papers", fieldType: "attachment" },
        ],
      })
    ).id;
    await call().rows.insertMany({
      tableId: ids.orders,
      rows: [
        { team: "north", amount: 1, state: "open", asker: [world.ownerId] },
        { team: "north", amount: 2, state: "closed" },
        { team: "south", amount: 4, state: "open" },
      ],
    });
    ids.open = (
      await call().catalog.createView({
        tableId: ids.orders,
        name: "Those still open",
        viewType: "grid",
        config: { filter: where("state", "open") },
      })
    ).id;
    ids.board = (
      await call().dashboards.create({
        baseId: world.baseId,
        name: "Week",
        description: "What came in",
      })
    ).id;
    ids.total = await widget("Total", "metric", {
      column: "amount",
      fn: "sum",
      goal: "50",
      goalName: "Budget",
    });
    ids.byTeam = await widget("By team", "chart", {
      chartType: "bar",
      groupBy: "team",
      fn: "count_all",
      viewId: ids.open,
    });
    ids.cross = await widget("Across", "pivot", {
      rowsBy: "team",
      columnsBy: "state",
      column: "amount",
      fn: "sum",
    });
    // Counts the rows, whatever field its settings still name.
    ids.count = await widget("Orders", "metric", {
      column: "asker",
      fn: "count_all",
    });
    await widget("Open orders", "view_embed", { viewId: ids.open });
    await widget("By asker", "chart", {
      chartType: "bar",
      groupBy: "asker",
      fn: "count_all",
    });
    await call().dashboards.update({
      dashboardId: ids.board,
      filters: [
        {
          id: "team",
          label: "Team",
          fields: [{ tableId: ids.orders, column: "team" }],
        },
        {
          id: "asker",
          label: "Who",
          fields: [{ tableId: ids.orders, column: "asker" }],
        },
      ],
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("shows the figures, the charts and the pivot tables, and no more of the base", async () => {
    const { token } = await link();
    const opened = await visit().share.openDashboard({ token });
    expect(opened).toMatchObject({
      locked: false,
      partial: true,
      dashboard: { name: "Week" },
    });
    expect(opened.widgets.map(({ title }) => title)).toEqual([
      "Total",
      "By team",
      "Orders",
      "Across",
    ]);
    expect(opened.widgets[0]?.config).toMatchObject({
      goal: "50",
      goalName: "Budget",
    });
    expect(opened.dashboard?.filters.map(({ id }) => id)).toEqual(["team"]);
    // The fields its figures and its filters are of, and the others unsaid.
    expect(
      opened.tables.map(({ id, columns }) => [
        id,
        columns.map(({ name }) => name).sort(),
      ]),
    ).toEqual([[ids.orders, ["amount", "state", "team"]]]);
    const text = JSON.stringify(opened);
    for (const unsaid of [
      "asker",
      "Asker",
      "What came in",
      'Orders","base',
      "Open orders",
      "Those still open",
      ids.open,
      world.ownerId,
      "Olive",
    ]) {
      expect(text).not.toContain(unsaid);
    }

    expect(await figure(token, ids.total)).toMatchObject({
      kind: "metric",
      value: "7",
    });
    expect(await figure(token, ids.count)).toMatchObject({ value: 3 });
    // Of the rows its view holds, as its maker reads them.
    const chart = await figure(token, ids.byTeam);
    expect(chart).toMatchObject({ kind: "chart" });
    expect(JSON.stringify(chart)).toContain("south");
    expect(await figure(token, ids.cross)).toMatchObject({ kind: "pivot" });
    expect(JSON.stringify(await figure(token, ids.count))).not.toContain(
      "asker",
    );
  });

  it("shows its texts as they are written, with nothing more to ask", async () => {
    const { id: dashboardId } = await call().dashboards.create({
      baseId: world.baseId,
      name: "In words",
    });
    const text = "All of it **before** tax.";
    const id = await widget("To know", "text", { text }, dashboardId);
    const { token } = await link({}, dashboardId);
    expect(await leftOut(dashboardId)).toEqual([]);
    const { widgets, partial } = await visit().share.openDashboard({ token });
    expect(partial).toBe(false);
    expect(widgets).toMatchObject([{ title: "To know", config: { text } }]);
    expect(await errorCode(figure(token, id))).toBe("unknown_widget");
  });

  it("says of when its rows are, where they are read from a copy", async () => {
    const { token } = await link();
    const copiedAt = async () => {
      const opened = await visit().share.openDashboard({ token });
      return opened.copiedAt;
    };
    expect(await copiedAt()).toBeNull();
    const syncedAt = new Date("2026-03-02T06:00:00Z");
    const maker = { userId: world.ownerId, source: "test" };
    await withAudit(world.db, maker, (tx) =>
      tx
        .insertInto("externalSyncs")
        .values({ tableId: ids.orders, syncedAt })
        .execute(),
    );
    try {
      expect(await copiedAt()).toBe(syncedAt.toISOString());
    } finally {
      await withAudit(world.db, maker, (tx) =>
        tx
          .deleteFrom("externalSyncs")
          .where("tableId", "=", ids.orders)
          .execute(),
      );
    }
  });

  it("tells its maker what is left out and why, and gives none of it", async () => {
    expect(await leftOut()).toEqual([
      { title: "Open orders", why: "rows" },
      { title: "By asker", why: "field" },
    ]);
    const { token } = await link();
    const { widgets } = await call().dashboards.get({ dashboardId: ids.board });
    const refused = widgets.filter(({ title }) =>
      ["Open orders", "By asker"].includes(title),
    );
    expect(refused).toHaveLength(2);
    for (const { id } of refused) {
      expect(await errorCode(figure(token, id))).toBe("unknown_widget");
    }
    // Nor a widget of another dashboard, whose link this is not.
    const { id: other } = await call().dashboards.create({
      baseId: world.baseId,
      name: "Month",
    });
    const elsewhere = await widget(
      "Elsewhere",
      "metric",
      { column: "amount", fn: "max" },
      other,
    );
    expect(await errorCode(figure(token, elsewhere))).toBe("unknown_widget");
  });

  it("gives no file as a figure: neither its name nor the place it is kept", async () => {
    const { id: dashboardId } = await call().dashboards.create({
      baseId: world.baseId,
      name: "Papers",
    });
    const papers = { column: "papers", orderBy: "amount" };
    const last = await widget(
      "Last paper",
      "metric",
      { ...papers, fn: "last" },
      dashboardId,
    );
    const counted = await widget(
      "With papers",
      "metric",
      { column: "papers", fn: "count_filled" },
      dashboardId,
    );
    const { token } = await link({}, dashboardId);
    expect(
      (await visit().share.openDashboard({ token })).widgets.map(
        ({ id }) => id,
      ),
    ).toEqual([counted]);
    expect(await leftOut(dashboardId)).toEqual([
      { title: "Last paper", why: "file" },
    ]);
    expect(await errorCode(figure(token, last))).toBe("unknown_widget");
    expect(await figure(token, counted)).toMatchObject({ kind: "metric" });
  });

  it("is filtered by the dashboard's own filters, and by nothing else", async () => {
    const { token } = await link();
    const north = { team: { text: "north" } };
    expect(await figure(token, ids.total, north)).toMatchObject({ value: "3" });
    expect(await figure(token, ids.count, north)).toMatchObject({ value: 2 });
    // A filter the page does not offer says nothing, whoever names it.
    const unheard: DashboardChoices[] = [
      { asker: { values: [world.ownerId] } },
      { constructor: { text: "north" } },
      { unknown: { text: "north" } },
    ];
    for (const choices of unheard) {
      expect(await figure(token, ids.total, choices)).toMatchObject({
        value: "7",
      });
    }
    const forged = {
      token,
      widgetId: ids.total,
      filter: where("state", "open"),
    };
    expect(await visit().share.dashboardWidget(forged)).toMatchObject({
      value: "7",
    });
  });

  it("opens none of the base's rows, its views or its other pages", async () => {
    const { token } = await link();
    for (const read of [
      () => visit().share.open({ token }),
      () => visit().share.rows({ token }),
      () => visit().share.openBase({ token }),
      () => visit().share.baseRows({ token, tableId: ids.orders }),
      () => visit().share.submit({ token, values: { team: "north" } }),
    ]) {
      expect(await errorCode(read())).toBe("unknown_share");
    }
    // Nor does a link to something else open a dashboard.
    const view = await call().catalog.createShare({ viewId: ids.open });
    const base = await call().catalog.createBaseShare({ baseId: world.baseId });
    for (const other of [view.token, base.token, "a".repeat(43)]) {
      expect(
        await errorCode(visit().share.openDashboard({ token: other })),
      ).toBe("unknown_share");
      expect(await errorCode(figure(other, ids.total))).toBe("unknown_share");
    }
  });

  it("waits for its password, and gives no figure before it", async () => {
    const { token } = await link({ password: LINK_PASSWORD });
    const closed = await visit().share.openDashboard({ token });
    expect(closed).toEqual({
      locked: true,
      access: null,
      dashboard: null,
      widgets: [],
      tables: [],
      copiedAt: null,
      partial: false,
    });
    expect(await errorCode(figure(token, ids.total))).toBe(
      "share_password_asked",
    );
    expect(
      await visit().share.unlockDashboard({
        token,
        password: "another passphrase",
      }),
    ).toEqual({ locked: true, access: null });
    const { access } = await visit().share.unlockDashboard({
      token,
      password: LINK_PASSWORD,
    });
    expect(
      await visit().share.dashboardWidget({
        token,
        access: access ?? "",
        widgetId: ids.total,
      }),
    ).toMatchObject({ value: "7" });
  });

  it("gives no more detail of its dates than its dashboard is set to", async () => {
    const { id: tableId } = await call().catalog.createTable({
      baseId: world.baseId,
      name: "Visits",
      columns: [{ name: "day", label: "Day", fieldType: "date" }],
    });
    await call().rows.insertMany({
      tableId,
      rows: [{ day: "2026-06-01" }, { day: "2026-06-30" }],
    });
    const { id: dashboardId } = await call().dashboards.create({
      baseId: world.baseId,
      name: "Visits",
    });
    const config = { tableId, groupBy: "day", period: "month" };
    const widgetId = await widget("By month", "chart", config, dashboardId);
    // Who reads the dashboard itself asks for its days (ADR 0300).
    const days = await call().dashboards.widgetData({
      dashboardId,
      widgetId,
      dates: "day",
    });
    expect(days.kind === "chart" && days.categories).toHaveLength(30);
    const { token } = await link({}, dashboardId);
    const asked = { token, widgetId, dates: "day" };
    expect(await visit().share.dashboardWidget(asked)).toMatchObject({
      period: "month",
      categories: ["2026-06-01"],
    });
    await call().dashboards.delete({ dashboardId });
    await call().catalog.deleteTable({ tableId });
  });

  it("is kept to signed-in people when it says so, on each of its readings", async () => {
    const { token } = await link({
      password: LINK_PASSWORD,
      signedInOnly: true,
    });
    for (const read of [
      () => visit().share.openDashboard({ token }),
      () => figure(token, ids.total),
      () => visit().share.unlockDashboard({ token, password: LINK_PASSWORD }),
    ]) {
      expect(await errorCode(read())).toBe("share_signed_out");
    }
    expect(
      await world.viewer.call().share.openDashboard({ token }),
    ).toMatchObject({ locked: true });
  });

  it("stops when it is revoked, when it ends, and while its base is in the trash", async () => {
    const opens = (token: string) =>
      errorCode(visit().share.openDashboard({ token }));
    const revoked = await link();
    await call().catalog.revokeShare({ shareId: revoked.id });
    expect(await opens(revoked.token)).toBe("unknown_share");
    const ended = await link({ expiresInDays: 1 });
    expect(await opens(ended.token)).toBe("ok");
    await withAudit(world.db, { userId: world.ownerId, source: "test" }, (tx) =>
      tx
        .updateTable("delegatedAccesses")
        .set({ endsAt: sql`now() - interval '1 minute'` })
        .where("id", "=", ended.id)
        .execute(),
    );
    expect(await opens(ended.token)).toBe("unknown_share");
    const kept = await link();
    await call().catalog.deleteBase({ baseId: world.baseId });
    expect(await opens(kept.token)).toBe("unknown_share");
    expect(await errorCode(figure(kept.token, ids.total))).toBe(
      "unknown_share",
    );
    await call().catalog.restore({ kind: "base", id: world.baseId });
    expect(await opens(kept.token)).toBe("ok");
    // Deleted for good, a dashboard takes its links with it.
    const { id: gone } = await call().dashboards.create({
      baseId: world.baseId,
      name: "Gone",
    });
    const last = await link({}, gone);
    expect(await opens(last.token)).toBe("ok");
    await call().dashboards.delete({ dashboardId: gone });
    expect(await opens(last.token)).toBe("unknown_share");
  });

  it("changes without changing its address, and copies nothing out", async () => {
    const { id, token } = await link();
    expect(await shareEmbedOriginsForToken(world.db, token)).toBeNull();
    await call().catalog.changeShare({
      shareId: id,
      embedOrigins: ["https://www.example.org"],
      password: LINK_PASSWORD,
    });
    expect(await shareEmbedOriginsForToken(world.db, token)).toEqual([
      "https://www.example.org",
    ]);
    expect((await visit().share.openDashboard({ token })).locked).toBe(true);
    expect(
      await errorCode(
        call().catalog.changeShare({ shareId: id, allowCopy: true }),
      ),
    ).not.toBe("ok");
    const { shares } = await call().catalog.dashboardShares({
      dashboardId: ids.board,
    });
    expect(shares.find((share) => share.id === id)).toMatchObject({
      embedOrigins: ["https://www.example.org"],
    });
  });

  it("is counted among the ways out of its base, by its dashboard's name", async () => {
    const waysOut = async () => {
      const { bases } = await listBaseOverview(world.db, {
        limit: 10,
        offset: 0,
      });
      return bases.find(({ id }) => id === world.baseId)?.outbound ?? 0;
    };
    const before = await waysOut();
    const { id } = await link();
    expect(await waysOut()).toBe(before + 1);
    const { accesses } = await listAccesses(world.db, {
      limit: 100,
      offset: 0,
      revoked: false,
      baseId: world.baseId,
    });
    expect(accesses.find((access) => access.id === id)).toMatchObject({
      base: "Shop",
      baseId: world.baseId,
      dashboard: "Week",
      view: null,
    });
    // Its trail names the base, of the link as of a widget.
    const { events } = await instanceAudit(world.db, {
      action: "catalog",
      limit: 100,
    });
    const latest = (table: string) =>
      events.find(({ catalogTable }) => catalogTable === table)?.baseName;
    expect(latest("delegated_accesses")).toBe("Shop");
    expect(latest("dashboard_widgets")).toBe("Shop");
    await revokeShare(world.db, world.ownerId, id);
    expect(await waysOut()).toBe(before);
  });

  it("is made, seen and changed by who holds all it asks, and changed by no one else", async () => {
    const { id: baseId } = await call().catalog.createBase({ name: "Second" });
    const { id: tableId } = await call().catalog.createTable({
      baseId,
      name: "Sales",
      columns: [{ name: "amount", label: "Amount", fieldType: "number" }],
    });
    await call().rows.insertMany({ tableId, rows: [{ amount: 5 }] });
    const { id: dashboardId } = await call().dashboards.create({
      baseId,
      name: "Sales",
    });
    const config = { tableId, column: "amount", fn: "sum" as const };
    const { id: widgetId } = await call().dashboards.upsertWidget({
      dashboardId,
      title: "Total",
      kind: "metric",
      config,
    });
    const viewer = world.viewer;
    const hold = async (permissions: string[]) => {
      const role = await createMadeRole(world.db, world.ownerId, {
        name: `Holds ${permissions.join(", ")}`,
        permissions: permissions as never,
      });
      await setMemberRole(world.db, world.ownerId, {
        baseId,
        userId: world.viewerId,
        role,
      });
    };
    const change = (fn: "sum" | "max") =>
      errorCode(
        viewer.call().dashboards.upsertWidget({
          dashboardId,
          widgetId,
          title: "Total",
          kind: "metric",
          config: { ...config, fn },
        }),
      );
    // Keeps the dashboards, and may give nothing out.
    await hold(["rows.read", "dashboards.manage"]);
    expect(
      await errorCode(
        viewer.call().catalog.createDashboardShare({ dashboardId }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(viewer.call().catalog.dashboardShares({ dashboardId })),
    ).toBe("access_denied");
    expect(await change("max")).toBe("ok");
    expect(await change("sum")).toBe("ok");
    const { id: shareId, token } = await link({}, dashboardId);
    expect(await change("max")).toBe("dashboard_linked");
    expect(
      await errorCode(
        viewer.call().dashboards.update({ dashboardId, filters: [] }),
      ),
    ).toBe("dashboard_linked");
    // Its name and its places are no figure: they stay theirs to change.
    expect(
      await errorCode(
        viewer.call().dashboards.update({ dashboardId, name: "Sold" }),
      ),
    ).toBe("ok");
    expect(await figure(token, widgetId)).toMatchObject({ value: "5" });
    // Nor by what it was before, put back.
    await call().dashboards.upsertWidget({
      dashboardId,
      widgetId,
      title: "Highest",
      kind: "metric",
      config: { ...config, fn: "max" },
    });
    const { events } = await viewer
      .call()
      .catalog.earlier({ kind: "widget", id: widgetId });
    const event = events.find(({ changes }) =>
      changes.some(({ field }) => field === "config"),
    );
    expect(event).toBeDefined();
    const back = {
      kind: "widget" as const,
      id: widgetId,
      eventId: event?.id ?? "",
      field: "config",
      seen: { title: "Highest", config: { ...config, fn: "max" } },
    };
    expect(await errorCode(viewer.call().catalog.revert(back))).toBe(
      "dashboard_linked",
    );

    // Nor by the view whose rows it counts: its filter, or the words it holds.
    const { id: viewId } = await call().catalog.createView({
      tableId,
      name: "Counted",
      viewType: "grid",
    });
    await call().dashboards.upsertWidget({
      dashboardId,
      widgetId,
      title: "Highest",
      kind: "metric",
      config: { ...config, fn: "max", viewId },
    });
    await hold(["rows.read", "views.manage"]);
    const arrange = (patch: object) =>
      errorCode(viewer.call().catalog.updateView({ viewId, patch }));
    expect(await arrange({ search: "nothing at all" })).toBe("view_linked");
    expect(await arrange({ filter: where("amount", "0") })).toBe("view_linked");
    expect(await arrange({ rowHeight: "tall" })).toBe("ok");
    expect(await figure(token, widgetId)).toMatchObject({ value: "5" });

    await hold(["rows.read", "dashboards.manage", "publish", "data.export"]);
    expect(await change("sum")).toBe("ok");
    const theirs = await viewer
      .call()
      .catalog.createDashboardShare({ dashboardId });
    expect(
      await errorCode(visit().share.openDashboard({ token: theirs.token })),
    ).toBe("ok");
    // Their link stops the day they may no longer make it.
    await setMemberRole(world.db, world.ownerId, {
      baseId,
      userId: world.viewerId,
      role: "viewer",
    });
    expect(
      await errorCode(visit().share.openDashboard({ token: theirs.token })),
    ).toBe("unknown_share");
    expect(
      await errorCode(viewer.call().catalog.revokeShare({ shareId })),
    ).toBe("access_denied");
    expect(await errorCode(visit().share.openDashboard({ token }))).toBe("ok");
  });
});
