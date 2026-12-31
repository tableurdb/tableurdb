import { describe, expect, it } from "vitest";
import { axisParts, weekendsOf } from "./timeline-axis";

describe("what a timeline's axis is ruled by", () => {
  it("is each day of a month, twice: its weekday, and its number", () => {
    const { over, under } = axisParts(
      { from: "2026-11-01", days: 30 },
      "day",
      "monday",
    );
    expect(over).toHaveLength(30);
    expect(under.at(-1)).toEqual({ at: 29, days: 1, day: "2026-11-30" });
    const weeks = axisParts(
      { from: "2026-11-16", days: 28 },
      "weeks",
      "monday",
    );
    expect(weeks.over).toHaveLength(28);
  });

  it("is the months of a quarter over the weeks that begin in them", () => {
    // The first of October 2026 is a Thursday.
    const { over, under } = axisParts(
      { from: "2026-10-01", days: 92 },
      "week",
      "monday",
    );
    expect(over).toEqual([
      { at: 0, days: 31, day: "2026-10-01" },
      { at: 31, days: 30, day: "2026-11-01" },
      { at: 61, days: 31, day: "2026-12-01" },
    ]);
    expect(under[0]).toEqual({ at: 4, days: 7, day: "2026-10-05" });
    // The last week is cut where the period ends.
    expect(under.at(-1)).toEqual({ at: 88, days: 4, day: "2026-12-28" });
  });

  it("begins its weeks on the instance's own day", () => {
    const first = (weekStart: "saturday" | "sunday") =>
      axisParts({ from: "2026-10-01", days: 92 }, "month", weekStart).under[0]
        ?.day;
    expect(first("sunday")).toBe("2026-10-04");
    expect(first("saturday")).toBe("2026-10-03");
  });
});

describe("the week-ends of a period", () => {
  it("are each Saturday with its Sunday, cut where the period is", () => {
    // The first of November 2026 is a Sunday.
    expect(weekendsOf("2026-11-01", 14)).toEqual([
      { at: 0, days: 1, day: "2026-11-01" },
      { at: 6, days: 2, day: "2026-11-07" },
      { at: 13, days: 1, day: "2026-11-14" },
    ]);
    expect(weekendsOf("2026-11-02", 5)).toEqual([]);
  });
});
