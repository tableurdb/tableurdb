import { describe, expect, it } from "vitest";
import type { RowItem } from "../../lib/types";
import { someLeft, withPlaced } from "./undated-rows-model";

const row = (id: string, due: string | null = null) =>
  ({ id, due }) as unknown as RowItem;
const [a, b, c] = [row("a"), row("b"), row("c")];

describe("someLeft", () => {
  it("sees a row given a date, even as another lost its own", () => {
    expect(someLeft({ rows: [a, b], total: 2 }, { rows: [b], total: 1 })).toBe(
      true,
    );
    expect(
      someLeft({ rows: [a, b], total: 2 }, { rows: [b, c], total: 2 }),
    ).toBe(true);
  });

  it("sees nothing when the list is the same, or only grew", () => {
    expect(someLeft({ rows: [a], total: 1 }, { rows: [a], total: 1 })).toBe(
      false,
    );
    expect(someLeft({ rows: [a], total: 1 }, { rows: [b, a], total: 2 })).toBe(
      false,
    );
  });

  it("goes by the total of a list longer than its read", () => {
    // A row added before the others pushes the last one out of the read.
    expect(
      someLeft({ rows: [a, b], total: 8 }, { rows: [c, a], total: 9 }),
    ).toBe(false);
    expect(
      someLeft({ rows: [a, b], total: 9 }, { rows: [a, b], total: 8 }),
    ).toBe(true);
  });
});

describe("withPlaced", () => {
  it("adds a row just placed until the view has read it", () => {
    const placed = row("a", "2026-11-05");
    expect(withPlaced([b], [placed])).toEqual([b, placed]);
    const read = row("a", "2026-11-06");
    expect(withPlaced([read, b], [placed])).toEqual([read, b]);
  });

  it("gives the rows as they are when none is on its way", () => {
    const rows = [a, b];
    expect(withPlaced(rows, [])).toBe(rows);
  });
});
