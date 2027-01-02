import { describe, expect, it } from "vitest";
import {
  airtableFilesIn,
  airtableFilesLeft,
  airtableToSnapshot,
  type AirtableRecord,
  type AirtableTable,
} from "./airtable";
import { holdsUnwritableText } from "./plain-text";
import { baseSnapshotSchema } from "./snapshot";

const tables: AirtableTable[] = [
  {
    id: "tblClients",
    name: "Clients",
    primaryFieldId: "fld1",
    fields: [
      { id: "fld1", name: "Name", type: "singleLineText" },
      { id: "fld2", name: "Email", type: "email" },
      {
        id: "fld3",
        name: "Tier",
        type: "singleSelect",
        options: {
          choices: [
            { name: "Gold", color: "yellowLight2" },
            { name: "Silver", color: "grayBright" },
          ],
        },
      },
      {
        id: "fld4",
        name: "Orders",
        type: "multipleRecordLinks",
        options: { linkedTableId: "tblOrders", inverseLinkFieldId: "fld12" },
      },
      {
        id: "fld5",
        name: "Total paid",
        type: "rollup",
        options: { result: { type: "currency" } },
      },
      {
        id: "fld6",
        name: "Order count",
        type: "count",
        options: { recordLinkFieldId: "fld4" },
      },
      { id: "fld7", name: "Logo", type: "multipleAttachments" },
      { id: "fld8", name: "Owner", type: "singleCollaborator" },
      { id: "fld9", name: "Created", type: "createdTime" },
      {
        id: "fld10",
        name: "Label {x}",
        type: "formula",
        options: { formula: "{fld1} & ' (' & {fld3} & ')'" },
      },
      {
        id: "fld11",
        name: "Odd",
        type: "formula",
        options: { formula: "LOG10(LEN({fld1}))", result: { type: "number" } },
      },
      { id: "fld13", name: "Run", type: "button" },
    ],
    views: [
      { id: "viw1", name: "Grid view", type: "grid" },
      { id: "viw2", name: "Par niveau", type: "kanban" },
      { id: "viw3", name: "Board", type: "block" },
    ],
  },
  {
    id: "tblOrders",
    name: "Orders / 2026",
    primaryFieldId: "fld20",
    fields: [
      { id: "fld20", name: "Ref", type: "singleLineText" },
      {
        id: "fld21",
        name: "Amount",
        type: "currency",
        options: { symbol: "$", precision: 2 },
      },
      { id: "fld22", name: "Paid", type: "checkbox" },
      { id: "fld23", name: "Share", type: "percent" },
      {
        id: "fld12",
        name: "Client",
        type: "multipleRecordLinks",
        options: {
          linkedTableId: "tblClients",
          inverseLinkFieldId: "fld4",
          prefersSingleRecordLink: true,
        },
      },
      {
        id: "fld24",
        name: "Client tier",
        type: "multipleLookupValues",
        options: { recordLinkFieldId: "fld12", fieldIdInLinkedTable: "fld3" },
      },
      { id: "fld25", name: "Due", type: "date" },
      {
        id: "fld26",
        name: "Tags",
        type: "multipleSelects",
        options: { choices: [{ name: "x" }, { name: "y" }] },
      },
    ],
    views: [{ id: "viw4", name: "Échéances", type: "calendar" }],
  },
];

const records = new Map<string, AirtableRecord[]>([
  [
    "tblClients",
    [
      {
        id: "rec1",
        fields: {
          fld1: "Acme",
          fld2: "a@acme.test",
          fld3: "Gold",
          fld4: ["recA", "recB"],
          fld5: 150,
          fld6: 2,
          fld7: [{ filename: "logo.png", url: "https://dl.example/logo.png" }],
          fld8: { id: "usr1", email: "ana@acme.test", name: "Ana" },
          fld9: "2025-01-02T03:04:05.000Z",
          fld10: "Acme (Gold)",
          fld11: 0.6,
        },
      },
      { id: "rec2", fields: { fld1: "Beta" } },
    ],
  ],
  [
    "tblOrders",
    [
      {
        id: "recA",
        fields: {
          fld20: "A-1",
          fld21: 100,
          fld22: true,
          fld23: 0.25,
          fld12: ["rec1"],
          fld25: "2026-03-01",
          fld26: ["x", "y"],
        },
      },
      { id: "recB", fields: { fld20: "A-2", fld21: 50.5, fld12: ["rec1"] } },
    ],
  ],
]);

describe("airtableToSnapshot", () => {
  const { snapshot, report } = airtableToSnapshot({
    name: "Ventes (Airtable)",
    tables,
    records,
  });

  it("builds a snapshot the import accepts", () => {
    expect(() => baseSnapshotSchema.parse(snapshot)).not.toThrow();
    expect(snapshot.base.name).toBe("Ventes (Airtable)");
    expect(snapshot.tables.map((table) => table.name)).toEqual([
      "Clients",
      "Orders / 2026",
    ]);
  });

  it("makes one two-way link per pair, with its rows", () => {
    expect(snapshot.links).toEqual([
      {
        from: "t1",
        to: "t2",
        name: "orders",
        label: "Orders",
        inverseLabel: "Client",
        inverseName: "client",
        twoWay: true,
        multiple: true,
        links: [{ from: "rec1", to: ["recA", "recB"] }],
      },
    ]);
  });

  it("keeps lookups and counts computed, and formulas it can read", () => {
    expect(snapshot.computed).toEqual([
      {
        table: "t1",
        name: "order_count",
        label: "Order count",
        relation: "orders",
        target: "ref",
        fn: "count",
      },
      {
        table: "t2",
        name: "client_tier",
        label: "Client tier",
        relation: "client",
        target: "tier",
      },
    ]);
    const clients = snapshot.tables[0];
    const formula = clients?.columns.find(
      (column) => column.label === "Label x",
    );
    expect(formula).toMatchObject({
      fieldType: "formula",
      formulaSource: "{Name} & ' (' & {Tier} & ')'",
    });
    expect(clients?.columns.at(-1)?.fieldType).toBe("formula");
    expect(
      clients?.columns.find((column) => column.label === "Odd")?.fieldType,
    ).toBe("number");
    expect(clients?.columns.some((column) => column.label === "Run")).toBe(
      false,
    );
  });

  it("converts each value", () => {
    const [clients, orders] = snapshot.tables;
    expect(clients?.rows?.[0]).toMatchObject({
      __id: "rec1",
      name: "Acme",
      tier: "Gold",
      total_paid: 150,
      logo: "logo.png",
      owner: "Ana <ana@acme.test>",
      created: "2025-01-02T03:04:05.000Z",
      odd: 0.6,
    });
    expect(orders?.rows?.[0]).toMatchObject({
      amount: 100,
      paid: true,
      share: 25,
      due: "2026-03-01",
      tags: ["x", "y"],
    });
    expect(orders?.rows?.[1]).toMatchObject({ paid: false });
    expect(
      orders?.columns.find((column) => column.name === "amount")?.config,
    ).toEqual({
      number: { precision: 2, style: "currency", currency: "USD" },
    });
    expect(
      clients?.columns.find((column) => column.name === "tier")?.config,
    ).toEqual({
      options: [
        { name: "Gold", color: "yellow" },
        { name: "Silver", color: "gray" },
      ],
    });
    expect(clients?.primary).toBe("name");
    expect(orders?.views).toEqual([
      { name: "Échéances", viewType: "calendar" },
    ]);
  });

  it("names what did not come over as it was", () => {
    const notes = report.map(
      (item) => `${item.field ?? item.view ?? "-"}:${item.note}`,
    );
    expect(notes).toEqual(
      expect.arrayContaining([
        "Total paid:rollup_as_values",
        "Logo:attachments_as_names",
        "Owner:people_as_text",
        "Created:system_as_values",
        "Odd:formula_as_values",
        "Run:button_skipped",
        "Board:view_skipped",
        "-:view_settings",
      ]),
    );
  });
});

describe("a number past what a float keeps exact", () => {
  it("comes as the decimal it prints as, and a small one as it is", () => {
    const { snapshot: big } = airtableToSnapshot({
      name: "Big",
      tables: [
        {
          id: "tblBig",
          name: "Big",
          primaryFieldId: "fldName",
          fields: [
            { id: "fldName", name: "Name", type: "singleLineText" },
            { id: "fldN", name: "N", type: "number" },
          ],
          views: [],
        },
      ] as AirtableTable[],
      records: new Map<string, AirtableRecord[]>([
        [
          "tblBig",
          [
            { id: "rec1", fields: { fldName: "big", fldN: 1e20 } },
            { id: "rec2", fields: { fldName: "small", fldN: 12.5 } },
          ],
        ],
      ]),
    });
    expect(big.tables[0]?.rows?.[0]?.n).toBe("100000000000000000000");
    expect(big.tables[0]?.rows?.[1]?.n).toBe(12.5);
  });
});

describe("the files of an attachment field", () => {
  const picture = (id: string, more: object = {}) => ({
    id,
    url: `https://files.example.org/${id}`,
    filename: `${id}.png`,
    size: 12,
    ...more,
  });
  const base = (fldPhotos: unknown) => ({
    name: "Places",
    tables: [
      {
        id: "tblP",
        name: "Places",
        primaryFieldId: "fldName",
        fields: [
          { id: "fldName", name: "Name", type: "singleLineText" },
          { id: "fldPhotos", name: "Photos", type: "multipleAttachments" },
          {
            id: "fldHas",
            name: "Has one",
            type: "formula",
            options: { formula: "IF({fldPhotos}, 'yes', 'no')" },
          },
        ],
        views: [],
      },
    ] as AirtableTable[],
    records: new Map<string, AirtableRecord[]>([
      [
        "tblP",
        [
          {
            id: "recP",
            fields: { fldName: "Hall", fldPhotos, fldHas: "yes" },
          },
        ],
      ],
    ]),
  });

  it("are named by its cells, and given beside the snapshot", () => {
    const { snapshot, report, files } = airtableToSnapshot({
      ...base([picture("att1"), picture("att2"), picture("att1")]),
      withFiles: true,
    });
    const [table] = snapshot.tables;
    expect(
      table?.columns.find((column) => column.name === "photos")?.fieldType,
    ).toBe("attachment");
    expect(table?.rows?.[0]?.photos).toEqual([
      { file: "att1", name: "att1.png" },
      { file: "att2", name: "att2.png" },
    ]);
    expect(files.get("att2")).toEqual({
      ...files.get("att1"),
      id: "att2",
      name: "att2.png",
      url: "https://files.example.org/att2",
    });
    expect([...(files.get("att1")?.heldBy ?? [])]).toEqual([
      [table?.key, [{ table: "Places", field: "Photos" }]],
    ]);
    expect(files.get("att1")).toMatchObject({
      tableId: "tblP",
      recordId: "recP",
      size: 12,
    });
    // A formula would read a file's key where Airtable's reads its name.
    expect(table?.rows?.[0]?.has_one).toBe("yes");
    expect(report).toEqual([
      { table: "Places", field: "Has one", note: "formula_as_values" },
    ]);
    expect(baseSnapshotSchema.safeParse(snapshot).success).toBe(true);
  });

  it("stay names when they are not to be copied", () => {
    const { snapshot, report, files } = airtableToSnapshot(
      base([picture("att1"), picture("att2")]),
    );
    expect(snapshot.tables[0]?.rows?.[0]?.photos).toBe("att1.png\natt2.png");
    expect(report[0]?.note).toBe("attachments_as_names");
    expect(files.size).toBe(0);
  });

  it("past what a cell holds are counted, the first of them named", () => {
    const many = Array.from({ length: 35 }, (_, n) =>
      picture(`att${String(n)}`),
    );
    const { snapshot, report, files, left } = airtableToSnapshot({
      ...base(many),
      withFiles: true,
    });
    expect(snapshot.tables[0]?.rows?.[0]?.photos).toHaveLength(20);
    expect(files.size).toBe(20);
    // Beside the report: whoever reads the files adds those that do not come.
    expect(report.map((item) => item.note)).toEqual(["formula_as_values"]);
    left.add(
      { table: "Places", field: "Photos" },
      "files_past_cell",
      "late.png",
    );
    const [line, ...others] = left.report();
    expect(others).toEqual([]);
    expect(line).toMatchObject({
      field: "Photos",
      note: "files_past_cell",
      count: 16,
    });
    expect(line?.files).toHaveLength(10);
    expect(line?.files?.[0]).toBe("att20.png");
  });

  it("hold what Airtable leaves out of them", () => {
    const { snapshot, files, left } = airtableToSnapshot({
      ...base([
        null,
        { id: "att0" },
        picture("not an id"),
        picture("att1", { filename: " " }),
      ]),
      withFiles: true,
    });
    expect(snapshot.tables[0]?.rows?.[0]?.photos).toEqual([
      { file: "att1", name: "file" },
    ]);
    expect([...files.keys()]).toEqual(["att1"]);
    // Two no one can read: said, not dropped without a word.
    expect(left.report()).toEqual([
      {
        table: "Places",
        field: "Photos",
        note: "files_unread",
        count: 2,
        files: ["file", "not an id.png"],
      },
    ]);
    const nothing = airtableToSnapshot({ ...base([]), withFiles: true });
    expect(nothing.snapshot.tables[0]?.rows?.[0]).not.toHaveProperty("photos");
  });

  it("keep their whole name, and its extension where it is cut", () => {
    const named = (filename: string) =>
      airtableFilesIn([picture("att1", { filename })]).files[0];
    expect(named("Invoice 12/2026.pdf")?.name).toBe("Invoice 12-2026.pdf");
    const long = named(`${"a".repeat(300)}.exe`)?.name ?? "";
    expect(long).toHaveLength(200);
    expect(long.endsWith("a.exe")).toBe(true);
  });

  it("are named in the report by what it can keep", () => {
    const left = airtableFilesLeft();
    const at = { table: "Pla\u0000ces", field: "Photos" };
    for (const name of ["scan\u0000.pdf", "half\ud83d.pdf", "a\u202Efdp.exe"]) {
      left.add(at, "files_unread", name);
    }
    const report = left.report();
    expect(report).toMatchObject([{ table: "Pla\uFFFDces", count: 3 }]);
    expect(holdsUnwritableText(report)).toBe(false);
    expect(JSON.stringify(report)).not.toContain("\u202E");
  });

  it("weigh what Airtable says only when it can be a weight", () => {
    const weight = (size: unknown) =>
      airtableFilesIn([picture("att1", { size })]).files[0]?.size;
    expect(weight(0)).toBe(0);
    expect(weight(12)).toBe(12);
    for (const odd of [-1, 1.5, Number.NaN, 1e300, "12", null]) {
      expect(weight(odd)).toBeUndefined();
    }
  });

  it("are held by every field that names them, in each table", () => {
    const attachments = (id: string, name: string) => ({
      id,
      name,
      type: "multipleAttachments",
    });
    const tableOf = (id: string, fields: ReturnType<typeof attachments>[]) => ({
      id,
      name: id,
      primaryFieldId: `${id}Name`,
      fields: [
        { id: `${id}Name`, name: "Name", type: "singleLineText" },
        ...fields,
      ],
      views: [],
    });
    const { snapshot, files } = airtableToSnapshot({
      name: "Places",
      tables: [
        tableOf("Places", [
          attachments("fldA", "Photos"),
          attachments("fldB", "Cover"),
        ]),
        tableOf("Visits", [attachments("fldC", "Seen")]),
      ],
      records: new Map<string, AirtableRecord[]>([
        [
          "Places",
          [
            {
              id: "rec1",
              fields: { fldA: [picture("att1")], fldB: [picture("att1")] },
            },
            { id: "rec2", fields: { fldA: [picture("att1")] } },
          ],
        ],
        ["Visits", [{ id: "rec3", fields: { fldC: [picture("att1")] } }]],
      ]),
      withFiles: true,
    });
    const [places, visits] = snapshot.tables;
    expect([...files.keys()]).toEqual(["att1"]);
    expect([...(files.get("att1")?.heldBy ?? [])]).toEqual([
      [
        places?.key,
        [
          { table: "Places", field: "Photos" },
          { table: "Places", field: "Cover" },
        ],
      ],
      [visits?.key, [{ table: "Visits", field: "Seen" }]],
    ]);
  });
});
