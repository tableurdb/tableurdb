import { describe, expect, it } from "vitest";
import { namedRefusal } from "./errors";
import {
  MAX_FILTER_CONDITIONS,
  MAX_FILTER_DEPTH,
  andFilters,
  attributeOf,
  awaitsValue,
  filterAttributes,
  filterGap,
  filterGroupSchema,
  filterInputSchema,
  filterKeeping,
  filterRenaming,
  resolveAttributes,
  type FilterCondition,
  type FilterGroup,
} from "./filter";

const own = {
  conjunction: "and" as const,
  conditions: [{ column: "seller", op: "is" as const, value: "ada" }],
};

describe("filterGap", () => {
  it("lets a filter whose every condition has its value be saved", () => {
    expect(filterGap(own)).toBeNull();
    expect(
      filterGap({
        conjunction: "or",
        conditions: [
          own,
          { column: "region", op: "is_empty" },
          { column: "paid", op: "is", value: false },
          { column: "amount", op: "is_between", value: ["10", ""] },
        ],
      }),
    ).toBeNull();
  });

  it("refuses a filter or a group without a condition", () => {
    expect(filterGap({ conjunction: "and", conditions: [] })).toEqual({
      kind: "empty",
    });
    expect(
      filterGap({
        conjunction: "and",
        conditions: [own, { conjunction: "or", conditions: [] }],
      }),
    ).toEqual({ kind: "empty" });
  });

  it("names the first condition still waiting for its value", () => {
    for (const value of [
      undefined,
      null,
      "",
      [],
      ["", ""],
      { mode: "exact" as const },
    ]) {
      expect(
        filterGap({
          conjunction: "and",
          conditions: [own, { column: "region", op: "is", value }],
        }),
      ).toEqual({ kind: "blank", column: "region" });
    }
  });
});

describe("a rule naming the reader's attribute (ADR 0142)", () => {
  const rule: FilterGroup = {
    conjunction: "and",
    conditions: [
      { column: "ward", op: "is", value: { attribute: "ward" } },
      {
        conjunction: "or",
        conditions: [
          { column: "teams", op: "has_any_of", value: { attribute: "team" } },
          { column: "site", op: "is", value: { attribute: "site" } },
        ],
      },
      { column: "status", op: "is", value: "open" },
    ],
  };

  it("takes an attribute's key, and refuses one that is no key", () => {
    expect(filterGroupSchema.safeParse(rule).success).toBe(true);
    for (const attribute of ["Ward", "1ward", "ward-name", ""]) {
      expect(
        filterGroupSchema.safeParse({
          conjunction: "and",
          conditions: [{ column: "ward", op: "is", value: { attribute } }],
        }).success,
      ).toBe(false);
    }
  });

  it("lists the attributes it names, each once", () => {
    expect(filterAttributes(rule).sort()).toEqual(["site", "team", "ward"]);
  });

  it("reads as the reader's values, and leaves one they hold none of as written", () => {
    const held: Record<string, string[]> = {
      ward: ["3", "4"],
      team: ["night"],
      site: [],
    };
    expect(resolveAttributes(rule, (key) => held[key])).toEqual({
      conjunction: "and",
      conditions: [
        {
          conjunction: "or",
          conditions: [
            { column: "ward", op: "is", value: "3" },
            { column: "ward", op: "is", value: "4" },
          ],
        },
        {
          conjunction: "or",
          conditions: [
            { column: "teams", op: "has_any_of", value: ["night"] },
            { column: "site", op: "is", value: { attribute: "site" } },
          ],
        },
        { column: "status", op: "is", value: "open" },
      ],
    });
  });

  it("compares the reader's value as the operator compares one typed", () => {
    const read = (op: "is" | "is_any_of") =>
      resolveAttributes(
        {
          conjunction: "and",
          conditions: [{ column: "ward", op, value: { attribute: "ward" } }],
        },
        () => ["NORTH"],
      ).conditions[0];
    expect(read("is")).toEqual({ column: "ward", op: "is", value: "NORTH" });
    expect(read("is_any_of")).toEqual({
      column: "ward",
      op: "is_any_of",
      value: ["NORTH"],
    });
  });
});

describe("a filter's bounds", () => {
  const condition = (index: number) => ({
    column: "amount",
    op: "is" as const,
    value: String(index),
  });
  /** `levels` groups, each inside the one before, the last with a condition. */
  const nested = (levels: number): FilterGroup =>
    levels === 1
      ? { conjunction: "and", conditions: [condition(0)] }
      : { conjunction: "or", conditions: [nested(levels - 1)] };
  const spread = (first: number, second: number): FilterGroup => ({
    conjunction: "and",
    conditions: [
      {
        conjunction: "or",
        conditions: Array.from({ length: first }, (_, i) => condition(i)),
      },
      {
        conjunction: "or",
        conditions: Array.from({ length: second }, (_, i) => condition(i)),
      },
    ],
  });

  it("takes groups up to its depth, and refuses one level more", () => {
    expect(filterGroupSchema.safeParse(nested(MAX_FILTER_DEPTH)).success).toBe(
      true,
    );
    expect(
      filterGroupSchema.safeParse(nested(MAX_FILTER_DEPTH + 1)).success,
    ).toBe(false);
  });

  it("counts conditions across its groups, and refuses one past the ceiling", () => {
    const half = MAX_FILTER_CONDITIONS / 2;
    expect(filterGroupSchema.safeParse(spread(half, half)).success).toBe(true);
    expect(filterGroupSchema.safeParse(spread(half, half + 1)).success).toBe(
      false,
    );
  });
});

describe("andFilters", () => {
  const paid = {
    conjunction: "and" as const,
    conditions: [{ column: "paid", op: "is" as const, value: true }],
  };
  const empty = { conjunction: "or" as const, conditions: [] };

  it("keeps every filter it is given, and drops only the empty ones", () => {
    expect(andFilters(own, paid)).toEqual({
      conjunction: "and",
      conditions: [own, paid],
    });
    expect(andFilters(undefined, empty, own)).toBe(own);
    expect(andFilters(empty, undefined)).toBeUndefined();
    expect(andFilters()).toBeUndefined();
  });
});

describe("what a filter holds", () => {
  it("drops a nested group none of whose conditions is kept, and keeps its own", () => {
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [
        own,
        {
          conjunction: "or",
          conditions: [{ column: "secret", op: "is", value: "x" }],
        },
      ],
    };
    expect(filterKeeping(filter, (column) => column !== "secret")).toEqual({
      conjunction: "and",
      conditions: [own],
    });
    expect(filterKeeping(filter, () => false)).toEqual({
      conjunction: "and",
      conditions: [],
    });
  });

  it("reads a value naming an attribute, and nothing from an empty one", () => {
    expect(attributeOf({ attribute: "team" })).toBe("team");
    expect(attributeOf(null)).toBeUndefined();
    expect(attributeOf(["team"])).toBeUndefined();
    expect(attributeOf(undefined)).toBeUndefined();
  });

  it("waits for no value on `is not empty`, nor on a reader's attribute", () => {
    expect(awaitsValue({ column: "region", op: "is_not_empty" })).toBe(false);
    // Hours are waited for; no number of days is none, which is today.
    const within = (value: FilterCondition["value"]) =>
      awaitsValue({ column: "at", op: "is_within", value });
    expect(within({ mode: "past_hours" })).toBe(true);
    expect(within({ mode: "past_hours", hours: 1 })).toBe(false);
    expect(within({ mode: "past_days" })).toBe(false);
    expect(
      awaitsValue({ column: "region", op: "is", value: { attribute: "team" } }),
    ).toBe(false);
  });
});

describe("a range a request sends", () => {
  const range = (value: unknown) => ({
    conjunction: "and",
    conditions: [
      {
        conjunction: "or",
        conditions: [{ column: "amount", op: "is_between", value }],
      },
    ],
  });

  it("is refused at the door as an invalid filter unless it has two ends", () => {
    for (const value of ["10", ["10"], ["1", "2", "3"], true]) {
      const parsed = filterInputSchema.safeParse(range(value));
      expect(parsed.success).toBe(false);
      expect(namedRefusal(parsed.error)?.code).toBe("invalid_filter");
      // What is stored already is read, and refused where it is applied.
      expect(filterGroupSchema.safeParse(range(value)).success).toBe(true);
    }
    for (const value of [["1", "2"], ["", "2"], "", null, undefined]) {
      expect(filterInputSchema.safeParse(range(value)).success).toBe(true);
    }
  });

  it("names nothing when it fails for its shape", () => {
    const parsed = filterInputSchema.safeParse({ conjunction: "xor" });
    expect(namedRefusal(parsed.error)).toBeUndefined();
    expect(namedRefusal(new Error("plain"))).toBeUndefined();
  });
});

describe("filterRenaming", () => {
  it("renames a field in every condition, at any depth, and nothing else", () => {
    const filter: FilterGroup = {
      conjunction: "and",
      conditions: [
        { column: "gone", op: "is", value: "gone" },
        {
          conjunction: "or",
          conditions: [
            { column: "gone", op: "is_empty" },
            { column: "kept", op: "is", value: "gone" },
          ],
        },
      ],
    };
    expect(filterRenaming(filter, "gone", "tableurdb_removed")).toEqual({
      conjunction: "and",
      conditions: [
        { column: "tableurdb_removed", op: "is", value: "gone" },
        {
          conjunction: "or",
          conditions: [
            { column: "tableurdb_removed", op: "is_empty" },
            { column: "kept", op: "is", value: "gone" },
          ],
        },
      ],
    });
  });
});
