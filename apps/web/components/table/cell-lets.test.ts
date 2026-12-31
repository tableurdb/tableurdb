import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import type { RowStateChoice } from "../fields/use-row-states";
import { cellLets, fieldTakesChanges, linkedRowLets } from "./cell-lets";

const field = (partial: Partial<CatalogColumn>) =>
  ({
    name: "due",
    fieldType: "date",
    access: "write",
    error: null,
    relation: null,
    ...partial,
  }) as CatalogColumn;

const row = (values: Record<string, unknown> = {}) =>
  ({ id: "r1", ...values }) as unknown as RowItem;

const state = (
  key: string,
  rules: { rowWritable: boolean; writableFields: string[] | null },
) => ({ key, rules: { ...rules, allowDelete: false } }) as RowStateChoice;

const states = [
  state("open", { rowWritable: true, writableFields: null }),
  state("review", { rowWritable: true, writableFields: ["notes"] }),
  state("closed", { rowWritable: false, writableFields: null }),
];

describe("cellLets", () => {
  it("changes a field that takes changes, on a row whose state lets it", () => {
    expect(cellLets(row(), field({}), states)).toBe(true);
    expect(cellLets(row({ tableurdb_status: "open" }), field({}), states)).toBe(
      true,
    );
    expect(
      cellLets(
        row({ tableurdb_status: "review" }),
        field({ name: "notes" }),
        states,
      ),
    ).toBe(true);
  });

  it("changes a link, and a field kept beside a client's read-only table", () => {
    const link = field({
      fieldType: "relation_many_to_many",
      relation: { kind: "many_to_many" } as CatalogColumn["relation"],
    });
    expect(cellLets(row(), link, states)).toBe(true);
    expect(cellLets(row(), field({ side: true }), states)).toBe(true);
  });

  it("leaves what a state holds: the row, or every field but some", () => {
    expect(
      cellLets(row({ tableurdb_status: "closed" }), field({}), states),
    ).toBe(false);
    expect(
      cellLets(row({ tableurdb_status: "review" }), field({}), states),
    ).toBe(false);
  });

  it("leaves a field the reader may only read, or that is worked out", () => {
    expect(fieldTakesChanges(field({ access: "read" }))).toBe(false);
    expect(fieldTakesChanges(field({ fieldType: "formula" }))).toBe(false);
    expect(cellLets(row(), field({ access: "read" }), states)).toBe(false);
  });

  it("leaves a field hidden on this row", () => {
    const hidden = row({ tableurdb_hidden: { due: "hidden" } });
    expect(cellLets(hidden, field({}), states)).toBe(false);
    expect(cellLets(hidden, field({ name: "notes" }), states)).toBe(true);
  });
});

describe("linkedRowLets", () => {
  const under = field({ id: "parts", name: "parts" });
  /** Whether a link lets go of a row in this state, or lead to it. */
  const lets = (
    status: string,
    inverseColumnId: string | null,
    { external = false, columns = [under] } = {},
  ) =>
    linkedRowLets(
      row({ tableurdb_status: status }),
      field({ relation: { inverseColumnId } as CatalogColumn["relation"] }),
      external,
      columns,
      states,
    );

  it("asks nothing of a row that does not list those that name it", () => {
    expect(lets("closed", null)).toBe(true);
    expect(lets("open", "parts")).toBe(true);
  });

  it("holds one whose state closes the field that lists them", () => {
    expect(lets("closed", "parts")).toBe(false);
    expect(lets("review", "parts")).toBe(false);
    // The field is there, and not shown to this reader.
    expect(lets("closed", "parts", { columns: [] })).toBe(false);
  });

  it("holds a sealed row of a client's table, listed or not", () => {
    expect(lets("closed", null, { external: true })).toBe(false);
    expect(lets("review", null, { external: true })).toBe(true);
  });
});
