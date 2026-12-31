import { describe, expect, it } from "vitest";
import type { GridItem } from "../grid/group-layout";
import { laneAt } from "./timeline-groups";

const group = (key: string, depth = 0): GridItem => ({
  type: "group",
  key,
  values: key.split("/"),
  column: "who",
  value: key,
  label: key,
  count: 1,
  depth,
});
const row = (index: number): GridItem => ({ type: "row", index });

describe("the group of a timeline's line", () => {
  const items = [
    group("Ada"),
    row(0),
    row(1),
    group("Bob"),
    group("Cy"),
    row(2),
    { type: "limit" } as const,
  ];
  const at = (line: number) => {
    const lane = laneAt(items, line);
    return lane && [lane.group.key, lane.first, lane.last];
  };

  it("is the one whose header is above it, the header included", () => {
    expect(at(0)).toEqual(["Ada", 0, 2]);
    expect(at(2)).toEqual(["Ada", 0, 2]);
    // One folded, or that holds no row of the period, is its header alone.
    expect(at(3)).toEqual(["Bob", 3, 3]);
    expect(at(5)).toEqual(["Cy", 4, 5]);
  });

  it("is none outside the lines, nor on the word that says some are left out", () => {
    expect(at(-1)).toBeNull();
    expect(at(6)).toBeNull();
    expect(at(7)).toBeNull();
    expect(laneAt([row(0)], 0)).toBeNull();
  });

  it("is the innermost one where groups hold groups", () => {
    const nested = [
      group("North"),
      group("North/Ada", 1),
      row(0),
      group("North/Bob", 1),
      row(1),
      group("South"),
      group("South/Ada", 1),
      row(2),
    ];
    const lane = (line: number) => {
      const found = laneAt(nested, line);
      return found && [found.group.key, found.first, found.last];
    };
    expect(lane(2)).toEqual(["North/Ada", 1, 2]);
    expect(lane(4)).toEqual(["North/Bob", 3, 4]);
    expect(lane(0)).toEqual(["North", 0, 4]);
    expect(lane(7)).toEqual(["South/Ada", 6, 7]);
  });
});
