import {
  awaitsValue,
  isFilterGroup,
  type FilterCondition,
  type FilterGroup,
} from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";
import {
  countApplied,
  countOf,
  namesPeople,
  namesStates,
} from "./filter-values";

/**
 * What the bar under the toolbar shows of a view's filter: one chip per
 * condition at the top of the tree, one per group below it, and the word
 * that joins them. A nested group stays whole, so an OR never reads as an
 * AND. A condition still waiting for its value filters nothing, and has no
 * chip.
 */
type FilterChip =
  | { kind: "condition"; index: number; condition: FilterCondition }
  | { kind: "group"; index: number; count: number };

export function filterChips(group: FilterGroup | undefined | null): {
  conjunction: FilterGroup["conjunction"];
  chips: FilterChip[];
} {
  if (!group) return { conjunction: "and", chips: [] };
  return {
    conjunction: group.conjunction,
    chips: group.conditions.flatMap((node, index): FilterChip[] => {
      if (isFilterGroup(node)) {
        const count = countApplied(node);
        return count > 0 ? [{ kind: "group", index, count }] : [];
      }
      return awaitsValue(node)
        ? []
        : [{ kind: "condition", index, condition: node }];
    }),
  };
}

/** The filter without the top-level node at `index`; null once empty. */
export function withoutChip(
  group: FilterGroup | undefined | null,
  index: number,
): FilterGroup | null {
  if (!group) return null;
  const conditions = group.conditions.filter((_, at) => at !== index);
  return conditions.length > 0
    ? { conjunction: group.conjunction, conditions }
    : null;
}

/** Words the chip's value is said with, in the reader's language. */
export type ChipWords = {
  me: string;
  checked: string;
  unchecked: string;
  /** A date period by its mode and its operator, `N` standing for its days. */
  period: (mode: string, op: FilterCondition["op"]) => string;
  /** A person's name by id, or undefined when unknown. */
  person: (id: string) => string | undefined;
  /** A state by its key, among those of the field that holds it. */
  state: (key: string, of: CatalogColumn["states"]) => string;
};

/**
 * A condition's value as a person reads it: names, periods, not ids. A text
 * or a choice called "me" is that word, and not the reader.
 */
export function chipValueText(
  { op, value }: Pick<FilterCondition, "op" | "value">,
  column:
    | (Pick<CatalogColumn, "kind" | "fieldType" | "holds"> & {
        states?: CatalogColumn["states"];
      })
    | undefined,
  words: ChipWords,
): string {
  const named = (item: string) => {
    if (column && namesStates(column)) {
      return words.state(item, column.states ?? null);
    }
    if (!column || !namesPeople(column)) return item;
    return item === "me" ? words.me : (words.person(item) ?? item);
  };
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "boolean")
    return value ? words.checked : words.unchecked;
  if (Array.isArray(value)) {
    return value.map(named).join(", ");
  }
  if (typeof value === "object") {
    // Only a rule names one (ADR 0142), and a rule is no chip.
    if ("attribute" in value) return value.attribute;
    if (value.mode === "exact") return value.date ?? "";
    const count = countOf(value)?.count ?? 0;
    return words.period(value.mode, op).replace("N", String(count));
  }
  return named(String(value));
}
