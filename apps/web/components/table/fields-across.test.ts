import { describe, expect, it } from "vitest";
import { fieldsAcross } from "./fields-across";

type Table = Parameters<typeof fieldsAcross>[0][number];
type Column = Table["columns"][number];

const column = (
  name: string,
  more: Partial<Record<keyof Column, unknown>> = {},
): Column =>
  ({
    id: `id-${name}`,
    name,
    fieldType: "text",
    isPrimary: false,
    config: {},
    relation: null,
    ...more,
  }) as unknown as Column;
const name = column("name", { isPrimary: true });
const link = (from: string, to: string, inverse: string | null = null) =>
  column(from, {
    fieldType: "relation",
    relation: { targetTableId: to, inverseColumnId: inverse },
  });
const rollup = (
  from: string,
  relation: string,
  target: string,
  filter?: string,
) =>
  column(from, {
    fieldType: "rollup",
    config: {
      relation,
      target,
      ...(filter && {
        filter: {
          conjunction: "and",
          conditions: [{ column: filter, op: "is_empty" }],
        },
      }),
    },
  });
const across = (...tables: [string, Column[]][]) =>
  fieldsAcross(
    tables.map(([id, columns]) => ({ id, columns })),
    "tasks",
  ).sort();

describe("fieldsAcross", () => {
  it("finds nothing where no link comes back to the table", () => {
    expect(across(["tasks", [name, column("hours")]])).toEqual([]);
    expect(
      across(
        ["tasks", [name, column("hours"), link("project", "projects")]],
        ["projects", [name, column("budget")]],
      ),
    ).toEqual([]);
    expect(fieldsAcross([], "tasks")).toEqual([]);
  });

  it("names the one a row comes after, and what a whole adds up", () => {
    const tasks = [
      name,
      column("hours"),
      column("note"),
      link("after", "tasks"),
    ];
    expect(across(["tasks", tasks])).toEqual(["name"]);
    expect(
      across([
        "tasks",
        [...tasks, rollup("total", "after", "hours", "paid"), column("paid")],
      ]),
    ).toEqual(["hours", "name", "paid"]);
  });

  it("goes through another table and back, and through what is worked out there", () => {
    expect(
      across(
        [
          "tasks",
          [
            name,
            column("hours"),
            column("rate"),
            link("project", "projects", "id-tasks"),
            rollup("of_project", "project", "spent"),
            column("cost", {
              fieldType: "formula",
              config: {
                expr: {
                  op: "mul",
                  left: { op: "col", name: "hours" },
                  right: { op: "col", name: "rate" },
                },
              },
            }),
          ],
        ],
        [
          "projects",
          [
            name,
            link("tasks", "tasks", "id-project"),
            rollup("spent", "tasks", "cost"),
          ],
        ],
      ),
    ).toEqual(["cost", "hours", "name", "project", "rate"]);
  });

  it("ends where fields lead back to one another, or to what the reader is not shown", () => {
    expect(
      across([
        "tasks",
        [
          name,
          link("parts", "tasks", "id-whole"),
          link("whole", "tasks", "id-parts"),
          rollup("total", "parts", "total"),
          rollup("gone", "parts", "nowhere"),
          link("elsewhere", "hidden"),
          rollup("lost", "missing", "hours"),
        ],
      ]),
    ).toEqual(["name", "parts", "total", "whole"]);
  });
});
