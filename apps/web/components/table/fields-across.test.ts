import { describe, expect, it } from "vitest";
import { fieldsAcross, fieldsWithin } from "./fields-across";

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

  it("finds nothing behind a link seen from both sides: each row names its own", () => {
    const tasks = [name, link("project", "projects", "id-tasks")];
    const projects = [name, link("tasks", "tasks", "id-project")];
    expect(across(["tasks", tasks], ["projects", projects])).toEqual([]);
    // Named by a field of its project, a task says the others it brings.
    const beside = rollup("beside", "project", "tasks");
    expect(
      across(["tasks", [...tasks, beside]], ["projects", projects]),
    ).toEqual(["name", "project"]);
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

  it("goes through another table and back, to the fields that hold what is worked out there", () => {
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
    ).toEqual(["hours", "project", "rate"]);
  });

  it("names the links a total of totals goes through, and what their rows hold", () => {
    expect(
      across([
        "tasks",
        [
          name,
          column("hours"),
          link("parts", "tasks"),
          rollup("total", "parts", "hours"),
          rollup("whole", "parts", "total"),
        ],
      ]),
    ).toEqual(["hours", "name", "parts"]);
  });

  it("leaves out what changes with nobody changing its row, and not when its row last changed", () => {
    const call = (fn: string, ...args: unknown[]) => ({ op: "call", fn, args });
    const made = { op: "col", name: "made" };
    const told = (expr: unknown) =>
      across([
        "tasks",
        [
          name,
          column("made"),
          column("age", { fieldType: "formula", config: { expr } }),
          link("parts", "tasks"),
          rollup("oldest", "parts", "age"),
        ],
      ]);
    expect(told(call("datetime_diff", call("now"), made))).toEqual([
      "made",
      "name",
    ]);
    expect(
      told(call("datetime_diff", call("now"), call("last_modified_time"))),
    ).toEqual(["name", "tableurdb_updated_at"]);
  });

  it("goes through a date that follows some fields, and stops at one that follows its row", () => {
    const seen = (watch?: string[]) =>
      column("seen", {
        fieldType: "last_modified_time",
        config: { ...(watch && { watch }) },
      });
    const tasks = [name, column("hours"), link("after", "tasks")];
    const last = rollup("last", "after", "seen");
    expect(across(["tasks", [...tasks, seen(["hours"]), last]])).toEqual([
      "hours",
      "name",
    ]);
    expect(across(["tasks", [...tasks, seen(), last]])).toEqual([
      "name",
      "seen",
    ]);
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
    ).toEqual(["name", "parts", "whole"]);
  });
});

describe("fieldsWithin", () => {
  const formula = (from: string, reads: string) =>
    column(from, {
      fieldType: "formula",
      config: { expr: { op: "col", name: reads } },
    });

  it("names what a formula is made of, and what that is", () => {
    const columns = [
      column("paid"),
      column("note"),
      formula("late", "paid"),
      formula("told", "late"),
      column("seen", {
        fieldType: "last_modified_time",
        config: { watch: ["note"] },
      }),
    ];
    expect(fieldsWithin(columns, ["told"])).toEqual(["told", "late", "paid"]);
    expect(fieldsWithin(columns, ["note", "seen"])).toEqual(["note", "seen"]);
    expect(fieldsWithin(columns, ["seen", "gone"])).toEqual([
      "seen",
      "gone",
      "note",
    ]);
    expect(fieldsWithin(columns, [])).toEqual([]);
  });

  it("ends where formulas name each other", () => {
    expect(
      fieldsWithin([formula("one", "two"), formula("two", "one")], ["one"]),
    ).toEqual(["one", "two"]);
  });
});
