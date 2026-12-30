import { describe, expect, it } from "vitest";
import {
  chosenCondition,
  DASHBOARD_PERIODS,
  type DashboardFilter,
  dashboardChoiceSchema,
  dashboardChoicesSchema,
  dashboardFilterOn,
  dashboardFiltersFor,
  dashboardFiltersSchema,
  filteredField,
  type FilteredField,
  forgetFieldInDashboard,
  MAX_DASHBOARD_FILTERS,
  sharedFamily,
} from "./dashboard-filters";
import { filterInputSchema, filterOperatorsFor } from "./filter";
import { REMOVED_FIELD } from "./view-config";

const tasks = "0b5c4f3e-8a5e-4c43-9f61-2d4b8d1c7a10";
const orders = "7d2f4b1a-3c5e-4f6a-8b9c-0d1e2f3a4b5c";
const clients = "5a1c2e3f-6b7d-4e8f-9a0b-1c2d3e4f5a6b";

const field = (
  name: string,
  kind: FilteredField["kind"],
  more: Partial<FilteredField> = {},
): FilteredField => ({ name, kind, fieldType: kind, ...more });
const due = field("due", "date");
const sentAt = field("sent_at", "datetime");
const status = field("status", "text", { fieldType: "single_select" });
const tags = field("tags", "options", { fieldType: "multi_select" });
const title = field("title", "text");
const owner = field("owner", "user");
const team = field("team", "users");
const paid = field("paid", "boolean");
const client = field("client", "links", { targetTableId: clients });
const task = field("task", "links", { targetTableId: tasks });
const amount = field("amount", "number");
const emails = field("emails", "array", { fieldType: "lookup" });

const filter = (
  id: string,
  fields: Array<[string, string]>,
): DashboardFilter => ({
  id,
  label: id,
  fields: fields.map(([tableId, column]) => ({ tableId, column })),
});

describe("a dashboard's filters", () => {
  it("takes one field a table, and one filter a name", () => {
    const takes = (filters: unknown) =>
      dashboardFiltersSchema.safeParse(filters).success;
    const period = filter("peri", [
      [tasks, "due"],
      [orders, "sent_at"],
    ]);
    expect(takes([])).toBe(true);
    expect(takes([period])).toBe(true);
    expect(takes([period, { ...period, id: "othe" }])).toBe(true);
    expect(takes([period, period])).toBe(false);
    expect(takes([filter("none", [])])).toBe(false);
    expect(
      takes([
        filter("twice", [
          [tasks, "due"],
          [tasks, "made"],
        ]),
      ]),
    ).toBe(false);
    expect(takes([{ ...period, id: "No" }])).toBe(false);
    expect(takes([{ ...period, label: " " }])).toBe(false);
    expect(
      takes(
        Array.from({ length: MAX_DASHBOARD_FILTERS + 1 }, (_, index) => ({
          ...period,
          id: `many${index}`,
        })),
      ),
    ).toBe(false);
  });

  it("chooses as every field is chosen, or by a part of their text", () => {
    expect(sharedFamily([])).toBeNull();
    expect(sharedFamily([due, sentAt])).toBe("period");
    expect(sharedFamily([status, tags])).toBe("options");
    expect(sharedFamily([owner, team])).toBe("people");
    expect(sharedFamily([paid])).toBe("checkbox");
    expect(sharedFamily([title, emails])).toBe("text");
    // An option and a text are both read by a part of what they say.
    expect(sharedFamily([status, title])).toBe("text");
    // Two links are one choice when they lead to the same rows.
    expect(sharedFamily([client, { ...client, name: "buyer" }])).toBe("links");
    expect(sharedFamily([client, task])).toBe("text");
    expect(sharedFamily([due, title])).toBeNull();
    expect(sharedFamily([owner, title])).toBeNull();
    expect(sharedFamily([amount])).toBeNull();
    expect(
      sharedFamily([field("state", "text", { fieldType: "row_state" })]),
    ).toBeNull();
  });

  it("reads a choice as a condition its field takes", () => {
    const cases: Array<[FilteredField, unknown]> = [
      [status, { values: ["Open"] }],
      [tags, { values: ["a", "b"] }],
      [owner, { values: ["me"] }],
      [team, { values: ["me"] }],
      [client, { values: ["12"] }],
      [client, { text: "Ac" }],
      [emails, { text: "@" }],
      [title, { text: "x" }],
      [paid, { checked: false }],
      [sentAt, { from: "2026-01-01" }],
      [due, { until: "2026-01-31" }],
      [due, { from: "2026-01-01", until: "2026-01-31" }],
      ...DASHBOARD_PERIODS.map((period): [FilteredField, unknown] => [
        due,
        { period },
      ]),
    ];
    for (const [on, chosen] of cases) {
      const condition = chosenCondition(
        on,
        dashboardChoiceSchema.parse(chosen),
      );
      expect(condition, JSON.stringify(chosen)).toBeDefined();
      if (!condition) continue;
      expect(filterOperatorsFor(on.kind)).toContain(condition.op);
      expect(
        filterInputSchema.safeParse({
          conjunction: "and",
          conditions: [condition],
        }).success,
      ).toBe(true);
    }
    expect(chosenCondition(due, { from: "2026-01-01" })).toEqual({
      column: "due",
      op: "is_on_or_after",
      value: { mode: "exact", date: "2026-01-01" },
    });
    expect(chosenCondition(paid, { checked: false })).toEqual({
      column: "paid",
      op: "is",
      value: false,
    });
  });

  it("says nothing of a field a choice is not for", () => {
    expect(chosenCondition(due, { values: ["Open"] })).toBeUndefined();
    expect(chosenCondition(due, { text: "2026" })).toBeUndefined();
    expect(chosenCondition(paid, { values: ["Open"] })).toBeUndefined();
    expect(chosenCondition(title, { period: "today" })).toBeUndefined();
    expect(chosenCondition(title, { checked: true })).toBeUndefined();
    expect(chosenCondition(owner, { text: "Al" })).toBeUndefined();
    expect(chosenCondition(amount, { text: "12" })).toBeUndefined();
    expect(
      chosenCondition({ ...status, noCompare: true }, { values: ["Open"] }),
    ).toBeUndefined();
  });

  it("refuses a choice that says nothing, or not a day", () => {
    const takes = (choice: unknown) =>
      dashboardChoiceSchema.safeParse(choice).success;
    expect(takes({ values: [] })).toBe(false);
    expect(takes({ text: "  " })).toBe(false);
    expect(takes({})).toBe(false);
    expect(takes({ from: "2026-02-30" })).toBe(false);
    expect(takes({ period: "exact" })).toBe(false);
    expect(takes({ values: ["a"], text: "a" })).toBe(false);
  });

  it("takes one choice a filter, and no more than a dashboard has", () => {
    const takes = (count: number) =>
      dashboardChoicesSchema.safeParse(
        Object.fromEntries(
          Array.from({ length: count }, (_, at) => [
            `filter${String(at)}`,
            { text: "a" },
          ]),
        ),
      ).success;
    expect(takes(0)).toBe(true);
    expect(takes(MAX_DASHBOARD_FILTERS)).toBe(true);
    expect(takes(MAX_DASHBOARD_FILTERS + 1)).toBe(false);
    expect(
      dashboardChoicesSchema.safeParse({ state: { filter: "1 = 1" } }).success,
    ).toBe(false);
  });

  it("knows a field of the catalog by what a filter needs of it", () => {
    const column = { name: "client", kind: "text", fieldType: "link" } as const;
    expect(
      filteredField({ ...column, relation: { targetTableId: clients } }),
    ).toMatchObject({ ...column, targetTableId: clients });
    expect(
      filteredField({ ...column, relation: null }).targetTableId,
    ).toBeUndefined();
  });

  it("filters each table by its own field, and names what left it whole", () => {
    const filters = [
      filter("period", [
        [tasks, "due"],
        [orders, "sent_at"],
      ]),
      filter("state", [[tasks, "status"]]),
    ];
    const choices = {
      period: { period: "this_month" as const },
      state: { values: ["Open"] },
    };
    const on = (id: string, fields: FilteredField[]) =>
      dashboardFilterOn(filters, choices, { id, fields });
    expect(on(tasks, [due, status])).toEqual({
      filter: {
        conjunction: "and",
        conditions: [
          { column: "due", op: "is", value: { mode: "this_month" } },
          { column: "status", op: "is_any_of", value: ["Open"] },
        ],
      },
      apart: [],
    });
    expect(on(orders, [sentAt])).toMatchObject({
      filter: { conditions: [{ column: "sent_at" }] },
      apart: [{ id: "state" }],
    });
    expect(on(clients, [title])).toMatchObject({
      filter: undefined,
      apart: [{ id: "period" }, { id: "state" }],
    });
    // Its field in the trash or changed to another kind: not filtered.
    expect(on(tasks, [title]).apart).toHaveLength(2);
    // Nothing chosen: nothing to say, whichever the table.
    expect(dashboardFilterOn(filters, {}, { id: clients, fields: [] })).toEqual(
      { filter: undefined, apart: [] },
    );
    // What is chosen of the date a figure is of a period by is that period,
    // and no condition of the one before.
    const dated = (more: DashboardFilter[] = []) =>
      dashboardFilterOn(
        [...filters, ...more],
        { ...choices, again: { from: "2026-01-01" } },
        { id: tasks, fields: [due, status], datedBy: "due" },
      );
    expect(dated()).toEqual({
      filter: {
        conjunction: "and",
        conditions: [{ column: "status", op: "is_any_of", value: ["Open"] }],
      },
      apart: [],
      chosen: { period: "this_month" },
    });
    // It is of one: a second filter by the same date is told as unheard.
    expect(dated([filter("again", [[tasks, "due"]])])).toMatchObject({
      apart: [{ id: "again" }],
      chosen: { period: "this_month" },
    });
    // Not a date any more: a condition like another.
    expect(
      dashboardFilterOn(filters, choices, {
        id: tasks,
        fields: [due, status],
        datedBy: "status",
      }),
    ).toMatchObject({
      filter: { conditions: [{ column: "due" }, { column: "status" }] },
      chosen: undefined,
    });
    // A filter named as every object answers is one nobody chose.
    expect(
      dashboardFilterOn(
        [filter("constructor", [[tasks, "due"]])],
        {},
        { id: tasks, fields: [due] },
      ),
    ).toEqual({ filter: undefined, apart: [] });
  });

  it("tells a reader of no field hidden from them, nor of a filter it empties", () => {
    const stored = [
      filter("period", [
        [tasks, "due"],
        [orders, "salary_day"],
      ]),
      filter("pay", [[orders, "salary"]]),
      filter("state", [[tasks, "status"]]),
    ];
    const shown = (_table: string, column: string) =>
      !column.startsWith("salary");
    expect(dashboardFiltersFor(stored, shown)).toEqual([
      filter("period", [[tasks, "due"]]),
      filter("state", [[tasks, "status"]]),
    ]);
  });

  it("marks a field deleted for good, on its own table", () => {
    const stored = [
      filter("period", [
        [tasks, "due"],
        [orders, "due"],
      ]),
      filter("state", [[tasks, "status"]]),
    ];
    expect(forgetFieldInDashboard(stored, tasks, "due")).toEqual([
      filter("period", [
        [tasks, REMOVED_FIELD],
        [orders, "due"],
      ]),
      stored[1],
    ]);
    expect(forgetFieldInDashboard(stored, orders, "status")).toBeNull();
  });
});
