import { describe, expect, it } from "vitest";
import type { FilterGroup, FilterOperator, FilterValue } from "./filter";
import { formatFormula, parseFormula } from "./formula";
import {
  automationOptionsRenamed,
  filterOptionsRenamed,
  formulaOptionsRenamed,
  type RenamedOptions,
  renamedOptions,
  viewOptionsRenamed,
} from "./option-renames";
import { REMOVED_FIELD } from "./view-config";

const OWN = "00000000-0000-4000-8000-000000000001";
const LOG = "00000000-0000-4000-8000-000000000002";

const when = (
  op: FilterOperator,
  value: FilterValue,
  column = "state",
): FilterGroup => ({ conjunction: "and", conditions: [{ column, op, value }] });

const changed = (
  before: string[],
  after: string[],
  ...pairs: Array<[string, string]>
): RenamedOptions => {
  const renamed = renamedOptions(
    before,
    after,
    pairs.map(([from, to]) => ({ from, to })),
    true,
  );
  if (!renamed) throw new Error("nothing renamed");
  return renamed;
};

const plain = changed(["To do", "Done"], ["Open", "Done"], ["To do", "Open"]);
const merged = changed(["Open", "Kept"], ["Open"], ["Kept", "Open"]);

describe("renamedOptions", () => {
  it("is nothing when no name changes", () => {
    expect(renamedOptions(["A"], ["A"], [], true)).toBeNull();
    expect(
      renamedOptions(["A"], ["A"], [{ from: "A", to: "A" }], true),
    ).toBeNull();
  });

  it("follows two options that exchange their names", () => {
    const swap = changed(["A", "B"], ["B", "A"], ["A", "B"], ["B", "A"]);
    expect([...swap.conditions]).toEqual([
      ["A", "B"],
      ["B", "A"],
    ]);
    expect(swap.taken.size).toBe(0);
  });

  it("follows no condition on an option merged into another", () => {
    expect(merged.conditions.size).toBe(0);
    expect(merged.values.get("Kept")).toBe("Open");
    // Nor into one taken out in the same change, whose rows still hold it.
    const over = changed(["A", "B"], ["B"], ["A", "B"]);
    expect(over.conditions.size).toBe(0);
  });
});

describe("filterOptionsRenamed", () => {
  it.each<[FilterOperator, FilterValue, FilterValue]>([
    ["is", "To do", "Open"],
    ["is_not", "to do", "Open"],
    ["is_any_of", ["Done", "To do"], ["Done", "Open"]],
    ["has_none_of", ["To do"], ["Open"]],
    ["is_any_of", ["to do"], ["to do"]],
    // A part of a text is no option.
    ["contains", "To do", "To do"],
    ["is_empty", null, null],
  ])("%s %j", (op, value, expected) => {
    const filter: FilterGroup = {
      conjunction: "or",
      conditions: [when(op, value), ...when(op, value, "other").conditions],
    };
    expect(filterOptionsRenamed(filter, "state", plain)).toEqual({
      conjunction: "or",
      conditions: [when(op, expected), ...when(op, value, "other").conditions],
    });
  });

  const closed = (filter: FilterGroup, renamed: RenamedOptions) =>
    filterOptionsRenamed(filter, "state", renamed).conditions.every(
      (node) => "column" in node && node.column === REMOVED_FIELD,
    );

  it("closes what kept out an option merged into one it lets through", () => {
    for (const filter of [
      when("is_not", "Kept"),
      when("has_none_of", ["Kept"]),
      when("not_contains", "kep"),
    ]) {
      expect(closed(filter, merged)).toBe(true);
    }
    expect(closed(when("is_not", "Other"), merged)).toBe(false);
  });

  it("lets a merge widen a condition only for who may write every row", () => {
    const others = { ...merged, writes: false };
    for (const filter of [
      when("is", "open"),
      when("is_any_of", ["Open"]),
      when("has_all_of", ["Open"]),
      when("is_exactly", ["Open"]),
      when("contains", "pen"),
      when("starts_with", "op"),
      when("ends_with", "en"),
      when("is", { attribute: "ward" }),
    ]) {
      expect(closed(filter, others)).toBe(true);
      expect(filterOptionsRenamed(filter, "state", merged)).toEqual(filter);
    }
    // One that kept both keeps the same rows.
    for (const filter of [
      when("is_any_of", ["Open", "Kept"]),
      when("is_empty", null),
      when("is_not", "Open"),
    ]) {
      expect(filterOptionsRenamed(filter, "state", others)).toEqual(filter);
    }
  });

  it("closes a condition whose option was merged and its name given to another", () => {
    const reused = changed(
      ["Open", "Kept", "New"],
      ["Open", "Kept"],
      ["Kept", "Open"],
      ["New", "Kept"],
    );
    for (const filter of [
      when("is_not", "kept"),
      when("is_any_of", ["Open", "Kept"]),
    ]) {
      expect(
        filterOptionsRenamed(filter, "state", reused).conditions,
      ).toMatchObject([{ column: REMOVED_FIELD }]);
    }
  });
});

describe("formulaOptionsRenamed", () => {
  const refs = ["state", "kind", "title"].map((name) => ({
    name,
    label: name,
  }));
  const followed = (source: string) =>
    formatFormula(
      formulaOptionsRenamed(parseFormula(source, refs), "state", plain),
      refs,
    );

  it.each([
    [
      'IF({state} = "To do", "To do", "no")',
      'IF({state} = "Open", "To do", "no")',
    ],
    ['"To do" != {state}', '"Open" != {state}'],
    [
      'SWITCH({state}, "To do", "To do", "Done", 1, "To do")',
      'SWITCH({state}, "Open", "To do", "Done", 1, "To do")',
    ],
    [
      'IF(AND({kind} = "To do", -LEN({title}) < 2), 1, {state} = "To do")',
      'IF(AND({kind} = "To do", -LEN({title}) < 2), 1, {state} = "Open")',
    ],
    ['SEARCH("To do", {state})', 'SEARCH("To do", {state})'],
    ['SWITCH({kind}, "To do", {state})', 'SWITCH({kind}, "To do", {state})'],
  ])("%s", (source, expected) => {
    expect(followed(source)).toBe(
      formatFormula(parseFormula(expected, refs), refs),
    );
  });
});

describe("viewOptionsRenamed", () => {
  it("follows everywhere a view names an option, and nowhere else", () => {
    const from = when("is", "To do");
    const to = when("is", "Open");
    const config = (filter: FilterGroup, stack: string) => ({
      filter,
      color: {
        mode: "rules" as const,
        rules: [{ filter, color: "red" as const }],
      },
      format: [
        { filter, fields: "row" as const, style: { bold: true as const } },
      ],
      form: {
        fields: [{ column: "title", showIf: filter }, { column: "x" }],
        endings: [{ ending: "a1", showIf: filter }, { ending: "b2" }],
      },
      stackColumn: "state",
      collapsedStacks: [stack, ""],
      search: "To do",
    });
    expect(viewOptionsRenamed(config(from, "To do"), "state", plain)).toEqual(
      config(to, "Open"),
    );
    const other = { stackColumn: "kind", collapsedStacks: ["To do"] };
    expect(viewOptionsRenamed(other, "state", plain)).toEqual(other);
  });
});

describe("automationOptionsRenamed", () => {
  const automation = (option: string, list: string) => ({
    trigger: {
      type: "enters_filter" as const,
      filter: when("is", option),
    },
    actions: [
      {
        type: "branch" as const,
        when: when("is_not", option),
        then: [{ type: "update_record" as const, values: { state: option } }],
        otherwise: [
          {
            type: "create_record" as const,
            tableId: LOG,
            values: { state: "To do" },
          },
        ],
      },
      {
        type: "for_each" as const,
        tableId: OWN,
        filter: when("is", option),
        actions: [{ type: "update_record" as const, values: { state: list } }],
      },
      {
        type: "wait" as const,
        id: LOG,
        amount: 1,
        unit: "days" as const,
        until: when("is", option),
      },
      { type: "wait" as const, id: OWN, amount: 1, unit: "days" as const },
      { type: "notify" as const, message: "To do" },
    ],
  });

  it("follows its filters and the values it writes in that table", () => {
    expect(
      automationOptionsRenamed(
        { tableId: OWN, ...automation("To do", "Done,To do") } as never,
        OWN,
        "state",
        plain,
      ),
    ).toEqual(automation("Open", "Done, Open"));
  });

  it("follows the values a change is waited between", () => {
    const waits = (column: string, before?: string[], after?: string[]) => ({
      trigger: {
        type: "value_changed" as const,
        column,
        ...(before ? { before } : {}),
        ...(after ? { after } : {}),
      },
      actions: [],
    });
    const renamedIn = (
      parts: ReturnType<typeof waits>,
      renamed: RenamedOptions = plain,
    ) =>
      automationOptionsRenamed(
        { tableId: OWN, ...parts },
        OWN,
        "state",
        renamed,
      );
    expect(renamedIn(waits("state", ["Done", ""], ["To do"]))).toEqual(
      waits("state", ["Done", ""], ["Open"]),
    );
    expect(renamedIn(waits("state", ["To do"]))).toEqual(
      waits("state", ["Open"]),
    );
    expect(renamedIn(waits("other", ["To do"]))).toBeNull();
    expect(renamedIn(waits("state"))).toBeNull();
    // Another option takes the name of the one it waited for: it is held.
    const taken = changed(["A", "B", "C"], ["B", "A"], ["A", "B"], ["C", "A"]);
    expect(renamedIn(waits("state", ["A"]), taken)).toEqual(
      waits("tableurdb_removed", ["A"]),
    );
  });

  it("follows the rows of a figure it watches", () => {
    const watch = (option: string) => ({
      trigger: {
        type: "figure_passes" as const,
        fn: "count_all" as const,
        filter: when("is", option),
        is: "gte" as const,
        value: "10",
      },
      actions: [],
    });
    const renamedIn = (tableId: string) =>
      automationOptionsRenamed(
        { tableId, ...watch("To do") },
        OWN,
        "state",
        plain,
      );
    expect(renamedIn(OWN)).toEqual(watch("Open"));
    expect(renamedIn(LOG)).toBeNull();
  });

  it("is nothing when it names no option renamed", () => {
    expect(
      automationOptionsRenamed(
        {
          tableId: LOG,
          trigger: { type: "row_created" },
          actions: [{ type: "update_record", values: { state: "To do" } }],
        } as never,
        OWN,
        "state",
        plain,
      ),
    ).toBeNull();
  });
});
