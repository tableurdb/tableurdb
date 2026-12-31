import { describe, expect, it } from "vitest";
import { HOUR_HEIGHT } from "./calendar-hours";
import { stretchedToDay, stretchedToMinute } from "./calendar-stretch";
import { daysOf } from "./view-days";

describe("a row's end dragged to another day", () => {
  const start = { name: "start", withTime: false };
  const end = { name: "due", withTime: false };
  const to = (row: Record<string, unknown>, day: string) =>
    stretchedToDay({ row, day, start, end });
  const course = { start: "2026-11-16", due: "2026-11-18" };

  it("is that day, further or sooner, and gives an end to a row without", () => {
    expect(to(course, "2026-11-20")).toEqual({ due: "2026-11-20" });
    expect(to(course, "2026-11-17")).toEqual({ due: "2026-11-17" });
    expect(to({ start: "2026-11-16", due: null }, "2026-11-19")).toEqual({
      due: "2026-11-19",
    });
  });

  it("stops at the row's start, and writes nothing where it was", () => {
    expect(to(course, "2026-11-10")).toEqual({ due: "2026-11-16" });
    expect(to(course, "2026-11-18")).toBeNull();
    expect(to({ due: "2026-11-18" }, "2026-11-20")).toBeNull();
  });

  it("keeps the time it ends at", () => {
    const zone = "Europe/Paris";
    expect(
      stretchedToDay({
        row: { start: "2026-11-16T09:00:00Z", due: "2026-11-18T16:30:00Z" },
        day: "2026-11-20",
        start: { name: "start", withTime: true, zone },
        end: { name: "due", withTime: true, zone },
      }),
    ).toEqual({ due: "2026-11-20T16:30:00.000Z" });
  });

  it("lands on the day it is let go on, for a row that ends at midnight", () => {
    const kept = { withTime: true, zone: "Europe/Paris" };
    const dates = [
      { ...kept, name: "start" },
      { ...kept, name: "due" },
    ] as const;
    let row = { start: "2026-11-16T19:00:00Z", due: "2026-11-16T23:00:00Z" };
    for (const day of ["2026-11-17", "2026-11-19", "2026-11-17"]) {
      const [start, end] = dates;
      row = { ...row, ...stretchedToDay({ row, day, start, end }) };
      expect(daysOf(row, start, end)).toEqual({ from: "2026-11-16", to: day });
    }
  });
});

describe("a row's end dragged along the hours", () => {
  const zone = "Europe/Paris";
  const start = { name: "start", withTime: true, zone };
  const end = { name: "due", withTime: true, zone };
  // From ten to noon in Paris.
  const visit = { start: "2026-11-16T09:00:00Z", due: "2026-11-16T11:00:00Z" };
  const at = (hour: number, day = "2026-11-16", row: object = visit) =>
    stretchedToMinute({
      row: row as Record<string, unknown>,
      day,
      down: hour * HOUR_HEIGHT,
      start,
      end,
    });

  it("is the nearest quarter, by the clock the hours show", () => {
    expect(at(14.05)).toEqual({ due: "2026-11-16T13:00:00.000Z" });
    expect(at(14.2)).toEqual({ due: "2026-11-16T13:15:00.000Z" });
    expect(at(11, undefined, { start: visit.start, due: null })).toEqual({
      due: "2026-11-16T10:00:00.000Z",
    });
  });

  it("is a quarter after the start at least, and midnight at most", () => {
    expect(at(3)).toEqual({ due: "2026-11-16T09:15:00.000Z" });
    expect(at(30)).toEqual({ due: "2026-11-16T23:00:00.000Z" });
    // Of the next day, over its hours.
    expect(at(2, "2026-11-17")).toEqual({ due: "2026-11-17T01:00:00.000Z" });
  });

  it("writes nothing where it was, nor for a row without a start", () => {
    expect(at(12)).toBeNull();
    expect(at(12, undefined, { due: visit.due })).toBeNull();
  });
});
