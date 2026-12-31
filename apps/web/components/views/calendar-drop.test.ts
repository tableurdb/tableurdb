import { describe, expect, it } from "vitest";
import type { RowItem } from "../../lib/types";
import { droppedOnDay } from "./calendar-drop";

const starts = { name: "starts", withTime: false };
const ends = { name: "ends", withTime: false };
const event = (from: unknown, to: unknown = null) =>
  ({ id: "r1", version: 1, starts: from, ends: to }) as unknown as RowItem;

describe("droppedOnDay", () => {
  it("gives a row of one day the day it is dropped on", () => {
    expect(
      droppedOnDay({
        row: event("2026-03-04"),
        day: "2026-03-09",
        start: starts,
      }),
    ).toEqual({ starts: "2026-03-09" });
  });

  it("moves a row of several days by the days between where it was taken and where it lands", () => {
    const row = event("2026-03-04", "2026-03-06");
    // Taken by its second day, dropped on the next: one day later, still three days.
    expect(
      droppedOnDay({
        row,
        day: "2026-03-06",
        takenOn: "2026-03-05",
        start: starts,
        end: ends,
        endMoves: true,
      }),
    ).toEqual({ starts: "2026-03-05", ends: "2026-03-07" });
    // Taken by its last day and carried back before the month.
    expect(
      droppedOnDay({
        row,
        day: "2026-02-27",
        takenOn: "2026-03-06",
        start: starts,
        end: ends,
        endMoves: true,
      }),
    ).toEqual({ starts: "2026-02-25", ends: "2026-02-27" });
  });

  it("keeps the hour of a field that has one, on its new day", () => {
    const from = new Date(2026, 2, 4, 14, 30).toISOString();
    const to = new Date(2026, 2, 5, 11, 0).toISOString();
    expect(
      droppedOnDay({
        row: event(from, to),
        day: "2026-03-10",
        takenOn: "2026-03-04",
        start: { name: "starts", withTime: true },
        end: { name: "ends", withTime: true },
        endMoves: true,
      }),
    ).toEqual({
      starts: new Date(2026, 2, 10, 14, 30).toISOString(),
      ends: new Date(2026, 2, 11, 11, 0).toISOString(),
    });
  });

  it("leaves alone an end the table works out, and one the row does not have", () => {
    expect(
      droppedOnDay({
        row: event("2026-03-04", "2026-03-06"),
        day: "2026-03-07",
        takenOn: "2026-03-06",
        start: starts,
        end: ends,
        endMoves: false,
      }),
    ).toEqual({ starts: "2026-03-05" });
    expect(
      droppedOnDay({
        row: event("2026-03-04"),
        day: "2026-03-07",
        start: starts,
        end: ends,
        endMoves: true,
      }),
    ).toEqual({ starts: "2026-03-07" });
  });

  it("counts from the row's first day when the day it was taken on is not one of its own", () => {
    expect(
      droppedOnDay({
        row: event("2026-03-04", "2026-03-06"),
        day: "2026-03-10",
        takenOn: "2026-03-20",
        start: starts,
        end: ends,
        endMoves: true,
      }),
    ).toEqual({ starts: "2026-03-10", ends: "2026-03-12" });
  });

  it("writes nothing for a row dropped where it was taken, or one without a start", () => {
    expect(
      droppedOnDay({
        row: event("2026-03-04", "2026-03-06"),
        day: "2026-03-05",
        takenOn: "2026-03-05",
        start: starts,
        end: ends,
        endMoves: true,
      }),
    ).toBeNull();
    const due = { row: event(null, "2026-03-06"), day: "2026-03-05" };
    expect(droppedOnDay({ ...due, start: starts })).toBeNull();
    // Its end is worked out by the table: nothing of it can move.
    expect(droppedOnDay({ ...due, start: starts, end: ends })).toBeNull();
  });

  it("carries a row that only ends by its end", () => {
    expect(
      droppedOnDay({
        row: event(null, "2026-03-06"),
        day: "2026-03-05",
        start: starts,
        end: ends,
        endMoves: true,
      }),
    ).toEqual({ ends: "2026-03-05" });
  });
});
