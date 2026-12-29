/**
 * The figures at the head of each group of a grouped grid, level by level:
 * each found by the values its rows are grouped by, whatever their field.
 */
import { MAX_GROUPS } from "@tableurdb/core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { baseWorld, type BaseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

const FIELDS = [
  { name: "title", label: "Title", fieldType: "text" },
  { name: "amount", label: "Amount", fieldType: "number" },
  { name: "due", label: "Due", fieldType: "date" },
  { name: "at", label: "At", fieldType: "datetime" },
  { name: "done", label: "Done", fieldType: "boolean" },
  { name: "who", label: "Who", fieldType: "user" },
  { name: "days", label: "Days", fieldType: "duration" },
  { name: "score", label: "Score", fieldType: "rating" },
  {
    name: "stage",
    label: "Stage",
    fieldType: "single_select",
    options: ["Open", "Paid"],
  },
  {
    name: "tags",
    label: "Tags",
    fieldType: "multi_select",
    options: ["red", "blue"],
  },
  {
    name: "double",
    label: "Double",
    fieldType: "formula",
    formulaSource: "{Amount} * 2",
  },
] as const;

describe("the figures of each group", () => {
  let world: BaseWorld;
  let tableId = "";

  const owner = () => world.owner.call();
  const by = (...columns: string[]) =>
    columns.map((column) => ({ column, direction: "asc" as const }));
  const count = [{ column: "title", fn: "count_all" as const }];

  beforeAll(async () => {
    world = await baseWorld("group_figures", "Shop");
    tableId = (
      await owner().catalog.createTable({
        baseId: world.baseId,
        name: "Orders",
        columns: FIELDS.map((field) => ({ ...field })) as never,
      })
    ).id;
    await owner().rows.insertMany({
      tableId,
      rows: [
        {
          title: "O1",
          amount: "10.50",
          due: "2026-01-31",
          at: "2026-01-31T23:30:00Z",
          done: true,
          who: [world.ownerId],
          days: 90,
          score: 3,
          stage: "Open",
          tags: ["red", "blue"],
        },
        {
          title: "O2",
          amount: "10.5",
          due: "2026-01-31",
          at: "2026-02-01T00:30:00Z",
          done: false,
          stage: "Open",
          tags: ["red"],
        },
        { title: "O3", amount: "-0.5", stage: "Paid", score: 3 },
        { title: "O4" },
      ],
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("answers to the values its rows are grouped by, of every kind of field", async () => {
    for (const { name } of FIELDS) {
      const asked = { tableId, timeZone: "Europe/Paris" };
      const read = await owner().rows.read({
        ...asked,
        limit: 100,
        groupBy: by(name, "stage"),
      });
      const { groups } = await owner().rows.aggregate({
        ...asked,
        by: by(name, "stage"),
        items: count,
      });
      const told = groups.map(({ keys, values }) => [
        JSON.stringify(keys),
        Number(values[0]),
      ]);
      expect(new Map(told as never), name).toEqual(
        new Map(
          read.groups.map((group) => [
            JSON.stringify(group.keys.slice(0, group.depth)),
            group.count,
          ]),
        ),
      );
    }
  });

  it("gives more figures than one statement does, an exact sum as its text", async () => {
    const fns = ["sum", "avg", "min", "max", "count_unique"] as const;
    const items = ["amount", "double", "score"].flatMap((column) =>
      fns.map((fn) => ({ column, fn })),
    );
    expect(items.length).toBeGreaterThan(10);
    const { groups, values } = await owner().rows.aggregate({
      tableId,
      by: by("stage"),
      items,
    });
    expect(values).toEqual([]);
    const open = groups.find(({ keys }) => keys[0] === "Open")?.values ?? [];
    expect(open).toHaveLength(items.length);
    expect(open.slice(0, 5).map(Number)).toEqual([21, 10.5, 10.5, 10.5, 1]);
    expect(open.slice(5, 7).map(Number)).toEqual([42, 21]);
    expect(open.slice(10, 12).map(Number)).toEqual([3, 3]);
    // The rows with no stage hold no amount: nothing, never a zero.
    const none = groups.find(({ keys }) => keys[0] === null)?.values ?? [];
    expect(none[0]).toBeNull();
  });

  it("reads as many groups as a grid lays out, in the order it shows them", async () => {
    const many = (
      await owner().catalog.createTable({
        baseId: world.baseId,
        name: "Many",
        columns: [{ name: "n", label: "N", fieldType: "number" }],
      })
    ).id;
    const rows = MAX_GROUPS + 100;
    for (let from = 0; from < rows; from += 500) {
      await owner().rows.insertMany({
        tableId: many,
        rows: Array.from({ length: Math.min(500, rows - from) }, (_, at) => ({
          n: from + at,
        })),
      });
    }
    const { groups } = await owner().rows.aggregate({
      tableId: many,
      by: [{ column: "n", direction: "desc" }],
      items: [{ column: "n", fn: "sum" }],
    });
    expect(groups).toHaveLength(MAX_GROUPS);
    expect(Number(groups[0]?.keys[0])).toBe(rows - 1);
    expect(Number(groups.at(-1)?.keys[0])).toBe(100);
    for (const { keys, values } of groups) {
      expect(Number(values[0])).toBe(Number(keys[0]));
    }
    // The empty group where the grid shows it: past the last one read, or
    // before them all.
    await owner().rows.insertMany({ tableId: many, rows: [{ n: null }] });
    const firstOf = async (emptyFirst: boolean) =>
      (
        await owner().rows.aggregate({
          tableId: many,
          by: [{ column: "n", direction: "asc", emptyFirst }],
          items: [{ column: "n", fn: "count_filled" }],
        })
      ).groups.slice(0, 2);
    expect(await firstOf(true)).toEqual([
      { keys: [null], values: [0] },
      { keys: ["0"], values: [1] },
    ]);
    expect((await firstOf(false)).map(({ keys }) => keys)).toEqual([
      ["0"],
      ["1"],
    ]);
  }, 120_000);

  it("reads every level from the same rows, one written meanwhile left out", async () => {
    type Query = (this: pg.Client, ...sent: unknown[]) => unknown;
    const query = Object.getOwnPropertyDescriptor(pg.Client.prototype, "query")
      ?.value as Query;
    let written = false;
    // A row is added once the first level is read, before the second.
    const writing: Query = function (...sent) {
      const [first] = sent;
      const text =
        typeof first === "string"
          ? first
          : ((first as { text?: string }).text ?? "");
      if (written || !/ group by /.test(text)) return query.apply(this, sent);
      written = true;
      return (async () => {
        const answer = await query.apply(this, sent);
        await owner().rows.insertMany({ tableId, rows: [{ title: "O5" }] });
        return answer;
      })();
    };
    const between = vi
      .spyOn(pg.Client.prototype, "query")
      .mockImplementation(writing);
    try {
      const { groups } = await owner().rows.aggregate({
        tableId,
        by: by("stage", "done"),
        items: count,
      });
      expect(written).toBe(true);
      const rowsAt = (depth: number) =>
        groups
          .filter(({ keys }) => keys.length === depth)
          .reduce((sum, { values }) => sum + Number(values[0]), 0);
      expect([rowsAt(1), rowsAt(2)]).toEqual([4, 4]);
    } finally {
      between.mockRestore();
    }
  });

  it("refuses a median, a field that is not, and no group at all", async () => {
    const asked = { tableId, by: by("stage"), items: count };
    expect(
      await errorCode(
        owner().rows.aggregate({
          ...asked,
          items: [{ column: "amount", fn: "median" }],
        }),
      ),
    ).toBe("invalid_aggregate");
    expect(
      await errorCode(owner().rows.aggregate({ ...asked, by: by("nothing") })),
    ).toBe("unknown_column");
    expect(
      await errorCode(owner().rows.aggregate({ ...asked, by: [] })),
    ).not.toBe("ok");
  });
});
