import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { planFieldChange, takesOneValue } from "./field-change";

const field = (name: string, fieldType: string, more: object = {}) =>
  ({
    name,
    label: name,
    fieldType,
    access: "write",
    isUnique: false,
    config: {},
    ...more,
  }) as unknown as CatalogColumn;
const link = (kind: string, direction: string, more: object = {}) =>
  field("client", `relation_${kind}`, {
    relation: { kind, direction, targetTableId: "t" },
    ...more,
  });
const row = (id: string, values: object) =>
  ({ id, ...values }) as unknown as RowItem;

const name = field("name", "text");
const client = link("one_to_many", "forward");
const tags = link("many_to_many", "forward");

describe("takesOneValue", () => {
  it("offers what a person fills, a shared link included", () => {
    for (const column of [
      name,
      field("paid", "boolean"),
      field("who", "user"),
      client,
      tags,
    ]) {
      expect(takesOneValue(column, false)).toBe(true);
    }
  });

  it("leaves out what several rows cannot hold, or the reader not write", () => {
    for (const column of [
      field("code", "text", { isUnique: true }),
      field("files", "attachment"),
      field("total", "formula"),
      field("seen", "text", { access: "read" }),
      link("one_to_many", "inverse"),
      link("many_to_many", "forward", { access: "read" }),
    ]) {
      expect(takesOneValue(column, false)).toBe(false);
    }
    // A client's link back is another table's key, written in its cell.
    expect(takesOneValue(link("many_to_many", "inverse"), true)).toBe(false);
  });
});

describe("planFieldChange", () => {
  const plan = (
    rows: RowItem[],
    column: CatalogColumn,
    value: Parameters<typeof planFieldChange>[0]["value"],
  ) => planFieldChange({ rows, column, value, states: [], external: false });

  it("writes the value where it is not held yet", () => {
    expect(
      plan(
        [
          row("1", { name: "a" }),
          row("2", { name: "b" }),
          row("3", { name: null }),
        ],
        name,
        "b",
      ),
    ).toEqual({
      updates: [
        { rowId: "1", values: { name: "b" } },
        { rowId: "3", values: { name: "b" } },
      ],
      locked: 0,
      same: 1,
    });
  });

  it("empties a field, and leaves the empty ones", () => {
    const { updates, same } = plan(
      [row("1", { name: "a" }), row("2", { name: "" }), row("3", {})],
      name,
      null,
    );
    expect(updates).toEqual([{ rowId: "1", values: { name: null } }]);
    expect(same).toBe(2);
  });

  it("leaves a row that keeps this field from the reader", () => {
    const { updates, locked } = plan(
      [
        row("1", { name: "a", tableurdb_hidden: { name: "hidden" } }),
        row("2", { name: "a" }),
      ],
      name,
      "b",
    );
    expect(updates.map(({ rowId }) => rowId)).toEqual(["2"]);
    expect(locked).toBe(1);
  });

  it("puts one linked row in place of those a link names", () => {
    const acme = { id: "x", label: "Acme" };
    const { updates, same } = plan(
      [
        row("1", { client: [acme] }),
        row("2", { client: [{ id: "y", label: "Bolt" }] }),
        row("3", { client: null }),
      ],
      client,
      [acme],
    );
    expect(updates).toEqual([
      { rowId: "2", values: { client: [acme] } },
      { rowId: "3", values: { client: [acme] } },
    ]);
    expect(same).toBe(1);
  });

  it("leaves a link that names more rows than an undo writes back", () => {
    const many = Array.from({ length: 2000 }, (_, index) => ({
      id: String(index),
      label: "",
    }));
    const { updates, locked } = plan([row("1", { client: many })], tags, []);
    expect(updates).toEqual([]);
    expect(locked).toBe(1);
  });
});
