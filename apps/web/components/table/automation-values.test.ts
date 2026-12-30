import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { begunWith, filled, writable } from "./automation-values";

function column(name: string, more: Record<string, unknown> = {}) {
  return {
    name,
    label: name,
    fieldType: "text",
    ...more,
  } as unknown as CatalogColumn;
}

const link = (name: string, kind: string, direction: string) =>
  column(name, {
    fieldType: `relation_${kind}`,
    relation: { kind, direction, targetTableId: "clients" },
  });
const text = column("title");
const client = link("client", "one_to_many", "forward");
const orders = link("orders", "one_to_many", "inverse");
const tags = link("tags", "many_to_many", "forward");
const total = column("total", { fieldType: "formula" });
const columns = [text, client, orders, tags, total];

describe("the fields an action fills", () => {
  it("are those whose cells are written, and the links", () => {
    expect(filled(columns, false)).toEqual([text, client, orders, tags]);
    expect(writable(columns)).toEqual([text]);
  });

  it("are, of a client's links, those its own columns hold", () => {
    expect(filled(columns, true)).toEqual([text, client]);
  });

  it("begin with the row it is about, for a link to its table", () => {
    expect(begunWith(client, "clients")).toBe("{{record_id}}");
    expect(begunWith(client, "invoices")).toBe("");
    expect(begunWith(client, undefined)).toBe("");
    expect(begunWith(text, "clients")).toBe("");
    expect(begunWith(undefined, "clients")).toBe("");
  });
});
