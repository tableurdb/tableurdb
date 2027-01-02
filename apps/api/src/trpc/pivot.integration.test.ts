/**
 * A pivot table on a dashboard, against a real database: lines by a
 * single select in the order of its options, columns by the month of a
 * date, a sum of exact amounts in each cell, and the totals the engine
 * computes over the rows themselves: a line's mean is no mean of its
 * cells, and a column left out still counts in its line. A view's filter
 * keeps to its rows, and whoever may read the table reads the pivot.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode, type TestBrowser } from "./caller.test-helpers.js";

describe("a pivot table on a dashboard", () => {
  let world: BaseWorld;
  let tableId = "";
  let dashboardId = "";

  /** A pivot made of `config`, and what a reader of it is given. */
  const pivot = async (
    config: Record<string, unknown>,
    reader?: TestBrowser,
  ): Promise<Record<string, unknown>> => {
    const widget = await world.owner.call().dashboards.upsertWidget({
      dashboardId,
      title: "Sales",
      kind: "pivot",
      config: { tableId, ...config },
    });
    return (reader ?? world.owner)
      .call()
      .dashboards.widgetData({ dashboardId, widgetId: widget.id });
  };

  beforeAll(async () => {
    world = await baseWorld("pivot", "Shop");
    const { owner, baseId } = world;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Orders",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          {
            name: "region",
            label: "Region",
            fieldType: "single_select",
            // Not in the alphabet's order: the table keeps the options'.
            config: {
              options: [
                { name: "South", color: "gray" },
                { name: "North", color: "gray" },
              ],
            },
          },
          { name: "day", label: "Day", fieldType: "date" },
          { name: "amount", label: "Amount", fieldType: "number" },
        ],
      })
    ).id;
    const order = (
      region: string | null,
      day: string | null,
      amount: string,
    ) => ({
      title: `${region ?? "?"} ${day ?? "?"}`,
      ...(region ? { region } : {}),
      ...(day ? { day } : {}),
      amount,
    });
    await owner.call().rows.insertMany({
      tableId,
      rows: [
        order("North", "2026-01-05", "10.10"),
        order("North", "2026-01-20", "0.20"),
        order("North", "2026-02-03", "30"),
        order("South", "2026-02-14", "5.55"),
        order("South", null, "1"),
        order(null, "2026-01-31", "2"),
      ],
    });
    dashboardId = (
      await owner.call().dashboards.create({ baseId, name: "Sales" })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("sums each line's rows by month, with the engine's totals", async () => {
    const read = await pivot({
      rowsBy: "region",
      columnsBy: "day",
      columnsPeriod: "month",
      column: "amount",
      fn: "sum",
    });
    expect(read).toEqual({
      kind: "pivot",
      fn: "sum",
      keyTypes: { row: "single_select", column: "date" },
      states: null,
      named: [],
      periods: { row: null, column: "month" },
      // The options' order, then the rows without a region.
      rows: ["South", "North", null],
      // A month named by its first day; the rows without a day last.
      columns: ["2026-01-01", "2026-02-01", null],
      // Exact amounts stay exact: 10.10 and 0.20 make 10.30, 30 stays 30.
      cells: [
        [null, "5.55", "1"],
        ["10.30", "30", null],
        ["2", null, null],
      ],
      rowTotals: ["6.55", "40.30", "2"],
      columnTotals: ["12.30", "35.55", "1"],
      total: "48.85",
      omitted: { rows: 0, columns: 0, more: false },
      alike: { rows: [], columns: [] },
    });
  });

  it("makes lines of the months, and columns of a single select", async () => {
    expect(
      await pivot({
        rowsBy: "day",
        rowsPeriod: "month",
        columnsBy: "region",
        column: "amount",
        fn: "sum",
      }),
    ).toEqual({
      kind: "pivot",
      fn: "sum",
      keyTypes: { row: "date", column: "single_select" },
      states: null,
      named: [],
      periods: { row: "month", column: null },
      rows: ["2026-01-01", "2026-02-01", null],
      columns: ["South", "North", null],
      cells: [
        [null, "10.30", "2"],
        ["5.55", "30", null],
        ["1", null, null],
      ],
      rowTotals: ["12.30", "35.55", "1"],
      columnTotals: ["6.55", "40.30", "2"],
      total: "48.85",
      omitted: { rows: 0, columns: 0, more: false },
      alike: { rows: [], columns: [] },
    });
  });

  it("computes a line's mean over its rows, not over its cells", async () => {
    const read = await pivot({
      rowsBy: "region",
      columnsBy: "day",
      columnsPeriod: "month",
      column: "amount",
      fn: "avg",
    });
    // North: January's mean is 5.15, February's 30; its rows' is 13.43…,
    // not the 17.575 the mean of those two would make.
    const rows = read.rows as Array<string | null>;
    const north = rows.indexOf("North");
    const totals = (read.rowTotals as unknown[]).map(Number);
    expect(totals[north]).toBeCloseTo(40.3 / 3, 10);
    expect(Number(read.total)).toBeCloseTo(48.85 / 6, 10);
  });

  it("counts the rows of each line alone, and keeps to its view's rows", async () => {
    expect(await pivot({ rowsBy: "region" })).toMatchObject({
      keyTypes: { row: "single_select", column: null },
      periods: { row: null, column: null },
      rows: ["South", "North", null],
      columns: [],
      cells: [[], [], []],
      rowTotals: [2, 3, 1],
      columnTotals: [],
      total: 6,
    });
    const view = await world.owner.call().catalog.createView({
      tableId,
      name: "Large",
      viewType: "grid",
      config: {
        filter: {
          conjunction: "and",
          conditions: [{ column: "amount", op: "gte", value: 5 }],
        },
      },
    });
    expect(
      await pivot({ rowsBy: "region", viewId: view.id }, world.viewer),
    ).toMatchObject({
      rows: ["South", "North"],
      rowTotals: [1, 2],
      total: 3,
    });
  });

  it("shows every line and the first fifty columns of a field of many values", async () => {
    const wide = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Tickets",
        columns: [
          { name: "code", label: "Code", fieldType: "text" },
          { name: "team", label: "Team", fieldType: "text" },
        ],
      })
    ).id;
    await world.owner.call().rows.insertMany({
      tableId: wide,
      rows: Array.from({ length: 60 }, (_, index) => ({
        code: `T${String(index + 1).padStart(2, "0")}`,
        team: index % 2 === 0 ? "Blue" : "Red",
      })),
    });
    const read = await pivot({
      tableId: wide,
      rowsBy: "team",
      columnsBy: "code",
    });
    expect(read.rows).toEqual(["Blue", "Red"]);
    expect(read.columns).toHaveLength(50);
    expect((read.columns as string[]).slice(0, 2)).toEqual(["T01", "T02"]);
    expect(read.cells).toEqual([
      Array.from({ length: 50 }, (_, index) => (index % 2 === 0 ? 1 : null)),
      Array.from({ length: 50 }, (_, index) => (index % 2 === 0 ? null : 1)),
    ]);
    // Each line's total counts the columns left out.
    expect(read.rowTotals).toEqual([30, 30]);
    expect(read.total).toBe(60);
    expect(read.omitted).toEqual({ rows: 0, columns: 10, more: false });
  });

  it("shows the last line of as many cells as it reads, and not one past them", async () => {
    const full = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Rounds",
        columns: [
          { name: "line", label: "Line", fieldType: "text" },
          { name: "turn", label: "Turn", fieldType: "text" },
        ],
      })
    ).id;
    const two = (number: number) => String(number).padStart(2, "0");
    const lines = (from: number, to: number) =>
      Array.from({ length: (to - from) * 50 }, (_, index) => ({
        line: `L${two(from + Math.floor(index / 50))}`,
        turn: `T${two(index % 50)}`,
      }));
    for (const from of [0, 10, 20, 30])
      await world.owner
        .call()
        .rows.insertMany({ tableId: full, rows: lines(from, from + 10) });
    const config = { tableId: full, rowsBy: "line", columnsBy: "turn" };
    const read = await pivot(config);
    // 40 lines of 50 columns: 2,000 cells.
    expect(read.rows).toHaveLength(40);
    expect(read.omitted).toEqual({ rows: 0, columns: 0, more: false });
    await world.owner
      .call()
      .rows.insertMany({ tableId: full, rows: lines(40, 41) });
    const past = await pivot(config);
    expect(past.rows).toHaveLength(40);
    expect(past.omitted).toEqual({ rows: 1, columns: 0, more: false });
  });

  it("shows the lines, or the columns, of a field of more values than it reads", async () => {
    const codes = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Parcels",
        columns: [
          { name: "code", label: "Code", fieldType: "text" },
          { name: "team", label: "Team", fieldType: "text" },
        ],
      })
    ).id;
    const code = (index: number) => `P${String(index).padStart(4, "0")}`;
    const add = (from: number, to: number) =>
      world.owner.call().rows.insertMany({
        tableId: codes,
        rows: Array.from({ length: to - from }, (_, index) => ({
          code: code(from + index),
          team: "Blue",
        })),
      });
    for (const from of [0, 500, 1000, 1500]) await add(from, from + 500);
    const byCode = { tableId: codes, rowsBy: "code", columnsBy: "team" };
    const byTeam = { tableId: codes, rowsBy: "team", columnsBy: "code" };
    // 2,000 lines of one cell: all it reads, and all there are.
    const all = await pivot(byCode);
    expect(all.rows).toHaveLength(2000);
    expect(all.omitted).toEqual({ rows: 0, columns: 0, more: false });
    await add(2000, 2001);
    const lines = await pivot(byCode);
    expect(lines.rows).toHaveLength(2000);
    expect((lines.rows as string[]).at(-1)).toBe(code(1999));
    expect((lines.cells as unknown[]).at(-1)).toEqual([1]);
    expect(lines.total).toBe(2001);
    expect(lines.omitted).toEqual({ rows: 1, columns: 0, more: true });
    const across = await pivot(byTeam);
    expect(across.rows).toEqual(["Blue"]);
    expect(across.columns).toEqual(
      Array.from({ length: 50 }, (_, index) => code(index)),
    );
    expect(across.omitted).toEqual({ rows: 0, columns: 1951, more: true });
  });

  it("groups by the month of a formula that gives a date, told as a date", async () => {
    await world.owner.call().catalog.addColumn({
      tableId,
      name: "billed",
      label: "Billed",
      fieldType: "formula",
      formulaSource: "{Day}",
    });
    const read = await pivot({
      rowsBy: "billed",
      rowsPeriod: "month",
      fn: "count_all",
    });
    // Its keys are days: the page reads them as it reads a date's, and
    // offers the week or the month for them.
    expect(read).toMatchObject({
      keyTypes: { row: "date", column: null },
      periods: { row: "month", column: null },
      rows: ["2026-01-01", "2026-02-01", null],
      rowTotals: [3, 2, 1],
    });
  });

  it("refuses a pivot whose columns are its lines, or a measure of no field", async () => {
    const save = (config: Record<string, unknown>) => errorCode(pivot(config));
    expect(await save({ rowsBy: "region", columnsBy: "region" })).toBe(
      "BAD_REQUEST",
    );
    expect(await save({ rowsBy: "region", fn: "sum" })).toBe("BAD_REQUEST");
    expect(await save({ rowsBy: "region", columnsPeriod: "month" })).toBe(
      "BAD_REQUEST",
    );
    // Read where the rows live: a text has no sum, a field gone no lines.
    expect(await save({ rowsBy: "region", column: "title", fn: "sum" })).toBe(
      "invalid_aggregate",
    );
    expect(await save({ rowsBy: "nowhere" })).toBe("unknown_column");
  });
});
