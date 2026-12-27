import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { clearUpdates, fillDownUpdates, fillSeriesUpdates } from "./grid-edits";

const columns = [
  {
    name: "name",
    fieldType: "text",
    kind: "text",
    access: "write",
    config: {},
  },
  {
    name: "amount",
    fieldType: "number",
    kind: "number",
    access: "write",
    config: {},
  },
  { name: "total", fieldType: "formula", kind: "number", access: "write" },
] as unknown as CatalogColumn[];

const rows = [
  { id: "r1", name: "One", amount: "1", total: 1 },
  { id: "r2", name: "Two", amount: "2", total: 2 },
  { id: "r3", name: "Three", amount: "30", total: 30 },
  { id: "r4", name: "Four", amount: "40", total: 40 },
] as unknown as RowItem[];

const relation = (kind: string, direction: string) => ({
  kind,
  direction,
  targetTableId: "t2",
});
const client = {
  name: "client",
  fieldType: "relation_one_to_many",
  kind: "relation",
  relation: relation("one_to_many", "forward"),
} as unknown as CatalogColumn;
const lines = {
  name: "lines",
  fieldType: "relation_one_to_many",
  kind: "relation",
  relation: relation("one_to_many", "inverse"),
} as unknown as CatalogColumn;
const to = (...ids: string[]) => ids.map((id) => ({ id, label: `Row ${id}` }));
const orders = [
  { id: "r1", client: to("c1"), lines: to("l1", "l2") },
  { id: "r2", client: [], lines: to("l3") },
  { id: "r3", client: to("c3"), lines: [] },
] as unknown as RowItem[];

describe("the links of a range", () => {
  it("are emptied with the rest, a client's link back aside", () => {
    expect(clearUpdates(orders.slice(0, 1), [client, lines])).toEqual({
      updates: [{ rowId: "r1", values: { client: [], lines: [] } }],
      kept: new Map(),
    });
    expect(clearUpdates(orders, [client, lines], true)).toEqual({
      updates: ["r1", "r2", "r3"].map((rowId) => ({
        rowId,
        values: { client: [] },
      })),
      kept: new Map([[lines, "inCell"]]),
    });
  });

  it("are filled down, but for rows that go with one row only", () => {
    const { updates, kept } = fillDownUpdates(orders, [client, lines]);
    expect(updates).toEqual([
      { rowId: "r2", values: { client: to("c1") } },
      { rowId: "r3", values: { client: to("c1") } },
    ]);
    expect(kept).toEqual(new Map([[lines, "exclusive"]]));
  });

  it("repeat under a range as they follow each other in it", () => {
    expect(
      fillSeriesUpdates(
        orders.slice(0, 2),
        [orders[2], undefined],
        [client],
        "UTC",
      ).updates,
    ).toEqual([{ rowId: "r3", values: { client: to("c1") } }]);
    expect(
      fillSeriesUpdates([], orders, [client], "UTC").updates,
      "nothing to repeat",
    ).toEqual([]);
  });

  it("stay where an undo could not write them back", () => {
    const crowd = [
      {
        id: "r1",
        client: to(...Array.from({ length: 501 }, (_, n) => `x${String(n)}`)),
      },
    ] as unknown as RowItem[];
    expect(clearUpdates(crowd, [client])).toEqual({
      updates: [],
      kept: new Map([[client, "many"]]),
    });
  });
});

describe("clearUpdates", () => {
  it("empties the fields a person fills, in every row of the range", () => {
    expect(clearUpdates(rows.slice(0, 2), columns).updates).toEqual([
      { rowId: "r1", values: { name: null, amount: null } },
      { rowId: "r2", values: { name: null, amount: null } },
    ]);
  });

  it("writes nothing when the range holds only computed fields", () => {
    expect(clearUpdates(rows, columns.slice(2))).toEqual({
      updates: [],
      kept: new Map(),
    });
  });
});

describe("fillDownUpdates", () => {
  it("copies the first row's values to the rows under it", () => {
    expect(
      fillDownUpdates(rows.slice(0, 3), columns.slice(0, 1)).updates,
    ).toEqual([
      { rowId: "r2", values: { name: "One" } },
      { rowId: "r3", values: { name: "One" } },
    ]);
  });

  it("skips a row not read yet, and copies nothing without a first row", () => {
    expect(
      fillDownUpdates([rows[0], undefined, rows[2]], columns.slice(0, 1))
        .updates,
    ).toEqual([{ rowId: "r3", values: { name: "One" } }]);
    expect(fillDownUpdates([undefined, rows[1]], columns).updates).toEqual([]);
  });
});

describe("fillSeriesUpdates", () => {
  it("carries a series of numbers on, and repeats texts", () => {
    expect(
      fillSeriesUpdates(rows.slice(0, 2), rows.slice(2), columns, "UTC")
        .updates,
    ).toEqual([
      { rowId: "r3", values: { name: "One", amount: "3" } },
      { rowId: "r4", values: { name: "Two", amount: "4" } },
    ]);
  });

  it("skips a row not read yet, keeping the series' place", () => {
    expect(
      fillSeriesUpdates(rows.slice(0, 2), [undefined, rows[3]], columns, "UTC")
        .updates,
    ).toEqual([{ rowId: "r4", values: { name: "Two", amount: "4" } }]);
  });

  it("repeats cells that begin no series, and keeps to a field's own zone", () => {
    const cells = (values: unknown[]) =>
      values.map((due, index) => ({ id: `r${index}`, due })) as never[];
    const due = (config: object) =>
      [
        { name: "due", fieldType: "datetime", access: "write", config },
      ] as never[];
    const filled = (values: unknown[], config: object, zone: string) =>
      fillSeriesUpdates(
        cells(values),
        cells([null, null, null]),
        due(config),
        zone,
      ).updates.map(({ values: written }) => written.due);
    const before = ["2026-03-27T08:00:00Z", "2026-03-28T08:00:00Z"];
    expect(filled([before[0], null], {}, "UTC")).toEqual([
      before[0],
      null,
      before[0],
    ]);
    expect(filled(before, {}, "Europe/Paris")[0]).toBe("2026-03-29T07:00:00Z");
    expect(
      filled(before, { date: { timeZone: "UTC" } }, "Europe/Paris")[0],
    ).toBe("2026-03-29T08:00:00Z");
  });
});
