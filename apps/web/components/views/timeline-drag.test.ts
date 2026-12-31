import { describe, expect, it } from "vitest";
import { barDragValues, carriedDays, draggedDays } from "./timeline-drag";

const start = (value: string | null, withTime = false) => ({
  name: "start",
  withTime,
  value,
});
const end = (value: string | null, withTime = false) => ({
  name: "due",
  withTime,
  value,
});

describe("draggedDays", () => {
  it("counts the days a pointer crossed, to the nearest", () => {
    expect(draggedDays(79, 40)).toBe(2);
    expect(draggedDays(-61, 40)).toBe(-2);
  });

  it("counts none for a move shorter than half a day", () => {
    expect(draggedDays(19, 40)).toBe(0);
    expect(draggedDays(-1, 4)).toBe(0);
  });
});

describe("carriedDays", () => {
  it("leaves a bar its days while the hand goes down a little aside", () => {
    expect(carriedDays(15, 4)).toBe(0);
    expect(carriedDays(-15, 4)).toBe(0);
  });

  it("counts them once the pointer is clearly aside", () => {
    expect(carriedDays(16, 4)).toBe(4);
    expect(carriedDays(-40, 40)).toBe(-1);
    expect(carriedDays(19, 40)).toBe(0);
  });
});

describe("barDragValues", () => {
  it("moves both dates by the middle", () => {
    expect(
      barDragValues({
        grip: "move",
        days: 2,
        start: start("2026-11-16"),
        end: end("2026-11-27"),
      }),
    ).toEqual({ start: "2026-11-18", due: "2026-11-29" });
  });

  it("moves one date by its edge, and stops it at the other", () => {
    const bar = { start: start("2026-11-16"), end: end("2026-11-19") };
    expect(barDragValues({ grip: "start", days: -3, ...bar })).toEqual({
      start: "2026-11-13",
    });
    expect(barDragValues({ grip: "start", days: 9, ...bar })).toEqual({
      start: "2026-11-19",
    });
    expect(barDragValues({ grip: "end", days: -9, ...bar })).toEqual({
      due: "2026-11-16",
    });
    expect(barDragValues({ grip: "end", days: 1, ...bar })).toEqual({
      due: "2026-11-20",
    });
  });

  it("gives a bar without an end one by its right edge", () => {
    const bar = { start: start("2026-11-16"), end: end(null) };
    expect(barDragValues({ grip: "end", days: 2, ...bar })).toEqual({
      due: "2026-11-18",
    });
    expect(barDragValues({ grip: "move", days: 2, ...bar })).toEqual({
      start: "2026-11-18",
    });
    expect(barDragValues({ grip: "start", days: 2, ...bar })).toEqual({
      start: "2026-11-18",
    });
  });

  it("moves the end of one that only ends, and gives it a start by its left edge", () => {
    const bar = { start: start(null), end: end("2026-11-16") };
    expect(barDragValues({ grip: "move", days: 2, ...bar })).toEqual({
      due: "2026-11-18",
    });
    expect(barDragValues({ grip: "end", days: -3, ...bar })).toEqual({
      due: "2026-11-13",
    });
    expect(barDragValues({ grip: "start", days: -3, ...bar })).toEqual({
      start: "2026-11-13",
    });
    // Never a start after its end.
    expect(barDragValues({ grip: "start", days: 1, ...bar })).toBeNull();
  });

  it("keeps the time a date field holds", () => {
    const at = new Date(2026, 10, 16, 14, 30).toISOString();
    const values = barDragValues({
      grip: "move",
      days: 1,
      start: start(at, true),
    });
    expect(new Date(values?.start ?? "")).toEqual(
      new Date(2026, 10, 17, 14, 30),
    );
  });

  it("never writes an end before the start on the day of both", () => {
    const at = (day: number, hour: number) =>
      new Date(2026, 2, day, hour).toISOString();
    // From the 1st at 18:00 to the 3rd at 9:00.
    const bar = { start: start(at(1, 18), true), end: end(at(3, 9), true) };
    expect(barDragValues({ grip: "start", days: 2, ...bar })).toEqual({
      start: at(2, 18),
    });
    expect(barDragValues({ grip: "end", days: -2, ...bar })).toEqual({
      due: at(2, 9),
    });
    // Its hours allow the same day the other way round.
    const day = { start: start(at(1, 9), true), end: end(at(3, 18), true) };
    expect(barDragValues({ grip: "start", days: 5, ...day })).toEqual({
      start: at(3, 9),
    });
    // One night: neither edge has a day to give.
    const night = { start: start(at(1, 18), true), end: end(at(2, 9), true) };
    expect(barDragValues({ grip: "start", days: 1, ...night })).toBeNull();
    expect(barDragValues({ grip: "end", days: -1, ...night })).toBeNull();
    // A row already wrong is put right, a day at a time or at once.
    const wrong = { start: start(at(5, 9), true), end: end(at(2, 9), true) };
    expect(barDragValues({ grip: "start", days: -2, ...wrong })).toEqual({
      start: at(3, 9),
    });
  });

  it("writes nothing when nothing moves, or when there is nothing to move", () => {
    const bar = { start: start("2026-11-16"), end: end("2026-11-16") };
    expect(barDragValues({ grip: "move", days: 0, ...bar })).toBeNull();
    // An edge already at the other one.
    expect(barDragValues({ grip: "start", days: 3, ...bar })).toBeNull();
    expect(barDragValues({ grip: "end", days: -3, ...bar })).toBeNull();
    // No end field: the right edge holds nothing.
    expect(
      barDragValues({ grip: "end", days: 2, start: start("2026-11-16") }),
    ).toBeNull();
    // Neither date: the bar is not drawn.
    expect(
      barDragValues({ grip: "move", days: 2, start: start(null) }),
    ).toBeNull();
    expect(
      barDragValues({
        grip: "move",
        days: 2,
        start: start(null),
        end: end(null),
      }),
    ).toBeNull();
  });

  it("draws a bar ending before it starts from its first day", () => {
    const bar = { start: start("2026-11-16"), end: end("2026-11-10") };
    expect(barDragValues({ grip: "end", days: 2, ...bar })).toEqual({
      due: "2026-11-18",
    });
  });
});
