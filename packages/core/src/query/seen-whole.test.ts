import { describe, expect, it } from "vitest";
import type { ColumnConfig } from "../field-config";
import { parseFormula } from "../formula";
import type {
  EngineAccess,
  EngineCatalog,
  EngineColumn,
  EngineTable,
} from "./engine";
import {
  definitionSeenWhole,
  fieldsKept,
  fieldsSeenWhole,
  fieldsShown,
} from "./seen-whole";

const field = (
  name: string,
  fieldType: EngineColumn["fieldType"] = "text",
  config: ColumnConfig = {},
  relation?: EngineColumn["relation"],
): EngineColumn => ({
  id: name,
  name,
  label: name,
  fieldType,
  config,
  ...(relation ? { relation } : {}),
});

const formula = (name: string, source: string, refs: readonly string[]) =>
  field(name, "formula", {
    expr: parseFormula(
      source,
      refs.map((ref) => ({ name: ref, label: ref })),
    ),
  });

const people: EngineTable = {
  id: "people",
  storage: "native",
  physicalName: "t_people",
  primaryColumn: "name",
  columns: [
    field("name"),
    field("team"),
    field("salary", "number"),
    formula("band", "{salary} * 2", ["salary"]),
  ],
};

const through = (config: ColumnConfig) => ({ relation: "who", ...config });

const tasks: EngineTable = {
  id: "tasks",
  storage: "native",
  physicalName: "t_tasks",
  primaryColumn: "title",
  columns: [
    field("title"),
    field("bonus", "number"),
    field(
      "who",
      "relation_one_to_many",
      {},
      {
        kind: "one_to_many",
        direction: "forward",
        targetTableId: "people",
        fkColumn: "who",
      },
    ),
    field("team", "lookup", through({ target: "team" })),
    field("pay", "lookup", through({ target: "salary" })),
    field("deep", "lookup", through({ target: "band" })),
    field(
      "paid",
      "lookup",
      through({
        target: "name",
        filter: {
          conjunction: "and",
          conditions: [{ column: "salary", op: "gt", value: 5000 }],
        },
      }),
    ),
    formula("said", "{pay} * 1", ["pay"]),
    formula("again", "{said} * 1", ["said"]),
    formula("plain", "{bonus} * 2", ["bonus"]),
    formula("lost", "{gone} * 2", ["gone"]),
    field("raised", "last_modified_time", { watch: ["bonus"] }),
  ],
};

const engine = (
  access?: Partial<EngineAccess>,
  readable: EngineCatalog["readable"] = () => true,
): EngineCatalog => ({
  table: tasks,
  tables: new Map([
    ["tasks", tasks],
    ["people", people],
  ]),
  readable,
  ...(access
    ? {
        access: {
          hidden: () => false,
          readOnly: () => false,
          rowFilter: () => undefined,
          ...access,
        },
      }
    : {}),
});

const mine = {
  conjunction: "and" as const,
  conditions: [{ column: "name", op: "is" as const, value: "Ann" }],
};

const seen = (catalog: EngineCatalog) =>
  tasks.columns
    .map((column) => column.name)
    .filter((name) => fieldsSeenWhole(catalog, [name]));

describe("fieldsSeenWhole", () => {
  it("lets by whoever nothing is kept from, a field that is gone included", () => {
    expect(fieldsSeenWhole(engine(), ["title", "nowhere"])).toBe(true);
    expect(seen(engine())).toHaveLength(tasks.columns.length);
  });

  it("follows a hidden field through lookups, their conditions and formulas", () => {
    const salary = engine({
      hidden: (table, name) => table === "people" && name === "salary",
    });
    expect(seen(salary)).toEqual([
      "title",
      "bonus",
      "who",
      "team",
      "plain",
      "raised",
    ]);
    expect(fieldsSeenWhole(salary, ["title", "again"])).toBe(false);
  });

  it("holds a field shown on some rows only as one that is not", () => {
    const some = engine({
      shownOn: (table, name) =>
        table === "tasks" && name === "bonus" ? mine : undefined,
    });
    expect(seen(some)).not.toContain("bonus");
    expect(seen(some)).not.toContain("plain");
    // When it last changed is worked out from it.
    expect(seen(some)).not.toContain("raised");
    expect(seen(some)).toContain("pay");
  });

  it("holds back what a link reads where some of its rows, or its table, are", () => {
    const own = ["title", "bonus", "plain", "raised"];
    expect(
      seen(
        engine({
          rowFilter: (table) => (table === "people" ? mine : undefined),
        }),
      ),
    ).toEqual(own);
    expect(seen(engine(undefined, (table) => table === "tasks"))).toEqual(own);
    // The rows of the table itself are those the reader reaches.
    expect(
      seen(
        engine({
          rowFilter: (table) => (table === "tasks" ? mine : undefined),
        }),
      ),
    ).toContain("pay");
  });

  it("says nothing of a field that is gone to someone under a rule", () => {
    expect(fieldsSeenWhole(engine({}), ["nowhere"])).toBe(false);
    expect(fieldsSeenWhole(engine({}), ["lost"])).toBe(false);
  });

  it("reads a definition not saved yet", () => {
    const salary = engine({
      hidden: (table, name) => table === "people" && name === "salary",
    });
    expect(
      definitionSeenWhole(salary, { config: through({ target: "salary" }) }),
    ).toBe(false);
    expect(
      definitionSeenWhole(salary, { config: through({ target: "team" }) }),
    ).toBe(true);
  });
});

describe("fieldsShown", () => {
  const shown = (catalog: EngineCatalog) =>
    tasks.columns
      .map((column) => column.name)
      .filter((name) => fieldsShown(catalog, [name]));

  it("refuses what is worked out from a hidden field, as the whole reading does", () => {
    const salary = engine({
      hidden: (table, name) => table === "people" && name === "salary",
    });
    expect(shown(salary)).toEqual(seen(salary));
    expect(fieldsShown(salary, ["title", "again"])).toBe(false);
  });

  it("lets by what is read on some rows only: those are the reader's own", () => {
    const some = engine({
      shownOn: (table, name) =>
        table === "tasks" && name === "bonus" ? mine : undefined,
      rowFilter: () => mine,
    });
    expect(shown(some)).toEqual(
      tasks.columns.map(({ name }) => name).filter((name) => name !== "lost"),
    );
  });

  it("refuses what a link reads in a table that is not the reader's", () => {
    expect(shown(engine({}, (table) => table === "tasks"))).toEqual([
      "title",
      "bonus",
      "plain",
      "raised",
    ]);
  });

  it("refuses a field that is gone, or worked out from one", () => {
    expect(fieldsShown(engine({}), ["nowhere"])).toBe(false);
    expect(fieldsShown(engine({}), ["lost"])).toBe(false);
  });
});

describe("fieldsKept", () => {
  const kept = (catalog: EngineCatalog) =>
    tasks.columns
      .map((column) => column.name)
      .filter((name) => fieldsKept(catalog, [name]));

  it("names what is worked out from a hidden field, here or through a link", () => {
    const salary = engine({
      hidden: (table, name) => table === "people" && name === "salary",
    });
    expect(kept(salary)).toEqual(
      tasks.columns
        .map(({ name }) => name)
        .filter((name) => name !== "lost" && !seen(salary).includes(name)),
    );
    expect(kept(salary)).not.toEqual([]);
    expect(fieldsKept(salary, ["title", "again"])).toBe(true);
    expect(fieldsKept(salary, ["title"])).toBe(false);
  });

  it("names what a link reads in a table that is not the reader's", () => {
    const own = kept(engine({}, (table) => table === "tasks"));
    expect(own).not.toContain("title");
    expect(own).not.toContain("raised");
    expect(own).toContain("again");
  });

  it("keeps nothing for a field that is gone, one shown on some rows, nor who reads all", () => {
    expect(fieldsKept(engine({}), ["nowhere", "lost"])).toBe(false);
    expect(
      kept(
        engine({
          shownOn: (table, name) =>
            table === "tasks" && name === "bonus" ? mine : undefined,
          rowFilter: () => mine,
        }),
      ),
    ).toEqual([]);
    expect(fieldsKept({ ...engine({}), access: undefined }, ["again"])).toBe(
      false,
    );
  });
});
