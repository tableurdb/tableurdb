/**
 * A chart and a pivot table over a field whose name is one the statement
 * gives its own columns (`k0` and `k1`, the groups' keys; `s0`, their
 * order): a field labelled "K1" is measured and grouped by as any other.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";

describe("a dashboard over fields named as a statement's columns", () => {
  let world: BaseWorld;
  let tableId = "";
  let dashboardId = "";

  const read = async (
    kind: "chart" | "pivot",
    config: Record<string, unknown>,
  ) => {
    const call = world.owner.call();
    const widget = await call.dashboards.upsertWidget({
      dashboardId,
      title: "Named",
      kind,
      config: { tableId, ...config },
    });
    return (await call.dashboards.widgetData({
      dashboardId,
      widgetId: widget.id,
      timeZone: "UTC",
    })) as Record<string, unknown>;
  };

  const NAMES = ["k0", "k1", "s0", "a0"];

  beforeAll(async () => {
    world = await baseWorld("field_names", "Shop");
    const { owner, baseId } = world;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Quarters",
        columns: [
          { name: "team", label: "Team", fieldType: "text" },
          { name: "kind", label: "Kind", fieldType: "text" },
          ...NAMES.map((name) => ({
            name,
            label: name.toUpperCase(),
            fieldType: "number" as const,
          })),
        ],
      })
    ).id;
    const row = (team: string, kind: string, value: number) => ({
      team,
      kind,
      ...Object.fromEntries(NAMES.map((name) => [name, value])),
    });
    await owner.call().rows.insertMany({
      tableId,
      rows: [row("a", "x", 1), row("a", "y", 2), row("b", "x", 4)],
    });
    dashboardId = (
      await owner.call().dashboards.create({ baseId, name: "Named" })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it.each(NAMES)("measures %s by group", async (column) => {
    expect(
      await read("chart", { groupBy: "team", column, fn: "sum" }),
    ).toMatchObject({ categories: ["a", "b"], series: [{ values: [3, 4] }] });
    expect(
      await read("chart", {
        groupBy: "team",
        secondColumn: column,
        secondFn: "avg",
      }),
    ).toMatchObject({
      series: [{ values: [2, 1] }],
      second: { fn: "avg", values: [1.5, 4] },
    });
    expect(
      await read("chart", {
        groupBy: "team",
        seriesBy: "kind",
        column,
        fn: "sum",
      }),
    ).toMatchObject({
      series: [
        { name: "x", values: [1, 4] },
        { name: "y", values: [2, null] },
      ],
    });
    const pivot = await read("pivot", {
      rowsBy: "team",
      columnsBy: "kind",
      column,
      fn: "sum",
    });
    expect(pivot.rows).toHaveLength(2);
  });

  it.each(NAMES)("groups by %s", async (column) => {
    expect(await read("chart", { groupBy: column })).toMatchObject({
      categories: ["1", "2", "4"],
    });
    const pivot = await read("pivot", { rowsBy: column, columnsBy: "team" });
    expect(pivot.rows).toHaveLength(3);
  });
});
