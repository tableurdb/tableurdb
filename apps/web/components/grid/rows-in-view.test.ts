import { describe, expect, it } from "vitest";
import { rowRuns } from "./rows-in-view";

describe("the rows a view draws, as they are read", () => {
  it("are one run while they follow each other", () => {
    expect(rowRuns([4, 5, 6])).toEqual([{ first: 4, last: 6 }]);
    expect(rowRuns([])).toEqual([]);
  });

  it("leave out those of a group folded between two others", () => {
    expect(rowRuns([1, 2, 903, 904, 2000])).toEqual([
      { first: 1, last: 2 },
      { first: 903, last: 904 },
      { first: 2000, last: 2000 },
    ]);
  });
});
