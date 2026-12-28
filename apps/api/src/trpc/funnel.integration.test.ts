/**
 * A funnel on a dashboard, against a real database: the options of a list
 * as its steps, each with the rows that reached it; a view's filter keeps
 * to its rows; the states of a circuit are steps too; and the options of a
 * list its reader may not see are told to no one it is hidden from.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode, type TestBrowser } from "./caller.test-helpers.js";

const STAGES = ["Lead", "Qualified", "Quoted", "Won", "Lost"];

describe("a funnel on a dashboard", () => {
  let world: BaseWorld;
  let tableId = "";
  let dashboardId = "";
  const rowIds: string[] = [];

  /** A funnel made of `config`, by its id. */
  const funnel = async (config: Record<string, unknown>) => {
    const widget = await world.owner.call().dashboards.upsertWidget({
      dashboardId,
      title: "Funnel",
      kind: "chart",
      config: { tableId, chartType: "funnel", ...config },
    });
    return widget.id;
  };
  const read = (widgetId: string, reader: TestBrowser = world.owner) =>
    reader.call().dashboards.widgetData({ dashboardId, widgetId });

  beforeAll(async () => {
    world = await baseWorld("funnel", "Sales");
    const { owner, baseId } = world;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Deals",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "amount", label: "Amount", fieldType: "number" },
          {
            name: "stage",
            label: "Stage",
            fieldType: "single_select",
            config: {
              options: STAGES.map((name) => ({ name, color: "gray" })),
            },
          },
        ],
      })
    ).id;
    // None stands at "Quoted"; one deal has no stage.
    const deals: ReadonlyArray<[stage: string | null, amount: string | null]> =
      [
        ["Lead", "10"],
        ["Lead", "20.5"],
        ["Qualified", null],
        ["Won", "40"],
        ["Won", "2"],
        ["Lost", "300"],
        [null, "1000"],
      ];
    for (const [stage, amount] of deals) {
      rowIds.push(
        (
          await owner.call().rows.insert({
            tableId,
            values: { title: "A deal", stage, amount },
          })
        ).id,
      );
    }
    dashboardId = (
      await owner.call().dashboards.create({ baseId, name: "Sales" })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("counts at each option the rows that stand there and those past it", async () => {
    const id = await funnel({ groupBy: "stage" });
    const drawn = {
      kind: "chart",
      chartType: "funnel",
      fn: "count_all",
      keyTypes: { category: "single_select", series: null },
      states: null,
      named: [],
      bounds: null,
      sideBySide: false,
      period: null,
      categories: STAGES,
      // The deal without a stage is at no step.
      series: [{ name: "", values: [6, 4, 3, 3, 1] }],
      omitted: { categories: 0, series: 0 },
      total: null,
    };
    expect(await read(id)).toEqual(drawn);
    // Whoever may read the table reads its funnel.
    expect(await read(id, world.viewer)).toEqual(drawn);
  });

  it("keeps to the rows of its view, and adds a field up", async () => {
    const { id: viewId } = await world.owner.call().catalog.createView({
      tableId,
      name: "Not lost",
      viewType: "grid",
      config: {
        filter: {
          conjunction: "and",
          conditions: [{ column: "stage", op: "is_not", value: "Lost" }],
        },
      },
    });
    expect(
      await read(await funnel({ groupBy: "stage", viewId })),
    ).toMatchObject({ series: [{ name: "", values: [5, 3, 2, 2, null] }] });
    expect(
      await read(
        await funnel({ groupBy: "stage", viewId, column: "amount", fn: "sum" }),
      ),
    ).toMatchObject({
      series: [{ name: "", values: [72.5, 42, 42, 42, null] }],
    });
  });

  it("takes the states of the rows' circuit for steps", async () => {
    await world.owner.call().catalog.addColumn({
      tableId,
      name: "state",
      label: "State",
      fieldType: "row_state",
    });
    await world.owner.call().rows.transition({
      tableId,
      rowId: rowIds[0] ?? "",
      transitionKey: "submit",
    });
    const drawn = await read(await funnel({ groupBy: "state" }));
    expect(drawn).toMatchObject({
      keyTypes: { category: "row_state" },
      series: [{ name: "", values: [7, 1, null, null] }],
    });
    expect(drawn).toHaveProperty("categories.0", "draft");
    expect(drawn).toHaveProperty("states.0.key", "draft");
  });

  it("draws no funnel by a field that has no steps", async () => {
    const id = await funnel({ groupBy: "title" });
    expect(await errorCode(read(id))).toBe("no_funnel_steps");
    expect(
      await errorCode(
        funnel({ groupBy: "stage", fn: "avg", column: "amount" }),
      ),
    ).toBe("BAD_REQUEST");
  });

  it("tells no option of a list hidden from its reader", async () => {
    const id = await funnel({ groupBy: "stage" });
    const owner = world.owner.call();
    await owner.catalog.splitBaseRole({
      baseId: world.baseId,
      userId: world.viewerId,
    });
    await owner.catalog.setTableAcl({
      tableId,
      userId: world.viewerId,
      rowFilter: null,
      columns: [{ column: "stage", access: "hide" }],
    });
    const withheld = await read(id, world.viewer);
    expect(withheld).toMatchObject({
      keyTypes: { category: null, series: null },
      categories: [],
      series: [{ name: "", values: [] }],
    });
    for (const stage of STAGES) {
      expect(JSON.stringify(withheld)).not.toContain(stage);
    }
    expect(await read(id)).toMatchObject({ categories: STAGES });
  });
});
