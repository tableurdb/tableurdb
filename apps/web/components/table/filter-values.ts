import {
  attributeOf,
  awaitsValue,
  countedIn,
  filterFields,
  filterNumber,
  isFilterGroup,
  MAX_FILTER_DAYS,
  periodsOf,
  readCellValue,
  type DateFilterValue,
  type FilterCondition,
  type FilterEvalContext,
  type WeekStart,
  type FilterGroup,
  type FilterOperator,
  type FilterValue,
  type Locale,
  type PeriodMode,
} from "@tableurdb/core";
import { editableNumber, readingIn } from "../../lib/cell-reading";
import { durationFormatOf } from "../../lib/format";
import type { CatalogColumn } from "../../lib/types";
import { durationText } from "../fields/field-editing";
import { zoneKept } from "./field-roles";

/** Whether a field's values are people: "me", among them, is the reader. */
export function namesPeople(
  column: Pick<CatalogColumn, "kind" | "holds">,
): boolean {
  return (
    column.kind === "user" ||
    column.kind === "users" ||
    column.holds === "people"
  );
}

/** Whether a field's values are keys of states: its rows', or a lookup's. */
export function namesStates(
  column: Pick<CatalogColumn, "fieldType"> & {
    states?: CatalogColumn["states"];
  },
): boolean {
  return column.fieldType === "row_state" || Boolean(column.states);
}

/** What a condition read on this page takes of the fields it may name. */
export function fieldsRead(
  columns: readonly Pick<
    CatalogColumn,
    "name" | "kind" | "config" | "dateFormat"
  >[],
): Pick<FilterEvalContext, "kinds" | "zones"> {
  return filterFields(
    columns.map((column) => ({
      name: column.name,
      kind: column.kind,
      ownZone: zoneKept(column),
    })),
  );
}

/** What a view's rules of colour read the rows of `columns` with. */
export function rowContext(
  columns: readonly Pick<
    CatalogColumn,
    "name" | "kind" | "holds" | "config" | "dateFormat"
  >[],
  timeZone: string,
  me: string | undefined,
  weekStart: WeekStart,
): FilterEvalContext {
  return {
    ...fieldsRead(columns),
    people: new Set(columns.filter(namesPeople).map((column) => column.name)),
    timeZone,
    me,
    weekStart,
  };
}

/** The field type a condition's number is typed as: its field's own writing. */
export function typedAs(column: CatalogColumn): "duration" | "number" {
  return durationFormatOf(column) === undefined ? "number" : "duration";
}

/**
 * A number typed in a condition, as the filter keeps it: the exact decimal
 * the reader's language writes, or the seconds of a duration. Undefined
 * for a text that is neither. `11,` is 11, on its way to `11,5`.
 */
export function typedFilterNumber(
  text: string,
  column: CatalogColumn,
  locale: Locale,
): string | undefined {
  const reading = readCellValue(
    { fieldType: typedAs(column), config: {} },
    text.trim().replace(/[.,]$/, ""),
    readingIn(locale),
  );
  return "value" in reading ? filterNumber(reading.value) : undefined;
}

/** A condition's number as its field writes it, to read and to type again. */
export function filterNumberText(
  value: string | number,
  column: CatalogColumn,
  locale: Locale,
): string {
  const number = filterNumber(value);
  if (number === undefined) return String(value);
  return typedAs(column) === "duration"
    ? durationText(Number(number))
    : editableNumber(number, locale);
}

/** A condition's value, its numbers as their field writes them. */
export function shownFilterValue(
  value: FilterValue | undefined,
  column: CatalogColumn | undefined,
  locale: Locale,
): FilterValue | undefined {
  if (column?.kind !== "number") return value;
  const shown = (item: string | number) =>
    item === "" ? "" : filterNumberText(item, column, locale);
  if (Array.isArray(value)) return value.map(shown);
  return typeof value === "string" || typeof value === "number"
    ? shown(value)
    : value;
}

/** What a period counts from now. */
export type PeriodUnit = NonNullable<ReturnType<typeof countedIn>>;

/** Where a period starts counting. No hour is no window; no day is today. */
const FIRST_COUNT: Record<PeriodUnit, number> = {
  days: 0,
  hours: 24,
  minutes: 30,
};

/** The least a period counts. */
export function leastCount(unit: PeriodUnit): number {
  return unit === "days" ? 0 : 1;
}

/** Whether what a period counts is a number the filter takes. */
export function takenCount(unit: PeriodUnit, count: number): boolean {
  return (
    Number.isInteger(count) &&
    count >= leastCount(unit) &&
    count <= MAX_FILTER_DAYS
  );
}

/** What a period counts, and how many. Undefined for one that has a name. */
export function countOf(
  value: DateFilterValue,
): { unit: PeriodUnit; count: number } | undefined {
  const unit = countedIn(value.mode);
  return unit && { unit, count: value[unit] ?? 0 };
}

/**
 * The value of a period just chosen: what the one before it said goes on
 * where the new one reads it, and nothing else stays behind.
 */
export function withPeriod(
  before: DateFilterValue,
  mode: PeriodMode,
): DateFilterValue {
  if (mode === "exact") {
    return before.date === undefined ? { mode } : { mode, date: before.date };
  }
  const unit = countedIn(mode);
  return unit ? { mode, [unit]: before[unit] ?? FIRST_COUNT[unit] } : { mode };
}

/**
 * The first condition whose number, or what its period counts, cannot be
 * read: its field's name.
 */
export function unreadValue(
  group: FilterGroup,
  columns: readonly CatalogColumn[],
): string | undefined {
  for (const node of group.conditions) {
    if (isFilterGroup(node)) {
      const inner = unreadValue(node, columns);
      if (inner !== undefined) return inner;
      continue;
    }
    // "is empty" compares with nothing: there is no value to read.
    if (node.value === undefined || awaitsValue(node)) continue;
    const { value } = node;
    if (value !== null && typeof value === "object" && "mode" in value) {
      const counted = countOf(value);
      if (counted && !takenCount(counted.unit, counted.count)) {
        return node.column;
      }
    }
    const kind = columns.find((column) => column.name === node.column)?.kind;
    if (kind !== "number") continue;
    const ends = Array.isArray(node.value) ? node.value : [node.value];
    if (ends.some((end) => end !== "" && filterNumber(end) === undefined)) {
      return node.column;
    }
  }
  return undefined;
}

/**
 * The filter that is applied: without the conditions left blank, nor the
 * groups they leave empty, which would count as filters and keep every
 * row. Null when nothing is left.
 */
export function appliedFilter(group: FilterGroup): FilterGroup | null {
  const conditions = group.conditions.flatMap((node): (typeof node)[] => {
    if (!isFilterGroup(node)) return awaitsValue(node) ? [] : [node];
    const inner = appliedFilter(node);
    return inner ? [inner] : [];
  });
  return conditions.length > 0 ? { ...group, conditions } : null;
}

/** How many conditions filter: one still waiting for its value does not. */
export function countApplied(group: FilterGroup | undefined): number {
  if (!group) return 0;
  return group.conditions.reduce(
    (total, node) =>
      total +
      (isFilterGroup(node) ? countApplied(node) : awaitsValue(node) ? 0 : 1),
    0,
  );
}

/**
 * The choices of the field a lookup brings, found through its link among
 * the tables its reader sees; none where the field has no choices, or is
 * not theirs to see.
 */
export function lookedUpOptions(
  column: CatalogColumn,
  tables: ReadonlyArray<{ id: string; columns: readonly CatalogColumn[] }>,
): readonly string[] {
  let at = column;
  let beside =
    tables.find((table) => table.columns.some((item) => item.id === column.id))
      ?.columns ?? [];
  // As deep as a lookup of a lookup may go.
  for (let depth = 0; depth <= 5; depth += 1) {
    const { computed } = at;
    if (!computed) return at.options ?? [];
    const through = beside.find((item) => item.name === computed.relation);
    const table = tables.find(
      (item) => item.id === through?.relation?.targetTableId,
    );
    const target = table?.columns.find((item) => item.name === computed.target);
    if (!table || !target) return [];
    at = target;
    beside = table.columns;
  }
  return [];
}

/** The values typed one a line, blank lines left out. */
export function typedLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** The operators that compare with one of a field's choices, or several. */
const CHOOSING: ReadonlySet<FilterOperator> = new Set([
  "is",
  "is_not",
  "is_any_of",
  "is_none_of",
]);

/**
 * The value a condition keeps when its operator changes: what was typed or
 * chosen, wherever the new operator takes the same kind of value. Undefined
 * where it takes another: the condition starts again.
 */
export function carriedValue(
  column: CatalogColumn,
  condition: FilterCondition,
  op: FilterOperator,
  /** What the new operator starts with. */
  fresh: FilterValue | undefined,
): FilterValue | undefined {
  const { value } = condition;
  if (value === undefined || value === null || fresh === undefined) {
    return undefined;
  }
  // The reader's attribute goes with few operators, which say so themselves.
  if (attributeOf(value) !== undefined) return undefined;
  if (typeof fresh === "boolean") {
    return typeof value === "boolean" ? value : undefined;
  }
  if (typeof fresh === "object" && !Array.isArray(fresh)) {
    if (typeof value !== "object" || Array.isArray(value)) return undefined;
    if (!("mode" in value)) return undefined;
    const kind = column.kind === "datetime" ? "datetime" : "date";
    return periodsOf(kind, op).includes(value.mode) ? value : undefined;
  }
  if (op === "is_between" || condition.op === "is_between") {
    return op === condition.op ? value : undefined;
  }
  // A text typed for "contains" is none of a field's choices.
  const chosen = column.fieldType === "single_select" || namesStates(column);
  if (chosen && CHOOSING.has(op) !== CHOOSING.has(condition.op)) {
    return undefined;
  }
  if (Array.isArray(fresh)) {
    if (Array.isArray(value)) return value;
    return typeof value === "string" && value !== "" ? [value] : undefined;
  }
  // People are chosen from a list, for one as for several.
  if (column.kind === "user") return value;
  if (Array.isArray(value)) return value.length === 1 ? value[0] : undefined;
  return typeof value === "string" || typeof value === "number"
    ? value
    : undefined;
}

/** A value as text, whatever order its keys were written in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort((a, b) => a.localeCompare(b));
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Whether two filters say the same, however each was read or built: the
 * one a page applied and the one its view gives back once it is stored.
 */
export function sameFilter(
  a: FilterGroup | undefined,
  b: FilterGroup | undefined,
): boolean {
  return a === b || canonical(a ?? null) === canonical(b ?? null);
}

const NO_CONDITION: FilterGroup = { conjunction: "and", conditions: [] };

/**
 * The filter being written once its view's is read again: kept while the
 * saved filter says the same, the saved one when it says something else.
 */
export function draftAfter(
  draft: FilterGroup,
  before: FilterGroup | undefined,
  saved: FilterGroup | undefined,
): FilterGroup {
  return sameFilter(before, saved) ? draft : (saved ?? NO_CONDITION);
}
