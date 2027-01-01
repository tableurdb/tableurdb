import { describe, expect, it } from "vitest";
import { dropPlace, placeAmong } from "./row-place";

describe("dropPlace", () => {
  it("puts a row dropped lower after its target, and higher before it", () => {
    expect(dropPlace(1, 4, "t")).toEqual({ after: "t" });
    expect(dropPlace(6, 4, "t")).toEqual({ before: "t" });
  });

  it("puts a row from another list on the side it is held over", () => {
    expect(dropPlace(undefined, 0, "t")).toEqual({ before: "t" });
    expect(dropPlace(undefined, 0, "t", true)).toEqual({ after: "t" });
    // In its own list, a row takes the slot, whichever half it is over.
    expect(dropPlace(6, 4, "t", true)).toEqual({ before: "t" });
  });
});

describe("placeAmong", () => {
  const cards = [
    { id: "a", index: 5, middle: 100 },
    { id: "b", index: 6, middle: 200 },
    { id: "c", index: 7, middle: 300 },
  ];

  it("goes between the two cards the pointer is between, or after them all", () => {
    expect(placeAmong(cards, 20)).toEqual({ before: "a" });
    expect(placeAmong(cards, 150)).toEqual({ before: "b" });
    expect(placeAmong(cards, 900)).toEqual({ after: "c" });
    expect(placeAmong([], 900)).toBeNull();
  });

  it("moves no card of the list to where it is", () => {
    expect(placeAmong(cards, 900, 7)).toBeNull();
    expect(placeAmong(cards, 900, 5)).toEqual({ after: "c" });
    expect(placeAmong(cards, 250, 5)).toEqual({ before: "c" });
    expect(placeAmong(cards, 150, 5)).toBeNull();
    expect(placeAmong(cards, 20, 6)).toEqual({ before: "a" });
  });
});
