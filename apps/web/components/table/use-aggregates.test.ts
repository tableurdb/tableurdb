import { describe, expect, it } from "vitest";
import type { CatalogColumn, ViewConfig } from "../../lib/types";
import { figuresAsked } from "./use-aggregates";

function column(name: string, fieldType = "number"): CatalogColumn {
  return {
    name,
    label: name,
    fieldType,
    kind: fieldType,
    controlPlane: false,
    config: {},
  } as unknown as CatalogColumn;
}
const amount = column("amount");
const notes = column("notes", "text");
const asking = (aggregations: ViewConfig["aggregations"]) =>
  ({ aggregations }) as ViewConfig;

describe("figuresAsked", () => {
  it("asks the figure of each field shown", () => {
    const config = asking({ amount: "median", notes: "count_filled" });
    expect(figuresAsked(config, [amount, notes], false)).toEqual([
      { column: "amount", fn: "median" },
      { column: "notes", fn: "count_filled" },
    ]);
    expect(figuresAsked(asking(undefined), [amount], false)).toEqual([]);
  });

  it("asks nothing of a field hidden or deleted since", () => {
    const config = asking({ gone: "sum", amount: "sum" });
    expect(figuresAsked(config, [amount], false)).toEqual([
      { column: "amount", fn: "sum" },
    ]);
  });

  it("asks of groups what is told group by group", () => {
    const config = asking({ amount: "median", notes: "count_filled" });
    // A median is read group after group.
    expect(figuresAsked(config, [amount, notes], true)).toEqual([
      { column: "notes", fn: "count_filled" },
    ]);
  });
});
