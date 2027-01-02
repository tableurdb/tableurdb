import { describe, expect, it } from "vitest";
import type { FormulaExpr } from "./formula";
import type { CheckedField } from "./row-check";
import { toldByFields, watchedFields } from "./watched-fields";

const col = (name: string): FormulaExpr => ({ op: "col", name });
const field = (
  name: string,
  fieldType: CheckedField["fieldType"],
  expr?: FormulaExpr,
): CheckedField => ({ name, fieldType, config: expr ? { expr } : {} });

const fields = [
  field("qty", "number"),
  field("price", "number"),
  field("client", "relation_one_to_many"),
  field("lines", "relation_many_to_many"),
  field("total", "formula", {
    op: "mul",
    left: col("qty"),
    right: col("price"),
  }),
  field("taxed", "formula", {
    op: "mul",
    left: col("total"),
    right: { op: "num", value: 1.2 },
  }),
  field("age", "formula", {
    op: "call",
    fn: "datetime_diff",
    args: [{ op: "call", fn: "today", args: [] }, col("qty")],
  }),
  field("of_all", "formula", col("sum_of_lines")),
  field("constant", "formula", { op: "num", value: 1 }),
  field("sum_of_lines", "rollup"),
  field("city", "lookup"),
  field("moved", "last_modified_time"),
  field("state", "row_state"),
  field("made", "created_time"),
  field("press", "button"),
];

describe("what tells that a watched field changed", () => {
  it("is the field itself, or what a formula reads in its row", () => {
    expect(toldByFields(fields, "qty", false)).toEqual(new Set(["qty"]));
    expect(toldByFields(fields, "client", false)).toEqual(new Set(["client"]));
    expect(toldByFields(fields, "total", false)).toEqual(
      new Set(["qty", "price"]),
    );
    expect(toldByFields(fields, "taxed", false)).toEqual(
      new Set(["total", "qty", "price"]),
    );
  });

  it("is nothing for what other rows, the clock or the instance move", () => {
    for (const name of [
      "age",
      "of_all",
      "constant",
      "sum_of_lines",
      "city",
      "moved",
      "state",
      "gone",
    ]) {
      expect(toldByFields(fields, name, false), name).toBeUndefined();
    }
  });

  it("is nothing for a formula of a client's table, whose rows are not kept", () => {
    expect(toldByFields(fields, "qty", true)).toEqual(new Set(["qty"]));
    expect(toldByFields(fields, "total", true)).toBeUndefined();
  });
});

describe("the fields a form offers to wait for", () => {
  const names = (list: readonly CheckedField[]) => list.map(({ name }) => name);

  it("leaves out those nothing tells, and names them but for what never changes", () => {
    const { told, untold } = watchedFields(fields, false);
    expect(names(told)).toEqual([
      "qty",
      "price",
      "client",
      "lines",
      "total",
      "taxed",
    ]);
    expect(names(untold)).toEqual([
      "age",
      "of_all",
      "constant",
      "sum_of_lines",
      "city",
      "moved",
      "state",
    ]);
    expect(names(watchedFields(fields, true).untold)).toContain("total");
  });
});
