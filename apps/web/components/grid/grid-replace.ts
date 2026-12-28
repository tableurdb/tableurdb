import { readCellValue } from "@tableurdb/core";
import type { Reading } from "../../lib/cell-reading";
import { literalPattern } from "../../lib/found-parts";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { cellLets } from "../table/cell-lets";
import type { CellUpdate } from "../table/row-writes";
import type { TableContextValue } from "../table/table-context";
import { isEditableColumn } from "./grid-clipboard";

/** What is looked for in the cells, and what takes its place. */
export type Replacement = {
  find: string;
  replace: string;
  matchCase: boolean;
  /** Only a cell that holds the text and nothing else. */
  wholeCell: boolean;
};

/** One cell the replacement changes. */
type CellChange = {
  column: CatalogColumn;
  before: string;
  after: string;
  /** Where the text found first begins, in both. */
  at: number;
};

export type ReplacePlan = {
  updates: CellUpdate[];
  changes: CellChange[];
  /**
   * Cells that hold the text and cannot change: the row's state, a rule, a
   * field that can only be read.
   */
  locked: number;
  /** Cells whose field would not take the new text. */
  refused: number;
};

/** The fields whose value is the text a cell shows. */
const TEXT_FIELDS = new Set([
  "text",
  "long_text",
  "email",
  "url",
  "phone",
  "single_select",
]);

/** Whether a replacement looks for its text in this field. */
export function isSearchable(column: CatalogColumn): boolean {
  return TEXT_FIELDS.has(column.fieldType);
}

/** Whether a replacement may write this field. */
export function isReplaceable(column: CatalogColumn): boolean {
  return isSearchable(column) && isEditableColumn(column);
}

/** What was typed, looked for as it is: none of it is a pattern. */
function patternOf({ find, matchCase, wholeCell }: Replacement): RegExp {
  const literal = literalPattern(find);
  return new RegExp(
    wholeCell ? `^${literal}$` : literal,
    matchCase ? "gu" : "giu",
  );
}

/**
 * What a replacement writes in these rows, and what it leaves. Each new text
 * is read as if it were typed in its cell: a field refuses what it would
 * refuse there. An update says what the cell held (`seen`), so that a value
 * changed since it was found is not written over.
 */
export function planReplace(input: {
  rows: readonly RowItem[];
  columns: readonly CatalogColumn[];
  replacement: Replacement;
  states: TableContextValue["states"];
  reading: Reading;
}): ReplacePlan {
  const plan: ReplacePlan = { updates: [], changes: [], locked: 0, refused: 0 };
  const { replacement, states } = input;
  if (replacement.find === "") return plan;
  const pattern = patternOf(replacement);
  const columns = input.columns.filter(isSearchable);
  for (const row of input.rows) {
    const values: CellUpdate["values"] = {};
    const seen: NonNullable<CellUpdate["seen"]> = {};
    for (const column of columns) {
      const before: unknown = row[column.name as keyof RowItem];
      if (typeof before !== "string") continue;
      const at = before.search(pattern);
      if (at < 0) continue;
      const after = before.replace(pattern, () => replacement.replace);
      if (after === before) continue;
      if (!cellLets(row, column, states)) {
        plan.locked += 1;
        continue;
      }
      const read = readCellValue(
        { fieldType: column.fieldType, config: column.config },
        after,
        input.reading,
      );
      // Emptied, a required field would have the whole change refused.
      if ("refused" in read || (read.value === null && column.required)) {
        plan.refused += 1;
        continue;
      }
      values[column.name] = read.value;
      seen[column.name] = before;
      plan.changes.push({ column, before, after, at });
    }
    if (Object.keys(values).length > 0) {
      plan.updates.push({ rowId: row.id, values, seen });
    }
  }
  return plan;
}

/** How much of a cell's text comes before what is found in it, and in all. */
const LEAD = 16;
const EXCERPT = 60;

/** The part of a long text around what is found, on one line. */
export function excerpt(text: string, at: number): string {
  const from = at > LEAD ? at - LEAD : 0;
  const part = text.slice(from, from + EXCERPT).replace(/\s+/g, " ");
  return `${from > 0 ? "…" : ""}${part}${from + EXCERPT < text.length ? "…" : ""}`;
}
