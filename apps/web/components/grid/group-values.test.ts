import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { groupLevels } from "./group-layout";
import { groupTakes, valuesForGroup, valuesToMove } from "./group-values";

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
  column("client", {
    kind: "links",
    fieldType: "relation_one_to_many",
    relation: {
      kind: "one_to_many",
      direction: "forward",
      targetTableId: "t2",
      inverseColumnId: null,
    },
    access: "write",
  }),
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

  it("leaves a required field of a new row to its default", () => {
    const strict = columns.map((item) =>
      item.name === "status" ? { ...item, required: true } : item,
    );
    const levels = levelsOf("status");
    expect(valuesForGroup([null], levels, strict)).toEqual({});
    expect(valuesForGroup(["Done"], levels, strict)).toEqual({
      status: "Done",
    });
    // A row there already says what it asks: the server refuses it.
    expect(
      valuesForGroup([null], levels, strict, row({ status: "Done" })),
    ).toEqual({ status: null });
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

  it("links a row to the one its group is of, or to none", () => {
    const levels = levelsOf("client");
    const acme = [{ id: "a1", label: "Acme" }];
    expect(valuesForGroup([acme], levels, columns)).toEqual({ client: acme });
    expect(valuesForGroup([null], levels, columns)).toEqual({ client: [] });
    const read = columns.map((item) =>
      item.name === "client" ? { ...item, access: "read" as const } : item,
    );
    expect(valuesForGroup([acme], levels, read)).toBeNull();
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

  it("takes a row to a linked row of the same name as its own", () => {
    const held = row({ client: [{ id: "a1", label: "Martin" }] });
    const other = [{ id: "a2", label: "Martin" }];
    expect(valuesToMove(held, [other], levelsOf("client"), columns)).toEqual({
      client: other,
    });
    // The one it is linked to, renamed since the row was read.
    expect(
      valuesToMove(
        held,
        [[{ id: "a1", label: "Martin & Co" }]],
        levelsOf("client"),
        columns,
      ),
    ).toEqual({});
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

  it("holds back no row that stays in a group no hand can set", () => {
    const by = levelsOf("total", "status");
    const held = row({ total: "1", status: "To do" });
    expect(valuesToMove(held, ["1", "Done"], by, columns)).toEqual({
      status: "Done",
    });
    expect(valuesToMove(held, ["1", "To do"], by, columns)).toEqual({});
    expect(valuesToMove(held, ["2", "To do"], by, columns)).toBeNull();
    const under = levelsOf("status", "total");
    expect(valuesToMove(held, ["Done", "1"], under, columns)).toEqual({
      status: "Done",
    });
  });

  it("moves no row into a group no hand can set", () => {
    expect(
      valuesToMove(row({ total: "1" }), ["2"], levelsOf("total"), columns),
    ).toBeNull();
  });
});

describe("groupTakes", () => {
  const owner = "4b0f2a3e-6c1d-4e8a-9f27-1d5c3b7a9e60";
  const fields = [
    column("status", {
      fieldType: "single_select",
      config: {
        options: [
          { name: "To do", color: "gray" },
          { name: "Done", color: "green" },
        ],
      },
    }),
    column("owner", { kind: "users", fieldType: "user" }),
    ...columns.filter(({ name }) => name === "client" || name === "total"),
  ];
  const held = row({ status: "To do", owner: null, client: [] });
  const goes = (name: string, value: unknown, asked = false) => {
    const all = fields.map((field) => ({ ...field, required: asked }));
    return groupTakes(
      held,
      [value],
      groupLevels([{ column: name }], all),
      all,
      [{ id: owner }],
    );
  };

  it("is one whose values the row's fields take", () => {
    expect(goes("status", "Done")).toBe(true);
    expect(goes("status", null)).toBe(true);
    expect(goes("owner", [owner])).toBe(true);
    expect(goes("client", [{ id: "a1", label: "Acme" }], true)).toBe(true);
  });

  it("is not that of an option the list has lost, nor of a computed field", () => {
    expect(goes("status", "Postponed")).toBe(false);
    expect(goes("total", "12")).toBe(false);
  });

  it("is not that of a person who has left the base", () => {
    expect(goes("owner", ["0d5e8c37-1f42-4b96-a7c8-52e9d1b60f34"])).toBe(false);
  });

  it("is not that of no value where the field asks for one", () => {
    expect(goes("status", null, true)).toBe(false);
    expect(goes("status", "Done", true)).toBe(true);
    // Empty already, it would stay so: nothing is written.
    expect(goes("client", null, true)).toBe(true);
  });
});
