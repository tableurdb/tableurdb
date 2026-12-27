import { describe, expect, it } from "vitest";
import { endOfChosenDay } from "./rights-at";

describe("endOfChosenDay", () => {
  it("is the end of that local day", () => {
    const end = endOfChosenDay("2026-06-01", new Date(2026, 6, 1));
    expect(end).toBeTruthy();
    const date = new Date(end ?? "");
    expect(date.getFullYear()).toBe(2026);
    expect(date.getMonth()).toBe(5);
    expect(date.getDate()).toBe(1);
    expect(date.getHours()).toBe(23);
    expect(date.getMinutes()).toBe(59);
  });

  it("refuses a day still to come, and takes today", () => {
    const now = new Date(2026, 5, 15, 9, 30);
    expect(endOfChosenDay("2026-06-16", now)).toBeNull();
    expect(endOfChosenDay("2030-01-01", now)).toBeNull();
    expect(endOfChosenDay("2026-06-15", now)).not.toBeNull();
  });

  it("refuses a day that is not a date", () => {
    expect(endOfChosenDay("")).toBeNull();
    expect(endOfChosenDay("2026-02-31")).toBeNull();
    expect(endOfChosenDay("15/06/2026")).toBeNull();
  });
});
