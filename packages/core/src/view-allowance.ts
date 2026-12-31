import type { Binding } from "./rbac";
import { isFilterGroup, type FilterGroup } from "./filter";

/**
 * What one shared view shows: its filter (null when it shows no row: one
 * that cannot be read, a form) and the fields it hides.
 */
export type ViewReach = {
  filter: FilterGroup | null | undefined;
  hiddenFields: readonly string[];
};

/**
 * The filter of a view as a rule: none once no condition is left in it,
 * as a page saves a filter emptied, where a rule without a condition
 * would keep no row. A condition still waiting for its value stays, and
 * keeps none (ADR 0215): left out, as the view's own page leaves it, the
 * view would open whole while someone types.
 */
export function ruleOfView(
  filter: FilterGroup | undefined,
): FilterGroup | undefined {
  if (!filter) return undefined;
  const conditions = filter.conditions.flatMap((node) => {
    const kept = isFilterGroup(node) ? ruleOfView(node) : node;
    return kept ? [kept] : [];
  });
  return conditions.length > 0 ? { ...filter, conditions } : undefined;
}

/** A filter no row passes. */
const NO_ROW: FilterGroup = { conjunction: "or", conditions: [] };

/**
 * An attribution limited to some shared views, as the rules read it: one
 * attribution per view, each reaching the rows its view shows among its
 * own and hiding the fields its view hides (ADR 0211). Rules add, so the
 * reader reaches a row through any view that shows it, and a field on the
 * rows of a view that shows it. A view whose filter cannot be read, or a
 * list with no view left, reaches no row. Without a list, unchanged.
 */
export function throughViews(
  binding: Binding,
  views: readonly ViewReach[],
): Binding[] {
  if (binding.views == null) return [binding];
  if (views.length === 0) return [{ ...binding, rows: NO_ROW }];
  return views.map((view) => {
    const filter = view.filter === null ? NO_ROW : view.filter;
    const rows =
      binding.rows && filter
        ? { conjunction: "and" as const, conditions: [binding.rows, filter] }
        : (binding.rows ?? filter ?? null);
    const hides = [
      ...new Set([...(binding.hides ?? []), ...view.hiddenFields]),
    ];
    return {
      ...binding,
      rows,
      ...(hides.length > 0 ? { hides } : {}),
    };
  });
}
