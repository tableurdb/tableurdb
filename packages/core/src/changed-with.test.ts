import { describe, expect, it } from "vitest";
import { changedWith } from "./changed-with";
import type { FormulaExpr } from "./formula";

const col = (name: string): FormulaExpr => ({ op: "col", name });
const twice = (name: string): FormulaExpr => ({
  op: "mul",
  left: col(name),
  right: { op: "num", value: 2 },
});
const call = (
  fn: "last_modified_time" | "created_time",
  ...args: FormulaExpr[]
): FormulaExpr => ({ op: "call", fn, args });

const fields = [
  // Read by a formula that comes before it.
  { name: "taxed", fieldType: "formula", config: { expr: twice("total") } },
  { name: "price", fieldType: "number", config: {} },
  { name: "total", fieldType: "formula", config: { expr: twice("price") } },
  { name: "title", fieldType: "text", config: {} },
  { name: "client", fieldType: "relation_one_to_many", config: {} },
  { name: "city", fieldType: "lookup", config: { relation: "client" } },
  { name: "made", fieldType: "created_time", config: {} },
  {
    name: "made_on",
    fieldType: "formula",
    config: { expr: call("created_time") },
  },
] as const;
const stamps = [
  { name: "changed", fieldType: "last_modified_time", config: {} },
  {
    name: "price_by",
    fieldType: "last_modified_by",
    config: { watch: ["price"] },
  },
  {
    name: "since",
    fieldType: "formula",
    config: { expr: call("last_modified_time") },
  },
] as const;

describe("what may no longer hold what it did once fields are written", () => {
  it("is those fields, and what is worked out from them, step by step", () => {
    expect(changedWith(fields, ["price"])).toEqual(
      new Set(["price", "total", "taxed"]),
    );
  });

  it("is what a link brings, for the link alone", () => {
    expect(changedWith(fields, ["client"])).toEqual(
      new Set(["client", "city"]),
    );
  });

  it("is nothing else", () => {
    expect(changedWith(fields, ["title"])).toEqual(new Set(["title"]));
    expect(changedWith(fields, [])).toEqual(new Set());
  });

  it("is always what says when the row last changed, or the fields it watches", () => {
    expect(changedWith([...fields, ...stamps], ["title"])).toEqual(
      new Set(["title", "changed", "since"]),
    );
    expect(changedWith([...fields, ...stamps], ["price"])).toEqual(
      new Set(["price", "total", "taxed", "changed", "since", "price_by"]),
    );
  });
});
