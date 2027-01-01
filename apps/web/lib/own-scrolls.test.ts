import { describe, expect, it } from "vitest";
import { OwnScrolls, placeToShow, showCard } from "./own-scrolls";

/** What scrolls, without a page to lay it out. */
const scroller = (
  top: number,
  parentElement: ReturnType<typeof page> | null = null,
) => ({ ...page(), scrollTop: top, parentElement });
const page = () => ({
  scrollTop: 0,
  scrollLeft: 50,
  scrollHeight: 1000,
  scrollWidth: 600,
  clientHeight: 400,
  clientWidth: 300,
  parentElement: null,
});

describe("OwnScrolls", () => {
  const nothing = () => {};

  it("knows a list by the place the view has put it at", () => {
    const scrolls = new OwnScrolls();
    const list = scroller(0);
    expect(scrolls.left(list)).toBe(false);
    scrolls.move(list, () => {
      list.scrollTop = 200;
    });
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

  it("knows what the list is in too", () => {
    const scrolls = new OwnScrolls();
    const board = page();
    const list = scroller(0, board);
    scrolls.move(list, nothing);
    board.scrollLeft = 90;
    expect(scrolls.left(list)).toBe(true);
  });

  it("does not take for its own where someone has gone first", () => {
    const scrolls = new OwnScrolls();
    const list = scroller(200);
    scrolls.move(list, nothing);
    list.scrollTop = 400;
    scrolls.move(list, () => {
      list.scrollTop += 30;
    });
    expect(scrolls.left(list)).toBe(true);
  });

  it("takes for its own the end of what has become too short", () => {
    const scrolls = new OwnScrolls();
    const list = scroller(600);
    scrolls.move(list, nothing);
    list.scrollHeight = 700;
    list.scrollTop = 300;
    expect(scrolls.left(list)).toBe(false);
    list.scrollTop = 100;
    expect(scrolls.left(list)).toBe(true);
  });
});

describe("placeToShow", () => {
  it("goes no further than it has to", () => {
    expect(placeToShow(500, 400, { start: 600, end: 700 })).toBe(500);
    expect(placeToShow(500, 400, { start: 850, end: 950 })).toBe(550);
    expect(placeToShow(500, 400, { start: 450, end: 550 })).toBe(450);
  });

  it("shows one taller than the list from its top", () => {
    expect(placeToShow(500, 400, { start: 300, end: 900 })).toBe(300);
    expect(placeToShow(500, 400, { start: 600, end: 1200 })).toBe(600);
  });
});

describe("showCard", () => {
  it("writes no place the list is at already, which would stop a scroll on its way", () => {
    const written: number[] = [];
    const list = {
      ...page(),
      get scrollTop() {
        return written.at(-1) ?? 500;
      },
      set scrollTop(top) {
        written.push(top);
      },
    };
    showCard(list, { start: 600, end: 700 });
    // Rounded to the screen's own pixels.
    showCard(list, { start: 800, end: 900.4 });
    expect(written).toEqual([]);
    showCard(list, { start: 850, end: 950 });
    expect(written).toEqual([550]);
  });
});
