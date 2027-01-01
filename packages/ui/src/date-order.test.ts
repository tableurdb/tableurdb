import { describe, expect, it } from "vitest";
import { inOrder } from "./date-order";

/** A date as a language writes it, part by part. */
function written(locale: string, withTime = false) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  })
    .formatToParts(new Date("2027-02-01T10:30:00Z"))
    .map(({ type, value }) => ({ type, text: value }));
}
const text = (parts: ReadonlyArray<{ text: string }>) =>
  parts.map((part) => part.text).join("");

describe("inOrder", () => {
  it.each(["en-GB", "fr-FR", "de-DE", "es-ES", "pt-PT"])(
    "puts a date of %s in its field's order",
    (locale) => {
      expect(text(inOrder(written(locale), "year-first"))).toBe("2027-02-01");
      expect(text(inOrder(written(locale), "month-first"))).toBe("02/01/2027");
      const timed = written(locale, true);
      expect(text(inOrder(timed, "year-first"))).toBe(
        `2027-02-01${text(timed.slice(5))}`,
      );
    },
  );

  it("leaves the reader's own order, and what is not a day, a month and a year", () => {
    const german = written("de-DE");
    expect(inOrder(german, undefined)).toBe(german);
    const short = german.slice(0, 3);
    expect(inOrder(short, "year-first")).toBe(short);
    expect(inOrder([], "month-first")).toEqual([]);
  });
});
