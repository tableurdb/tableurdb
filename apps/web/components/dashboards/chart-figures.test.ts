import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { figureWords, sameScale } from "./chart-figures";

const field = (
  config: CatalogColumn["config"],
  fieldType = "number",
): CatalogColumn =>
  ({ kind: "number", fieldType, config }) as unknown as CatalogColumn;

const euros = field({ number: { style: "currency", currency: "EUR" } });
const dollars = field({ number: { style: "currency", currency: "USD" } });
const share = field({ number: { style: "percent" } });
const plain = field({});
const spent = field({ durationFormat: "h:mm" }, "duration");

describe("how a chart's figure is written", () => {
  it("writes a sum as its field, and a count as a number", () => {
    expect(figureWords("sum", euros, "en").format(1234.5)).toBe("€1,234.50");
    expect(figureWords("count_filled", euros, "en").format(12)).toBe("12");
    expect(figureWords("sum", spent, "en").format(5400)).toBe("1:30");
    expect(figureWords("percent_filled", euros, "en").format(40)).toBe("40 %");
    expect(figureWords("sum", euros, "en").format(null)).toBe("—");
    expect(figureWords("sum", spent, "en").format(null)).toBe("—");
  });

  it("writes whole what a number is too short for, from its text", () => {
    const words = figureWords("sum", euros, "en");
    expect(words.format("12345678901234567.9")).toBe(
      "€12,345,678,901,234,567.90",
    );
    expect(figureWords("sum", spent, "en").format("5400")).toBe("1:30");
  });

  it("writes shares of a whole as percentages, whatever they are of", () => {
    const words = figureWords("sum", euros, "en", true);
    expect(words.format(62.5)).toBe("62.5 %");
    expect(words.durations).toBe(false);
    expect(figureWords("sum", spent, "en", true).durations).toBe(false);
  });
});

describe("whether two figures share a scale", () => {
  const unit = (fn: string, column?: CatalogColumn) =>
    figureWords(fn, column, "en");

  it("does for one currency, durations, percentages, and rows counted", () => {
    expect(sameScale(unit("sum", euros), unit("avg", euros))).toBe(true);
    expect(sameScale(unit("sum", spent), unit("max", spent))).toBe(true);
    expect(sameScale(unit("avg", share), unit("percent_filled"))).toBe(true);
    expect(sameScale(unit("count_all"), unit("count_filled", plain))).toBe(
      true,
    );
  });

  it("does not for two units, nor for a number that says none", () => {
    expect(sameScale(unit("sum", euros), unit("sum", dollars))).toBe(false);
    expect(sameScale(unit("sum", euros), unit("avg", share))).toBe(false);
    expect(sameScale(unit("sum", euros), unit("count_all"))).toBe(false);
    expect(sameScale(unit("sum", plain), unit("avg", plain))).toBe(false);
  });
});
