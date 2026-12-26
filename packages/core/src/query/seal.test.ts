import { describe, expect, it } from "vitest";
import type { EngineColumn, EngineTable } from "./engine";
import {
  SEAL_FORMAT,
  sealDrift,
  sealedFields,
  sealRow,
  sealText,
  sealValue,
  shownSealValue,
} from "./seal";

function column(
  name: string,
  fieldType: string,
  extra: Partial<EngineColumn> = {},
): EngineColumn {
  return {
    id: name,
    name,
    label: name,
    fieldType,
    physical: { name, type: "text" },
    ...extra,
  } as EngineColumn;
}

const table = {
  id: "t",
  columns: [
    column("amount", "number"),
    column("label", "text"),
    column("code", "text"),
    column("customer", "relation_one_to_many", {
      relation: { direction: "forward", kind: "one_to_many" },
    } as Partial<EngineColumn>),
    column("orders", "relation_one_to_many", {
      physical: undefined,
      relation: { direction: "inverse", kind: "one_to_many" },
    } as Partial<EngineColumn>),
    column("total", "formula", { physical: undefined }),
    column("note", "long_text", {
      physical: { name: "tableurdb_note", type: "text", side: true },
    } as Partial<EngineColumn>),
  ],
} as unknown as EngineTable;

describe("seals of client rows", () => {
  it("seals what a row stores, not what follows other rows", () => {
    expect(sealedFields(table).map((item) => item.name)).toEqual([
      "amount",
      "label",
      "code",
      "customer",
      "note",
    ]);
  });

  it("writes numbers canonical, text exactly, links as their key", () => {
    const number = column("n", "number");
    expect(sealValue(number, "10.50")).toBe("10.5");
    expect(sealValue(number, 10.5)).toBe("10.5");
    expect(sealValue(number, "-0.00")).toBe("0");
    // Leading zeros of a code are its value: text is kept exactly.
    expect(sealValue(column("code", "text"), "01234")).toBe("01234");
    const link = table.columns[3] as EngineColumn;
    expect(sealValue(link, [{ id: 7, label: "Acme" }])).toBe("7");
    expect(sealValue(link, [])).toBeNull();
    expect(sealValue(number, undefined)).toBeNull();
  });

  it("seals each key a link holds, and no link read from the other side", () => {
    const link = table.columns[3] as EngineColumn;
    expect(sealValue(link, [{ id: 7 }, { id: 8 }])).toEqual(["7", "8"]);
    expect(sealValue(link, ["7", "8"])).toEqual(["7", "8"]);
    expect(sealValue(link, "7")).toBe("7");
    // A link stored on the other side follows other rows: never sealed.
    const inverse = column("lines", "relation_one_to_many", {
      relation: { direction: "inverse", kind: "one_to_many" },
    } as Partial<EngineColumn>);
    expect(
      sealedFields({ id: "t", columns: [inverse] } as unknown as EngineTable),
    ).toEqual([]);
  });

  it("hashes the same text whatever order the fields came in", () => {
    const row = sealRow(table, {
      label: "A",
      amount: "10.50",
      code: "01",
      customer: [{ id: "7", label: "Acme" }],
      total: "999",
      note: null,
    });
    expect(row).toEqual({
      amount: "10.5",
      label: "A",
      code: "01",
      customer: "7",
      note: null,
    });
    expect(sealText(row)).toBe(
      '[["amount","10.5"],["code","01"],["customer","7"],["label","A"],["note",null]]',
    );
    expect(sealText({ b: 1, a: 2 })).toBe(sealText({ a: 2, b: 1 }));
  });

  it("names the fields that moved, ignoring those no longer exposed", () => {
    const sealed = { amount: "10.5", label: "A", gone: "x" };
    expect(sealDrift(sealed, { amount: "10.5", label: "A" })).toEqual([]);
    expect(sealDrift(sealed, { amount: "11", label: "B" })).toEqual([
      "amount",
      "label",
    ]);
    expect(sealDrift(sealed, { amount: "10.5", label: null })).toEqual([
      "label",
    ]);
    // By name, whatever order the seal holds them in.
    expect(
      sealDrift({ label: "A", amount: "10.5" }, { label: "B", amount: "1" }),
    ).toEqual(["amount", "label"]);
  });
});

describe("seal formats", () => {
  const text = column("note", "text");
  const amount = column("amount", "number");
  const sealedTable = { columns: [text, amount] } as unknown as EngineTable;

  it("seals in the third format by default", () => {
    expect(SEAL_FORMAT).toBe(3);
  });

  it("keeps a text holding U+0000 apart from every other text", () => {
    const sealed = sealValue(text, "a\u0000b");
    expect(JSON.stringify(sealed)).not.toContain("\\u0000");
    expect(sealed).not.toEqual(sealValue(text, "a\u0000c"));
    expect(sealed).not.toEqual(sealValue(text, "ab"));
    expect(sealValue(text, "plain")).toBe("plain");
  });

  it("leaves a first-format value as it was read", () => {
    expect(sealValue(text, "a\u0000b", 1)).toBe("a\u0000b");
    // The second format already kept such a text apart.
    expect(sealValue(text, "a\u0000b", 2)).toEqual(sealValue(text, "a\u0000b"));
    expect(sealValue(column("done", "boolean"), true)).toBe(true);
  });

  it("shows a sealed value as the text or the error it stands for", () => {
    expect(shownSealValue({ tableurdb_error: "Invalid date" })).toBe(
      "Invalid date",
    );
    expect(shownSealValue(sealValue(text, "a\u0000b"))).toBe("a\uFFFDb");
    for (const value of ["plain", 7, null, ["7"], { other: 1 }]) {
      expect(shownSealValue(value)).toEqual(value);
    }
  });

  it("seals what a cell in error holds, so that a change there is seen", () => {
    const row = (held: string) => ({
      note: null,
      amount: null,
      tableurdb_errors: { amount: held },
    });
    const first = sealRow(sealedTable, row("5"));
    expect(first.amount).not.toBeNull();
    expect(sealDrift(first, sealRow(sealedTable, row("7")))).toEqual([
      "amount",
    ]);
    expect(sealDrift(first, sealRow(sealedTable, row("5")))).toEqual([]);
  });

  it("seals the time of day a date's column holds, from the third format", () => {
    const due = column("due", "date");
    const dated = { columns: [due] } as unknown as EngineTable;
    const row = (time: string | undefined) => ({
      due: "2026-03-04",
      ...(time === undefined ? {} : { tableurdb_times: { due: time } }),
    });
    const sealed = sealRow(dated, row("15:30:00"));
    expect(sealed.due).toBe("2026-03-04 15:30:00");
    expect(sealDrift(sealed, sealRow(dated, row("16:30:00")))).toEqual(["due"]);
    // A date with no time read beside it seals its day, as before.
    expect(sealRow(dated, row(undefined)).due).toBe("2026-03-04");
    expect(sealRow(dated, row("15:30:00"), 2).due).toBe("2026-03-04");
  });

  it("reads errors into a second-format seal", () => {
    const sealed = sealRow(
      sealedTable,
      { note: null, amount: null, tableurdb_errors: { amount: "5" } },
      2,
    );
    expect(sealed.amount).toEqual({ tableurdb_error: "5" });
  });

  it("seals Oracle's JSON as the document, now that a row holds its text", () => {
    const documents = {
      ...table,
      external: { dialect: "oracle" },
      columns: [
        column("doc", "long_text", {
          physical: { name: "DOC", type: "json" },
        } as Partial<EngineColumn>),
      ],
    } as unknown as EngineTable;
    const sealed = { doc: { b: 1, a: [true, null] } };
    const text = '{"b":1,"a":[true,null]}';
    expect(sealRow(documents, { doc: text })).toEqual(sealed);
    expect(sealDrift(sealed, sealRow(documents, { doc: text }))).toEqual([]);
    expect(sealDrift(sealed, sealRow(documents, { doc: "{}" }))).toEqual([
      "doc",
    ]);
    expect(sealRow(documents, { doc: null })).toEqual({ doc: null });
    // Another engine's was sealed as its text, and stays so.
    const elsewhere = {
      ...documents,
      external: { dialect: "postgres" },
    } as unknown as EngineTable;
    expect(sealRow(elsewhere, { doc: text })).toEqual({ doc: text });
  });

  it("does not read errors into a first-format seal", () => {
    const sealed = sealRow(
      sealedTable,
      { note: null, amount: null, tableurdb_errors: { amount: "5" } },
      1,
    );
    expect(sealed.amount).toBeNull();
  });
});
