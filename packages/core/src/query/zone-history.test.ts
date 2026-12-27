import { describe, expect, it } from "vitest";
import {
  insideConvertedSpan,
  offsetAt,
  zoneEnds,
  zoneHistory,
  zoneReach,
} from "./zone-history";

const at = (iso: string) => Date.parse(iso);

describe("a zone's offsets outside the span CONVERT_TZ converts", () => {
  it("follows the zone's own history, winter and summer, before 1970 and after 2038", () => {
    const york = zoneHistory("America/New_York");
    expect(york).toBeDefined();
    if (!york) return;
    expect(offsetAt(york, at("1955-03-10T05:00:00Z"))).toBe(-5 * 3600);
    expect(offsetAt(york, at("1960-07-04T16:00:00Z"))).toBe(-4 * 3600);
    // Summer time of 1955 began on 24 April, at 2:00 in New York.
    expect(offsetAt(york, at("1955-04-24T06:59:59Z"))).toBe(-5 * 3600);
    expect(offsetAt(york, at("1955-04-24T07:00:00Z"))).toBe(-4 * 3600);
    expect(offsetAt(york, at("2050-07-01T16:00:00Z"))).toBe(-4 * 3600);
    expect(offsetAt(york, at("2050-12-01T17:00:00Z"))).toBe(-5 * 3600);
    // Paris kept winter time all year from 1946 to 1975.
    const paris = zoneHistory("Europe/Paris");
    if (!paris) throw new Error("no history for Paris");
    expect(offsetAt(paris, at("1955-07-01T12:00:00Z"))).toBe(3600);
    // UTC has nothing to shift.
    expect(zoneHistory("UTC")).toEqual({
      first: 0,
      shifts: [{ at: expect.any(Number), offset: 0 }],
    });
  });

  it("finds the shortest stay at one offset the IANA data holds", () => {
    // Gaza leaves summer time for Ramadan and takes it back for 167 hours
    // before winter, in October 2040: the step between two readings must
    // stay shorter than that.
    const gaza = zoneHistory("Asia/Gaza");
    if (!gaza) throw new Error("no history for Gaza");
    expect(offsetAt(gaza, at("2040-10-19T23:59:59Z"))).toBe(2 * 3600);
    expect(offsetAt(gaza, at("2040-10-20T00:00:00Z"))).toBe(3 * 3600);
    expect(offsetAt(gaza, at("2040-10-26T22:59:59Z"))).toBe(3 * 3600);
    expect(offsetAt(gaza, at("2040-10-26T23:00:00Z"))).toBe(2 * 3600);
  });

  it("knows no zone that is not one, and leaves the span to the engine", () => {
    expect(zoneHistory("Mars/Olympus_Mons")).toBeUndefined();
    expect(zoneHistory("'; drop table x; --")).toBeUndefined();
    expect(insideConvertedSpan(at("1970-01-02T00:00:00Z"))).toBe(true);
    expect(insideConvertedSpan(at("2037-12-31T23:59:59Z"))).toBe(true);
    expect(insideConvertedSpan(at("1970-01-01T23:59:59Z"))).toBe(false);
    expect(insideConvertedSpan(at("2038-01-01T00:00:00Z"))).toBe(false);
  });
});

describe("a zone's offset where the span ends", () => {
  it("is the zone's offset of 2037, not its offset before 1970", () => {
    // Apia moved across the date line in 2011: -11:00 then, +13:00 now.
    const apia = zoneHistory("Pacific/Apia");
    expect(apia).toBeDefined();
    if (!apia) return;
    expect(offsetAt(apia, at("1969-07-01T00:00:00Z"))).toBe(-11 * 3600);
    expect(offsetAt(apia, at("2038-01-01T12:00:00Z"))).toBe(13 * 3600);
  });
});

describe("a zone's offsets at the calendar's ends", () => {
  it("are its local mean time in the year 1, and today's in 9999", () => {
    expect(zoneEnds("Europe/Paris")).toEqual({ first: 561, last: 3600 });
    expect(zoneEnds("America/New_York")).toEqual({
      first: -17_762,
      last: -5 * 3600,
    });
    expect(zoneEnds("UTC")).toEqual({ first: 0, last: 0 });
    for (const zone of ["Pacific/Apia", "Asia/Kolkata", "America/Sao_Paulo"]) {
      const history = zoneHistory(zone);
      expect(zoneEnds(zone), zone).toEqual({
        first: history?.first,
        last: history?.shifts.at(-1)?.offset,
      });
    }
  });

  it("reach as far as the rules of late have taken it", () => {
    expect(zoneReach("Europe/Paris")).toEqual({ west: 0, east: 3600 });
    expect(zoneReach("America/New_York")).toEqual({
      west: -5 * 3600,
      east: 0,
    });
    // Samoa went from one side of the date line to the other in 2011.
    expect(zoneReach("Pacific/Apia")).toEqual({
      west: -11 * 3600,
      east: 14 * 3600,
    });
  });
});
