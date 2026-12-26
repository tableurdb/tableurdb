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

  it("deletes a dashboard and its widgets, and leaves the others", async () => {
    const kept = await dashboard("Kept board");
    const gone = await dashboard("Old board");
    const widget = await gone.widget("Total");
    expect(
      await owner.call().dashboards.delete({ dashboardId: gone.id }),
    ).toEqual({ ok: true });
    expect(await names()).toEqual(["Kept board"]);
    expect(
      await errorCode(owner.call().dashboards.get({ dashboardId: gone.id })),
    ).toBe("unknown_dashboard");
    const left = await db
      .selectFrom("dashboardWidgets")
      .select("id")
      .where("id", "=", widget.id)
      .execute();
    expect(left).toEqual([]);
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
});
