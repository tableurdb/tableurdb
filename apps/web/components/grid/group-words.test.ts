import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { TableContext, type TableContextValue } from "../table/table-context";
import { useGroupWords } from "./group-words";

i18n.load("en", {});
i18n.activate("en");

const field = (name: string, fieldType: string, kind: string, more = {}) =>
  ({
    name,
    label: `The ${name}`,
    fieldType,
    kind,
    config: {},
    holds: null,
    duration: null,
    numberFormat: null,
    dateFormat: null,
    elem: null,
    ...more,
  }) as unknown as CatalogColumn;

const columns = [
  field("town", "text", "text"),
  field("paid", "boolean", "boolean"),
  field("due", "date", "date"),
  field("sent", "datetime", "datetime"),
  field("cost", "number", "number"),
  field("spent", "duration", "number"),
  field("who", "user", "users", { holds: "people" }),
  field("state", "row_state", "text", {
    states: [{ key: "draft", label: "Being written" }],
  }),
  field("client", "relation_one_to_many", "links"),
];

const table = {
  locale: "en",
  people: new Map([["u1", { id: "u1", displayName: "Ada Lovelace" }]]),
} as unknown as TableContextValue;

/** What a group's header says, and what it says with its field beside it. */
function saidOf(column: string, value: unknown): string[] {
  const label = typeof value === "string" ? value : "";
  return (["title", "words"] as const).map((way) => {
    const Header = () => useGroupWords(columns)[way]({ column, value, label });
    return renderToStaticMarkup(
      createElement(
        I18nProvider,
        { i18n },
        createElement(TableContext, { value: table }, createElement(Header)),
      ),
    );
  });
}

describe("a group's header", () => {
  it.each([
    ["town", "Oslo", "Oslo"],
    ["cost", "1234.5", "1,234.5"],
    ["spent", 5400, "1:30"],
    ["who", ["u1"], "Ada Lovelace"],
    ["state", "draft", "Being written"],
  ])("says the value of %s as its cells do", (column, value, said) => {
    expect(saidOf(column, value)).toEqual([said, said]);
  });

  it("names a linked row, and one that has no name as its cells do", () => {
    const named = [{ id: "a1", label: "Martin" }];
    expect(saidOf("client", named)).toEqual(["Martin", "Martin"]);
    expect(saidOf("client", [{ id: "a2", label: "" }])).toEqual(["—", "—"]);
    expect(saidOf("client", [])).toEqual(["No value", "No value"]);
  });

  it("writes a day as a date, and the day of an instant without a time", () => {
    const [due] = saidOf("due", "2027-01-31");
    expect(due).toMatch(/31.*2027/);
    expect(due).not.toBe("2027-01-31");
    expect(saidOf("sent", "2027-01-31")).toEqual([due, due]);
  });

  it("names the field of a box, whose yes or no says nothing alone", () => {
    expect(saidOf("paid", false)).toEqual(["The paid: No", "No"]);
    expect(saidOf("paid", true)).toEqual(["The paid: Yes", "Yes"]);
  });

  it("names the rows that hold nothing, and a field that is gone by its text", () => {
    for (const [column, value] of [
      ["town", null],
      ["who", []],
      ["due", null],
    ] as const) {
      expect(saidOf(column, value)[0]).toBe("No value");
    }
    expect(saidOf("gone", "Oslo")).toEqual(["Oslo", "Oslo"]);
  });
});
