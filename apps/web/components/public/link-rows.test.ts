import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  fieldsUnderName,
  type LinkRow,
  RowFields,
  useRowNames,
} from "./link-rows";

i18n.load("en", {});
i18n.activate("en");

describe("a row's name on a link's page", () => {
  const column = (name: string, fieldType: string, isPrimary = false) =>
    ({
      name,
      label: name,
      fieldType,
      kind: fieldType === "number" ? "number" : "text",
      config: {},
      isPrimary,
    }) as unknown as CatalogColumn;
  const columns = [column("title", "text", true), column("cost", "number")];
  const named = (row: Record<string, unknown>, titleColumn?: string) => {
    const Name = () =>
      useRowNames(columns, titleColumn).title({
        id: "r1",
        tableurdb_seq: 8,
        ...row,
      });
    return renderToStaticMarkup(
      createElement(I18nProvider, { i18n }, createElement(Name)),
    );
  };

  it("is its title field's value, a zero too", () => {
    expect(named({ title: "Ash", cost: 0 })).toBe("Ash");
    expect(named({ title: "Ash", cost: 0 }, "cost")).toBe("0");
  });

  it("is its number when that field holds nothing", () => {
    expect(named({ title: null, cost: 0 })).toBe("#8");
    expect(named({ title: "", cost: 0 })).toBe("#8");
    expect(named({ title: "Ash" }, "cost")).toBe("#8");
  });

  it("is not said again under it, unless it opens something", () => {
    const [title, cost] = columns;
    expect(fieldsUnderName(columns, title)).toEqual([cost]);
    const site = column("site", "url");
    expect(fieldsUnderName([site, ...columns], site)).toEqual([
      site,
      ...columns,
    ]);
  });
});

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
