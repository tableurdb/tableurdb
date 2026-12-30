/**
 * The rows a dashboard's figure is worked out from (ADR 0295), read in their
 * own table: as many as the figure counts, whatever its groups are, on the
 * page, in its figures, its file and its print, and no more than the table's
 * rules show their reader.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  choiceOfGroup,
  chosenCondition,
  type FigurePlace,
  figureRows,
  type FilterKind,
  type RowsBehind,
  widgetByDates,
} from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBindings } from "../auth/access.js";
import { withAudit } from "../data/audit-context.js";
import { exportTable } from "../data-transfer.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

const STEPS = ["New", "Talking", "Won, signed"];
const timeZone = "Asia/Tokyo";

describe("the rows behind a figure", () => {
  let world: BaseWorld;
  const ids = { sales: "", clients: "", board: "", large: "" };

  const owner = () => world.owner.call();
  const viewer = () => world.viewer.call();
  const kinds: Record<string, FilterKind> = {
    title: "text",
    region: "text",
    stage: "text",
    tags: "options",
    amount: "number",
    paid: "boolean",
    due: "date",
    seen: "datetime",
    client: "links",
  };
  const widget = async (kind: "metric" | "chart" | "pivot", config: object) => {
    const settings = { tableId: ids.sales, ...config };
    const { id } = await owner().dashboards.upsertWidget({
      dashboardId: ids.board,
      title: "Sales",
      kind,
      config: settings,
    });
    return { id, kind, config: settings };
  };
  const drawn = async (made: { id: string }) =>
    (await owner().dashboards.widgetData({
      dashboardId: ids.board,
      widgetId: made.id,
      timeZone,
    })) as Record<string, unknown> & {
      categories: Array<string | null>;
      series: Array<{
        name: string | null;
        others?: true;
        values: Array<number | null>;
      }>;
    };
  const behindOf = (
    made: { kind: string; config: object },
    place: FigurePlace,
  ) => {
    const rows = figureRows(made, place, {
      fields: Object.entries(kinds).map(([name, kind]) => ({ name, kind })),
      stepsOf: (column) => (column === "stage" ? STEPS : null),
      filter: undefined,
      at: { now: new Date(), timeZone, weekStart: undefined },
    });
    if (!rows) throw new Error("a place expected");
    return rows;
  };
  const opened = async (
    { viewId, behind }: { viewId: string | undefined; behind: RowsBehind },
    who = owner,
  ) =>
    who().rows.read({
      tableId: ids.sales,
      viewId,
      behind,
      timeZone,
      limit: 100,
    });
  const titles = (rows: ReadonlyArray<Record<string, unknown>>) =>
    rows.map((row) => row.title).sort();

  beforeAll(async () => {
    world = await baseWorld("figure_rows", "Shop");
    ids.clients = (
      await owner().catalog.createTable({
        baseId: world.baseId,
        name: "Clients",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    ids.sales = (
      await owner().catalog.createTable({
        baseId: world.baseId,
        name: "Sales",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "region", label: "Region", fieldType: "text" },
          {
            name: "stage",
            label: "Stage",
            fieldType: "single_select",
            options: STEPS,
          },
          {
            name: "tags",
            label: "Tags",
            fieldType: "multi_select",
            options: ["a", "b", "a, b"],
          },
          { name: "amount", label: "Amount", fieldType: "number" },
          { name: "paid", label: "Paid", fieldType: "boolean" },
          { name: "due", label: "Due", fieldType: "date" },
          { name: "seen", label: "Seen", fieldType: "datetime" },
        ],
      })
    ).id;
    await owner().catalog.addRelation({
      tableId: ids.sales,
      name: "client",
      label: "Client",
      kind: "many_to_many",
      targetTableId: ids.clients,
    });
    const { ids: clients } = await owner().rows.insertMany({
      tableId: ids.clients,
      rows: [{ title: "Ada" }, { title: "Bob" }],
    });
    const [ada = "", bob = ""] = clients;
    await owner().rows.insertMany({
      tableId: ids.sales,
      rows: [
        {
          title: "S1",
          region: "North",
          stage: "New",
          tags: ["a", "b"],
          amount: "10.50",
          paid: true,
          due: "2026-06-30",
          // Already July in Tokyo.
          seen: "2026-06-30T20:00:00Z",
          client: [ada],
        },
        {
          title: "S2",
          // Another group than "North", which a filter would find with it.
          region: "north",
          stage: "Talking",
          tags: ["a, b"],
          amount: "10.5",
          due: "2026-06-01",
          seen: "2026-06-30T10:00:00Z",
          client: [ada, bob],
        },
        {
          title: "S3",
          region: "South",
          stage: "Won, signed",
          tags: ["b"],
          amount: "1000",
          paid: true,
          due: "2026-07-01",
        },
        { title: "S4", region: "South", stage: "Won, signed", amount: "20" },
        { title: "S5" },
      ],
    });
    ids.large = (
      await owner().catalog.createView({
        tableId: ids.sales,
        name: "Large",
        viewType: "grid",
        config: {
          filter: {
            conjunction: "and",
            conditions: [{ column: "amount", op: "gt", value: 15 }],
          },
        },
      })
    ).id;
    ids.board = (
      await owner().dashboards.create({ baseId: world.baseId, name: "Week" })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("are as many as each bar counts, whatever its groups are", async () => {
    for (const config of [
      { groupBy: "region" },
      { groupBy: "stage" },
      { groupBy: "tags" },
      { groupBy: "amount" },
      { groupBy: "paid" },
      { groupBy: "client" },
      { groupBy: "due" },
      { groupBy: "due", period: "month" },
      { groupBy: "seen" },
      { groupBy: "seen", period: "month" },
      { groupBy: "seen", period: "week", seriesBy: "paid" },
      { groupBy: "stage", seriesBy: "region" },
      { groupBy: "region", seriesBy: "region" },
      { groupBy: "region", viewId: ids.large },
      { groupBy: "stage", chartType: "funnel" },
    ]) {
      const made = await widget("chart", config);
      const { categories, series } = await drawn(made);
      expect(categories.length).toBeGreaterThan(0);
      for (const [at, key] of categories.entries()) {
        for (const { name, values } of series) {
          const place: FigurePlace = {
            key,
            ...("seriesBy" in config ? { series: name } : {}),
          };
          const { total } = await opened(behindOf(made, place)).catch(
            (error: unknown) => {
              throw new Error(JSON.stringify([config, place]), {
                cause: error,
              });
            },
          );
          expect(
            total,
            `${JSON.stringify(config)} ${JSON.stringify(place)}`,
          ).toBe(values[at] ?? 0);
        }
      }
    }
  });

  it("are those of the dates its reader asks for, and as many", async () => {
    const fields = Object.entries(kinds).map(([name, kind]) => ({
      name,
      kind,
    }));
    const asked = async (
      kind: "chart" | "pivot",
      config: object,
      dates: "week" | "month",
    ) => {
      const made = await widget(kind, config);
      const read = await owner().dashboards.widgetData({
        dashboardId: ids.board,
        widgetId: made.id,
        timeZone,
        dates,
      });
      return { read, made: widgetByDates(made, dates, fields) };
    };
    const monthly = { groupBy: "due", period: "month" };
    const { read, made } = await asked("chart", monthly, "week");
    if (read.kind !== "chart") throw new Error("a chart expected");
    expect(read.period).toBe("week");
    // The first and the last day of June are of weeks a month apart.
    expect(read.categories).toEqual([
      "2026-06-01",
      "2026-06-08",
      "2026-06-15",
      "2026-06-22",
      "2026-06-29",
      null,
    ]);
    expect(read.series[0]?.values).toEqual([1, 0, 0, 0, 2, 2]);
    for (const [at, key] of read.categories.entries()) {
      const { total } = await opened(behindOf(made, { key }));
      expect(total, String(key)).toBe(read.series[0]?.values[at]);
    }

    const pivot = { rowsBy: "region", columnsBy: "due", fn: "count_all" };
    const { read: table, made: byMonth } = await asked("pivot", pivot, "month");
    expect(table).toMatchObject({
      periods: { row: null, column: "month" },
      columns: ["2026-06-01", "2026-07-01", null],
    });
    if (table.kind !== "pivot") throw new Error("a pivot table expected");
    for (const [at, series] of table.columns.entries()) {
      const { total } = await opened(behindOf(byMonth, { series }));
      expect(total, String(series)).toBe(table.columnTotals[at]);
    }
    // One that groups no date is what it was.
    const { read: plain } = await asked("chart", { groupBy: "region" }, "week");
    expect(plain).toMatchObject({ period: null });
  });

  it("are as many once its group is chosen in the dashboard's filter", async () => {
    const total = await widget("metric", { fn: "count_all", column: "title" });
    const found: Record<string, number> = {};
    for (const config of [
      { groupBy: "region" },
      { groupBy: "stage" },
      { groupBy: "paid" },
      { groupBy: "due" },
      { groupBy: "due", period: "month" as const },
      { groupBy: "seen" },
      { groupBy: "seen", period: "week" as const },
      { groupBy: "seen", period: "quarter" as const },
      { groupBy: "tags" },
      { groupBy: "client" },
      { groupBy: "amount" },
    ]) {
      const { groupBy: name, period } = config;
      const { categories, series } = await drawn(await widget("chart", config));
      const field = {
        name,
        kind: kinds[name] ?? "text",
        fieldType: name === "stage" ? "single_select" : (kinds[name] ?? ""),
        targetTableId: ids.clients,
      };
      const said = `${name} ${period ?? ""}`.trim();
      found[said] = 0;
      for (const [at, key] of categories.entries()) {
        const choice = choiceOfGroup([field], field, key, period);
        if (!choice) continue;
        found[said] += 1;
        const condition = chosenCondition(field, choice);
        if (!condition) throw new Error("a condition expected");
        const read = await owner().dashboards.widgetData({
          dashboardId: ids.board,
          widgetId: total.id,
          timeZone,
          filter: { conjunction: "and", conditions: [condition] },
        });
        expect(
          read.kind === "metric" && Number(read.value),
          `${said} ${key}`,
        ).toBe(series[0]?.values[at]);
      }
    }
    // Every group but the empty one, and none of a list, a link or a number.
    expect(found).toEqual({
      region: 3,
      stage: 3,
      paid: 2,
      due: 31,
      "due month": 2,
      seen: 2,
      "seen week": 1,
      "seen quarter": 2,
      tags: 0,
      client: 0,
      amount: 0,
    });
  });

  it("tells apart what a filter finds together", async () => {
    const made = await widget("chart", { groupBy: "region" });
    const rows = async (key: string | null) =>
      titles((await opened(behindOf(made, { key }))).rows);
    expect(await rows("North")).toEqual(["S1"]);
    expect(await rows("north")).toEqual(["S2"]);
    expect(await rows(null)).toEqual(["S5"]);
    expect(await rows("nowhere")).toEqual([]);
  });

  it("are those of each bin of a histogram", async () => {
    const made = await widget("chart", {
      chartType: "histogram",
      column: "amount",
      bins: 4,
    });
    const read = await drawn(made);
    const bounds = read.bounds as { lo: number; hi: number };
    const counts = read.series[0]?.values ?? [];
    expect(counts).toEqual([3, 0, 0, 1]);
    for (const [at, count] of counts.entries()) {
      const place = { bin: { at, of: counts.length, ...bounds } };
      expect((await opened(behindOf(made, place))).total).toBe(count);
    }
  });

  it("are those of each cell of a pivot table, and of its totals", async () => {
    const made = await widget("pivot", {
      rowsBy: "stage",
      columnsBy: "due",
      columnsPeriod: "month",
    });
    const read = (await owner().dashboards.widgetData({
      dashboardId: ids.board,
      widgetId: made.id,
      timeZone,
    })) as unknown as {
      rows: Array<string | null>;
      columns: Array<string | null>;
      cells: unknown[][];
      rowTotals: unknown[];
      columnTotals: unknown[];
      total: unknown;
    };
    const count = async (place: FigurePlace) =>
      (await opened(behindOf(made, place))).total;
    for (const [line, key] of read.rows.entries()) {
      expect(await count({ key })).toBe(Number(read.rowTotals[line]));
      for (const [column, series] of read.columns.entries()) {
        expect(await count({ key, series })).toBe(
          Number(read.cells[line]?.[column] ?? 0),
        );
      }
    }
    for (const [column, series] of read.columns.entries()) {
      expect(await count({ series })).toBe(Number(read.columnTotals[column]));
    }
    expect(await count({})).toBe(Number(read.total));
  });

  it("are those alone that a figure counts", async () => {
    for (const [fn, column, found] of [
      ["sum", "amount", ["S1", "S2", "S3", "S4", "S5"]],
      ["count_empty", "due", ["S4", "S5"]],
      ["percent_filled", "due", ["S1", "S2", "S3"]],
      ["checked", "paid", ["S1", "S3"]],
      ["unchecked", "paid", ["S2", "S4", "S5"]],
    ] as const) {
      const made = await widget("metric", { fn, column });
      const { rows } = await opened(behindOf(made, {}));
      expect(titles(rows), fn).toEqual(found);
    }
  });

  it("are those of the figure's view, whichever view shows them", async () => {
    const view = async (name: string, config: object) =>
      (
        await owner().catalog.createView({
          tableId: ids.sales,
          name,
          viewType: "grid",
          config,
        })
      ).id;
    const south = {
      conjunction: "and" as const,
      conditions: [{ column: "region", op: "is" as const, value: "South" }],
    };
    // A figure reads a filter its view sets aside, and a view's own search.
    const aside = await view("Aside", { filter: south, filtersDisabled: true });
    const found = await view("Found", { search: "S1" });
    for (const [viewId, rows] of [
      [ids.large, ["S3", "S4"]],
      [aside, ["S3", "S4"]],
      [found, ["S1"]],
    ] as const) {
      const made = await widget("metric", {
        fn: "count_all",
        column: "title",
        viewId,
      });
      const { value } = await drawn(made);
      expect(Number(value)).toBe(rows.length);
      const { behind } = behindOf(made, {});
      for (const shown of [viewId, undefined]) {
        const read = await opened({ viewId: shown, behind });
        expect(titles(read.rows)).toEqual(rows);
      }
      // Searched there, they are still among those of the figure.
      const { rows: searched } = await owner().rows.read({
        tableId: ids.sales,
        viewId,
        behind,
        search: "S",
        timeZone,
        limit: 100,
      });
      expect(titles(searched)).toEqual(rows);
      const print = await owner().rows.print({
        tableId: ids.sales,
        behind,
        timeZone,
      });
      expect(titles(print.rows)).toEqual(rows);
    }
    // What the view they are shown in searches for is none of the figure's.
    const all = await widget("metric", { fn: "count_all", column: "title" });
    const { value: whole } = await drawn(all);
    const { behind: every } = behindOf(all, {});
    const listed = await opened({ viewId: found, behind: every });
    expect(listed.rows).toHaveLength(Number(whole));
    const { rows: searching } = await owner().rows.read({
      tableId: ids.sales,
      viewId: found,
      timeZone,
      limit: 100,
    });
    expect(titles(searching)).toEqual(["S1"]);
    // Under a view of another filter, those that both keep.
    const { behind: large } = behindOf(
      await widget("metric", {
        fn: "count_all",
        column: "title",
        viewId: ids.large,
      }),
      {},
    );
    const under = await view("Third", {
      filter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is", value: "S3" }],
      },
    });
    const both = await opened({ viewId: under, behind: large });
    expect(titles(both.rows)).toEqual(["S3"]);
    // One whose filter does not read gives none of them, as its figure does.
    const gone = await view("Gone", { filter: south });
    await owner().catalog.updateView({ viewId: gone, patch: { filter: null } });
    await withAudit(world.db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx
        .updateTable("views")
        .set({
          config: {
            filter: {
              conjunction: "and",
              conditions: [{ column: "nowhere", op: "is", value: "x" }],
            },
          },
        })
        .where("id", "=", gone)
        .execute(),
    );
    const read = (viewId: string) =>
      errorCode(
        owner().rows.read({
          tableId: ids.sales,
          behind: { viewId },
          timeZone,
          limit: 10,
        }),
      );
    expect(await read(gone)).toBe("invalid_filter");
    expect(await read(ids.sales)).toBe("unknown_view");
  });

  it("are found by what a list is read as: its names, its numbers", async () => {
    await owner().catalog.addColumn({
      tableId: ids.clients,
      name: "rate",
      label: "Rate",
      fieldType: "number",
    });
    const { ids: people } = await owner().rows.insertMany({
      tableId: ids.clients,
      rows: [
        { title: "Cleo", rate: "10.50" },
        { title: "Cleo", rate: "10.5" },
        { rate: "7.00" },
      ],
    });
    const [one = "", two = "", bare = ""] = people;
    const deals = (
      await owner().catalog.createTable({
        baseId: world.baseId,
        name: "Deals",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    await owner().catalog.addRelation({
      tableId: deals,
      name: "client",
      label: "Client",
      kind: "many_to_many",
      targetTableId: ids.clients,
    });
    const { name: rate } = await owner().catalog.addLookup({
      tableId: deals,
      label: "Rate",
      relation: "client",
      target: "rate",
    });
    await owner().rows.insertMany({
      tableId: deals,
      rows: [
        { title: "D1", client: [one] },
        { title: "D2", client: [two] },
        { title: "D3", client: [bare] },
        { title: "D4" },
        { title: "D5", client: [one, bare] },
      ],
    });
    const count = async (column: string, key: string | null) =>
      (
        await owner().rows.read({
          tableId: deals,
          behind: { groups: [{ column, keys: [key] }] },
          timeZone,
          limit: 100,
        })
      ).total;
    for (const column of ["client", rate]) {
      const made = await widget("chart", { tableId: deals, groupBy: column });
      const { categories, series } = await drawn(made);
      expect(categories).toContain(column === "client" ? "Cleo" : "10.5");
      for (const [at, key] of categories.entries()) {
        expect(await count(column, key), `${column} ${String(key)}`).toBe(
          series[0]?.values[at],
        );
      }
    }
    // Two clients of one name are two lines of a pivot table: it says so.
    const lines = await widget("pivot", { tableId: deals, rowsBy: "client" });
    expect(await drawn(lines)).toMatchObject({
      alike: { rows: ["Cleo", null], columns: [] },
    });
  });

  it("hold in the page's place, figures, print and file", async () => {
    const made = await widget("chart", { groupBy: "region" });
    const { behind } = behindOf(made, { key: "South" });
    const asked = { tableId: ids.sales, behind, timeZone };
    const { rows } = await owner().rows.read({ ...asked, limit: 10 });
    const second = rows[1]?.id ?? "";
    expect(await owner().rows.place({ ...asked, rowId: second })).toMatchObject(
      { before: 1 },
    );
    const { values } = await owner().rows.aggregate({
      ...asked,
      items: [{ column: "amount", fn: "sum" }],
    });
    expect(Number(values[0])).toBe(1020);
    expect(titles((await owner().rows.print(asked)).rows)).toEqual([
      "S3",
      "S4",
    ]);
    const folder = await mkdtemp(join(tmpdir(), "figure-rows-"));
    try {
      const path = join(folder, "sales.csv");
      const written = await exportTable(
        { db: world.db },
        {
          userId: world.ownerId,
          bindings: await loadBindings(world.db, world.ownerId),
        },
        await world.db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", ids.sales)
          .executeTakeFirstOrThrow(),
        { format: "csv", behind, timeZone },
        { path, maxRows: 100 },
      );
      expect(written.rows).toBe(2);
      expect(await readFile(path, "utf8")).not.toContain("S1");
    } finally {
      await rm(folder, { recursive: true });
    }
  });

  it("are refused when a key, a field or a bin does not read", async () => {
    const read = (behind: RowsBehind) =>
      errorCode(
        owner().rows.read({ tableId: ids.sales, limit: 10, timeZone, behind }),
      );
    const group = (column: string, key: string) =>
      read({ groups: [{ column, keys: [key] }] });
    expect(await group("nothing", "x")).toBe("unknown_column");
    expect(await group("paid", "maybe")).toBe("invalid_arguments");
    expect(await group("due", "June")).toBe("invalid_arguments");
    const bin = { lo: 0, hi: 1, bins: 2, at: 0 };
    expect(await read({ bin: { column: "region", ...bin } })).toBe(
      "invalid_column",
    );
    expect(await read({ bin: { column: "nothing", ...bin } })).toBe(
      "unknown_column",
    );
  });

  it("are no more than the table's rules show their reader", async () => {
    const rule = (more: object) =>
      owner().catalog.setTableAcl({
        tableId: ids.sales,
        userId: world.viewerId,
        rowFilter: null,
        columns: [],
        ...more,
      });
    const made = await widget("chart", { groupBy: "region" });
    const seen = async (key: string | null) =>
      titles((await opened(behindOf(made, { key }), viewer)).rows);
    expect(await seen("South")).toEqual(["S3", "S4"]);
    await owner().catalog.setTableRole({
      tableId: ids.sales,
      userId: world.viewerId,
      role: "viewer",
    });
    // From here on the viewer holds a role on the table, not on the base.
    await withAudit(world.db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx
        .deleteFrom("attributions")
        .where("userId", "=", world.viewerId)
        .where("scope", "=", "base")
        .execute(),
    );
    await rule({
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "title", op: "is", value: "S4" }],
      },
    });
    expect(await seen("South")).toEqual(["S4"]);
    // Nothing is told of a field hidden from them: it holds nothing.
    await rule({ columns: [{ column: "region", access: "hide" }] });
    expect(await seen("South")).toEqual([]);
    expect(await seen(null)).toHaveLength(5);
  });
});
