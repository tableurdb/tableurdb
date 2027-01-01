import { describe, expect, it } from "vitest";
import type { RowItem } from "../../lib/types";
import {
  addDays,
  countOnWeekends,
  countsAcross,
  dayDate,
  dayOf,
  daysBetween,
  daysOf,
  dayToAdd,
  dayValue,
  inDayOrder,
  isoDay,
  lastDrawn,
  onlyEnds,
  partOn,
  rowsByDay,
  todayOf,
  undrawnOnDay,
  weekdayNames,
} from "./view-days";
import { MAX_GROUPS, type WeekStart } from "@tableurdb/core";

describe("isoDay", () => {
  it("writes the day where the reader is, not the day in UTC", () => {
    // The last minute of a day and the first of the next, on the
    // reader's clock: whatever the zone, they are two days.
    expect(isoDay(new Date(2026, 2, 4, 23, 59))).toBe("2026-03-04");
    expect(isoDay(new Date(2026, 2, 5, 0, 0))).toBe("2026-03-05");
  });
});

describe("dayValue", () => {
  it("gives a date field the day", () => {
    expect(dayValue("2026-03-05", { withTime: false }, null)).toBe(
      "2026-03-05",
    );
    expect(dayValue("2026-03-05", { withTime: false }, "2026-03-01")).toBe(
      "2026-03-05",
    );
  });

  it("gives a field with a time nine in the morning that day, for a row that had none", () => {
    expect(dayValue("2026-03-05", { withTime: true }, null)).toBe(
      new Date(2026, 2, 5, 9, 0).toISOString(),
    );
  });

  it("keeps the time a row already had, on its new day", () => {
    const before = new Date(2026, 2, 1, 14, 30).toISOString();
    expect(dayValue("2026-03-05", { withTime: true }, before)).toBe(
      new Date(2026, 2, 5, 14, 30).toISOString(),
    );
  });
});

describe("a field that keeps its own zone", () => {
  // 30 June, 23:30 in New York; 1 July, 05:30 in Paris.
  const night = "2026-07-01T03:30:00.000Z";
  const there = { withTime: true, zone: "America/New_York" };

  it("falls on the day its cell shows", () => {
    expect(dayOf(night, there)).toBe("2026-06-30");
    expect(dayOf(night, { withTime: true, zone: "Europe/Paris" })).toBe(
      "2026-07-01",
    );
    expect(todayOf(there, new Date(night))).toBe("2026-06-30");
  });

  it("is carried to another day at the hour its cell shows", () => {
    expect(dayValue("2026-07-04", there, night)).toBe(
      "2026-07-05T03:30:00.000Z",
    );
    // Past the night the clocks change there, still 23:30.
    expect(dayValue("2026-11-10", there, night)).toBe(
      "2026-11-11T04:30:00.000Z",
    );
    expect(dayValue("2026-07-04", there, null)).toBe(
      "2026-07-04T13:00:00.000Z",
    );
  });

  it("counts for nothing in a field of days", () => {
    const days = { withTime: false, zone: "America/New_York" };
    expect(dayOf("2026-07-01", days)).toBe("2026-07-01");
    expect(todayOf(days, new Date(2026, 6, 1, 12))).toBe("2026-07-01");
  });
});

describe("dayToAdd", () => {
  it("is no day of a weekend left out, and stays among those shown", () => {
    const july = { from: "2026-07-01", to: "2026-07-31" };
    // A Saturday, then a Sunday: the Monday after.
    expect(dayToAdd(july, "2026-07-18", null, false)).toBe("2026-07-20");
    expect(dayToAdd(july, "2026-07-19", null, false)).toBe("2026-07-20");
    expect(dayToAdd(july, "2026-07-15", "2026-07-19", false)).toBe(
      "2026-07-20",
    );
    expect(dayToAdd(july, "2026-07-19", null)).toBe("2026-07-19");
    // A month that ends on a weekend: the Friday before.
    const may = { from: "2026-05-01", to: "2026-05-31" };
    expect(dayToAdd(may, "2026-05-31", null, false)).toBe("2026-05-29");
    expect(dayToAdd(may, "2026-05-30", null, false)).toBe("2026-05-29");
  });

  const march = { from: "2026-03-01", to: "2026-03-31" };

  it("is today when the days shown hold it, their first and last included", () => {
    expect(dayToAdd(march, isoDay(new Date(2026, 2, 17, 10)))).toBe(
      "2026-03-17",
    );
    expect(dayToAdd(march, isoDay(new Date(2026, 2, 1, 0, 0)))).toBe(
      "2026-03-01",
    );
    expect(dayToAdd(march, isoDay(new Date(2026, 2, 31, 23, 59)))).toBe(
      "2026-03-31",
    );
  });

  it("is the first day shown when today is before or after them", () => {
    expect(dayToAdd(march, isoDay(new Date(2026, 1, 28, 23, 59)))).toBe(
      "2026-03-01",
    );
    expect(dayToAdd(march, isoDay(new Date(2026, 3, 1, 0, 0)))).toBe(
      "2026-03-01",
    );
  });

  it("prefers a day the person chose when the days shown hold it", () => {
    expect(
      dayToAdd(march, isoDay(new Date(2026, 2, 17, 10)), "2026-03-05"),
    ).toBe("2026-03-05");
    expect(
      dayToAdd(march, isoDay(new Date(2026, 2, 17, 10)), "2026-04-01"),
    ).toBe("2026-03-17");
    expect(dayToAdd(march, isoDay(new Date(2026, 2, 17, 10)), null)).toBe(
      "2026-03-17",
    );
  });
});

describe("undrawnOnDay", () => {
  it("counts the rows past what a day shows", () => {
    // 1,000 rows on the 1st, all of them read: six are drawn.
    expect(undrawnOnDay(1000, 1000, 6)).toBe(994);
    expect(undrawnOnDay(7, 7, 6)).toBe(1);
  });

  it("counts the rows the calendar's page did not read at all", () => {
    // Three rows on the 15th, past the thousand the page holds: none is
    // drawn, and the day said nothing of them.
    expect(undrawnOnDay(3, 0, 6)).toBe(3);
    expect(undrawnOnDay(5, 2, 6)).toBe(3);
  });

  it("counts none when every row of the day is drawn", () => {
    expect(undrawnOnDay(3, 3, 6)).toBe(0);
    expect(undrawnOnDay(6, 6, 6)).toBe(0);
    expect(undrawnOnDay(0, 0, 6)).toBe(0);
    // No count from the database (a field that keeps a time): what was read.
    expect(undrawnOnDay(undefined, 4, 6)).toBe(0);
    expect(undrawnOnDay(undefined, 9, 6)).toBe(3);
  });
});

describe("addDays", () => {
  it("crosses months, years, and a change of clocks", () => {
    expect(addDays("2026-11-29", 3)).toBe("2026-12-02");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
  });
});

describe("a year before the hundredth", () => {
  it("is its own, and not one of the 1900s", () => {
    expect(addDays("0027-02-28", 1)).toBe("0027-03-01");
    expect(isoDay(dayDate("0027-02-14"))).toBe("0027-02-14");
    expect(daysBetween("0099-12-31", "0100-01-01")).toBe(1);
  });
});

describe("daysBetween", () => {
  it("counts whole days, across a change of clocks and backwards", () => {
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
    expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
    expect(daysBetween("2026-12-05", "2026-12-01")).toBe(-4);
    expect(daysBetween("2026-12-05", "2026-12-05")).toBe(0);
  });
});

describe("dayOf", () => {
  it("reads a date's day as written, and an instant's where the reader is", () => {
    expect(dayOf("2026-03-04", { withTime: false })).toBe("2026-03-04");
    expect(
      dayOf(new Date(2026, 2, 4, 23, 59).toISOString(), { withTime: true }),
    ).toBe("2026-03-04");
  });

  it("finds no day in a cell that holds none", () => {
    expect(dayOf(null, { withTime: false })).toBeNull();
    expect(dayOf(undefined, { withTime: true })).toBeNull();
    expect(dayOf(20260304, { withTime: false })).toBeNull();
  });
});

const starts = { name: "starts", withTime: false };
const ends = { name: "ends", withTime: false };
const event = (id: string, from: unknown, to?: unknown) =>
  ({ id, version: 1, starts: from, ends: to ?? null }) as unknown as RowItem;

describe("daysOf", () => {
  it("covers the days from a row's start to its end", () => {
    expect(
      daysOf(event("workshop", "2026-03-04", "2026-03-06"), starts, ends),
    ).toEqual({ from: "2026-03-04", to: "2026-03-06" });
  });

  it("reads a start and an end of different kinds by their days", () => {
    const row = event(
      "fair",
      "2026-03-04",
      new Date(2026, 2, 5, 18, 0).toISOString(),
    );
    expect(daysOf(row, starts, { name: "ends", withTime: true })).toEqual({
      from: "2026-03-04",
      to: "2026-03-05",
    });
  });

  it("keeps a row to its first day without an end, or with one before it starts", () => {
    const oneDay = { from: "2026-03-04", to: "2026-03-04" };
    expect(daysOf(event("no end", "2026-03-04"), starts, ends)).toEqual(oneDay);
    expect(
      daysOf(event("ends before", "2026-03-04", "2026-03-01"), starts, ends),
    ).toEqual(oneDay);
    expect(
      daysOf(event("same day", "2026-03-04", "2026-03-04"), starts, ends),
    ).toEqual(oneDay);
    // A view that names no end reads none, whatever the row holds.
    expect(
      daysOf(event("unasked", "2026-03-04", "2026-03-09"), starts, undefined),
    ).toEqual(oneDay);
  });

  it("gives an evening that ends at midnight its own day alone", () => {
    const zone = "Europe/Paris";
    const from = { name: "starts", withTime: true, zone };
    const to = { name: "ends", withTime: true, zone };
    const days = (start: string, end: string) =>
      daysOf(event("concert", start, end), from, to);
    // From eight in the evening to midnight, then to a minute past.
    expect(days("2026-03-06T19:00:00Z", "2026-03-06T23:00:00Z")).toEqual({
      from: "2026-03-06",
      to: "2026-03-06",
    });
    expect(days("2026-03-06T19:00:00Z", "2026-03-06T23:01:00Z")).toEqual({
      from: "2026-03-06",
      to: "2026-03-07",
    });
    // From eight in the evening, or ten in the morning, to the midnight that
    // ends the day after: two days, not a third that begins there.
    for (const start of ["2026-03-06T19:00:00Z", "2026-03-06T09:00:00Z"]) {
      expect(days(start, "2026-03-07T23:00:00Z")).toEqual({
        from: "2026-03-06",
        to: "2026-03-07",
      });
    }
    // Whole days kept at midnight: the last one counts, after the Sunday of 23
    // hours too.
    expect(days("2026-03-05T23:00:00Z", "2026-03-07T23:00:00Z")).toEqual({
      from: "2026-03-06",
      to: "2026-03-08",
    });
    expect(days("2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z")).toEqual({
      from: "2027-03-28",
      to: "2027-03-29",
    });
  });

  it("knows a day by its first instant, where the clocks skip its midnight", () => {
    // In Santiago, 5 September 2027 begins at one.
    const kept = { withTime: true, zone: "America/Santiago" };
    const days = (start: string, due: string) =>
      daysOf(
        { start, due },
        { ...kept, name: "start" },
        { ...kept, name: "due" },
      );
    const fifth = "2027-09-05T04:00:00Z";
    expect(days(fifth, "2027-09-07T03:00:00Z")).toEqual({
      from: "2027-09-05",
      to: "2027-09-07",
    });
    // An evening until then, and a morning that begins later than its day.
    expect(days("2027-09-04T22:00:00Z", fifth)).toEqual({
      from: "2027-09-04",
      to: "2027-09-04",
    });
    for (const later of ["2027-09-05T04:30:00Z", "2027-09-14T04:00:00Z"]) {
      const day = later.slice(0, 10);
      const midnight = new Date(Date.parse(`${day}T03:00:00Z`) + 86_400_000);
      expect(days(later, midnight.toISOString())).toEqual({
        from: day,
        to: day,
      });
    }
  });

  it("puts a row that only ends on that day, and one without a date on none", () => {
    const due = event("due", null, "2026-03-06");
    expect(daysOf(due, starts, ends)).toEqual({
      from: "2026-03-06",
      to: "2026-03-06",
    });
    expect(onlyEnds(due, starts, ends)).toBe(true);
    expect(onlyEnds(event("call", "2026-03-06"), starts, ends)).toBe(false);
    expect(daysOf(event("undated", null), starts, ends)).toBeNull();
    // The view names no end: that date places nothing.
    expect(daysOf(due, starts, undefined)).toBeNull();
    expect(onlyEnds(due, starts, undefined)).toBe(false);
  });
});

describe("lastDrawn", () => {
  it("is a row's last day, or the one before the weekend left out it ends on", () => {
    // From a Thursday.
    const until = (to: string, weekends = false) =>
      lastDrawn({ from: "2026-07-16", to }, weekends);
    expect(until("2026-07-18", true)).toBe("2026-07-18");
    expect(until("2026-07-18")).toBe("2026-07-17");
    expect(until("2026-07-19")).toBe("2026-07-17");
    expect(until("2026-07-20")).toBe("2026-07-20");
  });
});

describe("rowsByDay", () => {
  const shown = { from: "2026-03-02", to: "2026-03-08" };
  const idsOn = (byDay: Map<string, RowItem[]>, day: string) =>
    (byDay.get(day) ?? []).map((row) => row.id);

  it("puts a row of the last day of 9999 on it, where a week of the next is drawn", () => {
    const end = { from: "9999-11-29", to: "10000-01-09" };
    const rows = [
      event("never", "9999-12-31"),
      event("open", "9999-12-30", "9999-12-31"),
    ];
    const byDay = rowsByDay(rows, starts, ends, end);
    expect([...byDay.keys()]).toEqual(["9999-12-31", "9999-12-30"]);
    expect(idsOn(byDay, "9999-12-31")).toEqual(["never", "open"]);
    const counts = countsAcross(
      [{ keys: ["9999-12-30", "9999-12-31"], depth: 2, count: 3 }],
      true,
      end,
    );
    expect([...(counts ?? [])]).toEqual([
      ["9999-12-30", 3],
      ["9999-12-31", 3],
    ]);
  });

  it("puts a row on every day it covers, and on no other", () => {
    const byDay = rowsByDay(
      [
        event("workshop", "2026-03-04", "2026-03-06"),
        event("call", "2026-03-05"),
      ],
      starts,
      ends,
      shown,
    );
    expect(idsOn(byDay, "2026-03-03")).toEqual([]);
    expect(idsOn(byDay, "2026-03-04")).toEqual(["workshop"]);
    expect(idsOn(byDay, "2026-03-05")).toEqual(["workshop", "call"]);
    expect(idsOn(byDay, "2026-03-06")).toEqual(["workshop"]);
    expect(idsOn(byDay, "2026-03-07")).toEqual([]);
  });

  it("stops at the days shown for a row that began before them or ends after", () => {
    const byDay = rowsByDay(
      [
        event("began before", "2025-01-01", "2026-03-03"),
        event("ends after", "2026-03-07", "2030-01-01"),
      ],
      starts,
      ends,
      shown,
    );
    expect([...byDay.keys()].sort()).toEqual([
      "2026-03-02",
      "2026-03-03",
      "2026-03-07",
      "2026-03-08",
    ]);
  });

  it("leaves out a row that is on none of the days shown, or has no date", () => {
    const byDay = rowsByDay(
      [
        event("last year", "2025-03-04", "2025-03-06"),
        event("due last year", null, "2025-03-06"),
        event("undated", null),
      ],
      starts,
      ends,
      shown,
    );
    expect(byDay.size).toBe(0);
  });

  it("keeps each row to its first day when the view names no end", () => {
    const byDay = rowsByDay(
      [event("workshop", "2026-03-04", "2026-03-06")],
      starts,
      undefined,
      shown,
    );
    expect([...byDay.keys()]).toEqual(["2026-03-04"]);
  });
});

describe("inDayOrder", () => {
  const at = { name: "at", withTime: true };
  const row = (id: string, value: unknown) =>
    ({ id, version: 1, at: value }) as unknown as RowItem;

  it("puts one that only ends before those that start at an hour", () => {
    const due = { name: "due", withTime: true };
    const read = [
      row("late", "2026-03-04T17:00:00Z"),
      { ...row("order", null), due: "2026-03-04T09:00:00Z" },
      row("early", "2026-03-04T08:00:00Z"),
    ];
    expect(inDayOrder(read, at, due).map((item) => item.id)).toEqual([
      "order",
      "early",
      "late",
    ]);
  });

  it("puts a day's rows from its first hour to its last", () => {
    const read = [
      row("closing", "2026-03-04T17:00:00+00:00"),
      row("lunch", "2026-03-04T12:00:00Z"),
      // An hour in another zone is compared as a moment, not as text.
      row("opening", "2026-03-04T18:00:00+09:00"),
    ];
    expect(inDayOrder(read, at, undefined).map((item) => item.id)).toEqual([
      "opening",
      "lunch",
      "closing",
    ]);
    // What was read is left as it was.
    expect(read[0]?.id).toBe("closing");
  });

  it("keeps the order read between rows of the same hour", () => {
    const hour = "2026-03-04T09:00:00Z";
    const read = [row("b", hour), row("a", hour), row("c", hour)];
    expect(inDayOrder(read, at, undefined).map((item) => item.id)).toEqual([
      "b",
      "a",
      "c",
    ]);
  });

  it("keeps the order read where the field keeps no hour", () => {
    const read = [event("b", "2026-03-04"), event("a", "2026-03-04")];
    expect(inDayOrder(read, starts, ends).map((item) => item.id)).toEqual([
      "b",
      "a",
    ]);
  });

  it("puts first the rows that last several days, the earliest begun on top", () => {
    const read = [
      event("call", "2026-03-05"),
      event("fair", "2026-03-05", "2026-03-06"),
      event("workshop", "2026-03-04", "2026-03-06"),
      event("long fair", "2026-03-05", "2026-03-09"),
    ];
    // The longer of two begun together comes first: it is still there
    // the day the other has ended, and keeps its place.
    expect(inDayOrder(read, starts, ends).map((item) => item.id)).toEqual([
      "workshop",
      "long fair",
      "fair",
      "call",
    ]);
  });
});

describe("countsAcross", () => {
  const shown = { from: "2026-03-02", to: "2026-03-08" };

  it("counts a row on the day it starts, when the view names no end", () => {
    const counts = countsAcross(
      [
        { keys: ["2026-03-04"], depth: 1, count: 3 },
        { keys: ["2026-03-06"], depth: 1, count: 1 },
        // A group of rows without a date is on no day.
        { keys: [null], depth: 1, count: 9 },
      ],
      false,
      shown,
    );
    expect(counts && [...counts]).toEqual([
      ["2026-03-04", 3],
      ["2026-03-06", 1],
    ]);
  });

  it("counts a row on every day it covers, by the pairs of days the database gives", () => {
    const counts = countsAcross(
      [
        // A day's own line, which holds the pairs under it, is not counted twice.
        { keys: ["2026-03-04", null], depth: 1, count: 6 },
        { keys: ["2026-03-04", "2026-03-06"], depth: 2, count: 2 },
        { keys: ["2026-03-04", null], depth: 2, count: 3 },
        // An end before the start is a row of one day.
        { keys: ["2026-03-04", "2026-03-01"], depth: 2, count: 1 },
        { keys: ["2026-03-05", null], depth: 1, count: 1 },
        { keys: ["2026-03-05", "2026-03-05"], depth: 2, count: 1 },
        // Rows that only end are of that day; without either date, of none.
        { keys: [null, null], depth: 1, count: 9 },
        { keys: [null, "2026-03-07"], depth: 2, count: 4 },
        { keys: [null, null], depth: 2, count: 5 },
      ],
      true,
      shown,
    );
    expect(counts && [...counts].sort()).toEqual([
      ["2026-03-04", 6],
      ["2026-03-05", 3],
      ["2026-03-06", 2],
      ["2026-03-07", 4],
    ]);
  });

  it("stops at the days shown", () => {
    const counts = countsAcross(
      [
        { keys: ["2020-01-01", "2026-03-03"], depth: 2, count: 4 },
        { keys: ["2026-03-08", "2031-01-01"], depth: 2, count: 1 },
        { keys: ["2019-01-01", "2019-02-01"], depth: 2, count: 7 },
      ],
      true,
      shown,
    );
    expect(counts && [...counts].sort()).toEqual([
      ["2026-03-02", 4],
      ["2026-03-03", 4],
      ["2026-03-08", 1],
    ]);
  });

  it("gives no count when the read gave as many groups as it may", () => {
    const group = { keys: ["2026-03-04", null], depth: 2, count: 1 };
    const full = Array.from({ length: MAX_GROUPS }, () => group);
    expect(countsAcross(full, true, shown)).toBeUndefined();
    expect(countsAcross(full.slice(1), true, shown)?.get("2026-03-04")).toBe(
      MAX_GROUPS - 1,
    );
  });
});

describe("countOnWeekends", () => {
  // From a Wednesday to the Tuesday after.
  const shown = { from: "2026-07-15", to: "2026-07-21" };

  it("counts the rows whose days shown are all of a weekend", () => {
    const groups = [
      // A day's own line, which holds the pairs under it.
      { keys: ["2026-07-18", null], depth: 1, count: 9 },
      { keys: ["2026-07-18", null], depth: 2, count: 3 },
      { keys: ["2026-07-18", "2026-07-19"], depth: 2, count: 2 },
      { keys: ["2026-07-19", "2026-07-20"], depth: 2, count: 4 },
      { keys: ["2026-07-17", "2026-07-18"], depth: 2, count: 5 },
      { keys: ["2026-07-16", null], depth: 2, count: 6 },
      { keys: ["2026-07-11", null], depth: 2, count: 7 },
      // One that only ends is on that day.
      { keys: [null, "2026-07-18"], depth: 2, count: 8 },
    ];
    expect(countOnWeekends(groups, true, shown)).toBe(13);
    expect(countOnWeekends(groups, false, shown)).toBe(9);
  });

  it("gives no count when the read gave as many groups as it may", () => {
    const group = { keys: ["2026-07-18"], depth: 1, count: 1 };
    const full = Array.from({ length: MAX_GROUPS }, () => group);
    expect(countOnWeekends(full, false, shown)).toBeUndefined();
  });
});

describe("partOn", () => {
  const days = { from: "2026-11-05", to: "2026-11-07" };

  it("says which of its days a row of several days is drawn on", () => {
    expect(partOn(days, "2026-11-05")).toEqual({ day: 1, of: 3 });
    expect(partOn(days, "2026-11-07")).toEqual({ day: 3, of: 3 });
  });

  it("says nothing of a row of one day, or of a row on no day", () => {
    expect(
      partOn({ from: "2026-11-05", to: "2026-11-05" }, "2026-11-05"),
    ).toBeUndefined();
    expect(partOn(null, "2026-11-05")).toBeUndefined();
  });
});

describe("weekdayNames", () => {
  it("names five days without weekends", () => {
    for (const weekStart of ["monday", "sunday", "saturday"] as const) {
      expect(
        weekdayNames("en-GB", false, weekStart, false).map(
          ({ whole }) => whole,
        ),
      ).toEqual(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]);
    }
  });

  it("names a phone's columns by one letter, read out whole", () => {
    // Portuguese writes its short names whole: too wide for a phone's day.
    expect(weekdayNames("pt-PT", false, "monday")[0]?.shown).toBe("segunda");
    const phone = weekdayNames("pt-PT", true, "monday");
    expect(phone.map(({ shown }) => shown).join("")).toBe("STQQSSD");
    expect(phone[0]?.whole).toBe("segunda-feira");
  });

  it("keeps the short names where there is room, Monday first", () => {
    expect(
      weekdayNames("en-GB", false, "monday").map(({ shown }) => shown),
    ).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  });

  it("starts with the day the instance's weeks start on", () => {
    const first = (weekStart: WeekStart) =>
      weekdayNames("en-GB", false, weekStart).map(({ shown }) => shown);
    expect(first("sunday").slice(0, 2)).toEqual(["Sun", "Mon"]);
    expect(first("saturday").slice(0, 3)).toEqual(["Sat", "Sun", "Mon"]);
    expect(first("saturday")).toHaveLength(7);
  });
});
