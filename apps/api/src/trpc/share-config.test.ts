import {
  REMOVED_FIELD,
  visibleFormFields,
  type FilterKind,
  type ViewConfig,
} from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import {
  boardColumns,
  boardCounts,
  linkDates,
  linkGroups,
  linkKanban,
  placeRows,
  publicConfig,
} from "./share-config.js";

describe("a view's settings on a public link", () => {
  it("names no field the link does not show", () => {
    const config: ViewConfig = {
      fieldOrder: ["name", "salary"],
      hiddenFields: ["salary"],
      columnWidths: { name: 120, salary: 90 },
      titleColumn: "salary",
      stackColumn: "name",
      cardFields: ["name", "salary"],
    };
    const given = publicConfig(config, ["name"]);
    expect(JSON.stringify(given)).not.toContain("salary");
    expect(given).toEqual({
      fieldOrder: ["name"],
      columnWidths: { name: 120 },
      stackColumn: "name",
      cardFields: ["name"],
    });
  });

  it("names the link a timeline draws its arrows by only when it is shown", () => {
    const config: ViewConfig = { dependencyColumn: "after" };
    expect(publicConfig(config, ["name", "after"])).toEqual(config);
    expect(publicConfig(config, ["name"])).toEqual({});
  });

  it("opens a calendar and a timeline at the scale their maker chose", () => {
    const config: ViewConfig = { calendarScale: "week", timelineScale: "day" };
    expect(publicConfig(config, ["name"])).toEqual(config);
  });

  it("gives a form's sections, and nothing of what the link does not show", () => {
    const onSalary = {
      conjunction: "and" as const,
      conditions: [{ column: "salary", op: "gt" as const, value: 4200 }],
    };
    const given = publicConfig(
      {
        form: {
          fields: [
            { column: "salary" },
            { section: "a1", title: "More", page: true, showIf: onSalary },
            { column: "name" },
          ],
        },
      },
      ["name"],
    );
    expect(given.form?.fields).toEqual([
      { column: "hidden_1", hidden: true },
      {
        section: "a1",
        title: "More",
        page: true,
        showIf: {
          conjunction: "and",
          conditions: [{ column: "hidden_1", op: "is_not_empty" }],
        },
      },
      { column: "name" },
    ]);
  });

  it("keeps to itself how many answers a form takes", () => {
    expect(
      publicConfig({ form: { title: "Ask", maxAnswers: 40 } }, ["name"]),
    ).toEqual({ form: { title: "Ask" } });
  });

  it("keeps a form's endings to itself, whatever the form lists", () => {
    const endings = [{ ending: "a1", successMessage: "You are not eligible" }];
    expect(publicConfig({ form: { title: "Ask", endings } }, ["name"])).toEqual(
      { form: { title: "Ask" } },
    );
    expect(
      publicConfig({ form: { endings, fields: [{ column: "name" }] } }, [
        "name",
      ]),
    ).toEqual({ form: { fields: [{ column: "name" }] } });
  });

  it("does not give a link the format rules", () => {
    const given = publicConfig(
      {
        fieldOrder: ["tension"],
        format: [
          {
            filter: {
              conjunction: "and",
              conditions: [{ column: "tension", op: "gte", value: 14 }],
            },
            fields: ["tension"],
            style: { fill: "red" },
          },
        ],
      },
      ["tension"],
    );
    expect(given).toEqual({ fieldOrder: ["tension"] });
    expect(JSON.stringify(given)).not.toContain("14");
  });

  it("keeps what it shows as it is", () => {
    const config: ViewConfig = {
      fieldOrder: ["name", "city"],
      titleColumn: "city",
    };
    expect(publicConfig(config, ["name", "city"])).toEqual(config);
  });

  it("gives nothing of a condition on a field the link does not show", () => {
    const given = publicConfig(
      {
        form: {
          fields: [
            { column: "salary", hidden: true },
            { column: "name" },
            {
              column: "note",
              showIf: {
                conjunction: "and",
                conditions: [
                  { column: "salary", op: "gt", value: 91234 },
                  { column: "name", op: "is", value: "Ada" },
                ],
              },
            },
          ],
        },
      },
      ["name", "note"],
    );
    const text = JSON.stringify(given);
    expect(text).not.toContain("91234");
    expect(text).not.toContain('"gt"');
    // A condition on a field it shows stays as it is.
    expect(text).toContain('"value":"Ada"');
  });

  it("masks a form's hidden field and reaches the server's answer", () => {
    const fields = [
      { column: "salary", label: "Salary band", hidden: true },
      { column: "name" },
      {
        column: "note",
        showIf: {
          conjunction: "and" as const,
          conditions: [
            { column: "salary", op: "is_not_empty" as const },
            { column: "name", op: "is_not_empty" as const },
          ],
        },
      },
    ];
    const given = publicConfig({ form: { fields } }, ["name", "note"]);
    expect(JSON.stringify(given)).not.toMatch(/salary/i);
    // What a browser knows: the kinds of the fields the link shows.
    const context = {
      timeZone: "UTC",
      weekStart: undefined,
      kinds: new Map<string, FilterKind>([
        ["name", "text"],
        ["note", "text"],
      ]),
    };
    const answers = { name: "Ada", salary: "kept" };
    expect(
      visibleFormFields(given.form?.fields ?? [], answers, context),
    ).toEqual(visibleFormFields(fields, answers, context));
  });

  it("keeps the mark of a condition on a field deleted for good, so the browser hides as the server does", () => {
    const fields = [
      { column: "name" },
      {
        column: "note",
        showIf: {
          conjunction: "and" as const,
          conditions: [
            { column: REMOVED_FIELD, op: "is" as const, value: "Panne" },
          ],
        },
      },
    ];
    const given = publicConfig({ form: { fields } }, ["name", "note"]);
    expect(given.form?.fields?.[1]).toEqual({
      column: "note",
      showIf: {
        conjunction: "and",
        conditions: [{ column: REMOVED_FIELD, op: "is_not_empty" }],
      },
    });
    const context = {
      timeZone: "UTC",
      weekStart: undefined,
      kinds: new Map<string, FilterKind>([["name", "text"]]),
    };
    expect(
      visibleFormFields(given.form?.fields ?? [], { name: "Ada" }, context),
    ).toEqual(["name"]);
  });
});

describe("the dates a link places its rows by", () => {
  const columns = [
    { name: "title", kind: "text" },
    { name: "starts", kind: "date" },
    { name: "ends", kind: "datetime" },
    // Kept in TableurDB beside a client's rows.
    { name: "kept", kind: "date", controlPlane: true },
  ];
  const every = columns.map((column) => column.name);

  it("are the view's own, and its first date when it names none", () => {
    expect(
      linkDates(
        "calendar",
        { startColumn: "ends", endColumn: "starts" },
        columns,
        every,
      ),
    ).toEqual({ start: "ends", end: "starts", ordered: false });
    expect(linkDates("calendar", {}, columns, every)).toEqual({
      start: "starts",
      ordered: false,
    });
  });

  it("are a timeline's as they are a calendar's", () => {
    const config = { startColumn: "starts", endColumn: "ends" };
    expect(linkDates("timeline", config, columns, every)).toEqual({
      start: "starts",
      end: "ends",
      ordered: false,
    });
    expect(linkDates("timeline", config, columns, ["title"])).toBeNull();
  });

  it("are none for another kind of view, or a table without a date", () => {
    expect(
      linkDates("kanban", { startColumn: "starts" }, columns, every),
    ).toBeNull();
    expect(
      linkDates("calendar", {}, [{ name: "title", kind: "text" }], ["title"]),
    ).toBeNull();
  });

  it("are none when the link does not show the date, never another date in its place", () => {
    expect(
      linkDates("calendar", { startColumn: "starts" }, columns, [
        "title",
        "ends",
      ]),
    ).toBeNull();
  });

  it("leave out an end the link does not show, or that is the start itself", () => {
    expect(
      linkDates(
        "calendar",
        { startColumn: "starts", endColumn: "ends" },
        columns,
        ["title", "starts"],
      ),
    ).toEqual({ start: "starts", ordered: false });
    expect(
      linkDates(
        "calendar",
        { startColumn: "starts", endColumn: "starts" },
        columns,
        every,
      ),
    ).toEqual({ start: "starts", ordered: false });
  });

  it("take no date kept beside a client's rows, as the app's calendar takes none", () => {
    expect(
      linkDates("calendar", { startColumn: "kept" }, columns, every),
    ).toEqual({ start: "starts", ordered: false });
  });

  it("say that the view orders its rows", () => {
    expect(
      linkDates(
        "calendar",
        { sort: [{ column: "title", direction: "asc" }] },
        columns,
        every,
      ),
    ).toEqual({ start: "starts", ordered: true });
  });
});

describe("the field a link's board stacks its cards by", () => {
  const columns = [
    { name: "title", fieldType: "text" },
    { name: "tags", fieldType: "multi_select" },
    { name: "stage", fieldType: "single_select" },
    { name: "size", fieldType: "single_select" },
    { name: "state", fieldType: "row_state" },
    // Kept in TableurDB beside a client's rows.
    { name: "kept", fieldType: "single_select", controlPlane: true },
  ];
  const every = columns.map((column) => column.name);

  it("is the view's own, and its first list of one option when it names none", () => {
    expect(
      linkKanban("kanban", { stackColumn: "size" }, columns, every),
    ).toEqual({
      stack: "size",
      byLinkedRow: false,
      hideEmpty: false,
      lane: null,
    });
    expect(linkKanban("kanban", {}, columns, every)).toEqual({
      stack: "stage",
      byLinkedRow: false,
      hideEmpty: false,
      lane: null,
    });
  });

  it("says that its view leaves the empty stacks out", () => {
    expect(
      linkKanban("kanban", { hideEmptyStacks: true }, columns, every),
    ).toEqual({
      stack: "stage",
      byLinkedRow: false,
      hideEmpty: true,
      lane: null,
    });
  });

  it("is none for another kind of view, or a table without a list", () => {
    expect(
      linkKanban("grid", { stackColumn: "stage" }, columns, every),
    ).toBeNull();
    expect(
      linkKanban("calendar", { stackColumn: "stage" }, columns, every),
    ).toBeNull();
    expect(
      linkKanban(
        "kanban",
        {},
        [{ name: "title", fieldType: "text" }],
        ["title"],
      ),
    ).toBeNull();
  });

  it("is none when the link does not show the field, never another list in its place", () => {
    expect(
      linkKanban("kanban", { stackColumn: "stage" }, columns, [
        "title",
        "size",
      ]),
    ).toBeNull();
    // Unnamed, the board stacks by its table's first list: hidden, it
    // leaves no board either.
    expect(linkKanban("kanban", {}, columns, ["title", "size"])).toBeNull();
  });

  it("is none for a board stacked by the rows' state, whose steps a link does not tell", () => {
    expect(
      linkKanban("kanban", { stackColumn: "state" }, columns, every),
    ).toBeNull();
    expect(
      linkKanban(
        "kanban",
        {},
        [
          { name: "title", fieldType: "text" },
          { name: "state", fieldType: "row_state" },
        ],
        ["title", "state"],
      ),
    ).toBeNull();
  });

  it("is a link to one row, and nothing that names people or holds several", () => {
    const more = [
      { name: "title", fieldType: "text", kind: "text" },
      {
        name: "owner",
        fieldType: "user",
        kind: "users",
        holds: "people" as const,
      },
      {
        name: "client",
        fieldType: "relation_one_to_many",
        kind: "links",
        relation: { kind: "one_to_many", direction: "forward" },
      },
      {
        name: "parts",
        fieldType: "relation_many_to_many",
        kind: "links",
        relation: { kind: "many_to_many", direction: "forward" },
      },
      { name: "tags", fieldType: "multi_select", kind: "options" },
      { name: "sent", fieldType: "checkbox", kind: "boolean" },
    ];
    const all = more.map((column) => column.name);
    const board = (stackColumn: string) =>
      linkKanban("kanban", { stackColumn }, more, all);
    expect(board("client")).toEqual({
      stack: "client",
      byLinkedRow: true,
      hideEmpty: false,
      lane: null,
    });
    expect(board("title")?.stack).toBe("title");
    for (const name of ["owner", "parts", "tags", "sent"]) {
      expect(board(name)).toBeNull();
    }
    // Unnamed, the app's board stacks these by the first of them, a person.
    expect(linkKanban("kanban", {}, more, all)).toBeNull();
  });

  it("has the lanes of its maker's board, while the link shows their field", () => {
    const more = [
      ...columns,
      {
        name: "owner",
        fieldType: "user",
        kind: "users",
        holds: "people" as const,
      },
      {
        name: "client",
        fieldType: "relation_one_to_many",
        kind: "links",
        relation: { kind: "one_to_many", direction: "forward" },
      },
    ];
    const all = more.map((column) => column.name);
    const laneOf = (laneColumn: string, fields = all) => {
      const board = linkKanban(
        "kanban",
        { stackColumn: "stage", laneColumn },
        more,
        fields,
      );
      // Lanes that are not told leave the board its stacks.
      expect(board?.stack).toBe("stage");
      return board?.lane;
    };
    expect(laneOf("size")).toEqual({ column: "size", byLinkedRow: false });
    expect(laneOf("client")).toEqual({ column: "client", byLinkedRow: true });
    expect(laneOf("size", ["title", "stage"])).toBeNull();
    // A link names no one, nor the steps of a circuit; one field does not go
    // both ways.
    for (const name of ["owner", "state", "stage", "tags", "gone"]) {
      expect(laneOf(name)).toBeNull();
    }
  });

  it("takes no list kept beside a client's rows, as the app's board takes none", () => {
    expect(
      linkKanban("kanban", { stackColumn: "kept" }, columns, every),
    ).toEqual({
      stack: "stage",
      byLinkedRow: false,
      hideEmpty: false,
      lane: null,
    });
  });
});

describe("the fields a board's link shows", () => {
  const list = (name: string, ...options: string[]) => ({
    name,
    fieldType: "single_select",
    config: { options: options.map((option) => ({ name: option })) },
    options,
    states: null,
  });
  const columns = [
    { ...list("title"), fieldType: "text", config: {}, options: null },
    list("stage", "To do", "Done"),
    list("size", "Done", "Small"),
    { ...list("tags", "Red", "Blue"), fieldType: "multi_select" },
    {
      ...list("state"),
      fieldType: "row_state",
      config: {},
      options: null,
      states: [{ key: "open" }, { key: "refused" }],
    },
  ];
  const keeps = (
    column: string,
    op: "is_any_of" | "is_none_of",
    ...value: string[]
  ) => ({
    conjunction: "and" as const,
    conditions: [
      { column, op, value },
      // What another field says settles none of them.
      { column: "title", op: "is" as const, value: "Ash" },
    ],
  });
  /** What the link tells of a field's values, by the board's settings. */
  const told = (
    name: string,
    config: Parameters<typeof boardColumns>[1],
    viewType = "kanban",
  ) => {
    const column = boardColumns(viewType, config, columns, columns).find(
      (item) => item.name === name,
    );
    const { options = [] } = column?.config as {
      options?: { name: string }[];
    };
    expect(options.map((option) => option.name)).toEqual(column?.options ?? []);
    return column?.options ?? column?.states?.map(({ key }) => key);
  };

  it("leave out the options, and the states, its filter keeps every row out of", () => {
    const filter = keeps("stage", "is_none_of", "Done");
    expect(told("stage", { filter })).toEqual(["To do"]);
    // Another list says what it always does, an option of that name included.
    expect(told("size", { filter })).toEqual(["Done", "Small"]);
    expect(
      told("stage", { filter: keeps("stage", "is_any_of", "Done") }),
    ).toEqual(["Done"]);
    expect(
      told("state", {
        stackColumn: "state",
        filter: keeps("state", "is_none_of", "refused"),
      }),
    ).toEqual(["open"]);
  });

  it("leave out those of its lanes too, a lane hidden from its head", () => {
    const filter = {
      conjunction: "and" as const,
      conditions: [
        ...keeps("stage", "is_none_of", "Done").conditions,
        ...keeps("size", "is_none_of", "Small").conditions,
      ],
    };
    const config = { stackColumn: "stage", laneColumn: "size", filter };
    expect(told("size", config)).toEqual(["Done"]);
    expect(told("stage", config)).toEqual(["To do"]);
    // Without lanes, its field says what it always does.
    expect(told("size", { ...config, laneColumn: undefined })).toEqual([
      "Done",
      "Small",
    ]);
  });

  it("keep them all on a board that hides none, and on another kind of view", () => {
    const all = ["To do", "Done"];
    const filter = keeps("stage", "is_none_of", "Done");
    expect(told("stage", {})).toEqual(all);
    expect(
      told("stage", { filter: keeps("size", "is_any_of", "Small") }),
    ).toEqual(all);
    expect(told("stage", { filter, filtersDisabled: true })).toEqual(all);
    expect(told("stage", { stackColumn: "size", filter })).toEqual(all);
    // A row kept for one of its tags has others.
    expect(
      told("tags", {
        stackColumn: "tags",
        filter: keeps("tags", "is_any_of", "Red"),
      }),
    ).toEqual(["Red", "Blue"]);
    expect(told("stage", { filter }, "gallery")).toEqual(all);
  });
});

describe("the fields a link's rows are grouped by", () => {
  const columns = [
    { name: "title", fieldType: "text" },
    { name: "stage", fieldType: "single_select" },
    { name: "due", fieldType: "date" },
    { name: "state", fieldType: "row_state" },
    { name: "owner", fieldType: "user", holds: "people" as const },
    { name: "place", fieldType: "place", noGroup: true },
    { name: "kept", fieldType: "single_select", controlPlane: true },
  ];
  const every = columns.map((column) => column.name);
  const by = (...names: string[]) => ({
    groupBy: names.map((column) => ({ column, direction: "desc" as const })),
  });
  const kept = (names: string[], fields = every, viewType = "grid") =>
    linkGroups(viewType, by(...names), columns, fields).map(
      (group) => group.column,
    );

  it("are the view's own, in its order and its directions", () => {
    expect(linkGroups("grid", by("stage", "due"), columns, every)).toEqual([
      { column: "stage", direction: "desc" },
      { column: "due", direction: "desc" },
    ]);
    expect(kept(["due"], every, "gallery")).toEqual(["due"]);
    expect(kept(["due"], every, "timeline")).toEqual(["due"]);
    expect(linkGroups("grid", {}, columns, every)).toEqual([]);
  });

  it("leave out a field the link does not show, and keep the others", () => {
    expect(kept(["stage", "due"], ["title", "due"])).toEqual(["due"]);
    expect(kept(["stage"], ["title"])).toEqual([]);
  });

  it("leave out the rows' state, people, and what the app does not group by", () => {
    expect(kept(["state", "owner", "place", "kept", "gone", "stage"])).toEqual([
      "stage",
    ]);
  });

  it("are none for a view that draws no groups", () => {
    for (const viewType of ["kanban", "calendar", "list", "map", "form"]) {
      expect(kept(["stage"], every, viewType)).toEqual([]);
    }
  });
});

/** A board's groups as a read counts them, each by its values. */
const counted = (...groups: [count: number, ...keys: unknown[]][]) =>
  groups.map(([count, ...keys]) => ({ keys, depth: keys.length, count }));

describe("a link's board counted", () => {
  const stacks = (...groups: Parameters<typeof counted>) =>
    boardCounts(counted(...groups), false).stacks;

  it("gives each stack's rows by its value, in the order read", () => {
    expect(stacks([2, "Doing"], [1, "Done"])).toEqual([
      { value: "Doing", label: "Doing", count: 2 },
      { value: "Done", label: "Done", count: 1 },
    ]);
    expect(boardCounts([], false)).toEqual({
      stacks: [],
      lanes: [],
      places: [],
      untold: false,
    });
  });

  it("counts as one stack the rows whose field holds nothing, however it is kept", () => {
    expect(stacks([3, null], [2, ""], [1, "Done"])).toEqual([
      { value: "", label: "", count: 5 },
      { value: "Done", label: "Done", count: 1 },
    ]);
  });
});

describe("a link's board counted in lanes", () => {
  const north = [{ id: "a1", label: "Martin" }];
  const south = [{ id: "a2", label: "Martin" }];
  const groups = counted(
    [3, north],
    [2, north, "Doing"],
    [1, north, null],
    [4, south],
    [4, south, "Doing"],
    [5, []],
    [5, [], ""],
  );
  const all = {
    stacks: [
      { value: "Doing", label: "Doing", count: 6 },
      { value: "", label: "", count: 6 },
    ],
    lanes: [
      { value: "a1", label: "Martin", count: 3 },
      { value: "a2", label: "Martin", count: 4 },
      { value: "", label: "", count: 5 },
    ],
    places: [
      { lane: "a1", stack: "Doing", count: 2 },
      { lane: "a1", stack: "", count: 1 },
      { lane: "a2", stack: "Doing", count: 4 },
      { lane: "", stack: "", count: 5 },
    ],
  };

  it("gives each lane's rows, each stack's in it, and each stack's in all", () => {
    expect(boardCounts(groups, true)).toEqual({ ...all, untold: false });
  });

  it("leaves out the lane where the read stopped, and says that some are missing", () => {
    expect(boardCounts(groups.slice(0, 5), true, 5)).toEqual({
      stacks: [
        { value: "Doing", label: "Doing", count: 2 },
        { value: "", label: "", count: 1 },
      ],
      lanes: all.lanes.slice(0, 1),
      places: all.places.slice(0, 2),
      untold: true,
    });
    // The only one is kept, as far as it was told.
    expect(boardCounts(groups.slice(0, 2), true, 2)).toMatchObject({
      lanes: all.lanes.slice(0, 1),
      places: all.places.slice(0, 1),
      untold: true,
    });
  });
});

describe("the rows of one stack of a link's board", () => {
  const stage = { stack: "stage", byLinkedRow: false, lane: null };
  const client = { column: "client", byLinkedRow: true };
  const conditions = (...asked: Parameters<typeof placeRows>) => {
    const { conjunction, conditions } = placeRows(...asked);
    expect(conjunction).toBe("and");
    return conditions;
  };

  it("are those that hold the stack's value, or nothing for the stack of none", () => {
    expect(conditions(stage, { stack: "Doing" })).toEqual([
      { column: "stage", op: "is", value: "Doing" },
    ]);
    expect(conditions(stage, { stack: "" })).toEqual([
      { column: "stage", op: "is_empty" },
    ]);
  });

  it("are those linked to the stack's row, told by its key and not its name", () => {
    const board = { stack: "client", byLinkedRow: true, lane: null };
    expect(conditions(board, { stack: "a2" })).toEqual([
      { column: "client", op: "has_any_of", value: ["a2"] },
    ]);
    expect(conditions(board, { stack: "" })).toEqual([
      { column: "client", op: "is_empty" },
    ]);
  });

  it("are those of one lane alone where the board has some", () => {
    const laned = { ...stage, lane: client };
    expect(conditions(laned, { stack: "Doing", lane: "a1" })).toEqual([
      { column: "stage", op: "is", value: "Doing" },
      { column: "client", op: "has_any_of", value: ["a1"] },
    ]);
    expect(conditions(laned, { stack: "", lane: "" })).toEqual([
      { column: "stage", op: "is_empty" },
      { column: "client", op: "is_empty" },
    ]);
  });
});
