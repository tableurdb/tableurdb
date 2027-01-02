import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import {
  initialChoices,
  initialKey,
  keyKept,
  leftOut,
  namesTaken,
  wholeDayZone,
  writableColumns,
} from "./import-choices";

const field = (name: string, fieldType: string, extra = {}) =>
  ({
    name,
    label: name.toUpperCase(),
    fieldType,
    access: "write",
    insertable: true,
    ...extra,
  }) as unknown as CatalogColumn;

const FIELDS = [
  field("title", "text"),
  field("amount", "number"),
  field("total", "formula"),
  field("supplier", "relation_many_to_many"),
  field("owner", "relation_one_to_many", { insertable: true }),
  field("papers", "attachment"),
  field("made", "created_time"),
  field("sealed", "text", { access: "read", insertable: false }),
];

/** What a file of these headers gives, each read as text. */
const chosen = (headers: string[], into: CatalogColumn[] | null) =>
  initialChoices(
    { headers, inferred: headers.map(() => ({ fieldType: "text" })) },
    into,
  ).map((choice) => choice.target);

describe("where a file's columns go", () => {
  it("names the fields an import writes, by their label or their name", () => {
    const into = writableColumns(FIELDS, false);
    expect(chosen(["TITLE", " amount "], into)).toEqual(["title", "amount"]);
  });

  it("leaves out what the table's own export holds and no import writes", () => {
    const into = writableColumns(FIELDS, false);
    expect(
      chosen(["title", "total", "supplier", "papers", "made", "other"], into),
    ).toEqual(["title", "", "", "", "", ""]);
  });

  it("offers no field of files, nor one its reader may only read", () => {
    const offered = (fields: CatalogColumn[]) =>
      writableColumns(fields, false).map((column) => column.name);
    expect(offered(FIELDS)).toEqual(["title", "amount"]);
    // A client's account may add rows, or change them, and not the other.
    expect(
      offered([
        field("added", "text", { access: "read", insertable: true }),
        field("changed", "text", { access: "write", insertable: false }),
      ]),
    ).toEqual(["added", "changed"]);
  });

  it("writes the key of a client's table, and makes a field in a new one", () => {
    expect(chosen(["owner"], writableColumns(FIELDS, true))).toEqual(["owner"]);
    expect(chosen(["owner"], writableColumns(FIELDS, false))).toEqual([""]);
    expect(chosen(["title", "total"], null)).toEqual(["new", "new"]);
  });
});

describe("a new field's name", () => {
  const made = (...labels: string[]) =>
    labels.map((label) => ({ target: "new", label, fieldType: "text" }));
  const taken = (choices: ReturnType<typeof made>, into = FIELDS) => [
    ...namesTaken(choices, into, (choice, n) => choice.label || `Field ${n}`),
  ];

  it("is taken by a field the table has, whatever it holds, or by another new one", () => {
    expect(taken(made("Total", "Free", " free"))).toEqual([0, 2]);
    expect(taken(made("Same", "SAME", "same"), [])).toEqual([1, 2]);
    expect(taken(made("", "Field 0"), [])).toEqual([1]);
  });

  it("is free otherwise, and a column that makes no field takes none", () => {
    expect(taken(made("Title 2", "Free"))).toEqual([]);
    const [first, second] = made("Same", "Same");
    expect(
      taken(first && second ? [{ ...first, target: "" }, second] : [], []),
    ).toEqual([]);
  });
});

describe("why a column is left out", () => {
  it("says what its field holds", () => {
    expect(leftOut("TOTAL", FIELDS)).toBe("calculated");
    expect(leftOut("made", FIELDS)).toBe("calculated");
    expect(leftOut("Supplier", FIELDS)).toBe("link");
    expect(leftOut("papers", FIELDS)).toBe("file");
    expect(leftOut("sealed", FIELDS)).toBe("read");
  });

  it("says nothing of a field an import writes, nor of an unknown name", () => {
    expect(leftOut("title", FIELDS)).toBeUndefined();
    expect(leftOut("other", FIELDS)).toBeUndefined();
  });
});

describe("the column an import starts matched on", () => {
  const headers = ["Title", "Start", "Identifier"];
  const choices = (last: string) =>
    ["title", "start", last].map((target) => ({
      target,
      label: target,
      fieldType: "text",
    }));

  it("is a calendar's identifier, once it goes to a field", () => {
    expect(initialKey({ format: "ics", headers }, choices("identifier"))).toBe(
      "2",
    );
  });

  it("is none for a calendar whose identifier goes nowhere, or to a field to make", () => {
    expect(initialKey({ format: "ics", headers }, choices(""))).toBe("");
    expect(initialKey({ format: "ics", headers }, choices("new"))).toBe("");
    expect(initialKey({ format: "ics", headers: [] }, [])).toBe("");
  });

  it("is none for any other file: its rows are added", () => {
    expect(initialKey({ format: "csv", headers }, choices("identifier"))).toBe(
      "",
    );
  });
});

describe("the column rows are found by", () => {
  const choices = ["title", "", "new"].map((target) => ({
    target,
    label: target,
    fieldType: "text",
  }));

  it("is the one chosen, while it goes to a field", () => {
    expect(keyKept("0", choices)).toBe("0");
    expect(keyKept("2", choices)).toBe("2");
  });

  it("is none once that column is skipped, or for a shorter file", () => {
    expect(keyKept("1", choices)).toBe("");
    expect(keyKept("7", choices)).toBe("");
    expect(keyKept("", choices)).toBe("");
  });
});

describe("the zone a calendar's whole days are kept in", () => {
  const reader = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const starting = (target: string, fieldType: string) => [
    { target: "new", label: "Title", fieldType: "text" },
    { target, label: "Start", fieldType },
  ];
  const into = [
    field("day", "date", { config: {} }),
    field("at", "datetime", { config: {} }),
    field("there", "datetime", {
      config: { date: { timeZone: "Pacific/Auckland" } },
    }),
  ];
  const ics = { format: "ics" };

  it("is the reader's, or the field's own", () => {
    expect(wholeDayZone(ics, starting("new", "datetime"), [])).toBe(reader);
    expect(wholeDayZone(ics, starting("at", "datetime"), into)).toBe(reader);
    expect(wholeDayZone(ics, starting("there", "datetime"), into)).toBe(
      "Pacific/Auckland",
    );
  });

  it("is not said where a day stays a day, nor of another file", () => {
    expect(wholeDayZone(ics, starting("new", "date"), [])).toBeUndefined();
    expect(
      wholeDayZone(ics, starting("day", "datetime"), into),
    ).toBeUndefined();
    expect(wholeDayZone(ics, starting("", "datetime"), into)).toBeUndefined();
    expect(
      wholeDayZone({ format: "csv" }, starting("new", "datetime"), []),
    ).toBeUndefined();
  });
});
