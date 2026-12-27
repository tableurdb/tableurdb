import { describe, expect, it } from "vitest";
import { dropPlace, formerPlace, placeBetween } from "./row-place";

describe("dropPlace", () => {
  it("puts a row dropped lower after its target, and higher before it", () => {
    expect(dropPlace(1, 4, "t")).toEqual({ after: "t" });
    expect(dropPlace(6, 4, "t")).toEqual({ before: "t" });
  });

  it("puts a row from another list before its target", () => {
    expect(dropPlace(undefined, 0, "t")).toEqual({ before: "t" });
  });
});

describe("placeBetween", () => {
  it("goes after the row above, or before the row below when first", () => {
    expect(placeBetween("a", "b")).toEqual({ after: "a" });
    expect(placeBetween(undefined, "b")).toEqual({ before: "b" });
  });

  it("has no place without a neighbour", () => {
    expect(placeBetween(undefined, undefined)).toBeNull();
  });
});

describe("formerPlace", () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
  const rowAt = (index: number) => rows[index];

  it("is beside the row above, or below for the first", () => {
    expect(formerPlace(2, rowAt)).toEqual({ after: "b" });
    expect(formerPlace(0, rowAt)).toEqual({ before: "b" });
  });

  it("looks among the rows of its own group alone", () => {
    const own = (row: { id: string }) => row.id === "c" || row.id === "d";
    expect(formerPlace(2, rowAt, own)).toEqual({ before: "d" });
    expect(formerPlace(1, rowAt, (row) => row.id === "b")).toBeNull();
  });

  it("is unknown for a row that came from elsewhere", () => {
    expect(formerPlace(undefined, rowAt)).toBeNull();
  });
});
