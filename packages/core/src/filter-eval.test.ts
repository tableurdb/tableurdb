import { describe, expect, it } from "vitest";
import type { DateMode, FilterKind, WithinMode } from "./filter";
import { evaluateFilter, filterFields, filterKeepsOut } from "./filter-eval";
import type { FilterCondition } from "./filter";
import type { WeekStart } from "./week";

const context = {
  kinds: new Map<string, FilterKind>([["due", "date"]]),
  timeZone: "Europe/Paris",
  weekStart: undefined as WeekStart | undefined,
  // Monday 9 March 2026, 00:30 in Paris (23:30 UTC the day before).
  now: new Date("2026-03-08T23:30:00Z"),
};

function matches(
  op: "is" | "is_within",
  mode: DateMode | WithinMode,
  due: string,
  weekStart?: WeekStart,
) {
  return evaluateFilter(
    {
      conjunction: "and",
      conditions: [{ column: "due", op, value: { mode } }],
    },
    { due },
    { ...context, weekStart },
  );
}

function shift(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

describe("an instant's day, read in the application", () => {
  // 9 March, 00:30 in Paris; 8 March, 19:30 in New York.
  const at = "2026-03-08T23:30:00Z";
  const on = (
    value: FilterCondition["value"],
    zones?: ReadonlyMap<string, string>,
  ) =>
    evaluateFilter(
      { conjunction: "and", conditions: [{ column: "at", op: "is", value }] },
      { at },
      {
        ...filterFields([{ name: "at", kind: "datetime" }]),
        timeZone: "Europe/Paris",
        weekStart: undefined,
        now: new Date("2026-03-09T02:00:00Z"),
        ...(zones ? { zones } : {}),
      },
    );
  const there = filterFields([
    { name: "at", kind: "datetime", ownZone: "America/New_York" },
  ]).zones;

  it("is the reader's, unless the field keeps a zone", () => {
    expect(on({ mode: "exact", date: "2026-03-09" })).toBe(true);
    expect(on({ mode: "exact", date: "2026-03-09" }, there)).toBe(false);
    expect(on({ mode: "exact", date: "2026-03-08" }, there)).toBe(true);
  });

  it("is compared with today as it is there", () => {
    // 02:00 UTC on the 9th is still the 8th in New York.
    expect(on({ mode: "today" }, there)).toBe(true);
    expect(on({ mode: "today" })).toBe(true);
    expect(on({ mode: "yesterday" }, there)).toBe(false);
  });
});

describe("a date condition's calendar periods, read in the application", () => {
  it.each([
    ["this_week", "2026-03-09", "2026-03-15"],
    ["last_week", "2026-03-02", "2026-03-08"],
    ["next_week", "2026-03-16", "2026-03-22"],
    ["this_month", "2026-03-01", "2026-03-31"],
    ["last_month", "2026-02-01", "2026-02-28"],
    ["next_month", "2026-04-01", "2026-04-30"],
    ["this_year", "2026-01-01", "2026-12-31"],
    ["last_year", "2025-01-01", "2025-12-31"],
    ["next_year", "2027-01-01", "2027-12-31"],
  ] as const)("%s runs from %s to %s, both included", (mode, first, last) => {
    expect(matches("is", mode, first)).toBe(true);
    expect(matches("is", mode, last)).toBe(true);
    expect(matches("is", mode, shift(first, -1))).toBe(false);
    expect(matches("is", mode, shift(last, 1))).toBe(false);
  });

  it.each([
    ["this_week", "2026-03-09", "2026-03-15"],
    ["this_month", "2026-03-01", "2026-03-31"],
    ["this_year", "2026-01-01", "2026-12-31"],
  ] as const)(
    "within %s is the same period, from %s to %s",
    (mode, first, last) => {
      expect(matches("is_within", mode, first)).toBe(true);
      expect(matches("is_within", mode, last)).toBe(true);
      expect(matches("is_within", mode, shift(first, -1))).toBe(false);
      expect(matches("is_within", mode, shift(last, 1))).toBe(false);
    },
  );

  it.each([
    ["sunday", "2026-03-08", "2026-03-14"],
    ["saturday", "2026-03-07", "2026-03-13"],
  ] as const)(
    "a week that starts on a %s runs from %s to %s",
    (weekStart, first, last) => {
      for (const day of [first, last]) {
        expect(matches("is", "this_week", day, weekStart)).toBe(true);
        expect(matches("is", "last_week", shift(day, -7), weekStart)).toBe(
          true,
        );
        expect(matches("is_within", "this_week", day, weekStart)).toBe(true);
      }
      expect(matches("is", "this_week", shift(first, -1), weekStart)).toBe(
        false,
      );
      expect(matches("is", "this_week", shift(last, 1), weekStart)).toBe(false);
    },
  );

  it("within next_month is a month from today, not the month after this one", () => {
    expect(matches("is_within", "next_month", "2026-03-09")).toBe(true);
    expect(matches("is_within", "next_month", "2026-04-09")).toBe(true);
    expect(matches("is_within", "next_month", "2026-04-10")).toBe(false);
    expect(matches("is", "next_month", "2026-03-09")).toBe(false);
  });
});

describe("a number condition, read in the application as the SQL reads it", () => {
  const numbers = {
    kinds: new Map<string, FilterKind>([["n", "number"]]),
    timeZone: "UTC",
    weekStart: undefined,
  };
  const test = (answer: unknown, op: string, value: unknown) =>
    evaluateFilter(
      {
        conjunction: "and",
        conditions: [{ column: "n", op: op as never, value: value as never }],
      },
      { n: answer },
      numbers,
    );

  it("reads a value the SQL reads, exactly", () => {
    expect(test("1000", "is", " 1e3 ")).toBe(true);
    expect(test("0.5", "is", "+.5")).toBe(true);
    expect(test("5", "is", "5.")).toBe(true);
    expect(test(1000, "gte", "1E3")).toBe(true);
    expect(test("0", "is", "0e9999")).toBe(true);
    expect(test("11.5", "is", "11,5")).toBe(true);
    // Past what a float tells apart.
    expect(test("12345678901234567890", "is", "12345678901234567891")).toBe(
      false,
    );
    expect(test("12345678901234567891", "gt", "12345678901234567890")).toBe(
      true,
    );
    expect(test("0.3", "is", "0.30000000000000001")).toBe(false);
    expect(
      test("12345678901234567890", "is_between", ["", "12345678901234567889"]),
    ).toBe(false);
  });

  it("leaves out a value the SQL does not read, a hexadecimal one among them", () => {
    for (const value of [
      "0x10",
      "0b11",
      "0o7",
      "1e9999",
      "Infinity",
      "1_000",
    ]) {
      expect(test("16", "is", value), value).toBeNull();
      expect(test("16", "is_between", [value, ""]), value).toBeNull();
    }
  });

  it("reads an answer as the form's field would keep it", () => {
    // Kept as 1500 and 5: the row the answers make matches.
    expect(test("1 500", "gt", "1000")).toBe(true);
    expect(test("€5", "is", "5")).toBe(true);
    // Not a number the field would keep: no row would match.
    expect(test("0x10", "gt", "10")).toBe(false);
    expect(test("0x10", "is_not", "16")).toBe(true);
    expect(test("1e9999", "gt", "0")).toBe(false);
  });
});

/** Each operator of a kind, over a value that passes and one that does not. */
describe("a condition on a value of each kind", () => {
  const ME = "00000000-0000-4000-8000-000000000001";
  const SOMEONE = "00000000-0000-4000-8000-000000000002";
  const read = (kind: FilterKind, op: string, value: unknown, x: unknown) =>
    evaluateFilter(
      {
        conjunction: "and",
        conditions: [{ column: "x", op: op as never, value: value as never }],
      },
      { x },
      {
        kinds: new Map([["x", kind]]),
        timeZone: "Pacific/Auckland",
        weekStart: undefined,
        me: ME,
        // 10 March 2026, 01:00 in Auckland, still the 9th in UTC.
        now: new Date("2026-03-09T12:00:00Z"),
      },
    );

  it.each<[FilterKind, string, unknown, unknown, unknown]>([
    ["text", "is", "acme", "ACME", "Acme 2"],
    ["text", "is_not", "acme", "Beta", "Acme"],
    ["text", "is_not", "acme", null, "ACME"],
    ["text", "contains", "CM", "Acme", "Beta"],
    ["text", "contains", "%", "50%", "50"],
    ["text", "not_contains", "cm", null, "Acme"],
    ["text", "starts_with", "AC", "acme", "my acme"],
    ["text", "ends_with", "ME", "acme", "acme 2"],
    ["text", "is_any_of", ["Acme", "Beta"], "Beta", "beta"],
    ["text", "is_none_of", ["Acme"], "acme", "Acme"],
    ["text", "is_none_of", ["Acme"], null, "Acme"],
    ["text", "is", 7, "7", "70"],
    ["text", "is_empty", undefined, "", "a"],
    ["text", "is_not_empty", undefined, "a", ""],
    ["number", "is", 7, "7.0", "7.1"],
    ["number", "is_not", 7, null, "7"],
    ["number", "is_not", 7, "8", "7.0"],
    ["number", "gt", 7, "7.1", "7"],
    ["number", "gte", 7, "7", "6.9"],
    ["number", "lt", 7, "6.9", "7"],
    ["number", "lte", 7, "7", "7.1"],
    ["number", "gt", -1, "0", null],
    ["number", "lt", 1, "0", null],
    ["number", "is_between", ["1", "7"], "1", "0.9"],
    ["number", "is_between", ["1", "7"], "7", "7.1"],
    ["number", "is_between", ["", "7"], "-5", null],
    ["boolean", "is", true, true, false],
    ["boolean", "is", false, null, true],
    ["date", "is", "2026-02-28", "2026-02-28", "2026-03-01"],
    ["date", "is_not", "2026-02-28", null, "2026-02-28"],
    ["date", "is_before", "2026-02-28", "2026-02-27", "2026-02-28"],
    ["date", "is_after", "2026-02-28", "2026-03-01", "2026-02-28"],
    ["date", "is_on_or_before", "2026-02-28", "2026-02-28", "2026-03-01"],
    ["date", "is_on_or_after", "2026-02-28", "2026-02-28", "2026-02-27"],
    ["date", "is_before", "2026-02-28", "2026-02-27", null],
    ["date", "is_between", ["2026-02-01", ""], "2026-02-01", "2026-01-31"],
    ["date", "is_between", ["", "2026-02-28"], "2026-02-28", "2026-03-01"],
    ["date", "is", { mode: "today" }, "2026-03-10", "2026-03-09"],
    ["date", "is", { mode: "yesterday" }, "2026-03-09", "2026-03-10"],
    ["date", "is", { mode: "tomorrow" }, "2026-03-11", "2026-03-10"],
    ["date", "is", { mode: "days_ago", days: 10 }, "2026-02-28", "2026-03-01"],
    [
      "date",
      "is",
      { mode: "days_from_now", days: 2 },
      "2026-03-12",
      "2026-03-11",
    ],
    // An instant falls on its day where the reader is; a wall clock as it is.
    [
      "datetime",
      "is",
      { mode: "today" },
      "2026-03-09T11:00:00Z",
      "2026-03-09T10:59:59Z",
    ],
    [
      "datetime",
      "is",
      { mode: "today" },
      "2026-03-10T00:00",
      "2026-03-09T23:59",
    ],
    [
      "datetime",
      "is",
      { mode: "today" },
      "2026-03-10T10:00:00+13:00",
      "2026-03-09T23:00:00+13:00",
    ],
    ["user", "is", ["me"], ME, SOMEONE],
    ["user", "is_any_of", ["me"], [ME], [SOMEONE]],
    ["user", "is_not", "me", null, ME],
    ["user", "is_none_of", [ME], SOMEONE, ME],
    ["users", "has_any_of", ["me"], [SOMEONE, ME], [SOMEONE]],
    ["options", "has_any_of", ["vip", "new"], ["new"], ["old"]],
    ["options", "has_all_of", ["vip", "new"], ["new", "old", "vip"], ["vip"]],
    ["options", "has_none_of", ["vip"], [], ["vip", "new"]],
    [
      "options",
      "is_exactly",
      ["vip", "new"],
      ["new", "vip"],
      ["new", "vip", "old"],
    ],
    ["options", "is_exactly", ["vip", "new"], ["vip", "new"], ["vip"]],
    ["options", "contains", "VI", ["new", "vip"], ["new"]],
    ["options", "not_contains", "vi", null, ["vip"]],
    ["options", "is_empty", undefined, [], ["vip"]],
    ["files", "is_empty", undefined, [], [{ key: "a" }]],
    ["files", "is_not_empty", undefined, [{ key: "a" }], null],
  ])("%s %s %j keeps %j, not %j", (kind, op, value, kept, left) => {
    expect(read(kind, op, value, kept)).toBe(true);
    expect(read(kind, op, value, left)).toBe(false);
  });

  it.each<[string, unknown, string, string]>([
    ["is_before", { mode: "now" }, "11:59:59Z", "12:00:00Z"],
    ["is_after", { mode: "now" }, "12:00:01Z", "12:00:00Z"],
    ["is_before", { mode: "hours_ago", hours: 2 }, "09:59:59Z", "10:00:00Z"],
    [
      "is_after",
      { mode: "minutes_from_now", minutes: 5 },
      "12:05:01Z",
      "12:05:00Z",
    ],
    [
      "is_within",
      { mode: "past_minutes", minutes: 30 },
      "11:30:00Z",
      "11:29:59Z",
    ],
    ["is_within", { mode: "past_hours", hours: 1 }, "12:00:00Z", "12:00:01Z"],
    ["is_within", { mode: "next_hours", hours: 1 }, "13:00:00Z", "11:59:59Z"],
    // The same moment, as another zone writes it.
    [
      "is_within",
      { mode: "next_minutes", minutes: 1 },
      "14:00:30+02:00",
      "14:01:30+02:00",
    ],
  ])("by the clock, %s %j keeps %s, not %s", (op, value, kept, left) => {
    expect(read("datetime", op, value, `2026-03-09T${kept}`)).toBe(true);
    expect(read("datetime", op, value, `2026-03-09T${left}`)).toBe(false);
  });

  it("reads a wall clock by the zone it hangs in, and an empty cell as none", () => {
    const soon = { mode: "next_hours", hours: 1 };
    expect(read("datetime", "is_within", soon, "2026-03-10T01:30")).toBe(true);
    expect(read("datetime", "is_within", soon, "2026-03-10T02:30")).toBe(false);
    expect(read("datetime", "is_within", soon, null)).toBe(false);
    expect(read("datetime", "is_before", { mode: "now" }, "")).toBe(false);
  });

  it("reads the checkboxes and the numbers a link's rows hold by their text", () => {
    expect(read("array", "has_any_of", ["true"], [false, true])).toBe(true);
    expect(read("array", "has_any_of", ["true"], [false, null])).toBe(false);
    expect(read("array", "has_none_of", ["true"], [true])).toBe(false);
    expect(read("array", "contains", "TRU", [true])).toBe(true);
    expect(read("array", "has_any_of", ["7.5"], [7.5, "5"])).toBe(true);
  });

  it("reads the rows a field links to by their ids, and by a part of their labels", () => {
    const acme = { id: "a1", label: "Acme" };
    const beta = { id: "b1", label: "Beta 50%" };
    expect(read("links", "has_any_of", ["a1"], [beta, acme])).toBe(true);
    expect(read("links", "has_any_of", ["a1"], [beta])).toBe(false);
    expect(read("links", "has_none_of", ["a1"], [beta])).toBe(true);
    expect(read("links", "has_none_of", ["a1"], [acme])).toBe(false);
    expect(read("links", "contains", "ACM", [beta, acme])).toBe(true);
    // An id is no label, a label no id.
    expect(read("links", "contains", "a1", [acme])).toBe(false);
    expect(read("links", "has_any_of", ["Acme"], [acme])).toBe(false);
    expect(read("links", "not_contains", "acme", [beta])).toBe(true);
    expect(read("links", "not_contains", "50%", [beta])).toBe(false);
    expect(read("links", "is_empty", undefined, [])).toBe(true);
    expect(read("links", "is_not_empty", undefined, [acme])).toBe(true);
    // A cell not read yet, and a row linked that has no name.
    expect(read("links", "has_none_of", ["a1"], undefined)).toBe(true);
    expect(
      read("links", "contains", "a", [null, { id: "c1", label: null }]),
    ).toBe(false);
  });

  it.each<[FilterKind, string, unknown]>([
    ["text", "is", ""],
    ["text", "is", true],
    ["text", "is_any_of", []],
    ["number", "gt", " "],
    ["number", "is_between", "7"],
    ["number", "is_between", ["1", "2", "3"]],
    ["number", "is_between", ["", ""]],
    ["boolean", "is", "true"],
    ["date", "is", "soon"],
    ["date", "is", { mode: "exact" }],
    ["date", "is", { mode: "past_days", days: 3 }],
    ["date", "is_within", { mode: "today" }],
    ["date", "is_before", { mode: "now" }],
    ["datetime", "is", { mode: "now" }],
    ["datetime", "is_within", { mode: "past_hours" }],
    ["date", "is_between", ["", ""]],
    ["user", "is", []],
    ["options", "has_any_of", ""],
    ["options", "contains", ""],
    ["links", "has_any_of", []],
    ["links", "contains", ""],
    ["links", "is", "a1"],
  ])("%s %s %j constrains nothing", (kind, op, value) => {
    expect(read(kind, op, value, "x")).toBeNull();
  });

  it("keeps no row by a condition that still names the reader's attribute", () => {
    expect(read("text", "is", { attribute: "team" }, "team")).toBe(false);
  });
});

describe("a group read in the application", () => {
  const kinds = new Map<string, FilterKind>([["x", "text"]]);
  const x = (value: string) => ({ column: "x", op: "is" as const, value });
  const read = (
    conjunction: "and" | "or",
    conditions: Parameters<typeof evaluateFilter>[0]["conditions"],
  ) =>
    evaluateFilter(
      { conjunction, conditions },
      { x: "a" },
      { kinds, timeZone: "UTC", weekStart: undefined },
    );

  it("asks for all of its conditions, or for one, and leaves out the blank ones", () => {
    expect(read("and", [x("a"), x("b")])).toBe(false);
    expect(read("or", [x("a"), x("b")])).toBe(true);
    expect(read("and", [x("a"), x("")])).toBe(true);
    expect(read("or", [x("b"), x("")])).toBe(false);
    expect(read("and", [])).toBeNull();
    expect(
      read("and", [x("a"), { conjunction: "or", conditions: [x("b")] }]),
    ).toBe(false);
    expect(
      read("and", [x("a"), { conjunction: "or", conditions: [x("")] }]),
    ).toBe(true);
  });
});

describe("a value no row of a filter can hold", () => {
  const kinds = new Map<string, FilterKind>([
    ["stage", "text"],
    ["owner", "users"],
  ]);
  type Conditions = Parameters<typeof evaluateFilter>[0]["conditions"];
  const out = (
    value: unknown,
    conditions: Conditions,
    conjunction: "and" | "or" = "and",
    column = "stage",
  ) =>
    filterKeepsOut({ conjunction, conditions }, column, value, {
      kinds,
      timeZone: "UTC",
      weekStart: undefined,
      me: "u1",
    });
  const but = { column: "stage", op: "is_none_of" as const, value: ["Done"] };
  const only = { column: "stage", op: "is_any_of" as const, value: ["Done"] };
  const other = { column: "city", op: "is" as const, value: "Lyon" };

  it("is one its field's own conditions leave out", () => {
    expect(out("Done", [but])).toBe(true);
    expect(out("To do", [but])).toBe(false);
    expect(out(null, [but])).toBe(false);
    expect(out("Done", [only])).toBe(false);
    expect(out("To do", [only])).toBe(true);
    expect(out(null, [only])).toBe(true);
    const mine = { column: "owner", op: "has_any_of" as const, value: ["me"] };
    expect(out(["u1"], [mine], "and", "owner")).toBe(false);
    expect(out(["u2"], [mine], "and", "owner")).toBe(true);
  });

  it("is told beside a condition on another field, unless either is enough", () => {
    expect(out("Done", [but, other])).toBe(true);
    expect(out("To do", [but, other])).toBe(false);
    expect(out("Done", [but, other], "or")).toBe(false);
    expect(
      out("Done", [other, { conjunction: "or", conditions: [but, only] }]),
    ).toBe(false);
    expect(
      out("To do", [other, { conjunction: "or", conditions: [only, only] }]),
    ).toBe(true);
  });

  it("is none where nothing is said, or where the reader's attribute says it", () => {
    expect(out("Done", [])).toBe(false);
    expect(out("Done", [{ ...only, value: [] }])).toBe(false);
    expect(out("To do", [{ ...only, value: { attribute: "stage" } }])).toBe(
      false,
    );
  });
});

describe("a condition on a field that holds several values", () => {
  const held = (
    condition: FilterCondition,
    value: unknown,
    kind: FilterKind = "array",
  ) =>
    evaluateFilter(
      { conjunction: "and", conditions: [condition] },
      { [condition.column]: value },
      {
        kinds: new Map([[condition.column, kind]]),
        people: new Set(["their_owners"]),
        timeZone: "UTC",
        weekStart: undefined,
        me: "u-1",
      },
    );

  it("finds a lookup of blanks empty, as its cell shows it", () => {
    const empty = { column: "city", op: "is_empty" } as const;
    expect(held(empty, [])).toBe(true);
    expect(held(empty, [null, ""])).toBe(true);
    expect(held(empty, [null, "Lyon"])).toBe(false);
    expect(held(empty, [false])).toBe(false);
    expect(held({ column: "city", op: "is_not_empty" }, [null])).toBe(false);
  });

  it("reads `me` as the reader among people alone", () => {
    const mine: Omit<FilterCondition, "column"> = {
      op: "has_any_of",
      value: ["me"],
    };
    expect(held({ column: "their_owners", ...mine }, ["u-1"])).toBe(true);
    expect(held({ column: "team", ...mine }, ["u-1"], "users")).toBe(true);
    expect(held({ column: "their_tags", ...mine }, ["u-1"])).toBe(false);
    expect(held({ column: "their_tags", ...mine }, ["me"])).toBe(true);
    expect(held({ column: "tags", ...mine }, ["me"], "options")).toBe(true);
    expect(
      held({ column: "name", op: "is_any_of", value: ["me"] }, "me", "text"),
    ).toBe(true);
  });
});
