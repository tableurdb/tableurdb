import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { TableContext, type TableContextValue } from "../table/table-context";
import { RowSays } from "./row-says";

i18n.load("en", {});
i18n.activate("en");

const field = (name: string, fieldType: string, kind: string, more = {}) =>
  ({
    name,
    label: `The ${name}`,
    fieldType,
    kind,
    config: {},
    ...more,
  }) as unknown as CatalogColumn;

const table = {
  locale: "en",
  people: new Map(),
  states: [{ key: "in_review", label: "Being read" }],
} as unknown as TableContextValue;

/** The lines a row says under its name, on its table's page. */
function toldOf(values: Record<string, unknown>, columns: CatalogColumn[]) {
  const says = {
    row: { id: "r1", ...values } as unknown as RowItem,
    name: "Review",
    columns,
    people: table.people,
  };
  const page = renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n },
      createElement(
        TableContext,
        { value: table },
        createElement(RowSays, says),
      ),
    ),
  );
  return [...page.matchAll(/<div class="line-clamp-3">([^<]*)</g)].map(
    ([, line]) => line,
  );
}

describe("what a row says where it is pointed at", () => {
  it("says a box by yes or no, one not ticked too", () => {
    const columns = [
      field("done", "boolean", "boolean"),
      field("paid", "boolean", "boolean"),
    ];
    expect(toldOf({ done: false, paid: true }, columns)).toEqual([
      "The done: No",
      "The paid: Yes",
    ]);
  });

  it("says a state by its word: the field's own, else the table's, else a shipped one's", () => {
    const own = [{ key: "in_review", label: "Under review" }];
    const state = (more = {}) => [field("state", "row_state", "text", more)];
    expect(toldOf({ state: "in_review" }, state({ states: own }))).toEqual([
      "The state: Under review",
    ]);
    expect(toldOf({ state: "in_review" }, state())).toEqual([
      "The state: Being read",
    ]);
    expect(toldOf({ state: "submitted" }, state())).toEqual([
      "The state: Submitted",
    ]);
  });

  it("says any other field as its cell writes it, and leaves out an empty one", () => {
    const columns = [
      field("town", "text", "text"),
      field("room", "text", "text"),
    ];
    expect(toldOf({ town: "Oslo", room: "" }, columns)).toEqual([
      "The town: Oslo",
    ]);
  });
});
