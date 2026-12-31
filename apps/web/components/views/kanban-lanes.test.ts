import { describe, expect, it } from "vitest";
import {
  lanesWidth,
  partsOf,
  placesNear,
  stackIn,
  tallyOf,
  valuesThere,
  wholeLanes,
} from "./kanban-lanes";
import { stackPlaces } from "./kanban-stacks";

const groups = [
  { keys: [null, null], depth: 1, count: 2, start: 0 },
  { keys: [null, "To do"], depth: 2, count: 2, start: 0 },
  { keys: ["Anna", null], depth: 1, count: 4, start: 2 },
  { keys: ["Anna", "To do"], depth: 2, count: 1, start: 2 },
  { keys: ["Anna", "Done"], depth: 2, count: 3, start: 3 },
];

describe("stackIn", () => {
  it("names a stack in its lane, and gives both back", () => {
    for (const [lane, stack] of [
      ["Anna", "Done"],
      ["", "Done"],
      ["Anna", ""],
      ["", ""],
    ] as const) {
      expect(partsOf(stackIn(lane, stack), true)).toEqual({ lane, stack });
    }
  });

  it("is the stack's own on a board without lanes", () => {
    expect(stackIn(undefined, "Done")).toBe("Done");
    expect(partsOf("Done", false)).toEqual({ lane: undefined, stack: "Done" });
  });

  it("is the id its rows are placed by", () => {
    const places = stackPlaces(groups, 2);
    expect(places.get(stackIn("Anna", "Done"))).toEqual({
      start: 3,
      count: 3,
      value: "Done",
    });
    expect(places.get(stackIn("", "To do"))?.count).toBe(2);
    // A lane alone is no place for a card.
    expect(places.size).toBe(3);
  });
});

describe("tallyOf", () => {
  it("counts the rows of each lane, and of each stack over every lane", () => {
    const { lanes, stacks } = tallyOf(stackPlaces(groups, 2), true);
    expect([...lanes]).toEqual([
      ["", 2],
      ["Anna", 4],
    ]);
    expect([...stacks]).toEqual([
      ["To do", 3],
      ["Done", 3],
    ]);
  });

  it("knows no lane on a board without", () => {
    const places = new Map([["Done", { count: 3 }]]);
    const { lanes, stacks } = tallyOf(places, false);
    expect(lanes.size).toBe(0);
    expect(stacks.get("Done")).toBe(3);
  });
});

describe("wholeLanes", () => {
  it("keeps every group while the read told them all", () => {
    expect(wholeLanes(groups, 6)).toEqual({ groups, cut: false });
  });

  it("leaves out the lane the read stopped in", () => {
    const { groups: kept, cut } = wholeLanes(groups, 5);
    expect(cut).toBe(true);
    expect(kept).toEqual(groups.slice(0, 2));
  });

  it("keeps the only lane it came to", () => {
    const one = groups.slice(0, 2);
    expect(wholeLanes(one, 2)).toEqual({ groups: one, cut: true });
  });
});

describe("lanesWidth", () => {
  it("is that of the stacks side by side, folded ones narrow", () => {
    expect(lanesWidth([])).toBe(2);
    expect(lanesWidth([false])).toBe(20);
    expect(lanesWidth([false, true, false])).toBe(2 + 18 + 2.5 + 18 + 1.5);
  });
});

describe("placesNear", () => {
  it("goes through its lane first, then those under it and over it", () => {
    const at = (lane: string, stack: string) => stackIn(lane, stack);
    expect(placesNear(at("b", "2"), ["1", "2", "3"], ["a", "b", "c"])).toEqual(
      ["b", "c", "a"].flatMap((lane) =>
        ["2", "3", "1"].map((stack) => at(lane, stack)),
      ),
    );
  });

  it("goes across a board without lanes, and from a stack it has no more", () => {
    expect(placesNear("2", ["1", "2", "3"], undefined)).toEqual([
      "2",
      "3",
      "1",
    ]);
    expect(placesNear("9", ["1", "2"], undefined)).toEqual(["9", "1", "2"]);
  });
});

describe("valuesThere", () => {
  const lanes = new Map<string, unknown>([
    ["", null],
    ["Red", "Red"],
  ]);
  const stacks = new Map<string, unknown>([["Done", "Done"]]);
  const at = (lane: string, stack: string) => [
    { id: lane, values: lanes },
    { id: stack, values: stacks },
  ];

  it("is what the lane and the stack are of, an empty one included", () => {
    expect(valuesThere(at("Red", "Done"), ["Blue", "To do"])).toEqual([
      "Red",
      "Done",
    ]);
    expect(valuesThere(at("", "Done"), ["Blue", "To do"])).toEqual([
      null,
      "Done",
    ]);
  });

  it("keeps what the row holds where the board has no such part", () => {
    expect(valuesThere(at("red", "Done"), ["red", "To do"])).toEqual([
      "red",
      "Done",
    ]);
    expect(valuesThere(at("red", "Done"), [])).toEqual([undefined, "Done"]);
  });
});
