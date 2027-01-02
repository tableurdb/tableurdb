import {
  hasPointDecimals,
  isIsoDateTime,
  listText,
  parseDelimited,
  keysIn,
  readCellValue,
  type CellRefusal,
  type Locale,
  type PeopleByName,
} from "@tableurdb/core";
import { plural, t } from "@lingui/core/macro";
import type { Reading } from "../../lib/cell-reading";
import { cellDisplay, formatDate } from "../../lib/format";
import { filesPasted, type PastedData } from "../../lib/pasted-files";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { isComputedField, isLinkField } from "../fields/field-meta";
import {
  lackingOptions,
  type NewOptions,
  optionsTyped,
} from "../fields/new-options";
import type { HeldValue } from "../table/row-writes";
import type { CellValue } from "../table/table-context";
import type { CopiedCell } from "./copy-buffer";
import { linkedRows, pastedLinks, type LinkRefusal } from "./grid-links";
import type { People } from "../../lib/people";

export function isEditableColumn(column: CatalogColumn): boolean {
  return holdsOwnValue(column) && column.access !== "read";
}

/**
 * Whether a row being added takes a value in this field: the key of a client's
 * row is given then, and is not changed after.
 */
export function isFillableColumn(column: CatalogColumn): boolean {
  return holdsOwnValue(column) && column.insertable;
}

/** Whether a field holds a value of its own, and not what others make of it. */
function holdsOwnValue(column: CatalogColumn): boolean {
  return (
    !isComputedField(column.fieldType) &&
    !isLinkField(column.fieldType) &&
    !column.error
  );
}

/**
 * What a spreadsheet would run as a formula if a cell began with it, and
 * the apostrophes already in front of it.
 */
const FORMULA_START = /^'*[=+\-@\t\r]/;
/** A cell with an apostrophe in front of such a start. */
const GUARDED = /^'+[=+\-@\t\r]/;
/** A number, signed or not: digits and their separators, never a formula. */
const PLAIN_NUMBER = /^[+-]?\d[\d.,\s]*$/;

/**
 * A cell that would be read as a formula gets an apostrophe in front, so
 * a spreadsheet shows it instead of running it. Numbers stay numbers. A
 * cell that already has one gets another, so pasting it back gives the
 * same text.
 */
function guarded(text: string): string {
  return FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)
    ? `'${text}`
    : text;
}

/** A pasted cell without the apostrophe `guarded` put in front of it. */
function unguarded(cell: string): string {
  return GUARDED.test(cell) ? cell.slice(1) : cell;
}

/**
 * The text each cell is copied as: what it shows; a formatted text as it was
 * typed, so that a paste loses none of it, and a date in the form any
 * spreadsheet reads.
 */
function cellText(
  value: unknown,
  column: CatalogColumn,
  locale: Locale,
  people: People,
): string {
  // A list as an export writes it, which a paste reads back item by item:
  // an option or a name holding a comma stays whole.
  if (column.holds === "people" && Array.isArray(value)) {
    return listText(
      keysIn(value).map((id) => people.get(id)?.displayName ?? ""),
    );
  }
  if (column.fieldType === "multi_select" && Array.isArray(value)) {
    return listText(value.map(String));
  }
  if (
    (column.fieldType === "date" || column.fieldType === "datetime") &&
    typeof value === "string"
  ) {
    return value;
  }
  return cellDisplay(value, column, locale, people);
}

/**
 * The same in a table, which a person reads in a message and a spreadsheet
 * takes before the text: an instant has the time its cell shows. A day stays as
 * ISO writes it, or a spreadsheet of another country would take it for the
 * month.
 */
function tableText(...cell: Parameters<typeof cellText>): string {
  const [value, column, locale] = cell;
  const timed = column.kind === "datetime";
  if (typeof value !== "string" || (!timed && column.kind !== "date"))
    return cellText(...cell);
  const { timeZone } = column.config.date ?? column.dateFormat ?? {};
  return formatDate(value, locale, { format: "iso", timeZone }, timed);
}

/**
 * Cells as tab-separated text. In a block, one with a tab, a line, or a quote
 * is quoted; a lone cell, read back whole, only for a tab or a line.
 */
function tabbed(lines: readonly (readonly string[])[]): string {
  const alone = lines.length === 1 && lines[0]?.length === 1;
  const splits = alone ? /[\t\n]/ : /[\t\n"]/;
  return lines
    .map((line) =>
      line
        .map((text) =>
          splits.test(text) ? `"${text.replace(/"/g, '""')}"` : text,
        )
        .join("\t"),
    )
    .join("\n");
}

const ESCAPED: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "\n": "<br>",
};

/** Cells as a table, for a message or a document to take as one. */
function asTable(lines: readonly (readonly string[])[], named: boolean) {
  const rows = lines.map((line, at) => {
    const tag = named && at === 0 ? "th" : "td";
    const cells = line.map(
      (text) =>
        `<${tag}>${text.replace(/[&<>"\n]/g, (found) => ESCAPED[found] ?? found)}</${tag}>`,
    );
    return `<tr>${cells.join("")}</tr>`;
  });
  return `<table>${rows.join("")}</table>`;
}

/** A table that holds nothing, as `asTable` writes it or a browser gives it. */
const EMPTY_TABLE =
  /^(?=.*<td\b)(?:\s|<!--[^<>]*-->|<\/?(?:html|head|meta|body|table|tbody|tr|td)\b[^<>]*>)+$/is;

/**
 * What a copy of these cells writes: their text and, for two or more, the
 * table they make, under the names of their fields when they are asked for;
 * and the stored cells kept beside the text, line for line. An empty cell alone
 * is a table too: an empty text leaves nothing on the clipboard.
 */
export function copiedCells(
  rows: readonly RowItem[],
  columns: readonly CatalogColumn[],
  locale: Locale,
  people: People,
  how: { named?: boolean } = {},
): { text: string; html: string | undefined; cells: CopiedCell[][] } {
  const named = how.named ?? false;
  const names = named ? [columns.map(({ label }) => label)] : [];
  const linesOf = (written: typeof cellText) =>
    [
      ...names,
      ...rows.map((row) =>
        columns.map((column) =>
          written(row[column.name as keyof RowItem], column, locale, people),
        ),
      ),
    ].map((line) => line.map(guarded));
  const lines = linesOf(cellText);
  const text = tabbed(lines);
  const asOne = lines.length * columns.length > 1 || text === "";
  return {
    text,
    html: asOne ? asTable(linesOf(tableText), named) : undefined,
    cells: [
      ...names.map((line) =>
        line.map((value) => ({ fieldType: "text", value })),
      ),
      ...rows.map((row) =>
        columns.map((column) => ({
          fieldType: column.fieldType,
          value: row[column.name as keyof RowItem],
          ...(column.relation
            ? { linkedTable: column.relation.targetTableId }
            : {}),
        })),
      ),
    ],
  };
}

/** Fields whose stored value a cell may show rounded or reshaped. */
const EXACT_FIELDS = new Set([
  "text",
  "long_text",
  "email",
  "url",
  "phone",
  "number",
  "duration",
  "rating",
  "json",
  "boolean",
  "datetime",
]);

/**
 * The value a copied cell gives a field of its own type; undefined when
 * the pasted text is to be read instead.
 */
function exactValue(
  copied: CopiedCell | undefined,
  column: CatalogColumn,
): CellValue | undefined {
  if (copied?.fieldType !== column.fieldType) return undefined;
  if (!EXACT_FIELDS.has(column.fieldType)) return undefined;
  const { value } = copied;
  // An instant finer than this column keeps is read as text, and refused.
  if (
    column.fieldType === "datetime" &&
    typeof value === "string" &&
    !isIsoDateTime(value, column.instantDigits)
  ) {
    return undefined;
  }
  return value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
    ? value
    : undefined;
}

/**
 * The text a paste gives the cells; null when what was copied has none, or is
 * files (`filesPasted`), which empties nothing. The empty text of an empty cell
 * is one, and empties those it is pasted on: where a browser does not name it,
 * the empty table copied beside it does (`copiedCells`).
 */
export function textPasted(held: PastedData): string | null {
  if (filesPasted(held).length > 0) return null;
  const text = held.getData("text/plain");
  return text !== "" ||
    held.types.includes("text/plain") ||
    EMPTY_TABLE.test(held.getData("text/html"))
    ? text
    : null;
}

/**
 * Parses clipboard text into a matrix. A single cell may contain anything.
 * What `guarded` changed comes back as it was in the grid.
 */
export function parseClipboard(text: string): string[][] {
  return clipboardCells(text).map((row) => row.map(unguarded));
}

function clipboardCells(text: string): string[][] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
  if (!normalized.includes("\t") && !normalized.includes("\n")) {
    return [[normalized]];
  }
  try {
    // However long: the text is in the page already, and one read without
    // its quotes would break each cell that holds a line.
    return parseDelimited(`${normalized}\n`, {
      delimiter: "\t",
      maxBytes: Number.POSITIVE_INFINITY,
      maxRows: Number.POSITIVE_INFINITY,
      maxColumns: Number.POSITIVE_INFINITY,
      minRows: 1,
    });
  } catch {
    // Not a block of cells: a quote left open, or lines of uneven widths.
    return normalized.split("\n").map((line) => line.split("\t"));
  }
}

/** Pasted values a field did not take for one reason, the first of them shown. */
export type PasteRefusal = {
  column: CatalogColumn;
  /** Why the value was refused; nothing when the field takes no paste at all. */
  refused: CellRefusal | undefined;
  /** Why a link did not take the rows copied. */
  link?: LinkRefusal | undefined;
  count: number;
  /** The line of the first one, from where the paste starts, and its text. */
  line: number;
  raw: string;
};

export type PastePlan = {
  updates: Array<{ rowId: string; values: Record<string, HeldValue> }>;
  inserts: Array<Record<string, HeldValue>>;
  /** The values no cell took, by field and reason, as they were met. */
  refusals: PasteRefusal[];
  /** Values with no cell to land in: past the last field or the last row. */
  unplaced: number;
  /** The options the lists lack for the values refused, when asked for. */
  newOptions: NewOptions[];
};

/** How many lines and fields a block of cells takes. */
type Size = { rows: number; columns: number };

/** The size of what was copied: its lines, and its widest one. */
function sizeOf(matrix: readonly (readonly string[])[]): Size {
  return {
    rows: matrix.length,
    columns: matrix.reduce((most, line) => Math.max(most, line.length), 0),
  };
}

/**
 * What a paste covers, from the first of the cells `chosen`: what was copied,
 * again and again as long as it fits them whole, as a spreadsheet does, and
 * once where it goes past them. Where it fills them in part only, it is pasted
 * once, and `uneven` says so.
 */
export function pasteArea(
  matrix: readonly (readonly string[])[],
  chosen: Size,
): Size & { uneven: boolean } {
  const block = sizeOf(matrix);
  const filled = (of: number, room: number) =>
    room <= of ? of : room % of === 0 ? room : undefined;
  const rows = filled(block.rows, chosen.rows);
  const columns = filled(block.columns, chosen.columns);
  return rows === undefined || columns === undefined
    ? { ...block, uneven: true }
    : { rows, columns, uneven: false };
}

/**
 * Maps a pasted matrix onto rows and columns starting at the active cell,
 * again and again over the whole of `area` where it is larger. Cells that do
 * not fit their column type are left as they are, the reason kept, and values
 * that have no cell to land in are counted. `exact` holds the cells of the copy
 * that wrote this text, if it came from a grid: a field of the same type takes
 * their value, and a link the rows of a link to the same table.
 */
export function planPaste(input: {
  matrix: string[][];
  rows: readonly RowItem[];
  columns: readonly CatalogColumn[];
  startRow: number;
  startColumn: number;
  /** What the paste covers (`pasteArea`): the matrix, once, if not said. */
  area?: Size;
  people: PeopleByName;
  exact?: readonly (readonly CopiedCell[])[] | null;
  /** Whether rows past the last one may be added. */
  canInsert?: boolean;
  /** The table is a client's (`linkRefusal`). */
  external?: boolean;
  /** The reader's language and time zone: what the pasted text means. */
  reading?: Reading;
  /** Whether the reader may give a list the options it lacks. */
  mayAddOptions?: boolean;
}): PastePlan {
  const { matrix, rows, columns, startRow, startColumn, exact } = input;
  const canInsert = input.canInsert ?? true;
  const block = sizeOf(matrix);
  const area = input.area ?? block;
  // Each line of the paste lands on a row of its own.
  const updates: PastePlan["updates"] = [];
  const inserts: PastePlan["inserts"] = [];
  const refusals = new Map<string, PasteRefusal>();
  const refuse = (
    column: CatalogColumn,
    line: number,
    raw: string,
    refused?: CellRefusal,
    link?: LinkRefusal,
  ) => {
    const key = `${refused?.code ?? link ?? ""} ${column.name}`;
    const said = refusals.get(key);
    if (said) said.count += 1;
    else refusals.set(key, { column, refused, link, count: 1, line, raw });
  };
  const lacking = new Map<CatalogColumn, string[]>();
  // Written with a point for decimals: no point of that column groups.
  const pointed = new Set(
    matrix.flatMap((line) =>
      line.flatMap((raw, c) => (hasPointDecimals(raw) ? [c] : [])),
    ),
  );
  let unplaced = 0;
  for (let r = 0; r < area.rows; r += 1) {
    const line = r % block.rows;
    const source = matrix[line];
    const target = rows[startRow + r];
    if (!target && !canInsert) {
      unplaced +=
        (source ?? []).filter((raw) => raw !== "").length *
        (area.columns / block.columns);
      continue;
    }
    const values: Record<string, HeldValue> = {};
    for (let c = 0; c < area.columns; c += 1) {
      const column = columns[startColumn + c];
      const raw = source?.[c % block.columns] ?? "";
      if (!column) {
        if (raw !== "") unplaced += 1;
        continue;
      }
      const cell = exact?.[line]?.[c % block.columns];
      if (isLinkField(column.fieldType)) {
        const links = pastedLinks(
          cell,
          column,
          linkedRows(target, column),
          input.external ?? false,
        );
        if (typeof links !== "string") values[column.name] = links;
        else if (raw !== "") refuse(column, r, raw, undefined, links);
        continue;
      }
      if (!(target ? isEditableColumn(column) : isFillableColumn(column))) {
        if (raw !== "") refuse(column, r, raw);
        continue;
      }
      const copied = exactValue(cell, column);
      if (copied !== undefined) {
        values[column.name] = copied;
        continue;
      }
      const reading = readCellValue(
        {
          fieldType: column.fieldType,
          config: column.config,
          ...(column.instantDigits
            ? { instantDigits: column.instantDigits }
            : {}),
        },
        raw,
        {
          people: input.people,
          ...input.reading,
          ...(pointed.has(c % block.columns) ? { shownIn: undefined } : {}),
        },
      );
      if ("refused" in reading) {
        refuse(column, r, raw, reading.refused);
        if (input.mayAddOptions) {
          const names = lackingOptions(column, optionsTyped(column, raw));
          const met = lacking.get(column);
          if (met) met.push(...names);
          else lacking.set(column, names);
        }
        continue;
      }
      values[column.name] = reading.value;
    }
    if (Object.keys(values).length === 0) continue;
    if (target) updates.push({ rowId: target.id, values });
    else inserts.push(values);
  }
  return {
    updates,
    inserts,
    refusals: [...refusals.values()],
    unplaced,
    newOptions: [...lacking]
      .map(([column, names]) => ({
        column,
        names: lackingOptions(column, names),
      }))
      .filter(({ names }) => names.length > 0),
  };
}

/** How many reasons a notice gives; past them, it says how many more. */
export const REASONS_SAID = 4;

/** A pasted text as a notice quotes it: one line, and not a whole page. */
function quoted(raw: string): string {
  const line = raw.trim().replace(/\s+/g, " ");
  return line.length > 40 ? `${line.slice(0, 39)}…` : line;
}

/**
 * What a paste could not do, one notice each: the values that were refused,
 * where the first of each kind was and why, and those it had no place for.
 * Nothing when every value landed. `firstRow` is the number the grid gives
 * the paste's first row.
 */
export function pasteWarnings(
  plan: Pick<PastePlan, "refusals" | "unplaced">,
  firstRow: number,
  why: (refusal: PasteRefusal) => string,
): Array<{ said: string; reasons: string[]; stays: boolean }> {
  const notices: ReturnType<typeof pasteWarnings> = [];
  const { refusals } = plan;
  if (refusals.length > 0) {
    const reasons = refusals.slice(0, REASONS_SAID).map((refusal) => {
      const reason = why(refusal);
      const row = String(firstRow + refusal.line);
      const value = quoted(refusal.raw);
      const others = refusal.count - 1;
      return others === 0
        ? t`Row ${row}, “${value}”: ${reason}`
        : plural(others, {
            one: `Row ${row}, “${value}”, and # more: ${reason}`,
            other: `Row ${row}, “${value}”, and # more: ${reason}`,
          });
    });
    if (refusals.length > REASONS_SAID) {
      reasons.push(
        plural(refusals.length - REASONS_SAID, {
          one: "and # other reason",
          other: "and # other reasons",
        }),
      );
    }
    notices.push({
      said: plural(
        refusals.reduce((sum, refusal) => sum + refusal.count, 0),
        {
          one: "# pasted value was refused: its cell was left as it was",
          other:
            "# pasted values were refused: their cells were left as they were",
        },
      ),
      reasons,
      // A calculated field takes nothing, as whoever copies a whole row
      // expects. A value the person meant to write is theirs to correct.
      stays: refusals.some(({ column }) => !isComputedField(column.fieldType)),
    });
  }
  if (plan.unplaced > 0) {
    notices.push({
      said: plural(plan.unplaced, {
        one: "# pasted value has no place in this view and was not added",
        other: "# pasted values have no place in this view and were not added",
      }),
      reasons: [],
      stays: false,
    });
  }
  return notices;
}
