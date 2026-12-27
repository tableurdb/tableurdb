import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  DelimitedReader,
  listItems,
  listText,
  parseDelimited,
  toCsv,
  unguarded,
} from "./csv";
import { PROPERTY_TIMEOUT, propertyRuns } from "./property.test-helpers";

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT });

/** What a spreadsheet runs when a cell starts with it. */
const RUNS_AT_START = ["=", "+", "-", "@", "\t", "\r"] as const;

/** A plain decimal, which a spreadsheet reads as a number and runs nothing. */
const PLAIN_DECIMAL = /^-?\d+(?:\.\d+)?$/;

const startsAsRun = (cell: string) =>
  RUNS_AT_START.some((start) => cell.startsWith(start));

function wouldRun(cell: string): boolean {
  return startsAsRun(cell) && !PLAIN_DECIMAL.test(cell);
}

/**
 * What an export guards: what would run, and what reads as guarded already,
 * a number behind an apostrophe included, so that taking one off gives it
 * back.
 */
function guards(cell: string): boolean {
  return startsAsRun(cell.replace(/^'+/, "")) && !PLAIN_DECIMAL.test(cell);
}

/**
 * Reads comma-separated text as a spreadsheet opens it, written here apart
 * from the product's reader: a quote opens a quoted cell at a cell's
 * start, two quotes inside are one, and a line ends at LF, CRLF or CR.
 */
function readAsSpreadsheet(text: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let started = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text.charAt(at + 1) === '"') {
        cell += '"';
        at += 1;
      } else quoted = false;
      continue;
    }
    if (char === '"' && !started) {
      quoted = true;
      started = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
      started = false;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text.charAt(at + 1) === "\n") at += 1;
      row.push(cell);
      records.push(row);
      row = [];
      cell = "";
      started = false;
    } else {
      cell += char;
      started = true;
    }
  }
  if (started || row.length > 0) {
    row.push(cell);
    records.push(row);
  }
  return records;
}

/** The text a cell shows, as an export is told to write it. */
function visibleText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value
      .map((item: unknown) =>
        item !== null && typeof item === "object" && "label" in item
          ? visibleText(item.label)
          : visibleText(item),
      )
      .join(", ");
  }
  return "";
}

/** Characters that change how a cell is written, read, or run. */
const TRICKY = fc.constantFrom(
  ...RUNS_AT_START,
  "\n",
  '"',
  ",",
  ";",
  "'",
  " ",
  "\ufeff",
  "0",
  "7",
  ".",
  "e",
  "a",
  "É",
  "😀",
);

const cellText = fc.oneof(
  fc.string({ unit: TRICKY, maxLength: 8 }),
  fc.string({ unit: "binary", maxLength: 12 }),
  fc
    .tuple(
      fc.constantFrom(...RUNS_AT_START),
      fc.string({ unit: "grapheme", maxLength: 8 }),
    )
    .map(([start, rest]) => `${start}${rest}`),
  fc
    .tuple(fc.constantFrom("", "-", "+"), fc.nat(), fc.option(fc.nat()))
    .map(
      ([sign, whole, decimals]) =>
        `${sign}${String(whole)}${decimals === null ? "" : `.${String(decimals)}`}`,
    ),
);

const cellValue = fc.oneof(
  { weight: 6, arbitrary: cellText },
  fc.double(),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.array(cellText, { maxLength: 3 }),
  fc.array(fc.record({ label: cellText }), { maxLength: 2 }),
);

/** Field labels, as a table holds them: trimmed, unique in any case. */
const label = fc
  .oneof(cellText, fc.string({ unit: "grapheme", minLength: 1, maxLength: 6 }))
  .map((text) => text.trim())
  .filter((text) => /^[^\p{Cc}{}]+$/u.test(text));

const table = fc
  .uniqueArray(label, {
    minLength: 1,
    maxLength: 4,
    selector: (text) => text.toLowerCase(),
  })
  .chain((headers) =>
    fc.record({
      headers: fc.constant(headers),
      rows: fc.array(
        fc.array(cellValue, {
          minLength: headers.length,
          maxLength: headers.length,
        }),
        { maxLength: 6 },
      ),
    }),
  );

function exported(headers: readonly string[], rows: unknown[][]): string {
  return toCsv(
    headers,
    rows.map((cells) =>
      Object.fromEntries(headers.map((header, at) => [header, cells[at]])),
    ),
  );
}

/** A cell as written: its text, or its text behind the guard's apostrophe. */
function keptAs(read: string, shown: string): boolean {
  return guards(shown) ? read === `'${shown}` : read === shown;
}

describe("a CSV export, whatever its cells hold", () => {
  it("leaves no cell a spreadsheet would run, and changes no text but the guard", async () => {
    await fc.assert(
      fc.property(table, ({ headers, rows }) => {
        const expected = [
          [...headers],
          ...rows.map((cells) => cells.map(visibleText)),
        ];
        const read = readAsSpreadsheet(exported(headers, rows));
        // A last row of one empty cell is no row to a spreadsheet.
        const last = expected.at(-1);
        const blankLast = last?.length === 1 && last[0] === "";
        expect([
          expected.length,
          blankLast ? expected.length - 1 : -1,
        ]).toContain(read.length);
        for (const [at, record] of read.entries()) {
          const shown = expected[at] ?? [];
          expect(record).toHaveLength(shown.length);
          for (const [column, cell] of record.entries()) {
            expect(wouldRun(cell)).toBe(false);
            expect(keptAs(cell, shown[column] ?? "")).toBe(true);
          }
        }
      }),
      propertyRuns(400),
    );
  });

  it("reads back through the import's reader as the rows it wrote", async () => {
    // An import skips a record of blank cells: a row of empty cells,
    // written as an empty line, is the one that may not come back. A
    // blank that would run is written behind the guard, and is no blank.
    const holdsSomething = (cells: readonly string[]) =>
      cells.some((cell) => cell.trim() !== "" || wouldRun(cell));
    await fc.assert(
      fc.property(table, ({ headers, rows }) => {
        const expected = [
          [...headers],
          ...rows.map((cells) => cells.map(visibleText)),
        ].filter(holdsSomething);
        const read = parseDelimited(exported(headers, rows), {
          minRows: 1,
          maxColumns: 500,
        }).filter((cells) => cells.some((cell) => cell.trim() !== ""));
        expect(read).toHaveLength(expected.length);
        for (const [at, record] of read.entries()) {
          const shown = expected[at] ?? [];
          expect(record).toHaveLength(shown.length);
          for (const [column, cell] of record.entries()) {
            expect(keptAs(cell, shown[column] ?? "")).toBe(true);
            // The import takes the guard off, and has the text again.
            expect(unguarded(cell)).toBe(shown[column] ?? "");
          }
        }
      }),
      propertyRuns(400),
    );
  });
});

describe("a list written as one text", () => {
  const item = fc.oneof(
    fc.string({ unit: TRICKY, maxLength: 6 }),
    fc.string({ unit: "grapheme", maxLength: 6 }),
  );

  it("reads back as its items, whatever they hold", async () => {
    await fc.assert(
      fc.property(fc.array(item, { maxLength: 5 }), (items) => {
        expect(listItems(listText(items))).toEqual(
          items.filter((text) => text !== ""),
        );
      }),
      propertyRuns(1000),
    );
  });

  it("reads a list with no quote as it always did", async () => {
    const plain = fc.string({
      unit: fc.constantFrom(",", ";", "\n", " ", "a", "é", "'"),
      maxLength: 20,
    });
    await fc.assert(
      fc.property(plain, (text) => {
        expect(listItems(text)).toEqual(
          text
            .split(/[,;\n]/)
            .map((part) => part.trim())
            .filter((part) => part !== ""),
        );
      }),
      propertyRuns(1000),
    );
  });
});

describe("the import's reader", () => {
  /** Delimited text with every way a cell, a quote, or a line can end. */
  const delimited = fc.string({
    unit: fc.constantFrom(",", ";", "\t", '"', "\r", "\n", "a", "é", " "),
    maxLength: 60,
  });

  function readWhole(text: string, delimiter: "," | ";" | "\t") {
    const reader = new DelimitedReader({ delimiter });
    return [...reader.push(text), ...reader.end()];
  }

  it("reads the same records however the text is cut into pieces", async () => {
    await fc.assert(
      fc.property(
        delimited,
        fc.constantFrom<"," | ";" | "\t">(",", ";", "\t"),
        fc.uniqueArray(fc.nat({ max: 60 }), { maxLength: 6 }),
        (text, delimiter, cuts) => {
          const at = [
            0,
            ...cuts.filter((cut) => cut < text.length).sort((a, b) => a - b),
            text.length,
          ];
          const pieces = at
            .slice(1)
            .map((end, index) => text.slice(at[index], end));
          let whole: string[][] | Error;
          try {
            whole = readWhole(text, delimiter);
          } catch (error) {
            whole = error as Error;
          }
          const reader = new DelimitedReader({ delimiter });
          if (whole instanceof Error) {
            expect(() => [
              ...pieces.flatMap((piece) => reader.push(piece)),
              ...reader.end(),
            ]).toThrow(whole.message);
            return;
          }
          expect([
            ...pieces.flatMap((piece) => reader.push(piece)),
            ...reader.end(),
          ]).toEqual(whole);
        },
      ),
      propertyRuns(1000),
    );
  });
});
