import { coerceCellValue, formatNumber, readCellValue } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  editableNumber,
  readingGiven,
  readingIn,
  readingInCell,
  typedExample,
} from "./cell-reading";

const number = { fieldType: "number" as const, config: {} };
const day = { fieldType: "date" as const, config: {} };

describe("what the screens read a value with", () => {
  it("fixes the decimal mark by language, and puts the day first except in English", () => {
    expect(readingIn("fr")).toMatchObject({
      decimalMark: ",",
      dayOrder: "day-first",
    });
    expect(readingIn("en")).toMatchObject({ decimalMark: "." });
    expect(readingIn("en").dayOrder).toBeUndefined();
    for (const locale of ["de", "es", "pt"] as const) {
      expect(readingIn(locale), locale).toMatchObject({
        decimalMark: ",",
        dayOrder: "day-first",
      });
      expect(editableNumber("1.234", locale)).toBe("1,234");
    }
  });

  it("reads what a link gave with a decimal point, whatever the language", () => {
    expect(coerceCellValue(number, "1.234", readingIn("fr"))).toBeUndefined();
    expect(coerceCellValue(number, "1.234", readingGiven())).toBe("1.234");
    expect(coerceCellValue(day, "03/04/2026", readingGiven())).toBeUndefined();
  });

  it("opens a stored number so that it reads back the same", () => {
    const shown = editableNumber("1.234", "fr");
    expect(shown).toBe("1,234");
    expect(coerceCellValue(number, shown, readingIn("fr"))).toBe("1.234");
    expect(editableNumber("1.234", "en")).toBe("1.234");
  });
});

describe("a number as its field shows it", () => {
  const formats = [
    undefined,
    { precision: 0 },
    { precision: 2 },
    { style: "currency", currency: "EUR" },
    { style: "currency", currency: "JPY" },
    { style: "currency", currency: "XOF" },
    { style: "percent" },
    { thousands: false },
  ] as const;

  it("is taken back in each language", () => {
    for (const locale of ["en", "fr", "de", "es", "pt"] as const) {
      for (const format of formats) {
        const field = {
          fieldType: "number" as const,
          config: format ? { number: format } : {},
        };
        for (const value of ["1000", "-1000", "12", "999999", "1234567"]) {
          const shown = formatNumber(value, locale, format);
          expect(
            coerceCellValue(field, shown, readingInCell(locale)),
            `${shown} in ${locale}`,
          ).toBe(value);
        }
      }
    }
  });

  it("is refused where the field would show that number otherwise", () => {
    const read = (
      config: object,
      text: string,
      reading = readingInCell("de"),
    ) => readCellValue({ fieldType: "number", config }, text, reading);
    const refused = { refused: { code: "ambiguous_point" } };
    expect(read({}, "1.234")).toEqual({ value: "1234" });
    // Two decimals, or no separator, on the cells of the field.
    expect(read({ number: { precision: 2 } }, "1.234")).toEqual(refused);
    expect(read({ number: { thousands: false } }, "1.234")).toEqual(refused);
    // Nothing shows the field where it is typed.
    expect(read({}, "1.234", readingIn("de"))).toEqual(refused);
  });
});

describe("the example a refusal shows", () => {
  it("is a value its field reads, in each language", () => {
    for (const fieldType of [
      "number",
      "date",
      "datetime",
      "duration",
      "email",
      "url",
      "color",
    ] as const) {
      for (const locale of ["fr", "en"] as const) {
        const example = typedExample(fieldType, locale);
        expect(example, fieldType).toBeDefined();
        expect(
          coerceCellValue(
            { fieldType, config: {} },
            example,
            readingIn(locale),
          ),
          `${fieldType} in ${locale}`,
        ).toBeDefined();
      }
    }
    expect(typedExample("number", "fr")).toBe("1234,5");
  });

  it("is none for a value chosen rather than typed", () => {
    expect(typedExample("single_select", "en")).toBeUndefined();
    expect(typedExample("text", "fr")).toBeUndefined();
  });
});
