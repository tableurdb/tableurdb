import { describe, expect, it } from "vitest";
import {
  barHoldsName,
  barTarget,
  dayAcross,
  dayWidth,
  momentShown,
  namesWidth,
  openingScroll,
  shiftPeriod,
  timelinePeriod,
  timelineScale,
} from "./timeline-period";
import { dayDate, isoDay } from "./view-days";

describe("dayAcross", () => {
  const november = timelinePeriod(new Date(2026, 10, 1), "day", "monday");

  it("is the day under a point of the axis", () => {
    expect(dayAcross(0, 40, november)).toEqual({ index: 0, day: "2026-11-01" });
    expect(dayAcross(199, 40, november).day).toBe("2026-11-05");
    expect(dayAcross(200, 40, november).day).toBe("2026-11-06");
  });

  it("stays among the days drawn", () => {
    expect(dayAcross(-12, 40, november).day).toBe("2026-11-01");
    expect(dayAcross(9_999, 40, november)).toEqual({
      index: 29,
      day: "2026-11-30",
    });
  });
});

describe("timelinePeriod", () => {
  it("shows the month, the quarter, or the year that holds the focus", () => {
    const focus = new Date(2026, 10, 1);
    expect(timelinePeriod(focus, "day", "monday")).toMatchObject({
      from: "2026-11-01",
      to: "2026-11-30",
      days: 30,
    });
    expect(timelinePeriod(focus, "week", "monday")).toMatchObject({
      from: "2026-10-01",
      to: "2026-12-31",
      days: 92,
    });
    expect(timelinePeriod(focus, "month", "monday")).toMatchObject({
      from: "2026-01-01",
      to: "2026-12-31",
      days: 365,
    });
  });

  it("ends with the year 9999, and keeps a year of two digits", () => {
    const end = dayDate("9999-12-31");
    expect(timelinePeriod(end, "week", "monday")).toMatchObject({
      from: "9999-10-01",
      to: "9999-12-31",
      days: 92,
    });
    expect(timelinePeriod(end, "weeks", "monday")).toMatchObject({
      from: "9999-12-27",
      to: "9999-12-31",
      days: 5,
    });
    expect(isoDay(shiftPeriod(end, "month", 1))).toBe("9999-12-31");
    expect(
      timelinePeriod(dayDate("0027-02-14"), "day", "monday"),
    ).toMatchObject({ from: "0027-02-01", to: "0027-02-28", days: 28 });
  });

  it("counts a leap February", () => {
    expect(timelinePeriod(new Date(2028, 1, 1), "day", "monday")).toMatchObject(
      {
        to: "2028-02-29",
        days: 29,
      },
    );
  });

  it("shows four weeks from the one that holds the focus, past a month's end", () => {
    // A Thursday.
    const focus = new Date(2026, 10, 19);
    expect(timelinePeriod(focus, "weeks", "monday")).toMatchObject({
      from: "2026-11-16",
      to: "2026-12-13",
      days: 28,
    });
    expect(timelinePeriod(focus, "weeks", "sunday").from).toBe("2026-11-15");
    // The first day of a week is of its own.
    expect(timelinePeriod(new Date(2026, 10, 16), "weeks", "monday").from).toBe(
      "2026-11-16",
    );
  });
});

describe("momentShown", () => {
  const november = timelinePeriod(new Date(2026, 10, 1), "day", "monday");

  it("is today while the period shown holds it, its last day included", () => {
    const first = new Date(2026, 10, 1);
    expect(momentShown(november, first, new Date(2026, 10, 19))).toEqual(
      new Date(2026, 10, 19),
    );
    expect(momentShown(november, first, new Date(2026, 10, 30))).toEqual(
      new Date(2026, 10, 30),
    );
  });

  it("is what one was reading in another period", () => {
    const first = new Date(2026, 10, 1);
    expect(momentShown(november, first, new Date(2026, 11, 1))).toBe(first);
    expect(momentShown(november, first, new Date(2026, 9, 31))).toBe(first);
  });
});

describe("openingScroll", () => {
  it("brings today a third of the way into what shows", () => {
    // 19 November in a year drawn at four pixels a day, 900 showing.
    expect(openingScroll({ today: 322, perDay: 4, shown: 900 })).toBe(988);
  });

  it("stays at the first day when today is close to it, or elsewhere", () => {
    expect(openingScroll({ today: 3, perDay: 40, shown: 900 })).toBe(0);
    expect(openingScroll({ today: null, perDay: 4, shown: 900 })).toBe(0);
  });
});

describe("barHoldsName", () => {
  it("names a bar of a few days, and leaves a day's bar bare", () => {
    expect(barHoldsName(80)).toBe(true);
    expect(barHoldsName(40)).toBe(false);
    expect(barHoldsName(4)).toBe(false);
  });
});

describe("barTarget", () => {
  it("gives a short bar a finger's width to be opened by, and a long one its own", () => {
    // A day at the scale of a year is drawn four pixels wide.
    expect(barTarget(4)).toBe(24);
    expect(barTarget(12)).toBe(24);
    expect(barTarget(24)).toBe(24);
    expect(barTarget(480)).toBe(480);
  });
});

describe("namesWidth", () => {
  it("leaves the axis most of a narrow screen", () => {
    expect(namesWidth(false)).toBe(224);
    // On 390 pixels, 224 of names left the axis less than half.
    expect(namesWidth(true)).toBeLessThanOrEqual(390 / 3);
  });
});

describe("shiftPeriod", () => {
  it("moves by one period, across years", () => {
    expect(shiftPeriod(new Date(2026, 11, 1), "day", 1)).toEqual(
      new Date(2027, 0, 1),
    );
    expect(shiftPeriod(new Date(2026, 1, 1), "week", -1)).toEqual(
      new Date(2025, 10, 1),
    );
    expect(shiftPeriod(new Date(2026, 6, 1), "month", 1)).toEqual(
      new Date(2027, 6, 1),
    );
  });

  it("comes back to the month it left, for a finer scale to show", () => {
    const december = new Date(2026, 11, 1);
    for (const scale of ["day", "week", "month"] as const) {
      const there = shiftPeriod(december, scale, 1);
      expect(shiftPeriod(there, scale, -1)).toEqual(december);
    }
  });
});

describe("shiftPeriod by weeks", () => {
  it("moves by two of the four, and back", () => {
    const thursday = new Date(2026, 10, 19);
    const next = shiftPeriod(thursday, "weeks", 1);
    expect(next).toEqual(new Date(2026, 11, 3));
    expect(shiftPeriod(next, "weeks", -1)).toEqual(thursday);
  });
});

describe("timelineScale", () => {
  it("keeps a known scale and falls back to a quarter", () => {
    expect(timelineScale("weeks")).toBe("weeks");
    expect(timelineScale("day")).toBe("day");
    expect(timelineScale("month")).toBe("month");
    expect(timelineScale("decade")).toBe("week");
    expect(timelineScale(undefined)).toBe("week");
  });
});

describe("dayWidth", () => {
  it("stretches a period narrower than its axis to fill it", () => {
    // A quarter at a wide screen: 92 days of 12 pixels in 1,440.
    const quarter = dayWidth({ least: 12, days: 92, shown: 1_440 });
    expect(quarter).toBe(15.65);
    // Within a pixel of the axis, never past it.
    expect(1_440 - 92 * quarter).toBeGreaterThanOrEqual(0);
    expect(1_440 - 92 * quarter).toBeLessThan(1);
    expect(dayWidth({ least: 40, days: 30, shown: 1_445 })).toBe(48.16);
  });

  it("keeps the scale's own width when the period is wider than the axis", () => {
    expect(dayWidth({ least: 4, days: 365, shown: 1_440 })).toBe(4);
    expect(dayWidth({ least: 40, days: 31, shown: 840 })).toBe(40);
    // Not measured yet, or no day at all.
    expect(dayWidth({ least: 12, days: 92, shown: 0 })).toBe(12);
    expect(dayWidth({ least: 12, days: 0, shown: 1_440 })).toBe(12);
  });
});
