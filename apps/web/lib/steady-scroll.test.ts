import { describe, expect, it } from "vitest";
import { type Block, heldTop, steadyTop } from "./steady-scroll";

/** Blocks one under the other, by their names and heights. */
function under(heights: Record<string, number>): Block<string>[] {
  let top = 0;
  return Object.entries(heights).map(([key, height]) => {
    const block = { key, top, height };
    top += height;
    return block;
  });
}
const drawn = under({ red: 200, blue: 200, green: 200, grey: 200 });

describe("steadyTop", () => {
  it("follows the block at the top of the view", () => {
    const taller = under({ red: 260, blue: 180, green: 200, grey: 200 });
    expect(steadyTop(drawn, taller, 450)).toBe(490);
    // Taller itself, it grows down from where it is.
    expect(steadyTop(drawn, taller, 250)).toBe(310);
    expect(steadyTop(drawn, drawn, 450)).toBe(450);
  });

  it("takes a view rounded to the pixel for that of the block under it", () => {
    const taller = under({ red: 260, blue: 180, green: 200, grey: 200 });
    expect(steadyTop(drawn, taller, 399.6)).toBeCloseTo(439.6);
  });

  it("counts the blocks put in and taken away over the view", () => {
    const more = under({ white: 90, red: 200, blue: 200, green: 200 });
    expect(steadyTop(drawn, more, 250)).toBe(340);
    expect(steadyTop(drawn, under({ blue: 200, green: 200 }), 250)).toBe(50);
    // The one at the top itself: the next stays where it was.
    expect(steadyTop(drawn, under({ red: 200, green: 200 }), 250)).toBe(50);
  });

  it("shows from its top a block folded from its middle", () => {
    const folded = under({ red: 200, blue: 38, green: 200, grey: 200 });
    expect(steadyTop(drawn, folded, 350)).toBe(200);
    expect(steadyTop(drawn, folded, 210)).toBe(210);
  });

  it("leaves a view at its top there, and one whose blocks are all others", () => {
    const more = under({ white: 90, red: 200 });
    expect(steadyTop(drawn, more, 0)).toBe(0);
    expect(steadyTop(drawn, more, -4)).toBe(-4);
    expect(steadyTop(drawn, under({ white: 90 }), 250)).toBe(250);
    expect(steadyTop([], drawn, 250)).toBe(250);
  });
});

describe("heldTop", () => {
  const block = { top: 400, height: 38 };

  it("leaves a block at its offset from the top of the view", () => {
    expect(heldTop(block, 48)).toBe(352);
    expect(heldTop(block, -30)).toBe(430);
  });

  it("shows from its top one folded to less than it was past", () => {
    expect(heldTop(block, -100)).toBe(400);
    expect(heldTop(block, -38)).toBe(400);
  });
});
