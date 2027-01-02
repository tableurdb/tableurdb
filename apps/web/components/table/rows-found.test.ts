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
    expect(said({ total: 3, within: "all", searched: true })).toBe("3 rows");
    expect(said({ total: 1, within: "all", searched: true })).toBe("1 row");
    expect(said({ total: 0, within: "all", searched: true })).toBe(
      "No row matches this search.",
    );
  });

  it("says which rows were looked among, when the view does not read them all", () => {
    const found = { searched: true } as const;
    expect(said({ ...found, total: 0, within: "period" })).toBe(
      "No row of this period matches this search.",
    );
    expect(said({ ...found, total: 1, within: "period" })).toBe(
      "1 row in this period",
    );
    expect(said({ ...found, total: 0, within: "places" })).toBe(
      "No row with a place matches this search.",
    );
    expect(
      said({ ...found, total: 12, estimated: true, within: "places" }),
    ).toBe("≈ 12 rows with a place");
  });

  it("blames no search for a view that has no row", () => {
    expect(said({ total: 0, within: "all", searched: false })).toBe("0 rows");
  });

  it("does not give an estimate for a count", () => {
    expect(
      said({ total: 12_000, estimated: true, within: "all", searched: true }),
    ).toMatch(/^≈ 12.?000 rows$/u);
  });

  it("is there, and silent, until the rows are read", () => {
    expect(said({ total: undefined, within: "all", searched: true })).toBe("");
  });
});
