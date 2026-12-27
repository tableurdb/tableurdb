import { describe, expect, it } from "vitest";
import { keepsHistory, threadsAbout } from "./field-notes";

describe("a field's own history", () => {
  it("is kept of what a person writes, and of links", () => {
    for (const fieldType of [
      "text",
      "number",
      "attachment",
      "relation_many_to_many",
    ] as const) {
      expect(keepsHistory({ fieldType })).toBe(true);
    }
  });

  it("is not kept of what is worked out, or written by the product", () => {
    for (const fieldType of [
      "formula",
      "lookup",
      "rollup",
      "last_modified_time",
      "autonumber",
      "row_state",
      "button",
    ] as const) {
      expect(keepsHistory({ fieldType })).toBe(false);
    }
  });
});

describe("the threads of a field", () => {
  const comment = (id: string, field: string | null, parentId?: string) => ({
    id,
    field,
    parentId: parentId ?? null,
  });
  const said = [
    comment("a", null),
    comment("b", "price"),
    comment("c", "price", "b"),
    comment("d", "status"),
  ];
  const ids = (field: string | null) =>
    threadsAbout(said, field).map(({ id }) => id);

  it("are its own, without their replies", () => {
    expect(ids("price")).toEqual(["b"]);
    expect(ids("notes")).toEqual([]);
  });

  it("are all of the row's when no field is asked", () => {
    expect(ids(null)).toEqual(["a", "b", "d"]);
  });
});
