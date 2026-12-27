import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { type LinkRow, RowFields } from "./link-rows";

i18n.load("en", {});
i18n.activate("en");

describe("the fields of a row a link shows", () => {
  const notes = {
    name: "notes",
    label: "Notes",
    fieldType: "long_text",
    kind: "text",
    config: {},
  } as unknown as CatalogColumn;
  const row = {
    id: "r1",
    notes: "A long note. ".repeat(200),
  } as unknown as LinkRow;
  const drawn = (place: { whole?: boolean }) =>
    renderToStaticMarkup(
      createElement(
        I18nProvider,
        { i18n },
        createElement(RowFields, { row, columns: [notes], ...place }),
      ),
    );

  it("are cut on a card, and whole once the row is opened", () => {
    expect(drawn({})).toContain("line-clamp-3");
    expect(drawn({ whole: true })).not.toMatch(/line-clamp|truncate/);
  });
});
