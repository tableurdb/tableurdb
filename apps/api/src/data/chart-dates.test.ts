import { describe, expect, it } from "vitest";
import { everyDate, MAX_CHART_DATES } from "./chart-dates.js";

describe("everyDate", () => {
  it("puts back the months nothing happened in, across a year", () => {
    expect(everyDate(["2026-02-01", "2025-11-01"], "month")).toEqual([
      "2025-11-01",
      "2025-12-01",
      "2026-01-01",
      "2026-02-01",
    ]);
  });

  it("goes by the period each date begins", () => {
    // From the first day the instance gives a week, a Monday or a Sunday.
    expect(everyDate(["2026-02-22", "2026-03-08"], "week")).toEqual([
      "2026-02-22",
      "2026-03-01",
      "2026-03-08",
    ]);
    expect(everyDate(["2026-02-27", "2026-03-02"], "day")).toEqual([
      "2026-02-27",
      "2026-02-28",
      "2026-03-01",
      "2026-03-02",
    ]);
    expect(everyDate(["2025-07-01", "2026-01-01"], "quarter")).toEqual([
      "2025-07-01",
      "2025-10-01",
      "2026-01-01",
    ]);
    expect(everyDate(["2023-01-01", "2026-01-01"], "year")).toHaveLength(4);
  });

  it("leaves one date alone, and none as none", () => {
    expect(everyDate(["2026-02-27"], "day")).toEqual(["2026-02-27"]);
    expect(everyDate([], "day")).toBeNull();
  });

  it("does not fill what a chart could not draw", () => {
    const to = (days: number) =>
      new Date(Date.UTC(2026, 0, days)).toISOString().slice(0, 10);
    expect(everyDate([to(1), to(MAX_CHART_DATES)], "day")).toHaveLength(
      MAX_CHART_DATES,
    );
    expect(everyDate([to(1), to(MAX_CHART_DATES + 1)], "day")).toBeNull();
    // Two dates no step of a month leads from one to the other.
    expect(everyDate(["2026-01-15", "2026-02-01"], "month")).toBeNull();
    expect(
      everyDate(["2026-01-01", "2026-01-15", "2026-02-01"], "month"),
    ).toBeNull();
    expect(everyDate(["2026-01-01", "hier"], "day")).toBeNull();
  });
});
