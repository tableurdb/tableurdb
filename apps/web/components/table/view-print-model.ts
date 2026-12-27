import {
  awaitsValue,
  type FilterCondition,
  type FilterGroup,
  isFilterGroup,
  MAX_GROUPS,
} from "@tableurdb/core";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { type GroupLevel, viewItems } from "../grid/group-layout";
import type { GroupValue } from "../grid/group-words";
import type { Groups } from "../grid/use-rows";
import { chipValueText, type ChipWords } from "./filter-chips";

/**
 * A line of a printed view: the heading of a group, with its rows' count,
 * or a row with its place in the print.
 */
export type PrintLine =
  | ({
      kind: "group";
      /** What names it among the groups (`groupPath`). */
      path: string;
      depth: number;
      count: number;
    } & GroupValue)
  | { kind: "row"; number: number; row: RowItem };

/**
 * The lines of a printed view, laid out as a grouped grid lays out its
 * own (`viewItems`): its headings where the server says each group starts,
 * named and counted as it says, and every row, none folded. Past the
 * groups one read counts, the headings come from the rows themselves,
 * every one of which is printed.
 */
export function printLines(
  rows: readonly RowItem[],
  levels: readonly GroupLevel[],
  groups: Groups,
): PrintLine[] {
  return viewItems({
    total: rows.length,
    levels,
    groups: groups.length < MAX_GROUPS ? groups : [],
    readSoFar: rows,
    collapsed: new Set(),
    canAdd: false,
  }).flatMap((item): PrintLine[] => {
    if (item.type === "group") {
      const { key: path, depth, column, value, label, count } = item;
      return [{ kind: "group", path, depth, column, value, label, count }];
    }
    const row = item.type === "row" ? rows[item.index] : undefined;
    return row && item.type === "row"
      ? [{ kind: "row", number: item.index + 1, row }]
      : [];
  });
}

/** Words a filter is written with, in the reader's language. */
export type FilterWords = ChipWords & {
  and: string;
  or: string;
  field: (name: string) => string;
  column: (name: string) => CatalogColumn | undefined;
  operator: (op: FilterCondition["op"]) => string;
  /** The condition's value, its numbers as the reader's language writes them. */
  value: (condition: FilterCondition) => FilterCondition["value"];
};

/**
 * A view's filter as one sentence, its groups between brackets, so that an
 * OR inside an AND reads as it filters: what a printed page says it holds.
 */
export function filterSentence(
  group: FilterGroup | undefined | null,
  words: FilterWords,
): string {
  if (!group) return "";
  const joined = ` ${group.conjunction === "or" ? words.or : words.and} `;
  return group.conditions
    .map((node) => {
      if (isFilterGroup(node)) {
        const inner = filterSentence(node, words);
        return inner && node.conditions.length > 1 ? `(${inner})` : inner;
      }
      if (awaitsValue(node)) return "";
      return [
        words.field(node.column),
        words.operator(node.op),
        chipValueText(
          { op: node.op, value: words.value(node) },
          words.column(node.column),
          words,
        ),
      ]
        .filter(Boolean)
        .join(" ");
    })
    .filter(Boolean)
    .join(joined);
}

/** The longest text a column keeps on one line, in characters. */
const ONE_LINE = 20;

/**
 * Which columns keep each cell on one line: those whose texts are all
 * short, while they fit the sheet together (`budget` characters). A long
 * text beside them takes the width they leave, rather than a name or a
 * date broken in two; past the budget, the table shares the width as it
 * would.
 */
export function oneLineColumns(
  cells: readonly (readonly string[])[],
  width: number,
  budget = 100,
): boolean[] {
  const longest = Array.from({ length: width }, (_, column) =>
    cells.reduce((most, row) => {
      const text = row[column] ?? "";
      return text.includes("\n") ? Infinity : Math.max(most, text.length);
    }, 0),
  );
  const short = longest.map((length) => length <= ONE_LINE);
  const needed = longest.reduce(
    (sum, length, column) => (short[column] ? sum + length + 2 : sum),
    0,
  );
  return needed <= budget ? short : short.map(() => false);
}
