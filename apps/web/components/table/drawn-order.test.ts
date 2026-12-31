import { describe, expect, it } from "vitest";
import { drawnBeside, sameOrder } from "./drawn-order";

describe("drawnBeside", () => {
  // Drawn: the rows without a value first, which are read last.
  const board = {
    runs: [
      { start: 7, count: 2, folded: false },
      { start: 0, count: 3, folded: false },
      { start: 3, count: 0, folded: false },
      { start: 3, count: 2, folded: true },
      { start: 5, count: 2, folded: false },
    ],
  };
  const beside = (place: number, step: -1 | 1) =>
    drawnBeside(board, "row", place, step);

  it("goes on inside a column, then to the next one drawn", () => {
    expect(beside(7, 1)).toBe(8);
    expect(beside(8, 1)).toBe(0);
    expect(beside(0, -1)).toBe(8);
    expect(beside(1, -1)).toBe(0);
  });

  it("passes over a column that is folded or empty", () => {
    expect(beside(2, 1)).toBe(5);
    expect(beside(5, -1)).toBe(2);
    // One folded with its row open is still gone through.
    expect(beside(3, 1)).toBe(4);
    expect(beside(4, 1)).toBe(5);
    expect(beside(3, -1)).toBe(2);
  });

  it("ends with the columns, and knows nothing of a row it does not draw", () => {
    expect(beside(7, -1)).toBeNull();
    expect(beside(6, 1)).toBeNull();
    expect(beside(12, 1)).toBeUndefined();
    expect(drawnBeside(board, "row", undefined, 1)).toBeUndefined();
  });

  it("follows the rows of a list as it nests them", () => {
    const list = { rows: ["parent", "child", "other"] };
    expect(drawnBeside(list, "parent", 0, 1)).toBe("child");
    expect(drawnBeside(list, "other", 1, -1)).toBe("child");
    expect(drawnBeside(list, "other", 1, 1)).toBeNull();
    expect(drawnBeside(list, "under a fold", 4, 1)).toBeUndefined();
  });
});

describe("sameOrder", () => {
  it("tells two orders apart by what they say", () => {
    expect(sameOrder({ rows: ["a"] }, { rows: ["a"] })).toBe(true);
    expect(sameOrder({ rows: ["a"] }, { rows: ["a", "b"] })).toBe(false);
    expect(sameOrder(null, { rows: [] })).toBe(false);
    expect(sameOrder(null, null)).toBe(true);
  });
});
