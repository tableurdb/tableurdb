import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RowsFound } from "./rows-found";

i18n.load("en", {});
i18n.activate("en");

const said = (found: Parameters<typeof RowsFound>[0]) =>
  /^<span role="status"[^>]*>(.*)<\/span>$/u.exec(
    renderToStaticMarkup(
      createElement(I18nProvider, { i18n }, createElement(RowsFound, found)),
    ),
  )?.[1];

describe("how many rows a search finds", () => {
  it("says their number, or that there is none", () => {
    expect(said({ total: 3, searched: true })).toBe("3 rows");
    expect(said({ total: 1, searched: true })).toBe("1 row");
    expect(said({ total: 0, searched: true })).toBe(
      "No row matches this search.",
    );
  });

  it("blames no search for a view that has no row", () => {
    expect(said({ total: 0, searched: false })).toBe("0 rows");
  });

  it("does not give an estimate for a count", () => {
    expect(said({ total: 12_000, estimated: true, searched: true })).toMatch(
      /^≈ 12.?000 rows$/u,
    );
  });

  it("is there, and silent, until the rows are read", () => {
    expect(said({ total: undefined, searched: true })).toBe("");
  });
});
