/**
 * A dashboard deleted, and a widget taken off one, through the real router
 * on a migrated database: what goes and what stays, and who may.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  errorCode,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

describe("dashboards and widgets taken away", () => {
  let world: BaseWorld;
  let db: Database;
  let owner: TestBrowser;
  let viewer: TestBrowser;
  let stranger: TestBrowser;
  let baseId = "";
  let tableId = "";

  async function dashboard(name: string) {
    const made = await owner.call().dashboards.create({ baseId, name });
    const widget = (title: string) =>
      owner.call().dashboards.upsertWidget({
        dashboardId: made.id,
        title,
        kind: "metric",
        config: { tableId, column: "amount", fn: "sum" },
      });
    return { id: made.id, widget };
  }

  const names = async () =>
    (await owner.call().dashboards.list({ baseId })).dashboards.map(
      (item) => item.name,
    );

  const widgetTitles = async (dashboardId: string) =>
    (await owner.call().dashboards.get({ dashboardId })).widgets.map(
      (item) => item.title,
    );

  beforeAll(async () => {
    world = await baseWorld("dashboards_router", "Sales");
    ({ db, owner, viewer, baseId } = world);
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Orders",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
        ],
      })
    ).id;
    stranger = plainBrowsers(() => db)();
    await signUpProved(stranger, db, {
      email: `stranger-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Sam Stranger",
      password: "correct horse battery staple",
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("says that a name is taken in its base, made or changed", async () => {
    const first = await dashboard("Taken board");
    const second = await dashboard("Other board");
    const { dashboards } = owner.call();
    expect(
      await errorCode(dashboards.create({ baseId, name: "Taken board" })),
    ).toBe("dashboard_already_exists");
    expect(
      await errorCode(
        dashboards.update({ dashboardId: second.id, name: "Taken board" }),
      ),
    ).toBe("dashboard_already_exists");
    // Its own name again is no other's.
    await dashboards.update({ dashboardId: first.id, name: "Taken board" });
    for (const { id } of [first, second]) {
      await dashboards.delete({ dashboardId: id });
    }
  });

  it("makes a dashboard with the widgets it starts from, or not at all", async () => {
    const { dashboards } = owner.call();
    const figure = {
      title: "Total",
      kind: "metric" as const,
      config: { tableId, column: "amount", fn: "sum" },
    };
    const made = await dashboards.create({
      baseId,
      name: "Ready board",
      widgets: [
        { ...figure, x: 6, y: 0, w: 6, h: 2 },
        figure,
        { title: "Read me", kind: "text", config: { text: "Hello" } },
      ],
    });
    const read = await dashboards.get({ dashboardId: made.id });
    expect(
      read.widgets.map(({ title, x, y, w, h }) => ({ title, x, y, w, h })),
    ).toEqual([
      // One given no place takes the first that is free, beside the first.
      { title: "Total", x: 0, y: 0, w: 3, h: 2 },
      { title: "Total", x: 6, y: 0, w: 6, h: 2 },
      expect.objectContaining({ title: "Read me", x: 0, y: 2 }),
    ]);
    const other = await owner.call().catalog.createBase({ name: "Elsewhere" });
    const theirs = await owner.call().catalog.createTable({
      baseId: other.id,
      name: "Theirs",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const before = await names();
    for (const [second, code] of [
      [
        {
          ...figure,
          config: { tableId: theirs.id, column: "title", fn: "count_all" },
        },
        "unknown_table",
      ],
      [
        { ...figure, config: { ...figure.config, viewId: other.id } },
        "unknown_view",
      ],
      [
        {
          title: "Radar",
          kind: "extension" as const,
          config: { extensionId: "radar", tableId, viewId: other.id },
        },
        "unknown_extension",
      ],
    ] as const) {
      expect(
        await errorCode(
          dashboards.create({
            baseId,
            name: "Half a board",
            widgets: [figure, second],
          }),
        ),
      ).toBe(code);
      expect(await names()).toEqual(before);
    }
    // Who may not make one may not make one ready either.
    expect(
      await errorCode(
        viewer
          .call()
          .dashboards.create({ baseId, name: "Mine", widgets: [figure] }),
      ),
    ).toBe("access_denied");
    await dashboards.delete({ dashboardId: made.id });
  });

  it("takes a dashboard away with its widgets, and leaves the others", async () => {
    const kept = await dashboard("Kept board");
    const gone = await dashboard("Old board");
    const widget = await gone.widget("Total");
    expect(
      await owner.call().dashboards.delete({ dashboardId: gone.id }),
    ).toEqual({ ok: true });
    expect(await names()).toEqual(["Kept board"]);
    const ofGone = { dashboardId: gone.id };
    const board = owner.call().dashboards;
    for (const refused of [
      () => board.get(ofGone),
      () => board.duplicate(ofGone),
      () => board.update({ ...ofGone, name: "Back" }),
      () => board.widgetData({ ...ofGone, widgetId: widget.id }),
      () => gone.widget("Late"),
    ]) {
      expect(await errorCode(refused())).toBe("unknown_dashboard");
    }
    expect(
      await errorCode(owner.call().dashboards.delete({ dashboardId: gone.id })),
    ).toBe("unknown_dashboard");
    await owner.call().dashboards.delete({ dashboardId: kept.id });
  });

  it("deletes no dashboard for who only reads the base, nor for a stranger", async () => {
    const board = await dashboard("Shared board");
    expect(
      await errorCode(
        viewer.call().dashboards.delete({ dashboardId: board.id }),
      ),
    ).toBe("access_denied");
    // To someone with no role in the base, as an id that names nothing.
    expect(
      await errorCode(
        stranger.call().dashboards.delete({ dashboardId: board.id }),
      ),
    ).toBe("unknown_dashboard");
    expect(await names()).toEqual(["Shared board"]);
    await owner.call().dashboards.delete({ dashboardId: board.id });
  });

  it("takes a widget off its dashboard, and leaves the others", async () => {
    const board = await dashboard("Weekly");
    const first = await board.widget("First");
    await board.widget("Second");
    expect(
      await owner
        .call()
        .dashboards.deleteWidget({ dashboardId: board.id, widgetId: first.id }),
    ).toEqual({ ok: true });
    expect(await widgetTitles(board.id)).toEqual(["Second"]);
    expect(
      await errorCode(
        owner.call().dashboards.deleteWidget({
          dashboardId: board.id,
          widgetId: first.id,
        }),
      ),
    ).toBe("unknown_widget");
    await owner.call().dashboards.delete({ dashboardId: board.id });
  });

  it("takes off no widget of another dashboard, nor for who may not manage the base", async () => {
    const board = await dashboard("Monthly");
    const other = await dashboard("Yearly");
    const mine = await board.widget("Mine");
    const theirs = await other.widget("Theirs");
    expect(
      await errorCode(
        owner.call().dashboards.deleteWidget({
          dashboardId: board.id,
          widgetId: theirs.id,
        }),
      ),
    ).toBe("unknown_widget");
    expect(
      await errorCode(
        viewer.call().dashboards.deleteWidget({
          dashboardId: board.id,
          widgetId: mine.id,
        }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        stranger.call().dashboards.deleteWidget({
          dashboardId: board.id,
          widgetId: mine.id,
        }),
      ),
    ).toBe("unknown_dashboard");
    expect(await widgetTitles(board.id)).toEqual(["Mine"]);
    expect(await widgetTitles(other.id)).toEqual(["Theirs"]);
  });

  it("shows one who reads some tables of the base only the dashboards whose every widget they read", async () => {
    const payroll = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Payroll",
        columns: [{ name: "amount", label: "Amount", fieldType: "number" }],
      })
    ).id;
    const orders = await dashboard("Orders alone");
    const ordersWidget = await orders.widget("Sold");
    const mixed = await dashboard("Orders and pay");
    await mixed.widget("Sold too");
    const paid = await owner.call().dashboards.upsertWidget({
      dashboardId: mixed.id,
      title: "Paid",
      kind: "metric",
      config: { tableId: payroll, column: "amount", fn: "sum" },
    });
    const clerk = plainBrowsers(() => db)();
    const clerkId = await signUpProved(clerk, db, {
      email: `clerk-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Cleo Clerk",
      password: "correct horse battery staple",
    });
    /** A role on one table of the base, and on nothing else of it. */
    const readTable = (id: string) =>
      withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
        tx
          .insertInto("attributions")
          .values({
            userId: clerkId,
            role: "viewer",
            scope: "table",
            scopeId: id,
          })
          .execute(),
      );
    await readTable(tableId);
    const listed = async () =>
      (await clerk.call().dashboards.list({ baseId })).dashboards.map(
        (item) => item.name,
      );

    expect(await listed()).toContain("Orders alone");
    expect(await listed()).not.toContain("Orders and pay");
    expect(
      (await clerk.call().dashboards.get({ dashboardId: orders.id })).widgets,
    ).toHaveLength(1);
    expect(
      await errorCode(clerk.call().dashboards.get({ dashboardId: mixed.id })),
    ).toBe("access_denied");
    expect(
      await errorCode(
        clerk.call().dashboards.widgetData({
          dashboardId: mixed.id,
          widgetId: paid.id,
        }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        clerk.call().dashboards.widgetData({
          dashboardId: orders.id,
          widgetId: ordersWidget.id,
        }),
      ),
    ).toBe("ok");

    // Once they read the other table too, it shows.
    await readTable(payroll);
    expect(await listed()).toContain("Orders and pay");
    expect(
      (await clerk.call().dashboards.get({ dashboardId: mixed.id })).widgets,
    ).toHaveLength(2);
  });

  it("holds a text that reads no table, on as little as one row", async () => {
    const board = await dashboard("With words");
    const say = (more: object) =>
      owner.call().dashboards.upsertWidget({
        dashboardId: board.id,
        title: "Before tax",
        kind: "text",
        config: { text: "All of it **before** tax." },
        ...more,
      });
    const text = await say({});
    expect(text).toMatchObject({ x: 0, y: 0, w: 12, h: 1 });
    const figure = await board.widget("Sold");
    const layout = (id: string, h: number) =>
      errorCode(
        owner.call().dashboards.layout({
          dashboardId: board.id,
          widgets: [{ id, x: 0, y: 4, w: 6, h }],
        }),
      );
    expect(await layout(text.id, 1)).toBe("ok");
    expect(await layout(figure.id, 1)).toBe("invalid_arguments");
    expect(await layout(figure.id, 2)).toBe("ok");
    // A text stays one, and a figure too: what the one says serves no other.
    const metric = {
      kind: "metric",
      config: { tableId, column: "amount", fn: "sum" },
      h: 2,
    };
    expect(await errorCode(say({ ...metric, widgetId: text.id }))).toBe(
      "invalid_arguments",
    );
    expect(await errorCode(say({ widgetId: figure.id }))).toBe(
      "invalid_arguments",
    );
    expect(await errorCode(say({ widgetId: text.id, title: "To know" }))).toBe(
      "ok",
    );
    // There is nothing to read for it: its settings say it.
    expect(
      await errorCode(
        owner.call().dashboards.widgetData({
          dashboardId: board.id,
          widgetId: text.id,
        }),
      ),
    ).toBe("invalid_arguments");
  });

  it("shows a text to one who reads the tables of the figures beside it", async () => {
    const clerk = plainBrowsers(() => db)();
    const clerkId = await signUpProved(clerk, db, {
      email: `clerk-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Tess Clerk",
      password: "correct horse battery staple",
    });
    await withAudit(db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: clerkId,
          role: "viewer",
          scope: "table",
          scopeId: tableId,
        })
        .execute(),
    );
    const titled = async (name: string) => {
      const board = await dashboard(name);
      await owner.call().dashboards.upsertWidget({
        dashboardId: board.id,
        title: "To know",
        kind: "text",
        config: {},
      });
      return board;
    };
    const beside = await titled("Orders, in words");
    await beside.widget("Sold");
    const alone = await titled("Words alone");
    const reads = (browser: TestBrowser, dashboardId: string) =>
      errorCode(browser.call().dashboards.get({ dashboardId }));
    expect(await reads(clerk, beside.id)).toBe("ok");
    // Nothing says it is for them: whoever reads the base is shown it.
    expect(await reads(clerk, alone.id)).toBe("access_denied");
    expect(await reads(viewer, alone.id)).toBe("ok");
  });
});
