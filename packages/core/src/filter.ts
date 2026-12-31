import { ceilingOf } from "./limits";
import { z } from "zod";
import { numberToDecimal, toDecimalString } from "./decimal";
import { isIsoDate } from "./iso-date";
import { readNumberText } from "./typed-text";
import type { ValueKind } from "./field-types";
import { columnNameSchema } from "./names";

const FILTER_OPERATORS = [
  "is",
  "is_not",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "is_empty",
  "is_not_empty",
  "gt",
  "gte",
  "lt",
  "lte",
  "is_any_of",
  "is_none_of",
  "has_any_of",
  "has_all_of",
  "has_none_of",
  "is_exactly",
  "is_before",
  "is_after",
  "is_on_or_before",
  "is_on_or_after",
  "is_within",
  // `[from, to]`, both ends included; a blank end leaves that side open.
  "is_between",
] as const;

export type FilterOperator = (typeof FILTER_OPERATORS)[number];

/** Single-day and calendar-period modes for is / is_before / is_after… */
export const DATE_MODES = [
  "today",
  "yesterday",
  "tomorrow",
  "days_ago",
  "days_from_now",
  "this_week",
  "last_week",
  "next_week",
  "this_month",
  "last_month",
  "next_month",
  "this_year",
  "last_year",
  "next_year",
  "exact",
] as const;

/** Rolling windows for is_within. */
export const WITHIN_MODES = [
  "past_week",
  "past_month",
  "past_year",
  "next_week",
  "next_month",
  "next_year",
  "past_days",
  "next_days",
  "this_week",
  "this_month",
  "this_year",
] as const;

/** Moments counted from now, for is_before and is_after on a date and time. */
export const CLOCK_MOMENTS = [
  "now",
  "minutes_ago",
  "minutes_from_now",
  "hours_ago",
  "hours_from_now",
] as const;

/** Windows that begin or end now, for is_within on a date and time. */
export const CLOCK_WINDOWS = [
  "past_minutes",
  "next_minutes",
  "past_hours",
  "next_hours",
] as const;

export type DateMode = (typeof DATE_MODES)[number];
export type WithinMode = (typeof WITHIN_MODES)[number];
type ClockMode =
  (typeof CLOCK_MOMENTS)[number] | (typeof CLOCK_WINDOWS)[number];
export type PeriodMode = DateMode | WithinMode | ClockMode;

const BY_THE_CLOCK: ReadonlySet<PeriodMode> = new Set([
  ...CLOCK_MOMENTS,
  ...CLOCK_WINDOWS,
]);

/** What a condition of an operator names a date by, in the order offered. */
export function periodsOf(
  kind: "date" | "datetime",
  op: FilterOperator,
): readonly PeriodMode[] {
  const clock = kind === "datetime";
  if (op === "is_within") {
    return clock ? [...WITHIN_MODES, ...CLOCK_WINDOWS] : WITHIN_MODES;
  }
  return clock && (op === "is_before" || op === "is_after")
    ? [...DATE_MODES, ...CLOCK_MOMENTS]
    : DATE_MODES;
}

type CalendarUnit = "week" | "month" | "year";

/**
 * The calendar periods a date condition names: a unit, and how many of it
 * away from the present one. A filter is read in two places, the database
 * (`query/filter-sql.ts`) and the application (`filter-eval.ts`): both
 * take a name's meaning from here.
 */
const CALENDAR_PERIODS: Partial<
  Record<PeriodMode, readonly [CalendarUnit, number]>
> = {
  this_week: ["week", 0],
  last_week: ["week", -1],
  next_week: ["week", 1],
  this_month: ["month", 0],
  last_month: ["month", -1],
  next_month: ["month", 1],
  this_year: ["year", 0],
  last_year: ["year", -1],
  next_year: ["year", 1],
};

/** The calendar period `mode` names, when it names one. */
export function calendarPeriod(
  mode: PeriodMode,
): readonly [CalendarUnit, number] | undefined {
  return CALENDAR_PERIODS[mode];
}

/** What a period counts, and which way from now the clock's go. */
const COUNTED: Partial<
  Record<PeriodMode, readonly ["days" | "hours" | "minutes", -1 | 1]>
> = {
  days_ago: ["days", -1],
  days_from_now: ["days", 1],
  past_days: ["days", -1],
  next_days: ["days", 1],
  hours_ago: ["hours", -1],
  hours_from_now: ["hours", 1],
  past_hours: ["hours", -1],
  next_hours: ["hours", 1],
  minutes_ago: ["minutes", -1],
  minutes_from_now: ["minutes", 1],
  past_minutes: ["minutes", -1],
  next_minutes: ["minutes", 1],
};

/** What `mode` counts, when it counts: the key its number is under. */
export function countedIn(
  mode: PeriodMode,
): "days" | "hours" | "minutes" | undefined {
  return COUNTED[mode]?.[0];
}

/**
 * The most a condition counts from now: a hundred years of days, four years
 * of hours, twenty-five days of minutes.
 */
export const MAX_FILTER_DAYS = ceilingOf("filter.days");

const dateFilterValueSchema = z
  .object({
    mode: z.enum([
      ...new Set([
        ...DATE_MODES,
        ...WITHIN_MODES,
        ...CLOCK_MOMENTS,
        ...CLOCK_WINDOWS,
      ]),
    ] as [PeriodMode, ...PeriodMode[]]),
    days: z.int().min(0).max(MAX_FILTER_DAYS).optional(),
    hours: z.int().min(1).max(MAX_FILTER_DAYS).optional(),
    minutes: z.int().min(1).max(MAX_FILTER_DAYS).optional(),
    date: z.string().refine(isIsoDate).optional(),
  })
  .strict();

export type DateFilterValue = z.infer<typeof dateFilterValueSchema>;

/**
 * What a condition counts from now by the clock: from one moment to
 * another, both included, or a moment alone where they are the same. Read
 * in two places, as a calendar's periods are.
 */
export type ClockSpan = { unit: "hour" | "minute"; from: number; to: number };

/**
 * The span of the clock a condition names. Undefined when it names days, and
 * when the clock cannot be read there: a field of days has no hour, and "is"
 * asks for a day.
 */
export function clockSpan(
  kind: FilterKind,
  op: FilterOperator,
  value: FilterValue | undefined,
): ClockSpan | undefined {
  if (kind !== "datetime" || !value || typeof value !== "object") return;
  if (Array.isArray(value) || !("mode" in value)) return;
  const { mode } = value;
  if (!BY_THE_CLOCK.has(mode) || !periodsOf(kind, op).includes(mode)) return;
  if (mode === "now") return { unit: "minute", from: 0, to: 0 };
  const counted = COUNTED[mode];
  if (!counted) return;
  const [unit, way] = counted;
  const count = value[unit];
  if (count === undefined) return;
  const away = way * count;
  const within = op === "is_within";
  return {
    unit: unit === "hours" ? "hour" : "minute",
    from: within ? Math.min(away, 0) : away,
    to: within ? Math.max(away, 0) : away,
  };
}

/** An attribute's key (ADR 0142): what a catalogue of the instance names. */
export const attributeKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

/**
 * A condition's value that is the reader's own (ADR 0142): their values of
 * an attribute of the instance, such as their ward.
 */
const attributeFilterValueSchema = z
  .object({ attribute: attributeKeySchema })
  .strict();

/** As many values as one condition lists, of which a row holds any or none. */
export const MAX_LISTED_VALUES = ceilingOf("filter.listed_values");

const filterValueSchema = z.union([
  z.string().max(4_000),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(200)).max(MAX_LISTED_VALUES),
  dateFilterValueSchema,
  attributeFilterValueSchema,
]);

export type FilterValue = z.infer<typeof filterValueSchema>;

/** The attribute a condition's value names, if it names one (ADR 0142). */
export function attributeOf(
  value: FilterValue | undefined,
): string | undefined {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "attribute" in value
    ? value.attribute
    : undefined;
}

/**
 * The operators a condition naming an attribute takes: those that keep
 * rows, so that a reader without a value keeps none, never every row.
 */
export const ATTRIBUTE_OPERATORS: ReadonlySet<FilterOperator> = new Set([
  "is",
  "is_any_of",
  "has_any_of",
]);

/**
 * A rule as one reader reads it (ADR 0142): each condition naming an
 * attribute becomes one over the reader's values of it, compared as the
 * same value typed in the rule would be: `is` leaves case aside, `is any
 * of` and `has any of` do not. One the reader holds no value of is left as
 * written, and keeps no row.
 */
export function resolveAttributes(
  group: FilterGroup,
  values: (key: string) => readonly string[] | undefined,
): FilterGroup {
  return {
    conjunction: group.conjunction,
    conditions: group.conditions.map((node) => {
      if ("conditions" in node) return resolveAttributes(node, values);
      const key = attributeOf(node.value);
      const held = key === undefined ? undefined : values(key);
      if (!held || held.length === 0) return node;
      const { column, op } = node;
      if (op !== "is") return { column, op, value: [...held] };
      const each = held.map((value) => ({ column, op, value }));
      return each.length === 1 && each[0]
        ? each[0]
        : { conjunction: "or" as const, conditions: each };
    }),
  };
}

/** The attributes a filter names, each once. */
export function filterAttributes(group: FilterGroup): string[] {
  const found = new Set<string>();
  const visit = (node: FilterGroup | FilterCondition) => {
    if ("conditions" in node) node.conditions.forEach(visit);
    else {
      const key = attributeOf(node.value);
      if (key !== undefined) found.add(key);
    }
  };
  visit(group);
  return [...found];
}

const filterConditionSchema = z
  .object({
    column: columnNameSchema,
    op: z.enum(FILTER_OPERATORS),
    value: filterValueSchema.optional(),
  })
  .strict();

export type FilterCondition = z.infer<typeof filterConditionSchema>;

export type FilterGroup = {
  conjunction: "and" | "or";
  conditions: Array<FilterCondition | FilterGroup>;
};

export const MAX_FILTER_DEPTH = ceilingOf("filter.depth");
export const MAX_FILTER_CONDITIONS = ceilingOf("filter.conditions");

const groupNode: z.ZodType<FilterGroup> = z.lazy(() =>
  z
    .object({
      conjunction: z.enum(["and", "or"]),
      conditions: z
        .array(z.union([filterConditionSchema, groupNode]))
        .max(MAX_FILTER_CONDITIONS),
    })
    .strict(),
);

export function isFilterGroup(
  node: FilterCondition | FilterGroup,
): node is FilterGroup {
  return "conjunction" in node;
}

/** Recursive and/or filter tree: five levels and a hundred conditions at most. */
export const filterGroupSchema: z.ZodType<FilterGroup> = groupNode.superRefine(
  (group, context) => {
    let count = 0;
    const visit = (node: FilterGroup, depth: number): void => {
      if (depth > MAX_FILTER_DEPTH) {
        context.addIssue({ code: "custom", message: "Invalid filter" });
        return;
      }
      for (const child of node.conditions) {
        if (isFilterGroup(child)) {
          visit(child, depth + 1);
        } else {
          count += 1;
        }
      }
    };
    visit(group, 1);
    if (count > MAX_FILTER_CONDITIONS) {
      context.addIssue({ code: "custom", message: "Invalid filter" });
    }
  },
);

/** A range's ends as a request or a save may send them: two texts. */
function isRange(value: FilterValue | undefined): boolean {
  if (value === undefined || value === null || value === "") return true;
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((end) => typeof end === "string")
  );
}

/**
 * A filter as a request or a save sends it: the shape of a stored one,
 * and a range (`is between`) of two ends, each a text, blank for an end
 * left open. A stored filter is read with `filterGroupSchema` alone, so
 * that nothing an earlier version kept is dropped as it is read: a range
 * it holds that is not a pair is refused where the filter applies. The
 * refusal names `invalid_filter` (`params.code`), the error a client is
 * told.
 */
export const filterInputSchema: z.ZodType<FilterGroup> =
  filterGroupSchema.superRefine((group, context) => {
    const visit = (node: FilterGroup): void => {
      for (const child of node.conditions) {
        if (isFilterGroup(child)) visit(child);
        else if (child.op === "is_between" && !isRange(child.value)) {
          context.addIssue({
            code: "custom",
            message: "A range takes two ends",
            params: { code: "invalid_filter" },
          });
        }
      }
    };
    visit(group);
  });

/** The conditions of a filter, those of its groups included. */
export function filterConditions(group: FilterGroup): FilterCondition[] {
  return group.conditions.flatMap((node) =>
    isFilterGroup(node) ? filterConditions(node) : [node],
  );
}

/** The fields a filter names, at any depth. */
export function filterColumnNames(group: FilterGroup): string[] {
  return filterConditions(group).map((condition) => condition.column);
}

/** Operators that keep out the rows holding what they name. */
const EXCLUDING: ReadonlySet<FilterOperator> = new Set([
  "is_not",
  "is_none_of",
  "has_none_of",
]);

/**
 * Whether a condition keeps out an option its field no longer has ("is not",
 * "is none of", "has none of"): renamed, its rows hold the new name, and the
 * condition keeps none of them out. The other operators keep fewer rows for a
 * name no row holds, never more. "Is not" compares without case, as it reads.
 */
export function keepsOutLostOption(
  { op, value }: FilterCondition,
  options: readonly string[] | undefined,
): boolean {
  if (!options || !EXCLUDING.has(op)) return false;
  const fold = (name: string) => (op === "is_not" ? name.toLowerCase() : name);
  const held = new Set(options.map(fold));
  const named = Array.isArray(value) ? value : [value];
  return named.some(
    (item) =>
      (typeof item === "string" || typeof item === "number") &&
      !held.has(fold(String(item))),
  );
}

/**
 * A condition's number, kept exact, or undefined for a text that is none.
 * One kept as it was typed is read where it reads one way, whatever the
 * language (`11,5`): left unread, the condition would be dropped and the
 * filter show every row. `1,234` reads two ways and is not.
 */
export function filterNumber(value: unknown): string | undefined {
  if (typeof value === "number") return numberToDecimal(value);
  if (typeof value !== "string" || value.trim() === "") return undefined;
  return toDecimalString(value) ?? readNumberText(value);
}

/**
 * Whether a condition still waits for its value, as one just added does:
 * none, an empty text or list, a range with neither end, an exact day not
 * chosen. An operator that takes no value (is empty) waits for none.
 */
export function awaitsValue(condition: FilterCondition): boolean {
  if (condition.op === "is_empty" || condition.op === "is_not_empty") {
    return false;
  }
  const { value } = condition;
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return value === "";
  if (Array.isArray(value)) return value.every((item) => item === "");
  if (typeof value === "object") {
    // The reader's attribute is a value, which they may hold or not.
    if ("attribute" in value) return false;
    if (value.mode === "exact") return !value.date;
    // Without a number, "the past hours" is no span; days count from none.
    const unit = countedIn(value.mode);
    return unit !== undefined && unit !== "days" && value[unit] === undefined;
  }
  return false;
}

/**
 * What keeps a filter from being read as it was written, where a condition
 * left out would let through rows it was set to hold back (a row rule, an
 * automation's condition): a group without a condition, or the first
 * condition still waiting for its value.
 */
export function filterGap(
  group: FilterGroup,
): { kind: "empty" } | { kind: "blank"; column: string } | null {
  if (group.conditions.length === 0) return { kind: "empty" };
  for (const node of group.conditions) {
    if (isFilterGroup(node)) {
      const gap = filterGap(node);
      if (gap) return gap;
    } else if (awaitsValue(node)) {
      return { kind: "blank", column: node.column };
    }
  }
  return null;
}

/**
 * A filter with only the conditions on fields `keep` accepts. A nested
 * group left with none goes; the group itself stays, even empty.
 */
export function filterKeeping(
  group: FilterGroup,
  keep: (column: string) => boolean,
): FilterGroup {
  const conditions: FilterGroup["conditions"] = [];
  for (const node of group.conditions) {
    if (isFilterGroup(node)) {
      const inner = filterKeeping(node, keep);
      if (inner.conditions.length > 0) conditions.push(inner);
    } else if (keep(node.column)) {
      conditions.push(node);
    }
  }
  return { ...group, conditions };
}

/** A filter whose conditions on the field `from` name `to` instead. */
export function filterRenaming(
  group: FilterGroup,
  from: string,
  to: string,
): FilterGroup {
  return {
    ...group,
    conditions: group.conditions.map((node) =>
      isFilterGroup(node)
        ? filterRenaming(node, from, to)
        : node.column === from
          ? { ...node, column: to }
          : node,
    ),
  };
}

/** The pre-tree flat filter, still accepted from stored views and old clients. */
export const legacyFilterSchema = z.object({
  column: columnNameSchema,
  op: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains"]),
  value: z.union([z.string().max(20_000), z.number(), z.boolean()]),
});

type LegacyFilter = z.infer<typeof legacyFilterSchema>;

const LEGACY_OPS: Record<LegacyFilter["op"], FilterOperator> = {
  eq: "is",
  neq: "is_not",
  gt: "gt",
  gte: "gte",
  lt: "lt",
  lte: "lte",
  contains: "contains",
};

export function legacyFiltersToGroup(
  filters: readonly LegacyFilter[],
): FilterGroup {
  return {
    conjunction: "and",
    conditions: filters.map((filter) => ({
      column: filter.column,
      op: LEGACY_OPS[filter.op],
      value: filter.value,
    })),
  };
}

/** Combines filters with AND, dropping empty ones. */
export function andFilters(
  ...groups: Array<FilterGroup | undefined>
): FilterGroup | undefined {
  const present = groups.filter(
    (group): group is FilterGroup =>
      group !== undefined && group.conditions.length > 0,
  );
  if (present.length === 0) {
    return undefined;
  }
  if (present.length === 1) {
    return present[0];
  }
  return { conjunction: "and", conditions: present };
}

export type FilterKind = ValueKind | "array";

const TEXT_OPS: FilterOperator[] = [
  "is",
  "is_not",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "is_any_of",
  "is_none_of",
  "is_empty",
  "is_not_empty",
];
const NUMBER_OPS: FilterOperator[] = [
  "is",
  "is_not",
  "gt",
  "gte",
  "lt",
  "lte",
  "is_between",
  "is_empty",
  "is_not_empty",
];
const DATE_OPS: FilterOperator[] = [
  "is",
  "is_not",
  "is_before",
  "is_after",
  "is_on_or_before",
  "is_on_or_after",
  "is_within",
  "is_between",
  "is_empty",
  "is_not_empty",
];
const SET_OPS: FilterOperator[] = [
  "has_any_of",
  "has_all_of",
  "has_none_of",
  "is_exactly",
  "is_empty",
  "is_not_empty",
];

export const OPERATORS_BY_KIND: Record<FilterKind, readonly FilterOperator[]> =
  {
    text: TEXT_OPS,
    number: NUMBER_OPS,
    boolean: ["is"],
    date: DATE_OPS,
    datetime: DATE_OPS,
    options: [...SET_OPS, "contains", "not_contains"],
    users: SET_OPS,
    user: [
      "is",
      "is_not",
      "is_any_of",
      "is_none_of",
      "is_empty",
      "is_not_empty",
    ],
    files: ["is_empty", "is_not_empty"],
    links: [
      "has_any_of",
      "has_none_of",
      "contains",
      "not_contains",
      "is_empty",
      "is_not_empty",
    ],
    array: [
      "contains",
      "not_contains",
      "has_any_of",
      "has_none_of",
      "is_empty",
      "is_not_empty",
    ],
  };

export function filterOperatorsFor(
  kind: FilterKind,
): readonly FilterOperator[] {
  return OPERATORS_BY_KIND[kind];
}
