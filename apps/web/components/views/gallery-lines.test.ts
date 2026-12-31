import { describe, expect, it } from "vitest";
import type { GridItem } from "../grid/group-layout";
import { groupedLines, plainLines } from "./gallery-lines";

const cards = (...places: number[]) => ({ type: "cards", places, adds: false });

describe("plainLines", () => {
  it("places a line's cards after the lines above it, and stops at the last", () => {
    const lines = plainLines(10, 3, false);
    expect(lines.count).toBe(4);
    expect(lines.at(0)).toEqual(cards(0, 1, 2));
    expect(lines.at(2)).toEqual(cards(6, 7, 8));
    expect(lines.at(3)).toEqual(cards(9));
    expect(lines.at(4)).toBeUndefined();
    expect(plainLines(0, 4, false).count).toBe(0);
  });

  it("puts the card that adds a row after the last, on a line of its own when that is full", () => {
    expect(plainLines(10, 3, true).at(3)).toEqual({ ...cards(9), adds: true });
    const full = plainLines(9, 3, true);
    expect(full.count).toBe(4);
    expect(full.at(2)).toEqual(cards(6, 7, 8));
    expect(full.at(3)).toEqual({ ...cards(), adds: true });
    expect(plainLines(0, 3, true).at(0)).toEqual({ ...cards(), adds: true });
  });

  it("finds a row's line, and the row at the top of a line", () => {
    const lines = plainLines(10, 3, true);
    expect([0, 5, 9, 40].map((row) => lines.lineOf(row))).toEqual([0, 1, 3, 3]);
    expect(lines.rowFrom(2)).toBe(6);
  });
});

describe("groupedLines", () => {
  const header = (label: string, depth = 0): GridItem => ({
    type: "group",
    key: label,
    values: [label],
    column: "stage",
    value: label,
    label,
    count: 0,
    first: 0,
    depth,
  });
  const row = (index: number): GridItem => ({ type: "row", index });

  it("starts a group's cards on a line of their own, under its header", () => {
    const lines = groupedLines(
      [
        header("Idea"),
        ...[0, 1, 2, 3].map(row),
        header("Folded"),
        header("Draft"),
        header("Ana", 1),
        row(9),
        { type: "limit" },
        { type: "add" },
      ],
      3,
    );
    expect(
      Array.from({ length: lines.count }, (_, line) => lines.at(line)),
    ).toEqual([
      { type: "group", group: header("Idea") },
      cards(0, 1, 2),
      cards(3),
      { type: "group", group: header("Folded") },
      { type: "group", group: header("Draft") },
      { type: "group", group: header("Ana", 1) },
      cards(9),
      { type: "limit" },
      { ...cards(), adds: true },
    ]);
    // A row of the folded group is found at the next one shown.
    expect([0, 3, 6, 9, 50].map((at) => lines.lineOf(at))).toEqual([
      1, 2, 6, 6, 8,
    ]);
    expect([0, 1, 3, 7].map((line) => lines.rowFrom(line))).toEqual([
      0, 0, 9, 0,
    ]);
  });

  it("keeps a line's height by what it holds, not by where it is", () => {
    const keys = (items: GridItem[]) => {
      const lines = groupedLines(items, 2);
      return Array.from({ length: lines.count }, (_, line) =>
        lines.keyOf(line),
      );
    };
    const below = [header("Draft"), ...[3, 4, 5].map(row)];
    const open = keys([header("Idea"), ...[0, 1, 2].map(row), ...below]);
    const folded = keys([header("Idea"), ...below]);
    expect(open.slice(3)).toEqual(folded.slice(1));
    expect(new Set(open).size).toBe(open.length);
  });

  it("holds nothing when no row is there", () => {
    const none = groupedLines([], 3);
    expect([none.count, none.lineOf(4), none.rowFrom(0)]).toEqual([0, 0, 0]);
    expect(none.at(0)).toBeUndefined();
  });
});
