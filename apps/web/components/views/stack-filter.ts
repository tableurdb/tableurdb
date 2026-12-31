import {
  canStackBy,
  type FilterCondition,
  type FilterGroup,
  isFilterGroup,
  linksOneRow,
  selectOptionNames,
} from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";
import type { KanbanStack } from "./kanban-stacks";

/**
 * Which columns a board shows is what its view's filter says of the field
 * they are the values of: one hidden is a value left out. The rows go with
 * their column, on the view's link and in its export as on the screen, and
 * the filter's chip says so and undoes it.
 */

type StackedBy = Pick<CatalogColumn, "name" | "kind">;

/**
 * Whether a filter can name a board's columns, each by its value. A linked
 * row is told by its key, which says nothing to who reads it, and a field
 * that has come to hold several values makes a column of them together.
 */
export function namesStacks(column: CatalogColumn): boolean {
  return canStackBy(column) && !linksOneRow(column);
}

/**
 * Whether a filter may leave out a column's value: it is refused for one
 * that its list of options has lost (`keepsOutLostOption`).
 */
export function mayBeLeftOut(
  column: Pick<CatalogColumn, "fieldType" | "config">,
  { id, value }: KanbanStack,
): boolean {
  return (
    id === "" ||
    column.fieldType !== "single_select" ||
    selectOptionNames(column.config).includes(String(value))
  );
}

/** How a filter lists the values it keeps, or leaves out, of a field. */
function listing({ kind }: StackedBy) {
  return kind === "users"
    ? ({ any: "has_any_of", none: "has_none_of" } as const)
    : ({ any: "is_any_of", none: "is_none_of" } as const);
}

/** What says which values are kept, and nothing else of the field. */
const CHOOSING: ReadonlySet<FilterCondition["op"]> = new Set([
  "is",
  "is_not",
  "is_any_of",
  "is_none_of",
  "has_any_of",
  "has_none_of",
  "is_empty",
  "is_not_empty",
]);

/** A stack's value as a condition names it: an option, a state, a person. */
function named({ value }: KanbanStack): string {
  return String(Array.isArray(value) ? value[0] : value);
}

/** The conditions a row has to meet, all of them. */
function askedOfAll(
  filter: FilterGroup | undefined,
): FilterGroup["conditions"] {
  if (!filter) return [];
  return filter.conjunction === "and" || filter.conditions.length < 2
    ? filter.conditions
    : [filter];
}

const all = (conditions: FilterGroup["conditions"]): FilterGroup => ({
  conjunction: "and",
  conditions,
});

/** The view's filter once `stack` is left out of its board. */
export function filterWithout(
  filter: FilterGroup | undefined,
  column: StackedBy,
  stack: KanbanStack,
): FilterGroup {
  const asked = askedOfAll(filter);
  if (stack.id === "") {
    return all([...asked, { column: column.name, op: "is_not_empty" }]);
  }
  const { any, none } = listing(column);
  const value = named(stack);
  const listed = (
    op: FilterCondition["op"],
    fits: (list: string[]) => boolean,
  ) =>
    asked.findIndex(
      (node) =>
        !isFilterGroup(node) &&
        node.column === column.name &&
        node.op === op &&
        Array.isArray(node.value) &&
        fits(node.value),
    );
  const relisted = (at: number, change: (list: string[]) => string[]) =>
    all(
      asked.map((node, index) =>
        index === at && !isFilterGroup(node) && Array.isArray(node.value)
          ? { ...node, value: change(node.value) }
          : node,
      ),
    );
  // Taken from the values kept, where they are listed: one of them at least
  // stays, as a list of none says nothing.
  const kept = listed(any, (list) => list.includes(value) && list.length > 1);
  if (kept >= 0) {
    return relisted(kept, (list) => list.filter((item) => item !== value));
  }
  const left = listed(none, (list) => list.length > 0);
  if (left >= 0) return relisted(left, (list) => [...list, value]);
  return all([...asked, { column: column.name, op: none, value: [value] }]);
}

/** The view's filter once `stack` is the only one of its board. */
export function filterToOnly(
  filter: FilterGroup | undefined,
  column: StackedBy,
  stack: KanbanStack,
): FilterGroup {
  const asked = askedOfAll(filter).filter(
    (node) =>
      isFilterGroup(node) ||
      node.column !== column.name ||
      !CHOOSING.has(node.op),
  );
  return all([
    ...asked,
    stack.id === ""
      ? { column: column.name, op: "is_empty" }
      : {
          column: column.name,
          op: listing(column).any,
          value: [named(stack)],
        },
  ]);
}
