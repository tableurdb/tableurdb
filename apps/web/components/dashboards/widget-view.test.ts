import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  categoriesAsked,
  embeddedViewId,
  fieldKept,
  fieldShown,
  filterViewId,
  groupChoices,
  lastValueText,
  measurableFields,
  measuredColumn,
  measureShown,
  orderingFields,
  rowsLeftOut,
  settingLabel,
  widgetFault,
  widgetViews,
} from "./widget-view";

const VIEWS = [{ id: "grid" }, { id: "kanban" }];

describe("groupChoices", () => {
  const of = (name: string, patch: Record<string, unknown> = {}) =>
    ({
      name,
      kind: "text",
      fieldType: "text",
      config: {},
      ...patch,
    }) as unknown as CatalogColumn;
  const fields = [
    of("name"),
    of("notes", { noCompare: true, noGroup: true }),
    of("albums", { fieldType: "relation_one_to_many", noGroup: true }),
    of("kept", { controlPlane: true }),
    of("files", { fieldType: "attachment" }),
  ];

  it("offers only what the server groups", () => {
    expect(groupChoices(fields, "").map((field) => field.name)).toEqual([
      "name",
    ]);
  });

  it("keeps a field saved before it was refused, to be changed", () => {
    expect(groupChoices(fields, "notes").map((field) => field.name)).toEqual([
      "name",
      "notes",
    ]);
  });
});

describe("embeddedViewId", () => {
  it("takes the view chosen", () => {
    expect(embeddedViewId(VIEWS, "kanban")).toBe("kanban");
  });

  it("takes the first, the one the list shows, while none is chosen", () => {
    expect(embeddedViewId(VIEWS, "")).toBe("grid");
    expect(embeddedViewId([{ id: "only" }], "")).toBe("only");
  });

  it("leaves a view of another table for this table's first", () => {
    expect(embeddedViewId(VIEWS, "of-another-table")).toBe("grid");
  });

  it("has none to give while the table's views are not read", () => {
    expect(embeddedViewId([], "")).toBe("");
  });
});

const FIELDS = [
  { name: "title", kind: "text" as const, fieldType: "text" },
  { name: "amount", kind: "number" as const, fieldType: "number" },
  { name: "margin", kind: "number" as const, fieldType: "formula" },
  { name: "due", kind: "date" as const, fieldType: "date" },
  { name: "paid", kind: "boolean" as const, fieldType: "boolean" },
];

describe("fieldShown", () => {
  it("takes the field chosen while the list holds it", () => {
    expect(fieldShown(FIELDS, "margin")).toBe("margin");
  });

  it("takes the list's first, the one it shows, for a field of another table or none", () => {
    expect(fieldShown(FIELDS, "of_another_table")).toBe("title");
    expect(fieldShown(FIELDS, "")).toBe("title");
  });

  it("has none to give while the list is empty", () => {
    expect(fieldShown([], "amount")).toBe("");
  });
});

describe("fieldKept", () => {
  it("keeps the field chosen while the list holds it", () => {
    expect(fieldKept(FIELDS, "due")).toBe("due");
  });

  it("keeps none for a field the list does not hold: it may be left empty", () => {
    expect(fieldKept(FIELDS, "of_another_table")).toBe("");
    expect(fieldKept(FIELDS, "")).toBe("");
  });
});

describe("measurableFields", () => {
  const names = (fn: string) =>
    measurableFields(FIELDS, fn).map((field) => field.name);

  it("gives a sum, a mean, and an extreme the fields that read as a number", () => {
    for (const fn of ["sum", "avg", "min", "max"]) {
      expect(names(fn), fn).toEqual(["amount", "margin"]);
    }
  });

  it("gives the count of filled rows any field but a checkbox, and a count of rows none", () => {
    expect(names("count_filled")).toEqual(["title", "amount", "margin", "due"]);
    expect(names("count_all")).toEqual([]);
  });

  it("gives a measure the form does not offer the fields the server gives it", () => {
    expect(names("earliest")).toEqual(["due"]);
    expect(names("checked")).toEqual(["paid"]);
    expect(names("no_such_measure")).toEqual([]);
  });
});

describe("the last value of a field", () => {
  const more = [
    ...FIELDS,
    { name: "sent", kind: "datetime" as const, fieldType: "datetime" },
    { name: "owner", kind: "user" as const, fieldType: "user" },
    { name: "tags", kind: "options" as const, fieldType: "multi_select" },
    { name: "meta", kind: "text" as const, fieldType: "json" },
  ];

  it("is read of a field that holds one value: a text, a number, a date", () => {
    expect(measurableFields(more, "last").map((field) => field.name)).toEqual([
      "title",
      "amount",
      "margin",
      "due",
      "sent",
    ]);
  });

  it("is the last by a date or an instant first, then by a number", () => {
    expect(orderingFields(more).map((field) => field.name)).toEqual([
      "due",
      "sent",
      "amount",
      "margin",
    ]);
    // A table of texts and checkboxes has nothing to order by.
    expect(
      orderingFields(
        FIELDS.filter(
          (field) => field.kind === "text" || field.kind === "boolean",
        ),
      ),
    ).toEqual([]);
  });

  it("is a figure's measure only: a chart counts rows in its place", () => {
    expect(measureShown("metric", "last")).toBe("last");
    expect(measureShown("chart", "last")).toBe("count_all");
    expect(measureShown("pivot", "last")).toBe("count_all");
    expect(measureShown("chart", "sum")).toBe("sum");
  });

  const column = (patch: Record<string, unknown>) =>
    ({
      name: "value",
      kind: "text",
      fieldType: "text",
      config: {},
      ...patch,
    }) as unknown as CatalogColumn;

  it("is written as its field writes a cell", () => {
    expect(
      lastValueText(
        "1200.5",
        column({
          kind: "number",
          fieldType: "number",
          config: {
            number: { style: "currency", currency: "EUR", precision: 2 },
          },
        }),
        "en",
      ),
    ).toBe("€1,200.50");
    expect(
      lastValueText(
        "2026-03-31",
        column({ kind: "date", fieldType: "date" }),
        "en",
      ),
    ).toBe("31/03/2026");
    // A text that looks like a number stays the text it is.
    expect(lastValueText("000123", column({}), "en")).toBe("000123");
  });

  it("is a dash while there is none, and the bare value of a field not known", () => {
    expect(lastValueText(null, column({}), "en")).toBe("—");
    expect(lastValueText("", column({}), "en")).toBe("—");
    expect(lastValueText("Fee", undefined, "en")).toBe("Fee");
  });
});

describe("rowsLeftOut", () => {
  it("counts the rows of the view the widget does not show", () => {
    expect(rowsLeftOut(20, 153)).toBe(133);
  });

  it("leaves none out of a short view, or of one that was not counted", () => {
    expect(rowsLeftOut(3, 3)).toBe(0);
    expect(rowsLeftOut(20, undefined)).toBe(0);
    expect(rowsLeftOut(20, null)).toBe(0);
  });
});

describe("measuredColumn", () => {
  const TABLES = [
    { id: "invoices", columns: [{ name: "amount" }, { name: "paid_on" }] },
    { id: "clients", columns: [{ name: "amount" }] },
  ];

  it("finds the field a widget measures, in the widget's table", () => {
    expect(
      measuredColumn(TABLES, { tableId: "invoices", column: "amount" }),
    ).toBe(TABLES[0]?.columns[0]);
  });

  it("has none for a widget that counts rows, a field that is gone, or a catalog not read yet", () => {
    expect(measuredColumn(TABLES, { tableId: "invoices" })).toBeUndefined();
    expect(
      measuredColumn(TABLES, { tableId: "invoices", column: "vat" }),
    ).toBeUndefined();
    expect(
      measuredColumn(TABLES, { tableId: "gone", column: "amount" }),
    ).toBeUndefined();
    expect(
      measuredColumn(undefined, { tableId: "invoices", column: "amount" }),
    ).toBeUndefined();
  });
});

describe("categoriesAsked", () => {
  it("takes a whole number of categories, within what a chart draws", () => {
    expect(categoriesAsked("15", 40)).toBe(15);
    expect(categoriesAsked(" 7.9 ", 40)).toBe(7);
    expect(categoriesAsked("400", 40)).toBe(40);
    expect(categoriesAsked("0", 40)).toBe(1);
  });

  it("asks for none in particular when nothing, or no number, is typed", () => {
    expect(categoriesAsked("", 40)).toBeNull();
    expect(categoriesAsked("   ", 40)).toBeNull();
    expect(categoriesAsked("many", 40)).toBeNull();
  });

  it("names the field a setting names, by the reader's catalog", () => {
    const tables = [
      {
        id: "t1",
        columns: [
          { name: "region", label: "Region" },
          { name: "day", label: "Day" },
        ],
      },
    ];
    const config = { tableId: "t1", rowsBy: "region", columnsBy: "salary" };
    expect(settingLabel(tables, config, "rowsBy")).toBe("Region");
    // A field hidden from the reader, or a setting that names none.
    expect(settingLabel(tables, config, "columnsBy")).toBeUndefined();
    expect(settingLabel(tables, config, "seriesBy")).toBeUndefined();
    expect(settingLabel(undefined, config, "rowsBy")).toBeUndefined();
  });
});

describe("the views a widget may read", () => {
  const view = (id: string, more = {}) => ({
    id,
    personal: false,
    viewType: "grid",
    ...more,
  });

  it("are those everyone has and that draw rows: no personal view, no form", () => {
    const views = [
      view("grid"),
      view("mine", { personal: true }),
      view("form", { viewType: "form" }),
      view("board", { viewType: "kanban" }),
    ];
    expect(widgetViews(views).map((item) => item.id)).toEqual([
      "grid",
      "board",
    ]);
  });

  it("shows as a figure's filter the view chosen, or the whole table once it is gone", () => {
    const views = [{ id: "grid" }];
    expect(filterViewId(views, "grid")).toBe("grid");
    expect(filterViewId(views, "")).toBe("");
    expect(filterViewId(views, "deleted")).toBe("");
    // Not read yet: what was chosen stands, and is not saved away.
    expect(filterViewId(null, "deleted")).toBe("deleted");
  });
});

describe("a widget whose read is refused", () => {
  it("says what is gone when trying again would answer the same", () => {
    expect(widgetFault("unknown_view")).toBe("view");
    expect(widgetFault("invalid_view")).toBe("personal");
    expect(widgetFault("unknown_table")).toBe("table");
    expect(widgetFault("unknown_column")).toBe("field");
    expect(widgetFault("figure_without_date")).toBe("undated");
    expect(widgetFault("invalid_filter")).toBe("filter");
  });

  it("is tried again for anything else, a code named like an object's own included", () => {
    expect(widgetFault("internal_error")).toBeNull();
    expect(widgetFault("request_rejected")).toBeNull();
    expect(widgetFault("constructor")).toBeNull();
    expect(widgetFault(undefined)).toBeNull();
  });
});
