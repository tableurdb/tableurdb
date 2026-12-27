import type { AutomationTrigger } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { atMinute, type Pace, paceOf, withPace } from "./schedule-time";

describe("atMinute", () => {
  it("gives the time of an hourly run another minute", () => {
    expect(atMinute("08:00", 5)).toBe("08:05");
    expect(atMinute("08:15", 59)).toBe("08:59");
  });

  it("keeps a minute a clock has, whatever is typed", () => {
    expect(atMinute("08:15", 75)).toBe("08:59");
    expect(atMinute("08:15", -1)).toBe("08:00");
    expect(atMinute("08:15", Number.NaN)).toBe("08:00");
  });
});

describe("a schedule's pace", () => {
  const same = { type: "schedule", at: "08:15", timeZone: "UTC" } as const;
  type Schedule = Extract<AutomationTrigger, { type: "schedule" }>;
  const daily: Schedule = { ...same, every: "day" };

  it("holds what each pace asks, and says it back", () => {
    const paces: Array<[Pace, Partial<Schedule>]> = [
      ["minutes:5", { every: "minutes", minutes: 5 }],
      ["minutes:30", { every: "minutes", minutes: 30 }],
      ["hour", { every: "hour" }],
      ["day", { every: "day" }],
      ["workday", { every: "workday" }],
      ["week", { every: "week", weekday: 1 }],
      ["month", { every: "month", monthday: 1 }],
    ];
    for (const [pace, asked] of paces) {
      const next = withPace(daily, pace);
      expect(next).toEqual({ ...same, ...asked });
      expect(paceOf(next)).toBe(pace);
    }
  });

  it("drops what another pace asked, and keeps what this one has", () => {
    const weekly: Schedule = { ...same, every: "week", weekday: 4 };
    expect(withPace(weekly, "day")).toEqual(daily);
    expect(withPace(weekly, "week")).toEqual(weekly);
    const monthly: Schedule = { ...same, every: "month", monthday: 31 };
    expect(withPace(monthly, "month")).toEqual(monthly);
    expect(withPace(monthly, "minutes:15")).toEqual({
      ...same,
      every: "minutes",
      minutes: 15,
    });
  });
});
