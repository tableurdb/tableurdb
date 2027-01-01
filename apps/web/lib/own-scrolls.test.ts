import { describe, expect, it } from "vitest";
import { OwnScrolls } from "./own-scrolls";

/** What scrolls, without a page to lay it out. */
const scroller = (top: number, left = 0) => ({
  scrollTop: top,
  scrollLeft: left,
  scrollHeight: 1000,
  scrollWidth: 600,
  clientHeight: 400,
  clientWidth: 300,
});

describe("OwnScrolls", () => {
  it("knows a scroller by the place the view has put it at", () => {
    const scrolls = new OwnScrolls();
    const list = scroller(200, 50);
    expect(scrolls.left(list)).toBe(false);
    scrolls.note(list);
    expect(scrolls.left(list)).toBe(false);
    // Rounded to the screen's own pixels.
    list.scrollTop = 200.6;
    expect(scrolls.left(list)).toBe(false);
    list.scrollTop = 260;
    expect(scrolls.left(list)).toBe(true);
    list.scrollTop = 200;
    list.scrollLeft = 0;
    expect(scrolls.left(list)).toBe(true);
  });

  it("takes for its own the end of what has become too short", () => {
    const scrolls = new OwnScrolls();
    const list = scroller(600);
    scrolls.note(list);
    list.scrollHeight = 700;
    list.scrollTop = 300;
    expect(scrolls.left(list)).toBe(false);
    list.scrollTop = 100;
    expect(scrolls.left(list)).toBe(true);
  });

  it("says nothing of another, nor of none", () => {
    const scrolls = new OwnScrolls();
    scrolls.note(null);
    scrolls.note(scroller(200));
    expect(scrolls.left(scroller(260))).toBe(false);
  });
});
