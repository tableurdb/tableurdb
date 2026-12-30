import { describe, expect, it } from "vitest";
import {
  formatAggregate,
  formatAggregateBeside,
  sharesOf,
} from "./aggregate-display";

describe("sharesOf", () => {
  it("knows a percentage by its measure, or by its field where it is kept", () => {
    const field = {
      kind: "number",
      config: { number: { style: "percent" } },
    } as const;
    expect(sharesOf("percent_filled", undefined)).toBe(true);
    expect(sharesOf("avg", field)).toBe(true);
    expect(sharesOf("last", field)).toBe(true);
    expect(sharesOf("count_filled", field)).toBe(false);
    expect(sharesOf("avg", { kind: "number", config: {} })).toBe(false);
  });
});

describe("formatAggregate", () => {
  /** Intl parts a number with narrow and no-break spaces: read as one kind. */
  const plain = (text: string) => text.replace(/\s/g, " ");
  const euros = {
    kind: "number",
    config: { number: { style: "currency", currency: "EUR", precision: 2 } },
  } as const;
  const bare = { kind: "number", config: {} } as const;

  it("writes a sum, a mean, or an extreme of a field as the field is written", () => {
    expect(plain(formatAggregate("1234.5", "sum", euros, "fr"))).toBe(
      "1 234,50 €",
    );
    expect(formatAggregate("1234.5", "max", euros, "en")).toBe("€1,234.50");
  });

  it("writes a count or a share of a field of euros as a number, not as euros", () => {
    expect(formatAggregate(42, "count_filled", euros, "en")).toBe("42");
    expect(formatAggregate("87.5", "percent_filled", euros, "en")).toBe(
      "87.5 %",
    );
  });

  it("holds a field with no precision to the decimals it is given", () => {
    expect(formatAggregate("12.3333333333", "avg", bare, "en", 2)).toBe(
      "12.33",
    );
    expect(formatAggregate("1234", "sum", bare, "en", 2)).toBe("1,234");
    // A precision the field sets is the field's own.
    expect(formatAggregate("12.3333", "avg", euros, "en", 0)).toBe("€12.33");
  });

  it("writes a total of durations as a duration, and a count of them as a number", () => {
    const spent = {
      kind: "number",
      fieldType: "duration",
      config: { durationFormat: "h:mm:ss" },
    } as const;
    expect(formatAggregate("12600", "sum", spent, "en")).toBe("3:30:00");
    expect(formatAggregate("62.5", "avg", spent, "en", 2)).toBe("0:01:03");
    expect(formatAggregate(6, "count_filled", spent, "en")).toBe("6");
    // Those a lookup or a rollup brings, in their own field's format.
    const brought = { kind: "number", config: {}, duration: "h:mm" } as const;
    expect(formatAggregate("12600", "max", brought, "en")).toBe("3:30");
  });

  it("writes the numbers a lookup or a rollup brings in its target's format", () => {
    const brought = {
      kind: "number",
      config: {},
      numberFormat: { style: "currency", currency: "EUR" },
    } as const;
    expect(formatAggregate("1234.5", "sum", brought, "en")).toBe("€1,234.50");
    expect(formatAggregate(3, "count_filled", brought, "en")).toBe("3");
    // Its own format, where it has one, is the one it shows.
    const own = { ...brought, config: { number: { precision: 0 } } } as const;
    expect(formatAggregate("1234.5", "sum", own, "en")).toBe("1,235");
  });

  it("writes a number without its field, and a dash for no value", () => {
    expect(formatAggregate("1234.5", "sum", undefined, "en")).toBe("1,234.5");
    expect(formatAggregate(null, "sum", euros, "en")).toBe("—");
  });

  it("writes the earliest and the latest as dates", () => {
    const day = { kind: "date", config: {} } as const;
    expect(formatAggregate("2026-04-03", "earliest", day, "en")).toMatch(
      /^03\/04\/2026$/,
    );
    // An instant's with its time, where the reader is.
    const instant = { kind: "datetime", config: {} } as const;
    expect(
      formatAggregate("2026-04-03T12:05:00Z", "latest", instant, "en"),
    ).toMatch(/^0[34]\/04\/2026, \d\d:\d5$/);
    // A text that is no number is written as it is.
    expect(formatAggregate("Alpha", "sum", bare, "en")).toBe("Alpha");
  });

  it("writes a span of days to a tenth, and a count whole", () => {
    const day = { kind: "date", config: {} } as const;
    expect(formatAggregate("3.24", "date_range_days", day, "en")).toBe("3.2");
    expect(formatAggregate("3.7", "count_unique", day, "en")).toBe("4");
  });
});

describe("formatAggregateBeside", () => {
  const plain = (text: string) => text.replace(/\s/g, " ");
  const bare = { kind: "number", config: {} } as const;
  const euros = {
    kind: "number",
    config: { number: { style: "currency", currency: "EUR", precision: 2 } },
  } as const;
  const spent = {
    kind: "number",
    fieldType: "duration",
    config: { durationFormat: "h:mm" },
  } as const;

  it("writes a figure as its field is, where it does not read as the value", () => {
    expect(formatAggregateBeside("8.1234", "10", "sum", bare, "en", 2)).toBe(
      "8.12",
    );
    // The same one, however it is written, is that value.
    expect(formatAggregateBeside("10.00", "10", "sum", bare, "en", 2)).toBe(
      "10",
    );
    const fixed = {
      kind: "number",
      config: { number: { precision: 2 } },
    } as const;
    expect(formatAggregateBeside("10", "10.0", "sum", fixed, "en")).toBe(
      "10.00",
    );
    expect(formatAggregateBeside("", "10", "avg", bare, "en", 2)).toBe("");
  });

  it("writes all the decimals of one that would read as the value it is not", () => {
    expect(formatAggregateBeside("9.999", "10", "sum", bare, "en", 2)).toBe(
      "9.999",
    );
    expect(formatAggregateBeside("9.999", "10", "sum", euros, "en")).toBe(
      "€9.999",
    );
    expect(
      plain(formatAggregateBeside("49.99", "50", "percent_filled", bare, "fr")),
    ).toBe("49,99 %");
    expect(
      formatAggregateBeside("2.96", "3", "date_range_days", bare, "en"),
    ).toBe("2.96");
    expect(formatAggregateBeside("3601", "3600", "sum", spent, "en")).toBe(
      "1:00:01",
    );
  });
});
