import { shownDaysSchema } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  calendarPeriod,
  calendarScale,
  daysShown,
  holdsDay,
  openedOn,
  stepPeriod,
} from "./calendar-period";

describe("calendarScale", () => {
  it("is a month unless the view keeps a week or a day", () => {
    expect(calendarScale("week")).toBe("week");
    expect(calendarScale("day")).toBe("day");
    expect(calendarScale("month")).toBe("month");
    expect(calendarScale("decade")).toBe("month");
    expect(calendarScale(undefined)).toBe("month");
  });
});

describe("calendarPeriod", () => {
  it("draws the six weeks around a month, from a Monday", () => {
    // November 2026 begins on a Sunday: its page opens on Monday 26 October.
    expect(calendarPeriod("2026-11-17", "month")).toEqual({
      own: { from: "2026-11-01", to: "2026-11-30" },
      drawn: { from: "2026-10-26", to: "2026-12-06" },
    });
    // June 2026 begins on a Monday: its page opens on that day.
    expect(calendarPeriod("2026-06-01", "month").drawn).toEqual({
      from: "2026-06-01",
      to: "2026-07-12",
    });
    expect(calendarPeriod("2028-02-17", "month").own).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
  });

  it("draws a week from its Monday to its Sunday, over the end of a year too", () => {
    const week = { from: "2026-12-28", to: "2027-01-03" };
    for (const day of ["2026-12-28", "2026-12-31", "2027-01-03"]) {
      expect(calendarPeriod(day, "week")).toEqual({ own: week, drawn: week });
    }
  });

  it("draws the day alone", () => {
    const day = { from: "2026-03-29", to: "2026-03-29" };
    expect(calendarPeriod("2026-03-29", "day")).toEqual({
      own: day,
      drawn: day,
    });
  });

  it("asks a link for days it takes, whatever the month", () => {
    for (let month = 1; month <= 12; month += 1) {
      const day = `2026-${String(month).padStart(2, "0")}-15`;
      const { drawn } = calendarPeriod(day, "month");
      expect(shownDaysSchema.safeParse(drawn).success).toBe(true);
    }
  });
});

describe("stepPeriod", () => {
  it("goes a month, a week or a day on, or back", () => {
    // From the 31st: the next month, never the one after.
    expect(stepPeriod("2026-01-31", "month", 1)).toBe("2026-02-01");
    expect(stepPeriod("2026-01-31", "month", -1)).toBe("2025-12-01");
    expect(stepPeriod("2026-12-30", "week", 1)).toBe("2027-01-06");
    expect(stepPeriod("2026-03-01", "day", -1)).toBe("2026-02-28");
  });
});

describe("openedOn", () => {
  it("keeps nothing of a period that holds today", () => {
    // Back on this month from its first day: it is today's, tomorrow too.
    expect(openedOn("2026-07-01", "month", "2026-07-15")).toBeUndefined();
    expect(openedOn("2026-07-01", "week", "2026-07-15")).toBe("2026-07-01");
    expect(openedOn("2026-07-13", "week", "2026-07-15")).toBeUndefined();
    expect(openedOn("2026-07-14", "day", "2026-07-15")).toBe("2026-07-14");
  });
});

describe("daysShown", () => {
  it("names each day once, the ones the clocks change on included", () => {
    expect(daysShown({ from: "2026-03-28", to: "2026-03-30" })).toEqual([
      "2026-03-28",
      "2026-03-29",
      "2026-03-30",
    ]);
    expect(daysShown(calendarPeriod("2026-10-05", "month").drawn)).toHaveLength(
      42,
    );
  });
});

describe("holdsDay", () => {
  it("counts the first day and the last", () => {
    const week = { from: "2026-06-29", to: "2026-07-05" };
    expect(holdsDay(week, "2026-06-29")).toBe(true);
    expect(holdsDay(week, "2026-07-05")).toBe(true);
    expect(holdsDay(week, "2026-07-06")).toBe(false);
  });
});
