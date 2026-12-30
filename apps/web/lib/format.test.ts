import { describe, expect, it } from "vitest";
import {
  formatAggregate,
  formatAgo,
  formatClock,
  formatDay,
  formatInstant,
  intlLocale,
  toWriteValue,
  formatElapsed,
  formatSpan,
  formatDays,
  sharesOf,
} from "./format";

const NOW = Date.parse("2026-03-17T12:00:00Z");

describe("formatAgo", () => {
  it("says how long ago, in the largest unit that fits", () => {
    expect(formatAgo("2026-03-17T11:59:50Z", "en", NOW)).toBe("now");
    expect(formatAgo("2026-03-17T11:40:00Z", "en", NOW)).toBe("20 minutes ago");
    expect(formatAgo("2026-03-17T10:00:00Z", "en", NOW)).toBe("2 hours ago");
    expect(formatAgo("2026-03-16T09:00:00Z", "en", NOW)).toBe("yesterday");
    expect(formatAgo("2026-03-17T10:00:00Z", "fr", NOW)).toBe(
      "il y a 2 heures",
    );
  });

  it("gives back what is not an instant", () => {
    expect(formatAgo("not a date", "en", NOW)).toBe("not a date");
  });
});

// An evening of November where the test runs, whatever its time zone.
const EVENING = new Date(2026, 10, 19, 20, 56, 18);

describe("an instant, written for a person", () => {
  it("puts the day first and counts 24 hours, in English and in French", () => {
    expect(formatInstant(EVENING, "en")).toBe("19/11/2026, 20:56:18");
    expect(formatInstant(EVENING, "fr")).toBe("19/11/2026 20:56:18");
    expect(formatDay(EVENING, "en")).toBe("19/11/2026");
    expect(formatClock(EVENING, "en")).toBe("20:56");
    expect(formatClock(EVENING, "fr")).toBe("20:56");
  });

  it("never follows a language the app does not speak into its habits", () => {
    // Month first and a clock of 12 hours, as `en-US` writes them, would
    // make the same instant read as another day.
    expect(intlLocale("en")).toBe("en-GB");
    expect(intlLocale("fr")).toBe("fr-FR");
    expect(intlLocale("de")).toBe("de-DE");
    expect(intlLocale("es")).toBe("es-ES");
    expect(intlLocale("pt")).toBe("pt-PT");
    expect(intlLocale("en-US")).toBe("en-GB");
    expect(intlLocale("xx")).toBe("en-GB");
    expect(formatDay(new Date(2026, 3, 3), "en-US")).toBe("03/04/2026");
    expect(formatDay(new Date(2026, 3, 3), "xx")).toBe("03/04/2026");
  });
});

describe("formatDays", () => {
  // The thin spaces some engines write around the dash.
  const of = (from?: string, until?: string, language = "en") =>
    formatDays({ from, until }, language).replace(/\s/g, " ");

  it("writes what two days share once, and one day alone", () => {
    expect(of("2026-11-01", "2026-11-30")).toMatch(/^1 ?– ?30 Nov 2026$/);
    expect(of("2026-11-01", "2026-11-30", "fr")).toMatch(
      /^1 ?– ?30 nov\. 2026$/,
    );
    expect(of("2026-12-28", "2027-01-03")).toMatch(
      /^28 Dec 2026 – 3 Jan 2027$/,
    );
    expect(of("2026-11-01", "2026-11-01")).toBe("1 Nov 2026");
  });

  it("leaves open the end that is not said", () => {
    expect(of(undefined, "2026-11-30")).toBe("… – 30 Nov 2026");
    expect(of("2026-11-01")).toBe("1 Nov 2026 – …");
    expect(of()).toBe("");
  });
});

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

describe("how long ago, at its edges", () => {
  const ago = (seconds: number) =>
    formatAgo(new Date(NOW - seconds * 1000).toISOString(), "en", NOW);

  it("moves to the next unit where it fits", () => {
    expect(ago(44)).toBe("now");
    expect(ago(45)).toBe("1 minute ago");
    expect(ago(3_599)).toBe("60 minutes ago");
    expect(ago(3_600)).toBe("1 hour ago");
    expect(ago(86_399)).toBe("24 hours ago");
    expect(ago(86_400)).toBe("yesterday");
    expect(ago(-7_200)).toBe("in 2 hours");
  });
});

describe("a value as it is written back", () => {
  it("gives files by their keys, lists as text, and nothing for an object", () => {
    expect(toWriteValue("text", undefined)).toBeNull();
    expect(toWriteValue("text", null)).toBeNull();
    expect(
      toWriteValue("attachment", [{ key: "k1", filename: "a.pdf" }, "k2"]),
    ).toEqual(["k1", "k2"]);
    expect(toWriteValue("multi_select", ["a", 2])).toEqual(["a", "2"]);
    expect(toWriteValue("text", "a")).toBe("a");
    expect(toWriteValue("number", 0)).toBe(0);
    expect(toWriteValue("checkbox", false)).toBe(false);
    expect(toWriteValue("json", { a: 1 })).toBeNull();
  });
});

describe("a length of time said whole", () => {
  it("takes the longest unit without a rest, in the reader's language", () => {
    expect(formatSpan(86_400_000, "en")).toBe("1 day");
    expect(formatSpan(43_200_000, "en")).toBe("12 hours");
    expect(formatSpan(90_000, "en")).toBe("90 seconds");
    expect(formatSpan(250, "en")).toBe("250 milliseconds");
    expect(formatSpan(1500, "en")).toBe("1,500 milliseconds");
    expect(formatSpan(0, "en")).toBe("0 milliseconds");
    expect(formatSpan(600_000, "fr").replace(/\s/gu, " ")).toBe("10 minutes");
    expect(formatSpan(259_200_000, "de").replace(/\s/gu, " ")).toBe("3 Tage");
  });
});

describe("how long something took", () => {
  const written = (ms: number, language = "en") =>
    formatElapsed(ms, language).replace(/\s/gu, " ");

  it("is said about, in the longest unit it fills", () => {
    expect(written(340)).toBe("340 ms");
    expect(written(1000)).toBe("1 sec");
    expect(written(3_449)).toBe("3.4 secs");
    expect(written(38_600)).toBe("39 secs");
    expect(written(90_000)).toBe("1.5 mins");
    expect(written(5 * 3_600_000 + 60_000)).toBe("5 hrs");
    expect(written(3 * 86_400_000)).toBe("3 days");
    expect(written(3_449, "fr")).toBe("3,4 s");
  });

  it("is never less than nothing", () => {
    expect(written(0)).toBe("0 ms");
    expect(written(-12)).toBe("0 ms");
    expect(written(0.4)).toBe("0 ms");
  });
});
