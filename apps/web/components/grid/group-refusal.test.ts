import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import type { HeldValue } from "../table/row-writes";
import { TableContext, type TableContextValue } from "../table/table-context";
import { useGroupRefusal } from "./group-refusal";

i18n.load("en", {});
i18n.activate("en");

const field = (name: string, fieldType: string, kind: string, more = {}) =>
  ({
    name,
    label: `The ${name}`,
    fieldType,
    kind,
    required: false,
    config: {},
    ...more,
  }) as unknown as CatalogColumn;

const ADA = "00000000-0000-4000-8000-000000000001";
const BO = "00000000-0000-4000-8000-000000000002";

const table = {
  columns: [
    field("title", "text", "text", { required: true }),
    field("stars", "rating", "number", { config: { ratingMax: 3 } }),
    field("status", "single_select", "select", {
      config: { options: [{ name: "Done" }] },
    }),
    field("owner", "user", "users"),
  ],
  people: { members: [{ id: ADA }] },
} as unknown as TableContextValue;

/** What is said of values that would put a row in a group. */
function saidOf(values: Record<string, HeldValue>): string {
  const Said = () => useGroupRefusal()(values) ?? "nothing";
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n },
      createElement(TableContext, { value: table }, createElement(Said)),
    ),
  );
}

describe("useGroupRefusal", () => {
  it("says nothing of values the server takes", () => {
    const held = { title: "Ash", stars: 3, status: "Done", owner: [ADA] };
    expect(saidOf(held)).toBe("nothing");
  });

  it("speaks of a person or an option for the fields that hold them", () => {
    const gone = /^Nothing goes there any more: its person has left/;
    expect(saidOf({ status: "Dropped" })).toMatch(gone);
    expect(saidOf({ owner: [BO] })).toMatch(gone);
  });

  it("names another field that no longer takes its value", () => {
    expect(saidOf({ stars: 5 })).toBe("Invalid value for The stars");
  });

  it("asks for a value where the field wants one", () => {
    expect(saidOf({ title: null })).toBe("A value is required");
  });
});
