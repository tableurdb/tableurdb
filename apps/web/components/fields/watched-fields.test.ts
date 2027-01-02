import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { UntoldNotice } from "./watched-fields";

i18n.load("en", {});
i18n.activate("en");

const field = (name: string, fieldType: string, config = {}) =>
  ({ name, label: `The ${name}`, fieldType, config }) as CatalogColumn;

const columns = [
  field("qty", "number"),
  field("made", "created_time"),
  field("city", "lookup"),
  field("total", "formula", { expr: { op: "col", name: "qty" } }),
];

const said = (...watched: string[]) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n },
      createElement(UntoldNotice, { columns, watched }),
    ),
  );

describe("UntoldNotice", () => {
  it("names what starts nothing, what never changes included", () => {
    expect(said("city", "made", "qty")).toContain(
      "It waits for a change of The made, The city, and",
    );
  });

  it("says nothing of what is told, or of a field that is gone", () => {
    expect(said("qty", "total", "gone")).toBe("");
  });
});
