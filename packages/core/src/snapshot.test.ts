import { describe, expect, it } from "vitest";
import { MAX_TABLE_FIELDS } from "./limits";
import { PERMISSIONS } from "./rbac";
import {
  assertArchiveWeight,
  MAX_SNAPSHOT_ARCHIVE_BYTES,
  MAX_SNAPSHOT_INFLATED_BYTES,
  MAX_SNAPSHOT_LINKS,
  MAX_SNAPSHOT_VIEWS,
  ROW_STATE_KEY,
  SNAPSHOT_ENTRY,
  SNAPSHOT_KEPT_VERSION,
  SNAPSHOT_KIND,
  SNAPSHOT_VERSION,
  baseSnapshotSchema,
  claimsRowState,
  duplicateBaseInputSchema,
  duplicateBaseJobInputSchema,
  exportSnapshotJobInputSchema,
  importSnapshotJobInputSchema,
  ownSnapshotLineSchema,
  snapshotCommentSchema,
  snapshotCommentsEntry,
  snapshotFilename,
  snapshotLineCells,
  snapshotLineField,
  snapshotLineSchema,
  snapshotRowCount,
  snapshotRowsEntry,
  snapshotSummary,
  writeSnapshotLine,
} from "./snapshot";

const id = "0b5c4f3e-8a5e-4c43-9f61-2d4b8d1c7a10";

/** A version 2 snapshot: its rows inside the JSON. */
const minimal = {
  kind: SNAPSHOT_KIND,
  version: 2,
  base: { name: "Demo" },
  tables: [
    {
      key: "contacts",
      name: "Contacts",
      columns: [
        { label: "Nom", fieldType: "text" as const },
        { label: "Email", fieldType: "email" as const },
      ],
      views: [],
      rows: [{ __id: "r1", nom: "Ada", email: "ada@example.com" }],
    },
  ],
  links: [],
  computed: [],
};

describe("baseSnapshotSchema", () => {
  it("accepts a minimal portable base", () => {
    const parsed = baseSnapshotSchema.parse(minimal);
    expect(parsed.tables[0]?.key).toBe("contacts");
    expect(parsed.tables[0]?.rows).toHaveLength(1);
  });

  it("reads a number that refused negatives, from an older file, as one whose smallest value is 0", () => {
    const parsed = baseSnapshotSchema.parse({
      ...minimal,
      tables: [
        {
          ...minimal.tables[0],
          columns: [
            { label: "Nom", fieldType: "text" },
            {
              label: "Stock",
              fieldType: "number",
              config: { nonNegative: true },
            },
          ],
        },
      ],
    });
    expect(parsed.tables[0]?.columns[1]?.config).toEqual({ min: "0" });
  });

  it("takes as many fields, views and links as a base may hold, and no more", () => {
    const base = (count: { fields: number; views: number; links: number }) =>
      baseSnapshotSchema.safeParse({
        ...minimal,
        tables: [
          {
            ...minimal.tables[0],
            columns: Array.from({ length: count.fields }, (_, index) => ({
              label: `F${String(index)}`,
              fieldType: "text",
            })),
            views: Array.from({ length: count.views }, (_, index) => ({
              name: `View ${String(index)}`,
              viewType: "grid",
              config: {},
            })),
          },
        ],
        links: Array.from({ length: count.links }, () => ({
          from: "contacts",
          to: "contacts",
          label: "Knows",
          inverseLabel: "Known by",
          multiple: true,
        })),
      }).success;
    const most = {
      fields: MAX_TABLE_FIELDS,
      views: MAX_SNAPSHOT_VIEWS,
      links: MAX_SNAPSHOT_LINKS,
    };
    expect(base(most)).toBe(true);
    for (const key of ["fields", "views", "links"] as const) {
      expect(base({ ...most, [key]: most[key] + 1 }), key).toBe(false);
    }
  });

  it("takes groups' roles in an instance's own copy only, where they keep their ids", () => {
    const group = "4f1c2b9e-2f6a-4c3e-9b1d-7e8f9a0b1c2d";
    const kept = {
      ...minimal,
      version: SNAPSHOT_KEPT_VERSION,
      groups: [{ group, role: "viewer" }],
      tables: minimal.tables.map((table) => ({
        ...table,
        rows: undefined,
        groups: [
          {
            group,
            role: "editor",
            rowFilter: { conjunction: "and", conditions: [] },
            columns: [{ column: "email", access: "hide" }],
          },
        ],
      })),
    };
    expect(baseSnapshotSchema.safeParse(kept).success).toBe(true);
    // A portable file names no group: they mean nothing elsewhere.
    expect(
      baseSnapshotSchema.safeParse({ ...kept, version: SNAPSHOT_VERSION })
        .success,
    ).toBe(false);
    expect(
      baseSnapshotSchema.safeParse({
        ...minimal,
        groups: [{ group, role: "viewer" }],
      }).success,
    ).toBe(false);
    expect(
      baseSnapshotSchema.safeParse({
        ...kept,
        groups: [{ group: "not-an-id", role: "viewer" }],
      }).success,
    ).toBe(false);
  });

  it("refuses a wrong kind or version", () => {
    expect(
      baseSnapshotSchema.safeParse({ ...minimal, kind: "other" }).success,
    ).toBe(false);
    expect(
      baseSnapshotSchema.safeParse({ ...minimal, version: 4 }).success,
    ).toBe(false);
    // Files written before members and attachments still import.
    expect(
      baseSnapshotSchema.safeParse({ ...minimal, version: 1 }).success,
    ).toBe(true);
  });

  it("carries members, people by email, and attachment files (version 2)", () => {
    const table = minimal.tables[0];
    if (!table) throw new Error("no table");
    const withFiles = {
      ...minimal,
      version: 2,
      members: [{ email: "ada@example.com", role: "editor" }],
      files: [
        { id: "attA", name: "plan.pdf", size: 12, sha256: "a".repeat(64) },
      ],
      tables: [
        {
          ...table,
          rows: [
            {
              __id: "r1",
              docs: [{ file: "attA", name: "plan.pdf" }],
              who: ["ada@example.com"],
            },
          ],
        },
      ],
    };
    expect(baseSnapshotSchema.safeParse(withFiles).success).toBe(true);
    expect(
      baseSnapshotSchema.safeParse({
        ...withFiles,
        files: [{ id: "../x", name: "x", size: 1, sha256: "a".repeat(64) }],
      }).success,
    ).toBe(false);
    expect(
      baseSnapshotSchema.safeParse({
        ...withFiles,
        members: [{ email: "ada@example.com", role: "admin" }],
      }).success,
    ).toBe(false);
  });

  it("keeps the folders a base holds its tables in", () => {
    const [table] = minimal.tables;
    const inFolder = (folder: string) => ({
      ...minimal,
      tables: [{ ...table, folder }],
    });
    const parsed = baseSnapshotSchema.parse({
      ...inFolder("Clients"),
      // In their order, an empty one included.
      folders: [{ name: "Archive" }, { name: "Clients" }],
    });
    expect(parsed.folders?.map((folder) => folder.name)).toEqual([
      "Archive",
      "Clients",
    ]);
    expect(parsed.tables[0]?.folder).toBe("Clients");
    // A base without folders says nothing of them.
    expect(baseSnapshotSchema.parse(minimal).folders).toBeUndefined();
    // A table sits in a folder the snapshot lists, each named once.
    expect(baseSnapshotSchema.safeParse(inFolder("Clients")).success).toBe(
      false,
    );
    expect(
      baseSnapshotSchema.safeParse({
        ...inFolder("Clients"),
        folders: [{ name: "Archive" }],
      }).success,
    ).toBe(false);
    expect(
      baseSnapshotSchema.safeParse({
        ...minimal,
        folders: [{ name: "Clients" }, { name: "Clients" }],
      }).success,
    ).toBe(false);
  });

  it("keeps a base's dashboards, each widget naming its table and its view", () => {
    const [table] = minimal.tables;
    if (!table) throw new Error("no table");
    const viewed = {
      ...minimal,
      tables: [
        {
          ...table,
          views: [
            { name: "Grid", viewType: "grid" as const },
            { name: "Recent", viewType: "grid" as const },
          ],
        },
      ],
    };
    const widget = {
      title: "Contacts",
      kind: "metric" as const,
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      // The table by its key, the view by its rank among the table's.
      table: "contacts",
      view: 1,
      config: { column: "nom", fn: "count_all" },
    };
    // One that reads no table names none.
    const text = {
      title: "Before tax",
      kind: "text" as const,
      ...{ x: 0, y: 3, w: 12, h: 1 },
      config: { text: "All of it." },
    };
    const board = (widgets: unknown[], more: object = {}) => ({
      ...viewed,
      dashboards: [{ name: "Overview", widgets, ...more }],
    });
    const parsed = baseSnapshotSchema.parse(
      board(
        [
          widget,
          {
            ...widget,
            title: "By email",
            kind: "chart",
            view: undefined,
            config: { groupBy: "email", fn: "count_all", chartType: "bar" },
          },
          { ...widget, title: "Rows", kind: "view_embed", config: {} },
          text,
        ],
        // Two it could not hold: a client's table, a view of one person.
        { description: "The week", left: 2 },
      ),
    );
    expect(parsed.dashboards?.[0]?.widgets.map((item) => item.title)).toEqual([
      "Contacts",
      "By email",
      "Rows",
      "Before tax",
    ]);
    expect(parsed.dashboards?.[0]?.left).toBe(2);
    // A base without dashboards says nothing of them.
    expect(baseSnapshotSchema.parse(minimal).dashboards).toBeUndefined();
    // One without a widget is a dashboard still.
    expect(baseSnapshotSchema.safeParse(board([])).success).toBe(true);

    const refused = (widgets: unknown[]) =>
      baseSnapshotSchema.safeParse(board(widgets)).success;
    // A table the snapshot does not list, a view past the table's last.
    expect(refused([{ ...widget, table: "orders" }])).toBe(false);
    expect(refused([{ ...widget, view: 2 }])).toBe(false);
    expect(refused([{ ...widget, table: undefined }])).toBe(false);
    expect(refused([{ ...widget, h: 1 }])).toBe(false);
    expect(refused([{ ...text, table: "contacts" }])).toBe(false);
    expect(refused([{ ...text, view: 0 }])).toBe(false);
    // Settings its kind does not read with: a figure needs its field,
    // rows drawn need their view, and an id of another base is no key.
    expect(refused([{ ...widget, config: { fn: "count_all" } }])).toBe(false);
    expect(
      refused([{ ...widget, kind: "view_embed", view: undefined, config: {} }]),
    ).toBe(false);
    expect(
      refused([{ ...widget, config: { ...widget.config, tableId: id } }]),
    ).toBe(false);
    expect(
      refused([{ ...widget, config: { ...widget.config, viewId: id } }]),
    ).toBe(false);
    // A base names each dashboard once.
    expect(
      baseSnapshotSchema.safeParse({
        ...viewed,
        dashboards: [
          { name: "Overview", widgets: [] },
          { name: "Overview", widgets: [] },
        ],
      }).success,
    ).toBe(false);
  });

  it("carries a view's setting that no longer reads, so a copy shows no more", () => {
    const view = (config: unknown) => ({
      ...minimal,
      tables: [
        {
          ...minimal.tables[0],
          views: [{ name: "Open", viewType: "grid", config }],
        },
      ],
    });
    const unreadable = { filter: { conjunction: "and", conditions: "x" } };
    const parsed = baseSnapshotSchema.parse(view({ unreadable }));
    expect(parsed.tables[0]?.views[0]?.config?.unreadable).toEqual(unreadable);
    expect(
      baseSnapshotSchema.safeParse(view({ unreadable: { sort: [] } })).success,
    ).toBe(false);
    expect(baseSnapshotSchema.safeParse(view({ extra: true })).success).toBe(
      false,
    );
  });

  it("refuses unknown keys and empty tables", () => {
    expect(
      baseSnapshotSchema.safeParse({ ...minimal, extra: true }).success,
    ).toBe(false);
    expect(
      baseSnapshotSchema.safeParse({ ...minimal, tables: [] }).success,
    ).toBe(false);
  });

  it("refuses a link or a lookup that names a table it does not list", () => {
    const link = (from: string, to: string) => ({
      ...minimal,
      links: [
        {
          from,
          to,
          name: "l",
          label: "L",
          inverseLabel: "R",
          multiple: true,
          links: [{ from: "r1", to: ["r1"] }],
        },
      ],
    });
    expect(
      baseSnapshotSchema.safeParse(link("contacts", "contacts")).success,
    ).toBe(true);
    expect(
      baseSnapshotSchema.safeParse(link("contacts", "missing")).success,
    ).toBe(false);
    expect(
      baseSnapshotSchema.safeParse(link("missing", "contacts")).success,
    ).toBe(false);
    const lookup = {
      ...link("contacts", "contacts"),
      computed: [
        { table: "missing", label: "N", relation: "l", target: "nom" },
      ],
    };
    expect(baseSnapshotSchema.safeParse(lookup).success).toBe(false);
  });
});

describe("what a field says of itself, and the rows it reads or offers", () => {
  const condition = {
    conjunction: "and",
    conditions: [{ column: "name", op: "is_not_empty" }],
  };
  const withFields = (
    link: Record<string, unknown> = {},
    computed: Record<string, unknown> = {},
  ) => ({
    ...minimal,
    tables: minimal.tables.map((table) => ({
      ...table,
      views: [{ name: "All", viewType: "grid", locked: true }],
      order: ["boss", "name"],
    })),
    links: [
      {
        from: "contacts",
        to: "contacts",
        name: "boss",
        label: "Boss",
        inverseLabel: "Team",
        multiple: false,
        ...link,
      },
    ],
    computed: [
      {
        table: "contacts",
        label: "Boss's name",
        relation: "boss",
        target: "name",
        ...computed,
      },
    ],
  });

  it("travels with a link, a lookup and a rollup", () => {
    const link = {
      description: "Who leads them",
      selectFrom: { view: 0 },
      inverseDescription: "Whom they lead",
      inverseSelectFrom: { filter: condition },
    };
    const computed = {
      fn: "count",
      description: "How many",
      filter: condition,
      number: { precision: 2 },
    };
    const parsed = baseSnapshotSchema.parse(withFields(link, computed));
    expect(parsed.links[0]).toMatchObject(link);
    expect(parsed.computed[0]).toMatchObject(computed);
    expect(parsed.tables[0]).toMatchObject({
      order: ["boss", "name"],
      views: [{ locked: true }],
    });
  });

  it("refuses a view the linked table does not list, and an id of another base", () => {
    for (const link of [
      { selectFrom: { view: 1 } },
      { inverseSelectFrom: { view: 1 } },
      { selectFrom: { view: id } },
    ]) {
      expect(baseSnapshotSchema.safeParse(withFields(link)).success).toBe(
        false,
      );
    }
  });
});

describe("version 3: rows as lines of their own entry", () => {
  const lines = {
    ...minimal,
    version: SNAPSHOT_VERSION,
    tables: minimal.tables.map(({ rows: _rows, ...table }) => ({
      ...table,
      rowCount: 2,
    })),
    links: [
      {
        from: "contacts",
        to: "contacts",
        name: "manager",
        label: "Manager",
        inverseLabel: "Reports",
        multiple: false,
      },
    ],
  };

  it("counts the rows its entries hold, and names each entry", () => {
    const parsed = baseSnapshotSchema.parse(lines);
    expect(snapshotRowCount(parsed)).toBe(2);
    expect(snapshotRowCount(minimal)).toBe(1);
    expect(snapshotRowsEntry("contacts")).toBe("rows/contacts.ndjson");
  });

  it("refuses rows or link pairs inside its JSON, and a count in version 2", () => {
    const table = lines.tables[0];
    if (!table) throw new Error("no table");
    expect(
      baseSnapshotSchema.safeParse({
        ...lines,
        tables: [{ ...table, rows: [{ __id: "r1" }] }],
      }).success,
    ).toBe(false);
    expect(
      baseSnapshotSchema.safeParse({
        ...lines,
        links: lines.links.map((link) => ({
          ...link,
          links: [{ from: "r1", to: ["r2"] }],
        })),
      }).success,
    ).toBe(false);
    expect(
      baseSnapshotSchema.safeParse({
        ...minimal,
        tables: [{ ...table, rowCount: 2 }],
      }).success,
    ).toBe(false);
  });

  it("carries each person's own role and rules on a table", () => {
    const table = lines.tables[0];
    if (!table) throw new Error("no table");
    const access = [
      {
        email: "ada@example.com",
        role: "viewer",
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: "nom", op: "is_not_empty" }],
        },
        columns: [{ column: "email", access: "hide" }],
      },
    ];
    const parsed = baseSnapshotSchema.parse({
      ...lines,
      tables: [{ ...table, access }],
    });
    expect(parsed.tables[0]?.access).toEqual(access);
    for (const wrong of [
      { ...access[0], email: "not an address" },
      { ...access[0], columns: [{ column: "email", access: "erase" }] },
      { ...access[0], role: "admin" },
    ]) {
      expect(
        baseSnapshotSchema.safeParse({
          ...lines,
          tables: [{ ...table, access: [wrong] }],
        }).success,
      ).toBe(false);
    }
  });

  it("reads a line with its number, its place, its cells, and its links", () => {
    const line = snapshotLineSchema.parse({
      __seq: "12",
      __position: "-3.5",
      nom: "Ada",
      manager: ["7"],
      docs: [{ file: "attA", name: "plan.pdf" }],
    });
    expect(line.__seq).toBe("12");
  });

  it("refuses a line without a number or a place, or with a bad one", () => {
    expect(snapshotLineSchema.safeParse({ __position: "1" }).success).toBe(
      false,
    );
    expect(
      snapshotLineSchema.safeParse({ __seq: "0", __position: "1" }).success,
    ).toBe(false);
    expect(
      snapshotLineSchema.safeParse({ __seq: "1", __position: "one" }).success,
    ).toBe(false);
    expect(
      snapshotLineSchema.safeParse({
        __seq: "1",
        __position: "1",
        nom: { nested: true },
      }).success,
    ).toBe(false);
  });

  it("holds a line's number to what a table can go on from", () => {
    const line = (seq: string) =>
      snapshotLineSchema.safeParse({ __seq: seq, __position: "1" }).success;
    expect(line(String(Number.MAX_SAFE_INTEGER))).toBe(true);
    expect(line("9007199254740992")).toBe(false);
    expect(line("9223372036854775807")).toBe(false);
    // A copy the instance made of its own table reads what that table holds.
    expect(
      ownSnapshotLineSchema.safeParse({
        __seq: "9223372036854775807",
        __position: "1",
      }).success,
    ).toBe(true);
  });

  it("holds a line's place to what the places of new rows can go on from", () => {
    const line = (place: string) =>
      snapshotLineSchema.safeParse({ __seq: "1", __position: place }).success;
    expect(line(String(Number.MAX_SAFE_INTEGER))).toBe(true);
    expect(line(`-${String(Number.MAX_SAFE_INTEGER)}.5`)).toBe(true);
    expect(line("12.0625")).toBe(true);
    expect(line("9007199254740992")).toBe(false);
    expect(line("9223372036854775807")).toBe(false);
    expect(line("-9223372036854775807.5")).toBe(false);
    expect(line("9".repeat(5_000))).toBe(false);
    expect(
      ownSnapshotLineSchema.safeParse({
        __seq: "1",
        __position: "9223372036854775807",
      }).success,
    ).toBe(true);
  });
});

describe("a field named like a line's own keys", () => {
  it("keeps its value apart from the row's number and place", () => {
    const line = writeSnapshotLine({
      seq: "7",
      position: "1.5",
      cells: { name: "Ada", __seq: "field", __position: ["3"], __id: "kept" },
    });
    expect(line.__seq).toBe("7");
    expect(line.__position).toBe("1.5");
    expect(line.name).toBe("Ada");
    expect(line.__id).toBe("kept");
    const read = snapshotLineSchema.parse(line);
    expect(snapshotLineCells(read)).toEqual({
      name: "Ada",
      __seq: "field",
      __position: ["3"],
      __id: "kept",
    });
    expect(snapshotLineField(read, "__seq")).toBe("field");
    expect(snapshotLineField(read, "name")).toBe("Ada");
  });

  it("writes a plain line when no field is named that way", () => {
    const state = {
      status: "draft" as const,
      createdAt: "2026-03-01T08:15:30.123456Z",
      updatedAt: "2026-03-01T08:15:30.123456Z",
      createdBy: null,
      updatedBy: null,
    };
    const line = writeSnapshotLine({
      seq: "7",
      position: "1",
      cells: { name: "Ada" },
      state,
    });
    expect(line).toEqual({
      __seq: "7",
      __position: "1",
      name: "Ada",
      [ROW_STATE_KEY]: state,
    });
    expect(snapshotLineCells(line)).toEqual({ name: "Ada" });
  });

  it("refuses anything else kept apart", () => {
    expect(
      snapshotLineSchema.safeParse({
        __seq: "1",
        __position: "1",
        "@fields": { name: "Ada" },
      }).success,
    ).toBe(false);
  });
});

describe("version 4: an instance's own copy of its rows", () => {
  const state = {
    status: "locked",
    createdAt: "2026-03-01T08:15:30.123456Z",
    updatedAt: "2026-03-02T09:00:00.000001Z",
    createdBy: id,
    updatedBy: null,
  };
  const own = (rowState: unknown) =>
    ownSnapshotLineSchema.safeParse({
      __seq: "1",
      __position: "1",
      [ROW_STATE_KEY]: rowState,
    }).success;

  it("reads a row's dates, authors, and status", () => {
    expect(own(state)).toBe(true);
    expect(own({ ...state, status: "signed", updatedBy: id })).toBe(true);
    // A state of the table's own circuit (ADR 0167).
    expect(own({ ...state, status: "approved" })).toBe(true);
  });

  it("refuses a state it cannot write back as it was", () => {
    expect(own({ ...state, status: "Not a key" })).toBe(false);
    expect(own({ ...state, status: "" })).toBe(false);
    expect(own({ ...state, createdAt: "yesterday" })).toBe(false);
    expect(own({ ...state, updatedAt: "2026-03-02T09:00:00Z" })).toBe(false);
    expect(own({ ...state, createdBy: "someone" })).toBe(false);
    expect(own({ ...state, extra: true })).toBe(false);
  });

  it("alone has its tables' circuits, whole or refused", () => {
    const table = minimal.tables[0];
    if (!table) throw new Error("no table");
    const { rows: _rows, ...schema } = table;
    const circuit = {
      name: "Review",
      states: [
        {
          key: "draft",
          label: "Draft",
          initial: true,
          writable: true,
          writableFields: null,
          delete: true,
          seal: false,
        },
      ],
      steps: [],
    };
    const read = (version: number, given: unknown) =>
      baseSnapshotSchema.safeParse({
        ...minimal,
        version,
        tables: [{ ...schema, circuit: given }],
      }).success;
    expect(read(SNAPSHOT_KEPT_VERSION, circuit)).toBe(true);
    expect(read(SNAPSHOT_KEPT_VERSION, { ...circuit, states: [] })).toBe(false);
    // A file names no circuit: its steps name this instance's roles.
    expect(read(SNAPSHOT_VERSION, circuit)).toBe(false);
  });

  it("says a table's opens are on the trail, and says nothing else of them", () => {
    const table = minimal.tables[0];
    if (!table) throw new Error("no table");
    const { rows: _rows, ...schema } = table;
    const read = (version: number, trailReads: unknown) =>
      baseSnapshotSchema.safeParse({
        ...minimal,
        version,
        tables: [{ ...schema, rowCount: 1, trailReads }],
      }).success;
    for (const version of [SNAPSHOT_VERSION, SNAPSHOT_KEPT_VERSION]) {
      expect(read(version, true)).toBe(true);
      expect(read(version, undefined)).toBe(true);
      expect(read(version, false)).toBe(false);
      expect(read(version, "yes")).toBe(false);
    }
  });

  it("holds its rows in entries, as version 3 does", () => {
    const table = minimal.tables[0];
    if (!table) throw new Error("no table");
    const { rows: _rows, ...schema } = table;
    const kept = { ...minimal, version: SNAPSHOT_KEPT_VERSION };
    expect(
      baseSnapshotSchema.safeParse({
        ...kept,
        tables: [{ ...schema, rowCount: 1 }],
      }).success,
    ).toBe(true);
    expect(baseSnapshotSchema.safeParse(kept).success).toBe(false);
  });

  it("carries a table's comments, and only there", () => {
    const table = minimal.tables[0];
    if (!table) throw new Error("no table");
    const { rows: _rows, ...schema } = table;
    const kept = { ...minimal, version: SNAPSHOT_KEPT_VERSION };
    const withComments = (snapshot: object, rowCount?: number) =>
      baseSnapshotSchema.safeParse({
        ...snapshot,
        tables: [{ ...schema, ...(rowCount ? { rowCount } : {}), comments: 2 }],
      }).success;
    expect(withComments(kept, 1)).toBe(true);
    // A file a person downloads, or any other, brings none (ADR 0122).
    expect(withComments({ ...minimal, version: SNAPSHOT_VERSION }, 1)).toBe(
      false,
    );
    // Nor do they come without the rows they are on.
    expect(withComments(kept)).toBe(false);
  });

  it("reads a comment as it was, and refuses one it cannot write back", () => {
    const comment = {
      id,
      row: "12",
      parent: null,
      author: id,
      body: "Is the dose right?",
      createdAt: "2026-03-01T08:15:30.123456Z",
      updatedAt: null,
      deletedAt: null,
      resolvedAt: "2026-03-02T09:00:00.000001Z",
      resolvedBy: id,
    };
    const read = (value: object) =>
      snapshotCommentSchema.safeParse(value).success;
    expect(read(comment)).toBe(true);
    expect(read({ ...comment, parent: id, resolvedBy: null })).toBe(true);
    expect(read({ ...comment, row: "0" })).toBe(false);
    expect(read({ ...comment, author: null })).toBe(false);
    expect(read({ ...comment, author: "someone" })).toBe(false);
    expect(read({ ...comment, createdAt: "2026-03-01T08:15:30Z" })).toBe(false);
    expect(read({ ...comment, body: "x".repeat(4_001) })).toBe(false);
    expect(read({ ...comment, extra: true })).toBe(false);
    const files = (count: number) =>
      Array.from({ length: count }, (_, at) => ({
        file: `f${at + 1}`,
        name: "screen.png",
      }));
    expect(read({ ...comment, body: "", files: files(10) })).toBe(true);
    expect(read({ ...comment, files: files(11) })).toBe(false);
    expect(read({ ...comment, files: ["screen.png"] })).toBe(false);
  });

  it("tells a row that claims a state from a field of that name", () => {
    const line = { __seq: "1", __position: "1", __status: "signed" };
    expect(claimsRowState(line, new Set(["nom"]))).toBe(true);
    expect(claimsRowState(line, new Set(["__status"]))).toBe(false);
    expect(
      claimsRowState(
        { __seq: "1", __position: "1", [ROW_STATE_KEY]: "signed" },
        new Set(["nom"]),
      ),
    ).toBe(true);
    expect(
      claimsRowState({ __seq: "1", __position: "1", nom: "Ada" }, new Set()),
    ).toBe(false);
  });
});

describe("snapshotSummary", () => {
  it("counts what a file holds, its members without the person importing it", () => {
    const parsed = baseSnapshotSchema.parse({
      ...minimal,
      members: [
        { email: "ada@example.com", role: "owner" },
        { email: "bob@example.com", role: "editor" },
      ],
      dashboards: [{ name: "Overview", widgets: [] }],
    });
    // Ada owns the base she makes, whatever the file says of her: only
    // Bob has a role to be given back.
    expect(snapshotSummary(parsed, "Ada@Example.com")).toEqual({
      name: "Demo",
      tables: 1,
      dashboards: 1,
      rows: 1,
      files: 0,
      members: 1,
    });
    // Someone the file does not name can give every member theirs.
    expect(snapshotSummary(parsed, "carol@example.com").members).toBe(2);
    // A file that names its importer alone has nobody to give a role to.
    expect(
      snapshotSummary(
        { ...parsed, members: [{ email: "ada@example.com", role: "owner" }] },
        "ada@example.com",
      ).members,
    ).toBe(0);
    expect(
      snapshotSummary(baseSnapshotSchema.parse(minimal), "x").members,
    ).toBe(0);
  });
});

describe("snapshot job inputs", () => {
  it("defaults export to include data", () => {
    expect(exportSnapshotJobInputSchema.parse({ baseId: id }).withData).toBe(
      true,
    );
  });

  it("requires a staged snapshot id for import", () => {
    expect(
      importSnapshotJobInputSchema.safeParse({
        snapshotId: "a".repeat(32),
        name: "Copie",
      }).success,
    ).toBe(true);
    expect(
      importSnapshotJobInputSchema.safeParse({ snapshotId: "short" }).success,
    ).toBe(false);
  });
});

describe("snapshotFilename", () => {
  it("keeps a readable ascii name", () => {
    expect(snapshotFilename("Clients & Prospects")).toBe(
      "Clients_Prospects.tableurdb.json",
    );
    expect(snapshotFilename("!!!")).toBe("base.tableurdb.json");
    expect(snapshotFilename("Clients", true)).toBe("Clients.tableurdb.zip");
  });
});

describe("what a file given to import may name", () => {
  const [table] = minimal.tables;
  if (!table) throw new Error("no table");
  const takes = (snapshot: object) =>
    baseSnapshotSchema.safeParse(snapshot).success;
  const file = {
    id: "attA",
    name: "plan.pdf",
    size: 12,
    sha256: "a".repeat(64),
  };
  const withFile = (change: object) => ({
    ...minimal,
    files: [{ ...file, ...change }],
  });

  it("names a file by 1 to 64 letters, digits, - and _, its digest by 64 hexadecimal digits", () => {
    expect(takes(withFile({}))).toBe(true);
    expect(takes(withFile({ id: "A".repeat(64) }))).toBe(true);
    expect(takes(withFile({ id: "a_b-9" }))).toBe(true);
    for (const id of ["", "a".repeat(65), "a/b", "/ab", "a.b", "a b", "ab\n"]) {
      expect(takes(withFile({ id })), JSON.stringify(id)).toBe(false);
      const cell = {
        ...minimal,
        tables: [
          { ...table, rows: [{ __id: "r1", docs: [{ file: id, name: "x" }] }] },
        ],
      };
      expect(takes(cell), JSON.stringify(id)).toBe(false);
    }
    for (const sha256 of [
      "A".repeat(64),
      "a".repeat(63),
      "a".repeat(65),
      `x${"a".repeat(64)}`,
      `${"a".repeat(64)}x`,
      "g".repeat(64),
    ]) {
      expect(takes(withFile({ sha256 })), sha256).toBe(false);
    }
  });

  it("keys a table by a lowercase name of 63 characters at most", () => {
    const keyed = (key: string) =>
      takes({ ...minimal, tables: [{ ...table, key }] });
    expect(keyed(`a${"b".repeat(62)}`)).toBe(true);
    expect(keyed("a_1")).toBe(true);
    for (const key of [
      "",
      `a${"b".repeat(63)}`,
      "1a",
      "_a",
      "Ab",
      "a-b",
      "-ab",
      "a/b",
    ]) {
      expect(keyed(key), key).toBe(false);
    }
  });

  it("gives a made role a name of 1 to 60 characters and some of the permissions, each once", () => {
    const member = (role: unknown) =>
      takes({ ...minimal, members: [{ email: "ada@example.com", role }] });
    const [first] = PERMISSIONS;
    const made = { name: "Reviewer", permissions: [first] };
    expect(member(made)).toBe(true);
    expect(member({ ...made, name: "r".repeat(60) })).toBe(true);
    expect(member({ ...made, permissions: [...PERMISSIONS] })).toBe(true);
    for (const role of [
      { ...made, name: "   " },
      { ...made, name: "r".repeat(61) },
      { ...made, permissions: [] },
      { ...made, permissions: [...PERMISSIONS, first] },
    ]) {
      expect(member(role), JSON.stringify(role).slice(0, 60)).toBe(false);
    }
  });

  it("fills what a file leaves out: no views, links or computed fields, and a link both ways", () => {
    const { views: _views, ...bare } = table;
    const parsed = baseSnapshotSchema.parse({
      kind: SNAPSHOT_KIND,
      version: 2,
      base: { name: "Demo" },
      tables: [bare],
    });
    expect(parsed.tables[0]?.views).toEqual([]);
    expect(parsed.links).toEqual([]);
    expect(parsed.computed).toEqual([]);
    const linked = baseSnapshotSchema.parse({
      ...minimal,
      links: [
        {
          from: "contacts",
          to: "contacts",
          label: "Manager",
          inverseLabel: "Reports",
          multiple: false,
        },
      ],
    });
    expect(linked.links[0]?.twoWay).toBe(true);
  });

  it("dates a file in 1 to 40 characters", () => {
    expect(takes({ ...minimal, exportedAt: "x".repeat(40) })).toBe(true);
    expect(takes({ ...minimal, exportedAt: "x".repeat(41) })).toBe(false);
    expect(takes({ ...minimal, exportedAt: "" })).toBe(false);
  });

  it("refuses a circuit on any of its tables but in an instance's own copy", () => {
    const { rows: _rows, ...schema } = table;
    const circuit = {
      name: "Review",
      states: [
        {
          key: "draft",
          label: "Draft",
          initial: true,
          writable: true,
          writableFields: null,
          delete: true,
          seal: false,
        },
      ],
      steps: [],
    };
    const tables = [
      { ...schema, key: "plain" },
      { ...schema, key: "reviewed", circuit },
    ];
    expect(takes({ ...minimal, version: SNAPSHOT_KEPT_VERSION, tables })).toBe(
      true,
    );
    expect(takes({ ...minimal, version: SNAPSHOT_VERSION, tables })).toBe(
      false,
    );
  });

  it("refuses a table's groups in a portable file, even when the base names none", () => {
    const { rows: _rows, ...schema } = table;
    const grouped = {
      ...schema,
      key: "grouped",
      groups: [
        { group: "4f1c2b9e-2f6a-4c3e-9b1d-7e8f9a0b1c2d", role: "editor" },
      ],
    };
    const tables = [{ ...schema, key: "plain" }, grouped];
    expect(takes({ ...minimal, version: SNAPSHOT_KEPT_VERSION, tables })).toBe(
      true,
    );
    expect(takes({ ...minimal, version: SNAPSHOT_VERSION, tables })).toBe(
      false,
    );
  });

  it("reads a widget only on a table the file lists, and dashboards by names of their own", () => {
    const widget = {
      title: "Contacts",
      kind: "metric" as const,
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      table: "orders",
      config: { column: "nom", fn: "count_all" },
    };
    expect(
      takes({
        ...minimal,
        dashboards: [{ name: "Overview", widgets: [widget] }],
      }),
    ).toBe(false);
    expect(
      takes({
        ...minimal,
        dashboards: [
          { name: "Overview", widgets: [{ ...widget, table: "contacts" }] },
          { name: "Week", widgets: [] },
        ],
      }),
    ).toBe(true);
  });

  it("reads a dashboard's filters on the tables the file lists, one field each", () => {
    const filtered = (...fields: Array<{ table: string; column: string }>) =>
      takes({
        ...minimal,
        dashboards: [
          {
            name: "Overview",
            filters: [{ id: "name", label: "Name", fields }],
            widgets: [],
          },
        ],
      });
    expect(filtered({ table: "contacts", column: "nom" })).toBe(true);
    expect(filtered({ table: "orders", column: "nom" })).toBe(false);
    expect(filtered()).toBe(false);
    expect(
      filtered(
        { table: "contacts", column: "nom" },
        { table: "contacts", column: "email" },
      ),
    ).toBe(false);
  });

  it("refuses a table in a folder it does not list, whichever table it is", () => {
    expect(
      takes({
        ...minimal,
        folders: [{ name: "Clients" }],
        tables: [
          { ...table, key: "first", folder: "Clients" },
          { ...table, key: "second", folder: "Other" },
        ],
      }),
    ).toBe(false);
  });
});

describe("a line's number and place, written in full", () => {
  const line = (seq: string, position: string) =>
    snapshotLineSchema.safeParse({ __seq: seq, __position: position }).success;
  const own = (seq: string, position: string) =>
    ownSnapshotLineSchema.safeParse({ __seq: seq, __position: position })
      .success;

  it("refuses a number or a place with anything before or after its digits", () => {
    expect(line("12", "-12.5")).toBe(true);
    expect(own("1234567890123456789", "-12.5")).toBe(true);
    expect(own("12345678901234567890", "1")).toBe(false);
    for (const bad of ["12x", "x12", " 12", "1.5x", "x1.5", "1.5.5"]) {
      for (const read of [line, own]) {
        expect(read("1", bad), `place ${bad}`).toBe(false);
        if (!bad.includes(".")) {
          expect(read(bad, "1"), `number ${bad}`).toBe(false);
        }
      }
    }
  });

  it("reads a row's instants and authors whole", () => {
    const at = "2026-03-01T08:15:30.123456Z";
    const state = (change: object) =>
      ownSnapshotLineSchema.safeParse({
        __seq: "1",
        __position: "1",
        [ROW_STATE_KEY]: {
          status: "locked",
          createdAt: at,
          updatedAt: at,
          createdBy: id,
          updatedBy: null,
          ...change,
        },
      }).success;
    expect(state({})).toBe(true);
    expect(state({ createdBy: id.toUpperCase() })).toBe(true);
    for (const change of [
      { createdAt: `x${at}` },
      { updatedAt: `${at}x` },
      { createdBy: `x${id}` },
      { updatedBy: `${id}x` },
    ]) {
      expect(state(change), JSON.stringify(change)).toBe(false);
    }
  });

  it("keeps a field named like a line's own key apart, under @fields, and reads it from there", () => {
    const apart = writeSnapshotLine({
      seq: "3",
      position: "2",
      cells: { __seq: "kept", name: "Ada" },
    });
    expect(apart).toEqual({
      __seq: "3",
      __position: "2",
      name: "Ada",
      "@fields": { __seq: "kept" },
    });
    expect(snapshotLineField(apart, "__seq")).toBe("kept");
    expect(snapshotLineField(apart, "__position")).toBeUndefined();
    expect(snapshotLineField(apart, "name")).toBe("Ada");
    const plain = writeSnapshotLine({ seq: "3", position: "2", cells: {} });
    expect(snapshotLineField(plain, "__seq")).toBeUndefined();
  });

  it("tells a row that claims its state by any key a state is written under", () => {
    for (const key of [
      ROW_STATE_KEY,
      "__status",
      "__created_at",
      "__updated_at",
      "__created_by",
      "__updated_by",
    ]) {
      expect(claimsRowState({ [key]: "x" }, new Set()), key).toBe(true);
      expect(claimsRowState({ [key]: "x" }, new Set([key])), key).toBe(false);
    }
    expect(claimsRowState({ status: "x" }, new Set())).toBe(false);
  });
});

describe("an archive's entries and a copy's choices", () => {
  it("names the archive's entries as earlier files did", () => {
    expect(SNAPSHOT_ENTRY).toBe("snapshot.json");
    expect(ROW_STATE_KEY).toBe("@row");
    expect(snapshotRowsEntry("contacts")).toBe("rows/contacts.ndjson");
    expect(snapshotCommentsEntry("contacts")).toBe("comments/contacts.ndjson");
  });

  it("copies a base with its rows unless told not to, and gives members back only when asked", () => {
    expect(
      duplicateBaseJobInputSchema.parse({ baseId: id, name: "Copy" }),
    ).toEqual({ baseId: id, name: "Copy", withData: true });
    expect(duplicateBaseInputSchema.parse({ baseId: id })).toEqual({
      baseId: id,
      withData: true,
    });
    expect(
      importSnapshotJobInputSchema.parse({ snapshotId: "a".repeat(32) })
        .restoreMembers,
    ).toBe(false);
  });

  it("writes a name's accented letters plain in a file's name", () => {
    expect(snapshotFilename("Café Élan")).toBe("Cafe_Elan.tableurdb.json");
    expect(snapshotFilename("Réunion")).toBe("Reunion.tableurdb.json");
    expect(snapshotFilename("b".repeat(100))).toBe(
      `${"b".repeat(80)}.tableurdb.json`,
    );
  });
});

describe("a file full of wrong values", () => {
  const MANY = 200_000;
  const table = (more: Record<string, unknown>) => ({
    key: "t1",
    name: "Tasks",
    columns: [{ name: "title", label: "Title", fieldType: "text" }],
    ...more,
  });
  const base = (tables: unknown, more: Record<string, unknown> = {}) => ({
    kind: SNAPSHOT_KIND,
    version: 2,
    base: { name: "Base" },
    tables,
    ...more,
  });
  const link = (links: unknown) => ({
    from: "t1",
    to: "t1",
    label: "Blocks",
    inverseLabel: "Blocked by",
    multiple: true,
    links,
  });
  const wrong = Array.from({ length: MANY }, () => 0);
  const named = Object.fromEntries(wrong.map((_, n) => [`f${String(n)}`, {}]));

  // What is said of it stays as short as for one wrong value.
  it.each([
    ["a cell's list", base([table({ rows: [{ title: wrong }] })])],
    ["a row's cells", base([table({ rows: [named] })])],
    [
      "the cells of many rows",
      base([
        table({ rows: Array.from({ length: 1_000 }, () => ({ title: [0] })) }),
      ]),
    ],
    [
      "the settings of many tables",
      base(
        Array.from({ length: 100 }, () =>
          table({ columns: Array.from({ length: 500 }, () => ({})) }),
        ),
      ),
    ],
    [
      "the rows of many links",
      base([table({})], {
        links: [
          link(
            Array.from({ length: 400 }, () => ({
              from: "r1",
              to: Array.from({ length: 500 }, () => 0),
            })),
          ),
        ],
      }),
    ],
  ])("is refused at the first, in %s", (_what, file) => {
    const read = baseSnapshotSchema.safeParse(file);
    expect(read.success).toBe(false);
    expect(read.error?.issues).toHaveLength(1);
    expect(JSON.stringify(read.error?.issues).length).toBeLessThan(1_000);
  });

  it("says where the first one is", () => {
    const read = baseSnapshotSchema.safeParse(
      base([table({}), table({ columns: [{ label: "A" }] })]),
    );
    expect(read.error?.issues[0]?.path.slice(0, 4)).toEqual([
      "tables",
      1,
      "columns",
      0,
    ]);
  });

  it.each([
    ["a cell's list", { title: wrong }],
    ["its cells", named],
  ])("is refused at the first, in %s of a line", (_what, cells) => {
    for (const schema of [snapshotLineSchema, ownSnapshotLineSchema]) {
      const read = schema.safeParse({
        __seq: "1",
        __position: "1",
        ...cells,
      });
      expect(read.success).toBe(false);
      expect(JSON.stringify(read.error?.issues).length).toBeLessThan(1_000);
    }
  });

  it("keeps every kind of cell, and 100 files at most in one", () => {
    const line = (title: unknown) =>
      snapshotLineSchema.safeParse({ __seq: "1", __position: "1", title });
    const ref = { file: "f1", name: "a.png" };
    for (const cell of ["a", "", 1.5, true, null, [], ["a", "b"], [ref]]) {
      expect(line(cell).data?.title, JSON.stringify(cell)).toEqual(cell);
    }
    expect(line(Array.from({ length: 100 }, () => ref)).success).toBe(true);
    for (const cell of [
      Array.from({ length: 101 }, () => ref),
      ["a", ref],
      [["a"]],
      { file: "f1", name: "a.png" },
      [{ ...ref, more: 1 }],
      Number.NaN,
    ]) {
      expect(line(cell).success, JSON.stringify(cell).slice(0, 60)).toBe(false);
    }
  });
});

describe("assertArchiveWeight", () => {
  it("takes an archive up to its size and what it inflates to", () => {
    expect(() =>
      assertArchiveWeight({
        bytes: MAX_SNAPSHOT_ARCHIVE_BYTES,
        inflated: MAX_SNAPSHOT_INFLATED_BYTES,
      }),
    ).not.toThrow();
  });

  it("refuses one byte past either", () => {
    for (const archive of [
      { bytes: MAX_SNAPSHOT_ARCHIVE_BYTES + 1, inflated: 0 },
      { bytes: 1, inflated: MAX_SNAPSHOT_INFLATED_BYTES + 1 },
    ]) {
      expect(() => assertArchiveWeight(archive)).toThrow(
        expect.objectContaining({ code: "too_large_snapshot" }),
      );
    }
  });
});
