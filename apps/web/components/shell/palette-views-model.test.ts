import { describe, expect, it } from "vitest";
import { viewOptions } from "./palette-views-model";

const tables = [
  { id: "t1", name: "Tasks" },
  { id: "t2", name: "People" },
];

const view = (id: string, tableId: string, name: string) => ({
  id,
  tableId,
  name,
  viewType: "grid",
});

describe("viewOptions", () => {
  it("names each view with its table, in the order given", () => {
    const options = viewOptions(
      [view("v1", "t1", "Board"), view("v2", "t2", "Directory")],
      tables,
    );
    expect(options.map((option) => option.value)).toEqual([
      "Tasks Board",
      "People Directory",
    ]);
    expect(options[0]).toMatchObject({
      id: "v1",
      tableId: "t1",
      name: "Board",
      tableName: "Tasks",
    });
  });

  it("puts the views of the table on screen first, each group in its order", () => {
    const options = viewOptions(
      [
        view("v1", "t1", "Board"),
        view("v2", "t2", "Directory"),
        view("v3", "t1", "Planning"),
        view("v4", "t2", "Leave"),
      ],
      tables,
      "t2",
    );
    expect(options.map((option) => option.id)).toEqual([
      "v2",
      "v4",
      "v1",
      "v3",
    ]);
  });

  it("tells two views of one table that share a name apart, and no others", () => {
    const options = viewOptions(
      [
        view("v1", "t1", "Grid"),
        view("v2", "t1", "Grid"),
        view("v3", "t2", "Grid"),
        view("v4", "t1", "Grid"),
      ],
      tables,
    );
    expect(options.map((option) => option.value)).toEqual([
      "Tasks Grid",
      "Tasks Grid (2)",
      "People Grid",
      "Tasks Grid (3)",
    ]);
    expect(new Set(options.map((option) => option.value)).size).toBe(4);
  });

  it("carries what a view is for", () => {
    const options = viewOptions(
      [
        { ...view("v1", "t1", "Board"), description: "For the Monday call" },
        view("v2", "t1", "Grid"),
      ],
      tables,
    );
    expect(options.map((option) => option.description)).toEqual([
      "For the Monday call",
      undefined,
    ]);
  });

  it("leaves out a view whose table the catalog does not hold", () => {
    expect(viewOptions([view("v1", "gone", "Board")], tables)).toEqual([]);
  });
});
