import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type EngineColumn,
  type ExportFormat,
  readInstantText,
} from "@tableurdb/core";
import ExcelJS from "exceljs";
import { afterAll, describe, expect, it } from "vitest";
import {
  exportQuery,
  exportRowCeiling,
  exportValue,
  exportWriter,
  sheetName,
} from "./data-transfer.js";
import type { RowRecord } from "./data/rows.js";
import { cellsOf, readImport } from "./import-file.test-helpers.js";

function column(name: string, label: string, fieldType: string): EngineColumn {
  return {
    id: name,
    name,
    label,
    fieldType,
    config: {},
  } as unknown as EngineColumn;
}

const name = column("nom", "Nom", "text");
const when = column("quand", "Quand", "date");
const owner = { ...column("resp", "Responsable", "user"), people: true };
const client = column("client", "Client", "relation_one_to_many");

describe("the direct download's query", () => {
  it("takes the page's own settings as JSON", () => {
    const settings = {
      rows: { sort: [{ column: "title", direction: "desc" }] },
      layout: { hiddenFields: ["team"] },
    };
    expect(
      exportQuery.parse({ format: "csv", settings: JSON.stringify(settings) }),
    ).toEqual({ format: "csv", settings });
  });

  it("refuses settings that are not JSON, or not a page's", () => {
    expect(
      exportQuery.safeParse({ format: "csv", settings: "{not json" }).success,
    ).toBe(false);
    expect(
      exportQuery.safeParse({
        format: "csv",
        settings: JSON.stringify({ owner: "someone" }),
      }).success,
    ).toBe(false);
  });
});

describe("exportValue", () => {
  const people = new Map([["u1", "Inès Martin"]]);

  it("shows people by name and links by label", () => {
    expect(exportValue(owner, ["u1", "u2"], people)).toEqual([
      "Inès Martin",
      "u2",
    ]);
    // What a lookup or a rollup brings of them, each way it holds it.
    const brought = { ...column("chef", "Chef", "lookup"), people: true };
    expect(exportValue(brought, "u1, u2", people)).toEqual([
      "Inès Martin",
      "u2",
    ]);
    expect(exportValue(client, [{ id: "r1", label: "Acme" }], people)).toEqual([
      "Acme",
    ]);
  });

  it("keeps scalars and empty cells", () => {
    expect(exportValue(name, "Acme", people)).toBe("Acme");
    expect(exportValue(name, null, people)).toBeNull();
  });
});

describe("exportRowCeiling", () => {
  it("caps a spreadsheet at what one sheet holds, and says so", () => {
    expect(exportRowCeiling("xlsx", 10_000_000)).toEqual({
      max: 1_048_575,
      over: "export_xlsx_rows",
    });
  });

  it("keeps the instance's ceiling where it is lower, and for the other formats", () => {
    expect(exportRowCeiling("xlsx", 1_000_000)).toEqual({
      max: 1_000_000,
      over: "export_too_large",
    });
    for (const format of ["csv", "json"] as const) {
      expect(exportRowCeiling(format, 10_000_000)).toEqual({
        max: 10_000_000,
        over: "export_too_large",
      });
    }
  });
});

describe("sheetName", () => {
  it("removes forbidden characters and clips to 31", () => {
    expect(sheetName("Budget [2026]: T1/T2")).toBe("Budget  2026   T1 T2");
    expect(sheetName("x".repeat(40))).toHaveLength(31);
    expect(sheetName("***")).toBe("Export");
    expect(sheetName("'Quoted'")).toBe("Quoted");
    expect(sheetName(`${"y".repeat(30)}'s`)).toBe("y".repeat(30));
    expect(sheetName("''")).toBe("Export");
    expect(sheetName("L'été")).toBe("L'été");
    expect(sheetName("History")).toBe("History 1");
    expect(sheetName("History of sales")).toBe("History of sales");
  });
});

describe("exportWriter", () => {
  const rows = [
    {
      id: "a",
      nom: '=HYPERLINK("x")',
      quand: "2026-11-07",
      resp: ["u1"],
      client: [],
    },
    {
      id: "b",
      nom: "Boréal",
      quand: null,
      resp: null,
      client: [{ id: "r", label: "Acme" }],
    },
  ] as unknown as RowRecord[];
  const people = new Map([["u1", "Inès"]]);
  const columns = [name, when, owner, client];
  const folder = mkdtemp(join(tmpdir(), "tableurdb-export-test-"));
  afterAll(async () => {
    await rm(await folder, { recursive: true, force: true });
  });

  /** Writes the rows a page at a time, as a job does, and reads the file. */
  async function written(
    format: ExportFormat,
    pages: readonly (readonly RowRecord[])[],
  ): Promise<Buffer> {
    const path = join(await folder, `${String(Math.random())}.${format}`);
    const writer = exportWriter(format, path, "Clients", columns, people);
    for (const page of pages) await writer.add(page);
    const { size } = await writer.finish();
    const bytes = await readFile(path);
    expect(bytes.length).toBe(size);
    return bytes;
  }

  it("writes CSV with a byte order mark and guarded formulas", async () => {
    const text = (
      await written("csv", [rows.slice(0, 1), [], rows.slice(1)])
    ).toString("utf8");
    expect(text.startsWith("\uFEFFNom,Quand,Responsable,Client\n")).toBe(true);
    expect(text).toContain(`"'=HYPERLINK(""x"")"`);
    expect(text.split("\n")).toHaveLength(3);
  });

  it("writes JSON keyed by label, as one array laid out whole", async () => {
    const text = (
      await written("json", [rows.slice(0, 1), rows.slice(1)])
    ).toString("utf8");
    const parsed = JSON.parse(text) as unknown[];
    expect(parsed[1]).toEqual({
      id: "b",
      Nom: "Boréal",
      Quand: null,
      Responsable: null,
      Client: ["Acme"],
    });
    expect(text).toBe(JSON.stringify(parsed, null, 2));
  });

  it.each(["csv", "json", "xlsx"] as const)(
    "fails a %s export whose file cannot be written, and only the export",
    async (format) => {
      // Its folder gone, as a disk that refuses the file: the export fails,
      // where an error nobody listened for stopped the process.
      const path = join(await folder, "gone", `out.${format}`);
      const writer = exportWriter(format, path, "Clients", columns, people);
      const wrote = (async () => {
        await writer.add(rows);
        // The next page is read meanwhile: the file fails while nothing of
        // the export waits on it.
        await new Promise((resolve) => setTimeout(resolve, 50));
        await writer.add(rows);
        return writer.finish();
      })();
      await expect(wrote).rejects.toMatchObject({ code: "ENOENT" });
      writer.abandon();
    },
  );

  it("writes an empty file that still reads", async () => {
    expect((await written("json", [])).toString("utf8")).toBe("[]");
    expect((await written("csv", [])).toString("utf8")).toBe(
      "\uFEFFNom,Quand,Responsable,Client",
    );
  });

  async function writtenOne(
    format: ExportFormat,
    only: Parameters<typeof exportWriter>[3],
    row: Record<string, unknown>,
    timeZone?: string,
  ): Promise<Buffer> {
    const path = join(await folder, `${String(Math.random())}.${format}`);
    const writer = exportWriter(
      format,
      path,
      "Clients",
      only,
      people,
      timeZone,
    );
    await writer.add([{ id: "r", ...row }]);
    await writer.finish();
    return readFile(path);
  }

  it("keeps U+2028 and U+2029 in JSON, adding no space in a value", async () => {
    const text = (
      await writtenOne("json", [name], { nom: "x\u2028y\u2029z" })
    ).toString("utf8");
    const parsed = JSON.parse(text) as Array<{ Nom: string }>;
    expect(parsed[0]?.Nom).toBe("x\u2028y\u2029z");
    expect(text).toBe(JSON.stringify(parsed, null, 2));
  });

  it("writes a negative number bare in CSV, and imports it back equal", async () => {
    const amount = column("amount", "Amount", "number");
    const bytes = await writtenOne("csv", [amount], { amount: "-1250.50" });
    expect(bytes.toString("utf8")).toBe("\uFEFFAmount\n-1250.50");
    expect(cellsOf((await readImport("csv", bytes)).rows)).toEqual([
      ["-1250.50"],
    ]);
  });

  it("gives a workbook back every character a text holds", async () => {
    for (const value of [
      "c\u0001d",
      "e\rf",
      "g\r\nh",
      "i\u007fj",
      "tab\there\nline",
      "_x0001_ stays written",
      "_x005F_x0001_ too",
      "\uFFFE and \uFFFF",
    ]) {
      const bytes = await writtenOne("xlsx", [name], { nom: value });
      expect(cellsOf((await readImport("xlsx", bytes)).rows)).toEqual([
        [value],
      ]);
    }
  });

  it("keeps a date-time's microseconds, as text", async () => {
    const at = column("at", "At", "datetime");
    for (const value of [
      "2026-06-15T12:00:00.123456Z",
      "2026-06-15T12:00:00.000001+00:00",
    ]) {
      const bytes = await writtenOne("xlsx", [at], { at: value });
      expect(cellsOf((await readImport("xlsx", bytes)).rows)).toEqual([
        [value],
      ]);
    }
  });

  it("counts the texts longer than a workbook's cell, which it cuts", async () => {
    const tags = column("tags", "Tags", "multi_select");
    const cut = async (format: ExportFormat) => {
      const path = join(await folder, `cut.${format}`);
      const writer = exportWriter(format, path, "Long", [name, tags], people);
      const long = "x".repeat(20_000);
      await writer.add([
        { id: "1", nom: `${long}${long}`, tags: [long, long] },
        { id: "2", nom: "x".repeat(32_767), tags: [long] },
      ]);
      return (await writer.finish()).cut;
    };
    expect(await cut("xlsx")).toBe(2);
    expect(await cut("csv")).toBe(0);
  });

  it("still writes a date-time of whole milliseconds as a date", async () => {
    const at = column("at", "At", "datetime");
    const bytes = await writtenOne("xlsx", [at], {
      at: "2026-06-15T12:00:00.123000Z",
    });
    expect(cellsOf((await readImport("xlsx", bytes)).rows)).toEqual([
      ["2026-06-15 12:00:00.123"],
    ]);
  });

  it("writes a time as the grid shows it: in its field's zone, else in the reader's", async () => {
    const at = column("at", "At", "datetime");
    const there = {
      ...at,
      name: "there",
      config: { date: { timeZone: "Asia/Tokyo" } },
    };
    const bytes = await writtenOne(
      "xlsx",
      [at, there],
      { at: "2026-07-01T12:30:00.000Z", there: "2026-07-01T12:30:00.000Z" },
      "Europe/Paris",
    );
    expect(cellsOf((await readImport("xlsx", bytes)).rows)).toEqual([
      ["2026-07-01 14:30", "2026-07-01 21:30"],
    ]);
  });

  it("writes with its offset a time the clocks had shown already", async () => {
    const twice = [
      { ...column("first", "First", "datetime") },
      { ...column("second", "Second", "datetime") },
    ];
    const bytes = await writtenOne(
      "xlsx",
      twice,
      { first: "2026-10-25T00:30:00.000Z", second: "2026-10-25T01:30:00.000Z" },
      "Europe/Paris",
    );
    const read = await readImport("xlsx", bytes);
    expect(cellsOf(read.rows)).toEqual([
      ["2026-10-25 02:30", "2026-10-25 02:30 +01:00"],
    ]);
  });

  it.each(["UTC", "Europe/Paris", "America/New_York", "Asia/Tokyo"])(
    "gives back every day and moment it was given, the first and the last in %s",
    async (timeZone) => {
      const days = [
        "0001-01-01",
        "1789-07-14",
        "1899-12-31",
        "1900-01-01",
        "1900-02-28",
        "1900-03-01",
        "2026-07-01",
        "9999-12-31",
      ];
      const day = column("day", "Day", "date");
      const at = column("at", "At", "datetime");
      for (const value of days) {
        const moments = ["00:00:00", "12:30:00", "23:59:59"].map(
          (clock) => `${value}T${clock}.000Z`,
        );
        for (const moment of moments) {
          const bytes = await writtenOne(
            "xlsx",
            [day, at],
            { day: value, at: moment },
            timeZone,
          );
          const [read] = cellsOf((await readImport("xlsx", bytes)).rows);
          expect(read?.[0]).toBe(value);
          const back = readInstantText(read?.[1] ?? "", { timeZone }) ?? "";
          expect(new Date(back).toISOString()).toBe(moment);
        }
      }
    },
  );

  it("writes as a text a day no sheet shows as it is", async () => {
    const day = column("day", "Day", "date");
    const at = column("at", "At", "datetime");
    const held = async (field: typeof day, value: string, zone = "UTC") => {
      const workbook = new ExcelJS.Workbook();
      const row = { [field.name]: value };
      const bytes = await writtenOne("xlsx", [field], row, zone);
      await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
      return workbook.worksheets[0]?.getCell("A2").value;
    };
    expect(await held(day, "1850-05-05")).toBe("1850-05-05");
    expect(await held(day, "1900-02-28")).toBe("1900-02-28");
    expect(await held(day, "1900-03-01")).toEqual(new Date("1900-03-01"));
    const last = "9999-12-31T23:59:59.000Z";
    expect(await held(at, last)).toEqual(new Date(last));
    expect(await held(at, last, "Europe/Paris")).toBe(last);
    expect(await held(at, "1850-05-05T14:30:00.000Z")).toBe(
      "1850-05-05 14:30 +00:00",
    );
  });

  it("writes when a row was made as a date, whatever its microseconds", async () => {
    const made = column("made", "Made", "created_time");
    const bytes = await writtenOne(
      "xlsx",
      [made],
      { made: "2026-12-31T23:30:00.123456Z" },
      "Europe/Paris",
    );
    expect(cellsOf((await readImport("xlsx", bytes)).rows)).toEqual([
      ["2027-01-01 00:30:00.123"],
    ]);
  });

  it("writes a number as a number, and as text one a sheet would round", async () => {
    const amount = { ...column("n", "N", "number"), kind: "number" as const };
    const cells = async (n: unknown) => {
      const workbook = new ExcelJS.Workbook();
      const bytes = await writtenOne("xlsx", [amount], { n });
      await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
      return workbook.worksheets[0]?.getCell("A2").value;
    };
    expect(await cells("1234.5600")).toBe(1234.56);
    expect(await cells("-0.10")).toBe(-0.1);
    expect(await cells("0")).toBe(0);
    expect(await cells("123456789012345")).toBe(123456789012345);
    expect(await cells("1234567890123456")).toBe("1234567890123456");
    expect(await cells("0.1234567890123456")).toBe("0.1234567890123456");
    expect(await cells("NaN")).toBe("NaN");
    // A text that looks like one stays the text it is.
    const code = column("n", "N", "text");
    const workbook = new ExcelJS.Workbook();
    const bytes = await writtenOne("xlsx", [code], { n: "12" });
    await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
    expect(workbook.worksheets[0]?.getCell("A2").value).toBe("12");
  });

  /** A field's one value in a workbook, as its cell holds and shows it. */
  async function cellOf(
    field: Parameters<typeof exportWriter>[3][number],
    value: unknown,
  ) {
    const bytes = await writtenOne("xlsx", [field], { [field.name]: value });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
    const cell = workbook.worksheets[0]?.getCell("A2");
    const read = cellsOf((await readImport("xlsx", bytes)).rows);
    return { value: cell?.value, shows: cell?.numFmt, imports: read[0]?.[0] };
  }

  it("writes a duration as hours, which import back to the thousandth", async () => {
    const worked = { ...column("n", "N", "duration"), kind: "number" as const };
    const long = { ...worked, config: { durationFormat: "h:mm:ss" as const } };
    expect(await cellOf(worked, 5400)).toMatchObject({
      shows: "[h]:mm",
      imports: "1:30",
    });
    expect(await cellOf(worked, 363_600)).toMatchObject({ imports: "101:00" });
    // The grid shows 1:30 of it, and a CSV saved from the sheet would too.
    expect(await cellOf(worked, 5425)).toMatchObject({
      shows: "[h]:mm:ss",
      imports: "1:30:25",
    });
    expect(await cellOf(long, 94_500)).toMatchObject({
      shows: "[h]:mm:ss",
      imports: "26:15",
    });
    expect(await cellOf(worked, 5400.5)).toMatchObject({
      shows: "[h]:mm:ss.000",
      imports: "1:30:00.500",
    });
    // What a rollup adds up comes as a decimal's text.
    const total = { ...column("n", "N", "rollup"), kind: "number" as const };
    expect(await cellOf({ ...total, duration: "h:mm" }, "94500.25")).toEqual({
      value: expect.any(Date) as Date,
      shows: "[h]:mm",
      imports: "26:15",
    });
  });

  it("writes a mean as a number, its digits past a sheet's rounded", async () => {
    const mean = (config: object, duration?: string) => ({
      ...column("n", "N", "rollup"),
      kind: "number" as const,
      config,
      ...(duration ? { duration } : {}),
    });
    const text = "5400.33333333333333333333";
    expect(await cellOf(mean({}, "h:mm"), text)).toEqual({
      value: expect.any(Date) as Date,
      shows: "[h]:mm",
      imports: "1:30",
    });
    const percent = { number: { style: "percent" } };
    expect(await cellOf(mean(percent), "33.33333333333333333333")).toEqual({
      value: expect.closeTo(1 / 3, 14) as number,
      shows: "#,##0.0#########%",
      imports: "33.333333333333336",
    });
    const small = "-0.1234567890123456";
    expect((await cellOf(mean({}), small)).value).toBe(Number(small));
    // A sum of whole numbers is exact, or stays a text.
    expect((await cellOf(mean({}), "1234567890123456")).value).toBe(
      "1234567890123456",
    );
    expect((await cellOf(mean({}), "1234567890123456.5")).value).toBe(
      "1234567890123456.5",
    );
  });

  it("writes a percentage as one, which imports back digit for digit", async () => {
    const share = (number: object) => ({
      ...column("n", "N", "number"),
      kind: "number" as const,
      config: { number: { style: "percent" as const, ...number } },
    });
    for (const text of ["7", "12.5", "-0.35", "100", "0", "33.3333333333333"]) {
      const cell = await cellOf(share({}), text);
      // As the grid shows it: `7%`, and `12.5%`.
      expect(cell).toMatchObject({
        shows: Number.isInteger(Number(text)) ? "#,##0%" : "#,##0.0#########%",
        imports: text,
      });
      expect(cell.value).toBe(Number(text) === 0 ? 0 : Number(`${text}e-2`));
    }
    expect(await cellOf(share({ precision: 0 }), "20.00")).toEqual({
      value: 0.2,
      shows: "#,##0%",
      imports: "20",
    });
  });

  it("writes an amount with its currency, and a number with its decimals", async () => {
    const amount = (number: object) => ({
      ...column("n", "N", "number"),
      kind: "number" as const,
      config: { number },
    });
    const shows = async (number: object) =>
      (await cellOf(amount(number), "1250.5")).shows;
    const currency = { style: "currency" };
    expect(await shows(currency)).toBe("#,##0.00########\\ [$€]");
    expect(await shows({ ...currency, currency: "USD", precision: 2 })).toBe(
      "#,##0.00\\ [$US$]",
    );
    expect(await shows({ ...currency, currency: "JPY" })).toBe(
      "#,##0.0#########\\ [$JP¥]",
    );
    const yen = amount({ ...currency, currency: "JPY" });
    expect((await cellOf(yen, "1250")).shows).toBe("#,##0\\ [$JP¥]");
    expect(await shows({ precision: 3, thousands: false })).toBe("0.000");
    // The value stays whole under what its format shows of it.
    expect(
      await cellOf(
        amount({ ...currency, currency: "CHF", precision: 0 }),
        "1.25",
      ),
    ).toEqual({ value: 1.25, shows: "#,##0\\ [$CHF]", imports: "1.25" });
    // A field that asks for nothing, and a number a sheet would round.
    expect(await shows({})).toBeUndefined();
    expect(await cellOf(amount(currency), "1234567890123456.5")).toMatchObject({
      imports: "1234567890123456.5",
    });
  });

  it("writes the numbers a lookup or a rollup brings as its target does", async () => {
    const brought = (
      fieldType: "lookup" | "rollup",
      shown: { duration?: string; numberFormat?: object; dateFormat?: object },
      config: object = {},
    ) => ({
      ...column("n", "N", fieldType),
      kind: fieldType === "lookup" ? ("array" as const) : ("number" as const),
      config,
      ...shown,
    });
    const euros = { numberFormat: { style: "currency", currency: "EUR" } };
    expect(await cellOf(brought("rollup", euros), "1250.5")).toEqual({
      value: 1250.5,
      shows: "#,##0.00########\\ [$€]",
      imports: "1250.5",
    });
    // Its own format, where it has one, is the one it shows.
    expect(
      (
        await cellOf(
          brought("rollup", euros, { number: { precision: 0 } }),
          "3",
        )
      ).shows,
    ).toBe("#,##0");
    // A list as the grid writes it: hours, and a percentage with its sign.
    const listed = async (
      shown: Parameters<typeof brought>[1],
      values: unknown[],
    ) => (await cellOf(brought("lookup", shown), values)).value;
    expect(await listed({ duration: "h:mm" }, [5400, "86400.5"])).toBe(
      "1:30, 24:00",
    );
    expect(await listed({ duration: "h:mm:ss" }, [5425, "soon"])).toBe(
      "1:30:25, soon",
    );
    expect(
      await listed({ numberFormat: { style: "percent" } }, ["20", 12.5]),
    ).toBe("20%, 12.5%");
    // The latest of instants, at the hour its field shows them.
    const latest = {
      ...brought("rollup", { dateFormat: { timeZone: "Asia/Tokyo" } }),
      kind: "datetime" as const,
    };
    const tokyo = await writtenOne(
      "xlsx",
      [latest],
      { n: "2026-12-07T13:45:00.000Z" },
      "Europe/Paris",
    );
    expect(cellsOf((await readImport("xlsx", tokyo)).rows)).toEqual([
      ["2026-12-07 22:45"],
    ]);
    // An amount is written as it is kept, as in a CSV file.
    expect(await listed(euros, ["1250.5", 80])).toBe("1250.5, 80");
    expect(await listed({}, [5400])).toBe("5400");
  });

  it("writes a workbook that imports back", async () => {
    const bytes = await written("xlsx", [rows.slice(0, 1), rows.slice(1)]);
    const read = await readImport("xlsx", bytes);
    expect(read.shape.headers).toEqual([
      "Nom",
      "Quand",
      "Responsable",
      "Client",
    ]);
    const imported = cellsOf(read.rows);
    expect(imported[0]).toEqual(['=HYPERLINK("x")', "2026-11-07", "Inès", ""]);
    expect(imported[1]).toEqual(["Boréal", "", "", "Acme"]);
  });
});
