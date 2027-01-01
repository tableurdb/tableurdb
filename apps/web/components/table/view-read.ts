import {
  assertCellValue,
  ceilingOf,
  filterColumnNames,
  type FilterGroup,
  groupsRows,
  laneField,
  type PageSettings,
  type RowsBehind,
  type RowsKept,
  type ShownDays,
  stackField,
  type ViewConfigPatch,
} from "@tableurdb/core";
import type { CatalogColumn, ViewConfig } from "../../lib/types";
import { isEditableColumn } from "../grid/grid-clipboard";
import type { RowsLayout, RowsQuery, Standing } from "../grid/use-rows";
import { writtenDate } from "./field-roles";
import { fieldsWithin } from "./fields-across";
import { dayToAdd, dayValue, todayOf } from "../views/view-days";
import type { CellValue } from "./table-context";

/**
 * Whether a view that draws one page of rows may lack some of those it
 * asked for: more rows than a page holds, or a total that is an estimate.
 * A calendar's days then count their rows in the database; otherwise the
 * page holds them all, and a day counts what it has.
 */
export function pastOnePage(total: number, estimated: boolean): boolean {
  return estimated || total > ceilingOf("display.calendar_rows");
}

/**
 * Whether the page holds its own choice of rows (a filter, an order,
 * groups, its filter set aside): not stored yet, or a person's own on a
 * view they may not change. Its reads, prints and files then say it.
 */
export function keepsOwnRows(local: ViewConfigPatch): boolean {
  return (
    local.filter !== undefined ||
    local.sort !== undefined ||
    local.groupBy !== undefined ||
    local.filtersDisabled !== undefined
  );
}

/**
 * What a print or a file of the page holds: the fields and figures it
 * shows, and the rows it chooses when it holds its own choice of them,
 * as its reads say them (`rowsQuery`), and its format rules when they are
 * its own. Only a grid totals its rows in a footer.
 */
export function shownSettings(
  config: ViewConfig,
  local: ViewConfigPatch,
  viewType: string,
): PageSettings {
  return {
    layout: {
      fieldOrder: config.fieldOrder,
      hiddenFields: config.hiddenFields,
      aggregations: viewType === "grid" ? config.aggregations : undefined,
    },
    ...(keepsOwnRows(local)
      ? {
          rows: {
            filter: config.filter,
            filtersDisabled: config.filtersDisabled,
            sort: config.sort,
            groupBy: groupsRows(viewType) ? config.groupBy : undefined,
          },
        }
      : {}),
    ...(local.format === undefined ? {} : { paint: { format: config.format } }),
  };
}

/**
 * What a read of a view's rows asks the server. Settings kept locally
 * (not stored yet, or a person's own on a view they may not change) go
 * with the read, and the view's stored filter is set aside: the server
 * ANDs a filter it is given with the view's own. `scope` is what the kind
 * of view adds: the weeks a calendar shows, the rows a map can place.
 */
export function rowsQuery(input: {
  viewId: string | undefined;
  search: string;
  config: ViewConfig;
  local: ViewConfigPatch;
  scope: FilterGroup | undefined;
  /** The rows the table is opened on alone, a link's or a figure's. */
  only?: RowsKept | undefined;
}): RowsQuery {
  const { config, local, scope } = input;
  const kept = keepsOwnRows(local);
  const own = config.filtersDisabled ? undefined : config.filter;
  const filter = kept
    ? own && scope
      ? { conjunction: "and" as const, conditions: [own, scope] }
      : (own ?? scope)
    : scope;
  return {
    viewId: input.viewId,
    search: input.search || undefined,
    ...(kept
      ? {
          ignoreViewFilter: true,
          sort: config.sort,
          groupBy: config.groupBy,
        }
      : {}),
    ...(filter ? { filter } : {}),
    ...input.only,
  };
}

/**
 * The fields a kanban reads its cards by, the outermost first: that of its
 * lanes, where it has some (`laneField`), then that of its stacks
 * (`stackField`). None for another kind of view.
 */
export function kanbanFields(
  viewType: string,
  config: ViewConfig,
  columns: readonly CatalogColumn[],
): string[] {
  const stack = viewType === "kanban" ? stackField(config, columns) : undefined;
  if (!stack) return [];
  const lane = laneField(config, columns);
  return lane ? [lane.name, stack.name] : [stack.name];
}

/**
 * How a view reads its rows: a grid, a gallery and a timeline page after
 * page, with where each group starts once they group; a kanban stack by
 * stack; any other view in one page.
 */
export function rowsLayout(input: {
  viewType: string;
  /** Whether its settings name a field to group by. */
  grouped: boolean;
  stacked: boolean;
}): RowsLayout {
  if (input.grouped && groupsRows(input.viewType)) return "grouped";
  if (input.stacked) return "stacks";
  return ["grid", "gallery", "timeline"].includes(input.viewType)
    ? "pages"
    : "onePage";
}

/**
 * Whether a row changed goes at once where its values now place it, and out
 * of a view that leaves it out: where rows are drawn as cards, and under the
 * headers of a timeline. The lines of a grid, where one goes on typing, and
 * those of a list stay where they are until the view is read anew.
 */
function rowsFollow(input: {
  viewType: string;
  layout: RowsLayout;
  /** A screen that draws a grid's rows as cards. */
  narrow: boolean;
}): boolean {
  if (input.viewType === "grid") return input.narrow;
  return (
    input.viewType === "gallery" ||
    input.layout === "grouped" ||
    input.layout === "stacks"
  );
}

/**
 * What a change of a row may move in a view, and what is then read again
 * (`Standing`): a calendar's dates and a map's places, what a grid's groups
 * are made by and its filter asks, and the order too where rows follow their
 * change (`rowsFollow`). What other rows say of the one changed is read again
 * everywhere: with the rest where they follow, each in its place elsewhere.
 */
export function standingOf(input: {
  viewType: string;
  layout: RowsLayout;
  narrow: boolean;
  config: Pick<ViewConfig, "filter" | "filtersDisabled" | "groupBy" | "sort">;
  scope: FilterGroup | undefined;
  /** What a kanban groups its rows by. */
  stackedBy: readonly { column: string }[];
  /** The fields its other rows are worked out from (`fieldsAcross`). */
  across: readonly string[];
  /** The fields of the table, which say what a formula is made of. */
  columns: Parameters<typeof fieldsWithin>[0];
  /** Kept to those a search finds, or to those of a link or a figure. */
  among: boolean;
}): Standing {
  const { config, scope, layout } = input;
  const across = fieldsWithin(input.columns, input.across);
  const placed = scope ? filterColumnNames(scope) : [];
  const how = rowsFollow(input)
    ? "goes"
    : scope
      ? "placed"
      : layout === "grouped"
        ? "counted"
        : "stays";
  if (how === "stays") return { by: [], how, across };
  if (how === "placed") {
    return { by: fieldsWithin(input.columns, placed), how, across };
  }
  const told = how === "goes" ? {} : { across };
  if (input.among) return { by: "any", how, ...told };
  const { filter, filtersDisabled, groupBy, sort } = config;
  const grouped = layout === "grouped" ? (groupBy ?? []) : input.stackedBy;
  const named = [
    ...placed,
    ...(filter && !filtersDisabled ? filterColumnNames(filter) : []),
    ...grouped.map(({ column }) => column),
    ...(how === "goes"
      ? [...(sort ?? []).map(({ column }) => column), ...across]
      : []),
  ];
  return { by: fieldsWithin(input.columns, named), how, ...told };
}

/** The people of the base, by whom a field of people is written. */
export type Members = ReadonlyArray<{ readonly id: string }>;

/**
 * Whether a field takes a value as a cell: what the server asks of a row. It
 * gives none to a person who has left the base.
 */
export function takes(
  column: CatalogColumn,
  value: CellValue,
  members: Members,
): boolean {
  try {
    assertCellValue(column, value);
    return (
      column.kind !== "users" ||
      !Array.isArray(value) ||
      value.every((id) => members.some((person) => person.id === id))
    );
  } catch {
    // A filter holds what a cell may not: half an address, "me". So does an
    // old row: an option its list has lost.
    return false;
  }
}

/**
 * Values a new row takes so it stays visible in a filtered view. A
 * condition with nothing typed yet asks nothing, as a read leaves it out;
 * and a value its field would refuse is left out too: the row is made
 * without it, where it was refused whole.
 */
export function prefillFromFilter(
  filter: FilterGroup | undefined,
  columns: readonly CatalogColumn[],
  members: Members,
): Record<string, CellValue> {
  if (!filter || filter.conjunction !== "and") return {};
  const values: Record<string, CellValue> = {};
  for (const node of filter.conditions) {
    if ("conjunction" in node) {
      Object.assign(values, prefillFromFilter(node, columns, members));
      continue;
    }
    const column = columns.find((item) => item.name === node.column);
    if (!column || !isEditableColumn(column)) continue;
    // Said, or the field takes its default and the row is not of the view.
    if (node.op === "is_empty" && !column.required) values[column.name] = null;
    const listed = Array.isArray(node.value) ? node.value : [];
    // A list of one value asks for it, as "is" does.
    const alone = listed.length === 1 ? listed : [];
    const asked = node.op === "is_any_of" ? alone[0] : node.value;
    if (
      (node.op === "is" || node.op === "is_any_of") &&
      (typeof asked === "string" ||
        typeof asked === "number" ||
        typeof asked === "boolean") &&
      asked !== "" &&
      takes(column, asked, members)
    ) {
      values[column.name] = asked;
    }
    if (node.op === "has_any_of") {
      // The first of them the list still has. Of several people, none is
      // given the row for the others.
      const kept = (column.fieldType === "multi_select" ? listed : alone).find(
        (item) => takes(column, [item], members),
      );
      if (kept !== undefined) values[column.name] = [kept];
    }
  }
  return values;
}

/**
 * What a row added among those of a figure takes so that it is one of them:
 * what the dashboard's filters ask, and the value its group is made of. A
 * week, a month or a bin names no value of its own, and gives none.
 */
export function prefillFromFigure(
  behind: RowsBehind | undefined,
  columns: readonly CatalogColumn[],
  members: Members,
): Record<string, CellValue> {
  if (!behind) return {};
  const values = prefillFromFilter(behind.filter, columns, members);
  for (const { column: name, span, keys } of behind.groups ?? []) {
    const column = columns.find((item) => item.name === name);
    // The step a funnel is read from is the first of those it keeps.
    const key = keys[0];
    if (!column || !isEditableColumn(column) || span || key == null) continue;
    const value = column.kind === "boolean" ? key === "true" : key;
    // Not a day in a field that keeps a time, which has no such value.
    if (value !== "" && takes(column, value, members)) values[name] = value;
  }
  return values;
}

/**
 * What a row added from a view's bar takes so that the view shows it: a
 * calendar and a timeline place rows by a date, and a row without one is
 * in neither. A day the person has chosen when the days shown hold it,
 * otherwise today when they do, their first day otherwise, and never one of
 * a weekend the view leaves out. Nothing when the view shows no days, or when the date it places rows by cannot be
 * written (a formula, a field the reader may only read).
 */
export function prefillForDays(
  field: CatalogColumn | undefined,
  shown: ShownDays | undefined,
  today: Date,
  preferred?: string | null,
  weekends = true,
): Record<string, CellValue> {
  if (!field || !shown || !isEditableColumn(field)) return {};
  const kept = writtenDate(field);
  if (!kept) return {};
  return {
    [field.name]: dayValue(
      dayToAdd(shown, todayOf(kept, today), preferred, weekends),
      kept,
      null,
    ),
  };
}
