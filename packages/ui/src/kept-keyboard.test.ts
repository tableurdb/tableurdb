import { describe, expect, it } from "vitest";
import { heirOf, placeLeft } from "./kept-keyboard";

/** A node of a page, as far as finding where one stood asks. */
class Piece {
  parent: Piece | null = null;
  constructor(
    readonly name: string,
    readonly root = false,
  ) {}
  get isConnected(): boolean {
    return this.root || (this.parent?.isConnected ?? false);
  }
  contains(other: unknown): boolean {
    for (
      let at = other instanceof Piece ? other : null;
      at !== null;
      at = at.parent
    )
      if (at === this) return true;
    return false;
  }
  holds(...pieces: Piece[]): this {
    for (const piece of pieces) piece.parent = this;
    return this;
  }
}

/** Takes a piece off, as the browser records it. */
function takeOff(piece: Piece, nextSibling: Piece | null = null) {
  const target = piece.parent;
  if (!target) throw new Error("already off");
  piece.parent = null;
  return { target, removedNodes: [piece], nextSibling };
}

describe("where what the keyboard was on stood", () => {
  const button = new Piece("remove");
  const line = new Piece("line").holds(button);
  const list = new Piece("list").holds(line);
  const dialog = new Piece("dialog", true).holds(list);

  it("is where the part that held it was", () => {
    const removal = takeOff(line);
    expect(placeLeft(button, [removal])).toBe(removal);
    list.holds(line);
  });

  it("is where the last part left, each gone after what it held", () => {
    const first = takeOff(button);
    const then = takeOff(line);
    expect(first.target.isConnected).toBe(false);
    expect(placeLeft(button, [first, then])).toBe(then);
    line.holds(button);
    list.holds(line);
  });

  it("is nowhere when something else left, or when all of it did", () => {
    const other = new Piece("other");
    dialog.holds(other);
    expect(placeLeft(button, [takeOff(other)])).toBeUndefined();
    const alone = new Piece("alone").holds(new Piece("inside"));
    expect(
      placeLeft(button, [
        { target: alone, removedNodes: [button], nextSibling: null },
      ]),
    ).toBeUndefined();
  });
});

describe("what takes the keyboard after it", () => {
  const stops = [1, 2, 3];

  it("is the first from there on", () => {
    expect(heirOf(stops, (stop) => stop > 1)).toBe(2);
  });

  it("is the last before, when nothing follows", () => {
    expect(heirOf(stops, () => false)).toBe(3);
    expect(heirOf([] as number[], () => true)).toBeUndefined();
  });
});
