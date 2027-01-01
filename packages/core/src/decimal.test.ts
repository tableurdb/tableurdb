import { describe, expect, it } from "vitest";
import {
  canonicalScientific,
  compareDecimals,
  decimalSeries,
  decimalToNumber,
  isDecimalString,
  numberToDecimal,
  textPastFloat,
  toDecimalString,
} from "./decimal";

describe("exact decimals", () => {
  it("keeps every digit a float would lose", () => {
    expect(toDecimalString("9007199254740993")).toBe("9007199254740993");
    expect(toDecimalString("123456789012345.6789")).toBe(
      "123456789012345.6789",
    );
    expect(toDecimalString("0.1000000000000000055511151231257827")).toBe(
      "0.1000000000000000055511151231257827",
    );
  });

  it("writes one canonical form", () => {
    expect(toDecimalString("-0012.300")).toBe("-12.3");
    expect(toDecimalString("+5")).toBe("5");
    expect(toDecimalString("-0.0")).toBe("0");
    expect(toDecimalString(".5")).toBe("0.5");
    expect(toDecimalString("7.")).toBe("7");
  });

  it("expands scientific notation digit by digit", () => {
    expect(toDecimalString("1.5e3")).toBe("1500");
    expect(toDecimalString("1.5E-3")).toBe("0.0015");
    expect(toDecimalString("-2e0")).toBe("-2");
    expect(numberToDecimal(1e21)).toBe("1000000000000000000000");
    expect(numberToDecimal(Number.NaN)).toBeUndefined();
  });

  it("gives the text of what a float would round, and of nothing else", () => {
    expect(textPastFloat("12345678901234567.890")).toBe("12345678901234567.89");
    expect(textPastFloat("-0.1234567890123456789")).toBe(
      "-0.1234567890123456789",
    );
    for (const said of ["12.50", "0.1", "1e21", "-3", "x", "", 12.5, null]) {
      expect(textPastFloat(said)).toBeUndefined();
    }
  });

  it("refuses what is not a number", () => {
    for (const text of ["", "abc", "1,5", "1.2.3", "--1", "e5", "."]) {
      expect(toDecimalString(text)).toBeUndefined();
    }
    expect(toDecimalString("1".repeat(61))).toBeUndefined();
    expect(isDecimalString("1.5")).toBe(true);
    expect(isDecimalString("1e3")).toBe(false);
    expect(isDecimalString(1.5)).toBe(false);
  });

  it("turns a decimal into a float only on request", () => {
    expect(decimalToNumber("12.5")).toBe(12.5);
    expect(decimalToNumber(3)).toBe(3);
    expect(decimalToNumber("x")).toBeUndefined();
    expect(decimalToNumber(null)).toBeUndefined();
  });
});

describe("exact series", () => {
  it("extends a series without float drift", () => {
    expect(decimalSeries("0.1", "0.2", 3)).toEqual(["0.3", "0.4", "0.5"]);
    expect(decimalSeries("1", "3", 3)).toEqual(["5", "7", "9"]);
    expect(decimalSeries("10", "7.5", 2)).toEqual(["5", "2.5"]);
    expect(decimalSeries("-1", "-2", 2)).toEqual(["-3", "-4"]);
    expect(decimalSeries("9007199254740991", "9007199254740992", 1)).toEqual([
      "9007199254740993",
    ]);
  });
});

describe("canonicalScientific", () => {
  it("writes an exponent out as the canonical decimal", () => {
    expect(canonicalScientific("1e5")).toEqual({ value: "100000" });
    expect(canonicalScientific("1.5e3")).toEqual({ value: "1500" });
    expect(canonicalScientific("-2E-3")).toEqual({ value: "-0.002" });
  });

  it("says a value past the limit apart from one that is no number", () => {
    expect(canonicalScientific("1e300")).toEqual({ tooLong: true });
    expect(canonicalScientific("1e")).toBeUndefined();
    expect(canonicalScientific("e5")).toBeUndefined();
    expect(canonicalScientific("12")).toBeUndefined();
    expect(canonicalScientific("abc")).toBeUndefined();
  });
});

describe("compareDecimals", () => {
  it("orders decimals exactly, whatever their scale or sign", () => {
    expect(compareDecimals("0.1", "0.10")).toBe(0);
    expect(compareDecimals("-1", "0")).toBe(-1);
    expect(
      compareDecimals("12345678901234567890.5", "12345678901234567890.49"),
    ).toBe(1);
    expect(compareDecimals("-0.001", "-0.0001")).toBe(-1);
  });

  it("tells apart what a float would take for one number", () => {
    expect(compareDecimals("9007199254740993", "9007199254740992")).toBe(1);
  });
});

describe("an exact decimal, at its edges", () => {
  it("takes a canonical text of 60 digits and its sign, nothing longer, nothing else", () => {
    expect(isDecimalString(`-${"9".repeat(60)}`)).toBe(true);
    expect(isDecimalString(`-${"9".repeat(30)}.${"9".repeat(30)}`)).toBe(true);
    expect(isDecimalString(`-${"9".repeat(30)}.${"9".repeat(31)}`)).toBe(false);
    // The room a sign and a point take is not room for two more digits.
    expect(isDecimalString("9".repeat(61))).toBe(false);
    expect(isDecimalString("9".repeat(62))).toBe(false);
    expect(isDecimalString(`-${"9".repeat(61)}`)).toBe(false);
    expect(isDecimalString(`${"9".repeat(30)}.${"9".repeat(31)}`)).toBe(false);
    expect(isDecimalString(5)).toBe(false);
    expect(isDecimalString(["1"])).toBe(false);
  });

  it("counts 60 digits whatever its sign and point, and refuses the 61st", () => {
    expect(toDecimalString("1".repeat(60))).toBe("1".repeat(60));
    expect(toDecimalString("1".repeat(61))).toBeUndefined();
    expect(toDecimalString(`-${"1".repeat(60)}`)).toBe(`-${"1".repeat(60)}`);
    expect(toDecimalString(`${"1".repeat(30)}.${"1".repeat(30)}`)).toBe(
      `${"1".repeat(30)}.${"1".repeat(30)}`,
    );
  });

  it("expands an exponent whatever the digits around the point", () => {
    expect(toDecimalString("12e1")).toBe("120");
    expect(toDecimalString("1.25e1")).toBe("12.5");
    expect(toDecimalString(".5e1")).toBe("5");
    expect(toDecimalString("5.e1")).toBe("50");
    expect(toDecimalString("-1.5E-2")).toBe("-0.015");
    for (const text of ["1e5x", "x1e5", "e5", ".e5", "1e12345"]) {
      expect(toDecimalString(text), text).toBeUndefined();
    }
    expect(canonicalScientific(" 1e3 ")).toEqual({ value: "1000" });
  });

  it("reads no float from a blank text", () => {
    expect(decimalToNumber("  ")).toBeUndefined();
    expect(decimalToNumber(" 2.5 ")).toBe(2.5);
  });

  it("continues a series below zero and under one", () => {
    expect(decimalSeries("0.2", "0.1", 2)).toEqual(["0", "-0.1"]);
    expect(decimalSeries("0.01", "0.02", 2)).toEqual(["0.03", "0.04"]);
    expect(decimalSeries("-0.001", "-0.002", 1)).toEqual(["-0.003"]);
  });
});
