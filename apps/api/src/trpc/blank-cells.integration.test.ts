/**
 * A cell emptied and one never filled, through the real procedures on a
 * migrated database: a view sorts and groups them alike, as its filters
 * find them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";

describe("a cell that holds nothing", () => {
  let world: BaseWorld;
  let tableId = "";
  const rows = () => world.owner.call().rows;

  beforeAll(async () => {
    world = await baseWorld("blank_cells", "Works");
    tableId = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Tasks",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "paid", label: "Paid", fieldType: "boolean" },
          {
            name: "team",
            label: "Team",
            fieldType: "user",
            config: { multiple: true, notify: false },
          },
        ],
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  const read = async (spec: Omit<Parameters<BaseRows["read"]>[0], "tableId">) =>
    rows().read({ tableId, limit: 100, ...spec });
  type BaseRows = ReturnType<BaseWorld["owner"]["call"]>["rows"];
  const titles = async (spec: Parameters<typeof read>[0]) =>
    (await read(spec)).rows.map((row) => row["title" as keyof typeof row]);

  it("groups a box never checked with those unchecked, as a filter finds them", async () => {
    await rows().insertMany({
      tableId,
      rows: [
        { title: "a", paid: null },
        { title: "b", paid: false },
        { title: "c" },
        { title: "d", paid: true },
      ],
    });
    const { groups } = await read({
      groupBy: [{ column: "paid", direction: "asc" }],
      withGroups: "starts",
    });
    expect(groups).toEqual([
      { keys: [false], depth: 1, count: 3, start: 0 },
      { keys: [true], depth: 1, count: 1, start: 3 },
    ]);
    expect(
      await titles({
        filter: {
          conjunction: "and",
          conditions: [{ column: "paid", op: "is", value: false }],
        },
      }),
    ).toHaveLength(3);
  });

  it("sorts a list emptied with the cell never filled, last both ways", async () => {
    const { rows: held } = await read({});
    const idOf = (title: string) => {
      const row = held.find(
        (item) => item["title" as keyof typeof item] === title,
      );
      if (!row) throw new Error("no row");
      return row.id;
    };
    const { ownerId, viewerId } = world;
    await rows().updateMany({
      tableId,
      updates: [
        { rowId: idOf("a"), values: { team: [] } },
        { rowId: idOf("b"), values: { team: [ownerId] } },
        { rowId: idOf("d"), values: { team: [viewerId] } },
      ],
    });
    for (const direction of ["asc", "desc"] as const) {
      expect(
        (await titles({ sort: [{ column: "team", direction }] })).slice(2),
      ).toEqual(["a", "c"]);
    }
  });
});
