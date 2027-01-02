import { i18n } from "@lingui/core";
import { describe, expect, it } from "vitest";
import {
  copiedCells,
  parseClipboard,
  pasteArea,
  pasteWarnings,
  planPaste,
  textPasted,
} from "./grid-clipboard";
import { NO_PEOPLE } from "../../lib/people";

const columns = [
  {
    name: "title",
    label: "Title",
    fieldType: "text",
    config: {},
    kind: "text",
    error: null,
    insertable: true,
  },
  {
    name: "qty",
    label: "Qty",
    fieldType: "number",
    config: {},
    kind: "number",
    error: null,
    insertable: true,
  },
  {
    name: "total",
    label: "Total",
    fieldType: "formula",
    config: {},
    kind: "number",
    error: null,
    insertable: true,
  },
] as never[];

const TOKYO = { format: "us", hour12: true, timeZone: "Asia/Tokyo" };

/** The text a copy writes. */
const toTsv = (...copied: Parameters<typeof copiedCells>) =>
  copiedCells(...copied).text;

describe("grid clipboard", () => {
  it("gives a new row the key that a row there keeps", () => {
    const code = {
      name: "code",
      label: "Code",
      fieldType: "text",
      config: {},
      kind: "text",
      error: null,
      access: "read",
      insertable: true,
    } as never;
    const plan = planPaste({
      matrix: parseClipboard("A\tOne\nB\tTwo"),
      rows: [{ id: "A" }] as never[],
      columns: [code, ...columns],
      startRow: 0,
      startColumn: 0,
      people: new Map(),
    });
    expect(plan.updates).toEqual([{ rowId: "A", values: { title: "One" } }]);
    expect(plan.inserts).toEqual([{ code: "B", title: "Two" }]);
    expect(plan.refusals).toMatchObject([{ raw: "A", count: 1 }]);
  });

  it("plans updates, inserts, and skips cells that do not fit", () => {
    const rows = [{ id: "r1" }, { id: "r2" }] as never[];
    const plan = planPaste({
      matrix: parseClipboard("a\t1\t9\nb\tnope\nc\t3"),
      rows,
      columns,
      startRow: 0,
      startColumn: 0,
      people: new Map(),
    });
    // Pasted numbers are exact decimals (ADR 0023).
    expect(plan.updates).toEqual([
      { rowId: "r1", values: { title: "a", qty: "1" } },
      { rowId: "r2", values: { title: "b" } },
    ]);
    expect(plan.inserts).toEqual([{ title: "c", qty: "3" }]);
    expect(plan.refusals.map(({ raw }) => raw)).toHaveLength(2);
  });

  it("fills a single value across a range and extends number series", () => {
    const plan = planPaste({
      matrix: [["x"]],
      rows: [{ id: "r1" }, { id: "r2" }] as never[],
      columns,
      startRow: 0,
      startColumn: 0,
      area: { rows: 2, columns: 1 },
      people: new Map(),
    });
    expect(plan.updates.map((update) => update.values.title)).toEqual([
      "x",
      "x",
    ]);
    expect(parseClipboard('"a\tb"\tc')).toEqual([["a\tb", "c"]]);
  });

  const copied = (title: string) =>
    toTsv(
      [{ id: "r1", title }] as never[],
      columns.slice(0, 1),
      "en",
      NO_PEOPLE,
    );

  it("prefixes a formula so a spreadsheet does not run it", () => {
    expect(copied('=HYPERLINK("http://example.test")')).toBe(
      '\'=HYPERLINK("http://example.test")',
    );
    // In a block, the same cell is quoted too, and stays guarded.
    expect(
      toTsv(
        [
          { id: "r1", title: '=HYPERLINK("http://example.test")' },
          { id: "r2", title: "b" },
        ] as never[],
        columns.slice(0, 1),
        "en",
        NO_PEOPLE,
      ),
    ).toBe('"\'=HYPERLINK(""http://example.test"")"\nb');
    expect(copied("-1+cmd|' /C calc'!A0")).toBe("'-1+cmd|' /C calc'!A0");
    expect(copied("@SUM(1)")).toBe("'@SUM(1)");
  });

  it("takes a formatted text as it was typed, marks and all", () => {
    expect(
      toTsv(
        [{ id: "r1", title: "**a** b" }] as never[],
        [
          { name: "title", fieldType: "long_text", config: { richText: true } },
        ] as never[],
        "en",
        NO_PEOPLE,
      ),
    ).toBe("**a** b");
  });

  it("leaves numbers as numbers, signed or not", () => {
    expect(copied("-5")).toBe("-5");
    expect(copied("+33 6 12 34 56 78")).toBe("+33 6 12 34 56 78");
    expect(copied("-1,234.50")).toBe("-1,234.50");
    expect(copied("-")).toBe("'-");
  });

  it("pastes back what it copied, without the guard", () => {
    for (const value of [
      "=1+1",
      "-1+cmd",
      "@handle",
      "+x",
      "'quoted",
      "'=kept",
      "-5",
    ]) {
      expect(parseClipboard(copied(value))).toEqual([[value]]);
    }
    expect(parseClipboard(`${copied("=a")}\t${copied("b")}`)).toEqual([
      ["=a", "b"],
    ]);
  });

  it("leaves a lone cell's quotes alone, and pastes it back as it was", () => {
    for (const value of ['a"b', '"quoted"', '5" screen', '{"a": [1, 2]}']) {
      expect(copied(value)).toBe(value);
      expect(parseClipboard(copied(value))).toEqual([[value]]);
    }
  });

  it("still protects a lone cell that holds a tab or a line", () => {
    expect(copied("a\tb")).toBe('"a\tb"');
    expect(parseClipboard(copied('q"uo\nte'))).toEqual([['q"uo\nte']]);
  });

  it("keeps a block's quoting, cell by cell", () => {
    const text = toTsv(
      [
        { id: "r1", title: 'a"b' },
        { id: "r2", title: "c" },
      ] as never[],
      columns.slice(0, 1),
      "en",
      NO_PEOPLE,
    );
    expect(text).toBe('"a""b"\nc');
    expect(parseClipboard(text)).toEqual([['a"b'], ["c"]]);
  });

  it("leaves the quotes of a text that came from elsewhere", () => {
    expect(parseClipboard('"quoted"')).toEqual([['"quoted"']]);
  });
  it("fills a single value across a range of fields too", () => {
    const plan = planPaste({
      matrix: [["7"]],
      rows: [{ id: "r1" }] as never[],
      columns,
      startRow: 0,
      startColumn: 0,
      area: { rows: 1, columns: 2 },
      people: new Map(),
    });
    expect(plan.updates).toEqual([
      { rowId: "r1", values: { title: "7", qty: "7" } },
    ]);
  });

  describe("a copy as a table", () => {
    const rows = [
      { id: "r1", title: 'a <b> & "c"\nd', qty: 1 },
      { id: "r2", title: "=1+1", qty: null },
    ] as never[];
    const copy = (taken: never[], across: number, named = false) =>
      copiedCells(taken, columns.slice(0, across), "en", NO_PEOPLE, { named });

    it("writes two cells or more as one, every text escaped", () => {
      const { text, html } = copy(rows, 2);
      expect(html).toBe(
        "<table>" +
          "<tr><td>a &lt;b&gt; &amp; &quot;c&quot;<br>d</td><td>1</td></tr>" +
          "<tr><td>'=1+1</td><td></td></tr>" +
          "</table>",
      );
      expect(text).toBe('"a <b> & ""c""\nd"\t1\n\'=1+1\t');
      expect(copy(rows, 1).html).toBeDefined();
    });

    it("leaves a lone cell a text, unless it is empty", () => {
      expect(copy(rows.slice(0, 1), 1).html).toBeUndefined();
      // An empty text leaves nothing for another tab to read.
      const empty = copiedCells(
        rows.slice(1),
        columns.slice(1, 2),
        "en",
        NO_PEOPLE,
      );
      expect(empty.text).toBe("");
      expect(empty.html).toBe("<table><tr><td></td></tr></table>");
    });

    it("writes a date for a person to read, and no spreadsheet to misread", () => {
      const dated = (name: string, kind: string, timeZone?: string) => ({
        name,
        label: name,
        fieldType: name,
        config: {},
        dateFormat: { format: "eu", timeZone },
        kind,
        error: null,
        insertable: true,
      });
      const { text, html } = copiedCells(
        [
          {
            id: "r1",
            date: "2026-03-04",
            datetime: "2026-03-04T09:05:30+00:00",
            created_time: "2026-03-04T23:05:30.123+00:00",
            formula: "2026-03-04",
          },
        ] as never[],
        [
          dated("date", "date"),
          { ...dated("datetime", "datetime"), config: { date: TOKYO } },
          dated("created_time", "datetime", "Asia/Tokyo"),
          dated("formula", "date"),
        ] as never[],
        "en",
        NO_PEOPLE,
      );
      expect(html).toBe(
        "<table><tr><td>2026-03-04</td><td>2026-03-04 18:05</td>" +
          "<td>2026-03-05 08:05</td><td>2026-03-04</td></tr></table>",
      );
      // The text keeps the instant whole, to be pasted here.
      expect(text.split("\t").slice(0, 2)).toEqual([
        "2026-03-04",
        "2026-03-04T09:05:30+00:00",
      ]);
    });

    it("puts the names of the fields over the cells when asked", () => {
      const { text, html, cells } = copy(rows.slice(1), 2, true);
      expect(text).toBe("Title\tQty\n'=1+1\t");
      expect(html).toBe(
        "<table><tr><th>Title</th><th>Qty</th></tr>" +
          "<tr><td>'=1+1</td><td></td></tr></table>",
      );
      // Pasted back, each line keeps the cells it was copied from.
      const plan = planPaste({
        matrix: parseClipboard(text),
        exact: cells,
        rows: [],
        columns: columns.slice(0, 2),
        startRow: 0,
        startColumn: 0,
        people: new Map(),
      });
      expect(plan.inserts).toEqual([
        { title: "Title" },
        { title: "=1+1", qty: null },
      ]);
    });
  });

  describe("what a paste covers", () => {
    const block = [
      ["a", "1"],
      ["b", "2"],
    ];
    const over = (rows: number, across: number, matrix = block) =>
      pasteArea(matrix, { rows, columns: across });

    it("is the cells chosen, when they hold it whole some times", () => {
      expect(over(4, 2)).toEqual({ rows: 4, columns: 2, uneven: false });
      expect(over(4, 6)).toEqual({ rows: 4, columns: 6, uneven: false });
      expect(over(10, 1, [["x"]])).toEqual({
        rows: 10,
        columns: 1,
        uneven: false,
      });
    });

    it("is what was copied where it goes past them", () => {
      expect(over(1, 1)).toEqual({ rows: 2, columns: 2, uneven: false });
      // Repeated down the cells of one field, as wide as it was copied.
      expect(over(6, 1)).toEqual({ rows: 6, columns: 2, uneven: false });
    });

    it("is what was copied, once, where it would fill them in part", () => {
      for (const [rows, across] of [
        [3, 2],
        [4, 3],
        [5, 1],
      ] as const) {
        expect(over(rows, across)).toEqual({
          rows: 2,
          columns: 2,
          uneven: true,
        });
      }
    });
  });

  it("repeats a block over the cells it covers, its exact values too", () => {
    const plan = planPaste({
      matrix: [
        ["a", "1"],
        ["b", "2"],
      ],
      exact: [
        [
          { fieldType: "text", value: "A whole" },
          { fieldType: "number", value: 1.5 },
        ],
        [
          { fieldType: "text", value: "B whole" },
          { fieldType: "number", value: 2.5 },
        ],
      ],
      rows: ["r1", "r2", "r3", "r4"].map((id) => ({ id })) as never[],
      columns,
      startRow: 0,
      startColumn: 0,
      area: { rows: 4, columns: 2 },
      people: new Map(),
    });
    expect(plan.inserts).toEqual([]);
    expect(
      plan.updates.map(({ rowId, values }) => [
        rowId,
        values.title,
        values.qty,
      ]),
    ).toEqual([
      ["r1", "A whole", 1.5],
      ["r2", "B whole", 2.5],
      ["r3", "A whole", 1.5],
      ["r4", "B whole", 2.5],
    ]);
  });

  it("counts a value repeated each time it has no place", () => {
    const over = (canInsert: boolean) =>
      planPaste({
        matrix: [["a"], ["b"]],
        rows: [{ id: "r1" }] as never[],
        columns: columns.slice(0, 1),
        startRow: 0,
        startColumn: 0,
        area: { rows: 2, columns: 3 },
        people: new Map(),
        canInsert,
      }).unplaced;
    // Two fields past the last on each line; or the whole second line.
    expect(over(true)).toBe(4);
    expect(over(false)).toBe(5);
  });

  it("reads lines ended the way any system ends them", () => {
    expect(parseClipboard("a\tb\r\nc\td\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(parseClipboard("a\tb\n")).toEqual([["a", "b"]]);
    expect(parseClipboard("lone\n")).toEqual([["lone"]]);
  });

  it("reads a long paste as a short one: a cell of several lines stays one cell", () => {
    const line = 'n\t"two\nlines ""q"""\t3';
    for (const length of [2, 5_100, 130_000]) {
      const matrix = parseClipboard(
        Array<string>(length).fill(line).join("\n"),
      );
      expect(matrix).toHaveLength(length);
      expect(matrix.at(-1)).toEqual(["n", 'two\nlines "q"', "3"]);
    }
    const wide = Array<string>(600).fill('"a\nb"').join("\t");
    expect(parseClipboard(`${wide}\n${wide}`)[1]).toHaveLength(600);
  });

  it("splits plainly what is no block of cells", () => {
    expect(parseClipboard('"open\tx\ny')).toEqual([['"open', "x"], ["y"]]);
    expect(parseClipboard("a\tb\nc")).toEqual([["a", "b"], ["c"]]);
  });

  it("copies a block's cells apart, a field's quotes and all", () => {
    const rows = [
      { id: "r1", title: 'say "hi"', qty: "2" },
      { id: "r2", title: "b", qty: null },
    ] as never[];
    expect(toTsv(rows, columns.slice(0, 2), "en", NO_PEOPLE)).toBe(
      '"say ""hi"""\t2\nb\t',
    );
    // One field of two rows is a block too.
    expect(toTsv(rows, columns.slice(0, 1), "en", NO_PEOPLE)).toBe(
      '"say ""hi"""\nb',
    );
  });

  it("copies people by name and a list's options as a list, a comma kept inside one", () => {
    const people = new Map([
      ["u1", { id: "u1", displayName: "Doe, Jane" }],
      ["u2", { id: "u2", displayName: "Sam" }],
    ]) as never;
    const fields = [
      {
        name: "owners",
        label: "Owners",
        fieldType: "user",
        config: {},
        kind: "user",
        holds: "people",
        error: null,
        insertable: true,
      },
      {
        name: "tags",
        label: "Tags",
        fieldType: "multi_select",
        config: {},
        kind: "multi_select",
        error: null,
        insertable: true,
      },
    ] as never[];
    expect(
      toTsv(
        [
          { id: "r1", owners: ["u1", "u2", "gone"], tags: ["a, b", "c"] },
        ] as never[],
        fields,
        "en",
        people,
      ),
    ).toBe('"""Doe, Jane"", Sam, "\t"""a, b"", c"');
  });

  it("copies a date as the day it is, whatever the field shows", () => {
    const due = {
      name: "due",
      label: "Due",
      fieldType: "date",
      config: { date: { format: "eu" } },
      kind: "date",
      error: null,
      insertable: true,
    };
    expect(
      toTsv(
        [{ id: "r1", due: "2026-03-04" }] as never[],
        [due] as never[],
        "en",
        NO_PEOPLE,
      ),
    ).toBe("2026-03-04");
    const at = { ...due, name: "at", fieldType: "datetime", kind: "datetime" };
    expect(
      toTsv(
        [{ id: "r1", at: "2026-03-04T10:00:00Z" }] as never[],
        [at] as never[],
        "en",
        NO_PEOPLE,
      ),
    ).toBe("2026-03-04T10:00:00Z");
    // An empty day is an empty cell.
    expect(
      toTsv(
        [{ id: "r1", due: null }] as never[],
        [due] as never[],
        "en",
        NO_PEOPLE,
      ),
    ).toBe("");
  });

  it("copies a file by its name, never as an object", () => {
    const files = {
      name: "files",
      label: "Files",
      fieldType: "attachment",
      config: {},
      kind: "text",
      holds: "files",
      error: null,
      insertable: true,
    };
    const text = toTsv(
      [
        { id: "r1", files: [{ key: "k", filename: "a.pdf", size: 3 }] },
      ] as never[],
      [files] as never[],
      "en",
      NO_PEOPLE,
    );
    expect(text).toContain("a.pdf");
    expect(text).not.toContain("object");
  });

  it("pastes the rows of a copied link, and no text into one", () => {
    const client = {
      name: "client",
      label: "Client",
      fieldType: "relation_one_to_many",
      config: {},
      kind: "relation",
      error: null,
      insertable: true,
      relation: {
        kind: "one_to_many",
        direction: "forward",
        targetTableId: "clients",
      },
    } as never;
    const ada = { id: "c1", label: "Ada" };
    const { text, cells } = copiedCells(
      [
        { id: "r1", client: [ada] },
        { id: "r2", client: [] },
      ] as never[],
      [client],
      "en",
      NO_PEOPLE,
    );
    const paste = (exact: typeof cells | null, canInsert = true) =>
      planPaste({
        matrix: [["Ada"], [""]],
        exact,
        canInsert,
        rows: [{ id: "r3", client: [{ id: "c2", label: "Bob" }] }] as never[],
        columns: [client],
        startRow: 0,
        startColumn: 0,
        people: new Map(),
      });
    expect(text).toBe("Ada\n");
    expect(paste(cells)).toMatchObject({
      updates: [{ rowId: "r3", values: { client: [ada] } }],
      inserts: [{ client: [] }],
      refusals: [],
    });
    expect(paste(null)).toMatchObject({
      updates: [],
      inserts: [],
      refusals: [{ link: "inCell", count: 1, raw: "Ada" }],
    });
  });
});

describe("the text a paste gives", () => {
  const held = (types: string[], text = "", files: File[] = [], html = "") => ({
    types,
    files,
    getData: (type: string) =>
      type === "text/plain" ? text : type === "text/html" ? html : "",
  });
  const shot = new File(["made up"], "image.png", { type: "image/png" });

  it("is none for a picture, a file, or a page's picture", () => {
    expect(textPasted(held(["Files"], "", [shot]))).toBeNull();
    expect(textPasted(held(["text/html", "Files"], "", [shot]))).toBeNull();
    expect(textPasted(held(["text/plain", "Files"], "", [shot]))).toBeNull();
    expect(textPasted(held([]))).toBeNull();
  });

  it("is none for a file of a folder, whose name comes with it", () => {
    expect(
      textPasted(held(["text/plain", "Files"], "image.png", [shot])),
    ).toBeNull();
  });

  it("is a spreadsheet's words, though their table and picture come too", () => {
    const types = ["text/plain", "text/html", "Files"];
    const table = "<table><tr><td>a</td><td>b</td></tr></table>";
    expect(textPasted(held(types, "a\tb", [shot], table))).toBe("a\tb");
    expect(textPasted(held(types.slice(0, 2), "a\tb", [], table))).toBe("a\tb");
  });

  it("is the empty text of an empty cell, which a browser may not name", () => {
    expect(textPasted(held(["text/plain"]))).toBe("");
    const empty = "<table><tr><td></td></tr></table>";
    for (const html of [
      empty,
      `<meta charset='utf-8'>${empty}`,
      `<html>\r\n<body>\r\n<!--StartFragment-->${empty.replace(
        "<tr>",
        '<tbody style="color: black"><tr>',
      )}<!--EndFragment-->\r\n</body>\r\n</html>`,
    ])
      expect(textPasted(held(["text/html"], "", [], html)), html).toBe("");
  });

  it("is none for a page's table that holds more, or for no table", () => {
    for (const html of [
      "<hr>",
      "<html><body><!--StartFragment--></body></html>",
      "<table><tr><td><img src='a.png'></td></tr></table>",
      "<table><tr><td>a</td></tr></table>",
      `${"<!-- a -->".repeat(5_000)}a`,
    ])
      expect(textPasted(held(["text/html"], "", [], html)), html).toBeNull();
  });
});

describe("what a copy keeps of its cells", () => {
  const rounded = {
    name: "price",
    label: "Price",
    fieldType: "number",
    config: { number: { precision: 2 } },
    kind: "number",
    error: null,
    insertable: true,
  };
  const duration = {
    name: "spent",
    label: "Spent",
    fieldType: "duration",
    config: {},
    kind: "number",
    error: null,
    insertable: true,
  };
  const named = {
    name: "title",
    label: "Title",
    fieldType: "text",
    config: {},
    kind: "text",
    error: null,
    insertable: true,
  };
  const target = [{ id: "t1" }] as never[];
  const paste = (
    text: string,
    field: unknown,
    exact: ReturnType<typeof copiedCells>["cells"] | null,
  ) =>
    planPaste({
      matrix: parseClipboard(text),
      exact,
      rows: target,
      columns: [field] as never[],
      startRow: 0,
      startColumn: 0,
      people: new Map(),
    }).updates[0]?.values;

  it("shows the rounded text, and keeps the exact value", () => {
    const { text, cells } = copiedCells(
      [{ id: "r1", price: "1.23456789012" }] as never[],
      [rounded] as never[],
      "en",
      NO_PEOPLE,
    );
    expect(text).toBe("1.23");
    expect(paste(text, rounded, cells)).toEqual({ price: "1.23456789012" });
  });

  it("keeps a tiny number and a duration to the second", () => {
    for (const [field, value] of [
      [rounded, "0.000000000001"],
      [duration, 3661],
      [duration, 59],
    ] as const) {
      const { text, cells } = copiedCells(
        [{ id: "r1", [field.name]: value }] as never[],
        [field] as never[],
        "en",
        NO_PEOPLE,
      );
      expect(paste(text, field, cells)).toEqual({ [field.name]: value });
    }
  });

  it("reads the text when the field it lands in is of another type", () => {
    const { text, cells } = copiedCells(
      [{ id: "r1", price: "1.23456789012" }] as never[],
      [rounded] as never[],
      "en",
      NO_PEOPLE,
    );
    expect(paste(text, named, cells)).toEqual({ title: "1.23" });
  });

  it("reads the text when nothing was kept for it", () => {
    expect(paste("1.23", rounded, null)).toEqual({ price: "1.23" });
  });

  it("keeps a copied instant's decimals where the column keeps them", () => {
    const seven = "2024-03-31T02:30:00.1234567+00:00";
    const instant = {
      name: "at",
      label: "At",
      fieldType: "datetime",
      config: {},
      kind: "datetime",
      error: null,
      insertable: true,
    };
    const copied = [[{ fieldType: "datetime", value: seven }]] as never;
    expect(
      paste("31/03/2024", { ...instant, instantDigits: 7 }, copied),
    ).toEqual({ at: seven });
    expect(paste(seven, instant, copied)).toBeUndefined();
    // Pasted as text, an instant keeps the decimals its column keeps.
    expect(paste(seven, { ...instant, instantDigits: 7 }, null)?.at).toMatch(
      /\.1234567/,
    );
  });

  it("takes what a copy kept over what its text says", () => {
    const done = {
      name: "done",
      label: "Done",
      fieldType: "boolean",
      config: {},
      kind: "boolean",
      error: null,
      insertable: true,
    };
    expect(paste("", done, [[{ fieldType: "boolean", value: true }]])).toEqual({
      done: true,
    });
    expect(paste("x", named, [[{ fieldType: "text", value: null }]])).toEqual({
      title: null,
    });
    // An object is no value to take as it was: its text is read.
    const data = {
      name: "data",
      label: "Data",
      fieldType: "json",
      config: {},
      kind: "text",
      error: null,
      insertable: true,
    };
    expect(
      paste('{"b":2}', data, [[{ fieldType: "json", value: { a: 1 } }]]),
    ).not.toEqual({ data: { a: 1 } });
  });

  it("pastes back a list whose options hold a comma, a semicolon or a quote", () => {
    const marks = {
      name: "marks",
      label: "Marks",
      fieldType: "multi_select",
      config: {
        options: ["a,b", "c;d", '"x"', "plain"].map((name) => ({
          name,
          color: "gray",
        })),
      },
      kind: "text",
      error: null,
      insertable: true,
    };
    const value = ["a,b", "c;d", '"x"', "plain"];
    const { text, cells } = copiedCells(
      [{ id: "r1", marks: value }] as never[],
      [marks] as never[],
      "en",
      NO_PEOPLE,
    );
    expect(text).toBe('"a,b", "c;d", """x""", plain');
    expect(paste(text, marks, cells)).toEqual({ marks: value });
  });

  it("never takes a list or an object as an exact value", () => {
    const files = {
      name: "files",
      label: "Files",
      fieldType: "attachment",
      config: {},
      kind: "text",
      error: null,
      insertable: true,
    };
    const plan = planPaste({
      matrix: [["a.pdf"]],
      exact: [[{ fieldType: "attachment", value: [{ key: "k" }] }]],
      rows: target,
      columns: [files] as never[],
      startRow: 0,
      startColumn: 0,
      people: new Map(),
    });
    // The text is read, and a file's name is no file: nothing is written.
    expect(plan.updates).toEqual([]);
    expect(plan.refusals).toMatchObject([{ count: 1, raw: "a.pdf" }]);
  });
  it("takes a copied checkbox as it was, and an empty cell as empty", () => {
    const done = {
      name: "done",
      label: "Done",
      fieldType: "boolean",
      config: {},
      kind: "boolean",
      error: null,
      insertable: true,
    };
    expect(
      paste("yes", done, [[{ fieldType: "boolean", value: true }]]),
    ).toEqual({ done: true });
    expect(paste("", named, [[{ fieldType: "text", value: null }]])).toEqual({
      title: null,
    });
  });

  it("reads a list's option from its text, not from what was copied", () => {
    const stage = {
      name: "stage",
      label: "Stage",
      fieldType: "single_select",
      config: { options: [{ name: "Open", color: "gray" }] },
      kind: "select",
      error: null,
      insertable: true,
    };
    // Copied from another table, whose list held an option this one lacks.
    expect(
      paste("Closed", stage, [
        [{ fieldType: "single_select", value: "Closed" }],
      ]),
    ).toBeUndefined();
  });
});

describe("the options a paste would make", () => {
  const list = (
    name: string,
    fieldType: string,
    config: Record<string, unknown> = {},
  ) => ({
    name,
    label: name,
    fieldType,
    config: { options: [{ name: "Open", color: "gray" }], ...config },
    kind: "select",
    error: null,
    insertable: true,
  });
  const plan = (text: string, given: object[], mayAddOptions = true) =>
    planPaste({
      matrix: parseClipboard(text),
      rows: [{ id: "r1" }, { id: "r2" }, { id: "r3" }] as never[],
      columns: given as never[],
      startRow: 0,
      startColumn: 0,
      people: new Map(),
      mayAddOptions,
    });
  const made = (text: string, given: object[], mayAddOptions?: boolean) =>
    plan(text, given, mayAddOptions).newOptions.map(({ column, names }) => [
      column.name,
      names,
    ]);

  it("names each once, by field, beside the cells it refuses", () => {
    const stage = list("stage", "single_select");
    const tags = list("tags", "multi_select");
    const pasted = "Late\tOpen, Red\nlate\tRed, Blue\nopen\tOpen";
    expect(made(pasted, [stage, tags])).toEqual([
      ["stage", ["Late"]],
      ["tags", ["Red", "Blue"]],
    ]);
    // Left as they are until the options are made.
    const { updates, refusals } = plan(pasted, [stage, tags]);
    expect(updates).toEqual([
      { rowId: "r3", values: { stage: "Open", tags: ["Open"] } },
    ]);
    expect(refusals.map(({ count }) => count)).toEqual([2, 2]);
  });

  it("names none to who may not make them, nor for a list that is closed", () => {
    const stage = list("stage", "single_select");
    expect(made("Late", [stage], false)).toEqual([]);
    const closed = list("closed", "single_select", { preventNewOptions: true });
    expect(made("Late", [closed])).toEqual([]);
    // A number refused has no option to make.
    expect(made("Late", [{ ...stage, fieldType: "number" }])).toEqual([]);
  });

  it("names none for a list they would overfill", () => {
    const options = Array.from({ length: 198 }, (_, at) => ({
      name: `Option ${at}`,
      color: "gray",
    }));
    const full = list("full", "single_select", { options });
    expect(made("Late\nPaid", [full])).toEqual([["full", ["Late", "Paid"]]]);
    expect(made("Late\nPaid\nSent", [full])).toEqual([]);
  });
});

describe("what a paste could not place", () => {
  const plan = (input: { text: string; rows?: number; canInsert?: boolean }) =>
    planPaste({
      matrix: parseClipboard(input.text),
      rows: Array.from({ length: input.rows ?? 1 }, (_, index) => ({
        id: `r${index}`,
      })) as never[],
      columns: columns.slice(0, 2),
      startRow: 0,
      startColumn: 0,
      people: new Map(),
      ...(input.canInsert === undefined ? {} : { canInsert: input.canInsert }),
    });

  it("says nothing of a block that fits", () => {
    expect(plan({ text: "a\t1\nb\t2", rows: 2 }).unplaced).toBe(0);
  });

  it("counts what runs past the last field", () => {
    const wide = plan({ text: "a\t1\textra\tmore" });
    expect(wide.unplaced).toBe(2);
    expect(wide.updates[0]?.values).toEqual({ title: "a", qty: "1" });
  });

  it("does not count an empty cell past the last field", () => {
    expect(plan({ text: "a\t1\t\t" }).unplaced).toBe(0);
  });

  it("counts the rows it may not add, value by value", () => {
    const long = plan({ text: "a\t1\nb\t2\nc", canInsert: false });
    expect(long.inserts).toEqual([]);
    expect(long.unplaced).toBe(3);
  });

  it("adds the rows it may add", () => {
    const long = plan({ text: "a\nb", canInsert: true });
    expect(long.inserts).toEqual([{ title: "b" }]);
    expect(long.unplaced).toBe(0);
  });
  it("counts the values of a row it may not add, empty cells aside", () => {
    expect(plan({ text: "a\t1\nx\t\ty", canInsert: false }).unplaced).toBe(2);
  });
});

describe("a paste read in the reader's language", () => {
  const rows = [{ id: "r1" }] as never[];
  const paste = (text: string, decimalMark?: "." | ",") =>
    planPaste({
      matrix: [[text]],
      rows,
      columns,
      startRow: 0,
      startColumn: 1,
      people: new Map(),
      ...(decimalMark ? { reading: { decimalMark, timeZone: "UTC" } } : {}),
    });

  it("gives 1,234 the value its language writes", () => {
    expect(paste("1,234", ".").updates[0]?.values.qty).toBe("1234");
    expect(paste("1,234", ",").updates[0]?.values.qty).toBe("1.234");
  });

  it("counts it as skipped when nothing says what its comma is", () => {
    expect(paste("1,234")).toMatchObject({
      updates: [],
      refusals: [{ count: 1, raw: "1,234" }],
    });
  });
});

describe("a paste that reads two ways", () => {
  const rows = [{ id: "r1" }] as never[];
  const fields = [
    {
      name: "qty",
      label: "Qty",
      fieldType: "number",
      config: {},
      kind: "number",
      error: null,
      insertable: true,
    },
    {
      name: "day",
      label: "Day",
      fieldType: "date",
      config: {},
      kind: "date",
      error: null,
      insertable: true,
    },
    {
      name: "us",
      label: "Us",
      fieldType: "date",
      config: { date: { format: "us" } },
      kind: "date",
      error: null,
      insertable: true,
    },
  ] as never[];
  const paste = (
    text: string,
    startColumn: number,
    reading: Parameters<typeof planPaste>[0]["reading"],
  ) =>
    planPaste({
      matrix: [[text]],
      rows,
      columns: fields,
      startRow: 0,
      startColumn,
      people: new Map(),
      reading,
    });
  const french = {
    decimalMark: ",",
    dayOrder: "day-first",
    timeZone: "UTC",
  } as const;
  const english = { decimalMark: ".", timeZone: "UTC" } as const;

  it("refuses 1.234 in French and says so, and keeps it in English", () => {
    expect(paste("1.234", 0, french)).toMatchObject({
      updates: [],
      refusals: [{ refused: { code: "ambiguous_point" }, count: 1 }],
    });
    expect(paste("1.234", 0, english).updates[0]?.values.qty).toBe("1.234");
    expect(paste("1.5", 0, french).updates[0]?.values.qty).toBe("1.5");
  });

  it("takes 1.234 as a German's grid shows it, unless a point writes decimals beside it", () => {
    const german = { ...french, shownIn: "de" } as const;
    expect(paste("1.234", 0, german).updates[0]?.values.qty).toBe("1234");
    const many = (...lines: string[][]) =>
      planPaste({
        matrix: lines,
        rows: [{ id: "r1" }, { id: "r2" }] as never[],
        columns: [
          fields[0],
          Object.assign({}, fields[0], { name: "of" }),
        ] as never,
        startRow: 0,
        startColumn: 0,
        people: new Map(),
        reading: german,
      });
    const { updates, refusals } = many(["1.234", "1.234"], ["2.500", "2.5"]);
    expect(updates.map(({ values }) => values)).toEqual([
      { qty: "1234" },
      { qty: "2500", of: "2.5" },
    ]);
    expect(refusals).toMatchObject([
      { column: { name: "of" }, refused: { code: "ambiguous_point" } },
    ]);
  });

  it("settles a date in French, and refuses it in English", () => {
    expect(paste("03/04/2026", 1, french).updates[0]?.values.day).toBe(
      "2026-04-03",
    );
    expect(paste("03/04/2026", 1, english)).toMatchObject({
      updates: [],
      refusals: [{ refused: { code: "ambiguous_date" }, count: 1 }],
    });
    expect(paste("13/04/2026", 1, english).updates[0]?.values.day).toBe(
      "2026-04-13",
    );
    expect(paste("03/04/2026", 2, english).updates[0]?.values.us).toBe(
      "2026-03-04",
    );
  });
});

describe("what a paste says it could not do", () => {
  i18n.activate("en");
  const field = (name: string, fieldType: string) =>
    ({ name, label: name, fieldType, config: {}, error: null }) as never;
  const landed = { updates: [], inserts: [], refusals: [], unplaced: 0 };
  const why = () => "why";

  it("says nothing when every value landed", () => {
    expect(pasteWarnings(landed, 1, why)).toEqual([]);
  });

  it("gathers the refused values by field and reason, the first one shown", () => {
    const fields = [field("state", "single_select"), field("total", "formula")];
    const plan = planPaste({
      matrix: [
        ["", "1"],
        ["Urgent", "2"],
        ["Late", "3"],
      ],
      rows: [{ id: "r1" }, { id: "r2" }, { id: "r3" }] as never[],
      columns: fields,
      startRow: 0,
      startColumn: 0,
      people: new Map(),
    });
    expect(plan.refusals).toEqual([
      { column: fields[1], refused: undefined, count: 3, line: 0, raw: "1" },
      {
        column: fields[0],
        refused: { code: "invalid_cell" },
        count: 2,
        line: 1,
        raw: "Urgent",
      },
    ]);
    // The grid numbers rows from 1, and the paste began on the 23rd.
    expect(pasteWarnings(plan, 23, why)).toEqual([
      {
        said: "5 pasted values were refused: their cells were left as they were",
        reasons: [
          "Row 23, “1”, and 2 more: why",
          "Row 24, “Urgent”, and 1 more: why",
        ],
        stays: true,
      },
    ]);
  });

  it("leaves by itself when only calculated fields took nothing", () => {
    const [notice] = pasteWarnings(
      {
        ...landed,
        refusals: [
          {
            column: field("total", "formula"),
            refused: undefined,
            count: 1,
            line: 0,
            raw: "3",
          },
        ],
      },
      1,
      why,
    );
    expect(notice).toMatchObject({
      stays: false,
      reasons: ["Row 1, “3”: why"],
    });
  });

  it("quotes a long text short, and a few reasons of many", () => {
    const refusals = Array.from({ length: 6 }, (_, index) => ({
      column: field(`f${String(index)}`, "number"),
      refused: { code: "invalid_cell" as const },
      count: 1,
      line: 0,
      raw: `a\n${"b".repeat(80)}`,
    }));
    const [notice] = pasteWarnings({ ...landed, refusals }, 1, why);
    expect(notice?.reasons).toHaveLength(5);
    expect(notice?.reasons[0]).toBe(`Row 1, “a ${"b".repeat(37)}…”: why`);
    expect(notice?.reasons[4]).toBe("and 2 other reasons");
  });

  it("counts apart the values it had no place for", () => {
    expect(pasteWarnings({ ...landed, unplaced: 2 }, 1, why)).toEqual([
      {
        said: "2 pasted values have no place in this view and were not added",
        reasons: [],
        stays: false,
      },
    ]);
  });
});
