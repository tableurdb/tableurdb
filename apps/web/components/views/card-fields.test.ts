import { ROW_ERRORS } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { cardColumns, drawnFields } from "./card-fields";

const columns = ["done", "paid", "score", "note", "tags", "total"].map(
  (name) => ({ name }),
);

describe("drawnFields", () => {
  it("keeps the fields that hold something, a box not ticked and a zero among them", () => {
    const row = {
      done: false,
      paid: true,
      score: 0,
      note: "Call back",
      tags: ["Red"],
      total: 12.5,
    };
    expect(drawnFields(row, columns)).toEqual(
      columns.map((column) => ({
        column,
        value: row[column.name as keyof typeof row],
        error: null,
      })),
    );
  });

  it("leaves out a field that holds nothing, name and all", () => {
    expect(
      drawnFields(
        { done: null, paid: undefined, score: null, note: " ", tags: [] },
        columns,
      ),
    ).toEqual([]);
  });

  it("keeps a field whose value is an error, to show it", () => {
    expect(
      drawnFields({ total: null, [ROW_ERRORS]: { total: "DIV0" } }, columns),
    ).toEqual([{ column: { name: "total" }, value: null, error: "DIV0" }]);
  });
});

describe("cardColumns", () => {
  const fields = [
    "name",
    "status",
    "phone",
    "due",
    "room",
    "floor",
    "note",
  ].map((name) => ({ name, isPrimary: name === "name" }) as CatalogColumn);
  const told = (cardFields: string[] | undefined, exclude: string[] = []) =>
    cardColumns({ cardFields }, fields, exclude).map(({ name }) => name);

  it("tells the first four until some are chosen, never the row's own name", () => {
    expect(told(undefined)).toEqual(["status", "phone", "due", "room"]);
    expect(told(undefined, ["due", ""])).toEqual([
      "status",
      "phone",
      "room",
      "floor",
    ]);
  });

  it("tells those chosen in their order, or none, and none that is gone", () => {
    expect(told(["note", "status", "gone"])).toEqual(["note", "status"]);
    expect(told([])).toEqual([]);
  });

  it("leaves out what the view says already, though it was chosen", () => {
    expect(told(["note", "status"], ["status"])).toEqual(["note"]);
  });
});
