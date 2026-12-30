import type { ColumnConfig, Locale } from "@tableurdb/core";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { charactersTyped, useAnswerLimit } from "./answer-limit";

afterEach(() => i18n.activate("en"));

/** What a form says under a field of this type, in a language. */
function said(
  fieldType: string,
  config: ColumnConfig,
  locale: Locale = "en",
): string | undefined {
  i18n.loadAndActivate({ locale, messages: {} });
  let text: string | undefined;
  const Reader = () => {
    text = useAnswerLimit()({ fieldType, config });
    return null;
  };
  renderToStaticMarkup(
    createElement(I18nProvider, { i18n }, createElement(Reader)),
  );
  return text;
}

describe("what an answer must keep to", () => {
  it("is said of a text's length and of how it is written", () => {
    expect(said("text", { maxLength: 20 })).toBe("20 characters at most");
    expect(said("text", { maxLength: 1 })).toBe("1 character at most");
    // The pattern says how long it is.
    expect(said("text", { maxLength: 20, mask: "AA-###" })).toBe(
      "Written like AB-123",
    );
  });

  it("is said of a number's bounds, as its reader writes one", () => {
    expect(said("number", { min: "0", max: "120" })).toBe("From 0 to 120");
    expect(said("number", { min: "-1.5" })).toBe("-1.5 or more");
    expect(said("number", { max: "99.5" }, "fr")).toBe("99,5 or less");
  });

  it("is said of a day's, in words that read one way", () => {
    expect(said("date", { min: "2027-01-02", max: "2027-03-04" })).toBe(
      "Between 2 January 2027 and 4 March 2027",
    );
    expect(said("date", { min: "2027-01-02" })).toBe("2 January 2027 or later");
    expect(said("datetime", { max: "2027-01-02T12:00:00Z" })).toMatch(
      /^2 January 2027.+ or earlier$/,
    );
  });

  it("is nothing for a field with no limit of its own", () => {
    for (const type of ["text", "number", "date", "email", "single_select"]) {
      expect(said(type, {})).toBeUndefined();
    }
    expect(said("rating", { ratingMax: 5 })).toBeUndefined();
  });
});

describe("charactersTyped", () => {
  const text = { fieldType: "text", config: { maxLength: 3 } };

  it("counts characters as the server does, past the limit too", () => {
    expect(charactersTyped(text, "ab")).toEqual({ typed: 2, most: 3 });
    expect(charactersTyped(text, "👍👍👍👍")).toEqual({ typed: 4, most: 3 });
  });

  it("counts none for what is empty, unlimited, or written to a pattern", () => {
    expect(charactersTyped(text, "")).toBeUndefined();
    expect(charactersTyped(text, undefined)).toBeUndefined();
    expect(
      charactersTyped({ fieldType: "text", config: {} }, "ab"),
    ).toBeUndefined();
    expect(
      charactersTyped(
        { fieldType: "text", config: { maxLength: 3, mask: "###" } },
        "12",
      ),
    ).toBeUndefined();
  });
});
