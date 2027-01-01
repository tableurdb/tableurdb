import { rowsAcross } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn, ViewConfig } from "../../lib/types";
import {
  kanbanFields,
  keepsOwnRows,
  pastOnePage,
  placingFields,
  prefillForDays,
  prefillFromFigure,
  prefillFromFilter,
  rowsFollow,
  rowsLayout,
  rowsQuery,
  shownSettings,
} from "./view-read";

const columns = [
  {
    name: "name",
    fieldType: "text",
    kind: "text",
    access: "write",
    config: {},
  },
  {
    name: "stage",
    fieldType: "single_select",
    kind: "text",
    access: "write",
    config: { options: [{ name: "Idea" }, { name: "Draft" }] },
  },
  {
    name: "tags",
    fieldType: "multi_select",
    kind: "text",
    access: "write",
    config: { options: [{ name: "a" }, { name: "b" }] },
  },
  {
    name: "total",
    fieldType: "formula",
    kind: "number",
    access: "write",
    config: {},
  },
] as unknown as CatalogColumn[];

/** Fields that take only what is written their way. */
const typed = [
  ...columns,
  {
    name: "mail",
    fieldType: "email",
    kind: "text",
    access: "write",
    config: {},
  },
  {
    name: "amount",
    fieldType: "number",
    kind: "number",
    access: "write",
    config: {},
  },
  {
    name: "done",
    fieldType: "boolean",
    kind: "boolean",
    access: "write",
    config: {},
  },
  {
    name: "owner",
    fieldType: "user",
    kind: "users",
    access: "write",
    config: {},
  },
] as unknown as CatalogColumn[];

/** The people of the base. */
const ada = "4b0f2a3e-6c1d-4e8a-9f27-1d5c3b7a9e60";
const bo = "9c2e7d14-3a5b-4f60-8d19-6e0b4c8f2a71";
const people = [{ id: ada }, { id: bo }];

const scope = {
  conjunction: "and" as const,
  conditions: [{ column: "due", op: "is_not_empty" as const }],
};
const own = {
  conjunction: "and" as const,
  conditions: [{ column: "name", op: "is" as const, value: "Alpha" }],
};

describe("rowsQuery", () => {
  it("leaves a stored view to the server, with what its kind of view adds", () => {
    expect(
      rowsQuery({
        viewId: "v1",
        search: "",
        config: { filter: own },
        local: {},
        scope,
      }),
    ).toEqual({ viewId: "v1", search: undefined, filter: scope });
  });

  it("sends the settings kept locally, and sets the stored filter aside", () => {
    const config = {
      filter: own,
      sort: [{ column: "name", direction: "desc" }],
    } as ViewConfig;
    expect(
      rowsQuery({
        viewId: "v1",
        search: "al",
        config,
        local: { sort: config.sort },
        scope,
      }),
    ).toEqual({
      viewId: "v1",
      search: "al",
      ignoreViewFilter: true,
      sort: config.sort,
      groupBy: undefined,
      filter: { conjunction: "and", conditions: [own, scope] },
    });
  });

  it("sends no filter of the view's while its filters are switched off", () => {
    expect(
      rowsQuery({
        viewId: "v1",
        search: "",
        config: { filter: own, filtersDisabled: true },
        local: { filtersDisabled: true },
        scope: undefined,
      }),
    ).toEqual({
      viewId: "v1",
      search: undefined,
      ignoreViewFilter: true,
      sort: undefined,
      groupBy: undefined,
    });
  });
});

describe("kanbanFields", () => {
  it("is the field the view names, or the first list of options", () => {
    expect(kanbanFields("kanban", { stackColumn: "tags" }, columns)).toEqual([
      "tags",
    ]);
    expect(kanbanFields("kanban", {}, columns)).toEqual(["stage"]);
  });

  it("is that of the lanes first, where the view has some", () => {
    const own = [...columns, { name: "phase", fieldType: "single_select" }];
    expect(
      kanbanFields("kanban", { laneColumn: "phase" }, own as typeof columns),
    ).toEqual(["phase", "stage"]);
  });

  it("is nothing for another kind of view, or a table with no list", () => {
    expect(kanbanFields("grid", { laneColumn: "stage" }, columns)).toEqual([]);
    expect(kanbanFields("kanban", {}, columns.slice(0, 1))).toEqual([]);
  });
});

describe("rowsLayout", () => {
  it("reads a grid by pages, and with its groups' starts once grouped", () => {
    expect(
      rowsLayout({ viewType: "gallery", grouped: true, stacked: false }),
    ).toBe("grouped");
    expect(
      rowsLayout({ viewType: "timeline", grouped: true, stacked: false }),
    ).toBe("grouped");
    expect(
      rowsLayout({ viewType: "grid", grouped: false, stacked: false }),
    ).toBe("pages");
    expect(
      rowsLayout({ viewType: "grid", grouped: true, stacked: false }),
    ).toBe("grouped");
  });

  it("reads a kanban by stacks, a gallery by pages, a calendar in one page", () => {
    expect(
      rowsLayout({ viewType: "kanban", grouped: false, stacked: true }),
    ).toBe("stacks");
    expect(
      rowsLayout({ viewType: "gallery", grouped: false, stacked: false }),
    ).toBe("pages");
    // A calendar draws no group, whatever its settings kept.
    expect(
      rowsLayout({ viewType: "calendar", grouped: true, stacked: false }),
    ).toBe("onePage");
    // A kanban with no field to stack by reads one page, as a list does.
    expect(
      rowsLayout({ viewType: "kanban", grouped: false, stacked: false }),
    ).toBe("onePage");
  });
});

describe("rowsFollow", () => {
  const follows = (
    viewType: string,
    layout: Parameters<typeof rowsFollow>[0]["layout"],
    narrow = false,
  ) => rowsFollow({ viewType, layout, narrow });

  it("is wherever rows are drawn as cards, grouped or not", () => {
    expect(follows("kanban", "stacks")).toBe(true);
    expect(follows("gallery", "pages")).toBe(true);
    expect(follows("gallery", "grouped")).toBe(true);
    expect(follows("grid", "pages", true)).toBe(true);
    expect(follows("grid", "grouped", true)).toBe(true);
  });

  it("is a timeline that groups its rows", () => {
    expect(follows("timeline", "grouped")).toBe(true);
    expect(follows("timeline", "pages")).toBe(false);
  });

  it("is no line of a grid, where one goes on typing, nor of a list", () => {
    expect(follows("grid", "pages")).toBe(false);
    expect(follows("grid", "grouped")).toBe(false);
    expect(follows("list", "onePage", true)).toBe(false);
    expect(follows("calendar", "onePage")).toBe(false);
  });
});

describe("placingFields", () => {
  const scope = rowsAcross("start", "due", {
    from: "2026-11-01",
    to: "2026-11-30",
  });
  const groupBy = [{ column: "who", direction: "asc" as const }];

  it("is a timeline's dates, and what its groups are made by", () => {
    const placed = placingFields(scope, "grouped", groupBy);
    expect([...new Set(placed)].sort()).toEqual(["due", "start", "who"]);
    expect(placingFields(scope, "pages", undefined)).not.toContain("who");
  });

  it("is no group of a view that draws none, nor of one that reads every row", () => {
    // A calendar keeps the groups chosen before it was one.
    expect(placingFields(scope, "onePage", groupBy)).not.toContain("who");
    expect(placingFields(undefined, "grouped", groupBy)).toEqual([]);
  });
});

describe("pastOnePage", () => {
  it("is a view whose rows are more than its page holds", () => {
    expect(pastOnePage(1001, false)).toBe(true);
    // A total that is an estimate proves nothing of what the page lacks.
    expect(pastOnePage(12, true)).toBe(true);
  });

  it("is not a view whose page holds every row", () => {
    expect(pastOnePage(1000, false)).toBe(false);
    expect(pastOnePage(0, false)).toBe(false);
  });
});

describe("prefillFromFilter", () => {
  it("gives a new row the values the view asks for", () => {
    expect(
      prefillFromFilter(
        {
          conjunction: "and",
          conditions: [
            { column: "name", op: "is", value: "Alpha" },
            { column: "tags", op: "has_any_of", value: ["a", "b"] },
          ],
        },
        columns,
        people,
      ),
    ).toEqual({ name: "Alpha", tags: ["a"] });
  });

  it("gives nothing for a condition that has no value yet", () => {
    // "Filter by this field" adds the condition before anything is typed,
    // and a read leaves it out: the new row starts without it too.
    expect(
      prefillFromFilter(
        {
          conjunction: "and",
          conditions: [
            { column: "name", op: "is", value: "" },
            { column: "stage", op: "is", value: "" },
            { column: "mail", op: "is", value: "" },
            { column: "amount", op: "is", value: "" },
          ],
        },
        typed,
        people,
      ),
    ).toEqual({});
  });

  it("gives a value its field takes, and none it would refuse", () => {
    expect(
      prefillFromFilter(
        {
          conjunction: "and",
          conditions: [
            { column: "mail", op: "is", value: "ada@example.org" },
            { column: "amount", op: "is", value: "12.5" },
            { column: "done", op: "is", value: true },
          ],
        },
        typed,
        people,
      ),
    ).toEqual({ mail: "ada@example.org", amount: "12.5", done: true });
    // Half an address, a word for a number, "me" for a person, an option
    // the list no longer has: what a filter may hold and a cell may not.
    // The row is made without them.
    expect(
      prefillFromFilter(
        {
          conjunction: "and",
          conditions: [
            { column: "mail", op: "is", value: "ada@" },
            { column: "amount", op: "is", value: "many" },
            { column: "owner", op: "is", value: "me" },
            { column: "stage", op: "is", value: "Published" },
            { column: "tags", op: "has_any_of", value: ["gone", "a"] },
            { column: "name", op: "is", value: "Alpha" },
          ],
        },
        typed,
        people,
      ),
    ).toEqual({ name: "Alpha", tags: ["a"] });
    expect(
      prefillFromFilter(
        {
          conjunction: "and",
          conditions: [
            { column: "stage", op: "is", value: "Draft" },
            { column: "tags", op: "has_any_of", value: ["b", "a"] },
          ],
        },
        typed,
        people,
      ),
    ).toEqual({ stage: "Draft", tags: ["b"] });
  });

  it("gives the one value a list names, as “is” does, and none of several", () => {
    const given = (
      column: string,
      op: "is_any_of" | "has_any_of",
      value: string[],
    ) =>
      prefillFromFilter(
        { conjunction: "and", conditions: [{ column, op, value }] },
        typed,
        people,
      );
    expect(given("stage", "is_any_of", ["Draft"])).toEqual({ stage: "Draft" });
    expect(given("owner", "has_any_of", [ada])).toEqual({ owner: [ada] });
    expect(given("stage", "is_any_of", ["Draft", "Idea"])).toEqual({});
    expect(given("owner", "has_any_of", [ada, bo])).toEqual({});
    expect(given("stage", "is_any_of", [])).toEqual({});
    // An option gone, the reader whoever they are.
    expect(given("stage", "is_any_of", ["Published"])).toEqual({});
    expect(given("owner", "has_any_of", ["me"])).toEqual({});
    // Someone who has left the base: the server would refuse the row.
    const left = "0d5e8c37-1f42-4b96-a7c8-52e9d1b60f34";
    expect(given("owner", "has_any_of", [left])).toEqual({});
  });

  it("leaves empty what the view asks to be, and not where a value is asked for", () => {
    const empty = {
      conjunction: "and" as const,
      conditions: ["stage", "owner", "total"].map((column) => ({
        column,
        op: "is_empty" as const,
      })),
    };
    expect(prefillFromFilter(empty, typed, people)).toEqual({
      stage: null,
      owner: null,
    });
    const asked = typed.map((column) => ({ ...column, required: true }));
    expect(prefillFromFilter(empty, asked, people)).toEqual({});
  });

  it("gives nothing under an “or”, for a computed field, or for another condition", () => {
    expect(
      prefillFromFilter(
        { conjunction: "or", conditions: own.conditions },
        columns,
        people,
      ),
    ).toEqual({});
    expect(
      prefillFromFilter(
        {
          conjunction: "and",
          conditions: [
            { column: "total", op: "is", value: 3 },
            { column: "name", op: "contains", value: "Al" },
            { conjunction: "or", conditions: own.conditions },
          ],
        },
        columns,
        people,
      ),
    ).toEqual({});
  });

  it("gives what a group of conditions asks, when each of them must be met", () => {
    expect(
      prefillFromFilter(
        {
          conjunction: "and",
          conditions: [{ conjunction: "and", conditions: own.conditions }],
        },
        columns,
        people,
      ),
    ).toEqual(prefillFromFilter(own, columns, people));
    expect(prefillFromFilter(own, columns, people)).not.toEqual({});
  });
});

describe("prefillFromFigure", () => {
  const field = (name: string, kind: string, fieldType = kind) =>
    ({
      name,
      kind,
      fieldType,
      config: {},
      access: "write",
    }) as unknown as CatalogColumn;
  const fields = [
    field("region", "text"),
    field("paid", "boolean"),
    field("day", "date"),
    field("at", "datetime"),
    { ...field("title", "text"), access: "read" } as CatalogColumn,
  ];
  const group = (column: string, key: string | null, span?: "month") => ({
    groups: [{ column, keys: [key], ...(span ? { span } : {}) }],
  });

  it("gives a new row the values of the group it is added to", () => {
    expect(
      prefillFromFigure(
        {
          groups: [
            { column: "region", keys: ["North", "South"] },
            { column: "paid", keys: ["false"] },
          ],
        },
        fields,
        people,
      ),
    ).toEqual({ region: "North", paid: false });
    expect(
      prefillFromFigure(group("day", "2026-03-02"), fields, people),
    ).toEqual({
      day: "2026-03-02",
    });
  });

  it("gives what the dashboard's filters ask, however many there are", () => {
    const is = (column: string, value: unknown) => ({
      conjunction: "and" as const,
      conditions: [{ column, op: "is" as const, value }],
    });
    const filter = {
      conjunction: "and" as const,
      conditions: [is("region", "North"), is("paid", true)],
    };
    expect(prefillFromFigure({ filter } as never, fields, people)).toEqual({
      region: "North",
      paid: true,
    });
    // One or the other is no value to take.
    const either = { ...filter, conjunction: "or" as const };
    expect(
      prefillFromFigure({ filter: either } as never, fields, people),
    ).toEqual({});
  });

  it("gives nothing where a group names no value, or one not to be written", () => {
    expect(prefillFromFigure(undefined, fields, people)).toEqual({});
    for (const behind of [
      group("region", null),
      group("day", "2026-03-01", "month"),
      group("at", "2026-03-02"),
      group("day", "not a day"),
      group("title", "O-1"),
      group("gone", "x"),
    ]) {
      expect(prefillFromFigure(behind, fields, people)).toEqual({});
    }
  });
});

describe("prefillForDays", () => {
  const field = (patch: Record<string, unknown>) =>
    ({
      name: "due",
      fieldType: "date",
      kind: "date",
      config: {},
      access: "write",
      ...patch,
    }) as unknown as CatalogColumn;
  const march = { from: "2026-03-01", to: "2026-03-31" };

  it("gives a new row today when the view shows it, the first day shown otherwise", () => {
    expect(prefillForDays(field({}), march, new Date(2026, 2, 17, 10))).toEqual(
      { due: "2026-03-17" },
    );
    expect(prefillForDays(field({}), march, new Date(2026, 5, 2, 10))).toEqual({
      due: "2026-03-01",
    });
  });

  it("gives a field that keeps a time nine in the morning that day", () => {
    expect(
      prefillForDays(
        field({ fieldType: "datetime", kind: "datetime" }),
        march,
        new Date(2026, 2, 17, 22),
      ),
    ).toEqual({ due: new Date(2026, 2, 17, 9).toISOString() });
  });

  it("gives nothing when the view shows no days, or when its date cannot be written", () => {
    const today = new Date(2026, 2, 17, 10);
    expect(prefillForDays(field({}), undefined, today)).toEqual({});
    expect(prefillForDays(undefined, march, today)).toEqual({});
    // A formula that answers a date, and a date a field rule lets the
    // reader only read.
    expect(
      prefillForDays(field({ fieldType: "formula" }), march, today),
    ).toEqual({});
    expect(prefillForDays(field({ access: "read" }), march, today)).toEqual({});
  });

  it("prefers a day the person chose when the days shown hold it", () => {
    expect(
      prefillForDays(field({}), march, new Date(2026, 2, 17, 10), "2026-03-05"),
    ).toEqual({ due: "2026-03-05" });
    expect(
      prefillForDays(field({}), march, new Date(2026, 2, 17, 10), "2026-04-01"),
    ).toEqual({ due: "2026-03-17" });
  });
});

describe("shownSettings", () => {
  const config = {
    fieldOrder: ["stage", "name"],
    hiddenFields: ["tags"],
    aggregations: { name: "count_filled" },
    filter: { conjunction: "and", conditions: [] },
    filtersDisabled: true,
    sort: [{ column: "name", direction: "asc" }],
    groupBy: [{ column: "stage", direction: "asc" }],
  } as unknown as ViewConfig;

  it("prints the fields and figures shown, and the view's own rows as stored", () => {
    expect(shownSettings(config, {}, "grid")).toEqual({
      layout: {
        fieldOrder: ["stage", "name"],
        hiddenFields: ["tags"],
        aggregations: { name: "count_filled" },
      },
    });
  });

  it("says the rows when the page holds its own choice of them", () => {
    expect(keepsOwnRows({})).toBe(false);
    // A row height or a width is not a choice of rows.
    expect(keepsOwnRows({ rowHeight: "tall" })).toBe(false);
    expect(keepsOwnRows({ filtersDisabled: false })).toBe(true);
    expect(keepsOwnRows({ groupBy: null })).toBe(true);
    expect(shownSettings(config, { sort: [] }, "grid").rows).toEqual({
      filter: config.filter,
      filtersDisabled: true,
      sort: config.sort,
      groupBy: config.groupBy,
    });
  });

  it("says the format rules only when they are the page's own", () => {
    const format = [
      {
        filter: { conjunction: "and", conditions: [] },
        fields: "row",
        style: { bold: true },
      },
    ] as NonNullable<ViewConfig["format"]>;
    const painted = { ...config, format };
    expect(shownSettings(painted, {}, "grid").paint).toBeUndefined();
    expect(shownSettings(painted, { format }, "grid").paint).toEqual({
      format,
    });
    // Taken away on the page alone: the stored ones are not asked for.
    expect(shownSettings(config, { format: null }, "grid").paint).toEqual({});
  });

  it("totals only a grid's rows, and groups a gallery's as well", () => {
    const shown = shownSettings(config, { sort: [] }, "calendar");
    expect(shown.layout?.aggregations).toBeUndefined();
    expect(shown.rows?.groupBy).toBeUndefined();
    expect(shown.rows?.sort).toEqual(config.sort);
    const gallery = shownSettings(config, { sort: [] }, "gallery");
    expect(gallery.layout?.aggregations).toBeUndefined();
    expect(gallery.rows?.groupBy).toEqual(config.groupBy);
  });
});
