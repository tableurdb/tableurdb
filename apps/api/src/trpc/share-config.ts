import {
  cellText,
  columnNameSchema,
  canStackBy,
  endField,
  filterKeepsOut,
  groupsRows,
  isFilterGroup,
  isFormSection,
  isLinkArray,
  laneField,
  linksOneRow,
  MAX_GROUPS,
  MAX_LINKS_WRITTEN,
  REMOVED_FIELD,
  rowIdSchema,
  stackField,
  startField,
  type FilterCondition,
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

/** A field a link's board is laid out by, and whether it links to one row. */
type LaidOutBy = { column: string; byLinkedRow: boolean };

/**
 * What a link's board is drawn from: the field it stacks its cards by,
 * whether that field links each row to one of another table, whether its
 * view leaves out the stacks that hold no row, and the field of its lanes.
 */
export type LinkKanban = {
  stack: string;
  byLinkedRow: boolean;
  hideEmpty: boolean;
  lane: LaidOutBy | null;
};

/** What holds several things at once, or a yes or no, lays out no link's rows. */
const NO_LINK_STACK: ReadonlySet<string> = new Set([
  "options",
  "array",
  "boolean",
]);

/** A field as its maker's board reads it, to stack its cards by. */
type StackColumn = {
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
};

/**
 * How a field of its maker's board lays out a link's: not at all where the
 * link does not show it, as the board would say what it keeps; nor by the
 * rows' state, the steps of a circuit, which a link does not tell; nor by
 * people: a link names no one.
 */
function laidOutBy(
  column: StackColumn | undefined,
  fields: readonly string[],
): LaidOutBy | null {
  if (!column || !fields.includes(column.name)) return null;
  const byLinkedRow = linksOneRow(column);
  if (
    column.fieldType === "row_state" ||
    column.holds ||
    NO_LINK_STACK.has(column.kind ?? "") ||
    (column.relation && !byLinkedRow)
  ) {
    return null;
  }
  return { column: column.name, byLinkedRow };
}

/**
 * The fields a link's kanban puts its cards in stacks and in lanes by: those
 * its maker's board does, among `columns`, the table's fields as its maker
 * reads them. No stacks leave no board (`laidOutBy`); no lanes leave one
 * without.
 */
export function linkKanban(
  viewType: string,
  config: Pick<ViewConfig, "stackColumn" | "laneColumn" | "hideEmptyStacks">,
  columns: readonly StackColumn[],
  fields: readonly string[],
): LinkKanban | null {
  if (viewType !== "kanban") return null;
  const stack = laidOutBy(stackField(config, columns), fields);
  return (
    stack && {
      stack: stack.column,
      byLinkedRow: stack.byLinkedRow,
      hideEmpty: config.hideEmptyStacks === true,
      lane: laidOutBy(laneField(config, columns), fields),
    }
  );
}

/**
 * The fields a kanban's link shows, those its maker's board stacks by and
 * makes its lanes of without the options, or the states, that the view's filter
 * keeps every row out of. No row of the link holds one, and neither its column
 * nor its lane is on the board: it may be one its maker hid, whose name is then
 * not to be told.
 */
export function boardColumns<
  Shown extends {
    name: string;
    config: { options?: { name: string }[] | undefined };
    options: string[] | null;
    states: readonly { key: string }[] | null;
  },
>(
  viewType: string,
  config: Pick<
    ViewConfig,
    "stackColumn" | "laneColumn" | "filter" | "filtersDisabled"
  >,
  columns: readonly StackColumn[],
  shown: readonly Shown[],
): Shown[] {
  const { filter, filtersDisabled } = config;
  if (viewType !== "kanban" || !filter || filtersDisabled) return [...shown];
  const by = new Set(
    [stackField(config, columns), laneField(config, columns)].flatMap(
      // Of several options in one field, a row kept for one holds others.
      (column) => (column && canStackBy(column) ? [column.name] : []),
    ),
  );
  const read = {
    kinds: new Map([...by].map((name) => [name, "text" as const])),
    timeZone: "UTC",
    weekStart: undefined,
  };
  return shown.map((column) => {
    if (!by.has(column.name)) return column;
    const held = (value: string) =>
      !filterKeepsOut(filter, column.name, value, read);
    return {
      ...column,
      config: column.config.options
        ? {
            ...column.config,
            options: column.config.options.filter(({ name }) => held(name)),
          }
        : column.config,
      options: column.options?.filter(held) ?? null,
      states: column.states?.filter(({ key }) => held(key)) ?? null,
    };
  });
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

/** A stack or a lane of a link's board: what `placeRows` reads it by, its name. */
type LinkStack = { value: string; label: string; count: number };

/** How many rows a stack holds in a lane, each by its value. */
type LinkPlace = { lane: string; stack: string; count: number };

/**
 * Groups as a read counts them: of one level, or of two where a board has
 * lanes, each lane before its stacks.
 */
type Counted = readonly {
  keys: readonly unknown[];
  depth: number;
  count: number;
}[];

/** What tells a stack or a lane from the others, and what names it. */
function placeOf(key: unknown): { value: string; label: string } {
  const label = cellText(key);
  return { value: isLinkArray(key) ? (key[0]?.id ?? "") : label, label };
}

/** How many rows hold each value, by the groups' key at `level`. */
function countedBy(groups: Counted, level: number): LinkStack[] {
  const stacks = new Map<string, LinkStack>();
  for (const { keys, count } of groups) {
    const { value, label } = placeOf(keys[level]);
    const held = stacks.get(value)?.count ?? 0;
    stacks.set(value, { value, label, count: held + count });
  }
  return [...stacks.values()];
}

/**
 * A link's board counted: how many rows each stack holds, by its field's
 * value, or by the row they are all linked to. The rows whose field holds
 * nothing, however it is kept empty, are one stack, the one `placeRows` reads
 * for the empty value. In lanes, each lane is counted too, and each stack in
 * it. A read tells so many groups and no more (`most`), lane after lane: the
 * one it stopped in is left out, unless it is the only one, and `untold` says
 * that lanes are missing.
 */
export function boardCounts(
  groups: Counted,
  laned: boolean,
  most = MAX_GROUPS,
): {
  stacks: LinkStack[];
  lanes: LinkStack[];
  places: LinkPlace[];
  untold: boolean;
} {
  if (!laned) {
    const stacks = countedBy(groups, 0);
    return { stacks, lanes: [], places: [], untold: false };
  }
  const untold = groups.length >= most;
  const stopped = groups.map(({ depth }) => depth).lastIndexOf(1);
  const told = untold && stopped > 0 ? groups.slice(0, stopped) : groups;
  const inLanes = told.filter(({ depth }) => depth === 2);
  const places = new Map<string, LinkPlace>();
  for (const { keys, count } of inLanes) {
    const lane = placeOf(keys[0]).value;
    const stack = placeOf(keys[1]).value;
    const id = JSON.stringify([lane, stack]);
    const held = places.get(id)?.count ?? 0;
    places.set(id, { lane, stack, count: held + count });
  }
  return {
    stacks: countedBy(inLanes, 1),
    lanes: countedBy(
      told.filter(({ depth }) => depth === 1),
      0,
    ),
    places: [...places.values()],
    untold,
  };
}

/** The rows a field lays out at `value`; at the empty one, those without. */
function rowsAt(
  { column, byLinkedRow }: LaidOutBy,
  value: string,
): FilterCondition {
  if (value === "") return { column, op: "is_empty" };
  return byLinkedRow
    ? { column, op: "has_any_of", value: [value] }
    : { column, op: "is", value };
}

/**
 * The rows of one stack of a link's board, in one lane where it has some,
 * filtered in the database: those whose stack field holds `stack`, or is
 * linked to that row, or holds nothing when it is empty; and so their lane's.
 * A value no longer among the field's options still names the rows that hold
 * it.
 */
export function placeRows(
  kanban: Pick<LinkKanban, "stack" | "byLinkedRow" | "lane">,
  { stack, lane }: { stack: string; lane?: string | undefined },
): FilterGroup {
  return {
    conjunction: "and",
    conditions: [
      rowsAt({ column: kanban.stack, byLinkedRow: kanban.byLinkedRow }, stack),
      ...(kanban.lane && lane !== undefined ? [rowsAt(kanban.lane, lane)] : []),
    ],
  };
}
