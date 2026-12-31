import {
  cellText,
  columnNameSchema,
  endField,
  filterKeepsOut,
  groupsRows,
  isFilterGroup,
  isFormSection,
  isLinkArray,
  linksOneRow,
  MAX_LINKS_WRITTEN,
  REMOVED_FIELD,
  rowIdSchema,
  stackField,
  startField,
  type FilterGroup,
  type ViewConfig,
} from "@tableurdb/core";
import { z } from "zod";

/** What a form is asked of the rows one of its fields offers. */
export const ROWS_OFFERED = {
  column: columnNameSchema,
  search: z.string().trim().max(200).optional(),
  ids: z.array(rowIdSchema).min(1).max(MAX_LINKS_WRITTEN).optional(),
};

/** Display settings a link needs: filter values and internals stay private. */
const DISPLAY_KEYS = [
  "fieldOrder",
  "columnWidths",
  "rowHeight",
  "stackColumn",
  "coverColumn",
  "coverFit",
  "titleColumn",
  "cardFields",
  "startColumn",
  "endColumn",
  "dependencyColumn",
  "timelineScale",
  "calendarScale",
  "hideWeekends",
  "form",
] as const;

const ONE_FIELD_KEYS = [
  "stackColumn",
  "coverColumn",
  "titleColumn",
  "startColumn",
  "endColumn",
  "dependencyColumn",
] as const;

type Form = NonNullable<ViewConfig["form"]>;

/**
 * A form as a link gives it. A field it does not show keeps its place, as
 * a condition counts only on fields placed before it, under a name that
 * says nothing, and a condition on it keeps neither its test nor its
 * value: the browser knows no such field and leaves the condition out. A
 * condition on a field deleted for good keeps its mark, without its test
 * or value: the browser hides its field, as the server does.
 */
function publicForm(form: Form, shown: ReadonlySet<string>): Form {
  // The server says the ending the answers meet, once they are given: the
  // others, and what each depends on, are not told. Nor is how many answers
  // it takes, whose page says when it has them.
  const { endings: _endings, maxAnswers: _places, ...told } = form;
  if (!form.fields) return told;
  const masks = new Map<string, string>();
  const nameOf = (column: string): string => {
    if (shown.has(column)) return column;
    const mask = masks.get(column) ?? `hidden_${String(masks.size + 1)}`;
    masks.set(column, mask);
    return mask;
  };
  const masked = (group: FilterGroup): FilterGroup => ({
    ...group,
    conditions: group.conditions.map((node) =>
      isFilterGroup(node)
        ? masked(node)
        : shown.has(node.column)
          ? node
          : {
              column:
                node.column === REMOVED_FIELD
                  ? REMOVED_FIELD
                  : nameOf(node.column),
              op: "is_not_empty" as const,
            },
    ),
  });
  return {
    ...told,
    fields: form.fields.map((field) =>
      isFormSection(field) || shown.has(field.column)
        ? {
            ...field,
            ...(field.showIf ? { showIf: masked(field.showIf) } : {}),
          }
        : { column: nameOf(field.column), hidden: true },
    ),
  };
}

/**
 * A view's settings as a link gives them to anyone who opens it: they name
 * the fields it shows, and no other, since a field's name can say what its
 * values are.
 */
export function publicConfig(
  config: ViewConfig,
  fields: readonly string[],
): Partial<ViewConfig> {
  const shown = new Set(fields);
  const display: Partial<ViewConfig> = Object.fromEntries(
    DISPLAY_KEYS.flatMap((key) =>
      config[key] === undefined ? [] : [[key, config[key]]],
    ),
  );
  for (const key of ONE_FIELD_KEYS) {
    const name = display[key];
    if (name !== undefined && !shown.has(name)) {
      Reflect.deleteProperty(display, key);
    }
  }
  if (display.fieldOrder) {
    display.fieldOrder = display.fieldOrder.filter((name) => shown.has(name));
  }
  if (display.cardFields) {
    display.cardFields = display.cardFields.filter((name) => shown.has(name));
  }
  if (display.columnWidths) {
    display.columnWidths = Object.fromEntries(
      Object.entries(display.columnWidths).filter(([name]) => shown.has(name)),
    );
  }
  if (display.form) display.form = publicForm(display.form, shown);
  return display;
}

/**
 * What a link's calendar or timeline is drawn from: the fields it places its
 * rows by, and whether its view orders them, a day then keeping that order.
 */
export type LinkDates = { start: string; end?: string; ordered: boolean };

/**
 * The dates a link's calendar or timeline places its rows by: those its
 * maker's view does, among `columns`, the table's fields as its maker reads
 * them, while the link shows them. A start the link does not show leaves
 * neither: the rows a month holds would say what that field keeps. An end it
 * does not show leaves each row on the day it starts.
 */
export function linkDates(
  viewType: string,
  config: Pick<ViewConfig, "startColumn" | "endColumn" | "sort">,
  columns: readonly { name: string; kind: string; controlPlane?: boolean }[],
  fields: readonly string[],
): LinkDates | null {
  if (viewType !== "calendar" && viewType !== "timeline") return null;
  const start = startField(config, columns);
  if (!start || !fields.includes(start.name)) return null;
  const end = endField(config, columns);
  const ordered = (config.sort?.length ?? 0) > 0;
  return end && end.name !== start.name && fields.includes(end.name)
    ? { start: start.name, end: end.name, ordered }
    : { start: start.name, ordered };
}

/**
 * What a link's board is drawn from: the field it stacks its cards by,
 * whether that field links each row to one of another table, whether its view
 * leaves out the stacks that hold no row, and those its filter keeps empty,
 * by what their rows would hold ("" for nothing), which it never draws.
 */
export type LinkKanban = {
  stack: string;
  byLinkedRow: boolean;
  hideEmpty: boolean;
  closed: string[];
};

/** What holds several things at once, or a yes or no, stacks no link's rows. */
const NO_LINK_STACK: ReadonlySet<string> = new Set([
  "options",
  "array",
  "boolean",
]);

/** What the rows of a board's stacks hold that its view's filter keeps out. */
function stacksClosed(
  { filter, filtersDisabled }: Pick<ViewConfig, "filter" | "filtersDisabled">,
  stack: {
    name: string;
    config?: { options?: { name: string }[] | undefined };
  },
): string[] {
  if (!filter || filtersDisabled) return [];
  const read = {
    kinds: new Map([[stack.name, "text" as const]]),
    timeZone: "UTC",
    weekStart: undefined,
  };
  return ["", ...(stack.config?.options ?? []).map(({ name }) => name)].filter(
    (held) => filterKeepsOut(filter, stack.name, held || null, read),
  );
}

/**
 * The field a link's kanban stacks its cards by: the one its maker's board
 * does, among `columns`, the table's fields as its maker reads them, while
 * the link shows it. A stack field the link does not show leaves no board:
 * its columns would say what that field keeps. Nor does a board stacked by
 * the rows' state: its columns are the steps of a circuit, which a link
 * does not tell. Nor does one stacked by people: a link names no one.
 */
export function linkKanban(
  viewType: string,
  config: Pick<
    ViewConfig,
    "stackColumn" | "hideEmptyStacks" | "filter" | "filtersDisabled"
  >,
  columns: readonly {
    name: string;
    fieldType: string;
    kind?: string;
    controlPlane?: boolean;
    noCompare?: boolean;
    noGroup?: boolean;
    holds?: "people" | "files" | null;
    config?: {
      multiple?: boolean | undefined;
      options?: { name: string }[] | undefined;
    };
    relation?: { kind: string; direction: string } | null;
  }[],
  fields: readonly string[],
): LinkKanban | null {
  if (viewType !== "kanban") return null;
  const stack = stackField(config, columns);
  if (!stack || !fields.includes(stack.name)) return null;
  const byLinkedRow = linksOneRow(stack);
  if (
    stack.fieldType === "row_state" ||
    stack.holds ||
    NO_LINK_STACK.has(stack.kind ?? "") ||
    (stack.relation && !byLinkedRow)
  ) {
    return null;
  }
  return {
    stack: stack.name,
    byLinkedRow,
    hideEmpty: config.hideEmptyStacks === true,
    closed: byLinkedRow ? [] : stacksClosed(config, stack),
  };
}

/** A level of the groups a link's rows are read in, the outermost first. */
export type LinkGroup = { column: string; direction: "asc" | "desc" };

/**
 * The fields a link's rows are grouped by: those its maker's view groups by,
 * while the link shows them. A level the link does not show is left out: its
 * headers would say what the field keeps. So is one by the rows' state, whose
 * steps a link does not tell, and one by people, whom a link does not name:
 * their groups would all be called alike.
 */
export function linkGroups(
  viewType: string,
  config: Pick<ViewConfig, "groupBy">,
  columns: readonly {
    name: string;
    fieldType: string;
    noGroup?: boolean;
    controlPlane?: boolean;
    holds?: "people" | "files" | null;
  }[],
  fields: readonly string[],
): LinkGroup[] {
  if (!groupsRows(viewType)) return [];
  const taken = new Set(
    columns
      .filter(
        (column) =>
          fields.includes(column.name) &&
          column.fieldType !== "row_state" &&
          !column.noGroup &&
          !column.controlPlane &&
          !column.holds,
      )
      .map((column) => column.name),
  );
  return (config.groupBy ?? []).filter((group) => taken.has(group.column));
}

/** A stack of a link's board: what `stackRows` reads it by, and its name. */
type LinkStack = { value: string; label: string; count: number };

/**
 * A link's board counted: how many rows each stack holds, by its field's
 * value, or by the row they are all linked to. The rows whose field holds
 * nothing, however it is kept empty, are one stack, the one `stackRows` reads
 * for the empty value.
 */
export function stackCounts(
  groups: readonly { keys: readonly unknown[]; count: number }[],
): LinkStack[] {
  const stacks = new Map<string, LinkStack>();
  for (const group of groups) {
    const key = group.keys[0];
    const label = cellText(key);
    const value = isLinkArray(key) ? (key[0]?.id ?? "") : label;
    const count = (stacks.get(value)?.count ?? 0) + group.count;
    stacks.set(value, { value, label, count });
  }
  return [...stacks.values()];
}

/**
 * The rows of one stack of a link's board, filtered in the database: those
 * whose stack field holds `value`, or is linked to that row, or holds nothing
 * when it is empty. A value no longer among the field's options still names
 * the rows that hold it.
 */
export function stackRows(
  kanban: Pick<LinkKanban, "stack" | "byLinkedRow">,
  value: string,
): FilterGroup {
  return {
    conjunction: "and",
    conditions: [
      value === ""
        ? { column: kanban.stack, op: "is_empty" }
        : kanban.byLinkedRow
          ? { column: kanban.stack, op: "has_any_of", value: [value] }
          : { column: kanban.stack, op: "is", value },
    ],
  };
}
