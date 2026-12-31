import { describe, expect, it } from "vitest";
import { HOUR_HEIGHT } from "./calendar-hours";
import { tracedDates } from "./calendar-trace";

const point = (day: string, hour?: number) => ({
  day,
  down: hour === undefined ? undefined : hour * HOUR_HEIGHT,
});

describe("a row drawn over free days", () => {
  const drawn = (from: string, to: string, withTime = false) =>
    tracedDates({
      from: point(from),
      to: point(to),
      along: "days",
      start: { name: "start", withTime, zone: "Europe/Paris" },
      end: { name: "due", withTime, zone: "Europe/Paris" },
    });

  it("is of all of them, whichever way they are gone over", () => {
    const days = { start: "2026-11-16", due: "2026-11-18" };
    expect(drawn("2026-11-16", "2026-11-18")).toEqual(days);
    expect(drawn("2026-11-18", "2026-11-16")).toEqual(days);
    expect(drawn("2026-11-16", "2026-11-18", true)).toEqual({
      start: "2026-11-16T08:00:00.000Z",
      due: "2026-11-18T08:00:00.000Z",
    });
  });

  it("is none within one day: that is a click", () => {
    expect(drawn("2026-11-16", "2026-11-16")).toBeNull();
  });
});

describe("a row drawn down free hours", () => {
  const kept = { withTime: true, zone: "Europe/Paris" };
  const drawn = (
    from: [string, number],
    to: [string, number],
    withTime = true,
  ) =>
    tracedDates({
      from: point(...from),
      to: point(...to),
      along: "hours",
      start: { ...kept, name: "start" },
      end: { ...kept, withTime, name: "due" },
    });
  const day = "2026-11-16";

  it("takes every quarter it goes over, up or down", () => {
    const hours = {
      start: "2026-11-16T13:00:00.000Z",
      due: "2026-11-16T15:15:00.000Z",
    };
    expect(drawn([day, 14.1], [day, 16.1])).toEqual(hours);
    expect(drawn([day, 16.1], [day, 14.1])).toEqual(hours);
    expect(drawn([day, 22], [day, 30])).toEqual({
      start: "2026-11-16T21:00:00.000Z",
      due: "2026-11-16T23:00:00.000Z",
    });
  });

  it("goes on into another day's hours", () => {
    const night = {
      start: "2026-11-16T21:00:00.000Z",
      due: "2026-11-17T05:00:00.000Z",
    };
    expect(drawn([day, 22], ["2026-11-17", 6])).toEqual(night);
    expect(drawn(["2026-11-17", 6], [day, 22])).toEqual(night);
  });

  it("ends on the day it goes to, for an end that keeps no time", () => {
    expect(drawn([day, 10], [day, 12.5], false)).toEqual({
      start: "2026-11-16T09:00:00.000Z",
      due: day,
    });
    const night = { start: "2026-11-16T21:00:00.000Z", due: "2026-11-17" };
    expect(drawn([day, 22], ["2026-11-17", 6], false)).toEqual(night);
    expect(drawn(["2026-11-17", 6], [day, 22], false)).toEqual(night);
  });

  it("lasts a quarter at least, over the hour the clocks go past", () => {
    // In Paris, 29 March 2026 has nothing between two and three.
    const spring = "2026-03-29";
    expect(drawn([spring, 2], [spring, 3])).toEqual({
      start: "2026-03-29T01:00:00.000Z",
      due: "2026-03-29T01:15:00.000Z",
    });
    expect(drawn([spring, 3], [spring, 2.25])).toEqual({
      start: "2026-03-29T01:15:00.000Z",
      due: "2026-03-29T01:30:00.000Z",
    });
  });

  it("is none before a quarter of an hour: that is a click", () => {
    expect(drawn([day, 14], [day, 14.2])).toBeNull();
    expect(drawn([day, 14], [day, 14.25])).not.toBeNull();
  });
});
