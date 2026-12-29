import { applyViewConfigPatch, updateViewInputSchema } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { ViewConfig } from "../../lib/types";
import {
  arrangesRows,
  SETTING_PARTS,
  takeableParts,
  takenPatch,
  type ViewSettings,
  withheldParts,
} from "./taken-settings";

const PAID: ViewConfig["filter"] = {
  conjunction: "and",
  conditions: [{ column: "status", op: "is", value: "Paid" }],
};

const FULL: ViewConfig = {
  hiddenFields: ["notes"],
  fieldOrder: ["name", "status"],
  filter: PAID,
  filtersDisabled: true,
  sort: [{ column: "due", direction: "desc" }],
  groupBy: [{ column: "status", direction: "asc" }],
  rowHeight: "tall",
  columnWidths: { name: 240 },
  frozenColumns: 2,
  color: { mode: "select", column: "status" },
  aggregations: { amount: "sum" },
  search: "north",
  description: "What is paid",
};

const grid = (config: ViewConfig) => ({ viewType: "grid", config });
const named = (parts: ReturnType<typeof takeableParts>) =>
  parts.map(({ part }) => part);

describe("what a view can take from another", () => {
  it("is each part that differs, in the bar's order", () => {
    expect(named(takeableParts(grid(FULL), grid({})))).toEqual(
      SETTING_PARTS.filter((part) => part !== "layout"),
    );
    expect(takeableParts(grid(FULL), grid(FULL))).toEqual([]);
  });

  it("is not what is the same said otherwise", () => {
    const same: ViewConfig = {
      filter: {
        conjunction: "and",
        conditions: [{ value: "Paid", op: "is", column: "status" }],
      },
      sort: [],
      color: { mode: "none" },
      hiddenFields: [],
    };
    expect(takeableParts(grid({ filter: PAID }), grid(same))).toEqual([]);
    // Filters turned off, where there is none.
    expect(
      takeableParts(grid({ filtersDisabled: true }), grid({ sort: [] })),
    ).toEqual([]);
  });

  it("says what clears this view's, the other setting nothing there", () => {
    expect(takeableParts(grid({}), grid({ filter: PAID }))).toEqual([
      { part: "filter", clears: true },
    ]);
    expect(takeableParts(grid({ filter: PAID }), grid({}))).toEqual([
      { part: "filter", clears: false },
    ]);
  });

  it("is only what both kinds of view have", () => {
    const calendar = (config: ViewConfig) => ({ viewType: "calendar", config });
    expect(named(takeableParts(grid(FULL), calendar({})))).toEqual([
      "fields",
      "filter",
      "sort",
      "colours",
    ]);
    expect(
      named(takeableParts(grid(FULL), { viewType: "gallery", config: {} })),
    ).toContain("groups");
    const week: ViewConfig = { startColumn: "due", calendarScale: "week" };
    expect(named(takeableParts(calendar(week), calendar({})))).toEqual([
      "layout",
    ]);
    expect(
      takeableParts(calendar(week), { viewType: "timeline", config: {} }),
    ).toEqual([]);
  });

  it("leaves out what the other view cannot apply as stored", () => {
    const broken: ViewConfig = { ...FULL, unreadable: ["filter"] };
    const parts = named(takeableParts(grid(broken), grid({})));
    expect(parts).not.toContain("filter");
    expect(parts).toContain("sort");
    expect(
      named(
        takeableParts(
          grid({ ...FULL, unreadable: ["hiddenFields"] }),
          grid({}),
        ),
      ),
    ).not.toContain("fields");
  });

  it("leaves out what the reader is not shown whole, and names it", () => {
    // Its filter also reads a field hidden from them: without it, the view
    // that took the rest would let in rows this one keeps out.
    const ruled: ViewSettings = {
      ...grid(FULL),
      partial: ["filter", "fieldOrder"],
    };
    const parts = named(takeableParts(ruled, grid({})));
    expect(parts).not.toContain("filter");
    expect(parts).not.toContain("fields");
    expect(parts).toContain("sort");
    expect(withheldParts(ruled, grid({}))).toEqual(["fields", "filter"]);
    expect(withheldParts(grid(FULL), grid({}))).toEqual([]);
    // Nothing of its filter is shown: it is not said to have none.
    expect(
      takeableParts(
        { ...grid({}), partial: ["filter"] },
        grid({ filter: PAID }),
      ),
    ).toEqual([]);
    // A calendar groups nothing: what it cannot take is not named either.
    expect(
      withheldParts(
        { ...grid({}), partial: ["groupBy"] },
        {
          viewType: "calendar",
          config: {},
        },
      ),
    ).toEqual([]);
  });

  it("offers to clear a filter that no longer reads", () => {
    expect(takeableParts(grid({}), grid({ unreadable: ["filter"] }))).toEqual([
      { part: "filter", clears: true },
    ]);
    // Nor, here, is what its reader is not shown said to be nothing.
    expect(
      takeableParts(grid({}), { ...grid({}), partial: ["filter"] }),
    ).toEqual([{ part: "filter", clears: true }]);
  });

  it("tells cards that show no field from cards left as they come", () => {
    const board = (config: ViewConfig) => ({ viewType: "kanban", config });
    const bare = board({ cardFields: [] });
    expect(takeableParts(bare, board({}))).toEqual([
      { part: "layout", clears: false },
    ]);
    expect(takenPatch(bare.config, ["layout"]).cardFields).toEqual([]);
    expect(takeableParts(board({}), bare)).toEqual([
      { part: "layout", clears: true },
    ]);
    expect(takenPatch({}, ["layout"]).cardFields).toBeNull();
  });
});

describe("the change that takes them", () => {
  const mine: ViewConfig = {
    filter: { conjunction: "or", conditions: [] },
    sort: [{ column: "name", direction: "asc" }],
    hiddenFields: ["amount"],
    description: "Mine",
    search: "south",
  };

  it("sets the parts chosen as the other has them, and nothing else", () => {
    const patch = takenPatch(FULL, ["filter", "fields"]);
    const next = applyViewConfigPatch(mine, patch);
    expect(next).toEqual({
      ...mine,
      filter: PAID,
      filtersDisabled: true,
      hiddenFields: ["notes"],
      fieldOrder: ["name", "status"],
    });
  });

  it("clears what the other view sets nothing of", () => {
    expect(takenPatch({}, ["sort"])).toEqual({ sort: null });
    expect(takenPatch({ filtersDisabled: true }, ["filter"])).toEqual({
      filter: null,
      filtersDisabled: null,
    });
  });

  it("leaves nothing to take, and is one the server takes", () => {
    const patch = takenPatch(FULL, SETTING_PARTS);
    const next = applyViewConfigPatch(mine, patch);
    expect(takeableParts(grid(FULL), grid(next as ViewConfig))).toEqual([]);
    expect(next.description).toBe("Mine");
    expect(next.search).toBe("south");
    const asked = { viewId: "0190a5c2-0000-7000-8000-000000000001", patch };
    expect(updateViewInputSchema.safeParse(asked).success).toBe(true);
  });
});

describe("the views it is offered on", () => {
  it("are those that show rows, not a form", () => {
    expect(arrangesRows({ viewType: "kanban" })).toBe(true);
    expect(arrangesRows({ viewType: "form" })).toBe(false);
  });
});
