import { shownDaysSchema } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  calendarPeriod,
  calendarScale,
  daysShown,
  rowsUndrawn,
  showsWeekends,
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
    expect(calendarPeriod("2026-11-17", "month", "monday")).toEqual({
      own: { from: "2026-11-01", to: "2026-11-30" },
      drawn: { from: "2026-10-26", to: "2026-12-06" },
    });
    // June 2026 begins on a Monday: its page opens on that day.
    expect(calendarPeriod("2026-06-01", "month", "monday").drawn).toEqual({
      from: "2026-06-01",
      to: "2026-07-12",
    });
    expect(calendarPeriod("2028-02-17", "month", "monday").own).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
  });

  it("draws the month that ends the year 9999, and one of the year 27", () => {
    const last = calendarPeriod("9999-12-31", "month", "monday");
    expect(last.own).toEqual({ from: "9999-12-01", to: "9999-12-31" });
    expect(daysShown(last.drawn)).toHaveLength(42);
    expect(calendarPeriod("0027-02-14", "month", "monday")).toEqual({
      own: { from: "0027-02-01", to: "0027-02-28" },
      drawn: { from: "0027-02-01", to: "0027-03-14" },
    });
  });

  it("draws a week from its Monday to its Sunday, over the end of a year too", () => {
    const week = { from: "2026-12-28", to: "2027-01-03" };
    for (const day of ["2026-12-28", "2026-12-31", "2027-01-03"]) {
      expect(calendarPeriod(day, "week", "monday")).toEqual({
        own: week,
        drawn: week,
      });
    }
  });

  it("draws weeks from the day the instance says", () => {
    // 1 November 2026 is a Sunday.
    expect(calendarPeriod("2026-11-17", "month", "sunday").drawn).toEqual({
      from: "2026-11-01",
      to: "2026-12-12",
    });
    expect(calendarPeriod("2026-11-17", "month", "saturday").drawn).toEqual({
      from: "2026-10-31",
      to: "2026-12-11",
    });
    for (const day of ["2026-11-15", "2026-11-21"]) {
      expect(calendarPeriod(day, "week", "sunday").own).toEqual({
        from: "2026-11-15",
        to: "2026-11-21",
      });
    }
    for (const day of ["2026-11-14", "2026-11-20"]) {
      expect(calendarPeriod(day, "week", "saturday").own).toEqual({
        from: "2026-11-14",
        to: "2026-11-20",
      });
    }
  });

  it("draws the day alone", () => {
    const day = { from: "2026-03-29", to: "2026-03-29" };
    expect(calendarPeriod("2026-03-29", "day", "monday")).toEqual({
      own: day,
      drawn: day,
    });
  });

  it("asks a link for days it takes, whatever the month", () => {
    for (let month = 1; month <= 12; month += 1) {
      const day = `2026-${String(month).padStart(2, "0")}-15`;
      const { drawn } = calendarPeriod(day, "month", "monday");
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

describe("stepPeriod at either end of the calendar", () => {
  it("goes no further than the days a field may keep", () => {
    expect(stepPeriod("9999-12-31", "month", 1)).toBe("9999-12-31");
    expect(stepPeriod("9999-12-31", "week", -1)).toBe("9999-12-24");
    expect(stepPeriod("0001-01-01", "day", -1)).toBe("0001-01-01");
    expect(stepPeriod("0099-12-31", "day", 1)).toBe("0100-01-01");
  });
});

describe("openedOn", () => {
  it("keeps nothing of a period that holds today", () => {
    // Back on this month from its first day: it is today's, tomorrow too.
    expect(
      openedOn("2026-07-01", "month", "2026-07-15", "monday"),
    ).toBeUndefined();
    expect(openedOn("2026-07-01", "week", "2026-07-15", "monday")).toBe(
      "2026-07-01",
    );
    expect(
      openedOn("2026-07-13", "week", "2026-07-15", "monday"),
    ).toBeUndefined();
    expect(openedOn("2026-07-14", "day", "2026-07-15", "monday")).toBe(
      "2026-07-14",
    );
  });
});

describe("daysShown", () => {
  it("names each day once, the ones the clocks change on included", () => {
    expect(daysShown({ from: "2026-03-28", to: "2026-03-30" })).toEqual([
      "2026-03-28",
      "2026-03-29",
      "2026-03-30",
    ]);
    expect(
      daysShown(calendarPeriod("2026-10-05", "month", "monday").drawn),
    ).toHaveLength(42);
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

describe("a calendar that leaves weekends out", () => {
  it("draws the five other days of its weeks, whatever day they begin on", () => {
    for (const weekStart of ["monday", "sunday", "saturday"] as const) {
      const { drawn } = calendarPeriod("2026-07-15", "week", weekStart);
      expect(daysShown(drawn, false)).toEqual([
        "2026-07-13",
        "2026-07-14",
        "2026-07-15",
        "2026-07-16",
        "2026-07-17",
      ]);
    }
    const month = calendarPeriod("2026-07-15", "month", "monday").drawn;
    expect(daysShown(month, false)).toHaveLength(30);
  });

  it("draws a day alone, though it is a Sunday", () => {
    expect(showsWeekends("day", true)).toBe(true);
    expect(showsWeekends("week", true)).toBe(false);
    expect(showsWeekends("month", undefined)).toBe(true);
  });

  it("counts the rows it draws on no day, once each", () => {
    const [alone, long, week] = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const byDay = new Map([
      ["2026-07-17", [long]],
      ["2026-07-18", [alone, long]],
      ["2026-07-19", [alone]],
      ["2026-07-20", [week]],
    ]);
    const shown = { from: "2026-07-13", to: "2026-07-26" };
    expect(rowsUndrawn(byDay, daysShown(shown, false))).toBe(1);
    expect(rowsUndrawn(byDay, daysShown(shown))).toBe(0);
  });
});
