import { describe, expect, it } from "vitest";
import { HOUR_HEIGHT } from "./calendar-hours";
import { stretchedToDay, stretchedToMinute } from "./calendar-stretch";
import { daysOf } from "./view-days";

describe("a row's end dragged to another day", () => {
  const start = { name: "start", withTime: false };
  const end = { name: "due", withTime: false };
  const to = (row: Record<string, unknown>, day: string, edge = "2026-11-18") =>
    stretchedToDay({ row, day, edge, start, end });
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
    expect(to({}, "2026-11-20")).toBeNull();
  });

  it("is the only date of a row that does not say when it starts", () => {
    expect(to({ due: "2026-11-18" }, "2026-11-12")).toEqual({
      due: "2026-11-12",
    });
  });

  it("counts from its end past the day its edge is on, and stays there", () => {
    // It ends on a Sunday left out: its edge is on the Friday.
    const fair = { start: "2026-11-19", due: "2026-11-22" };
    expect(to(fair, "2026-11-20", "2026-11-20")).toBeNull();
    expect(to(fair, "2026-11-23", "2026-11-20")).toEqual({ due: "2026-11-23" });
    expect(to(fair, "2026-11-19", "2026-11-20")).toEqual({ due: "2026-11-19" });
  });

  it("keeps the time it ends at", () => {
    const zone = "Europe/Paris";
    expect(
      stretchedToDay({
        row: { start: "2026-11-16T09:00:00Z", due: "2026-11-18T16:30:00Z" },
        day: "2026-11-20",
        edge: "2026-11-18",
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
    let edge = "2026-11-16";
    for (const day of ["2026-11-17", "2026-11-19", "2026-11-17"]) {
      const [start, end] = dates;
      row = { ...row, ...stretchedToDay({ row, day, edge, start, end }) };
      expect(daysOf(row, start, end)).toEqual({ from: "2026-11-16", to: day });
      edge = day;
    }
    // Whole days from the Sunday of 23 hours, as from any other.
    row = { start: "2027-03-27T23:00:00Z", due: "2027-03-28T22:00:00Z" };
    edge = "2027-03-29";
    for (const day of ["2027-03-30", "2027-03-29"]) {
      const [start, end] = dates;
      row = { ...row, ...stretchedToDay({ row, day, edge, start, end }) };
      expect(daysOf(row, start, end)).toEqual({ from: "2027-03-28", to: day });
      edge = day;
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
      edge: "2026-11-16",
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

  it("goes on as it did from the bottom of the last day drawn", () => {
    // To four in the morning of a day left out.
    const night = { start: visit.start, due: "2026-11-17T03:00:00Z" };
    expect(at(24, undefined, night)).toBeNull();
    expect(at(23, undefined, night)).toEqual({
      due: "2026-11-16T22:00:00.000Z",
    });
    expect(at(24, "2026-11-18", night)).toEqual({
      due: "2026-11-18T23:00:00.000Z",
    });
  });

  it("writes nothing where it was, nor for a row without a start", () => {
    expect(at(12)).toBeNull();
    expect(at(12, undefined, { due: visit.due })).toBeNull();
  });
});
