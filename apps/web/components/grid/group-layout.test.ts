import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import {
  type GridItem,
  groupLevels,
  groupPath,
  hasStarts,
  itemsRead,
  layoutFromRows,
  layoutFromStarts,
  lineOfRow,
  positionOf,
  readPrefix,
  rowFrom,
  unfoldOver,
  viewItems,
} from "./group-layout";

const levels = [
  {
    column: "status",
    colorOf: (label: string) => (label === "Done" ? "green" : undefined),
  },
  { column: "owner" },
];

/** Two levels over 250 rows: Done (200: Ann 150, Bob 50), To do (50: Ann). */
const groups = [
  { keys: ["Done", null], depth: 1, count: 200, start: 0 },
  { keys: ["Done", "Ann"], depth: 2, count: 150, start: 0 },
  { keys: ["Done", "Bob"], depth: 2, count: 50, start: 150 },
  { keys: ["To do", null], depth: 1, count: 50, start: 200 },
  { keys: ["To do", "Ann"], depth: 2, count: 50, start: 200 },
];

const headers = (items: readonly GridItem[]) =>
  items.flatMap((item) =>
    item.type === "group" ? [[item.depth, item.label, item.count]] : [],
  );
const rowIndexes = (items: readonly GridItem[]) =>
  items.flatMap((item) => (item.type === "row" ? [item.index] : []));

describe("a grouped grid laid out from where its groups start", () => {
  it("places every row of the view under its header, before any is read", () => {
    // Listed out of order: the layout follows the starts.
    const items = layoutFromStarts(
      groups.toReversed(),
      levels,
      new Set(),
      2000,
    );
    expect(headers(items)).toEqual([
      [0, "Done", 200],
      [1, "Ann", 150],
      [1, "Bob", 50],
      [0, "To do", 50],
      [1, "Ann", 50],
    ]);
    expect(rowIndexes(items)).toEqual(Array.from({ length: 250 }, (_, i) => i));
    expect(items[0]).toMatchObject({ type: "group", color: "green" });
    // Each says where its rows are, folded or not.
    expect(
      items.flatMap((item) => (item.type === "group" ? [item.first] : [])),
    ).toEqual([0, 0, 150, 200, 200]);
    // The second header sits right after its parent, the rows after it.
    expect(items[2]).toEqual({ type: "row", index: 0 });
    expect(items.at(-1)).toEqual({ type: "row", index: 249 });
  });

  it("skips a folded group's rows and inner headers, and keeps its own", () => {
    const folded = new Set(["Done"]);
    const items = layoutFromStarts(groups, levels, folded, 2000);
    expect(headers(items)).toEqual([
      [0, "Done", 200],
      [0, "To do", 50],
      [1, "Ann", 50],
    ]);
    expect(rowIndexes(items)).toEqual(
      Array.from({ length: 50 }, (_, i) => 200 + i),
    );
    const inner = layoutFromStarts(
      groups,
      levels,
      new Set(["Done\u0000Bob"]),
      2000,
    );
    expect(rowIndexes(inner)).not.toContain(150);
    expect(rowIndexes(inner)).toContain(149);
    expect(rowIndexes(inner)).toContain(200);
  });

  it("stops where the read stopped counting groups, and says so", () => {
    const items = layoutFromStarts(groups, levels, new Set(), 5);
    // The last group named (To do, Ann) may be cut: rows from it are left out.
    expect(headers(items)).toEqual([
      [0, "Done", 200],
      [1, "Ann", 150],
      [1, "Bob", 50],
    ]);
    expect(rowIndexes(items).at(-1)).toBe(199);
    expect(items.at(-1)).toEqual({ type: "limit" });
  });

  it("is not used when a group's start is missing", () => {
    expect(hasStarts(groups)).toBe(true);
    expect(hasStarts([])).toBe(false);
    expect(hasStarts([{ keys: ["Done"], depth: 1, count: 2 }, ...groups])).toBe(
      false,
    );
  });
});

describe("a grouped grid laid out from the rows read so far", () => {
  const row = (status: string | null, owner: string) =>
    ({ id: `${status}-${owner}`, status, owner }) as unknown as RowItem;

  it("puts a header where a value changes, counted as the read counted it", () => {
    const rows = [row("Done", "Ann"), row("Done", "Bob"), row(null, "Ann")];
    const items = layoutFromRows(rows, levels, new Set(), [
      { keys: ["Done", null], depth: 1, count: 200 },
    ]);
    expect(headers(items)).toEqual([
      [0, "Done", 200],
      [1, "Ann", 1],
      [1, "Bob", 1],
      [0, "", 1],
      [1, "Ann", 1],
    ]);
    expect(rowIndexes(items)).toEqual([0, 1, 2]);
  });

  it("hides the rows of a folded group", () => {
    const rows = [row("Done", "Ann"), row("To do", "Ann")];
    const items = layoutFromRows(rows, levels, new Set(["Done"]), []);
    expect(rowIndexes(items)).toEqual([1]);
  });

  it("puts a box never checked with those unchecked", () => {
    const rows = [
      { id: "1", paid: null },
      { id: "2", paid: false },
      { id: "3", paid: null },
      { id: "4", paid: true },
    ] as unknown as RowItem[];
    const items = layoutFromRows(
      rows,
      [{ column: "paid", checkbox: true }],
      new Set(),
      [{ keys: [false], depth: 1, count: 30 }],
    );
    expect(headers(items)).toEqual([
      [0, "false", 30],
      [0, "true", 1],
    ]);
  });

  it("groups a list's values by their names, an exact number by its value, and colours a header", () => {
    const byTagsAndAmount = [
      {
        column: "tags",
        colorOf: (label: string) => (label === "A, B" ? "blue" : undefined),
      },
      { column: "amount", exactNumber: true },
    ];
    const rows = [
      { id: "1", tags: [{ label: "A" }, { label: "B" }], amount: "1.50" },
      { id: "2", tags: [{ label: "A" }, { label: "B" }], amount: "1.5" },
      { id: "3", tags: ["x", "y"], amount: null },
      { id: "4", tags: [], amount: "2" },
    ] as unknown as RowItem[];
    const group = (
      column: string,
      value: unknown,
      header: {
        key: string;
        label: string;
        count: number;
        first: number;
        depth: number;
      },
      outer: readonly unknown[] = [],
    ) =>
      ({
        type: "group",
        values: [...outer, value],
        column,
        value,
        ...header,
      }) as const;
    const both = [{ label: "A" }, { label: "B" }];
    expect(layoutFromRows(rows, byTagsAndAmount, new Set(), [])).toEqual([
      {
        ...group("tags", both, {
          key: "A, B",
          label: "A, B",
          count: 2,
          first: 0,
          depth: 0,
        }),
        color: "blue",
      },
      group(
        "amount",
        "1.5",
        {
          key: "A, B\u00001.5",
          label: "1.5",
          count: 2,
          first: 0,
          depth: 1,
        },
        [both],
      ),
      { type: "row", index: 0 },
      { type: "row", index: 1 },
      group("tags", ["x", "y"], {
        key: "x, y",
        label: "x, y",
        count: 1,
        first: 2,
        depth: 0,
      }),
      group(
        "amount",
        null,
        {
          key: "x, y\u0000",
          label: "",
          count: 1,
          first: 2,
          depth: 1,
        },
        [["x", "y"]],
      ),
      { type: "row", index: 2 },
      group("tags", [], { key: "", label: "", count: 1, first: 3, depth: 0 }),
      group(
        "amount",
        "2",
        {
          key: "\u00002",
          label: "2",
          count: 1,
          first: 3,
          depth: 1,
        },
        [[]],
      ),
      { type: "row", index: 3 },
    ]);
  });

  it("groups instants by their day, as the read counts them", () => {
    const rows = [
      { id: "1", sent: "2027-01-31T10:00:00+00:00" },
      { id: "2", sent: "2027-01-31T11:30:00+00:00" },
      { id: "3", sent: null },
    ] as unknown as RowItem[];
    const items = layoutFromRows(
      rows,
      [{ column: "sent", instant: { withTime: true } }],
      new Set(),
      [{ keys: ["2027-01-31"], depth: 1, count: 40 }],
    );
    expect(headers(items)).toEqual([
      [0, "2027-01-31", 40],
      [0, "", 1],
    ]);
  });

  it("keeps apart the groups of two linked rows of one name", () => {
    const north = [{ id: "a1", label: "Martin" }];
    const south = [{ id: "a2", label: "Martin" }];
    const placed = layoutFromStarts(
      [
        { keys: [north], depth: 1, count: 1, start: 0 },
        { keys: [south], depth: 1, count: 1, start: 1 },
      ],
      [{ column: "client" }],
      new Set(["a1"]),
      10,
    );
    // One folded, the other keeps its row.
    expect(placed).toMatchObject([
      { key: "a1", label: "Martin" },
      { key: "a2", label: "Martin" },
      { type: "row", index: 1 },
    ]);
    const read = [
      { id: "1", client: north },
      { id: "2", client: south },
    ] as unknown as RowItem[];
    expect(
      headers(
        layoutFromRows(read, [{ column: "client" }], new Set(), [
          { keys: [south], depth: 1, count: 7 },
        ]),
      ),
    ).toEqual([
      [0, "Martin", 1],
      [0, "Martin", 7],
    ]);
  });

  it("hands each header the value its rows hold, as the read gave it", () => {
    const [first] = layoutFromStarts(
      [{ keys: [["u1", "u2"]], depth: 1, count: 1, start: 0 }],
      [{ column: "who" }],
      new Set(),
      10,
    );
    expect(first).toMatchObject({ column: "who", value: ["u1", "u2"] });
  });
});

describe("a row's place among the rows shown", () => {
  it("finds it, and says -1 for a row in a folded group", () => {
    expect(positionOf([0, 1, 2, 200, 201], 200)).toBe(3);
    expect(positionOf([0, 1, 2, 200, 201], 150)).toBe(-1);
    expect(positionOf([], 0)).toBe(-1);
    // Its first and last place, and a list of one.
    expect(positionOf([0, 1, 2, 200, 201], 0)).toBe(0);
    expect(positionOf([0, 1, 2, 200, 201], 201)).toBe(4);
    expect(positionOf([7], 7)).toBe(0);
  });
});

describe("what a view of rows draws", () => {
  const nothing = new Set<string>();

  it("draws every row, then the line that adds one, when nothing groups", () => {
    const items = viewItems({
      total: 3,
      levels: [],
      groups: [],
      readSoFar: [],
      collapsed: nothing,
      canAdd: true,
    });
    expect(items).toEqual([
      { type: "row", index: 0 },
      { type: "row", index: 1 },
      { type: "row", index: 2 },
      { type: "add" },
    ]);
    // A reader adds nothing.
    expect(
      viewItems({
        total: 1,
        levels: [],
        groups: [],
        readSoFar: [],
        collapsed: nothing,
        canAdd: false,
      }),
    ).toEqual([{ type: "row", index: 0 }]);
  });

  it("draws the headers where the read says groups start, or from the rows read", () => {
    const placed = viewItems({
      total: 250,
      levels,
      groups,
      readSoFar: [],
      collapsed: new Set(["To do"]),
      canAdd: false,
    });
    expect(headers(placed)).toEqual([
      [0, "Done", 200],
      [1, "Ann", 150],
      [1, "Bob", 50],
      [0, "To do", 50],
    ]);
    expect(rowIndexes(placed)).toHaveLength(200);
    const read = [
      { id: "a", status: "Done", owner: "Ann" },
      { id: "b", status: "To do", owner: "Ann" },
    ] as unknown as RowItem[];
    const fromRows = viewItems({
      total: 2,
      levels: levels.slice(0, 1),
      groups: [],
      readSoFar: read,
      collapsed: nothing,
      canAdd: true,
    });
    expect(headers(fromRows)).toEqual([
      [0, "Done", 1],
      [0, "To do", 1],
    ]);
    expect(fromRows.at(-1)).toEqual({ type: "add" });
  });

  it("colours a choice field's headers by its options, and nothing else", () => {
    const columns = [
      {
        name: "status",
        label: "Status",
        fieldType: "single_select",
        config: { options: [{ name: "Done", color: "green" }] },
      },
      { name: "owner", label: "Owner", fieldType: "text" },
    ] as CatalogColumn[];
    const [status, owner] = groupLevels(
      [{ column: "status" }, { column: "owner" }],
      columns,
    );
    expect(status?.colorOf?.("Done")).toBe("green");
    expect(status?.colorOf?.("Unknown")).toBeUndefined();
    expect(owner).toEqual({ column: "owner" });
  });

  it("keys a number's groups by its exact value, colours a multiple choice, and takes a field it cannot find as plain", () => {
    const columns = [
      { name: "amount", label: "Amount", fieldType: "number", kind: "number" },
      {
        name: "tags",
        label: "Tags",
        fieldType: "multi_select",
        config: { options: [{ name: "A", color: "blue" }] },
      },
    ] as unknown as CatalogColumn[];
    const [amount, tags, gone] = groupLevels(
      [{ column: "amount" }, { column: "tags" }, { column: "gone" }],
      columns,
    );
    expect(amount).toEqual({ column: "amount", exactNumber: true });
    expect(tags?.colorOf?.("A")).toBe("blue");
    expect(tags?.exactNumber).toBeUndefined();
    expect(gone).toEqual({ column: "gone" });
  });

  it("reads the rows from the first one until one is not read yet", () => {
    const rows = [{ id: "a" }, { id: "b" }, undefined, { id: "d" }];
    expect(readPrefix((index) => rows[index]).map((row) => row.id)).toEqual([
      "a",
      "b",
    ]);
    expect(readPrefix(() => undefined)).toEqual([]);
  });
});

describe("the lines a first page of rows can draw", () => {
  const drawn = (read: number, collapsed: string[] = []) => {
    const items = itemsRead(
      layoutFromStarts(groups, levels, new Set(collapsed), 1_000),
      read,
    );
    return { headers: headers(items), rows: rowIndexes(items).length };
  };

  it("stop at the first row not read, under the headers before it", () => {
    expect(drawn(100)).toEqual({
      headers: [
        [0, "Done", 200],
        [1, "Ann", 150],
      ],
      rows: 100,
    });
    expect(drawn(250).rows).toBe(250);
    expect(drawn(250).headers).toHaveLength(5);
  });

  it("keep a folded group's header, and those of the group after it", () => {
    expect(drawn(100, ["Done"])).toEqual({
      headers: [
        [0, "Done", 200],
        [0, "To do", 50],
        [1, "Ann", 50],
      ],
      rows: 0,
    });
  });
});

describe("the line a row is on, and the row a line holds", () => {
  const items = (collapsed: string[]) =>
    viewItems({
      total: 250,
      levels,
      groups,
      readSoFar: [],
      collapsed: new Set(collapsed),
      canAdd: true,
    });

  it("goes from one to the other under the groups' headers", () => {
    const shown = items([]);
    // Two headers stand above the first row, three above the 151st.
    expect(rowFrom(shown, 0)).toBe(0);
    expect(lineOfRow(shown, 0)).toBe(2);
    expect(lineOfRow(shown, 150)).toBe(153);
    expect(rowFrom(shown, 152)).toBe(150);
    expect(rowFrom(shown, lineOfRow(shown, 220))).toBe(220);
  });

  it("takes the next row shown when a group is folded, or the end", () => {
    const folded = items(["Done"]);
    expect(rowFrom(folded, 0)).toBe(200);
    expect(folded[lineOfRow(folded, 150)]).toEqual({ type: "row", index: 200 });
    expect(lineOfRow(folded, 400)).toBe(folded.length - 1);
    expect(rowFrom([{ type: "add" }], 0)).toBe(0);
  });

  it("opens the folded groups that hold a row, the outermost first", () => {
    const bob = groupPath(["Done", "Bob"]);
    const folded = new Set(["Done", bob, "To do"]);
    const unfold = (row: number) =>
      unfoldOver(items([...folded]), row, {
        has: (key) => folded.has(key),
        show: (keys) => keys.map((key) => folded.delete(key)).includes(true),
      });
    expect(unfold(160)).toBe(true);
    expect([...folded]).toEqual([bob, "To do"]);
    expect(unfold(160)).toBe(true);
    expect([...folded]).toEqual(["To do"]);
    // It has its line: nothing more is opened, nor for a row of an open group.
    expect(unfold(160)).toBe(false);
    expect(unfold(0)).toBe(false);
    expect([...folded]).toEqual(["To do"]);
    // Nor for one further down than the folded group.
    folded.add("Done").delete("To do");
    expect(unfold(220)).toBe(false);
  });
});

describe("groupPath", () => {
  it("names each group as its header does, at every level", () => {
    const shown = viewItems({
      total: 250,
      levels,
      groups,
      readSoFar: [],
      collapsed: new Set(),
      canAdd: false,
    }).filter((item) => item.type === "group");
    expect(shown.length).toBeGreaterThan(2);
    expect(shown.map((header) => header.key)).toEqual(
      groups.map(({ keys, depth }) => groupPath(keys.slice(0, depth))),
    );
    // Rows with no value are a group too.
    expect(groupPath([null])).toBe("");
    expect(groupPath(["Done", null])).not.toBe(groupPath(["Done"]));
  });
});
