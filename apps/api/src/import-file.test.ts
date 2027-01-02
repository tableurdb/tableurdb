import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { coerceCellValue, madeNames } from "@tableurdb/core";
import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import {
  cleanHeaders,
  detectImportFormat,
  excelText,
  IMPORT_LIMITS,
  linkedFilename,
  maxImportBytes,
  readImportFile,
  scanImportFile,
  scanWorkbook,
  type SheetRow,
} from "./import-file.js";
import { archiveOf } from "./archive-of.test-helpers.js";
import { cellsOf, onDisk, readImport } from "./import-file.test-helpers.js";

async function workbookBytes(rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Données");
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe("detectImportFormat", () => {
  it("reads the extension", () => {
    expect(detectImportFormat("Clients.CSV")).toBe("csv");
    expect(detectImportFormat("export.tsv")).toBe("tsv");
    expect(detectImportFormat("dump.json")).toBe("json");
    expect(detectImportFormat("budget.xlsx")).toBe("xlsx");
    expect(detectImportFormat("Vacances.ics")).toBe("ics");
  });

  it("rejects other files", () => {
    for (const name of ["macro.xlsm", "noextension"]) {
      expect(() => detectImportFormat(name)).toThrow(
        expect.objectContaining({ code: "import_format_unknown" }),
      );
    }
    expect(() => detectImportFormat("Sales.XLS")).toThrow(
      expect.objectContaining({ code: "import_old_excel" }),
    );
  });
});

describe("linkedFilename", () => {
  const at = "https://files.example.org";

  it("takes the name the server gives, then the address's, when either says a format", () => {
    expect(
      linkedFilename({
        url: `${at}/spreadsheets/d/abc/export?format=csv`,
        filename: "Budget - Sheet1.csv",
        contentType: "text/csv",
      }),
    ).toBe("Budget - Sheet1.csv");
    expect(
      linkedFilename({
        url: `${at}/data/Ventes%20%C3%A9t%C3%A9.xlsx?raw=1`,
        filename: "download",
        contentType: "application/octet-stream",
      }),
    ).toBe("Ventes été.xlsx");
  });

  it("names the format the type says when no name says one", () => {
    expect(
      linkedFilename({
        url: `${at}/export`,
        filename: undefined,
        contentType: "text/tab-separated-values",
      }),
    ).toBe("export.tsv");
    expect(
      linkedFilename({
        url: `${at}/`,
        filename: undefined,
        contentType: "application/json",
      }),
    ).toBe("files.example.org.json");
    expect(
      linkedFilename({
        url: `${at}/report/csv`,
        filename: undefined,
        contentType: "text/csv",
      }),
    ).toBe("csv.csv");
  });

  it("believes the type over a name that ends in .xls", () => {
    const xlsx =
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    for (const [filename, contentType, name] of [
      [undefined, "text/csv", "sales.csv"],
      ["Sales 2026.xls", "text/csv", "Sales 2026.csv"],
      ["Sales 2026.XLS", xlsx, "Sales 2026.xlsx"],
    ] as const) {
      const file = { url: `${at}/export/sales.xls`, filename, contentType };
      expect(linkedFilename(file)).toBe(name);
    }
  });

  it("says a web page is one, whatever its address ends in", () => {
    expect(() =>
      linkedFilename({
        url: `${at}/owner/repo/blob/main/clients.csv`,
        filename: undefined,
        contentType: "text/html",
      }),
    ).toThrow(expect.objectContaining({ code: "download_is_a_page" }));
  });

  it("refuses a file no name and no type says an import takes", () => {
    for (const file of [
      {
        url: `${at}/archive.zip`,
        filename: undefined,
        contentType: "application/zip",
      },
      {
        url: `${at}/macro.xlsm`,
        filename: "macro.xlsm",
        contentType: undefined,
      },
      { url: `${at}/%E0%A4%A`, filename: undefined, contentType: "text/plain" },
    ]) {
      expect(() => linkedFilename(file)).toThrow(
        expect.objectContaining({ code: "invalid_import" }),
      );
    }
    expect(() =>
      linkedFilename({
        url: `${at}/sales.xls`,
        filename: undefined,
        contentType: "application/vnd.ms-excel",
      }),
    ).toThrow(expect.objectContaining({ code: "import_old_excel" }));
  });
});

describe("cleanHeaders", () => {
  it("names blank headers in the importer's language, and numbers repeats", () => {
    expect(cleanHeaders(["Nom", "", "nom", "  Ville  "], "Champ")).toEqual([
      "Nom",
      "Champ 2",
      "nom (2)",
      "Ville",
    ]);
    expect(cleanHeaders(["", "Field 1"], "Field")).toEqual([
      "Field 1",
      "Field 1 (2)",
    ]);
  });

  it("finds a free name when a repeat meets a name already there", () => {
    expect(cleanHeaders(["a", "a (2)", "a"], "Field")).toEqual([
      "a",
      "a (2)",
      "a (3)",
    ]);
    expect(cleanHeaders(["a", "A", "a (2)"], "Field")).toEqual([
      "a",
      "A (2)",
      "a (2) (2)",
    ]);
  });

  it("keeps room for the counter in a name cut to 100", () => {
    const long = "x".repeat(150);
    const names = cleanHeaders([long, long, long], "Field");
    expect(new Set(names).size).toBe(3);
    for (const name of names) expect(name.length).toBeLessThanOrEqual(100);
    expect(names[1]?.endsWith(" (2)")).toBe(true);
  });

  it("never cuts a character in two", () => {
    const names = cleanHeaders([`${"x".repeat(99)}🌍`], "Field");
    expect(names[0]).toBe("x".repeat(99));
  });
});

describe("the encoding of a text file", () => {
  it("reads UTF-8 and says so", async () => {
    const read = await readImport("csv", "nom\nHélène\n");
    expect(read.preview.encoding).toBe("utf-8");
    expect(read.shape.encoding).toBeUndefined();
    expect(cellsOf(read.rows)).toEqual([["Hélène"]]);
  });

  it("reads a character cut between two reads of the file", async () => {
    const lines = `${"x".repeat(999)}\n`.repeat(1048);
    const before = `nom\n${lines}${"y".repeat(570)}\n`;
    expect(Buffer.byteLength(before)).toBe(1024 * 1024 - 1);
    const read = await readImport("csv", `${before}éa\n`, { batch: 2000 });
    expect(read.preview.encoding).toBe("utf-8");
    expect(read.rows.at(-1)?.cells).toEqual(["éa"]);
  });

  it("reads Windows-1252, says so, and reads it the same way twice", async () => {
    const bytes = Buffer.from([
      ...Buffer.from("nom\nH\xe9l\xe8ne\n", "latin1"),
      0x80,
      0x20,
      0x92,
      0x0a,
    ]);
    const read = await readImport("csv", bytes);
    expect(read.preview.encoding).toBe("windows-1252");
    expect(read.shape.encoding).toBe("windows-1252");
    expect(read.preview.sample[0]).toEqual(["Hélène"]);
    expect(cellsOf(read.rows)).toEqual([["Hélène"], ["€ ’"]]);
  });

  it("reads UTF-16 by its mark, both ways, as a spreadsheet's Unicode text", async () => {
    const text = "\uFEFFnom\tville\r\nHélène 😀\tŁódź\r\n";
    const little = Buffer.from(text, "utf16le");
    for (const [bytes, encoding] of [
      [little, "utf-16le"],
      [Buffer.from(little).swap16(), "utf-16be"],
    ] as const) {
      const read = await readImport("tsv", bytes);
      expect(read.preview.encoding).toBe(encoding);
      expect(read.shape).toMatchObject({ encoding, headers: ["nom", "ville"] });
      expect(cellsOf(read.rows)).toEqual([["Hélène 😀", "Łódź"]]);
    }
  });

  it("refuses what no encoding reads for sure", async () => {
    const refused = [
      // A byte Windows-1252 does not define.
      Buffer.from([0x6e, 0x6f, 0x6d, 0x0a, 0xe9, 0x81, 0x0a]),
      // UTF-8 and something else in the same file.
      Buffer.concat([Buffer.from("nom\nHélène\n"), Buffer.from([0xe9, 0x0a])]),
      // UTF-16 without its mark, or cut inside a character.
      Buffer.from("nom,ville\nx,y\n", "utf16le"),
      Buffer.from("\uFEFFnom,ville\nx,y\n", "utf16le").subarray(0, -1),
      Buffer.from("\uFEFFnom\n\uD83D\n", "utf16le"),
      // A workbook named .csv.
      await workbookBytes([["nom"], ["x"]]),
    ];
    for (const bytes of refused) {
      await expect(readImport("csv", bytes)).rejects.toMatchObject({
        code: "import_encoding",
      });
    }
  });

  it("refuses a NUL in the header of any format", async () => {
    await expect(readImport("csv", "a\0b,c\n1,2\n")).rejects.toMatchObject({
      code: "import_encoding",
    });
    await expect(readImport("json", '[{"a\\u0000b":1}]')).rejects.toMatchObject(
      { code: "import_encoding" },
    );
  });

  it("leaves a NUL in a row for that row to be refused", async () => {
    const read = await readImport("csv", "nom\nr1\nr\0 2\nr3\n");
    expect(cellsOf(read.rows)).toEqual([["r1"], ["r\0 2"], ["r3"]]);
  });

  it("reads a UTF-8 byte order mark", async () => {
    const read = await readImport("csv", "\uFEFFnom\nx\n");
    expect(read.shape.headers).toEqual(["nom"]);
    expect(read.preview.encoding).toBe("utf-8");
  });

  it("refuses a JSON file that is not UTF-8", async () => {
    await expect(
      readImport("json", Buffer.from('[{"a":"H\xe9l"}]', "latin1")),
    ).rejects.toMatchObject({ code: "import_encoding" });
  });
});

describe("the structure of a text file", () => {
  it("reads lines ended by a carriage return alone", async () => {
    const read = await readImport(
      "csv",
      "nom,ville\rDupont,Paris\rMartin,Lyon\r",
    );
    expect(read.shape.headers).toEqual(["nom", "ville"]);
    expect(cellsOf(read.rows)).toEqual([
      ["Dupont", "Paris"],
      ["Martin", "Lyon"],
    ]);
  });

  it("passes over the lines left empty on top, and the one that names the separator", async () => {
    for (const top of [
      "\n\r\n",
      "sep=;\r\n",
      "\ufeffsep=;\n",
      "\nSEP=;\n",
      "\r\r",
    ]) {
      const read = await readImport("csv", `${top}nom;ville\nDupont;a,b,c\n`);
      expect(read.shape.delimiter).toBe(";");
      expect(read.shape.headers).toEqual(["nom", "ville"]);
      expect(cellsOf(read.rows)).toEqual([["Dupont", "a,b,c"]]);
    }
  });

  it("keeps a first column whose name begins as that line does", async () => {
    const read = await readImport("csv", "sep=;,b\n1,2\n");
    expect(read.shape.headers).toEqual(["sep=;", "b"]);
  });

  it("reads the first row as data when a person says it is", async () => {
    const choice = { noHeader: true };
    const read = await readImport("csv", "\nDupont,12\nMartin,7,Lyon\n", {
      choice,
    });
    expect(read.shape.headers).toEqual(["Field 1", "Field 2", "Field 3"]);
    expect(read.preview.total).toBe(2);
    expect(read.preview.inferred[1]?.fieldType).toBe("number");
    expect(read.rows).toEqual([
      { line: 2, cells: ["Dupont", "12", ""] },
      { line: 3, cells: ["Martin", "7", "Lyon"] },
    ]);
    const sheet = await readImport(
      "xlsx",
      await workbookBytes([[], ["Dupont", 12], ["Martin", 7]]),
      { choice },
    );
    expect(sheet.shape.headers).toEqual(["Field 1", "Field 2"]);
    expect(cellsOf(sheet.rows)).toEqual([
      ["Dupont", "12"],
      ["Martin", "7"],
    ]);
  });

  it("does not count a delimiter inside quotes", async () => {
    const read = await readImport("csv", '"a;b;c",d\n1,2\n');
    expect(read.shape.delimiter).toBe(",");
    expect(read.shape.headers).toEqual(["a;b;c", "d"]);
  });

  it("counts the cells a CSV export guarded, column by column", async () => {
    const read = await readImport("csv", "a,b\n'-1+1,x\n'=y,'plain\n");
    expect(read.preview.guarded).toEqual([2, 0]);
  });
});

describe("the numbers of a JSON file", () => {
  it("keeps each number as it is written", async () => {
    const read = await readImport(
      "json",
      '[{"a":12345678901234567890,"b":0.1234567890123456789,"c":1.50,"d":1e3}]',
    );
    expect(cellsOf(read.rows)).toEqual([
      ["12345678901234567890", "0.1234567890123456789", "1.50", "1e3"],
    ]);
    expect(read.rows[0]?.unreadable).toBeUndefined();
  });

  it("keeps them inside a list and an object", async () => {
    const read = await readImport(
      "json",
      '[{"l":[12345678901234567891,2],"o":{"n":12345678901234567892}}]',
    );
    expect(cellsOf(read.rows)).toEqual([
      ["12345678901234567891, 2", '{"n":12345678901234567892}'],
    ]);
  });

  it("marks a number past what a double holds, on its line, never Infinity", async () => {
    const read = await readImport(
      "json",
      '[{"a":1,"b":2},{"a":1e400,"b":3},{"a":[-1e999],"b":{"c":1E+400}}]',
    );
    expect(read.rows[0]?.unreadable).toBeUndefined();
    expect(read.rows[1]).toMatchObject({ line: 3, unreadable: [0] });
    expect(read.rows[2]).toMatchObject({ line: 4, unreadable: [0, 1] });
    expect(JSON.stringify(read.preview.sample)).not.toContain("Infinity");
    expect(cellsOf(read.rows)[1]).toEqual(["1e400", "3"]);
  });

  it("takes neither a number nor a list as a record", async () => {
    for (const text of ["[1]", "[[1]]", '{"records":[12]}', "12"]) {
      await expect(readImport("json", text)).rejects.toMatchObject({
        code: "import_json_shape",
      });
    }
  });
});

describe("the records of a JSON file", () => {
  it("unwraps the records of a REST export", async () => {
    const read = await readImport(
      "json",
      '[{"id":"r1","createdTime":"2026-01-01","fields":{"a":1,"b":"x"}}]',
    );
    expect(read.shape.headers).toEqual(["a", "b"]);
    expect(cellsOf(read.rows)).toEqual([["1", "x"]]);
  });

  it("keeps every key of a record that only holds a key named fields", async () => {
    const read = await readImport(
      "json",
      '[{"id":7,"name":"alpha","fields":{"x":1}}]',
    );
    expect(read.shape.headers).toEqual(["id", "name", "fields"]);
    expect(cellsOf(read.rows)).toEqual([["7", "alpha", '{"x":1}']]);
  });

  it("keeps a key named fields that holds no object", async () => {
    const read = await readImport("json", '[{"id":7,"fields":3}]');
    expect(read.shape.headers).toEqual(["id", "fields"]);
    expect(cellsOf(read.rows)).toEqual([["7", "3"]]);
  });
});

describe("a formula with no stored value", () => {
  it("keeps its row, with the cell empty, and counts it", async () => {
    const bytes = await workbookBytes([
      ["a", "b"],
      ["x", "y"],
      [{ formula: "1+1" }, { formula: "2+2" }],
      ["z", { formula: "3+3", result: 6 }],
    ]);
    const read = await readImport("xlsx", bytes);
    expect(read.preview.total).toBe(3);
    expect(read.preview.emptyFormulas).toBe(2);
    expect(cellsOf(read.rows)).toEqual([
      ["x", "y"],
      ["", ""],
      ["z", "6"],
    ]);
    expect(read.rows[1]).toMatchObject({ line: 3, emptyFormulas: 2 });
    expect(read.rows[2]?.emptyFormulas).toBeUndefined();
  });

  it("counts one whose stored value is empty or an error", async () => {
    const bytes = await workbookBytes([
      ["a", "b"],
      [
        { formula: "1+1", result: "" },
        { formula: "1/0", result: { error: "#DIV/0!" } },
      ],
    ]);
    const read = await readImport("xlsx", bytes);
    expect(read.preview.total).toBe(1);
    expect(read.preview.emptyFormulas).toBe(2);
  });

  it("still leaves a row that is really blank out", async () => {
    const bytes = await workbookBytes([["a"], ["x"], [null], ["y"]]);
    const read = await readImport("xlsx", bytes);
    expect(read.preview.total).toBe(2);
    expect(read.preview.emptyFormulas).toBe(0);
  });

  it("counts them on each worksheet of a workbook", async () => {
    const bytes = await workbookBytes([["a"], [{ formula: "1+1" }]]);
    const sheets = await onDisk(bytes, (path) =>
      scanWorkbook(path, 100, "Field"),
    );
    expect(sheets[0]).toMatchObject({ emptyFormulas: 1, formulas: 1 });
    expect(sheets[0]?.shape.total).toBe(1);
  });
});

/**
 * A workbook of one sheet, its cells written as a spreadsheet writes them:
 * a row of names, then `rows`, the column's letter and its row left out. A
 * cell takes its column's format, but with the number of one of its own.
 */
function sheetBytes(
  formats: readonly string[],
  names: readonly string[],
  rows: ReadonlyArray<
    ReadonlyArray<readonly [type: string, inside: string, style?: string]>
  >,
  written: { date1904?: string; row?: string; tail?: string } = {},
): Buffer {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const doc =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const letter = (index: number) => String.fromCharCode(65 + index);
  const escaped = (text: string) =>
    text.replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const header = names
    .map(
      (n, i) => `<c r="${letter(i)}1" t="inlineStr"><is><t>${n}</t></is></c>`,
    )
    .join("");
  const body = rows
    .map((cells, at) => {
      const line = String(at + 2);
      const all = cells.map(
        ([type, inside, style], i) =>
          `<c r="${letter(i)}${line}" ${style ?? `s="${String(i + 1)}"`} t="${type}">${inside}</c>`,
      );
      const tail = written.tail ? `<c r="${written.tail}${line}" s="1"/>` : "";
      return `<row r="${line}" ${written.row ?? ""}>${all.join("")}${tail}</row>`;
    })
    .join("");
  return archiveOf([
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${doc}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `<workbook xmlns="${main}" xmlns:r="${doc}"><workbookPr date1904="${written.date1904 ?? "0"}"/><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/styles.xml",
      `<styleSheet xmlns="${main}"><numFmts>${formats.map((f, i) => `<numFmt numFmtId="${String(200 + i)}" formatCode="${escaped(f)}"/>`).join("")}</numFmts><cellXfs><xf numFmtId="0"/>${formats.map((_, i) => `<xf numFmtId="${String(200 + i)}" applyNumberFormat="1"/>`).join("")}</cellXfs></styleSheet>`,
    ],
    ["xl/sharedStrings.xml", `<sst xmlns="${main}"/>`],
    [
      "xl/worksheets/sheet1.xml",
      `<worksheet xmlns="${main}"><sheetData><row r="1">${header}</row>${body}</sheetData></worksheet>`,
    ],
  ]);
}

describe("what a workbook's cells show", () => {
  const n = (value: string) => ["n", `<v>${value}</v>`] as const;

  it("reads a time alone and hours added up, and proposes a duration", async () => {
    // 2026-03-04, and the same day at 8:30.
    const bytes = sheetBytes(
      ["hh:mm", "[h]:mm:ss", "mm:ss", "h:mm\\ AM/PM", "dd/mm/yyyy\\ hh:mm"],
      ["Start", "Total", "Lap", "End", "Seen"],
      [
        [
          n("0.354166666666667"),
          n("1.09375"),
          n("0.00237268518518519"),
          n("0.71875"),
          n("46085.3541666667"),
        ],
        [
          n("0"),
          n("4.20833333333333"),
          n("0.0416666666666667"),
          n("0.5"),
          n("46085"),
        ],
      ],
    );
    const { preview, rows } = await readImport("xlsx", bytes);
    expect(cellsOf(rows)).toEqual([
      ["08:30", "26:15", "00:03:25", "17:15", "2026-03-04 08:30"],
      ["00:00", "101:00", "01:00", "12:00", "2026-03-04"],
    ]);
    expect(preview.inferred.map(({ fieldType }) => fieldType)).toEqual([
      "duration",
      "duration",
      "duration",
      "duration",
      "datetime",
    ]);
  });

  it("reads them alike in a workbook that counts its days from 1904", async () => {
    // Written either way, by one program or another.
    for (const date1904 of ["1", "true"]) {
      const { rows } = await readImport(
        "xlsx",
        sheetBytes(
          ["h:mm", "[h]:mm", "dd/mm/yyyy"],
          ["Start", "Total", "Day"],
          [[n("0.354166666666667"), n("1.09375"), n("44623")]],
          { date1904 },
        ),
      );
      expect(cellsOf(rows)).toEqual([["08:30", "26:15", "2026-03-04"]]);
    }
  });

  it("keeps the day of a time whose format leaves it out, and proposes no duration", async () => {
    const { preview, rows } = await readImport(
      "xlsx",
      sheetBytes(
        ["hh:mm", "hh:mm"],
        ["Seen", "Mixed"],
        [
          [n("46085.3541666667"), n("0.5")],
          [n("46086.75"), ["inlineStr", "<is><t>away</t></is>"]],
        ],
      ),
    );
    expect(cellsOf(rows)).toEqual([
      ["2026-03-04 08:30", "12:00"],
      ["2026-03-05 18:00", "away"],
    ]);
    expect(preview.inferred.map(({ fieldType }) => fieldType)).toEqual([
      "datetime",
      "text",
    ]);
  });

  it("leaves a formula a program wrote with no value empty, and counts it", async () => {
    const { preview, rows } = await readImport(
      "xlsx",
      sheetBytes(
        ["0.00", "[h]:mm", "dd/mm/yyyy", "General"],
        ["Sum", "Worked", "Due", "Name"],
        [
          [
            ["n", "<f>1+1</f><v/>"],
            ["n", "<f>A1*3</f><v></v>"],
            ["n", "<f>B1+30</f><v/>"],
            ["inlineStr", "<is><t>Ada</t></is>"],
          ],
        ],
      ),
    );
    expect(cellsOf(rows)).toEqual([["", "", "", "Ada"]]);
    expect(preview.emptyFormulas).toBe(3);
  });

  it("keeps the zeros of a code, and takes a unit for no date", async () => {
    const { preview, rows } = await readImport(
      "xlsx",
      sheetBytes(
        [
          "00000",
          '0#" "##\\ ##\\ ##\\ ##',
          "0\\h",
          '0" h"',
          '"F-"0000',
          "0.00",
        ],
        ["Postcode", "Phone", "Hours", "Rest", "Invoice", "Price"],
        [
          [n("1000"), n("123456789"), n("8"), n("7"), n("12"), n("12.5")],
          [n("75011"), n("33123456789"), n("0"), n("1"), n("3"), n("0")],
        ],
      ),
    );
    expect(cellsOf(rows)).toEqual([
      ["01000", "01 23 45 67 89", "8", "7", "F-0012", "12.5"],
      ["75011", "331 23 45 67 89", "0", "1", "F-0003", "0"],
    ]);
    expect(preview.inferred.map(({ fieldType }) => fieldType)).toEqual([
      "text",
      "text",
      "number",
      "number",
      "text",
      "number",
    ]);
  });

  it("keeps what a code writes between its digits, under a colour or a language", async () => {
    const codes = [
      "000\\-00\\-0000",
      '"("000") "000-0000_)',
      "[Blue]00000",
      "[$-40C]00000",
      "0#",
    ];
    const quantities = [
      '00" h"',
      "[$€-2]\\ 00",
      '"$"00',
      "00.0",
      "0,000",
      "# ?/?",
    ];
    const { preview, rows } = await readImport(
      "xlsx",
      sheetBytes(
        [...codes, ...quantities],
        [...codes, ...quantities].map((_, at) => `F${String(at)}`),
        [
          [12345678, 12345678, 120, 120, 5, 8, 8, 8, 8, 8, 8]
            .map(String)
            .map(n),
        ],
      ),
    );
    expect(cellsOf(rows)).toEqual([
      [
        "012-34-5678",
        "(001) 234-5678",
        "00120",
        "00120",
        "05",
        ...quantities.map(() => "8"),
      ],
    ]);
    expect(preview.inferred.map(({ fieldType }) => fieldType)).toEqual([
      ...codes.map(() => "text"),
      ...quantities.map(() => "number"),
    ]);
  });

  it("reads a number by the section of its format that shows it", async () => {
    const formats = [
      "[<=1]0%;#,##0",
      '[=0]"-";0.0%',
      '[=0]"";h:mm',
      '[h]:mm;;"-"',
      "0.0%;[Red]-0.0%;0",
      "[<1]0%;[<10]0.0;00000",
      "dd/mm/yyyy;@",
    ];
    const { preview, rows } = await readImport(
      "xlsx",
      sheetBytes(
        formats,
        ["Share", "Rate", "Start", "Total", "Change", "Three", "Day"],
        [
          [
            "0.5",
            "0.2",
            "0.354166666666667",
            "1.09375",
            "-0.125",
            "0.5",
            "46085",
          ],
          ["5", "0", "0", "0", "0", "5.5", "46086"],
          ["1", "1", "0.5", "0.5", "0.125", "120", "46087"],
        ].map((row) => row.map(n)),
      ),
    );
    expect(cellsOf(rows)).toEqual([
      ["50", "20", "08:30", "26:15", "-12.5", "50", "2026-03-04"],
      ["5", "0", "00:00", "0:00", "0", "5.5", "2026-03-05"],
      ["100", "100", "12:00", "12:00", "12.5", "00120", "2026-03-06"],
    ]);
    expect(preview.inferred.map(({ fieldType }) => fieldType)).toEqual([
      "number",
      "number",
      "duration",
      "duration",
      "number",
      "text",
      "date",
    ]);
  });

  it("proposes no duration where a time is under zero", async () => {
    const { preview, rows } = await readImport(
      "xlsx",
      sheetBytes(
        ["[h]:mm"],
        ["Balance"],
        [[n("0.0625")], [n("-0.0625")], [n("-0.0000000001")]],
      ),
    );
    expect(cellsOf(rows)).toEqual([["1:30"], ["-1:30"], ["0:00"]]);
    expect(preview.inferred[0]?.fieldType).toBe("text");
  });

  it("gives a cell its own format, never its row's", async () => {
    const { rows } = await readImport(
      "xlsx",
      sheetBytes(
        ["0%", "h:mm"],
        ["Share", "Start", "Plain", "First"],
        [
          [
            n("0.2"),
            n("0.5"),
            ["n", "<v>5</v>", ""],
            ["n", "<v>6</v>", 's="0"'],
          ],
        ],
        { row: 's="1" customFormat="1"' },
      ),
    );
    expect(cellsOf(rows)).toEqual([["20", "12:00", "5", "6"]]);
  });

  it("reads a date written as one, and a text in several formats", async () => {
    const day = (text: string) => ["d", `<v>${text}</v>`] as const;
    const { rows, preview } = await readImport(
      "xlsx",
      sheetBytes(
        ["dd/mm/yyyy", "dd/mm/yyyy\\ hh:mm", "General", "General"],
        ["Day", "Seen", "At", "Name"],
        [
          [
            day("2026-03-04"),
            day("2026-03-04T08:30:00"),
            day("08:30:00"),
            ["inlineStr", "<is><r><t>ab</t></r><r><t>cd</t></r></is>"],
          ],
          [
            day("2026-03-05T00:00:00"),
            ["d", "<f>B2+1</f><v>2026-03-05T08:30:00Z</v>"],
            day("later"),
            ["inlineStr", "<is><t>ef</t></is>"],
          ],
        ],
      ),
    );
    expect(cellsOf(rows)).toEqual([
      ["2026-03-04", "2026-03-04 08:30", "08:30:00", "abcd"],
      ["2026-03-05", "2026-03-05 08:30", "later", "ef"],
    ]);
    expect(preview.inferred.map(({ fieldType }) => fieldType)).toEqual([
      "date",
      "datetime",
      "text",
      "text",
    ]);
  });

  it("keeps a number past the last day a sheet counts, whatever its format", async () => {
    const { rows } = await readImport(
      "xlsx",
      sheetBytes(
        ["dd/mm/yyyy", "hh:mm", "[h]:mm", "dd/mm/yyyy"],
        ["Day", "Start", "Total", "Last"],
        [[n("20260304"), n("20260304"), n("1e+300"), n("2958465")]],
      ),
    );
    expect(cellsOf(rows)).toEqual([
      ["20260304", "20260304", "1e+300", "9999-12-31"],
    ]);
  });

  it("reads the days of early 1900 as the sheet shows them", async () => {
    const formats = ["yyyy-mm-dd", "yyyy-mm-dd hh:mm"];
    const days = [
      ["1", "1900-01-01"],
      ["31", "1900-01-31"],
      ["59", "1900-02-28"],
      ["61", "1900-03-01"],
    ] as const;
    const { rows } = await readImport(
      "xlsx",
      sheetBytes(
        formats,
        ["Day", "At"],
        days.map(([serial]) => [n(serial), n(`${serial}.5`)]),
      ),
    );
    expect(cellsOf(rows)).toEqual(days.map(([, day]) => [day, `${day} 12:00`]));
  });

  it("reads the last day's hours, what a base writes for a date with no end", async () => {
    const formats = ["yyyy-mm-dd hh:mm:ss", "yyyy-mm-dd hh:mm:ss"];
    const last = await readImport(
      "xlsx",
      sheetBytes(
        formats,
        ["Until", "Past"],
        [[n("2958465.999988426"), n("2958466")]],
      ),
    );
    expect(cellsOf(last.rows)).toEqual([["9999-12-31 23:59:59", "2958466"]]);
    // Counted from 1904, the same day has a number four years smaller.
    const from1904 = await readImport(
      "xlsx",
      sheetBytes(formats, ["Until", "Past"], [[n("2957003.5"), n("2957004")]], {
        date1904: "1",
      }),
    );
    expect(cellsOf(from1904.rows)).toEqual([["9999-12-31 12:00", "2957004"]]);
  });

  it("leaves out a cell that has a format and nothing in it", async () => {
    // The last column a sheet has, far past those an import takes.
    const { shape, rows } = await readImport(
      "xlsx",
      sheetBytes(["0%"], ["Share"], [[n("0.2")], [n("1")]], { tail: "XFD" }),
    );
    expect(shape.headers).toEqual(["Share"]);
    expect(cellsOf(rows)).toEqual([["20"], ["100"]]);
  });

  it("takes a currency's letters for no hour, no month and no day", async () => {
    const { preview, rows } = await readImport(
      "xlsx",
      sheetBytes(
        ["#,##0.00 CHF", "0 HUF", "[$PHP] 0.0", "#,##0.00 MAD", "mm:ss.0"],
        ["Price", "Cost", "Fee", "Rent", "Lap"],
        [[n("12.5"), n("300"), n("7"), n("450"), n("0.00237268518518519")]],
      ),
    );
    expect(cellsOf(rows)).toEqual([["12.5", "300", "7", "450", "00:03:25"]]);
    expect(preview.inferred.map(({ fieldType }) => fieldType)).toEqual([
      "number",
      "number",
      "number",
      "number",
      "duration",
    ]);
  });

  it("reads a percentage as it shows, like one typed or in a CSV file", async () => {
    const { preview, rows } = await readImport(
      "xlsx",
      sheetBytes(
        ["0%", "0.00%", '0.0" %"', "0\\%", "0.0%;[Red]-0.0%"],
        ["Share", "Rate", "Sign", "Escaped", "Change"],
        [
          // A hundred times 0.07 is not 7 in binary.
          [n("0.2"), n("0.07"), n("12.5"), n("8"), n("-0.125")],
          [n("1"), ["n", "<f>1/3</f><v>0.333333333333333</v>"], n("3"), n("9")],
        ],
      ),
    );
    expect(cellsOf(rows)).toEqual([
      ["20", "7", "12.5", "8", "-12.5"],
      ["100", "33.3333333333333", "3", "9", ""],
    ]);
    expect(
      preview.inferred.every(({ fieldType }) => fieldType === "number"),
    ).toBe(true);
    // The same sheet saved as a CSV file.
    const csv = await readImport("csv", Buffer.from("Share\n20%\n100%\n"));
    expect(
      csv.rows.map(({ cells }) =>
        coerceCellValue({ fieldType: "number", config: {} }, cells[0] ?? ""),
      ),
    ).toEqual(rows.map(({ cells }) => cells[0]));
  });

  it("shows a second's fraction where the format does", async () => {
    const { rows } = await readImport(
      "xlsx",
      sheetBytes(
        ["[h]:mm:ss.000", "mm:ss.0", "[h]:mm:ss", "[ss].00"],
        ["Exact", "Lap", "Whole", "Seconds"],
        [
          [
            n("0.0625057870370370"),
            n("0.00237847222222222"),
            n("0.0625057870370370"),
            n("0.000017361111111111"),
          ],
        ],
      ),
    );
    expect(cellsOf(rows)).toEqual([
      ["1:30:00.500", "00:03:25.500", "1:30:01", "0:00:01.500"],
    ]);
  });

  it("types a formula's result as it types a value", async () => {
    const { preview, rows } = await readImport(
      "xlsx",
      sheetBytes(
        ["0", "dd/mm/yyyy", "[h]:mm", "General", "General"],
        ["Left", "Due", "Worked", "Late", "Broken"],
        [
          [
            ["n", '<f t="shared" ref="A2:A3" si="0">B2-B2</f><v>0</v>'],
            ["n", "<f>B1+30</f><v>46115</v>"],
            ["n", "<f>C1*3</f><v>1.09375</v>"],
            ["b", "<f>A2&gt;1</f><v>0</v>"],
            ["e", "<f>1/0</f><v>#DIV/0!</v>"],
          ],
          [
            // A formula filled down names the first one's, and no text.
            ["n", '<f t="shared" si="0"/><v>5</v>'],
            ["n", "<f>B2+30</f><v>46145</v>"],
            ["n", "<f>C2*3</f><v>0</v>"],
            ["b", "<f>A3&gt;1</f><v>1</v>"],
            ["e", "<f>NA()</f><v>#N/A</v>"],
          ],
        ],
      ),
    );
    expect(cellsOf(rows)).toEqual([
      ["0", "2026-04-03", "26:15", "false", ""],
      ["5", "2026-05-03", "0:00", "true", ""],
    ]);
    expect(preview.inferred.map(({ fieldType }) => fieldType)).toEqual([
      "number",
      "date",
      "duration",
      "boolean",
      "text",
    ]);
    // Only the two errors have no value to bring.
    expect(preview.emptyFormulas).toBe(2);
  });

  it("proposes the same types for the tables of a new base", async () => {
    const bytes = sheetBytes(
      ["hh:mm", "00000"],
      ["Start", "Postcode"],
      [[n("0.354166666666667"), n("1000")]],
    );
    const [sheet] = await onDisk(bytes, (path) =>
      scanWorkbook(path, 100, "Field"),
    );
    expect(sheet?.preview.inferred.map(({ fieldType }) => fieldType)).toEqual([
      "duration",
      "text",
    ]);
  });
});

describe("a number of a workbook", () => {
  it("is read as a sheet shows a computed cell, without the binary's tail", () => {
    expect(excelText(3 * 1.1)).toBe("3.3");
    expect(excelText(100 * 4.35)).toBe("435");
    expect(excelText(0.1 + 0.2)).toBe("0.3");
    expect(excelText({ formula: "B2*C2", result: 3 * 1.15 })).toBe("3.45");
  });

  it("keeps every digit a sheet shows, and a whole number as it is", () => {
    expect(excelText(1234567.12345678)).toBe("1234567.12345678");
    expect(excelText(0.000123456789012345)).toBe("0.000123456789012345");
    expect(excelText(2 ** 53)).toBe("9007199254740992");
    expect(excelText(-2.5)).toBe("-2.5");
    expect(excelText(true)).toBe("true");
  });
});

describe("the escapes of a workbook", () => {
  it("reads the characters XML cannot hold", () => {
    expect(excelText("c_x0001_d")).toBe("c\u0001d");
    expect(excelText("e_x000D_f")).toBe("e\rf");
  });

  it("leaves a text that only looks like one as it was written", () => {
    expect(excelText("_x005F_x0001_")).toBe("_x0001_");
    expect(excelText("_x12_ x0001_ _xZZZZ_")).toBe("_x12_ x0001_ _xZZZZ_");
  });
});

describe("reading an import file", () => {
  it("reads CSV with a byte order mark, pads short rows, and keeps each line", async () => {
    const read = await readImport(
      "csv",
      '\uFEFFNom;Ville\nAcme;Lyon\n\n"Bor\néal"\nSète;Agde\n',
    );
    expect(read.shape).toMatchObject({
      headers: ["Nom", "Ville"],
      delimiter: ";",
      headerLine: 1,
      total: 3,
    });
    // A blank line counts, a quoted line break does not.
    expect(read.rows).toEqual([
      { line: 2, cells: ["Acme", "Lyon"] },
      { line: 4, cells: ["Bor\néal", ""] },
      { line: 5, cells: ["Sète", "Agde"] },
    ]);
  });

  it("reads TSV, and a file cut anywhere into batches", async () => {
    const lines = Array.from({ length: 7 }, (_, i) => `${i}\tv${i}`);
    const read = await readImport("tsv", `a\tb\n${lines.join("\n")}`, {
      batch: 3,
    });
    expect(read.rows).toHaveLength(7);
    expect(read.rows.at(-1)).toEqual({ line: 8, cells: ["6", "v6"] });
  });

  it("reads JSON arrays, wrapped records, and REST records", async () => {
    const plain = await readImport(
      "json",
      JSON.stringify([
        { nom: "Acme", tags: ["a", "b"], n: 3 },
        {},
        { ville: "Sète" },
      ]),
    );
    expect(plain.shape.headers).toEqual(["nom", "tags", "n", "ville"]);
    expect(plain.rows).toEqual([
      // A list is joined in its cell, and kept as its items beside it.
      { line: 2, cells: ["Acme", "a, b", "3", ""], lists: { 1: ["a", "b"] } },
      { line: 4, cells: ["", "", "", "Sète"] },
    ]);
    const wrapped = await readImport(
      "json",
      JSON.stringify({ records: [{ id: "x", fields: { nom: "Acme" } }] }),
    );
    expect(wrapped.shape.headers).toEqual(["nom"]);
  });

  it("refuses malformed JSON and non-object rows", async () => {
    for (const [text, code] of [
      ["{nope", "import_json_invalid"],
      ['[{"a":1}', "import_json_invalid"],
      ["[1,2]", "import_json_shape"],
      ['{"data":[{"a":1}]}', "import_json_shape"],
    ] as const) {
      await expect(readImport("json", text)).rejects.toMatchObject({ code });
    }
  });

  it("reads the first worksheet of a workbook, numbered as the sheet is", async () => {
    const bytes = await workbookBytes([
      [],
      ["Nom", "Date", "Montant", "Actif"],
      ["Acme", new Date(Date.UTC(2026, 10, 7)), 12.5, true],
      [],
      [
        { richText: [{ text: "Bo" }, { text: "réal" }] },
        new Date(Date.UTC(2026, 10, 7, 14, 30)),
        { formula: "C2*2", result: 25 },
        false,
        "sans titre",
      ],
    ]);
    const read = await readImport("xlsx", bytes);
    expect(read.shape).toMatchObject({ headerLine: 2, total: 2 });
    // A value under no header gets a column of its own.
    expect(read.shape.headers).toEqual([
      "Nom",
      "Date",
      "Montant",
      "Actif",
      "Field 5",
    ]);
    expect(read.rows).toEqual([
      { line: 3, cells: ["Acme", "2026-11-07", "12.5", "true", ""] },
      {
        line: 5,
        cells: ["Boréal", "2026-11-07 14:30", "25", "false", "sans titre"],
      },
    ]);
  });

  it("reads a workbook whose sheet is cached while the rest of it is unzipped", async () => {
    // The sheet comes before the shared strings and the workbook part, so
    // the reader writes it to a temporary file first. A slow disk lets the
    // unzipper reach the end of the archive meanwhile; no part may be lost.
    const createWriteStream = fs.createWriteStream;
    const slow = vi
      .spyOn(fs, "createWriteStream")
      .mockImplementation((...args: Parameters<typeof createWriteStream>) => {
        const file = createWriteStream(...args);
        file._final = (done) => {
          setTimeout(done, 50);
        };
        return file;
      });
    try {
      const bytes = await workbookBytes([
        ["Nom", "Ville"],
        ["Boréal", "Lyon"],
      ]);
      const read = await readImport("xlsx", bytes);
      expect(slow).toHaveBeenCalled();
      expect(read.shape.headers).toEqual(["Nom", "Ville"]);
      expect(cellsOf(read.rows)).toEqual([["Boréal", "Lyon"]]);
    } finally {
      slow.mockRestore();
    }
  });

  it("refuses bytes that are not a workbook, empty files, and too many columns", async () => {
    await expect(readImport("xlsx", "not a zip")).rejects.toThrow(
      "Invalid import",
    );
    for (const text of ["", "\n \n"]) {
      await expect(readImport("csv", text)).rejects.toMatchObject({
        code: "import_file_empty",
      });
    }
    const tooMany = {
      code: "import_too_many_columns",
      detail: String(IMPORT_LIMITS.maxColumns),
    };
    for (const columns of [1, 300]) {
      const wide = Array.from(
        { length: IMPORT_LIMITS.maxColumns + columns },
        (_, i) => `c${i}`,
      );
      await expect(
        readImport("csv", `${wide.join(",")}\n`),
      ).rejects.toMatchObject(tooMany);
      await expect(
        readImport(
          "json",
          JSON.stringify([Object.fromEntries(wide.map((key) => [key, 1]))]),
        ),
      ).rejects.toMatchObject(tooMany);
      await expect(
        readImport("xlsx", await workbookBytes([wide, wide])),
      ).rejects.toMatchObject(tooMany);
    }
  });

  it("says which line of a text file is at fault", async () => {
    // A row wider than its header, with something in the extra cell.
    await expect(readImport("csv", "a,b\n1,2\n1,2,3\n")).rejects.toMatchObject({
      code: "import_line_too_long",
      detail: "3",
    });
    const open = { code: "import_quote_open", detail: "3" };
    await expect(
      readImport("csv", 'a,b\n"1\n",2\n3,"x\n4,5\n'),
    ).rejects.toMatchObject(open);
    // The same in a file read in several pieces.
    const long = `a,b\n1,2\n3,"${"x,y\n".repeat(400_000)}`;
    await expect(readImport("csv", long)).rejects.toMatchObject(open);
    await expect(readImport("csv", '"a,b')).rejects.toMatchObject({
      code: "import_quote_open",
      detail: "1",
    });
  });

  it("stops at the row ceiling, and keeps a sample and inferred types", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `${i},texte ${i}`);
    const text = `n,t\n${rows.join("\n")}\n`;
    await expect(readImport("csv", text, { maxRows: 29 })).rejects.toThrow(
      "Too many rows to import",
    );
    const read = await readImport("csv", text, { maxRows: 30 });
    expect(read.preview.total).toBe(30);
    expect(read.preview.sample).toHaveLength(20);
    expect(read.preview.inferred.map((field) => field.fieldType)).toEqual([
      "number",
      "text",
    ]);
  });

  it("proposes a text for codes written in digits, wherever the first one is", async () => {
    const far = [
      ...Array.from({ length: 1_500 }, (_, index) => 10_000 + index),
      "01000",
    ];
    const rows = far.map((code, index) => `${code},${index}`);
    const read = await readImport("csv", `Code,Rank\n${rows.join("\n")}\n`);
    expect(read.preview.inferred.map((field) => field.fieldType)).toEqual([
      "text",
      "number",
    ]);
  });

  it("keeps a cell one character past the limit, to refuse it on its line", async () => {
    const over = "x".repeat(IMPORT_LIMITS.maxCell + 5_000);
    const atLimit = "y".repeat(IMPORT_LIMITS.maxCell);
    const { rows } = await readImport("csv", `A,B\n${over},${atLimit}\n`);
    expect(rows[0]?.cells[0]).toHaveLength(IMPORT_LIMITS.maxCell + 1);
    expect(rows[0]?.cells[1]).toHaveLength(IMPORT_LIMITS.maxCell);
    const sheet = await workbookBytes([["A"], [over]]);
    const read = await readImport("xlsx", sheet);
    expect(read.rows[0]?.cells[0]).toHaveLength(IMPORT_LIMITS.maxCell + 1);
    const json = JSON.stringify([{ A: over }]);
    const parsed = await readImport("json", json);
    expect(parsed.rows[0]?.cells[0]).toHaveLength(IMPORT_LIMITS.maxCell + 1);
  });

  it("says what the preview must ask: two readings, and the longest cell", async () => {
    const { preview } = await readImport(
      "csv",
      `A,B\n"1,234",short\n"12,5",${"z".repeat(4_001)}\n`,
    );
    expect(preview.ambiguousNumbers).toBe(1);
    expect(preview.longest).toEqual([5, 4_001]);
    expect(preview.inferred[0]?.fieldType).toBe("number");
  });

  it("counts a point that a decimal comma would read as thousands", async () => {
    const { preview } = await readImport(
      "csv",
      "A\n1.234\n1.5\n1.2345\n0.123\n",
    );
    expect(preview.ambiguousPoints).toBe(1);
    expect(preview.ambiguousNumbers).toBe(0);
  });

  it("counts the dates that read two ways, and only those", async () => {
    const { preview } = await readImport(
      "csv",
      "D\n03/04/2026\n13/04/2026\n04/04/2026\n2026-04-03\n",
    );
    expect(preview.ambiguousDates).toBe(1);
    expect(preview.inferred[0]?.fieldType).toBe("date");
  });

  it("takes larger text files than spreadsheets or JSON", () => {
    expect(maxImportBytes("csv")).toBeGreaterThan(maxImportBytes("xlsx"));
    expect(maxImportBytes("xlsx")).toBeGreaterThan(maxImportBytes("json"));
  });
});

describe("a workbook that cannot be read to its end", () => {
  const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const DOC =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const PACKAGE =
    "http://schemas.openxmlformats.org/package/2006/relationships";
  const SHEET = "xl/worksheets/sheet1.xml";
  const parts = [
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships xmlns="${PACKAGE}"><Relationship Id="rId1" Type="${DOC}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `<workbook xmlns="${MAIN}" xmlns:r="${DOC}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    ["xl/styles.xml", `<styleSheet xmlns="${MAIN}"></styleSheet>`],
    [
      "xl/sharedStrings.xml",
      `<sst xmlns="${MAIN}"><si><t>Name</t></si><si><t>Initech</t></si></sst>`,
    ],
    [
      SHEET,
      `<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c></row></sheetData></worksheet>`,
    ],
  ] as const;
  // A sheet read before its strings is parked on the disk until they are.
  const orders = [
    ["read as it comes", parts],
    ["parked first", [parts[4], ...parts.slice(0, 4)]],
  ] as const;
  const scan = (bytes: Buffer, entryBytes = 1_000_000) =>
    onDisk(bytes, (path) =>
      scanImportFile("xlsx", path, 100, madeNames(), {
        entryBytes,
        totalBytes: 10_000_000,
      }),
    );

  // Each refusal is waited for a test's time only: a part that neither ends
  // nor fails holds a reading's place until its time is up.
  for (const [how, order] of orders) {
    it(`is the same workbook, its sheet ${how}`, async () => {
      const { preview } = await scan(archiveOf(order));
      expect(preview.sample).toEqual([["Initech"]]);
    });

    it.each(parts.map(([name]) => name))(
      `is refused at once when %s inflates past its ceiling, its sheet ${how}`,
      async (name) => {
        const long = order.map(
          ([part, text]) =>
            [
              part,
              part === name ? `${text}<!--${"x".repeat(300_000)}-->` : text,
            ] as const,
        );
        await expect(scan(archiveOf(long), 100_000)).rejects.toMatchObject({
          code: "invalid_import",
          cause: { code: "ZIP_INFLATED_PAST_LIMIT" },
        });
      },
    );

    it.each(parts.map(([name]) => name))(
      `is refused at once when the archive ends inside %s, its sheet ${how}`,
      async (name) => {
        await expect(scan(archiveOf(order, name))).rejects.toMatchObject({
          code: "invalid_import",
          cause: { message: "FILE_ENDED" },
        });
      },
    );
  }
});

async function bookBytes(
  sheets: ReadonlyArray<{ name: string; rows: unknown[][]; hidden?: true }>,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const added = workbook.addWorksheet(
      sheet.name,
      sheet.hidden ? { state: "hidden" } : {},
    );
    for (const row of sheet.rows) added.addRow(row);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe("the worksheet an import reads", () => {
  const book = () =>
    bookBytes([
      { name: "Lists", rows: [["Code"], ["A"]], hidden: true },
      { name: "Cover", rows: [] },
      { name: "Clients", rows: [["Name"], ["Acme"], ["Globex"]] },
      {
        name: "Orders",
        rows: [
          ["Ref", "Total"],
          ["R-1", 12],
        ],
      },
    ]);

  it("is the first tab shown that holds something, and the others are named", async () => {
    const read = await readImport("xlsx", await book());
    expect(read.preview.sheet).toBe("Clients");
    expect(read.preview.sheets).toEqual(["Cover", "Clients", "Orders"]);
    expect(cellsOf(read.rows)).toEqual([["Acme"], ["Globex"]]);
  });

  it("is found in three readings of the file, however many tabs are empty", async () => {
    const bytes = await bookBytes([
      ...Array.from({ length: 40 }, (_, n) => ({ name: `Tab ${n}`, rows: [] })),
      { name: "Blank", rows: [["  "], [null]] },
      { name: "Last", rows: [["Name"], ["Acme"]] },
      { name: "After", rows: [["Other"], ["x"]] },
    ]);
    const opened = vi.spyOn(fs, "createReadStream");
    syncBuiltinESMExports();
    try {
      await onDisk(bytes, async (path) => {
        const { preview } = await scanImportFile(
          "xlsx",
          path,
          1_000,
          madeNames(),
        );
        expect(preview.sheet).toBe("Last");
        expect(preview.total).toBe(1);
        // Its parts are kept apart while it is unzipped: they are not it.
        const whole = opened.mock.calls.filter(([from]) => from === path);
        expect(whole).toHaveLength(3);
      });
    } finally {
      opened.mockRestore();
      syncBuiltinESMExports();
    }
  });

  it("is the one a person chose, in both passes", async () => {
    const read = await readImport("xlsx", await book(), {
      choice: { sheet: "Orders" },
    });
    expect(read.preview.sheet).toBe("Orders");
    expect(read.shape.headers).toEqual(["Ref", "Total"]);
    expect(cellsOf(read.rows)).toEqual([["R-1", "12"]]);
  });

  it.each([
    ["from the workbook's folder", "worksheets/"],
    ["from the archive's root", "/xl/worksheets/"],
  ])(
    "knows its tabs when their parts are named %s, in any order",
    async (_how, folder) => {
      const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
      const DOC =
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
      const PACKAGE =
        "http://schemas.openxmlformats.org/package/2006/relationships";
      const tabs = ["Notes", "People", "Salaries"];
      const sheet = (name: string, n: number) =>
        [
          `xl/worksheets/sheet${n + 1}.xml`,
          `<worksheet xmlns="${MAIN}"><sheetData>${
            name === "Notes"
              ? ""
              : ["Name", name]
                  .map(
                    (text, row) =>
                      `<row r="${row + 1}"><c r="A${row + 1}" t="inlineStr"><is><t>${text}</t></is></c></row>`,
                  )
                  .join("")
          }</sheetData></worksheet>`,
        ] as const;
      const rels = [
        "xl/_rels/workbook.xml.rels",
        `<Relationships xmlns="${PACKAGE}">${tabs
          .map(
            (_, n) =>
              `<Relationship Id="rId${n + 1}" Type="${DOC}/worksheet" Target="${folder}sheet${n + 1}.xml"/>`,
          )
          .join("")}</Relationships>`,
      ] as const;
      const book = [
        "xl/workbook.xml",
        `<workbook xmlns="${MAIN}" xmlns:r="${DOC}"><sheets>${tabs
          .map(
            (name, n) =>
              `<sheet name="${name}" sheetId="${n + 1}" r:id="rId${n + 1}"${name === "Salaries" ? ' state="hidden"' : ""}/>`,
          )
          .join("")}</sheets></workbook>`,
      ] as const;
      const strings = [
        "xl/sharedStrings.xml",
        `<sst xmlns="${MAIN}"></sst>`,
      ] as const;
      const sheets = tabs.map(sheet);
      for (const parts of [
        [rels, book, strings, ...sheets],
        [...sheets, strings, book, rels],
        // The tabs' names come after the sheets, all else before.
        [rels, strings, ...sheets, book],
        // The last tab was the first one written.
        [rels, book, strings, ...[...sheets].reverse()],
        [...[...sheets].reverse(), strings, book, rels],
      ]) {
        const bytes = archiveOf(parts);
        const read = await readImport("xlsx", bytes);
        expect(read.preview.sheet).toBe("People");
        expect(read.preview.sheets).toEqual(["Notes", "People"]);
        expect(cellsOf(read.rows)).toEqual([["People"]]);
        const found = await onDisk(bytes, (path) =>
          scanWorkbook(path, 100, "Field"),
        );
        expect(found.map(({ name, hidden }) => [name, hidden])).toEqual([
          ["People", false],
          ["Salaries", true],
        ]);
      }
    },
  );

  it("is the file's first when no tab holds anything", async () => {
    const empty = await bookBytes([
      { name: "One", rows: [] },
      { name: "Two", rows: [[" "]] },
    ]);
    await expect(readImport("xlsx", empty)).rejects.toMatchObject({
      code: "import_file_empty",
    });
  });

  it("refuses one the workbook does not hold, or one that is empty", async () => {
    for (const [sheet, code] of [
      ["Nowhere", "invalid_import"],
      ["Cover", "import_file_empty"],
    ] as const) {
      await expect(
        readImport("xlsx", await book(), { choice: { sheet } }),
      ).rejects.toMatchObject({ code });
    }
  });
});

describe("a workbook made a base", () => {
  it("finds each sheet that holds a header, and the types all its rows fit", async () => {
    const clients: unknown[][] = Array.from({ length: 300 }, (_, index) => [
      `Client ${index}`,
      index,
      index % 2 === 0 ? "Open" : "Done",
    ]);
    // Past the rows a sample keeps: the amounts are not all numbers.
    clients.push(["Last", "not a number", "Open"]);
    const bytes = await bookBytes([
      { name: "Clients", rows: [["Name", "Amount", "Status"], ...clients] },
      { name: "Empty", rows: [] },
      {
        name: "Notes",
        rows: [
          ["Text", "Twice"],
          ["ab", { formula: "A2&A2", result: "abab" }],
        ],
        hidden: true,
      },
    ]);
    await onDisk(bytes, async (path) => {
      const sheets = await scanWorkbook(path, 1_000_000, "Field");
      expect(
        sheets.map((sheet) => [
          sheet.sheet,
          sheet.name,
          sheet.hidden,
          sheet.shape.total,
          sheet.formulas,
        ]),
      ).toEqual([
        [0, "Clients", false, 301, 0],
        [2, "Notes", true, 1, 1],
      ]);
      expect(
        sheets[0]?.preview.inferred.map((field) => field.fieldType),
      ).toEqual(["text", "text", "single_select"]);
      // The second pass reads a sheet by its place in the file.
      const notes = sheets[1];
      if (!notes) throw new Error("no sheet");
      const rows: SheetRow[] = [];
      for await (const batch of readImportFile(notes.shape, path, 10, 10)) {
        rows.push(...batch);
      }
      expect(rows).toEqual([{ line: 2, cells: ["ab", "abab"] }]);
    });
  });

  it("refuses a workbook past its rows, one without a header, and other bytes", async () => {
    const bytes = await bookBytes([
      { name: "One", rows: [["A"], ["1"], ["2"]] },
      { name: "Two", rows: [["B"], ["3"]] },
    ]);
    // Three rows in all, past two.
    await expect(
      onDisk(bytes, (path) => scanWorkbook(path, 2, "Field")),
    ).rejects.toThrow("Too many rows to import");
    const empty = await bookBytes([{ name: "Blank", rows: [] }]);
    await expect(
      onDisk(empty, (path) => scanWorkbook(path, 10, "Field")),
    ).rejects.toMatchObject({ code: "import_file_empty" });
    await expect(
      onDisk("not a workbook", (path) => scanWorkbook(path, 10, "Field")),
    ).rejects.toThrow("Invalid import");
  });
});

describe("excelText", () => {
  it("reads hyperlinks, errors, and empty cells", () => {
    expect(excelText({ text: "site", hyperlink: "https://a.example" })).toBe(
      "site",
    );
    expect(excelText({ error: "#DIV/0!" })).toBe("");
    expect(excelText(null)).toBe("");
  });
});
