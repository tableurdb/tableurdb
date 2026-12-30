import { describe, expect, it } from "vitest";
import { chosenCondition, type FilteredField } from "./dashboard-filters";
import { choiceOfGroup, choicePressed } from "./dashboard-press";

const field = (
  name: string,
  kind: FilteredField["kind"],
  more: Partial<FilteredField> = {},
): FilteredField => ({ name, kind, fieldType: kind, ...more });
const status = field("status", "text", { fieldType: "single_select" });
const tags = field("tags", "options", { fieldType: "multi_select" });
const region = field("region", "text");
const owner = field("owner", "user");
const team = field("team", "users");
const paid = field("paid", "boolean");
const due = field("due", "date");
const client = field("client", "links", { targetTableId: "c" });
const emails = field("emails", "array", { fieldType: "lookup" });
/** A group of the filter's own field, chosen. */
const of = (
  one: FilteredField,
  key: string | null,
  span?: Parameters<typeof choiceOfGroup>[3],
) => choiceOfGroup([one], one, key, span);

describe("a group chosen in its dashboard's filter", () => {
  it("is an option, a person, a box, or a whole text", () => {
    expect(of(status, "To do")).toEqual({ values: ["To do"] });
    expect(of(owner, "u1")).toEqual({ values: ["u1"] });
    expect(of(paid, "true")).toEqual({ checked: true });
    expect(of(paid, "false")).toEqual({ checked: false });
    expect(of(region, "North")).toEqual({ text: "North", whole: true });
    // Read with a text, an option is chosen by its text.
    expect(choiceOfGroup([status, region], status, "To do")).toEqual({
      text: "To do",
      whole: true,
    });
  });

  it("is the days a date's group covers", () => {
    const days = (span: Parameters<typeof choiceOfGroup>[3], key: string) =>
      of(due, key, span);
    expect(days(undefined, "2026-02-28")).toEqual({
      from: "2026-02-28",
      until: "2026-02-28",
    });
    expect(days("week", "2026-12-28")).toEqual({
      from: "2026-12-28",
      until: "2027-01-03",
    });
    expect(days("month", "2028-02-01")).toEqual({
      from: "2028-02-01",
      until: "2028-02-29",
    });
    expect(days("quarter", "2026-10-01")).toEqual({
      from: "2026-10-01",
      until: "2026-12-31",
    });
    expect(days("year", "2026-01-01")).toEqual({
      from: "2026-01-01",
      until: "2026-12-31",
    });
    expect(days("month", "not a day")).toBeUndefined();
  });

  it("covers the days of a year before 100 too", () => {
    expect(of(due, "0026-03-01", "month")).toEqual({
      from: "0026-03-01",
      until: "0026-03-31",
    });
    expect(of(due, "0026-01-01", "year")).toEqual({
      from: "0026-01-01",
      until: "0026-12-31",
    });
  });

  it("is none where the filter would keep other rows with its own", () => {
    // Rows that hold "a" and "b" are one group; the filter knows "a" and "b".
    expect(of(tags, "a, b")).toBeUndefined();
    expect(choiceOfGroup([status, tags], tags, "a")).toBeUndefined();
    expect(of(team, "u1")).toBeUndefined();
    expect(of(emails, "a@example.org")).toBeUndefined();
    // Two clients may be called so.
    expect(of(client, "Ada")).toBeUndefined();
    // The rows that hold nothing are none of its choices.
    for (const one of [status, owner, paid, region, due]) {
      expect(of(one, null)).toBeUndefined();
    }
    expect(of(region, "")).toBeUndefined();
    expect(of(region, " North")).toBeUndefined();
    expect(of(region, "x".repeat(201))).toBeUndefined();
    expect(
      of(field("body", "text", { noCompare: true }), "North"),
    ).toBeUndefined();
    // Nothing chooses a number, nor two fields that are not alike.
    expect(of(field("amount", "number"), "3")).toBeUndefined();
    expect(choiceOfGroup([due, paid], due, "2026-01-01")).toBeUndefined();
  });

  it("reads a whole text in each field a filter stands for", () => {
    const north = { text: "North", whole: true } as const;
    expect(chosenCondition(region, north)).toEqual({
      column: "region",
      op: "is_any_of",
      value: ["North"],
    });
    expect(chosenCondition(emails, north)).toEqual({
      column: "emails",
      op: "has_any_of",
      value: ["North"],
    });
    expect(chosenCondition(tags, north)).toEqual({
      column: "tags",
      op: "has_any_of",
      value: ["North"],
    });
    // A row linked is known by its id, a long text by a part of it alone.
    expect(chosenCondition(client, north)).toBeUndefined();
    expect(
      chosenCondition(field("body", "text", { noCompare: true }), north),
    ).toBeUndefined();
  });
});

describe("a group pressed where something is chosen already", () => {
  // A Wednesday.
  const at = { today: "2026-03-18", weekStart: "monday" as const };
  const march = { from: "2026-03-01", until: "2026-03-31" };
  const pressed = (
    group: Parameters<typeof choicePressed>[0],
    present: Parameters<typeof choicePressed>[1],
  ) => choicePressed(group, present, due, at);

  it("keeps the days both have, and is chosen once they are all", () => {
    const some = { from: "2026-03-10", until: "2026-03-20" };
    expect(pressed(march, some)).toEqual({ choice: some, chosen: true });
    const week = { from: "2026-03-09", until: "2026-03-15" };
    const both = { from: "2026-03-10", until: "2026-03-15" };
    expect(pressed(week, some)).toEqual({ choice: both, chosen: false });
    expect(pressed(week, both)).toEqual({ choice: both, chosen: true });
    // One end alone leaves the group's own at the other.
    expect(pressed(march, { from: "2026-03-10" })).toEqual({
      choice: { from: "2026-03-10", until: "2026-03-31" },
      chosen: false,
    });
    expect(pressed(march, { until: "2026-03-20" })).toEqual({
      choice: { from: "2026-03-01", until: "2026-03-20" },
      chosen: false,
    });
  });

  it("reads a period by its name, on the reader's day and week", () => {
    const week = { from: "2026-03-30", until: "2026-04-05" };
    expect(pressed(week, { period: "this_month" })).toEqual({
      choice: { from: "2026-03-30", until: "2026-03-31" },
      chosen: false,
    });
    // The month of a chart by month is all there is already.
    expect(pressed(march, { period: "this_month" }).chosen).toBe(true);
    const sunday = choicePressed(march, { period: "this_week" }, due, {
      ...at,
      weekStart: "sunday",
    });
    expect(sunday.choice).toEqual({ from: "2026-03-15", until: "2026-03-21" });
  });

  it("takes the place of what has none of its days, or is no days", () => {
    const april = { from: "2026-04-01", until: "2026-04-30" };
    expect(pressed(march, april)).toEqual({ choice: march, chosen: false });
    expect(pressed(march, undefined)).toEqual({
      choice: march,
      chosen: false,
    });
    const won = { values: ["Won"] };
    const both = { values: ["Won", "Lost"] };
    expect(choicePressed(won, both, status, at)).toEqual({
      choice: won,
      chosen: false,
    });
    expect(choicePressed(won, won, status, at).chosen).toBe(true);
  });
});
