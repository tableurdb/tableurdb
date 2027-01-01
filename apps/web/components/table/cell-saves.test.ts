import { describe, expect, it } from "vitest";
import { CellSaves } from "./cell-saves";
import type { CellUpdate } from "./row-writes";

const cell = (value: string | null) => [
  { rowId: "r1", values: { name: value } },
];

describe("the saves of a cell in flight", () => {
  it("shows nothing back when a save is saved", () => {
    const saves = new CellSaves();
    const { settle } = saves.begin(cell("one"), cell("before"));
    expect(settle(1)).toEqual([]);
  });

  it("shows what the cell held first when two saves of it fail", () => {
    const saves = new CellSaves();
    const first = saves.begin(cell("one"), cell("before"));
    // The second began over the first's value, which no save wrote.
    const second = saves.begin(cell("two"), cell("one"));
    // The first fails while the second is sent: the second's value stays.
    expect(first.settle(0)).toEqual(cell("two"));
    expect(second.settle(0)).toEqual(cell("before"));
  });

  it("shows what a save sent before wrote when the next one fails", () => {
    const saves = new CellSaves();
    const first = saves.begin(cell("one"), cell("before"));
    const second = saves.begin(cell("two"), cell("one"));
    expect(second.settle(0)).toEqual(cell("one"));
    expect(first.settle(1)).toEqual([]);
  });

  it("starts again from what the page shows once a cell's saves are done", () => {
    const saves = new CellSaves();
    saves.begin(cell("one"), cell("before")).settle(0);
    const next = saves.begin(cell("two"), cell("shown"));
    expect(next.settle(0)).toEqual(cell("shown"));
  });

  it("shows back only the rows after those saved", () => {
    const saves = new CellSaves();
    const { settle } = saves.begin(
      [
        { rowId: "r1", values: { name: "a", notes: "x" } },
        { rowId: "r2", values: { name: "b" } },
      ],
      [
        { rowId: "r1", values: { name: null, notes: null } },
        { rowId: "r2", values: { name: "was" } },
      ],
    );
    expect(settle(1)).toEqual([{ rowId: "r2", values: { name: "was" } }]);
  });

  it("says a save sent after one of its cell that failed saw what that one saw", () => {
    const saves = new CellSaves();
    const seen = (value: string) => [{ name: value }];
    const first = saves.begin(cell("one"), cell("before"), seen("before"));
    const second = saves.begin(cell("two"), cell("one"), seen("one"));
    const third = saves.begin(cell("three"), cell("two"), seen("two"));
    first.settle(0);
    // The server still holds what the first was written over.
    expect(second.seen()).toEqual(seen("before"));
    second.settle(0);
    expect(third.seen()).toEqual(seen("before"));
  });

  it("says what it saw after one of its cell that was saved", () => {
    const saves = new CellSaves();
    const seen = (value: string) => [{ name: value }];
    const first = saves.begin(cell("one"), cell("before"), seen("before"));
    const second = saves.begin(cell("two"), cell("one"), seen("one"));
    first.settle(1);
    expect(second.seen()).toEqual(seen("one"));
  });

  it("leaves a cell typed in since to what was typed, when one is undone", () => {
    const saves = new CellSaves();
    const both = (name: string, notes: string): CellUpdate[] => [
      { rowId: "r1", values: { name, notes } },
      { rowId: "r2", values: { name } },
    ];
    const undo = () => saves.besides(both("was", "old"), both("typed", "new"));
    expect(undo()).toEqual({
      updates: both("was", "old"),
      left: both("typed", "new"),
    });
    const again = saves.begin(cell("again"), cell("typed"));
    const other = saves.begin(
      [{ rowId: "r2", values: { name: "again" } }],
      [{ rowId: "r2", values: { name: "typed" } }],
    );
    expect(undo()).toEqual({
      updates: [{ rowId: "r1", values: { notes: "old" } }],
      left: [{ rowId: "r1", values: { notes: "new" } }],
    });
    again.settle(1);
    other.settle(0);
    expect(undo().updates).toEqual(both("was", "old"));
  });
});
