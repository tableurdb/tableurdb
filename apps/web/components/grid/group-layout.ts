import {
  cellText,
  isDecimalString,
  isLinkArray,
  MAX_GROUPS,
  toDecimalString,
  isListType,
} from "@tableurdb/core";
import type { Folded, Folds } from "../../lib/kept-folds";
import type { CatalogColumn } from "../../lib/types";
import { optionsOf } from "../fields/cell-value";
import { dayField } from "../table/field-roles";
import { dayOf, type DayKept } from "../views/view-days";
import type { Groups } from "./use-rows";

/** A row as its groups read it: its fields' values, by their names. */
export type HeldRow = Readonly<Record<string, unknown>>;

/** What the grid draws, one line each. */
export type GridItem =
  | { type: "row"; index: number }
  | {
      type: "group";
      /** The group's values from the top level down: what folding keeps. */
      key: string;
      /** What its rows hold in the fields it is made by, outermost first. */
      values: readonly unknown[];
      /** The field it is of, and what its rows hold there. */
      column: string;
      value: unknown;
      /** That value as plain text, which tells an option's colour. */
      label: string;
      count: number;
      /** The place of its first row in the view, folded or not. */
      first: number;
      depth: number;
      color?: string;
    }
  /** The view has more groups than a read counts: the rest are left out. */
  | { type: "limit" }
  | { type: "add" };

/** A level of the grouping: the field it reads, and a value's colour. */
export type GroupLevel = {
  column: string;
  colorOf?: (label: string) => string | undefined;
  /** An exact number: its key is canonical, whatever scale a cell keeps. */
  exactNumber?: boolean;
  /** A checkbox: one never checked is in the group of those unchecked. */
  checkbox?: boolean;
  /** An instant, grouped by the day its cell shows. */
  instant?: DayKept;
};

const SEPARATOR = "\u0000";

/** A group's path from what tells its value at each level, outermost first. */
export function joinPath(names: readonly string[]): string {
  return names.join(SEPARATOR);
}

/** What tells a group's value at each level, from its path (`joinPath`). */
export function splitPath(path: string): string[] {
  return path.split(SEPARATOR);
}

/**
 * What tells a group's value from the others: its plain text, and for a link
 * the rows it names, since two rows may bear one name.
 */
function identityOf(value: unknown): string {
  return isLinkArray(value)
    ? value.map((link) => link.id).join(", ")
    : cellText(value);
}

/** What names a group in a view (`GridItem.key`), from its values. */
export function groupPath(values: readonly unknown[]): string {
  return joinPath(values.map(identityOf));
}

/**
 * The levels a view groups by, each read from its field; a choice field
 * colours its headers as its options are coloured.
 */
export function groupLevels(
  groupBy: ReadonlyArray<{ column: string }>,
  columns: readonly CatalogColumn[],
): GroupLevel[] {
  return groupBy.map((group) => {
    const column = columns.find((item) => item.name === group.column);
    const colored = isListType(column?.fieldType);
    return {
      column: group.column,
      ...(column?.kind === "number" ? { exactNumber: true } : {}),
      ...(column?.kind === "boolean" ? { checkbox: true } : {}),
      ...(column?.kind === "datetime" ? { instant: dayField(column) } : {}),
      ...(colored
        ? {
            colorOf: (label: string) =>
              optionsOf(column).find((option) => option.name === label)?.color,
          }
        : {}),
    };
  });
}

/** The rows read from the first one on, until the first not read yet. */
export function readPrefix(
  rowAt: (index: number) => HeldRow | undefined,
): HeldRow[] {
  const prefix: HeldRow[] = [];
  for (let row = rowAt(0); row; row = rowAt(prefix.length)) prefix.push(row);
  return prefix;
}

/**
 * What a view of rows draws, in order, on the grid as on a phone's cards:
 * every row, or, grouped, each header and the rows of the groups left
 * open; then the line that adds a row, for those who may. A read that
 * says where its groups start places them all at once; otherwise the
 * groups are laid out from the rows read so far (`readSoFar`).
 */
export function viewItems(input: {
  total: number;
  levels: readonly GroupLevel[];
  groups: Groups;
  readSoFar: readonly HeldRow[];
  collapsed: Folded;
  canAdd: boolean;
}): GridItem[] {
  let list: GridItem[] = [];
  if (input.levels.length === 0) {
    for (let index = 0; index < input.total; index += 1)
      list.push({ type: "row", index });
  } else {
    list = hasStarts(input.groups)
      ? layoutFromStarts(
          input.groups,
          input.levels,
          input.collapsed,
          MAX_GROUPS,
        )
      : layoutFromRows(
          input.readSoFar,
          input.levels,
          input.collapsed,
          input.groups,
        );
  }
  if (input.canAdd) list.push({ type: "add" });
  return list;
}

/**
 * The lines a page of the first `read` rows can draw: up to the first row it
 * has not read. A header past the last row read is drawn, its rows to come.
 */
export function itemsRead(items: readonly GridItem[], read: number) {
  const end = items.findIndex(
    (item) => item.type === "row" && item.index >= read,
  );
  return end < 0 ? items : items.slice(0, end);
}

/** The row on a line, or on the first line after it that holds one. */
export function rowFrom(items: readonly GridItem[], line: number): number {
  for (let at = Math.max(0, line); at < items.length; at += 1) {
    const item = items[at];
    if (item?.type === "row") return item.index;
  }
  return 0;
}

/**
 * The line that holds a row, or the next one shown when its group is
 * folded; the last line when the view ends before it.
 */
export function lineOfRow(items: readonly GridItem[], row: number): number {
  const at = items.findIndex(
    (item) => item.type === "row" && item.index >= row,
  );
  return at < 0 ? items.length - 1 : at;
}

/**
 * Opens the folded group that holds a row, which is on no line until then, and
 * says whether there was one: another may be folded in it.
 */
export function unfoldOver(
  items: readonly GridItem[],
  row: number,
  folds: Pick<Folds, "has" | "show">,
): boolean {
  const over = items.find(
    (item) =>
      item.type === "group" &&
      item.first <= row &&
      row < item.first + item.count &&
      folds.has(item.key),
  );
  return over?.type === "group" && folds.show([over.key]);
}

/** True when the read said where every one of its groups starts. */
export function hasStarts(groups: Groups): boolean {
  return (
    groups.length > 0 && groups.every((group) => group.start !== undefined)
  );
}

/**
 * A grouped grid laid out from where the database says each group starts:
 * every row of the view has its place before it is read. A folded group
 * keeps its header and skips its rows. A read counts `maxGroups` groups at
 * most: when it stopped there, the rows from the last group it named on
 * are left out, and a `limit` line says so.
 */
export function layoutFromStarts(
  groups: Groups,
  levels: readonly GroupLevel[],
  collapsed: Folded,
  maxGroups: number,
): GridItem[] {
  const ordered = groups.toSorted(
    (left, right) =>
      (left.start ?? 0) - (right.start ?? 0) || left.depth - right.depth,
  );
  const truncated = ordered.length >= maxGroups;
  const cut = truncated
    ? (ordered.at(-1)?.start ?? 0)
    : Number.POSITIVE_INFINITY;
  const items: GridItem[] = [];
  // Rows before this place belong to a folded group.
  let hiddenUntil = 0;
  for (const group of ordered) {
    const start = group.start ?? 0;
    if (start >= cut) break;
    const depth = group.depth - 1;
    const level = levels[depth];
    if (!level || start < hiddenUntil) continue;
    const values = group.keys.slice(0, depth + 1);
    const label = cellText(values[depth]);
    const key = groupPath(values);
    const color = level.colorOf?.(label);
    items.push({
      type: "group",
      key,
      values,
      column: level.column,
      value: group.keys[depth] ?? null,
      label,
      count: group.count,
      first: start,
      depth,
      ...(color ? { color } : {}),
    });
    if (collapsed.has(key)) {
      hiddenUntil = start + group.count;
    } else if (depth === levels.length - 1) {
      const end = Math.min(start + group.count, cut);
      for (let index = start; index < end; index += 1) {
        items.push({ type: "row", index });
      }
    }
  }
  if (truncated) items.push({ type: "limit" });
  return items;
}

/**
 * What a row is grouped by, level after level, as a read's groups name it: a
 * number in its canonical form, an instant by its day, a box never checked as
 * one unchecked.
 */
export function groupValuesOf(
  row: HeldRow,
  levels: readonly GroupLevel[],
): unknown[] {
  return levels.map((level) => {
    const held = row[level.column];
    if (level.checkbox) return held ?? false;
    if (level.instant) return dayOf(held, level.instant);
    return level.exactNumber && isDecimalString(held)
      ? toDecimalString(held)
      : held;
  });
}

/**
 * A grouped grid laid out from the rows read so far, in order: a header
 * wherever a value changes. For a read that could not say where its groups
 * start; a header counts the rows of its group as the read counted them,
 * or those read so far when its values cannot be matched.
 */
export function layoutFromRows(
  rows: readonly HeldRow[],
  levels: readonly GroupLevel[],
  collapsed: Folded,
  groups: Groups,
): GridItem[] {
  const counted = new Map(
    groups.map((group) => [
      groupPath(group.keys.slice(0, group.depth)),
      group.count,
    ]),
  );
  const valuesOf = (row: HeldRow) => groupValuesOf(row, levels);
  const keysOf = (row: HeldRow) => valuesOf(row).map(identityOf);
  const seen = new Map<string, number>();
  for (const row of rows) {
    const keys = keysOf(row);
    keys.forEach((_, depth) => {
      const path = joinPath(keys.slice(0, depth + 1));
      seen.set(path, (seen.get(path) ?? 0) + 1);
    });
  }
  const items: GridItem[] = [];
  let previous: string[] = [];
  rows.forEach((row, index) => {
    const values = valuesOf(row);
    const keys = values.map(identityOf);
    let hidden = false;
    for (let depth = 0; depth < keys.length; depth += 1) {
      const path = joinPath(keys.slice(0, depth + 1));
      const changed = path !== joinPath(previous.slice(0, depth + 1));
      if (changed && !hidden) {
        const label = cellText(values[depth]);
        const color = levels[depth]?.colorOf?.(label);
        items.push({
          type: "group",
          key: path,
          values: values.slice(0, depth + 1),
          column: levels[depth]?.column ?? "",
          value: values[depth] ?? null,
          label,
          count: counted.get(path) ?? seen.get(path) ?? 0,
          first: index,
          depth,
          ...(color ? { color } : {}),
        });
      }
      if (collapsed.has(path)) hidden = true;
    }
    previous = keys;
    if (!hidden) items.push({ type: "row", index });
  });
  return items;
}

/**
 * Where row `index` stands among the rows shown, or -1: `shown` holds row
 * indexes in increasing order, the rows of folded groups left out.
 */
export function positionOf(shown: readonly number[], index: number): number {
  let low = 0;
  let high = shown.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const value = shown[middle] ?? 0;
    if (value === index) return middle;
    if (value < index) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}
