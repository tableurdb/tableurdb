import { describe, expect, it } from "vitest";
import {
  fieldBeside,
  orderColumns,
  placeAfterMove,
  sideOfMove,
  visibleColumns,
} from "./column-layout";

describe("placeAfterMove", () => {
  const columns = [
    { name: "prenom", isPrimary: true },
    { name: "nom", isPrimary: false },
    { name: "role", isPrimary: false },
    { name: "ville", isPrimary: false },
  ];

  it("puts a field at the place of the one it is dropped on", () => {
    expect(placeAfterMove(columns, "ville", "nom")).toBe(1);
    expect(placeAfterMove(columns, "nom", "ville")).toBe(3);
  });

  it("keeps a field behind the primary, and the primary where it is", () => {
    expect(placeAfterMove(columns, "ville", "prenom")).toBe(1);
    expect(placeAfterMove(columns, "nom", "prenom")).toBe(1);
    expect(placeAfterMove(columns, "prenom", "role")).toBe(0);
  });

  it("answers the field's own place when either name is unknown", () => {
    expect(placeAfterMove(columns, "role", "gone")).toBe(2);
    expect(placeAfterMove(columns, "gone", "role")).toBe(-1);
  });
});

describe("sideOfMove", () => {
  const columns = [
    { name: "name", isPrimary: true },
    { name: "notes", isPrimary: false },
    { name: "status", isPrimary: false },
    { name: "amount", isPrimary: false },
  ];

  it("is the side of the field where the one dropped will stand", () => {
    for (const { name: from } of columns.slice(1))
      for (const { name: to } of columns) {
        const side = sideOfMove(columns, from, to);
        const place = placeAfterMove(columns, from, to);
        const order = columns
          .map(({ name }) => name)
          .filter((name) => name !== from);
        order.splice(place, 0, from);
        const beside = order.indexOf(from) - order.indexOf(to);
        expect([from, to, side]).toEqual([
          from,
          to,
          from === to || order.join() === columns.map((c) => c.name).join()
            ? null
            : beside > 0
              ? "after"
              : "before",
        ]);
      }
  });

  it("is told of each way, and of the field that stays first", () => {
    expect(sideOfMove(columns, "notes", "amount")).toBe("after");
    expect(sideOfMove(columns, "amount", "notes")).toBe("before");
    expect(sideOfMove(columns, "amount", "name")).toBe("after");
  });

  it("is none where nothing would move", () => {
    expect(sideOfMove(columns, "notes", "notes")).toBeNull();
    expect(sideOfMove(columns, "notes", "name")).toBeNull();
    expect(sideOfMove(columns, "name", "amount")).toBeNull();
    expect(sideOfMove(columns, "gone", "amount")).toBeNull();
  });
});

describe("orderColumns", () => {
  const columns = [
    { name: "prenom", isPrimary: true },
    { name: "nom", isPrimary: false },
    { name: "role", isPrimary: false },
  ];

  it("follows fieldOrder, the primary field first", () => {
    expect(
      orderColumns(columns, ["role", "nom", "prenom"]).map(
        (column) => column.name,
      ),
    ).toEqual(["prenom", "role", "nom"]);
  });

  it("appends columns missing from the order", () => {
    expect(
      orderColumns(columns, ["role"]).map((column) => column.name),
    ).toEqual(["prenom", "role", "nom"]);
  });
});

describe("visibleColumns", () => {
  const columns = [
    { name: "prenom", isPrimary: true },
    { name: "nom", isPrimary: false },
  ];

  it("hides the fields listed, never the primary", () => {
    expect(
      visibleColumns(columns, ["prenom", "nom"]).map((column) => column.name),
    ).toEqual(["prenom"]);
  });

  it("keeps every column when nothing is hidden", () => {
    expect(visibleColumns(columns, undefined)).toEqual(columns);
  });
});

describe("fieldBeside", () => {
  const columns = [
    { name: "prenom", isPrimary: true },
    { name: "nom", isPrimary: false },
    { name: "role", isPrimary: false },
    { name: "ville", isPrimary: false },
  ];

  it("names the field a move changes places with", () => {
    expect(fieldBeside(columns, 2, -1)?.name).toBe("nom");
    expect(fieldBeside(columns, 2, 1)?.name).toBe("ville");
  });

  it("has none past the last field, or past or for the primary", () => {
    expect(fieldBeside(columns, 3, 1)).toBeUndefined();
    expect(fieldBeside(columns, 1, -1)).toBeUndefined();
    expect(fieldBeside(columns, 0, 1)).toBeUndefined();
  });

  it("moves a field to the very start of a table with no primary", () => {
    const plain = columns.map((column) => ({ ...column, isPrimary: false }));
    expect(fieldBeside(plain, 1, -1)?.name).toBe("prenom");
    expect(fieldBeside(plain, 0, -1)).toBeUndefined();
  });
});
