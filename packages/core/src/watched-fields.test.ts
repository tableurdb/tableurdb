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
  field("number", "autonumber"),
  field("maker", "created_by"),
  field("key", "row_id"),
  field("press", "button"),
  field("code", "formula", {
    op: "add",
    left: col("number"),
    right: col("qty"),
  }),
  field("signed", "formula", {
    op: "call",
    fn: "concat",
    args: [col("made"), col("maker"), col("key"), col("price")],
  }),
  field("stamp", "formula", col("number")),
];

describe("what tells that a watched field changed", () => {
  it("is the field itself, or what a formula reads in its row", () => {
    expect(toldByFields(fields, "qty")).toEqual(new Set(["qty"]));
    expect(toldByFields(fields, "client")).toEqual(new Set(["client"]));
    expect(toldByFields(fields, "total")).toEqual(new Set(["qty", "price"]));
    expect(toldByFields(fields, "taxed")).toEqual(
      new Set(["total", "qty", "price"]),
    );
  });

  it("passes over what a formula reads and its row never changes", () => {
    expect(toldByFields(fields, "code")).toEqual(new Set(["qty"]));
    expect(toldByFields(fields, "signed")).toEqual(new Set(["price"]));
  });

  it("is nothing for what other rows, the clock or the instance move", () => {
    for (const name of [
      "age",
      "of_all",
      "constant",
      "stamp",
      "made",
      "sum_of_lines",
      "city",
      "moved",
      "state",
      "gone",
    ]) {
      expect(toldByFields(fields, name), name).toBeUndefined();
    }
  });
});

describe("the fields a form offers to wait for", () => {
  const names = (list: readonly CheckedField[]) => list.map(({ name }) => name);

  it("leaves out those nothing tells, and names them but for what never changes", () => {
    const { told, untold } = watchedFields(fields);
    expect(names(told)).toEqual([
      "qty",
      "price",
      "client",
      "lines",
      "total",
      "taxed",
      "code",
      "signed",
    ]);
    expect(names(untold)).toEqual([
      "age",
      "of_all",
      "constant",
      "sum_of_lines",
      "city",
      "moved",
      "state",
      "stamp",
    ]);
  });
});
