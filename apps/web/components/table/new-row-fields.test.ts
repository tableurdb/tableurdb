import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  answersHolding,
  filledRow,
  newRowDefaults,
  newRowFields,
} from "./new-row-fields";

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

describe("newRowDefaults", () => {
  const maker = {
    me: "0b0f8f0e-3a55-4c1e-9f0a-7f4c1a2b3c4d",
    timeZone: "Asia/Tokyo",
    now: new Date("2026-12-27T22:30:00.000Z"),
  };
  const given = (name: string, fieldType: string, defaultValue?: unknown) =>
    column(name, {
      fieldType,
      config: defaultValue === undefined ? {} : { defaultValue },
    });

  it("shows what the row will take, and says which field waits for its moment", () => {
    const { shown, later } = newRowDefaults(
      [
        given("note", "text", "n/a"),
        given("ready", "boolean", true),
        given("due", "date", "today"),
        given("at", "datetime", "now"),
        given("lead", "user", "me"),
        given("plain", "date"),
      ],
      maker,
    );
    expect(shown).toEqual({
      note: "n/a",
      ready: true,
      due: "2026-12-28",
      lead: [maker.me],
    });
    expect([...later]).toEqual(["at"]);
  });

  it("names nobody the base does not know", () => {
    expect(
      newRowDefaults([given("lead", "user", "me")], { ...maker, me: null })
        .shown,
    ).toEqual({});
  });
});

describe("filledRow", () => {
  const asked = [{ column: { name: "must" } }, { column: { name: "status" } }];
  const kept = () => false;

  it("keeps what is known of a field nobody was asked, and the answers over it", () => {
    expect(
      filledRow(
        asked,
        { must: "A" },
        { initial: { must: "B", lnk: [{ id: "a1" }] }, emptied: kept },
      ),
    ).toEqual({ must: "A", lnk: [{ id: "a1" }] });
  });

  it("says a field is empty where its place is, or a hand emptied it", () => {
    const initial = { status: null };
    expect(filledRow(asked, { must: "A" }, { initial, emptied: kept })).toEqual(
      { must: "A", status: null },
    );
    // Answered all the same, it is what was answered.
    expect(
      filledRow(asked, { status: "Done" }, { initial, emptied: kept }),
    ).toEqual({ status: "Done" });
    expect(
      filledRow(asked, {}, { initial: {}, emptied: (it) => it === "status" }),
    ).toEqual({ status: null });
  });

  it("leaves out a field nothing was said of: it takes its default", () => {
    expect(filledRow(asked, {}, { initial: {}, emptied: kept })).toEqual({});
  });
});
