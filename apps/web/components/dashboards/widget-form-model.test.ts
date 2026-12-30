import {
  DEFAULT_HISTOGRAM_BINS,
  type InstalledExtension,
  MAX_CHART_CATEGORIES,
} from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  choiceOf,
  isWidgetKind,
  shownChoices,
  suggestedTitle,
  widgetConfig,
  widgetSavable,
  type WidgetChoice,
} from "./widget-form-model";

const of = (
  name: string,
  kind: string,
  fieldType: string,
  patch: Record<string, unknown> = {},
) =>
  ({
    name,
    label: name.toUpperCase(),
    kind,
    fieldType,
    config: {},
    ...patch,
  }) as unknown as CatalogColumn;

const COLUMNS = [
  of("name", "text", "text"),
  of("amount", "number", "number"),
  of("took", "number", "duration"),
  of("stage", "select", "single_select"),
  of("due", "date", "date"),
];
const VIEWS = [{ id: "grid" }, { id: "kanban" }];

const extension = (
  id: string,
  more: Partial<InstalledExtension> = {},
): InstalledExtension => ({
  id,
  name: `The ${id}`,
  version: "1.0.0",
  entry: "index.html",
  reads: "rows",
  options: [],
  ...more,
});
const EXTENSIONS = [
  extension("gauge", {
    options: [
      { key: "unit", label: "Unit" },
      { key: "goal", label: "Goal" },
    ],
  }),
  extension("map", { options: [{ key: "zoom", label: "Zoom" }] }),
];

/** A new widget on the table, then what was chosen. */
function chose(change: Partial<WidgetChoice>): WidgetChoice {
  return { ...choiceOf(null, "t1"), title: "Figure", ...change };
}

function saved(change: Partial<WidgetChoice>, columns = COLUMNS) {
  const choice = chose(change);
  return widgetConfig(choice, shownChoices(choice, columns, VIEWS), columns);
}

describe("a widget whose view is no longer one its list holds", () => {
  it("saves the whole table, which the list shows, and says the view is gone", () => {
    const choice = chose({ kind: "metric", viewId: "deleted" });
    const shown = shownChoices(choice, COLUMNS, VIEWS);
    expect(shown).toMatchObject({ filterView: "", viewGone: true });
    expect(widgetConfig(choice, shown, COLUMNS)).not.toHaveProperty("viewId");
    // An embedded view shows the list's first, and saves it.
    const embed = chose({ kind: "view_embed", viewId: "deleted" });
    expect(saved({ kind: "view_embed", viewId: "deleted" })).toMatchObject({
      viewId: "grid",
    });
    expect(shownChoices(embed, COLUMNS, VIEWS).viewGone).toBe(true);
  });

  it("keeps the view chosen while it is listed, and while the list is not read", () => {
    expect(saved({ kind: "metric", viewId: "kanban" })).toMatchObject({
      viewId: "kanban",
    });
    const choice = chose({ kind: "metric", viewId: "kanban" });
    const waiting = shownChoices(choice, COLUMNS, null);
    expect(waiting).toMatchObject({ filterView: "kanban", viewGone: false });
    expect(widgetConfig(choice, waiting, COLUMNS)).toMatchObject({
      viewId: "kanban",
    });
    expect(shownChoices(chose({}), COLUMNS, VIEWS).viewGone).toBe(false);
  });
});

describe("a chart's second measure", () => {
  const saved = {
    tableId: "t1",
    groupBy: "stage",
    chartType: "bar",
    fn: "sum",
    column: "amount",
    secondFn: "count_filled",
    secondColumn: "due",
  };
  const opened = (config: Record<string, unknown>, change = {}) => {
    const choice = {
      ...choiceOf({ title: "Two", kind: "chart", config }, "t1"),
      ...change,
    };
    const shown = shownChoices(choice, COLUMNS, []);
    return { choice, shown, config: widgetConfig(choice, shown, COLUMNS) };
  };

  it("is read back and saved as it was", () => {
    expect(opened(saved).config).toEqual(saved);
    const { secondColumn: _field, ...counted } = {
      ...saved,
      secondFn: "count_all",
    };
    expect(opened(counted).config).toEqual(counted);
  });

  it("gives way to series, and to a style that draws one figure", () => {
    for (const change of [
      { seriesBy: "due" },
      { chartType: "pie" as const },
      { chartType: "bar_horizontal" as const },
      { chartType: "funnel" as const },
    ]) {
      const { shown, config } = opened(saved, change);
      expect(shown.takesSecond, JSON.stringify(change)).toBe(false);
      expect(config).not.toHaveProperty("secondFn");
      expect(config).not.toHaveProperty("secondColumn");
    }
  });

  it("offers another field than the first measure's, and saves none without one", () => {
    const { shown } = opened(saved, { secondColumn: "" });
    expect(shown.secondMeasured).not.toBe("amount");
    expect(shown.secondMeasured).not.toBe("");
    const texts = COLUMNS.filter((column) => column.kind === "text");
    const choice = {
      ...opened(saved).choice,
      fn: "count_all",
      secondFn: "sum",
    };
    const none = shownChoices(choice, texts, []);
    expect(none.noSecondToMeasure).toBe(true);
    expect(widgetSavable(choice, none)).toBe(false);
  });
});

describe("the form opened on a widget", () => {
  it("starts a new one on the first table, counting rows", () => {
    expect(choiceOf(null, "t1")).toMatchObject({
      kind: "metric",
      title: "",
      tableId: "t1",
      fn: "count_all",
      chartType: "bar",
      bins: String(DEFAULT_HISTOGRAM_BINS),
      period: "day",
      columnsPeriod: "day",
    });
  });

  it("finds a pivot table's lines and columns as a chart's groups and series", () => {
    const choice = choiceOf(
      {
        title: "By stage",
        kind: "pivot",
        config: {
          tableId: "t2",
          rowsBy: "due",
          rowsPeriod: "month",
          columnsBy: "stage",
          fn: "sum",
          column: "amount",
          chartType: "radar",
          limit: 5,
        },
      },
      "t1",
    );
    expect(choice).toMatchObject({
      kind: "pivot",
      tableId: "t2",
      groupBy: "due",
      seriesBy: "stage",
      period: "month",
      column: "amount",
      binned: "amount",
      // A style the form does not draw falls back to columns.
      chartType: "bar",
      shown: "5",
    });
  });

  it("reads back every setting a chart was saved with, its own before a pivot table's", () => {
    expect(
      choiceOf(
        {
          title: "Sales",
          kind: "chart",
          config: {
            tableId: "t2",
            viewId: "kanban",
            chartType: "pie",
            column: "amount",
            bins: 7,
            groupBy: "stage",
            rowsBy: "due",
            seriesBy: "due",
            columnsBy: "stage",
            fn: "sum",
            orderBy: "due",
            order: "value",
            limit: 8,
            sideBySide: true,
            period: "week",
            rowsPeriod: "month",
            columnsPeriod: "year",
          },
        },
        "t1",
      ),
    ).toEqual({
      kind: "chart",
      title: "Sales",
      tableId: "t2",
      viewId: "kanban",
      column: "amount",
      binned: "amount",
      bins: "7",
      groupBy: "stage",
      secondFn: "",
      secondColumn: "",
      seriesBy: "due",
      chartType: "pie",
      fn: "sum",
      orderBy: "due",
      figurePeriod: "",
      datedBy: "",
      against: "",
      rise: "",
      goal: "",
      goalName: "",
      byValue: true,
      shown: "8",
      sideBySide: true,
      period: "week",
      columnsPeriod: "year",
      extensionId: "",
      options: {},
      text: "",
    });
  });

  it("takes no setting of the wrong type", () => {
    expect(
      choiceOf(
        {
          title: "Odd",
          kind: "chart",
          config: {
            viewId: 5,
            chartType: 3,
            fn: 7,
            bins: "12",
            order: "name",
            limit: "8",
            sideBySide: "yes",
          },
        },
        "t1",
      ),
    ).toMatchObject({
      tableId: "t1",
      viewId: "",
      chartType: "bar",
      fn: "count_all",
      bins: String(DEFAULT_HISTOGRAM_BINS),
      byValue: false,
      shown: "",
      sideBySide: false,
    });
  });

  it("reads back the extension a widget draws and the texts it was given", () => {
    expect(
      choiceOf(
        {
          title: "Gauge",
          kind: "extension",
          config: {
            extensionId: "gauge",
            tableId: "t2",
            viewId: "kanban",
            options: { unit: "kg", goal: 5, constructor: "odd" },
          },
        },
        "t1",
      ),
    ).toMatchObject({
      kind: "extension",
      extensionId: "gauge",
      tableId: "t2",
      viewId: "kanban",
      // A text is kept, whatever its name; what is no text is not.
      options: { unit: "kg", constructor: "odd" },
    });
    for (const options of [undefined, null, "unit", 3]) {
      expect(
        choiceOf(
          { title: "Odd", kind: "extension", config: { options } },
          "t1",
        ),
      ).toMatchObject({ extensionId: "", options: {} });
    }
  });

  it("knows the kinds of widget it draws", () => {
    for (const kind of [
      "metric",
      "chart",
      "pivot",
      "view_embed",
      "extension",
      "text",
    ]) {
      expect(isWidgetKind(kind)).toBe(true);
    }
    expect(isWidgetKind("radar")).toBe(false);
    expect(isWidgetKind("")).toBe(false);
  });
});

describe("what the form's lists show", () => {
  it("groups a new chart by a list, a person, a checkbox or a text before any other field", () => {
    const choice = chose({ kind: "chart" });
    const columns = [
      of("amount", "number", "number"),
      of("due", "date", "date"),
      of("stage", "select", "single_select"),
    ];
    expect(shownChoices(choice, columns, VIEWS).grouped).toBe("stage");
    // A list the table's engine cannot compare is no group.
    const unsorted = [
      of("amount", "number", "number"),
      of("stage", "select", "single_select", { noGroup: true }),
    ];
    expect(shownChoices(choice, unsorted, VIEWS).grouped).toBe("amount");
  });

  it("groups by a few values first, then by any field, the title last", () => {
    const choice = chose({ kind: "chart" });
    const title = of("name", "text", "text", { isPrimary: true });
    const city = of("city", "text", "text");
    const due = of("due", "date", "date");
    const grouped = (columns: CatalogColumn[]) =>
      shownChoices(choice, columns, VIEWS).grouped;
    expect(grouped([title, city, of("done", "boolean", "boolean")])).toBe(
      "done",
    );
    expect(grouped([title, due, city])).toBe("due");
    expect(grouped([title])).toBe("name");
  });

  it("offers the week or the month for whatever gives dates, a formula too", () => {
    const columns = [
      of("name", "text", "text"),
      of("due", "date", "date"),
      of("billed", "date", "formula"),
      of("seen", "datetime", "lookup"),
      of("score", "number", "formula"),
    ];
    const shown = (change: Partial<WidgetChoice>) => {
      const choice = chose({ kind: "chart", ...change });
      return shownChoices(choice, columns, VIEWS);
    };
    expect(shown({ groupBy: "due" }).dated).toBe(true);
    expect(shown({ groupBy: "billed" }).dated).toBe(true);
    expect(shown({ groupBy: "name", seriesBy: "seen" }).seriesDated).toBe(true);
    // A formula that gives a number has no week.
    expect(shown({ groupBy: "score" }).dated).toBe(false);
    expect(
      widgetConfig(
        chose({ kind: "chart", groupBy: "billed", period: "month" }),
        shown({ groupBy: "billed" }),
        columns,
      ),
    ).toMatchObject({ groupBy: "billed", period: "month" });
  });

  it("offers a title that says what the widget shows", () => {
    const titled = (change: Partial<WidgetChoice>) => {
      const choice = chose(change);
      return suggestedTitle(choice, shownChoices(choice, COLUMNS, VIEWS), {
        table: "Orders",
        columns: COLUMNS,
        views: VIEWS.map((view) => ({ ...view, name: `View ${view.id}` })),
        measure: "Sum",
        by: (table, field) => `${table} by ${field}`,
      });
    };
    expect(titled({ kind: "metric" })).toBe("Orders");
    // Nothing makes up what a text is to say.
    expect(titled({ kind: "text" })).toBe("");
    expect(titled({ kind: "metric", fn: "sum", column: "amount" })).toBe(
      "Sum · AMOUNT",
    );
    expect(titled({ kind: "chart" })).toBe("Orders by STAGE");
    expect(titled({ kind: "pivot", groupBy: "due" })).toBe("Orders by DUE");
    expect(
      titled({ kind: "chart", chartType: "histogram", binned: "amount" }),
    ).toBe("Orders · AMOUNT");
    expect(titled({ kind: "view_embed", viewId: "kanban" })).toBe(
      "Orders · View kanban",
    );
    const drawn = chose({ kind: "extension", extensionId: "map" });
    const names = {
      table: "Orders",
      columns: COLUMNS,
      views: [],
      measure: "",
      by: () => "",
    };
    expect(
      suggestedTitle(
        drawn,
        shownChoices(drawn, COLUMNS, VIEWS, EXTENSIONS),
        names,
      ),
    ).toBe("The map · Orders");
    // One the instance lacks is named as the widget names it; a new
    // widget on an instance that holds none, by its table alone.
    expect(
      suggestedTitle(drawn, shownChoices(drawn, COLUMNS, VIEWS), names),
    ).toBe("map · Orders");
    const fresh = chose({ kind: "extension" });
    expect(
      suggestedTitle(fresh, shownChoices(fresh, COLUMNS, VIEWS), names),
    ).toBe("Orders");
  });

  it("offers no order for a histogram, nor for a pie", () => {
    const ordered = (chartType: WidgetChoice["chartType"]) => {
      const choice = chose({ kind: "chart", chartType });
      return shownChoices(choice, COLUMNS, VIEWS).ordered;
    };
    expect(ordered("bar")).toBe(true);
    expect(ordered("line")).toBe(true);
    expect(ordered("pie")).toBe(false);
    expect(ordered("histogram")).toBe(false);
  });
});

describe("the settings a widget is saved with", () => {
  it("names a field for a figure that counts rows, and keeps its view", () => {
    expect(saved({ viewId: "kanban" })).toEqual({
      tableId: "t1",
      column: "name",
      fn: "count_all",
      viewId: "kanban",
    });
  });

  it("takes a figure's last value by a date first, then a number", () => {
    expect(saved({ fn: "last", column: "amount" })).toEqual({
      tableId: "t1",
      column: "amount",
      fn: "last",
      orderBy: "due",
    });
  });

  it("saves the period a figure is of, and none of what a list does not show", () => {
    const base = { tableId: "t1", column: "amount", fn: "sum" };
    const sum = { fn: "sum", column: "amount" };
    expect(saved({ ...sum, figurePeriod: "month" })).toEqual({
      ...base,
      datedBy: "due",
      period: "month",
    });
    const all = { against: "year_before", rise: "worse", datedBy: "gone" };
    expect(saved({ ...sum, ...all, figurePeriod: "week" })).toEqual({
      ...base,
      datedBy: "due",
      period: "week",
      against: "year_before",
      rise: "worse",
    });
    // A year has the one before alone; every date has none.
    expect(saved({ ...sum, ...all, figurePeriod: "year" })).toEqual({
      ...base,
      datedBy: "due",
      period: "year",
      rise: "worse",
    });
    expect(saved({ ...sum, ...all })).toEqual(base);
    // Nor a last value, which is of one row, nor a table without a date.
    expect(
      saved({ fn: "last", column: "amount", figurePeriod: "month" }),
    ).not.toHaveProperty("datedBy");
    expect(
      saved({ ...sum, ...all, figurePeriod: "month" }, [
        of("amount", "number", "number"),
      ]),
    ).toEqual(base);
  });

  it("saves a goal in the figure's unit, where one can be reached", () => {
    const sum = { fn: "sum", column: "amount" };
    const base = { tableId: "t1", column: "amount", fn: "sum" };
    const goal = { goal: "50,000", goalName: " Budget " };
    expect(saved({ ...sum, ...goal })).toEqual({
      ...base,
      goal: "50000",
      goalName: "Budget",
    });
    expect(saved({ ...sum, goal: "50" })).toEqual({ ...base, goal: "50" });
    // Its name alone says nothing.
    expect(saved({ ...sum, goalName: "Budget" })).toEqual(base);
    expect(saved({ fn: "avg", column: "took", goal: "7:30" })).toMatchObject({
      goal: "27000",
    });
    const chart = { kind: "chart" as const, groupBy: "stage", ...sum, ...goal };
    expect(saved({ ...chart, chartType: "line" })).toMatchObject({
      goal: "50000",
      goalName: "Budget",
    });
    for (const chartType of ["pie", "funnel", "histogram"] as const) {
      expect(saved({ ...chart, chartType }), chartType).not.toHaveProperty(
        "goal",
      );
    }
    expect(saved({ ...chart, kind: "pivot" as const })).not.toHaveProperty(
      "goal",
    );
    // A last value may be a text or a date.
    // A date is reached, and is no part of another.
    expect(saved({ ...sum, fn: "latest", ...goal })).not.toHaveProperty("goal");
    expect(saved({ fn: "last", column: "stage", ...goal })).not.toHaveProperty(
      "goal",
    );
    expect(saved({ fn: "last", column: "amount", ...goal })).toHaveProperty(
      "goal",
    );
  });

  it("keeps from saving a goal that is no number, while one is asked", () => {
    const savable = (patch: Partial<WidgetChoice>) => {
      const choice = {
        ...choiceOf(null, "t1"),
        fn: "sum",
        column: "amount",
        ...patch,
      };
      return widgetSavable(choice, shownChoices(choice, COLUMNS, VIEWS));
    };
    expect(savable({ goal: "50" })).toBe(true);
    expect(savable({ goal: "much" })).toBe(false);
    expect(
      savable({
        goal: "much",
        kind: "chart",
        chartType: "pie",
        groupBy: "stage",
      }),
    ).toBe(true);
  });

  it("opens on a goal as it is typed", () => {
    const opened = (config: Record<string, unknown>) =>
      choiceOf(
        { title: "Sales", kind: "metric", config },
        "t1",
        (goal) => `typed ${goal}`,
      );
    expect(opened({ goal: "50", goalName: "Budget" })).toMatchObject({
      goal: "typed 50",
      goalName: "Budget",
    });
    expect(opened({})).toMatchObject({ goal: "", goalName: "" });
  });

  it("reads back the period a figure is of, and not a chart's as one", () => {
    const config = {
      tableId: "t1",
      column: "amount",
      fn: "sum",
      datedBy: "due",
      period: "quarter",
      against: "year_before",
      rise: "better",
    };
    const opened = (kind: "metric" | "chart") =>
      choiceOf({ title: "Sales", kind, config }, "t1");
    expect(
      widgetConfig(
        opened("metric"),
        shownChoices(opened("metric"), COLUMNS, VIEWS),
        COLUMNS,
      ),
    ).toEqual(config);
    expect(opened("chart").figurePeriod).toBe("");
  });

  it("saves a chart as its lists show it", () => {
    expect(
      saved({
        kind: "chart",
        fn: "sum",
        column: "name",
        groupBy: "due",
        period: "month",
        seriesBy: "stage",
        byValue: true,
        shown: "500",
        sideBySide: true,
      }),
    ).toEqual({
      tableId: "t1",
      groupBy: "due",
      chartType: "bar",
      fn: "sum",
      // A sum reads a number: the list shows the first, not the text chosen.
      column: "amount",
      seriesBy: "stage",
      period: "month",
      order: "value",
      limit: MAX_CHART_CATEGORIES,
      sideBySide: true,
    });
  });

  it("leaves out what a chart's style or measure does not take", () => {
    expect(
      saved({
        kind: "chart",
        chartType: "pie",
        groupBy: "stage",
        seriesBy: "stage",
        period: "month",
        byValue: true,
        shown: "3",
        sideBySide: true,
      }),
    ).toEqual({
      tableId: "t1",
      groupBy: "stage",
      chartType: "pie",
      fn: "count_all",
      // How many shares, the rest being one more.
      limit: 3,
    });
    // A last value is a figure's alone: a chart turned from one counts.
    expect(saved({ kind: "chart", fn: "last", groupBy: "stage" })).toEqual({
      tableId: "t1",
      groupBy: "stage",
      chartType: "bar",
      fn: "count_all",
    });
  });

  it("takes a funnel's steps from a list, and counts them or adds them up", () => {
    // The first list, whatever a chart was grouped by before.
    expect(
      saved({
        kind: "chart",
        chartType: "funnel",
        groupBy: "due",
        seriesBy: "name",
        period: "month",
        byValue: true,
        shown: "3",
        sideBySide: true,
        fn: "avg",
        column: "amount",
      }),
    ).toEqual({
      tableId: "t1",
      groupBy: "stage",
      chartType: "funnel",
      fn: "count_all",
    });
    expect(
      saved({
        kind: "chart",
        chartType: "funnel",
        fn: "sum",
        column: "amount",
      }),
    ).toMatchObject({ groupBy: "stage", fn: "sum", column: "amount" });
    // Turned into a pivot table, it groups by any field again.
    expect(
      saved({ kind: "pivot", chartType: "funnel", groupBy: "due", fn: "max" }),
    ).toMatchObject({ rowsBy: "due", fn: "max" });
  });

  it("takes no mean of parts of a whole: a pie counts or adds up", () => {
    expect(
      saved({
        kind: "chart",
        chartType: "pie",
        groupBy: "stage",
        fn: "avg",
        column: "amount",
        shown: "5",
      }),
    ).toEqual({
      tableId: "t1",
      groupBy: "stage",
      chartType: "pie",
      fn: "count_all",
      limit: 5,
    });
    expect(
      saved({ kind: "chart", chartType: "pie", groupBy: "stage", fn: "sum" }),
    ).toMatchObject({ fn: "sum", column: "amount" });
    // A pivot table drawn from it before takes any measure.
    expect(
      saved({ kind: "pivot", chartType: "pie", groupBy: "stage", fn: "avg" }),
    ).toMatchObject({ fn: "avg" });
  });

  it("bins a number for a histogram, or a duration", () => {
    expect(
      saved({ kind: "chart", chartType: "histogram", binned: "name" }),
    ).toMatchObject({ column: "amount" });
    expect(
      saved({
        kind: "chart",
        chartType: "histogram",
        binned: "took",
        bins: "7",
      }),
    ).toEqual({
      tableId: "t1",
      chartType: "histogram",
      column: "took",
      bins: 7,
    });
  });

  it("saves a pivot table's lines, its columns, and their periods", () => {
    expect(
      saved({
        kind: "pivot",
        fn: "avg",
        column: "amount",
        groupBy: "stage",
        seriesBy: "due",
        period: "week",
        columnsPeriod: "year",
      }),
    ).toEqual({
      tableId: "t1",
      rowsBy: "stage",
      columnsBy: "due",
      columnsPeriod: "year",
      fn: "avg",
      column: "amount",
    });
  });

  it("names a period for dates alone, and a day by no period at all", () => {
    expect(
      saved({ kind: "chart", groupBy: "due", period: "day" }),
    ).not.toHaveProperty("period");
    expect(
      saved({ kind: "chart", groupBy: "stage", period: "month" }),
    ).not.toHaveProperty("period");
    expect(
      saved({ kind: "pivot", groupBy: "due", period: "month" }),
    ).toMatchObject({ rowsBy: "due", rowsPeriod: "month" });
    expect(
      saved({ kind: "pivot", groupBy: "due", period: "day" }),
    ).not.toHaveProperty("rowsPeriod");
    // Columns of a list, or of days, take no period.
    for (const change of [
      { seriesBy: "stage", columnsPeriod: "year" },
      { seriesBy: "due", columnsPeriod: "day" },
    ]) {
      expect(
        saved({ kind: "pivot", groupBy: "name", ...change }),
      ).not.toHaveProperty("columnsPeriod");
    }
    expect(
      saved({
        kind: "pivot",
        groupBy: "name",
        seriesBy: "",
        columnsPeriod: "year",
      }),
    ).toEqual({ tableId: "t1", rowsBy: "name", fn: "count_all" });
  });

  it("stands a chart's series side by side only when it has series", () => {
    expect(
      saved({ kind: "chart", groupBy: "stage", sideBySide: true }),
    ).not.toHaveProperty("sideBySide");
  });

  it("embeds the view the list shows: the first while none is chosen", () => {
    expect(saved({ kind: "view_embed" })).toEqual({
      tableId: "t1",
      viewId: "grid",
    });
  });
});

describe("a text", () => {
  const saved = (change: Partial<WidgetChoice>, columns = COLUMNS) => {
    const choice = chose({ kind: "text", ...change });
    const shown = shownChoices(choice, columns, null);
    return {
      savable: widgetSavable(choice, shown),
      config: widgetConfig(choice, shown, columns),
    };
  };

  it("is saved with what is typed and names no table, in a base with none too", () => {
    const typed = { title: "Before tax", text: "  All of **it**.\n" };
    for (const columns of [COLUMNS, []]) {
      expect(saved(typed, columns)).toEqual({
        savable: true,
        config: { text: "All of **it**." },
      });
    }
    expect(saved({ title: "Before tax", text: " " }).config).toEqual({});
  });

  it("asks for its title, which nothing makes up", () => {
    expect(saved({ title: " ", text: "All of it" }).savable).toBe(false);
  });

  it("is read back as it was typed", () => {
    const config = { text: "# Before tax" };
    expect(
      choiceOf({ title: "Tax", kind: "text", config }, "t1"),
    ).toMatchObject({ kind: "text", title: "Tax", text: "# Before tax" });
  });
});

describe("an extension's widget", () => {
  const shownOf = (change: Partial<WidgetChoice>, extensions = EXTENSIONS) => {
    const choice = chose({ kind: "extension", ...change });
    const shown = shownChoices(choice, COLUMNS, VIEWS, extensions);
    return { choice, shown };
  };
  const savedOf = (change: Partial<WidgetChoice>, extensions = EXTENSIONS) => {
    const { choice, shown } = shownOf(change, extensions);
    return widgetConfig(choice, shown, COLUMNS);
  };

  it("shows the extension chosen, and the first for a new widget", () => {
    expect(shownOf({ extensionId: "map" }).shown).toMatchObject({
      extension: { id: "map" },
      extensionGone: null,
    });
    expect(shownOf({}).shown).toMatchObject({
      extension: { id: "gauge" },
      extensionGone: null,
    });
    expect(shownOf({}, []).shown).toMatchObject({
      extension: undefined,
      extensionGone: null,
    });
  });

  it("keeps the extension a widget draws when this instance lacks it", () => {
    const gone = { extensionId: "gone", options: { unit: "kg", zoom: "4" } };
    // Not the first of the list in its place: the widget would be given
    // to another extension, and its rows with it.
    expect(shownOf(gone).shown).toMatchObject({
      extension: undefined,
      extensionGone: "gone",
    });
    expect(shownOf(gone, []).shown.extensionGone).toBe("gone");
    expect(savedOf({ ...gone, viewId: "kanban" })).toEqual({
      extensionId: "gone",
      tableId: "t1",
      viewId: "kanban",
      options: { unit: "kg", zoom: "4" },
    });
    const { choice, shown } = shownOf(gone, []);
    expect(widgetSavable(choice, shown)).toBe(true);
  });

  it("saves the extension and the view its lists show", () => {
    expect(savedOf({})).toEqual({
      extensionId: "gauge",
      tableId: "t1",
      viewId: "grid",
      options: {},
    });
    expect(savedOf({ extensionId: "map", viewId: "kanban" })).toEqual({
      extensionId: "map",
      tableId: "t1",
      viewId: "kanban",
      options: {},
    });
  });

  it("saves the texts typed for the options of the extension shown, and no other", () => {
    expect(
      savedOf({
        extensionId: "gauge",
        // `zoom` was typed while the other extension was chosen.
        options: { unit: "  kg ", goal: "   ", zoom: "4", constructor: "x" },
      }).options,
    ).toEqual({ unit: "kg" });
    const inherited = extension("odd", {
      options: [{ key: "constructor", label: "Odd" }],
    });
    // An option named as something every object answers for is not typed.
    expect(savedOf({ extensionId: "odd" }, [inherited]).options).toEqual({});
  });

  it("is saved only on an instance that holds an extension", () => {
    const savable = (extensions: InstalledExtension[]) => {
      const { choice, shown } = shownOf({}, extensions);
      return widgetSavable(choice, shown);
    };
    expect(savable(EXTENSIONS)).toBe(true);
    expect(savable([])).toBe(false);
  });
});

describe("whether the widget can be saved", () => {
  const savable = (change: Partial<WidgetChoice>, columns = COLUMNS) => {
    const choice = chose(change);
    return widgetSavable(choice, shownChoices(choice, columns, VIEWS));
  };

  it("saves what its lists can show", () => {
    expect(savable({})).toBe(true);
    expect(savable({ kind: "chart", groupBy: "stage" })).toBe(true);
    expect(savable({ kind: "view_embed" }, [])).toBe(true);
    expect(savable({ fn: "sum", column: "amount" })).toBe(true);
    expect(savable({ fn: "last", column: "amount" })).toBe(true);
    expect(savable({ kind: "chart", chartType: "histogram" })).toBe(true);
    // A figure that counts rows needs no field it can sort, bin or group.
    const words = [of("name", "text", "text")];
    expect(savable({}, words)).toBe(true);
    const unsorted = [of("name", "text", "text", { noCompare: true })];
    expect(savable({}, unsorted)).toBe(true);
  });

  it("refuses a widget that its table cannot draw, not one without a title", () => {
    expect(savable({ title: "  " })).toBe(true);
    const words = [of("name", "text", "text")];
    // Nothing to add up, to put in order, to bin, or to group by.
    expect(savable({ fn: "sum" }, words)).toBe(false);
    expect(savable({ fn: "last" }, words)).toBe(false);
    expect(savable({ kind: "chart", chartType: "histogram" }, words)).toBe(
      false,
    );
    const unsorted = [of("name", "text", "text", { noCompare: true })];
    expect(savable({ kind: "pivot" }, unsorted)).toBe(false);
  });

  it("refuses a chart grouped, or split in series, by a field it can no longer group by", () => {
    // Saved before the server refused it: the list keeps it, to be changed.
    const columns = [
      of("amount", "number", "number"),
      of("notes", "text", "long_text", { noGroup: true }),
    ];
    expect(savable({ kind: "chart", groupBy: "notes" }, columns)).toBe(false);
    expect(
      savable({ kind: "chart", groupBy: "amount", seriesBy: "notes" }, columns),
    ).toBe(false);
    expect(savable({ kind: "chart", groupBy: "amount" }, columns)).toBe(true);
  });

  it("refuses a funnel on a table without a list to take its steps from", () => {
    const funnel = { kind: "chart", chartType: "funnel" } as const;
    expect(savable(funnel)).toBe(true);
    const listless = [
      of("name", "text", "text"),
      of("tags", "options", "multi_select"),
    ];
    expect(savable({ ...funnel, groupBy: "tags" }, listless)).toBe(false);
    expect(savable({ kind: "chart", groupBy: "tags" }, listless)).toBe(true);
    expect(
      savable(funnel, [...listless, of("state", "text", "row_state")]),
    ).toBe(true);
  });

  it("holds a pivot table to its groups, though its chart was a histogram", () => {
    const unsorted = [of("amount", "number", "number", { noCompare: true })];
    expect(savable({ kind: "pivot", chartType: "histogram" }, unsorted)).toBe(
      false,
    );
  });
});
