import { describe, expect, it } from "vitest";
import { parseIsoInstant } from "./iso-instant";

describe("parseIsoInstant", () => {
  it("reads TableurDB's ISO 8601 grammar", () => {
    expect(parseIsoInstant(" 2026-01-10 09:30 ")).toEqual({
      timestamp: "2026-01-10 09:30:00",
      utc: false,
    });
    expect(parseIsoInstant("2026-01-10T09:30:00.25")).toEqual({
      timestamp: "2026-01-10 09:30:00.25",
      utc: false,
    });
    expect(parseIsoInstant("2026-01-10T12:00+0530")?.timestamp).toBe(
      "2026-01-10 06:30:00",
    );
    expect(parseIsoInstant("2026-01-10T09:59:00+02:00")?.timestamp).toBe(
      "2026-01-10 07:59:00",
    );
    expect(parseIsoInstant("2026-01-01T00:30-01")?.timestamp).toBe(
      "2026-01-01 01:30:00",
    );
    expect(parseIsoInstant("2026-01-10 Z")).toEqual({
      timestamp: "2026-01-10 00:00:00",
      utc: true,
    });
  });

  it("refuses what is not an instant", () => {
    for (const text of [
      "2026-02-30",
      "2026-13-01",
      "2026-01-10T24:00",
      "2026-01-10T09:30:5",
      "2026-01-10T",
      "2026-01-10 +24",
      "10/01/2026",
      "",
    ]) {
      expect(parseIsoInstant(text), text).toBeNull();
    }
    expect(parseIsoInstant("2024-02-29")).not.toBeNull();
    expect(parseIsoInstant("0000-12-31")).toBeNull();
  });
});

describe("an instant's calendar and clock, at their edges", () => {
  const reads = (text: string, digits?: number) =>
    parseIsoInstant(text, digits) !== null;

  it("knows the leap years: every fourth, not every hundredth, every four hundredth", () => {
    expect(reads("2024-02-29")).toBe(true);
    expect(reads("2023-02-29")).toBe(false);
    expect(reads("2023-02-28")).toBe(true);
    expect(reads("1900-02-29")).toBe(false);
    expect(reads("2000-02-29")).toBe(true);
    expect(reads("2024-02-30")).toBe(false);
  });

  it("ends April, June, September and November on the 30th, the others on the 31st", () => {
    for (const month of ["04", "06", "09", "11"]) {
      expect(reads(`2026-${month}-30`), month).toBe(true);
      expect(reads(`2026-${month}-31`), month).toBe(false);
    }
    for (const month of ["01", "03", "05", "07", "08", "10", "12"]) {
      expect(reads(`2026-${month}-31`), month).toBe(true);
    }
  });

  it("reads months 1 to 12, days from the 1st, minutes and seconds to 59", () => {
    expect(reads("2026-00-10")).toBe(false);
    expect(reads("2026-12-10")).toBe(true);
    expect(reads("2026-01-00")).toBe(false);
    expect(reads("2026-01-10T23:59:59")).toBe(true);
    expect(reads("2026-01-10T09:60")).toBe(false);
    expect(reads("2026-01-10T09:30:60")).toBe(false);
  });

  it("reads a zone up to 23 hours and 59 minutes away", () => {
    expect(parseIsoInstant("2026-01-10T12:00+23:59")?.timestamp).toBe(
      "2026-01-09 12:01:00",
    );
    expect(reads("2026-01-10T12:00+24:00")).toBe(false);
    expect(reads("2026-01-10T12:00+01:60")).toBe(false);
  });

  it("never passes the ends of the calendar by an offset", () => {
    for (const [text, timestamp] of [
      ["0001-01-01T00:30+02:00", "0001-01-01 00:30:00"],
      ["0001-01-02T00:30+02:00", "0001-01-01 22:30:00"],
      ["9999-12-31T23:30-02:00", "9999-12-31 23:30:00"],
    ] as const) {
      expect(parseIsoInstant(text)).toEqual({ timestamp, utc: true });
    }
  });

  it("reads from its first year and to its decimals, no further", () => {
    expect(reads("0001-01-01")).toBe(true);
    expect(reads("2026-01-10T09:30:00.123456")).toBe(true);
    expect(reads("2026-01-10T09:30:00.1234567")).toBe(false);
    expect(reads("2026-01-10T09:30:00.1234567", 7)).toBe(true);
    expect(reads("x2026-01-10")).toBe(false);
  });
});
