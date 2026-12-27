import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { groupLevels } from "./group-layout";
import { valuesForGroup, valuesToMove } from "./group-values";

const column = (name: string, rest: Partial<CatalogColumn> = {}) =>
  ({
    name,
    label: name,
    kind: "text",
    fieldType: "text",
    config: {},
    ...rest,
  }) as CatalogColumn;

const columns = [
  column("status", { fieldType: "single_select" }),
  column("amount", { kind: "number", fieldType: "number" }),
  column("done", { kind: "boolean", fieldType: "boolean" }),
  column("seen", { kind: "datetime", fieldType: "datetime" }),
  column("due", { kind: "date", fieldType: "date" }),
  column("total", { fieldType: "formula" }),
  column("team", { fieldType: "relation_many_to_many" }),
  column("kept", { access: "read" }),
];
const levelsOf = (...names: string[]) =>
  groupLevels(
    names.map((name) => ({ column: name })),
    columns,
  );
const row = (values: Record<string, unknown>) =>
  ({ id: "r1", ...values }) as unknown as RowItem;

describe("valuesForGroup", () => {
  it("gives a row the value of each of its group's fields", () => {
    expect(
      valuesForGroup(["Done", "12.5"], levelsOf("status", "amount"), columns),
    ).toEqual({ status: "Done", amount: "12.5" });
    // An outer group's values are those of its own levels.
    expect(
      valuesForGroup(["Done"], levelsOf("status", "amount"), columns),
    ).toEqual({ status: "Done" });
  });

  it("says that a field is empty, so that no default fills it", () => {
    expect(valuesForGroup([null], levelsOf("status"), columns)).toEqual({
      status: null,
    });
    expect(valuesForGroup([undefined], levelsOf("due"), columns)).toEqual({
      due: null,
    });
    expect(valuesForGroup([false], levelsOf("done"), columns)).toEqual({
      done: false,
    });
  });

  it("puts an instant on the group's day, at the time the row had", () => {
    const levels = levelsOf("seen");
    const at = new Date(2026, 4, 3, 16, 20).toISOString();
    expect(
      valuesForGroup(["2026-05-20"], levels, columns, row({ seen: at })),
    ).toEqual({ seen: new Date(2026, 4, 20, 16, 20).toISOString() });
    expect(valuesForGroup(["2026-05-20"], levels, columns)).toEqual({
      seen: new Date(2026, 4, 20, 9).toISOString(),
    });
    expect(valuesForGroup(["2026-05-20"], levelsOf("due"), columns)).toEqual({
      due: "2026-05-20",
    });
  });

  it("keeps to the clock of a field that has its own zone", () => {
    const config = { date: { timeZone: "Asia/Tokyo" } };
    const kept = [
      column("seen", { kind: "datetime", fieldType: "datetime", config }),
    ];
    const levels = groupLevels([{ column: "seen" }], kept);
    // 01:20 on 4 May in Tokyo, still 3 May in most of the world.
    const held = row({ seen: "2026-05-03T16:20:00.000Z" });
    expect(valuesForGroup(["2026-05-20"], levels, kept, held)).toEqual({
      seen: "2026-05-19T16:20:00.000Z",
    });
    // The group it is in already asks nothing of it.
    expect(valuesToMove(held, ["2026-05-04"], levels, kept)).toEqual({});
  });

  it("refuses a group made by a field no hand can set", () => {
    for (const name of ["total", "team", "kept", "gone"]) {
      expect(
        valuesForGroup(["x", "y"], levelsOf("status", name), columns),
        name,
      ).toBeNull();
    }
  });
});

describe("valuesToMove", () => {
  const levels = levelsOf("status", "done");

  it("writes the fields that change group, and those alone", () => {
    const held = row({ status: "To do", done: null });
    expect(valuesToMove(held, ["Done", false], levels, columns)).toEqual({
      status: "Done",
    });
    expect(valuesToMove(held, ["Done", true], levels, columns)).toEqual({
      status: "Done",
      done: true,
    });
    // Dropped on an outer group's header: the inner level keeps its value.
    expect(valuesToMove(held, ["Done"], levels, columns)).toEqual({
      status: "Done",
    });
  });

  it("writes nothing for a row already in the group", () => {
    expect(
      valuesToMove(
        row({ status: "To do", done: null }),
        ["To do", false],
        levels,
        columns,
      ),
    ).toEqual({});
    expect(
      valuesToMove(
        row({ amount: "12.50" }),
        ["12.5"],
        levelsOf("amount"),
        columns,
      ),
    ).toEqual({});
    // Another time of the same day is the same group.
    expect(
      valuesToMove(
        row({ seen: new Date(2026, 4, 20, 16, 20).toISOString() }),
        ["2026-05-20"],
        levelsOf("seen"),
        columns,
      ),
    ).toEqual({});
  });

  it("moves no row into a group no hand can set", () => {
    expect(
      valuesToMove(row({ total: "1" }), ["2"], levelsOf("total"), columns),
    ).toBeNull();
  });
});
