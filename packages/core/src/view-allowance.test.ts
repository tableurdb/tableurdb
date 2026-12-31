import { describe, expect, it } from "vitest";
import type { FilterGroup } from "./filter";
import { tableRules, type Binding, viewAllowance } from "./rbac";
import { ruleOfView, throughViews } from "./view-allowance";

const table = "00000000-0000-4000-8000-000000000010";
const base = "00000000-0000-4000-8000-000000000020";
const grid = "00000000-0000-4000-8000-000000000030";
const board = "00000000-0000-4000-8000-000000000031";

function onTable(views: readonly string[] | null, role = "editor"): Binding {
  return {
    role: role as Binding["role"],
    scope: "table",
    scopeId: table,
    ...(views === null ? {} : { views }),
  };
}

function team(name: string): FilterGroup {
  return {
    conjunction: "and",
    conditions: [{ column: "team", op: "is", value: name }],
  };
}

describe("which shared views a reader may open", () => {
  it("keeps every view when no list is set, or a base role is open", () => {
    expect(viewAllowance([onTable(null)], table, base)).toBeNull();
    expect(
      viewAllowance(
        [onTable([grid]), { role: "viewer", scope: "base", scopeId: base }],
        table,
        base,
      ),
    ).toBeNull();
  });

  it("unions the lists, and keeps a reader with no read out of the question", () => {
    expect(
      viewAllowance([onTable([grid]), onTable([board, grid])], table, base),
    ).toEqual([grid, board]);
    expect(
      viewAllowance(
        [
          {
            role: "viewer",
            scope: "table",
            scopeId: table,
            views: [grid],
            entrusted: [],
          },
        ],
        table,
        base,
      ),
    ).toBeNull();
  });

  it("leaves whoever manages the table's members open, as rules do", () => {
    expect(viewAllowance([onTable([grid], "owner")], table, base)).toBeNull();
  });
});

describe("an attribution limited to views, as rules", () => {
  it("narrows each view's attribution to the rows and fields its view shows", () => {
    const rules = tableRules(
      throughViews(onTable([grid, board]), [
        { filter: team("North"), hiddenFields: ["salary"] },
        { filter: team("South"), hiddenFields: [] },
      ]),
      table,
      base,
    );
    expect(rules?.rows("rows.read")).toEqual({
      conjunction: "or",
      conditions: [team("North"), team("South")],
    });
    // Shown through the second view only: on its rows, not the first's.
    expect(rules?.shownOn("salary")).toEqual(team("South"));
    expect(rules?.shownOn("name")).toBeUndefined();
    expect(rules?.rows("rows.write")).toEqual({
      conjunction: "or",
      conditions: [team("North"), team("South")],
    });
  });

  it("keeps the attribution's own rule under the view's", () => {
    const [one] = throughViews({ ...onTable([grid]), rows: team("North") }, [
      { filter: team("South"), hiddenFields: [] },
    ]);
    expect(one?.rows).toEqual({
      conjunction: "and",
      conditions: [team("North"), team("South")],
    });
  });

  it("reaches no row through a view that cannot be read, or no view at all", () => {
    for (const bindings of [
      throughViews(onTable([grid]), [{ filter: null, hiddenFields: [] }]),
      throughViews(onTable([grid]), []),
      throughViews(onTable([]), []),
    ]) {
      expect(tableRules(bindings, table, base)?.rows("rows.read")).toEqual({
        conjunction: "or",
        conditions: [],
      });
    }
  });

  it("hides a field every view hides, on every row", () => {
    const rules = tableRules(
      throughViews(onTable([grid]), [
        { filter: undefined, hiddenFields: ["salary"] },
      ]),
      table,
      base,
    );
    expect(rules?.access("salary")).toBe("hide");
    expect(rules?.access("name")).toBe("write");
    expect(rules?.rows("rows.read")).toBeUndefined();
    expect(rules?.narrowed).toEqual({ rows: false, fields: true });
  });

  it("changes nothing without a list, and an open role still adds", () => {
    expect(throughViews(onTable(null), [])).toEqual([onTable(null)]);
    const rules = tableRules(
      [
        ...throughViews(onTable([grid]), [
          { filter: team("North"), hiddenFields: ["salary"] },
        ]),
        { role: "viewer", scope: "base", scopeId: base },
      ],
      table,
      base,
    );
    expect(rules?.rows("rows.read")).toBeUndefined();
    expect(rules?.access("salary")).toBe("read");
  });

  it("does not narrow whoever manages the table's members", () => {
    expect(
      tableRules(
        throughViews(onTable([grid], "owner"), [
          { filter: team("North"), hiddenFields: ["salary"] },
        ]),
        table,
        base,
      ),
    ).toBeUndefined();
  });
});

describe("the filter of a view, as a rule", () => {
  it("is none once no condition is left in it", () => {
    expect(ruleOfView(undefined)).toBeUndefined();
    expect(ruleOfView({ conjunction: "and", conditions: [] })).toBeUndefined();
    expect(
      ruleOfView({
        conjunction: "and",
        conditions: [{ conjunction: "or", conditions: [] }],
      }),
    ).toBeUndefined();
  });

  it("keeps every condition, one that waits for its value included", () => {
    const waiting = { column: "team", op: "is" as const, value: "" };
    expect(
      ruleOfView({
        conjunction: "and",
        conditions: [
          { conjunction: "or", conditions: [] },
          team("North"),
          waiting,
        ],
      }),
    ).toEqual({ conjunction: "and", conditions: [team("North"), waiting] });
  });
});
