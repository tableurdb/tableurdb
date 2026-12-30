/**
 * A dashboard's figure beside the one of the period before (ADR 0296), against
 * a real database: both stop at the same day, and at the same hour where the
 * dates have one; what is chosen in the dashboard's filters takes the period's
 * place, in the app and on a link; and each opens the rows it counts.
 */
import {
  type DashboardChoices,
  dashboardFilterOn,
  dayInZone,
  type FilterKind,
  figureRows,
  plusDays,
} from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode, plainBrowsers } from "./caller.test-helpers.js";

const HOUR = 3_600_000;
/** A zone where it is noon or so: an hour before or after is of the same day. */
const noonZone = () => {
  const ahead = 12 - new Date().getUTCHours();
  // Written the other way round: `Etc/GMT-3` is three hours ahead.
  return ahead === 0
    ? "UTC"
    : `Etc/GMT${ahead > 0 ? "-" : "+"}${String(Math.abs(ahead))}`;
};

describe("a figure beside the one before", () => {
  const timeZone = noonZone();
  const now = Date.now();
  const today = dayInZone(new Date(now), timeZone);
  const kinds: Record<string, FilterKind> = {
    title: "text",
    amount: "number",
    due: "date",
    seen: "datetime",
  };
  let world: BaseWorld;
  let nobody: ReturnType<ReturnType<typeof plainBrowsers>>;
  let tableId = "";
  let dashboardId = "";

  const owner = () => world.owner.call();
  const figure = async (config: object) => {
    const settings = { tableId, column: "amount", fn: "sum", ...config };
    const { id } = await owner().dashboards.upsertWidget({
      dashboardId,
      title: "Sales",
      kind: "metric",
      config: settings,
    });
    return { id, kind: "metric", config: settings };
  };
  /** As the page asks it, and the rows it opens on either figure. */
  const read = async (config: object, choices: DashboardChoices = {}) => {
    const made = await figure(config);
    const { dashboard } = await owner().dashboards.get({ dashboardId });
    const fields = Object.entries(kinds).map(([name, kind]) => ({
      name,
      kind,
      fieldType: kind,
    }));
    const { filter, chosen } = dashboardFilterOn(dashboard.filters, choices, {
      id: tableId,
      fields,
      datedBy: "datedBy" in config ? String(config.datedBy) : undefined,
    });
    const data = await owner().dashboards.widgetData({
      dashboardId,
      widgetId: made.id,
      timeZone,
      filter,
      chosen,
    });
    if (data.kind !== "metric") throw new Error("a figure expected");
    const behind = async (before?: true) => {
      const rows = figureRows(made, before ? { before } : {}, {
        fields,
        stepsOf: () => null,
        filter,
        chosen,
        at: { now: new Date(), timeZone, weekStart: undefined },
      });
      if (!rows) return null;
      const page = await owner().rows.read({
        tableId,
        behind: rows.behind,
        timeZone,
        limit: 100,
      });
      return page.rows.map((row) => row.title).sort();
    };
    return {
      value: Number(data.value),
      was: data.compared?.before && Number(data.compared.before.value),
      compared: data.compared,
      rows: await behind(),
      before: await behind(true),
    };
  };

  beforeAll(async () => {
    world = await baseWorld("figure_compared", "Shop");
    nobody = plainBrowsers(() => world.db)();
    const { baseId } = world;
    tableId = (
      await owner().catalog.createTable({
        baseId,
        name: "Sales",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "due", label: "Due", fieldType: "date" },
          { name: "seen", label: "Seen", fieldType: "datetime" },
        ],
      })
    ).id;
    const at = (hours: number) => new Date(now + hours * HOUR).toISOString();
    await owner().rows.insertMany({
      tableId,
      rows: [
        { title: "now", amount: 1, due: today, seen: at(-1) },
        { title: "later", amount: 2, due: plusDays(today, 1), seen: at(1) },
        { title: "was", amount: 4, due: plusDays(today, -1), seen: at(-25) },
        { title: "was later", amount: 8, seen: at(-23) },
        { title: "long ago", amount: 16, due: plusDays(today, -2) },
        { title: "march", amount: 32, due: "2025-03-31" },
        { title: "february", amount: 64, due: "2025-02-28" },
        { title: "march before", amount: 128, due: "2024-03-01" },
        { title: "undated", amount: 256 },
      ],
    });
    dashboardId = (await owner().dashboards.create({ baseId, name: "Shop" }))
      .id;
    await owner().dashboards.update({
      dashboardId,
      filters: [
        { id: "when", label: "When", fields: [{ tableId, column: "due" }] },
        { id: "what", label: "What", fields: [{ tableId, column: "title" }] },
      ],
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("is of its days, each opening the rows it counts", async () => {
    const yesterday = plusDays(today, -1);
    expect(await read({ datedBy: "due", period: "day" })).toEqual({
      value: 1,
      was: 4,
      compared: {
        days: { from: today, until: today },
        own: true,
        before: {
          days: { from: yesterday, until: yesterday },
          toTheHour: false,
          value: "4",
        },
      },
      rows: ["now"],
      before: ["was"],
    });
    // One that is not compared says every row, and nothing before.
    expect(await read({})).toMatchObject({
      value: 511,
      compared: undefined,
      before: null,
    });
  });

  it("stops at this hour where its dates have one", async () => {
    expect(await read({ datedBy: "seen", period: "day" })).toMatchObject({
      value: 1,
      was: 4,
      compared: { before: { toTheHour: true } },
      rows: ["now"],
      before: ["was"],
    });
  });

  it("is of the period chosen in the dashboard's filters, with the others", async () => {
    const config = { datedBy: "due", period: "day" };
    const march = { from: "2025-03-01", until: "2025-03-31" };
    expect(await read(config, { when: march })).toMatchObject({
      value: 32,
      was: 64,
      compared: {
        days: march,
        // What is set for a day says nothing of these thirty-one.
        own: false,
        before: { days: { from: "2025-01-29", until: "2025-02-28" } },
      },
      rows: ["march"],
      before: ["february"],
    });
    expect(
      await read({ ...config, against: "year_before" }, { when: march }),
    ).toMatchObject({ value: 32, was: 128, before: ["march before"] });
    expect(
      await read(config, { when: march, what: { text: "mar" } }),
    ).toMatchObject({ value: 32, was: 0, before: [] });
    // With no first day, nothing says how long the one before is.
    expect(await read(config, { when: { until: "2024-12-31" } })).toMatchObject(
      { value: 128, was: null, rows: ["march before"], before: null },
    );
    // By another date than the filter's: a condition on both.
    expect(
      await read({ datedBy: "seen", period: "day" }, { when: march }),
    ).toMatchObject({ value: 0, was: 0 });
  });

  it("refuses a period chosen for a figure that has none, and a date that is no more", async () => {
    const whole = await figure({});
    const chosen = { period: "this_month" } as const;
    const ask = (widgetId: string, more: object = {}) =>
      errorCode(
        owner().dashboards.widgetData({ dashboardId, widgetId, ...more }),
      );
    expect(await ask(whole.id, { chosen })).toBe("invalid_arguments");
    for (const [datedBy, said] of [
      ["title", "figure_without_date"],
      ["nowhere", "unknown_column"],
    ] as const) {
      const made = await figure({ datedBy, period: "month" });
      expect(await ask(made.id), datedBy).toBe(said);
    }
  });

  it("refuses the days chosen as a condition, asked before it had a period", async () => {
    const made = await figure({ datedBy: "due", period: "month" });
    const ask = (column: string) =>
      errorCode(
        owner().dashboards.widgetData({
          dashboardId,
          widgetId: made.id,
          filter: {
            conjunction: "and",
            conditions: [
              {
                conjunction: "or",
                conditions: [{ column, op: "is_not_empty" }],
              },
            ],
          },
        }),
      );
    expect(await ask("due")).toBe("invalid_arguments");
    expect(await ask("seen")).toBe("ok");
  });

  it("is withheld from who is not shown its date, though it counts rows", async () => {
    // A rule on the table reaches who is given the table itself.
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
          .values({
            userId: world.viewerId,
            role: "viewer" as const,
            scope: "table" as const,
            scopeId: tableId,
          })
          .execute();
      },
    );
    const made = await figure({
      fn: "count_all",
      datedBy: "seen",
      period: "day",
    });
    const asked = () =>
      world.viewer.call().dashboards.widgetData({
        dashboardId,
        widgetId: made.id,
        timeZone,
      });
    expect(await asked()).toMatchObject({ kind: "metric", value: 1 });
    await owner().catalog.setTableAcl({
      tableId,
      userId: world.viewerId,
      rowFilter: null,
      columns: [{ column: "seen", access: "hide" }],
    });
    expect(await asked()).toEqual({ kind: "withheld" });
  });

  it("is the same on a link, by what its visitor chooses", async () => {
    const made = await figure({ datedBy: "due", period: "day" });
    const { token } = await owner().catalog.createDashboardShare({
      dashboardId,
    });
    const visited = (choices: DashboardChoices) =>
      nobody.call().share.dashboardWidget({
        token,
        widgetId: made.id,
        choices,
        timeZone,
      });
    expect(await visited({})).toMatchObject({
      value: "1",
      compared: { before: { value: "4" } },
    });
    expect(
      await visited({ when: { from: "2025-03-01", until: "2025-03-31" } }),
    ).toMatchObject({ value: "32", compared: { before: { value: "64" } } });
  });
});
