import { isTimeZone } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { TIME_ZONES, timeZonesWith } from "./time-zones";

describe("the time zones a list offers", () => {
  it("are all taken by the server, each once", () => {
    expect(TIME_ZONES.filter((zone) => !isTimeZone(zone))).toEqual([]);
    expect(new Set(TIME_ZONES).size).toBe(TIME_ZONES.length);
    expect(TIME_ZONES[0]).toBe("UTC");
  });

  it("hold the one a field keeps under a name the browser does not list", () => {
    expect(timeZonesWith("")).toBe(TIME_ZONES);
    expect(timeZonesWith("UTC")).toBe(TIME_ZONES);
    expect(timeZonesWith("US/Eastern")[0]).toBe("US/Eastern");
  });
});
