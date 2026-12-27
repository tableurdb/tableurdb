import { MAX_SUMMARY_FIGURES } from "@tableurdb/core";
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
    expect(figuresAsked(config, [amount, notes], undefined)).toEqual([
      { column: "amount", fn: "median" },
      { column: "notes", fn: "count_filled" },
    ]);
    expect(figuresAsked(asking(undefined), [amount], undefined)).toEqual([]);
  });

  it("asks nothing of a field hidden or deleted since", () => {
    const config = asking({ gone: "sum", amount: "sum" });
    expect(figuresAsked(config, [amount], undefined)).toEqual([
      { column: "amount", fn: "sum" },
    ]);
  });

  it("asks of stacks what is told group by group, never of their own field", () => {
    const config = asking({
      amount: "median",
      notes: "count_filled",
      stage: "count_unique",
    });
    expect(figuresAsked(config, [amount, notes, column("stage")], "stage"))
      // A median is read group after group.
      .toEqual([{ column: "notes", fn: "count_filled" }]);
  });

  it("asks of stacks as many figures as one read gives", () => {
    const names = Array.from({ length: 12 }, (_, at) => `f${String(at)}`);
    const config = asking(
      Object.fromEntries(names.map((name) => [name, "sum" as const])),
    );
    const columns = names.map((name) => column(name));
    expect(figuresAsked(config, columns, undefined)).toHaveLength(12);
    expect(figuresAsked(config, columns, "stage")).toHaveLength(
      MAX_SUMMARY_FIGURES,
    );
  });
});
