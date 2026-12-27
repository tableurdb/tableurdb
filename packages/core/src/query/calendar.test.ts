import { describe, expect, it } from "vitest";
import {
  awayFromTheEnds,
  stopArms,
  stopsAtTheEnds,
  staysInCalendar,
} from "./calendar";
import { MARIADB, MYSQL, POSTGRES } from "./dialect";
import { ORACLE } from "./dialect-oracle";
import { SQLSERVER } from "./dialect-sqlserver";

/** What the condition answers for a date and an amount, worked out here. */
function stays(date: string, amount: number, unit: "year" | "month" | "day") {
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  const at = new Date(Date.UTC(2000, month - 1, day));
  at.setUTCFullYear(year);
  const first = new Date(Date.UTC(2000, 0, 1));
  first.setUTCFullYear(1);
  const text = staysInCalendar(
    {
      year: String(year),
      month: String(month),
      seconds: String((at.getTime() - first.getTime()) / 1000),
    },
    String(amount),
    unit,
  );
  const parts = /^(.*) between (\d+) and (\d+)$/.exec(text);
  const sum = (parts?.[1] ?? "").split(" + ").reduce((total, term) => {
    const factors = term.split(" * ").map(Number);
    return total + factors.reduce((product, factor) => product * factor, 1);
  }, 0);
  return sum >= Number(parts?.[2]) && sum <= Number(parts?.[3]);
}

describe("a date's sum", () => {
  it("stays in the years 1 to 9999, to the last day of each end", () => {
    expect(stays("9999-12-30", 1, "day")).toBe(true);
    expect(stays("9999-12-31", 1, "day")).toBe(false);
    expect(stays("0001-01-02", -1, "day")).toBe(true);
    expect(stays("0001-01-01", -1, "day")).toBe(false);
    expect(stays("9999-11-30", 1, "month")).toBe(true);
    expect(stays("9999-12-01", 1, "month")).toBe(false);
    expect(stays("0001-02-01", -1, "month")).toBe(true);
    expect(stays("0001-01-31", -1, "month")).toBe(false);
    expect(stays("2026-01-15", 7973, "year")).toBe(true);
    expect(stays("2026-01-15", 7974, "year")).toBe(false);
    expect(stays("2026-01-15", -2025, "year")).toBe(true);
    expect(stays("2026-01-15", -2026, "year")).toBe(false);
  });

  it("is asked for where the engine raises, and only there", () => {
    for (const d of [POSTGRES, SQLSERVER, ORACLE]) {
      for (const unit of ["year", "month", "day", "second"] as const) {
        const date = unit !== "second";
        expect(d.addUnit("d", "n", unit, date), `${d.name} ${unit}`).toMatch(
          /^\(case when .+ between .+ then .+ end\)$/,
        );
      }
    }
    // These two answer a blank by themselves past the last.
    for (const d of [MYSQL, MARIADB]) {
      expect(d.addUnit("d", "n", "year", true)).not.toContain("between");
    }
  });
});

describe("a clock at the calendar's ends", () => {
  const asked = (early: number, late: number) =>
    stopArms(stopsAtTheEnds(early, late), "x", (at) => `'${at}'`);

  it("stops where its zone would take it past, on the side it goes", () => {
    // An hour back: the year 1's first hour, and nothing in 9999.
    expect(asked(-3600, -3600)).toBe(
      "when x < '0001-01-01 01:00:00' then '0001-01-01 00:00:00' ",
    );
    expect(asked(5 * 3600, 5 * 3600)).toBe(
      "when x > '9999-12-31 18:59:59.999999' then '9999-12-31 23:59:59.999999' ",
    );
    // A zone that crossed the date line passes both.
    expect(asked(-45_184, 13 * 3600)).toBe(
      "when x < '0001-01-01 12:33:04' then '0001-01-01 00:00:00' when x > '9999-12-31 10:59:59.999999' then '9999-12-31 23:59:59.999999' ",
    );
    expect(asked(0, 0)).toBe("");
    expect(asked(3600, -3600)).toBe("");
  });

  it("is asked on every engine of a zone that may pass an end, and of no other", () => {
    const paris = "Europe/Paris";
    for (const d of [SQLSERVER, ORACLE, MYSQL, MARIADB]) {
      const zoned = d.dateToInstant("x", "tz", paris);
      expect(zoned, d.name).toContain("0001-01-01 00:00:00");
      expect(zoned, d.name).not.toContain("9999-12-31");
    }
    for (const d of [SQLSERVER, ORACLE]) {
      // A date the formula writes itself is known to be far from both.
      for (const plain of [
        d.dateToInstant("x", "tz", paris, true),
        d.dateToInstant("x", "tz", "UTC"),
      ]) {
        expect(plain, d.name).not.toContain("0001-01-01");
        expect(plain, d.name).not.toContain("9999-12-31");
      }
      // A zone nobody names may be any: both ends are asked.
      const unnamed = d.dateToInstant("x", "tz");
      expect(unnamed, d.name).toContain("0001-01-01 14:00:00");
      expect(unnamed, d.name).toContain("9999-12-31 11:59:59.999999");
    }
    const stored = (zone: string) =>
      POSTGRES.readColumn("x", "datetime", {
        name: "x",
        type: "timestamp without time zone",
        zone,
      });
    expect(stored("America/New_York")).toContain(
      "then timestamptz '9999-12-31 23:59:59.999999+00' else",
    );
    expect(stored("UTC")).toBe("(x at time zone 'UTC')");
  });

  it("tells a date near an end from the others", () => {
    expect(awayFromTheEnds("2026-01-01 00:00:00")).toBe(true);
    expect(awayFromTheEnds("0001-01-03 00:00:00")).toBe(true);
    expect(awayFromTheEnds("0001-01-02 23:00:00")).toBe(false);
    expect(awayFromTheEnds("9999-12-29 23:00:00")).toBe(true);
    expect(awayFromTheEnds("9999-12-30 00:00:00")).toBe(false);
  });
});
