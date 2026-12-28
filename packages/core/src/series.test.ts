import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isIsoDate } from "./iso-date";
import { seriesAfter } from "./series";

const after = (
  fieldType: Parameters<typeof seriesAfter>[2]["fieldType"],
  values: readonly unknown[],
  count: number,
  timeZone = "UTC",
) => seriesAfter(values, count, { fieldType, timeZone });

describe("a series of numbers", () => {
  it("goes on by the step between the last two, exactly", () => {
    expect(after("number", ["0.1", "0.2"], 2)).toEqual(["0.3", "0.4"]);
    expect(after("number", ["9", "1", "3"], 2)).toEqual(["5", "7"]);
    expect(after("rating", [5, 4], 2)).toEqual([3, 2]);
  });

  it("is none for one number, a hole among them, or a choice of a list", () => {
    expect(after("number", ["5"], 2)).toBeUndefined();
    expect(after("number", ["5", null], 2)).toBeUndefined();
    expect(after("number", [], 2)).toBeUndefined();
    expect(after("single_select", ["Lot 1", "Lot 2"], 2)).toBeUndefined();
    expect(after("phone", ["01 02", "01 03"], 1)).toBeUndefined();
  });
});

describe("a series of days", () => {
  it("goes on by days and weeks, forwards and back", () => {
    expect(after("date", ["2026-03-01", "2026-03-08"], 4)).toEqual([
      "2026-03-15",
      "2026-03-22",
      "2026-03-29",
      "2026-04-05",
    ]);
    expect(after("date", ["2026-03-02", "2026-03-01"], 2)).toEqual([
      "2026-02-28",
      "2026-02-27",
    ]);
    expect(after("date", ["2026-03-02", "2026-03-02"], 1)).toEqual([
      "2026-03-02",
    ]);
  });

  it("goes on by months on the same day, or the last of a shorter one", () => {
    expect(after("date", ["2026-01-31", "2026-02-28"], 3)).toEqual([
      "2026-03-31",
      "2026-04-30",
      "2026-05-31",
    ]);
    expect(after("date", ["2026-11-15", "2026-12-15"], 2)).toEqual([
      "2027-01-15",
      "2027-02-15",
    ]);
    expect(after("date", ["2026-03-31", "2026-02-28"], 3)).toEqual([
      "2026-01-31",
      "2025-12-31",
      "2025-11-30",
    ]);
  });

  it("keeps the last day of a quarter, and 29 February for leap years", () => {
    expect(
      after("date", ["2026-03-31", "2026-06-30", "2026-09-30"], 2),
    ).toEqual(["2026-12-31", "2027-03-31"]);
    expect(after("date", ["2024-02-29", "2025-02-28"], 3)).toEqual([
      "2026-02-28",
      "2027-02-28",
      "2028-02-29",
    ]);
  });

  it("is none past the last day a field takes, or with a cell empty", () => {
    expect(after("date", ["9998-01-01", "9999-01-01"], 1)).toBeUndefined();
    expect(after("date", ["0002-01-01", "0001-01-01"], 1)).toBeUndefined();
    expect(after("date", ["2026-01-01", null], 1)).toBeUndefined();
    expect(after("date", ["2026-01-01", "2026-02-30"], 1)).toBeUndefined();
  });

  it("gives days that exist, each as far from the one before", async () => {
    const day = fc
      .integer({ min: 0, max: 40_000 })
      .map((n) => new Date(n * 86_400_000).toISOString().slice(0, 10));
    await fc.assert(
      fc.property(day, day, (first, second) => {
        const next = after("date", [first, second], 6) as string[];
        const all = [first, second, ...next];
        expect(next.every(isIsoDate)).toBe(true);
        const forward = second >= first;
        all.slice(1).forEach((value, index) => {
          const before = all[index] ?? "";
          expect(forward ? value >= before : value <= before).toBe(true);
        });
      }),
    );
  });
});

describe("a series of instants", () => {
  it("keeps the time on the zone's clocks when they change", () => {
    // Paris goes from +01:00 to +02:00 on 29 March 2026.
    expect(
      after(
        "datetime",
        ["2026-03-27T08:00:00Z", "2026-03-28T08:00:00Z"],
        2,
        "Europe/Paris",
      ),
    ).toEqual(["2026-03-29T07:00:00Z", "2026-03-30T07:00:00Z"]);
    expect(
      after(
        "datetime",
        ["2026-02-15T08:00:00Z", "2026-03-15T08:00:00Z"],
        1,
        "Europe/Paris",
      ),
    ).toEqual(["2026-04-15T07:00:00Z"]);
  });

  it("goes past an hour the clocks skip", () => {
    expect(
      after(
        "datetime",
        ["2026-03-27T01:30:00Z", "2026-03-28T01:30:00Z"],
        2,
        "Europe/Paris",
      ),
    ).toEqual(["2026-03-29T01:30:00Z", "2026-03-30T00:30:00Z"]);
  });

  it("goes on by the time between two hours of one day", () => {
    expect(
      after("datetime", ["2026-03-01T23:00:00Z", "2026-03-01T23:30:00Z"], 2),
    ).toEqual(["2026-03-02T00:00:00Z", "2026-03-02T00:30:00Z"]);
  });

  it("keeps the decimals of the second, and is none where they differ", () => {
    expect(
      after(
        "datetime",
        ["2026-03-01T09:00:00.123456Z", "2026-03-02T09:00:00.123456Z"],
        1,
      ),
    ).toEqual(["2026-03-03T09:00:00.123456Z"]);
    const halves = ["2026-03-01T09:00:00.5Z", "2026-03-02T09:00:00.500Z"];
    expect(after("datetime", halves, 1)).toEqual(["2026-03-03T09:00:00.500Z"]);
    for (const other of ["25", "05"]) {
      const last = `2026-03-02T09:00:00.${other}Z`;
      expect(after("datetime", [halves[0], last], 1), other).toBeUndefined();
    }
  });

  it("is none past the last instant a field takes", () => {
    expect(
      after("datetime", ["9998-01-01T09:00:00Z", "9999-01-01T09:00:00Z"], 1),
    ).toBeUndefined();
    expect(
      after("datetime", ["9999-12-31T22:00:00Z", "9999-12-31T23:00:00Z"], 1),
    ).toBeUndefined();
  });
});

describe("a series of texts", () => {
  it("counts by the one number that changes, with its zeros", () => {
    expect(after("text", ["Lot 1", "Lot 2"], 2)).toEqual(["Lot 3", "Lot 4"]);
    expect(after("text", ["Lot 9", "Lot 10"], 1)).toEqual(["Lot 11"]);
    expect(after("text", ["INV-009", "INV-010"], 2)).toEqual([
      "INV-011",
      "INV-012",
    ]);
    expect(after("text", ["2026-A1-x", "2026-A3-x"], 1)).toEqual(["2026-A5-x"]);
    expect(after("long_text", ["Lot 3", "Lot 2"], 2)).toEqual([
      "Lot 1",
      "Lot 0",
    ]);
  });

  it("goes on with numbers, codes and days written as texts", () => {
    expect(after("text", ["0.8", "0.9"], 1)).toEqual(["1"]);
    expect(after("text", ["007", "008"], 3)).toEqual(["009", "010", "011"]);
    expect(after("text", ["01000", "02000"], 1)).toEqual(["03000"]);
    expect(after("text", ["2026-02-27", "2026-02-28"], 1)).toEqual([
      "2026-03-01",
    ]);
  });

  it("is none where two numbers change, the words do, or nothing does", () => {
    expect(after("text", ["A1 B1", "A2 B2"], 1)).toBeUndefined();
    expect(after("text", ["Lot 1", "Box 2"], 1)).toBeUndefined();
    expect(after("text", ["Lot 1", "Box 2", "Lot 3"], 1)).toBeUndefined();
    expect(after("text", ["Lot 1", "Lot 1"], 1)).toBeUndefined();
    expect(after("text", ["One", "Two"], 1)).toBeUndefined();
    expect(after("text", ["Lot 1", null], 1)).toBeUndefined();
  });

  it("is none where counting on would write what does not exist", () => {
    expect(after("text", ["Lot 1", "Lot 0"], 1)).toBeUndefined();
    expect(after("text", ["30/03/2026", "31/03/2026"], 1)).toBeUndefined();
    expect(after("text", ["3 mars 2026", "4 mars 2026"], 1)).toBeUndefined();
    expect(after("text", ["22:00", "23:00"], 1)).toBeUndefined();
    expect(after("text", ["Q3 2026", "Q4 2026"], 1)).toBeUndefined();
    expect(after("text", ["2026-T3", "2026-T4"], 1)).toBeUndefined();
    expect(
      after("text", ["n 1234567890123456", "n 1234567890123457"], 1),
    ).toBeUndefined();
  });
});
