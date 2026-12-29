import { describe, expect, it } from "vitest";
import {
  INSTANT_ZONE,
  compareInstants,
  compareIsoDates,
  dayInZone,
  isIsoDateTime,
  plusDays,
  zonedInstantSchema,
} from "./iso-date";

/** Zones the database keeps, the widest in use (+14:00) included. */
const KEPT = ["Z", "+00:00", "+05:45", "-12:00", "+14:00", "+15:59", "-15:59"];

/** Offsets RFC 3339 writes and PostgreSQL refuses, with the whole statement. */
const REFUSED = ["+16:00", "-16:00", "+23:59", "-23:59"];

const at = (zone: string) => `2026-12-06T00:00:00${zone}`;

describe("an instant's zone", () => {
  it.each(KEPT)("takes %s", (zone) => {
    expect(isIsoDateTime(at(zone))).toBe(true);
    expect(zonedInstantSchema.safeParse(at(zone)).success).toBe(true);
    expect(new RegExp(INSTANT_ZONE).test(at(zone))).toBe(true);
  });

  it.each(REFUSED)("refuses %s, past what the database keeps", (zone) => {
    expect(isIsoDateTime(at(zone))).toBe(false);
    expect(zonedInstantSchema.safeParse(at(zone)).success).toBe(false);
    expect(new RegExp(INSTANT_ZONE).test(at(zone))).toBe(false);
  });

  it("refuses an offset whose minutes are past the hour", () => {
    expect(isIsoDateTime(at("+15:60"))).toBe(false);
    expect(zonedInstantSchema.safeParse(at("+15:60")).success).toBe(false);
  });

  it("asks a request's instant to say its zone", () => {
    expect(zonedInstantSchema.safeParse("2026-12-06T00:00:00").success).toBe(
      false,
    );
  });
});

describe("order", () => {
  it("orders calendar days as their text, and instants by the moment", () => {
    expect(compareIsoDates("2026-01-09", "2026-01-10")).toBeLessThan(0);
    expect(compareIsoDates("2026-12-31", "2026-01-01")).toBeGreaterThan(0);
    expect(compareIsoDates("2026-06-01", "2026-06-01")).toBe(0);
    // Noon in a zone behind UTC is later than noon UTC. The text sorts
    // the other way: "-" comes before "Z".
    expect(
      compareInstants("2026-01-01T12:00:00-05:00", "2026-01-01T12:00:00Z"),
    ).toBeGreaterThan(0);
    expect(
      compareInstants("2026-01-01T01:00:00+01:00", "2026-01-01T00:00:00Z"),
    ).toBe(0);
  });
});

describe("the day an instant falls on", () => {
  it("is the zone's, across the year too", () => {
    const late = new Date("2026-12-31T23:30:00Z");
    expect(dayInZone(late, "UTC")).toBe("2026-12-31");
    expect(dayInZone(late, "Europe/Paris")).toBe("2027-01-01");
    expect(dayInZone(late, "America/Lima")).toBe("2026-12-31");
  });

  it("is written as a date is kept, a year of three digits too", () => {
    expect(dayInZone(new Date("0800-12-25T12:00:00Z"), "UTC")).toBe(
      "0800-12-25",
    );
  });
});

describe("a day counted from another", () => {
  it("goes across months and years, both ways", () => {
    expect(plusDays("2026-12-20", 14)).toBe("2027-01-03");
    expect(plusDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(plusDays("2026-12-20", 0)).toBe("2026-12-20");
  });
});

describe("an instant's year", () => {
  it("takes the year 1, and not the one before it", () => {
    expect(isIsoDateTime("0001-01-01T12:00:00Z")).toBe(true);
    expect(isIsoDateTime("0001-01-01T00:30:00+01:00")).toBe(false);
  });
});
