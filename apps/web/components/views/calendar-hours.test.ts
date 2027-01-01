import { describe, expect, it } from "vitest";
import {
  dayHours,
  dayRoom,
  droppedAtMinute,
  endAlongHours,
  HOUR_HEIGHT,
  hoursShowing,
  instantAt,
  landingMinute,
  landsAt,
  openingHours,
  pressedMinute,
  whenSaid,
} from "./calendar-hours";
import { minuteOf, rowsByDay, type DayField } from "./view-days";

// Fields that keep a zone, so that the tests read alike on every machine.
const zone = "Europe/Paris";
const start = { name: "starts", withTime: true, zone };
const end = { name: "ends", withTime: true, zone };
/** An hour of July 2026 in Paris, two hours before UTC. */
const at = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 6, day, hour - 2, minute)).toISOString();
const row = (
  id: string,
  starts: string | null,
  ends: string | null = null,
) => ({
  id,
  starts,
  ends,
});
const down = (hour: number, minute = 0) =>
  ((hour * 60 + minute) / 60) * HOUR_HEIGHT;

describe("minuteOf and instantAt", () => {
  it("read and write the clock the field's cells show", () => {
    expect(minuteOf("2026-07-02T03:30:00.000Z", start)).toBe(5 * 60 + 30);
    expect(
      minuteOf("2026-07-02T03:30:00.000Z", {
        withTime: true,
        zone: "America/New_York",
      }),
    ).toBe(23 * 60 + 30);
    expect(instantAt("2026-07-02", 5 * 60 + 30, start)).toBe(
      "2026-07-02T03:30:00.000Z",
    );
    // The other side of the change of clocks.
    expect(instantAt("2026-12-02", 5 * 60 + 30, start)).toBe(
      "2026-12-02T04:30:00.000Z",
    );
  });

  it("follow the reader's clock for a field that keeps none", () => {
    const own = { withTime: true };
    const noon = new Date(2026, 6, 2, 12, 15).toISOString();
    expect(minuteOf(noon, own)).toBe(12 * 60 + 15);
    expect(instantAt("2026-07-02", 12 * 60 + 15, own)).toBe(noon);
  });
});

describe("dayHours", () => {
  const placed = (rows: ReturnType<typeof row>[], day: string, beside = 4) =>
    dayHours(rows, day, start, end, { over: 2, beside });

  it("draws a row from its hour to its end's, and half an hour without one", () => {
    const { timed, whole } = placed(
      [row("a", at(2, 9), at(2, 10, 30)), row("b", at(2, 14))],
      "2026-07-02",
    );
    expect(whole).toEqual([]);
    expect(
      timed.map(({ row: { id }, from, until }) => [id, from, until]),
    ).toEqual([
      ["a", 540, 630],
      ["b", 840, 870],
    ]);
  });

  it("puts side by side the rows of one moment, and gives the width back after", () => {
    const { timed } = placed(
      [
        row("long", at(2, 9), at(2, 12)),
        row("first", at(2, 9), at(2, 10)),
        // Begins as "first" ends: it takes its place.
        row("second", at(2, 10), at(2, 11)),
        row("alone", at(2, 12), at(2, 13)),
      ],
      "2026-07-02",
    );
    expect(
      timed.map(({ row: { id }, lane, lanes }) => [id, lane, lanes]),
    ).toEqual([
      ["long", 0, 2],
      ["first", 1, 2],
      ["second", 1, 2],
      ["alone", 0, 1],
    ]);
  });

  it("counts the rows of one moment there is no width left for", () => {
    const rows = ["a", "b", "c", "d"].map((id) => row(id, at(2, 9)));
    const { timed, drawn } = placed(rows, "2026-07-02", 2);
    expect(timed.map((item) => item.row.id)).toEqual(["a", "b"]);
    expect(drawn).toBe(2);
  });

  it("names a few of the rows that last the day, and counts the others", () => {
    const rows = ["a", "b", "c"].map((id) => row(id, at(1, 9), at(4, 9)));
    const { whole, drawn } = placed(rows, "2026-07-02");
    expect(whole.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(drawn).toBe(2);
  });

  it("draws a night on both its days, and an evening until midnight on its own", () => {
    const night = [row("night", at(2, 22), at(3, 6))];
    expect(placed(night, "2026-07-02").timed[0]).toMatchObject({
      from: 22 * 60,
      until: 24 * 60,
    });
    expect(placed(night, "2026-07-03").timed[0]).toMatchObject({
      from: 0,
      until: 6 * 60,
    });
    // The page opens on what begins that day.
    expect(placed(night, "2026-07-02").firsts).toEqual([22 * 60]);
    expect(placed(night, "2026-07-03").firsts).toEqual([]);
    const evening = [row("evening", at(2, 22), at(3, 0))];
    expect(placed(evening, "2026-07-02").timed).toEqual([
      expect.objectContaining({ from: 22 * 60, until: 24 * 60 }),
    ]);
    // Midnight itself, for a row without an end, is a moment of its day.
    expect(
      placed([row("midnight", at(2, 0))], "2026-07-02").timed,
    ).toHaveLength(1);
  });

  it("keeps the last half-hour of the day inside it", () => {
    expect(placed([row("late", at(2, 23, 50))], "2026-07-02").timed[0]).toEqual(
      expect.objectContaining({ from: 23 * 60 + 30, until: 24 * 60 }),
    );
  });

  it("stands over the hours what lasts a day or more, or keeps no hour", () => {
    const days = row("days", at(2, 9), at(4, 9));
    expect(placed([days], "2026-07-03").whole).toEqual([days]);
    expect(
      placed([row("whole", at(2, 9), at(3, 9))], "2026-07-02").whole,
    ).toHaveLength(1);
    // An end that is a day: the row lasts to it, without an hour to stop at.
    const toADay = { ...row("to a day", at(2, 9)), ends: "2026-07-04" };
    const endDay = { name: "ends", withTime: false };
    expect(
      dayHours([toADay], "2026-07-02", start, endDay, dayRoom(7, true)).whole,
    ).toHaveLength(1);
    const dated = { id: "dated", starts: "2026-07-02", ends: null };
    expect(
      dayHours(
        [dated],
        "2026-07-02",
        { name: "starts", withTime: false },
        undefined,
        dayRoom(7, false),
      ).whole,
    ).toEqual([dated]);
  });

  it("counts a day by the clock the two Sundays it changes", () => {
    const kept = { withTime: true, zone: "Europe/Paris" };
    const [from, to] = [
      { ...kept, name: "starts" },
      { ...kept, name: "ends" },
    ];
    const on = (day: string, starts: string, ends: string) =>
      dayHours([{ id: "a", starts, ends }], day, from, to, dayRoom(7, true));
    // From midnight to midnight, 23 hours: a whole day, as any other.
    expect(
      on("2027-03-28", "2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z").whole,
    ).toHaveLength(1);
    // From midnight to half past eleven in the evening, 24 hours and a half.
    expect(
      on("2027-10-31", "2027-10-30T22:00:00Z", "2027-10-31T22:30:00Z").timed[0],
    ).toMatchObject({ from: 0, until: 23 * 60 + 30 });
  });

  it("counts from a day's first instant where the clocks skip its midnight", () => {
    const kept = { withTime: true, zone: "America/Santiago" };
    const on = (starts: string, ends: string, day: string) =>
      dayHours(
        [{ id: "a", starts, ends }],
        day,
        { ...kept, name: "starts" },
        { ...kept, name: "ends" },
        dayRoom(7, true),
      );
    // 5 September 2027 begins at one: whole, it lasts 23 hours.
    const fifth = "2027-09-05T04:00:00Z";
    expect(on(fifth, "2027-09-06T03:00:00Z", "2027-09-05").whole).toHaveLength(
      1,
    );
    // An evening until then takes its own day to the end.
    expect(
      on("2027-09-04T22:00:00Z", fifth, "2027-09-04").timed[0],
    ).toMatchObject({ from: 18 * 60, until: 24 * 60 });
    // A row that starts at one is drawn there.
    expect(
      on(fifth, "2027-09-05T06:00:00Z", "2027-09-05").timed[0],
    ).toMatchObject({ from: 60, until: 3 * 60 });
  });

  it("draws at its start a row whose end comes before it", () => {
    expect(
      placed([row("back", at(2, 9), at(1, 9))], "2026-07-02").timed[0],
    ).toMatchObject({ from: 540, until: 570 });
  });
});

describe("endAlongHours", () => {
  // Each cell shows its own clock; the hours run by the start's.
  const elsewhere = { ...end, zone: "America/New_York" };
  const placed = (
    rows: ReturnType<typeof row>[],
    from: typeof start,
    to: typeof end,
  ) => {
    const along = endAlongHours(from, to);
    const shown = { from: "2026-07-01", to: "2026-07-04" };
    return [...rowsByDay(rows, from, along, shown)].flatMap(([day, held]) =>
      dayHours(held, day, from, along, dayRoom(7, true)).timed.map((item) => [
        day,
        item.row.id,
        item.from,
        item.until,
      ]),
    );
  };

  it("draws a row as long as it lasts when its end keeps another zone", () => {
    const rows = [row("noon", at(2, 10), at(2, 11))];
    expect(placed(rows, start, elsewhere)).toEqual([
      ["2026-07-02", "noon", 600, 660],
    ]);
    // Nineteen to twenty in New York is over the next day in Paris.
    const evening = [row("evening", at(3, 1), at(3, 2))];
    expect(
      placed(evening, { ...start, zone: "America/New_York" }, end),
    ).toEqual([["2026-07-02", "evening", 19 * 60, 20 * 60]]);
  });

  it("draws a night on its morning, the day before where its end is read", () => {
    const night = [row("night", at(2, 22), at(3, 5))];
    expect(placed(night, start, elsewhere)).toEqual([
      ["2026-07-02", "night", 22 * 60, 24 * 60],
      ["2026-07-03", "night", 0, 5 * 60],
    ]);
  });

  it("leaves an end that is a day, or is not there", () => {
    const day = { name: "ends", withTime: false };
    expect(endAlongHours(start, day)).toBe(day);
    expect(endAlongHours(start, undefined)).toBeUndefined();
  });
});

describe("landingMinute and pressedMinute", () => {
  it("stop at a quarter of an hour, inside the day", () => {
    expect(landingMinute(down(9, 5))).toBe(9 * 60);
    expect(landingMinute(down(9, 8))).toBe(9 * 60 + 15);
    expect(landingMinute(-40)).toBe(0);
    expect(landingMinute(down(24))).toBe(23 * 60 + 45);
  });

  it("keep the minute a row had, dropped at its own height", () => {
    expect(landingMinute(down(9, 9), 9 * 60 + 7)).toBe(9 * 60 + 7);
    expect(landingMinute(down(9, 20), 9 * 60 + 7)).toBe(9 * 60 + 15);
  });

  it("take the half-hour pressed", () => {
    expect(pressedMinute(down(9, 29))).toBe(9 * 60);
    expect(pressedMinute(down(9, 31))).toBe(9 * 60 + 30);
    expect(pressedMinute(down(24))).toBe(23 * 60 + 30);
  });
});

describe("landsAt", () => {
  it("says the minute the drop writes: the row's own, near its own height", () => {
    const early = row("a", at(2, 9, 10), at(2, 10));
    const carried = { row: early, takenOn: "2026-07-02", start };
    expect(landsAt({ ...carried, down: down(9, 13) })).toBe(9 * 60 + 10);
    expect(landsAt({ ...carried, down: down(11, 5) })).toBe(11 * 60);
    expect(
      droppedAtMinute({ ...carried, day: "2026-07-03", down: down(9, 13) }),
    ).toEqual({ starts: at(3, 9, 10) });
  });

  it("goes by the top of a night's morning, and by the quarter without a row", () => {
    const night = row("night", at(2, 22, 10), at(3, 6));
    expect(
      landsAt({ row: night, takenOn: "2026-07-03", down: down(0, 5), start }),
    ).toBe(0);
    expect(landsAt({ row: undefined, down: down(9, 13), start })).toBe(
      9 * 60 + 15,
    );
    expect(landsAt({ row: row("b", null), down: down(9, 13), start })).toBe(
      9 * 60 + 15,
    );
  });
});

describe("droppedAtMinute", () => {
  it("moves a row's start, and its end as far from it as it was", () => {
    expect(
      droppedAtMinute({
        row: row("a", at(2, 9), at(2, 10, 30)),
        day: "2026-07-03",
        down: down(14),
        start,
        end,
      }),
    ).toEqual({ starts: at(3, 14), ends: at(3, 15, 30) });
  });

  it("writes the start alone where the end is worked out, or is not there", () => {
    const dropped = { day: "2026-07-03", down: down(14), start };
    expect(
      droppedAtMinute({ ...dropped, row: row("a", at(2, 9), at(2, 10)) }),
    ).toEqual({ starts: at(3, 14) });
    expect(
      droppedAtMinute({ ...dropped, row: row("a", at(2, 9)), end }),
    ).toEqual({ starts: at(3, 14) });
    // A row without a date takes the one it is dropped on.
    expect(droppedAtMinute({ ...dropped, row: row("a", null) })).toEqual({
      starts: at(3, 14),
    });
  });

  it("moves an end that is a day by whole days", () => {
    expect(
      droppedAtMinute({
        row: { id: "a", starts: at(2, 9), ends: "2026-07-04" },
        day: "2026-07-05",
        down: down(9),
        start,
        end: { name: "ends", withTime: false },
      }),
    ).toEqual({ starts: at(5, 9), ends: "2026-07-07" });
  });

  it("moves days by the clock they end at, the night the clocks change too", () => {
    // From a Friday at nine to the Sunday at five in the afternoon.
    const stay = {
      id: "a",
      starts: "2026-03-20T08:00:00.000Z",
      ends: "2026-03-22T16:00:00.000Z",
    };
    const dropped = { row: stay, start, end };
    expect(
      droppedAtMinute({ ...dropped, day: "2026-03-27", down: down(9) }),
    ).toEqual({
      starts: "2026-03-27T08:00:00.000Z",
      ends: "2026-03-29T15:00:00.000Z",
    });
    // Eight hours later: it ends on the day after, at one in the morning.
    expect(
      droppedAtMinute({ ...dropped, day: "2026-03-13", down: down(17) }),
    ).toEqual({
      starts: "2026-03-13T16:00:00.000Z",
      ends: "2026-03-16T00:00:00.000Z",
    });
  });

  it("moves a night taken by its morning, by as much as that morning moves", () => {
    const night = row("night", at(2, 22), at(3, 6));
    const taken = { row: night, takenOn: "2026-07-03", start, end };
    // Its morning's top from midnight to one, a day later.
    expect(
      droppedAtMinute({ ...taken, day: "2026-07-04", down: down(1) }),
    ).toEqual({ starts: at(3, 23), ends: at(4, 7) });
    expect(
      droppedAtMinute({ ...taken, day: "2026-07-03", down: 0 }),
    ).toBeNull();
  });

  it("changes nothing for a row dropped where it was", () => {
    expect(
      droppedAtMinute({
        row: row("a", at(2, 9, 7)),
        day: "2026-07-02",
        down: down(9, 9),
        start,
      }),
    ).toBeNull();
  });

  it("changes nothing for one dropped where it was in an hour that came back", () => {
    // Half past two in Paris, the second time that night.
    const again = row("a", "2026-10-25T01:30:00.000Z");
    const dropped = { row: again, down: down(2, 30), start };
    expect(droppedAtMinute({ ...dropped, day: "2026-10-25" })).toBeNull();
    expect(droppedAtMinute({ ...dropped, day: "2026-10-26" })).toEqual({
      starts: "2026-10-26T01:30:00.000Z",
    });
  });
});

describe("a row that only ends, dropped along the hours", () => {
  const due = row("order", null, at(2, 17));
  const dropped = { row: due, day: "2026-07-03", down: down(11), start };

  it("goes on ending there, at that hour where its end keeps one", () => {
    expect(droppedAtMinute({ ...dropped, end })).toEqual({ ends: at(3, 11) });
    const day = { name: "ends", withTime: false };
    expect(
      droppedAtMinute({
        ...dropped,
        row: row("order", null, "2026-07-02"),
        end: day,
      }),
    ).toEqual({ ends: "2026-07-03" });
  });

  it("starts there when it has no end either, and stands over the hours until then", () => {
    expect(
      droppedAtMinute({ ...dropped, row: row("order", null), end }),
    ).toEqual({ starts: at(3, 11) });
    const { whole, timed } = dayHours([due], "2026-07-02", start, end, {
      over: 3,
      beside: 3,
    });
    expect(whole).toEqual([due]);
    expect(timed).toEqual([]);
  });
});

describe("openingHours", () => {
  it("opens at the morning, or at a row that starts before it", () => {
    expect(openingHours([])).toBe(down(7, 30));
    expect(openingHours([10 * 60])).toBe(down(7, 30));
    expect(openingHours([5 * 60, 9 * 60])).toBe(down(4, 30));
    expect(openingHours([10])).toBe(0);
  });
});

describe("hoursShowing", () => {
  const seen = { down: down(8), room: down(10), least: false };

  it("stays where a row's first half-hour is in sight", () => {
    for (const minute of [8 * 60, 12 * 60, 17 * 60 + 30]) {
      expect(hoursShowing(minute, seen)).toBe(seen.down);
    }
  });

  it("moves by what is out of sight of a half-hour cut by an edge", () => {
    expect(hoursShowing(7 * 60 + 45, seen)).toBe(down(7, 45));
    expect(hoursShowing(17 * 60 + 45, seen)).toBe(down(8, 15));
  });

  it("goes just above a row that starts out of sight", () => {
    expect(hoursShowing(5 * 60, seen)).toBe(down(4, 30));
    expect(hoursShowing(7 * 60 + 30, seen)).toBe(down(7));
    expect(hoursShowing(18 * 60, seen)).toBe(down(17, 30));
    expect(hoursShowing(15, seen)).toBe(0);
  });

  it("moves no more than it takes for a row just added", () => {
    const least = { ...seen, least: true };
    expect(hoursShowing(12 * 60, least)).toBe(seen.down);
    expect(hoursShowing(5 * 60, least)).toBe(down(5));
    expect(hoursShowing(18 * 60, least)).toBe(down(8, 30));
  });
});

describe("when a row is, in full", () => {
  const kept = { withTime: true, zone: "Europe/Paris" };
  const start = { ...kept, name: "start" };
  const end = { ...kept, name: "due" };
  // The spaces a language puts around a dash or an hour are its own.
  const said = (
    row: Record<string, unknown>,
    from: DayField = start,
    to: DayField | undefined = end,
  ) =>
    whenSaid(row, from, to, "en-GB").replaceAll(/[\u2009\u202f\u00a0]/g, " ");

  it("is its hours, on its day or from one day to another", () => {
    const starts = "2026-07-01T07:00:00Z";
    expect(said({ start: starts, due: "2026-07-01T09:00:00Z" })).toBe(
      "1 Jul 2026, 09:00–11:00",
    );
    expect(said({ start: starts, due: null })).toBe("1 Jul 2026, 09:00");
    expect(said({ start: starts, due: "2026-07-03T16:00:00Z" })).toBe(
      "1 Jul 2026, 09:00 – 3 Jul 2026, 18:00",
    );
  });

  it("is its days where its dates keep no time", () => {
    const from = { name: "start", withTime: false };
    const to = { name: "due", withTime: false };
    const row = { start: "2026-07-01", due: "2026-07-03" };
    expect(said(row, from, to)).toBe("1 – 3 Jul 2026");
    expect(said({ start: "2026-07-01" }, from, to)).toBe("1 Jul 2026");
    // An hour, then a day without one.
    expect(
      said({ start: "2026-07-01T07:00:00Z", due: "2026-07-03" }, start, to),
    ).toBe("1 – 3 Jul 2026");
  });

  // PostgreSQL keeps such an end: a price that still holds.
  it("is the date there is where the other is no day", () => {
    const from = { name: "start", withTime: false };
    const to = { name: "due", withTime: false };
    const starts = "2026-07-01T07:00:00Z";
    expect(said({ start: "2026-07-01", due: "infinity" }, from, to)).toBe(
      "1 Jul 2026",
    );
    expect(said({ start: starts, due: "infinity" })).toMatch(/^1 Jul 2026/);
    expect(said({ start: starts, due: "infinity" }, start, to)).toMatch(
      /^1 Jul 2026/,
    );
    expect(said({ start: "-infinity", due: "2026-07-03" }, from, to)).toBe(
      "3 Jul 2026",
    );
    expect(said({ start: "-infinity", due: "infinity" }, from, to)).toBe("");
  });

  it("is when it ends for one that only ends, and nothing without a date", () => {
    const due = "2026-07-03T16:00:00Z";
    expect(said({ start: null, due })).toBe("3 Jul 2026, 18:00");
    expect(
      said({ due: "2026-07-03" }, start, { name: "due", withTime: false }),
    ).toBe("3 Jul 2026");
    expect(said({ start: null, due: null })).toBe("");
    // A view that names no end reads none.
    expect(whenSaid({ due }, start, undefined, "en-GB")).toBe("");
  });
});
