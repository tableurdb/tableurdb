import type { FilterCondition, FilterGroup } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  chipValueText,
  filterChips,
  withoutChip,
  type ChipWords,
} from "./filter-chips";

const words: ChipWords = {
  me: "me",
  checked: "checked",
  unchecked: "unchecked",
  period: (mode, op) =>
    ({ days_ago: "N days ago", past_hours: "the past N hours" })[mode] ??
    (op === "is_within" ? "rolling" : mode),
  person: (id) => (id === "u1" ? "Ada" : undefined),
  state: (key, of) =>
    of?.find((state) => state.key === key)?.label ??
    (key === "draft" ? "Draft" : key),
};

const field = (
  kind: CatalogColumn["kind"],
  more: Partial<CatalogColumn> = {},
) => ({ kind, fieldType: "text", holds: null, ...more }) as CatalogColumn;

const filter: FilterGroup = {
  conjunction: "or",
  conditions: [
    { column: "status", op: "is", value: "Done" },
    {
      conjunction: "and",
      conditions: [
        { column: "owner", op: "is_any_of", value: ["u1", "me"] },
        { column: "due", op: "is_before", value: { mode: "today" } },
      ],
    },
  ],
};

describe("filterChips", () => {
  it("keeps a nested group whole and says how the chips join", () => {
    const { conjunction, chips } = filterChips(filter);
    expect(conjunction).toBe("or");
    expect(chips.map((chip) => chip.kind)).toEqual(["condition", "group"]);
    expect(chips[1]).toMatchObject({ kind: "group", count: 2 });
  });

  it("gives no chip to a condition still waiting for its value", () => {
    const { chips } = filterChips({
      conjunction: "and",
      conditions: [
        { column: "cost", op: "is", value: "" },
        { column: "status", op: "is", value: "Done" },
        {
          conjunction: "or",
          conditions: [{ column: "owner", op: "is_any_of", value: [] }],
        },
      ],
    });
    // The chip keeps its condition's place, which its cross removes.
    expect(chips).toMatchObject([{ kind: "condition", index: 1 }]);
  });

  it("removes a top-level chip, the group with all it holds", () => {
    expect(withoutChip(filter, 1)).toEqual({
      conjunction: "or",
      conditions: [{ column: "status", op: "is", value: "Done" }],
    });
    expect(withoutChip(withoutChip(filter, 1), 0)).toBeNull();
    expect(filterChips(undefined).chips).toEqual([]);
  });
});

describe("chipValueText", () => {
  const said = (
    value: FilterCondition["value"],
    column: CatalogColumn | undefined,
    op: FilterCondition["op"] = "is",
  ) => chipValueText({ op, value }, column, words);

  it("names people and periods instead of ids and modes", () => {
    const owner = field("user");
    const due = field("date");
    expect(said(["u1", "me", "u9"], owner)).toBe("Ada, me, u9");
    expect(said("me", owner)).toBe("me");
    expect(said({ mode: "days_ago", days: 3 }, due)).toBe("3 days ago");
    expect(said({ mode: "days_ago" }, due)).toBe("0 days ago");
    expect(
      said({ mode: "past_hours", hours: 2 }, field("datetime"), "is_within"),
    ).toBe("the past 2 hours");
    expect(said({ mode: "exact", date: "2026-11-10" }, due)).toBe("2026-11-10");
    expect(said(true, field("boolean"))).toBe("checked");
  });

  it("names a looked-up person, and a row's state by its word", () => {
    expect(said(["u1"], field("array", { holds: "people" }))).toBe("Ada");
    const state = field("text", { fieldType: "row_state" });
    expect(said("draft", state)).toBe("Draft");
    expect(said(["draft", "gone"], state)).toBe("Draft, gone");
    // Brought from another table, by that table's own words.
    const states = [{ key: "draft", label: "Received" }];
    expect(said(["draft"], field("array", { states }))).toBe("Received");
    expect(said("draft", field("text"))).toBe("draft");
  });

  it("leaves a text and a choice as they are, whatever they are called", () => {
    const own = { ...words, me: "Moi" };
    const text = (column: CatalogColumn) =>
      chipValueText({ op: "is_any_of", value: ["me", "u1"] }, column, own);
    expect(text(field("text"))).toBe("me, u1");
    expect(text(field("options"))).toBe("me, u1");
    expect(text(field("array"))).toBe("me, u1");
    expect(text(field("users"))).toBe("Moi, Ada");
  });

  it("says a period as its operator reads it", () => {
    const next = { mode: "next_month" } as const;
    expect(said(next, field("date"))).toBe("next_month");
    expect(said(next, field("date"), "is_within")).toBe("rolling");
  });

  it("says nothing for an empty value", () => {
    expect(said(null, undefined)).toBe("");
    expect(said("", undefined)).toBe("");
    expect(said(undefined, undefined)).toBe("");
  });
});
