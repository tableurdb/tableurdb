import { describe, expect, it } from "vitest";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import {
  linkedAddress,
  linkedFrom,
  linkedPrefill,
  linkedScope,
} from "./linked-scope";

const relation = (more: Record<string, unknown>) => ({
  kind: "many_to_many",
  direction: "forward",
  targetTableId: "orders",
  inverseColumnId: null,
  ...more,
});
const column = (id: string, more: Record<string, unknown> = {}) =>
  ({
    id,
    name: `${id}_name`,
    label: id,
    fieldType: "relation_many_to_many",
    access: "write",
    config: {},
    relation: null,
    ...more,
  }) as unknown as CatalogColumn;
const table = (id: string, columns: CatalogColumn[]) =>
  ({ id, name: id, columns }) as unknown as CatalogTable;

const link = column("link", { relation: relation({}) });
const title = column("title", { fieldType: "text" });
const clients = table("clients", [title, link]);
const orders = table("orders", [column("amount", { fieldType: "number" })]);
const tables = [orders, clients];

describe("linkedScope", () => {
  it("finds the link an address names, and says it as the server is asked", () => {
    const scope = linkedScope(tables, "orders", linkedAddress(link, "r1"));
    expect(scope).toEqual({ table: clients, column: link, rowId: "r1" });
    expect(linkedFrom(scope)).toEqual({
      tableId: "clients",
      column: "link_name",
      rowId: "r1",
    });
  });

  it("keeps to the rows linked to one whose key is an empty text", () => {
    const scope = linkedScope(tables, "orders", linkedAddress(link, ""));
    expect(linkedFrom(scope)).toMatchObject({ rowId: "" });
  });

  it("asks nothing without a link to this table that the reader is shown", () => {
    for (const address of [
      {},
      { by: "link" },
      { of: "r1" },
      { by: "gone", of: "r1" },
      { by: "title", of: "r1" },
    ]) {
      expect(linkedScope(tables, "orders", address)).toBeUndefined();
    }
    expect(
      linkedScope(tables, "clients", { by: "link", of: "r1" }),
    ).toBeUndefined();
    expect(linkedFrom(undefined)).toBeUndefined();
  });
});

describe("linkedPrefill", () => {
  const back = column("back", { relation: relation({}) });
  const filled = (more: Record<string, unknown>, columns = [title, back]) =>
    linkedPrefill(
      {
        table: clients,
        column: column("link", {
          relation: relation({ inverseColumnId: "back", ...more }),
        }),
        rowId: "r1",
      },
      columns,
    );

  it("links a new row back to the one the page is kept to", () => {
    expect(filled({})).toEqual({ back_name: ["r1"] });
    expect(filled({ kind: "one_to_many", direction: "inverse" })).toEqual({
      back_name: ["r1"],
    });
  });

  it("links nothing where no field does, or where it would take a row's place", () => {
    expect(linkedPrefill(undefined, [back])).toEqual({});
    expect(filled({}, [title])).toEqual({});
    expect(filled({ inverseColumnId: null })).toEqual({});
    expect(
      filled({}, [column("back", { access: "read", relation: relation({}) })]),
    ).toEqual({});
    expect(filled({ kind: "one_to_many" })).toEqual({});
  });
});
