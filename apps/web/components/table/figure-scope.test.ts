import { describe, expect, it } from "vitest";
import type { CatalogColumn, ViewItem } from "../../lib/types";
import { figureScope, keepsRows, viewForFigure } from "./figure-scope";

const table = {
  id: "0199a000-0000-7000-8000-00000000000a",
  columns: [
    { id: "1", name: "region", kind: "text", fieldType: "text", config: {} },
    {
      id: "2",
      name: "step",
      kind: "select",
      fieldType: "select",
      config: { options: [{ name: "New" }, { name: "Won" }] },
    },
    {
      id: "3",
      name: "state",
      kind: "text",
      fieldType: "row_state",
      config: {},
    },
  ] as unknown as CatalogColumn[],
};
const address = {
  dashboard: "0199a000-0000-7000-8000-000000000001",
  widget: "w",
  key: "North",
};
const widget = (config: object, tableId = table.id) => ({
  id: "w",
  kind: "chart",
  title: "Sales",
  config: { tableId, fn: "count_all", chartType: "bar", ...config },
});
const scope = (more: Partial<Parameters<typeof figureScope>[0]> = {}) =>
  figureScope({
    address,
    dashboard: { widgets: [widget({ groupBy: "region" })], filters: [] },
    refused: false,
    table,
    states: ["draft", "done"],
    at: {
      now: new Date("2027-03-18T23:30:00Z"),
      timeZone: "UTC",
      weekStart: "monday",
    },
    ...more,
  });

describe("the rows of a figure a table is opened on", () => {
  it("are those of its place, in its widget as it is now", () => {
    expect(scope()).toMatchObject({
      state: "found",
      viewId: undefined,
      behind: { groups: [{ column: "region", keys: ["North"] }] },
    });
  });

  it("are those of the week its reader saw, in a chart by month", () => {
    const [region] = table.columns;
    const due = { ...region, name: "due", kind: "date" } as CatalogColumn;
    const monthly = widget({ groupBy: "due", period: "month" });
    const found = (dates?: "week") =>
      scope({
        address: { ...address, key: "2026-06-29", ...(dates && { dates }) },
        dashboard: { widgets: [monthly], filters: [] },
        table: { ...table, columns: [due] },
      });
    const groups = (span: string) => ({
      behind: { groups: [{ column: "due", span, keys: ["2026-06-29"] }] },
      widget: { config: { period: span } },
    });
    expect(found("week")).toMatchObject(groups("week"));
    expect(found()).toMatchObject(groups("month"));
  });

  it("are not known until the dashboard and the table are", () => {
    expect(scope({ address: undefined })).toEqual({ state: "none" });
    expect(scope({ dashboard: undefined })).toEqual({ state: "waiting" });
    expect(scope({ table: undefined })).toEqual({ state: "waiting" });
    // Nor before the circuit is, whose states a funnel may go through.
    expect(scope({ states: undefined })).toEqual({ state: "waiting" });
    const [region] = table.columns;
    const plain = { ...table, columns: region ? [region] : [] };
    expect(scope({ states: undefined, table: plain })).toMatchObject({
      state: "found",
    });
  });

  it("are those of its days, where it is compared with others", () => {
    const dated = {
      ...table,
      columns: [
        {
          id: "9",
          name: "sent",
          kind: "datetime",
          fieldType: "datetime",
          config: { date: { timeZone: "Asia/Tokyo" } },
        },
      ] as unknown as CatalogColumn[],
    };
    const compared = {
      ...widget({ datedBy: "sent", period: "month", column: "sent" }),
      kind: "metric",
    };
    const { chartType: _chartType, ...config } = compared.config as Record<
      string,
      unknown
    >;
    const of = (place: { before?: true }, filters?: object) =>
      scope({
        table: dated,
        address: {
          dashboard: address.dashboard,
          widget: "w",
          ...place,
          ...filters,
        },
        dashboard: {
          widgets: [{ ...compared, config }],
          filters: [
            {
              id: "when",
              label: "When",
              fields: [{ tableId: table.id, column: "sent" }],
            },
          ],
        },
      });
    // Already the 19th where the field reads its days.
    expect(of({})).toMatchObject({
      days: { from: "2027-03-01", until: "2027-03-19" },
    });
    expect(of({ before: true })).toMatchObject({
      days: { from: "2027-02-01", until: "2027-02-19" },
    });
    const filters = { when: { period: "last_month" } };
    expect(of({ before: true }, { filters })).toMatchObject({
      days: { from: "2027-01-01", until: "2027-01-31" },
      behind: { filter: { conditions: [{}] } },
    });
  });

  it("are none where the figure is gone, or reads another table since", () => {
    expect(scope({ dashboard: undefined, refused: true })).toEqual({
      state: "gone",
    });
    expect(scope({ dashboard: { widgets: [], filters: [] } })).toEqual({
      state: "gone",
    });
    expect(scope({ address: "unreadable", dashboard: undefined })).toEqual({
      state: "gone",
    });
    const other = widget(
      { groupBy: "region" },
      "0199a000-0000-7000-8000-00000000000b",
    );
    expect(scope({ dashboard: { widgets: [other], filters: [] } })).toEqual({
      state: "gone",
    });
  });

  it("follow a funnel's steps, of a list or of a circuit", () => {
    const funnel = (groupBy: string, key: string) =>
      scope({
        address: { ...address, key },
        dashboard: {
          widgets: [widget({ chartType: "funnel", groupBy })],
          filters: [],
        },
      });
    expect(funnel("step", "New")).toMatchObject({
      behind: { groups: [{ keys: ["New", "Won"] }] },
    });
    expect(funnel("state", "done")).toMatchObject({
      behind: { groups: [{ keys: ["done"] }] },
    });
    expect(funnel("step", "Lost")).toEqual({ state: "gone" });
  });
});

describe("the view that shows them", () => {
  let made = 0;
  const view = (viewType: string, conditions = 0, filtersDisabled = false) =>
    ({
      id: `view-${String((made += 1))}`,
      viewType,
      config: {
        filtersDisabled,
        filter: { conjunction: "and", conditions: Array(conditions).fill({}) },
      },
    }) as unknown as ViewItem;

  it("is a grid that leaves none out, where there is one", () => {
    const [form, kanban, kept, whole] = [
      view("form"),
      view("kanban"),
      view("grid", 1),
      view("grid"),
    ];
    const shown = (...views: ViewItem[]) => viewForFigure(views, undefined);
    expect(shown(form, kanban, kept, whole)).toBe(whole);
    expect(shown(form, kanban, kept)).toBe(kept);
    expect(shown(form, kanban)).toBe(kanban);
    expect(shown(form)).toBe(form);
    expect(shown()).toBeUndefined();
  });

  it("is the one the figure reads, unless it shows some of them alone", () => {
    const [whole, kept, kanban, calendar, map] = [
      view("grid"),
      view("grid", 1),
      view("kanban"),
      view("calendar"),
      view("map"),
    ];
    const views = [map, whole, kept, kanban, calendar];
    expect(viewForFigure(views, kept.id)).toBe(kept);
    expect(viewForFigure(views, kanban.id)).toBe(kanban);
    expect(viewForFigure(views, calendar.id)).toBe(whole);
    expect(viewForFigure(views, "gone")).toBe(whole);
    // A table of such views alone shows the figure's own.
    expect(viewForFigure([map, calendar], calendar.id)).toBe(calendar);
    expect(viewForFigure([map, calendar], undefined)).toBe(map);
  });

  it("keeps rows by a filter that is on", () => {
    expect(keepsRows(view("grid", 1))).toBe(true);
    expect(keepsRows(view("grid", 1, true))).toBe(false);
    expect(keepsRows(view("grid"))).toBe(false);
  });
});
