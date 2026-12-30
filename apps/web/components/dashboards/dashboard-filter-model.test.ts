import { MAX_CHOSEN_VALUES, MAX_DASHBOARD_FILTERS } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import {
  choiceLost,
  columnsAlong,
  dashboardSearchSchema,
  draftOf,
  familyOfPlaces,
  filterOf,
  freshFilterId,
  detailOffered,
  optionsOffered,
  placesOf,
  toggled,
  withChoice,
  withField,
} from "./dashboard-filter-model";

const column = (name: string, kind: string, more: object = {}): CatalogColumn =>
  ({
    name,
    label: name[0]?.toUpperCase() + name.slice(1),
    kind,
    fieldType: kind,
    config: {},
    ...more,
  }) as unknown as CatalogColumn;
const table = (id: string, columns: CatalogColumn[]): CatalogTable =>
  ({ id, name: id, columns }) as unknown as CatalogTable;
const select = (name: string, options: string[]) =>
  column(name, "text", {
    fieldType: "single_select",
    config: { options: options.map((option) => ({ name: option })) },
  });

const tasks = table("tasks", [
  column("title", "text"),
  column("due", "date"),
  select("status", ["Open", "Done"]),
  column("amount", "number"),
]);
const orders = table("orders", [
  column("due", "datetime"),
  select("status", ["Done", "Sent"]),
  column("client", "links", { relation: { targetTableId: "clients" } }),
]);
const visits = table("visits", [column("due", "text")]);

describe("a choice an automation keeps", () => {
  const on = (tableId: string, name = "status") => ({ tableId, column: name });
  const both = [on("tasks"), on("orders")];
  const filter = { id: "state", label: "State", fields: both };
  const lost = (
    choice: Parameters<typeof choiceLost>[1]["choice"],
    { now = [filter], tables = [tasks, orders] } = {},
  ) => choiceLost(now[0], { choice, fields: both }, tables);

  it("stands while its filter reads its fields and one option is left", () => {
    expect(lost({ values: ["Sent", "Never"] })).toBe(false);
    // A field added to it is followed, as on the screen.
    const calls = table("calls", [select("status", ["Open"])]);
    const more = { ...filter, fields: [...both, on("calls")] };
    expect(
      lost(
        { values: ["Sent"] },
        { now: [more], tables: [tasks, orders, calls] },
      ),
    ).toBe(false);
    const person = table("tasks", [column("who", "user")]);
    const people = [on("tasks", "who")];
    expect(
      choiceLost(
        { ...filter, fields: people },
        { choice: { values: ["gone"] }, fields: people },
        [person],
      ),
    ).toBe(false);
  });

  it("is lost with its filter, a field, its options, or how it was chosen", () => {
    const values = { values: ["Done"] };
    expect(lost(values, { now: [] })).toBe(true);
    expect(lost(values, { now: [{ ...filter, fields: [on("tasks")] }] })).toBe(
      true,
    );
    // Hidden from its author, or deleted.
    expect(lost(values, { tables: [tasks] })).toBe(true);
    expect(lost({ values: ["Never"] })).toBe(true);
    // One of its fields converted: to a text, then to a number.
    for (const kind of ["text", "number"]) {
      const converted = table("orders", [column("status", kind)]);
      expect(lost(values, { tables: [tasks, converted] }), kind).toBe(true);
    }
    expect(lost({ text: "Done" })).toBe(true);
  });
});

describe("the choices in an address", () => {
  const read = (filters: unknown) =>
    dashboardSearchSchema.parse({ filters }).filters;

  it("keeps each choice that reads, and leaves out one that does not", () => {
    expect(
      read({
        when: { period: "this_month" },
        state: { values: ["Open"] },
        broken: { period: "someday" },
        cut: "Ope",
      }),
    ).toEqual({
      when: { period: "this_month" },
      state: { values: ["Open"] },
    });
    expect(read({ broken: 1 })).toBeUndefined();
    expect(read("Open")).toBeUndefined();
    expect(read(undefined)).toBeUndefined();
    const many = Object.fromEntries(
      Array.from({ length: MAX_DASHBOARD_FILTERS + 5 }, (_, index) => [
        `f${index}`,
        { text: "a" },
      ]),
    );
    expect(Object.keys(read(many) ?? {})).toHaveLength(MAX_DASHBOARD_FILTERS);
  });

  it("keeps the detail asked of the dates, and none it does not know", () => {
    const dates = (value: unknown) =>
      dashboardSearchSchema.parse({ dates: value }).dates;
    expect(dates("week")).toBe("week");
    expect(dates("hour")).toBeUndefined();
    expect(dates(["week"])).toBeUndefined();
  });

  it("changes one choice, and leaves the address bare once none is left", () => {
    const month = { period: "this_month" as const };
    expect(withChoice({}, "when", month)).toEqual({ when: month });
    expect(withChoice({ when: month }, "state", { text: "a" })).toEqual({
      when: month,
      state: { text: "a" },
    });
    expect(withChoice({ when: month }, "when", undefined)).toBeUndefined();
  });

  it("picks and unpicks a value, no more of them than are kept", () => {
    expect(toggled(["a"], "b")).toEqual(["a", "b"]);
    expect(toggled(["a", "b"], "a")).toEqual(["b"]);
    const full = Array.from({ length: MAX_CHOSEN_VALUES }, (_, i) => `v${i}`);
    expect(toggled(full, "one more")).toEqual(full);
  });
});

describe("the detail of a dashboard's dates", () => {
  const chart = (tableId: string, groupBy: string) => ({
    kind: "chart",
    config: { tableId, groupBy },
  });

  it("is offered once one of its widgets groups some its reader is shown", () => {
    expect(detailOffered([], [tasks])).toBe(false);
    expect(detailOffered([chart("tasks", "status")], [tasks])).toBe(false);
    expect(
      detailOffered(
        [chart("tasks", "status"), chart("orders", "due")],
        [tasks, orders],
      ),
    ).toBe(true);
    expect(detailOffered([chart("tasks", "due")], [orders])).toBe(false);
    expect(detailOffered([chart("tasks", "due")], undefined)).toBe(false);
  });
});

describe("what a filter reads", () => {
  it("finds the fields that are there, and how they are chosen in", () => {
    const filter = {
      fields: [
        { tableId: "tasks", column: "due" },
        { tableId: "orders", column: "gone" },
        { tableId: "elsewhere", column: "due" },
      ],
    };
    const places = placesOf(filter, [tasks, orders]);
    expect(places.map((place) => place.table.id)).toEqual(["tasks"]);
    expect(familyOfPlaces(places)).toBe("period");
    expect(familyOfPlaces([])).toBeNull();
  });

  it("offers the options of all its fields, each once", () => {
    const fields = ["tasks", "orders"].map((tableId) => ({
      tableId,
      column: "status",
    }));
    expect(
      optionsOffered(placesOf({ fields }, [tasks, orders])).map(
        (option) => option.name,
      ),
    ).toEqual(["Open", "Done", "Sent"]);
  });
});

describe("a filter being written", () => {
  const blank = { id: "abcd", label: "", fields: {} };

  it("offers in a table the fields one choice reads along with the others", () => {
    const names = (columns: CatalogColumn[]) => columns.map(({ name }) => name);
    // No figure: a sum is not chosen by its value.
    expect(names(columnsAlong(tasks, []))).toEqual(["title", "due", "status"]);
    const [due] = orders.columns;
    if (!due) throw new Error("no field");
    expect(names(columnsAlong(tasks, [due]))).toEqual(["due"]);
  });

  it("brings the field of the same name with the first one chosen", () => {
    const all = [tasks, orders, visits];
    const first = withField(blank, all, "tasks", "due");
    // Not the text called the same: a date is not chosen as a text is.
    expect(first.fields).toEqual({ tasks: "due", orders: "due" });
    // Taken out, it does not come back by itself.
    const without = withField(first, all, "orders", "");
    expect(withField(without, all, "tasks", "due").fields).toEqual({
      tasks: "due",
      orders: "",
    });
  });

  it("is a filter once it reads a field, named by it when left without a name", () => {
    expect(filterOf(blank, "")).toBeUndefined();
    expect(filterOf({ ...blank, label: "When" }, "When")).toBeUndefined();
    const read = { ...blank, fields: { tasks: "due", orders: "" } };
    const kept = {
      id: "abcd",
      label: "Due",
      fields: [{ tableId: "tasks", column: "due" }],
    };
    expect(filterOf(read, "Due")).toEqual(kept);
    expect(filterOf(draftOf(kept), "Other")).toEqual(kept);
  });

  it("takes a name of its own in the address", () => {
    expect(freshFilterId([])).toMatch(/^[a-z0-9]{4,16}$/);
  });
});
