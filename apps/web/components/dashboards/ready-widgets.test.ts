import {
  createDashboardInputSchema,
  type FieldType,
  NAME_CHARS,
} from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { readyName, readyWidgets } from "./ready-widgets";

const TABLE = "0197a6c2-0000-7000-8000-000000000001";
const BASE = "0197a6c2-0000-7000-8000-000000000002";

const of = (
  name: string,
  kind: string,
  fieldType: FieldType,
  patch: Record<string, unknown> = {},
) =>
  ({
    name,
    label: name,
    kind,
    fieldType,
    config: {},
    ...patch,
  }) as unknown as CatalogColumn;

const NAME = of("name", "text", "text", { isPrimary: true });
const AMOUNT = of("amount", "number", "number");
const STAGE = of("stage", "select", "single_select");
const DUE = of("due", "date", "date");

const ready = (...columns: CatalogColumn[]) =>
  readyWidgets(
    { id: TABLE, name: "Orders", columns },
    {
      measure: (fn) => fn,
      by: (table, field) => `${table} by ${field}`,
    },
    "en",
  );

const drawn = (...columns: CatalogColumn[]) =>
  ready(...columns).map(({ kind, config }) => {
    const { tableId: _tableId, ...rest } = config;
    return { kind, ...rest };
  });

describe("readyWidgets", () => {
  it("counts the rows of a table that has nothing else to say", () => {
    const counted = expect.objectContaining({
      kind: "metric",
      fn: "count_all",
    });
    expect(drawn(NAME)).toEqual([counted]);
    // Its number names the row: it is not one to add up.
    expect(drawn({ ...AMOUNT, isPrimary: true })).toEqual([counted]);
    expect(drawn(NAME, of("id", "number", "autonumber"))).toHaveLength(1);
    // Nor is a key that names another row, a year, or one kept beside a
    // client's table, which its database cannot add up.
    for (const key of [
      { label: "id" },
      { label: "ID" },
      { label: "region_id" },
      { label: "Region id" },
      { label: "regionId" },
      { label: "Year", config: { number: { thousands: false } } },
      { label: "Budget", controlPlane: true },
    ]) {
      expect(drawn(NAME, { ...AMOUNT, ...key }), key.label).toEqual([counted]);
    }
    expect(drawn(NAME, { ...AMOUNT, label: "Paid" })).toHaveLength(3);
    // One that computes nothing any more has nothing to draw.
    expect(drawn(NAME, { ...AMOUNT, error: "Unknown field" })).toEqual([
      counted,
    ]);
    // No field at all, or none shown: the page is empty.
    expect(drawn()).toEqual([]);
  });

  it("adds its amounts up, and averages what a sum says nothing of", () => {
    const figures = (...columns: CatalogColumn[]) =>
      drawn(NAME, ...columns)
        .filter(({ kind }) => kind === "metric")
        .slice(1);
    expect(figures(AMOUNT)).toEqual([
      expect.objectContaining({ column: "amount", fn: "sum" }),
    ]);
    expect(
      figures(
        of("mark", "number", "rating"),
        of("share", "number", "number", {
          config: { number: { style: "percent" } },
        }),
      ),
    ).toEqual([
      expect.objectContaining({ column: "mark", fn: "avg" }),
      expect.objectContaining({ column: "share", fn: "avg" }),
    ]);
    // A rollup's own means are averaged, and what it adds up is added up.
    const rolled = (fn: string, more = {}) =>
      of("rolled", "number", "rollup", {
        computed: { relation: "tasks", target: "mark", fn },
        ...more,
      });
    for (const [field, fn] of [
      [rolled("avg"), "avg"],
      [rolled("max"), "avg"],
      [rolled("sum"), "sum"],
      [rolled("count"), "sum"],
      [rolled("sum", { numberFormat: { style: "percent" } }), "avg"],
    ] as const) {
      expect(figures(field), field.computed?.fn ?? "").toEqual([
        expect.objectContaining({ column: "rolled", fn }),
      ]);
    }
  });

  it("draws the rows by month, by each list, then how the numbers spread", () => {
    expect(
      drawn(NAME, AMOUNT, DUE, STAGE).filter(({ kind }) => kind === "chart"),
    ).toEqual([
      expect.objectContaining({
        groupBy: "due",
        chartType: "line",
        period: "month",
      }),
      expect.objectContaining({ groupBy: "stage", chartType: "bar" }),
      expect.objectContaining({ column: "amount", chartType: "histogram" }),
    ]);
  });

  it("reads the time by when a row was made, where the table keeps it", () => {
    const made = of("made", "datetime", "created_time");
    expect(drawn(NAME, DUE, made)).toContainEqual(
      expect.objectContaining({ groupBy: "made", chartType: "line" }),
    );
    expect(
      drawn(NAME, DUE, made).filter(
        (widget) => "chartType" in widget && widget.chartType === "line",
      ),
    ).toHaveLength(1);
    // When a row last changed says nothing of when it came.
    const changed = of("changed", "datetime", "last_modified_time");
    expect(drawn(NAME, changed)).toHaveLength(1);
    expect(drawn(NAME, changed, DUE)).toContainEqual(
      expect.objectContaining({ groupBy: "due", chartType: "line" }),
    );
  });

  it("draws a mark by its values alone, and the ten people with the most rows", () => {
    const charts = (...columns: CatalogColumn[]) =>
      drawn(NAME, ...columns).filter(({ kind }) => kind === "chart");
    expect(charts(of("mark", "number", "rating"))).toEqual([
      expect.objectContaining({ groupBy: "mark", chartType: "bar" }),
    ]);
    expect(charts(of("owner", "select", "user"))).toEqual([
      expect.objectContaining({ groupBy: "owner", order: "value", limit: 10 }),
    ]);
    expect(charts(of("done", "boolean", "boolean"))).toEqual([
      expect.objectContaining({ groupBy: "done", chartType: "pie" }),
    ]);
  });

  it("leaves a list its database cannot group by out", () => {
    const tags = of("tags", "array", "multi_select");
    expect(drawn(NAME, tags)).toHaveLength(2);
    expect(drawn(NAME, { ...tags, noGroup: true })).toHaveLength(1);
  });

  it("is a dashboard the server takes: titled, laid in lines, never too many", () => {
    const wide = [
      NAME,
      DUE,
      ...Array.from({ length: 9 }, (_, at) => ({
        ...AMOUNT,
        name: `amount_${String(at)}`,
        // As long as a field's may be, and turned around at its end.
        label: `Amount ${String(at)} ${"long ".repeat(16)}\u2028\u202C`,
      })),
      ...Array.from({ length: 9 }, (_, at) => ({
        ...STAGE,
        name: `stage_${String(at)}`,
        label: `Stage ${String(at)}`,
      })),
    ];
    const widgets = ready(...wide);
    expect(widgets.map(({ kind }) => kind)).toEqual([
      ...Array<string>(4).fill("metric"),
      ...Array<string>(6).fill("chart"),
    ]);
    expect(
      createDashboardInputSchema.safeParse({
        baseId: BASE,
        name: "Orders",
        widgets,
      }).error,
    ).toBeUndefined();
    for (const [at, one] of widgets.entries()) {
      expect(one.x + one.w).toBeLessThanOrEqual(12);
      for (const other of widgets.slice(at + 1)) {
        const apart =
          one.x + one.w <= other.x ||
          other.x + other.w <= one.x ||
          one.y + one.h <= other.y ||
          other.y + other.h <= one.y;
        expect(apart).toBe(true);
      }
    }
    expect(ready(NAME, STAGE).map(({ title }) => title)).toEqual([
      "Orders",
      "Orders by stage",
    ]);
  });

  it("says each chart's field, however long its table's name is", () => {
    const titles = readyWidgets(
      { id: TABLE, name: "Orders 🧾".repeat(20), columns: [NAME, DUE, STAGE] },
      { measure: (fn) => fn, by: (table, field) => `${table} by ${field}` },
      "en",
    ).map(({ title }) => title);
    expect(titles[1]).toMatch(/^Orders .* by due$/);
    expect(titles[2]).toMatch(/^Orders .* by stage$/);
    // Nor does a field's, as long as one may be, take the table's place.
    expect(
      ready(NAME, { ...STAGE, label: "stage ".repeat(16) }).at(-1)?.title,
    ).toMatch(/^Orders by stage stage/);
    for (const title of titles) {
      expect(title.length).toBeLessThanOrEqual(NAME_CHARS);
      // Not cut in the middle of a character.
      expect(title).not.toMatch(/\p{Cs}/u);
    }
  });
});

describe("readyName", () => {
  const taken = (...names: string[]) => names.map((name) => ({ name }));

  it("is the table's, or the first of that name that is free", () => {
    expect(readyName("Orders", [])).toBe("Orders");
    expect(readyName("Orders", taken("orders", "Sales"))).toBe("Orders");
    expect(readyName("Orders", taken("Orders"))).toBe("Orders (2)");
    expect(readyName("Orders", taken("Orders (2)", "Orders"))).toBe(
      "Orders (3)",
    );
  });

  it("is one a dashboard may have, whatever a client calls its table", () => {
    const long = "A".repeat(128);
    const first = readyName(`${long}\u2028`, []);
    const second = readyName(long, taken(first));
    expect(first).toBe("A".repeat(NAME_CHARS));
    expect(second).toBe(`${"A".repeat(NAME_CHARS - 4)} (2)`);
    for (const name of [first, second]) {
      expect(
        createDashboardInputSchema.safeParse({ baseId: BASE, name }).success,
      ).toBe(true);
    }
  });
});
