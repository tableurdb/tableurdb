import { describe, expect, it } from "vitest";
import {
  hasPointDecimals,
  isAmbiguousDate,
  isAmbiguousNumber,
  isAmbiguousPoint,
  readDayText,
  readInstantText,
  readNumberAsShown,
  readNumberText,
  repeatedWallText,
  wallMillis,
  zonedWallText,
} from "./typed-text";
import { formatNumber } from "./cell-display";
import { INTL_LOCALE, LOCALES } from "./locales";

describe("readNumberText", () => {
  it("reads `1,234` by the mark it is given, and not without one", () => {
    expect(readNumberText("1,234", ".")).toBe("1234");
    expect(readNumberText("1,234", ",")).toBe("1.234");
    expect(readNumberText("1,234")).toBeUndefined();
    // Two digits before the comma read two ways as well; a zero first, one.
    expect(readNumberText("10,123")).toBeUndefined();
    expect(readNumberText("10,123", ".")).toBe("10123");
    expect(readNumberText("0,123")).toBe("0.123");
  });

  it("takes groups only where each holds three digits", () => {
    expect(readNumberText("1,234.5")).toBe("1234.5");
    expect(readNumberText("1.234,5")).toBe("1234.5");
    expect(readNumberText("1,23.45")).toBeUndefined();
    expect(readNumberText("1.23,45")).toBeUndefined();
  });

  it("reads a sign apart from its number, and runs of spaces as one", () => {
    expect(readNumberText("- 5")).toBe("-5");
    expect(readNumberText("+ 5")).toBe("5");
    expect(readNumberText("1  234")).toBe("1234");
    expect(readNumberText("-")).toBeUndefined();
    expect(readNumberText("−1 234,5")).toBe("-1234.5");
  });

  it("reads an amount as the grid writes it, in each currency and language", () => {
    for (const locale of LOCALES) {
      const mark = locale === "en" ? "." : ",";
      for (const currency of Intl.supportedValuesOf("currency")) {
        const format = { style: "currency", currency, precision: 2 } as const;
        for (const amount of ["1234567.5", "-1234.5", "12"]) {
          const written = formatNumber(amount, locale, format);
          expect(readNumberText(written, mark), written).toBe(amount);
        }
      }
    }
  });

  it("reads an amount as files write it", () => {
    for (const [written, amount] of [
      ["US$1,234.56", "1234.56"],
      ["$-5", "-5"],
      ["€ - 5", "-5"],
      ["CHF 1'234.50", "1234.5"],
      ["1’234’567", "1234567"],
      ["1 234,50 kr", "1234.5"],
      ["1 234,50 zł", "1234.5"],
      ["USD -12.5", "-12.5"],
      ["12.5 %", "12.5"],
    ] as const) {
      expect(readNumberText(written), written).toBe(amount);
    }
  });

  it("reads an exponent beside either decimal mark, whatever the language", () => {
    for (const mark of [".", ",", undefined] as const) {
      expect(readNumberText("1,5E+03", mark)).toBe("1500");
      expect(readNumberText("1,234E+03", mark)).toBe("1234");
      expect(readNumberText("-1,23457E+11", mark)).toBe("-123457000000");
      expect(readNumberText("2,5e-3", mark)).toBe("0.0025");
      expect(readNumberText("1.5E+03", mark)).toBe("1500");
    }
    expect(isAmbiguousNumber("1,234E+03")).toBe(false);
    for (const text of ["1,5E", "1,E3", "1,2,3E3", "1,5E+03,2", "E+03"]) {
      expect(readNumberText(text, ","), text).toBeUndefined();
    }
  });

  it.each([
    ["(1,234.50)", "-1234.5"],
    ["( 5 )", "-5"],
    ["(0)", "0"],
    ["($1,234.50)", "-1234.5"],
    ["$(1,234.50)", "-1234.5"],
    ["(1 234,56 €)", "-1234.56"],
    ["(1 234,56) €", "-1234.56"],
    ["1 234,56-", "-1234.56"],
    ["1 234,56- €", "-1234.56"],
    ["1.234,56 -", "-1234.56"],
    ["12−", "-12"],
  ])("reads the loss accounts write %s as %s", (written, amount) => {
    expect(readNumberText(written)).toBe(amount);
  });

  it("takes no loss with a sign of its own, or half its brackets", () => {
    for (const text of [
      "(-5)",
      "-(5)",
      "-5-",
      "+5-",
      "(5-)",
      "(5",
      "5)",
      "()",
      "((5))",
      "(1) (2)",
      "€ -",
      "(one)",
    ]) {
      expect(readNumberText(text), text).toBeUndefined();
    }
  });

  it("takes no letters for a currency's that are not", () => {
    for (const text of [
      "REF 123",
      "GEL5",
      "5 kg",
      "usd 5",
      // Twelve euros fifty: neither 1250 nor sure to be 12.50.
      "12€50",
      "€5€",
      "$",
      "CHF",
      "1'23",
      "--5",
    ]) {
      expect(readNumberText(text), text).toBeUndefined();
    }
  });
});

describe("isAmbiguousNumber and isAmbiguousPoint", () => {
  it("tells a number that only its decimal mark settles", () => {
    expect(isAmbiguousNumber("1,234")).toBe(true);
    expect(isAmbiguousNumber("1,5")).toBe(false);
    expect(isAmbiguousNumber("1,2,3")).toBe(false);
    expect(isAmbiguousNumber("1.234")).toBe(false);
  });

  it("tells `1.234`, which a comma's language reads as a thousand and more", () => {
    expect(isAmbiguousPoint("1.234")).toBe(true);
    expect(isAmbiguousPoint("-1.234")).toBe(true);
    expect(isAmbiguousPoint("1.5")).toBe(false);
    expect(isAmbiguousPoint("1234")).toBe(false);
  });
});

describe("points that group thousands", () => {
  it("are read where there are two or more and the comma is the decimal mark", () => {
    expect(readNumberText("1.234.567", ",")).toBe("1234567");
    expect(readNumberText("-12.000.000 €", ",")).toBe("-12000000");
    expect(readNumberText("0.125", ",")).toBe("0.125");
    for (const text of ["1.23.456", "1234.567.890", "1.234.56"]) {
      expect(readNumberText(text, ","), text).toBeUndefined();
    }
    // Beside `1.234`, which is a little over one there, it says no number.
    for (const mark of [".", undefined] as const) {
      expect(readNumberText("1.234.567", mark)).toBeUndefined();
      expect(readNumberText("1.234", mark)).toBe("1.234");
    }
  });

  it("are read where there is one, as the field shows that number", () => {
    const yen = (value: string) => `${value.slice(0, -3)}.000 ¥`;
    expect(readNumberAsShown("12.000", yen)).toBe("12000");
    expect(readNumberAsShown("-12.000 ¥", yen)).toBe("-12000");
    expect(readNumberAsShown("(12.000)", yen)).toBe("-12000");
    expect(readNumberAsShown("12.345", yen)).toBeUndefined();
    expect(readNumberAsShown("12.000", (value) => value)).toBeUndefined();
    // One reading only: it is `readNumberText`'s.
    expect(readNumberAsShown("12.5", () => "12.5")).toBeUndefined();
  });
});

describe("hasPointDecimals", () => {
  it("is a number whose point can only be its decimal mark", () => {
    for (const text of ["2.5", "-0.25 €", "1234.567", "1.2345"]) {
      expect(hasPointDecimals(text), text).toBe(true);
    }
    for (const text of ["1.234", "1.234.567", "1.234,5", "12", "a.b", "v2.5"]) {
      expect(hasPointDecimals(text), text).toBe(false);
    }
  });
});

describe("readDayText", () => {
  it("reads a day with the spaces around and inside it", () => {
    expect(readDayText(" 2026-01-10 ")).toBe("2026-01-10");
    expect(readDayText("10  January 2026")).toBe("2026-01-10");
  });

  it.each([
    ["14 March 2026", "14 mars 2026", "14. März 2026", "14 de marzo de 2026"],
    ["March 14, 2026", "14 Mrz 2026", "14 mar. 2026", "14 de março de 2026"],
  ])("reads a month in each of five languages: %s, %s, %s, %s", (...days) => {
    for (const day of days) expect(readDayText(day), day).toBe("2026-03-14");
  });

  it("reads the first of a month as each language writes it, and no word for a month", () => {
    for (const day of [
      "1st May 2026",
      "1er mai 2026",
      "1. Mai 2026",
      "1.º de maio de 2026",
      "1º de mayo de 2026",
    ]) {
      expect(readDayText(day), day).toBe("2026-05-01");
    }
    for (const day of ["1 de 2026", "1. Montag 2026", "31 de abril de 2026"]) {
      expect(readDayText(day), day).toBeUndefined();
    }
  });

  it("gives every language the twelve months, long and short", () => {
    for (const tag of Object.values(INTL_LOCALE)) {
      for (const month of ["long", "short"] as const) {
        const write = new Intl.DateTimeFormat(tag, { month, timeZone: "UTC" });
        for (let at = 0; at < 12; at += 1) {
          const name = write.format(Date.UTC(2026, at, 15));
          expect(readDayText(`15 ${name} 2026`), `${tag} ${name}`).toBe(
            `2026-${String(at + 1).padStart(2, "0")}-15`,
          );
        }
      }
    }
  });

  it("takes the one reading a day in numbers has, and none of two", () => {
    expect(readDayText("13/04/2026")).toBe("2026-04-13");
    expect(readDayText("04/13/2026")).toBe("2026-04-13");
    expect(readDayText("04/04/2026")).toBe("2026-04-04");
    expect(readDayText("03/04/2026")).toBeUndefined();
    expect(readDayText("03/04/2026", "day-first")).toBe("2026-04-03");
    expect(readDayText("03/04/2026", "month-first")).toBe("2026-03-04");
  });

  it("tells a day in numbers that reads as two different days", () => {
    expect(isAmbiguousDate("03/04/2026 10:00")).toBe(true);
    expect(isAmbiguousDate(" 03/04/2026")).toBe(true);
    expect(isAmbiguousDate("13/04/2026")).toBe(false);
    expect(isAmbiguousDate("04/04/2026")).toBe(false);
  });
});

describe("a time a zone's clocks show twice", () => {
  const text = (at: string, zone: string) =>
    repeatedWallText(Date.parse(at), zone);

  it("is written with its offset the second time only", () => {
    const paris = "Europe/Paris";
    expect(text("2026-10-25T00:30:00Z", paris)).toBeUndefined();
    expect(text("2026-10-25T01:30:00Z", paris)).toBe("2026-10-25 02:30 +01:00");
    expect(text("2026-10-25T02:00:00Z", paris)).toBeUndefined();
    expect(text("2026-03-29T01:00:00Z", paris)).toBeUndefined();
    expect(text("2026-07-01T12:30:00Z", paris)).toBeUndefined();
    expect(text("2026-10-25T01:30:00Z", "UTC")).toBeUndefined();
    expect(text("2026-11-01T06:15:20.500Z", "America/New_York")).toBe(
      "2026-11-01 01:15:20.500 -05:00",
    );
    // Clocks that go back by half an hour.
    expect(text("2026-04-04T15:15:00Z", "Australia/Lord_Howe")).toBe(
      "2026-04-05 01:45 +10:30",
    );
  });

  it("is written in UTC where its offset counts seconds, or its year has five digits", () => {
    const shown = (at: string, zone: string) =>
      zonedWallText(Date.parse(at), zone);
    expect(shown("1950-05-05T12:30:00Z", "Europe/Paris")).toBe(
      "1950-05-05 13:30 +01:00",
    );
    expect(shown("1850-05-05T12:30:00Z", "Europe/Paris")).toBe(
      "1850-05-05T12:30:00.000Z",
    );
    expect(shown("9999-12-31T23:59:59Z", "Europe/Paris")).toBe(
      "9999-12-31T23:59:59.000Z",
    );
    expect(shown("9999-12-31T23:59:59Z", "America/New_York")).toBe(
      "9999-12-31 18:59:59 -05:00",
    );
  });

  it("comes back as the instant it was, every quarter of an hour around it", () => {
    for (const [timeZone, day] of [
      ["Europe/Paris", "2026-10-25"],
      ["Europe/Paris", "2026-03-29"],
      ["America/New_York", "2026-11-01"],
      ["Australia/Lord_Howe", "2026-04-05"],
    ] as const) {
      const start = Date.parse(`${day}T00:00:00Z`) - 86_400_000;
      for (let quarter = 0; quarter < 192; quarter += 1) {
        const at = start + quarter * 900_000;
        const written =
          repeatedWallText(at, timeZone) ??
          new Date(wallMillis(at, timeZone)).toISOString().slice(0, 19);
        const read = readInstantText(written, { timeZone });
        expect(Date.parse(read ?? ""), `${timeZone} ${written}`).toBe(at);
      }
    }
  });
});
