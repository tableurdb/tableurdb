import { describe, expect, it } from "vitest";
import type { GridItem } from "../grid/group-layout";
import {
  FOLDED_ROWS,
  foldedPlaces,
  laneAt,
  linesRead,
  takenDays,
} from "./timeline-groups";

const group = (key: string, depth = 0) =>
  ({
    type: "group",
    key,
    values: key.split("/"),
    column: "who",
    value: key,
    label: key,
    count: 1,
    first: 0,
    depth,
  }) satisfies GridItem;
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

describe("the lines of a page that reads the first rows alone", () => {
  it("are those rows, and every group: one whose rows were not read too", () => {
    const items = [
      group("Ada"),
      row(0),
      row(1),
      group("Bob"),
      row(2),
      row(3),
      group("Cy"),
      row(4),
      { type: "limit" } as const,
    ];
    expect(linesRead(items, 3)).toEqual([
      group("Ada"),
      row(0),
      row(1),
      group("Bob"),
      row(2),
      group("Cy"),
      { type: "limit" },
    ]);
    expect(linesRead(items, 5)).toEqual(items);
  });
});

describe("the days a folded group takes", () => {
  const days = (...spans: Array<[number, number]>) =>
    takenDays(spans.map(([from, until]) => ({ from, until }))).map(
      ({ from, until, rows }) => [from, until, rows],
    );

  it("are told apart where rows overlap", () => {
    expect(days([16, 21], [18, 25])).toEqual([
      [16, 18, 1],
      [18, 21, 2],
      [21, 25, 1],
    ]);
    // One within another, and two of the same days.
    expect(days([1, 9], [3, 5])).toEqual([
      [1, 3, 1],
      [3, 5, 2],
      [5, 9, 1],
    ]);
    expect(days([1, 3], [1, 3])).toEqual([[1, 3, 2]]);
  });

  it("are one stretch where a row follows another, and leave what is free", () => {
    expect(days([5, 7], [1, 5], [9, 10])).toEqual([
      [1, 7, 1],
      [9, 10, 1],
    ]);
    expect(days()).toEqual([]);
  });

  it("are read up to a number of rows, from the first of the group", () => {
    const held = { ...group("Ada"), first: 40 };
    expect(foldedPlaces({ ...held, count: 3 })).toEqual([40, 41, 42]);
    expect(foldedPlaces({ ...held, count: FOLDED_ROWS })).toHaveLength(
      FOLDED_ROWS,
    );
    expect(foldedPlaces({ ...held, count: FOLDED_ROWS + 1 })).toEqual([]);
  });
});
