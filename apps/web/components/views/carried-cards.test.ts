import { describe, expect, it } from "vitest";
import type { RowItem } from "../../lib/types";
import { type CarriedCard, withCarried } from "./carried-cards";
import type { StackPlace } from "./kanban-stacks";

/** A kanban read as `{ todo: "ab" }`: a letter a card, "." one not read. */
function read(stacks: Record<string, string>) {
  const all = Object.values(stacks).join("").split("");
  const places = new Map<string, StackPlace>();
  let start = 0;
  for (const [id, cards] of Object.entries(stacks)) {
    if (cards) places.set(id, { start, count: cards.length, value: id });
    start += cards.length;
  }
  const row = (id: string | undefined) =>
    id === undefined || id === "." ? undefined : ({ id } as RowItem);
  return {
    rows: all.flatMap((id) => row(id) ?? []),
    places,
    rowAt: (index: number) => row(all[index]),
    indexOfRow: (rowId: string) =>
      all.includes(rowId) ? all.indexOf(rowId) : undefined,
  };
}

/** What is drawn, stack by stack, each card told its own place. */
function drawn(stacks: Record<string, string>, ...cards: CarriedCard[]) {
  const order = withCarried(read(stacks), cards);
  return Object.fromEntries(
    [...order.places].map(([id, { start, count }]) => [
      id,
      Array.from({ length: count }, (_, at) => {
        const row = order.rowAt(start + at);
        if (row) expect(order.indexOfRow(row.id)).toBe(start + at);
        return row?.id ?? ".";
      }).join(""),
    ]),
  );
}

const BOARD = { todo: "abc", doing: "def", done: "gh" };

describe("a kanban drawn while cards are on their way", () => {
  it("puts a card beside another, further on or before", () => {
    expect(
      drawn(BOARD, { rowId: "a", to: "doing", place: { after: "d" } }),
    ).toEqual({ todo: "bc", doing: "daef", done: "gh" });
    expect(
      drawn(BOARD, { rowId: "g", to: "todo", place: { before: "a" } }),
    ).toEqual({ todo: "gabc", doing: "def", done: "h" });
    // Between two stacks, it is of the one it was sent to.
    expect(
      drawn(BOARD, { rowId: "a", to: "doing", place: { after: "f" } }),
    ).toEqual({ todo: "bc", doing: "defa", done: "gh" });
    expect(
      drawn(BOARD, { rowId: "h", to: "doing", place: { before: "d" } }),
    ).toEqual({ todo: "abc", doing: "hdef", done: "g" });
  });

  it("puts a card at an end, last where no place is said", () => {
    expect(drawn(BOARD, { rowId: "b", to: "done", place: "top" })).toEqual({
      todo: "ac",
      doing: "def",
      done: "bgh",
    });
    expect(drawn(BOARD, { rowId: "e", to: "todo", place: "bottom" })).toEqual({
      todo: "abce",
      doing: "df",
      done: "gh",
    });
    expect(drawn(BOARD, { rowId: "e", to: "todo", place: undefined })).toEqual({
      todo: "abce",
      doing: "df",
      done: "gh",
    });
  });

  it("moves a card within its stack", () => {
    expect(drawn(BOARD, { rowId: "d", to: "doing", place: "bottom" })).toEqual({
      ...BOARD,
      doing: "efd",
    });
    expect(
      drawn(BOARD, { rowId: "f", to: "doing", place: { before: "d" } }),
    ).toEqual({ ...BOARD, doing: "fde" });
  });

  it("gives an empty stack its first card, and none to one it leaves empty", () => {
    expect(
      drawn(
        { todo: "a", doing: "", done: "gh" },
        { rowId: "a", to: "doing", place: undefined },
      ),
    ).toEqual({ done: "gh", doing: "a" });
  });

  it("changes nothing once the card is read where it was sent", () => {
    const after = { todo: "bc", doing: "daef", done: "gh" };
    expect(
      drawn(after, { rowId: "a", to: "doing", place: { after: "d" } }),
    ).toEqual(after);
    // The view's sort put it there: it is not drawn last again.
    expect(drawn(after, { rowId: "a", to: "doing", place: undefined })).toEqual(
      after,
    );
  });

  it("draws several, each beside the one sent before it", () => {
    const cards: CarriedCard[] = [
      { rowId: "a", to: "done", place: "bottom" },
      { rowId: "b", to: "done", place: { after: "a" } },
      { rowId: "a", to: "doing", place: "top" },
    ];
    expect(drawn(BOARD, ...cards.slice(0, 2))).toEqual({
      todo: "c",
      doing: "def",
      done: "ghab",
    });
    expect(drawn(BOARD, ...cards)).toEqual({
      todo: "c",
      doing: "adef",
      done: "ghb",
    });
  });

  it("leaves the board as read for a card or a neighbour not read", () => {
    const far = { todo: "ab.", doing: "d.." };
    expect(drawn(far, { rowId: "z", to: "doing", place: "top" })).toEqual(far);
    // Beside a card that is no longer in the stack: last.
    expect(
      drawn(far, { rowId: "a", to: "doing", place: { after: "b" } }),
    ).toEqual({ todo: "b.", doing: "d..a" });
  });
});
