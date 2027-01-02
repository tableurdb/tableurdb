/**
 * Gestures the API takes: the order of a table's views, the order of a
 * base's dashboards, a dashboard's name, and the place of its widgets.
 * Each against a real database: what it changes, what it refuses, and
 * who may ask.
 */
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode, type TestBrowser } from "./caller.test-helpers.js";

describe("orders and places the API takes", () => {
  let world: BaseWorld;
  let db: Database;
  let owner: TestBrowser;
  let viewer: TestBrowser;
  let baseId = "";
  let tableId = "";
  let otherTableId = "";

  const viewNames = async () =>
    (
      await db
        .selectFrom("views")
        .select("name")
        .where("tableId", "=", tableId)
        .where("deletedAt", "is", null)
        .orderBy("position", "asc")
        .execute()
    ).map((view) => view.name);

  beforeAll(async () => {
    world = await baseWorld("arranging", "Lab");
    ({ db, owner, viewer, baseId } = world);
    const newTable = async (name: string) =>
      (
        await owner.call().catalog.createTable({
          baseId,
          name,
          columns: [
            { name: "title", label: "Title", fieldType: "text" },
            { name: "amount", label: "Amount", fieldType: "number" },
          ],
        })
      ).id;
    tableId = await newTable("Orders");
    otherTableId = await newTable("Clients");
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("puts a table's views in the order given, and takes no view of another table", async () => {
    const [first] = (await owner.call().catalog.views({ tableId })).views;
    const second = await owner.call().catalog.createView({
      tableId,
      name: "By amount",
      viewType: "grid",
    });
    const before = await viewNames();
    await owner.call().catalog.reorderViews({
      tableId,
      order: [second.id, first?.id ?? ""],
    });
    expect(await viewNames()).toEqual([...before].reverse());

    const [foreign] = (
      await owner.call().catalog.views({ tableId: otherTableId })
    ).views;
    expect(
      await errorCode(
        owner.call().catalog.reorderViews({
          tableId,
          order: [foreign?.id ?? "", second.id],
        }),
      ),
    ).toBe("invalid_order");
    expect(
      await errorCode(
        owner.call().catalog.reorderViews({
          tableId,
          order: [second.id, second.id],
        }),
      ),
    ).toBe("invalid_order");
    expect(
      await errorCode(
        viewer.call().catalog.reorderViews({
          tableId,
          order: [first?.id ?? "", second.id],
        }),
      ),
    ).toBe("access_denied");
    // A person places their own views among them, and nobody else's.
    const own = await viewer.call().catalog.createView({
      tableId,
      name: "Mine",
      viewType: "grid",
      personal: true,
    });
    expect(
      await errorCode(
        owner.call().catalog.reorderViews({
          tableId,
          order: [own.id, second.id, first?.id ?? ""],
        }),
      ),
    ).toBe("invalid_order");
    expect(await viewNames()).toEqual([...before].reverse().concat("Mine"));
  });

  it("puts a base's dashboards in the order given, and takes no foreign one", async () => {
    const first = await owner
      .call()
      .dashboards.create({ baseId, name: "Alpha board" });
    const second = await owner
      .call()
      .dashboards.create({ baseId, name: "Budget board" });
    const listed = async () =>
      (await owner.call().dashboards.list({ baseId })).dashboards;
    const ours = (await listed()).filter(
      (dashboard) => dashboard.id === first.id || dashboard.id === second.id,
    );
    expect(ours.map((dashboard) => dashboard.name)).toEqual([
      "Alpha board",
      "Budget board",
    ]);
    const rest = (await listed())
      .map((dashboard) => dashboard.id)
      .filter((id) => id !== first.id && id !== second.id);
    await owner.call().dashboards.reorder({
      baseId,
      order: [...rest, second.id, first.id],
    });
    const after = await listed();
    const oursAfter = after.filter(
      (dashboard) => dashboard.id === first.id || dashboard.id === second.id,
    );
    expect(oursAfter.map((dashboard) => dashboard.name)).toEqual([
      "Budget board",
      "Alpha board",
    ]);
    expect(after.at(-2)?.id).toBe(second.id);
    expect(after.at(-1)?.id).toBe(first.id);

    const foreign = "00000000-0000-4000-8000-00000000dead";
    expect(
      await errorCode(
        owner.call().dashboards.reorder({
          baseId,
          order: [...rest, first.id, foreign],
        }),
      ),
    ).toBe("invalid_order");
    expect(
      await errorCode(
        owner.call().dashboards.reorder({
          baseId,
          order: [...rest, first.id, first.id],
        }),
      ),
    ).toBe("invalid_order");
    expect(
      await errorCode(
        viewer.call().dashboards.reorder({
          baseId,
          order: [...rest, first.id, second.id],
        }),
      ),
    ).toBe("access_denied");
    expect((await listed()).at(-1)?.id).toBe(first.id);
  });

  it("puts a widget made with no place under the others, and leaves one changed with no place where it stands", async () => {
    const dashboard = await owner
      .call()
      .dashboards.create({ baseId, name: "Places" });
    const metric = { tableId, column: "amount", fn: "sum" } as const;
    const place = (widget: { x: number; y: number; w: number; h: number }) => ({
      x: widget.x,
      y: widget.y,
      w: widget.w,
      h: widget.h,
    });
    const first = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      title: "First",
      kind: "metric",
      config: metric,
    });
    const second = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      title: "Second",
      kind: "metric",
      config: metric,
    });
    const chart = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      title: "By title",
      kind: "chart",
      config: { tableId, groupBy: "title", fn: "count_all", chartType: "bar" },
    });
    // A figure is small and a chart wide; each new one takes the first
    // free spot on the twelve-column grid (beside, not always under).
    expect([first, second, chart].map(place)).toEqual([
      { x: 0, y: 0, w: 3, h: 2 },
      { x: 3, y: 0, w: 3, h: 2 },
      { x: 6, y: 0, w: 6, h: 4 },
    ]);
    // A place that is given is the widget's.
    const beside = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      title: "Beside",
      kind: "metric",
      x: 0,
      y: 4,
      w: 6,
      h: 2,
      config: metric,
    });
    expect(place(beside)).toEqual({ x: 0, y: 4, w: 6, h: 2 });
    // A size given alone is the one the free spot is looked for with.
    const wide = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      title: "Wide",
      kind: "metric",
      w: 12,
      h: 2,
      config: metric,
    });
    expect(place(wide)).toEqual({ x: 0, y: 6, w: 12, h: 2 });

    // Renamed without a word of its place: it stays where it was put.
    await owner.call().dashboards.layout({
      dashboardId: dashboard.id,
      widgets: [{ id: second.id, x: 4, y: 8, w: 5, h: 3 }],
    });
    const renamed = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      widgetId: second.id,
      title: "Second, renamed",
      kind: "metric",
      config: metric,
    });
    expect(renamed).toMatchObject({
      title: "Second, renamed",
      x: 4,
      y: 8,
      w: 5,
      h: 3,
    });
  });

  it("renames a dashboard and places its widgets, for who manages the base", async () => {
    const dashboard = await owner
      .call()
      .dashboards.create({ baseId, name: "Sales" });
    const widget = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      title: "Orders",
      kind: "metric",
      config: { tableId, column: "amount", fn: "sum" },
    });
    const other = await owner
      .call()
      .dashboards.create({ baseId, name: "Stock" });
    const foreign = await owner.call().dashboards.upsertWidget({
      dashboardId: other.id,
      title: "Clients",
      kind: "metric",
      config: { tableId: otherTableId, column: "amount", fn: "sum" },
    });

    await owner.call().dashboards.update({
      dashboardId: dashboard.id,
      name: "Sales this year",
      description: "What was sold",
    });
    await owner.call().dashboards.layout({
      dashboardId: dashboard.id,
      widgets: [{ id: widget.id, x: 6, y: 2, w: 6, h: 4 }],
    });
    const read = await owner
      .call()
      .dashboards.get({ dashboardId: dashboard.id });
    expect(read).toMatchObject({
      dashboard: { name: "Sales this year", description: "What was sold" },
      widgets: [{ id: widget.id, x: 6, y: 2, w: 6, h: 4 }],
    });

    // A widget of another dashboard is moved from nowhere but its own.
    const places = async (dashboardId: string) =>
      (await owner.call().dashboards.get({ dashboardId })).widgets.map(
        ({ id, x, y, w, h }) => ({ id, x, y, w, h }),
      );
    const theirs = await places(other.id);
    const taken = { id: foreign.id, x: 4, y: 0, w: 4, h: 3 };
    expect(
      await errorCode(
        owner.call().dashboards.layout({
          dashboardId: dashboard.id,
          widgets: [taken],
        }),
      ),
    ).toBe("unknown_widget");
    const moved = { id: widget.id, x: 0, y: 0, w: 4, h: 3 };
    await owner.call().dashboards.layout({
      dashboardId: dashboard.id,
      widgets: [moved, taken],
    });
    expect(await places(dashboard.id)).toEqual([moved]);
    expect(await places(other.id)).toEqual(theirs);
    expect(
      await errorCode(
        viewer
          .call()
          .dashboards.update({ dashboardId: dashboard.id, name: "Mine" }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        viewer.call().dashboards.layout({
          dashboardId: dashboard.id,
          widgets: [{ id: widget.id, x: 0, y: 0, w: 4, h: 3 }],
        }),
      ),
    ).toBe("access_denied");
    expect(
      await owner.call().dashboards.get({ dashboardId: dashboard.id }),
    ).toMatchObject({
      dashboard: { name: "Sales this year" },
      widgets: [moved],
    });
  });

  it("says that a view is not found, to a read by it and to the widgets that show it", async () => {
    const gone = await owner.call().catalog.createView({
      tableId,
      name: "To the trash",
      viewType: "grid",
    });
    const dashboard = await owner
      .call()
      .dashboards.create({ baseId, name: "Of a view" });
    const shown = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      title: "Its rows",
      kind: "view_embed",
      config: { tableId, viewId: gone.id },
    });
    const counted = await owner.call().dashboards.upsertWidget({
      dashboardId: dashboard.id,
      title: "Its total",
      kind: "metric",
      config: { tableId, viewId: gone.id, column: "amount", fn: "sum" },
    });
    const data = (widgetId: string) =>
      owner
        .call()
        .dashboards.widgetData({ dashboardId: dashboard.id, widgetId });
    expect(await errorCode(data(shown.id))).toBe("ok");
    expect(await errorCode(data(counted.id))).toBe("ok");

    await owner.call().catalog.deleteView({ viewId: gone.id });
    // The view is what is missing: each said "no such row".
    expect(
      await errorCode(owner.call().rows.read({ tableId, viewId: gone.id })),
    ).toBe("unknown_view");
    expect(await errorCode(data(counted.id))).toBe("unknown_view");
    // The widget that shows the view says so itself: it answered as if
    // the view were there, and the page then asked for its rows.
    expect(await errorCode(data(shown.id))).toBe("unknown_view");
  });

  it("refuses a widget on a personal view, which no other reader of the dashboard has", async () => {
    const own = await owner.call().catalog.createView({
      tableId,
      name: "My own",
      viewType: "grid",
      personal: true,
    });
    const everyones = await owner.call().catalog.createView({
      tableId,
      name: "Everyone's",
      viewType: "grid",
    });
    const dashboard = await owner
      .call()
      .dashboards.create({ baseId, name: "Of a personal view" });
    const widget = (viewId: string, kind: "view_embed" | "metric") =>
      owner.call().dashboards.upsertWidget({
        dashboardId: dashboard.id,
        title: "Its rows",
        kind,
        config:
          kind === "metric"
            ? { tableId, viewId, column: "amount", fn: "sum" }
            : { tableId, viewId },
      });
    expect(await errorCode(widget(own.id, "view_embed"))).toBe("invalid_view");
    expect(await errorCode(widget(own.id, "metric"))).toBe("invalid_view");
    expect(await errorCode(widget(everyones.id, "view_embed"))).toBe("ok");
    expect(await errorCode(widget(everyones.id, "metric"))).toBe("ok");
    expect(
      (await owner.call().dashboards.get({ dashboardId: dashboard.id }))
        .widgets,
    ).toHaveLength(2);
  });
});
