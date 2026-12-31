import { evaluateFilter, type FilterGroup } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { KanbanStack } from "./kanban-stacks";
import type { CatalogColumn } from "../../lib/types";
import {
  filterToOnly,
  filterWithout,
  mayBeLeftOut,
  namesStacks,
} from "./stack-filter";

const stage = { name: "stage", kind: "text" } as const;
const owner = { name: "owner", kind: "users" } as const;
const option = (name: string): KanbanStack => ({
  id: name,
  value: name,
  label: name,
});
const none: KanbanStack = { id: "", value: null, label: "" };
const ada: KanbanStack = { id: "u1", value: ["u1"], label: "Ada" };
const city = { column: "city", op: "is", value: "Lyon" } as const;

/** The stages a filter lets in, for a row of Lyon. */
const letsIn = (filter: FilterGroup) =>
  ["To do", "Doing", "Done", null].filter(
    (held) =>
      evaluateFilter(
        filter,
        { stage: held, city: "Lyon" },
        {
          kinds: new Map([
            ["stage", "text"],
            ["city", "text"],
          ]),
          timeZone: "UTC",
          weekStart: undefined,
        },
      ) !== false,
  );

describe("a column hidden from a board", () => {
  it("is a value its filter leaves out, one list for all of them", () => {
    const first = filterWithout(undefined, stage, option("Done"));
    expect(first).toEqual({
      conjunction: "and",
      conditions: [{ column: "stage", op: "is_none_of", value: ["Done"] }],
    });
    const second = filterWithout(first, stage, option("Doing"));
    expect(second.conditions).toHaveLength(1);
    expect(letsIn(second)).toEqual(["To do", null]);
    expect(letsIn(filterWithout(second, stage, none))).toEqual(["To do"]);
    expect(filterWithout(undefined, owner, ada).conditions).toEqual([
      { column: "owner", op: "has_none_of", value: ["u1"] },
    ]);
  });

  it("goes out of the values its filter keeps, where it lists them", () => {
    const kept = filterWithout(
      {
        conjunction: "and",
        conditions: [
          city,
          { column: "stage", op: "is_any_of", value: ["Doing", "Done"] },
        ],
      },
      stage,
      option("Done"),
    );
    expect(kept.conditions).toEqual([
      city,
      { column: "stage", op: "is_any_of", value: ["Doing"] },
    ]);
  });

  it("is left out whichever of its filter's conditions a row meets", () => {
    const either: FilterGroup = {
      conjunction: "or",
      conditions: [city, { column: "stage", op: "is", value: "Done" }],
    };
    const next = filterWithout(either, stage, option("Done"));
    expect(next).toEqual({
      conjunction: "and",
      conditions: [
        either,
        { column: "stage", op: "is_none_of", value: ["Done"] },
      ],
    });
    expect(letsIn(next)).toEqual(["To do", "Doing", null]);
  });
});

describe("a board of one column", () => {
  it("keeps that value, in place of what chose among them before", () => {
    const hidden = filterWithout(
      { conjunction: "and", conditions: [city] },
      stage,
      option("Done"),
    );
    const only = filterToOnly(hidden, stage, option("Doing"));
    expect(only.conditions).toEqual([
      city,
      { column: "stage", op: "is_any_of", value: ["Doing"] },
    ]);
    expect(letsIn(filterToOnly(only, stage, none))).toEqual([null]);
    expect(filterToOnly(undefined, owner, ada).conditions).toEqual([
      { column: "owner", op: "has_any_of", value: ["u1"] },
    ]);
  });

  it("goes on asking what the filter says otherwise of the field", () => {
    const written = {
      column: "stage",
      op: "contains",
      value: "Do",
    } as const;
    expect(
      filterToOnly(
        { conjunction: "and", conditions: [written] },
        stage,
        option("Doing"),
      ).conditions,
    ).toEqual([
      written,
      { column: "stage", op: "is_any_of", value: ["Doing"] },
    ]);
  });
});

describe("the columns a board's filter may choose", () => {
  const field = (rest: Partial<CatalogColumn>) =>
    ({
      name: "stage",
      label: "Stage",
      kind: "text",
      fieldType: "single_select",
      config: { options: [{ name: "To do" }, { name: "Done" }] },
      ...rest,
    }) as CatalogColumn;
  const people = (multiple: boolean) =>
    field({ kind: "users", fieldType: "user", config: { multiple } });

  it("are those of a field that holds one value, named by it", () => {
    expect(namesStacks(field({}))).toBe(true);
    expect(namesStacks(field({ fieldType: "row_state" }))).toBe(true);
    expect(namesStacks(people(false))).toBe(true);
    // A board stays on a field that has come to hold several since.
    expect(namesStacks(people(true))).toBe(false);
    expect(namesStacks(field({ fieldType: "multi_select" }))).toBe(false);
    expect(
      namesStacks(
        field({
          kind: "links",
          fieldType: "relation_one_to_many",
          relation: {
            kind: "one_to_many",
            direction: "forward",
            targetTableId: "t2",
            inverseColumnId: null,
          },
        }),
      ),
    ).toBe(false);
  });

  it("are left out while their value is one the field knows", () => {
    expect(mayBeLeftOut(field({}), option("Done"))).toBe(true);
    expect(mayBeLeftOut(field({}), none)).toBe(true);
    expect(mayBeLeftOut(field({}), option("Postponed"))).toBe(false);
    expect(mayBeLeftOut(people(false), ada)).toBe(true);
    expect(
      mayBeLeftOut(field({ fieldType: "row_state" }), option("draft")),
    ).toBe(true);
  });
});
