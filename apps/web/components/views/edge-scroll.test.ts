import { describe, expect, it } from "vitest";
import { edgeSpeed, scrolledTo } from "./edge-scroll";

describe("edgeSpeed", () => {
  /** A pointer pressed in the middle, unless said, between 200 and 1000. */
  const speed = (at: number, pressed = 600) =>
    edgeSpeed({ at, pressed }, 200, 1000);

  it("goes towards the edge the pointer is near, faster the nearer", () => {
    const right = [970, 985, 1000].map((at) => speed(at));
    expect(right[0]).toBeGreaterThan(0);
    expect(right[1]).toBeGreaterThan(right[0] ?? 0);
    expect(right[2]).toBeGreaterThan(right[1] ?? 0);
    expect(speed(230)).toBe(-(right[0] ?? 0));
  });

  it("goes no faster past the edge than on it", () => {
    expect(speed(1400)).toBe(speed(1000));
    expect(speed(0)).toBe(speed(200));
  });

  it("stays still away from both, or where they leave no middle", () => {
    expect(speed(600)).toBe(0);
    expect(speed(240)).toBe(0);
    expect(edgeSpeed({ at: 210, pressed: 250 }, 200, 300)).toBe(0);
  });

  it("waits for a pointer pressed near an edge to go towards it", () => {
    // Held level, or taken away from that edge: a hand wavers.
    expect(speed(980, 980)).toBe(0);
    expect(speed(995, 980)).toBe(0);
    expect(speed(965, 980)).toBe(0);
    expect(speed(210, 220)).toBe(0);
    expect(speed(996, 980)).toBeGreaterThan(0);
    expect(speed(204, 220)).toBeLessThan(0);
  });
});

describe("scrolledTo", () => {
  const pane = { elapsed: 16, size: 1000, shown: 400 };

  it("goes on by its speed, one pixel at least", () => {
    expect(scrolledTo({ ...pane, place: 100, speed: 900 })).toBe(115);
    expect(scrolledTo({ ...pane, place: 100, speed: -900 })).toBe(85);
    expect(scrolledTo({ ...pane, place: 100, speed: 5 })).toBe(101);
    expect(scrolledTo({ ...pane, place: 100, speed: 0 })).toBe(100);
  });

  it("stops at both ends of what the pane holds", () => {
    expect(scrolledTo({ ...pane, place: 595, speed: 900 })).toBe(600);
    expect(scrolledTo({ ...pane, place: 600, speed: 900 })).toBe(600);
    expect(scrolledTo({ ...pane, place: 4, speed: -900 })).toBe(0);
    // Smaller than the pane, it has nowhere to go.
    expect(scrolledTo({ ...pane, size: 300, place: 0, speed: 900 })).toBe(0);
  });

  it("leaves a pane someone scrolled further where it is", () => {
    expect(scrolledTo({ ...pane, place: 640, speed: 900 })).toBe(640);
  });
});
