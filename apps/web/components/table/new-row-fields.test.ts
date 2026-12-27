import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { answersHolding, newRowFields } from "./new-row-fields";

function column(name: string, more: Record<string, unknown>): CatalogColumn {
  return {
    name,
    label: name,
    fieldType: "text",
    insertable: true,
    error: null,
    ...more,
  } as unknown as CatalogColumn;
}

const must = column("must", {});
const person = column("who", { fieldType: "user" });
const file = column("doc", { fieldType: "attachment" });
const link = column("lnk", {
  fieldType: "relation_one_to_many",
  relation: { kind: "one_to_many", direction: "forward" },
});
const back = column("back", {
  fieldType: "relation_one_to_many",
  relation: { kind: "one_to_many", direction: "backward" },
});
const total = column("total", { fieldType: "formula" });

describe("newRowFields", () => {
  it("offers a client's table the key its new row holds", () => {
    expect(
      newRowFields([must, link, back, total], true).map((item) => item.name),
    ).toEqual(["must", "lnk"]);
  });

  it("offers a table of TableurDB's own no link: one is set on a row that exists", () => {
    expect(
      newRowFields([must, link, back, total], false).map((item) => item.name),
    ).toEqual(["must"]);
  });

  it("offers a person and a file, which a field may require", () => {
    expect(
      newRowFields([must, person, file, total], false).map((item) => item.name),
    ).toEqual(["must", "who", "doc"]);
  });
});

describe("answersHolding", () => {
  const columns = [
    column("title", {}),
    column("effort", { fieldType: "number" }),
    column("spent", { fieldType: "duration" }),
    column("done", { fieldType: "boolean" }),
    person,
  ];

  it("writes what is typed in the reader's language, and keeps the rest", () => {
    expect(
      answersHolding(
        columns,
        { title: "New", effort: 1234.5, spent: 5400, done: false, who: ["a"] },
        "fr",
      ),
    ).toEqual({
      title: "New",
      effort: "1234,5",
      spent: "1:30",
      done: false,
      who: ["a"],
    });
  });

  it("answers a link to one row by the row a card's column is of", () => {
    expect(
      answersHolding([link], { lnk: [{ id: "a1", label: "Acme" }] }, "en"),
    ).toEqual({ lnk: "a1" });
  });

  it("leaves out an empty value and a field that is not there", () => {
    expect(
      answersHolding(columns, { title: null, gone: "x", constructor: 1 }, "en"),
    ).toEqual({});
  });
});
