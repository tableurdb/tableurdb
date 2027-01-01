import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activateLocale } from "../../lib/i18n";
import { TableContext, type TableContextValue } from "../table/table-context";
import { ColumnPicker, ViewSetupPrompt } from "./view-common";

i18n.load("en", {});
i18n.activate("en");

function render(node: ReactNode) {
  return renderToStaticMarkup(createElement(I18nProvider, { i18n }, node));
}

describe("ViewSetupPrompt", () => {
  it("shows the reason and a way to add a field when the person may", () => {
    const html = render(
      createElement(ViewSetupPrompt, {
        title: "Add a date field to show the timeline.",
        onAddField: () => undefined,
      }),
    );
    expect(html).toContain("Add a date field to show the timeline.");
    expect(html).toContain("Add a field");
  });

  it("shows the reason alone when the schema cannot change", () => {
    const html = render(
      createElement(ViewSetupPrompt, {
        title: "Add a date field to show the timeline.",
      }),
    );
    expect(html).toContain("Add a date field to show the timeline.");
    expect(html).not.toContain("Add a field");
  });
});

describe("ColumnPicker", () => {
  const table = { table: { columns: [] } } as unknown as TableContextValue;
  afterEach(async () => {
    await activateLocale("en");
    vi.unstubAllGlobals();
  });

  it.each([
    ["en", "None"],
    ["fr", "Aucun"],
    ["de", "Keines"],
  ] as const)("says in %s that no field is chosen", async (locale, none) => {
    vi.stubGlobal("document", { documentElement: {} });
    await activateLocale(locale);
    const picker = createElement(ColumnPicker, {
      label: "Lanes by",
      columns: [],
      value: undefined,
      allowNone: true,
      onChange: () => undefined,
    });
    expect(
      render(createElement(TableContext, { value: table }, picker)),
    ).toMatch(new RegExp(`<option[^>]*>${none}</option>`));
  });
});
