import { describe, expect, it } from "vitest";
import type { FormulaExpr } from "./formula";
import { type CheckedField, checkReads, rowChecks } from "./row-check";

const col = (name: string): FormulaExpr => ({ op: "col", name });
const gte = (left: FormulaExpr, right: FormulaExpr): FormulaExpr => ({
  op: "gte",
  left,
  right,
});
const call = (
  fn: "today" | "now" | "fromnow" | "last_modified_time" | "created_time",
  ...args: FormulaExpr[]
): FormulaExpr => ({ op: "call", fn, args });
const stored = (name: string, fieldType: CheckedField["fieldType"]) => ({
  name,
  fieldType,
  config: {},
});
const formula = (name: string, expr: FormulaExpr, check = false) => ({
  name,
  fieldType: "formula" as const,
  config: { expr, ...(check ? { check } : {}) },
});

const fields: CheckedField[] = [
  stored("start", "date"),
  stored("end", "date"),
  stored("qty", "number"),
  stored("team", "relation_one_to_many"),
  stored("total", "rollup"),
  stored("moved", "last_modified_time"),
  stored("number", "autonumber"),
  formula("span", {
    op: "call",
    fn: "datetime_diff",
    args: [col("end"), col("start")],
  }),
  formula("in_order", gte(col("end"), col("start")), true),
  formula("long_enough", gte(col("span"), col("qty")), true),
  formula("plain", gte(col("qty"), { op: "num", value: 0 })),
];
const reads = (expr: FormulaExpr) =>
  checkReads([...fields, formula("tried", expr)], "tried");

describe("what a rule of a table's rows reads", () => {
  it("is the fields its formula names, and those their formulas read", () => {
    expect(checkReads(fields, "in_order")).toEqual({
      fields: new Set(["end", "start"]),
      outside: false,
    });
    expect(checkReads(fields, "long_enough")).toEqual({
      fields: new Set(["span", "end", "start", "qty"]),
      outside: false,
    });
    // A date the instance sets once never moves under the rule.
    expect(reads(gte(col("end"), call("created_time"))).outside).toBe(false);
  });

  it("says when it reads what a write to the row does not change with", () => {
    // A link, what is read through one, a date the instance sets.
    for (const name of ["team", "total", "moved", "number", "gone"]) {
      expect(reads(gte(col(name), col("qty"))), name).toEqual({
        fields: new Set(["qty"]),
        outside: true,
      });
    }
    // Told that such a one never changes, it passes it over.
    const tried = formula("tried", gte(col("number"), col("qty")));
    expect(
      checkReads([...fields, tried], "tried", new Set(["autonumber"])),
    ).toEqual({ fields: new Set(["qty"]), outside: false });
    // A moment, in the formula or in one it reads.
    for (const moment of ["today", "now", "last_modified_time"] as const) {
      expect(reads(gte(col("end"), call(moment))).outside, moment).toBe(true);
    }
    expect(reads(call("fromnow", col("end"))).outside).toBe(true);
    expect(
      checkReads(
        [
          ...fields,
          formula("late", gte(col("end"), call("today"))),
          formula("tried", col("late")),
        ],
        "tried",
      ),
    ).toEqual({ fields: new Set(["late", "end"]), outside: true });
    // A field that is not a formula, or not there, reads nothing.
    expect(checkReads(fields, "qty").outside).toBe(true);
    expect(checkReads(fields, "nowhere").outside).toBe(true);
  });

  it("ends on formulas that read each other", () => {
    const round = [
      formula("a", col("b"), true),
      formula("b", col("a")),
      stored("qty", "number"),
    ];
    expect(checkReads(round, "a").fields).toEqual(new Set(["b"]));
  });
});

describe("the rules of a table", () => {
  it("are its formulas marked so, each with what it reads", () => {
    expect(
      rowChecks(fields).map(({ field, reads: read }) => [
        field.name,
        [...read],
      ]),
    ).toEqual([
      ["in_order", ["end", "start"]],
      ["long_enough", ["span", "end", "start", "qty"]],
    ]);
    // The mark on another kind of field is not a rule.
    expect(
      rowChecks([{ ...stored("qty", "number"), config: { check: true } }]),
    ).toEqual([]);
  });
});
