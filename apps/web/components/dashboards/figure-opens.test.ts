import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { figureAddressSchema, figureSearchSchema } from "./figure-address";
import { figureOpens, hasRows } from "./figure-opens";

const dashboardId = "0199a000-0000-7000-8000-000000000001";
const widgetId = "0199a000-0000-7000-8000-000000000002";
const column = (name: string, kind: string) =>
  ({ name, kind }) as unknown as CatalogColumn;
const columns = [column("region", "text"), column("tags", "array")];
const opens = (
  config: Record<string, unknown>,
  more: {
    external?: unknown;
    choices?: object;
    dates?: "week";
    table?: null;
  } = {},
) =>
  figureOpens({
    baseId: "base",
    dashboardId,
    widget: { id: widgetId, config },
    table:
      more.table === null
        ? undefined
        : ({ id: "t", columns, external: more.external ?? null } as never),
    choices: (more.choices ?? {}) as never,
    dates: more.dates,
  });

describe("what a widget's figures lead to", () => {
  it("is their table, kept to a place: the page chooses its view", () => {
    const behind = { dashboard: dashboardId, widget: widgetId };
    expect(opens({ groupBy: "region" })?.({ key: null })).toEqual({
      baseId: "base",
      tableId: "t",
      behind: { ...behind, key: null },
    });
    expect(opens({ viewId: "v" })?.({})).toEqual({
      baseId: "base",
      tableId: "t",
      behind,
    });
  });

  it("carries what is chosen in the dashboard, and nothing when nothing is", () => {
    const choices = { a: { kind: "is", value: "x" } };
    expect(opens({}, { choices })?.({})?.behind.filters).toEqual(choices);
    expect(opens({})?.({})?.behind).not.toHaveProperty("filters");
    expect(opens({}, { dates: "week" })?.({})?.behind.dates).toBe("week");
    expect(opens({})?.({})?.behind).not.toHaveProperty("dates");
  });

  it("is nothing without the table, nor for a group its engine cannot find", () => {
    expect(opens({}, { table: null })).toBeUndefined();
    expect(opens({ groupBy: "gone" })).toBeUndefined();
    expect(opens({ groupBy: "tags" })).toBeDefined();
    expect(opens({ groupBy: "tags" }, { external: {} })).toBeUndefined();
    expect(
      opens({ rowsBy: "region", columnsBy: "tags" }, { external: {} }),
    ).toBeUndefined();
    // A text too long to be asked for.
    const long = "x".repeat(1001);
    expect(opens({ groupBy: "region" })?.({ key: long })).toBeUndefined();
    expect(opens({ groupBy: "region" })?.({ series: long })).toBeUndefined();
  });
});

describe("whether a figure has rows", () => {
  it("is so of any but an empty one and a count of none", () => {
    expect(hasRows("sum", 0)).toBe(true);
    expect(hasRows("sum", "0.00")).toBe(true);
    expect(hasRows("sum", null)).toBe(false);
    expect(hasRows("avg", undefined)).toBe(false);
    expect(hasRows("count_all", 3)).toBe(true);
    expect(hasRows("count_all", "0")).toBe(false);
    expect(hasRows("count_unique", 0)).toBe(false);
    for (const fn of ["checked", "unchecked", "percent_empty"]) {
      expect(hasRows(fn, 0), fn).toBe(false);
      expect(hasRows(fn, "12.5"), fn).toBe(true);
    }
  });
});

describe("a figure's address", () => {
  const address = { dashboard: dashboardId, widget: widgetId, key: "North" };

  it("is read back as it was written", () => {
    expect(figureAddressSchema.parse(address)).toEqual(address);
  });

  it("is refused when it names no widget, or anything else besides", () => {
    for (const wrong of [
      { ...address, widget: "x" },
      { dashboard: dashboardId },
      { ...address, more: 1 },
      { ...address, key: 3 },
    ]) {
      expect(figureAddressSchema.safeParse(wrong).success).toBe(false);
      // The page says so, where it would have shown every row unsaid.
      expect(figureSearchSchema.parse(wrong)).toBe("unreadable");
    }
    expect(figureSearchSchema.parse('{"dashboard":"0199')).toBe("unreadable");
    expect(figureSearchSchema.parse(undefined)).toBeUndefined();
    expect(figureSearchSchema.parse(address)).toEqual(address);
  });
});
