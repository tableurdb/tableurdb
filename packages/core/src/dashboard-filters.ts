/**
 * The filters a whole dashboard shares (ADR 0253): each names a field of
 * several tables, and what its reader chooses once is read by every widget
 * of those tables. What is chosen is the reader's: it stands in the page's
 * address, and nothing of it is kept.
 */
import { z } from "zod";
import {
  type DateMode,
  type FilterCondition,
  type FilterGroup,
  type FilterKind,
  filterOperatorsFor,
  type WithinMode,
} from "./filter";
import { isIsoDate } from "./iso-date";
import { ceilingOf } from "./limits";
import { columnNameSchema, labelSchema } from "./names";
import { ownValue } from "./own-value";
import { REMOVED_FIELD } from "./view-config";

/** The filters one dashboard may have. */
export const MAX_DASHBOARD_FILTERS = ceilingOf("dashboard.filters");

/** A field a filter reads, and its table. */
const filterPlaceSchema = z
  .object({ tableId: z.uuid(), column: columnNameSchema })
  .strict();

const filterPlacesSchema = z
  .array(filterPlaceSchema)
  .min(1)
  .max(ceilingOf("snapshot.widgets"));

const dashboardFilterSchema = z
  .object({
    /** Its name in the page's address: a choice sent to someone reads it. */
    id: z.string().regex(/^[a-z0-9]{4,16}$/),
    label: labelSchema,
    /** One field a table: the rows of a table no field stands for stay whole. */
    fields: filterPlacesSchema,
  })
  .strict()
  .refine(
    ({ fields }) =>
      new Set(fields.map(({ tableId }) => tableId)).size === fields.length,
    { error: "A filter reads one field of a table" },
  );

export type DashboardFilter = z.infer<typeof dashboardFilterSchema>;

export const dashboardFiltersSchema = z
  .array(dashboardFilterSchema)
  .max(MAX_DASHBOARD_FILTERS)
  .refine(
    (filters) => new Set(filters.map(({ id }) => id)).size === filters.length,
    {
      error: "Two filters have one name",
    },
  );

/** The periods offered by name, and how a condition reads each. */
const PERIODS = {
  today: "is",
  yesterday: "is",
  tomorrow: "is",
  this_week: "is",
  last_week: "is",
  next_week: "is",
  this_month: "is",
  last_month: "is",
  next_month: "is",
  this_year: "is",
  last_year: "is",
  past_week: "is_within",
  past_month: "is_within",
  past_year: "is_within",
} as const satisfies Partial<Record<DateMode | WithinMode, "is" | "is_within">>;
export type DashboardPeriod = keyof typeof PERIODS;
export const DASHBOARD_PERIODS = Object.keys(PERIODS) as DashboardPeriod[];

const day = z.string().refine(isIsoDate);

/** The most options, people or rows one filter keeps at once. */
export const MAX_CHOSEN_VALUES = ceilingOf("dashboard.filter_values");

/** What a reader chose of a date: a period by its name, or days. */
export const periodChoiceSchema = z.union([
  z.object({ period: z.enum(DASHBOARD_PERIODS as [DashboardPeriod]) }).strict(),
  /** Days, both within; one of them alone leaves the other end open. */
  z
    .object({ from: day.optional(), until: day.optional() })
    .strict()
    .refine(({ from, until }) => from !== undefined || until !== undefined),
]);
export type PeriodChoice = z.infer<typeof periodChoiceSchema>;

/** What a reader chose of one filter. */
export const dashboardChoiceSchema = z.union([
  /** Options by name, people and linked rows by id. */
  z
    .object({
      values: z.array(z.string().min(1).max(200)).min(1).max(MAX_CHOSEN_VALUES),
    })
    .strict(),
  /** A checkbox, checked or not. */
  z.object({ checked: z.boolean() }).strict(),
  /** A part of a text, or the whole of one. */
  z
    .object({
      text: z.string().trim().min(1).max(200),
      whole: z.literal(true).optional(),
    })
    .strict(),
  periodChoiceSchema,
]);
export type DashboardChoice = z.infer<typeof dashboardChoiceSchema>;
/** The choices made on a dashboard, by the id of each filter. */
export const dashboardChoicesSchema = z
  .record(z.string().max(16), dashboardChoiceSchema)
  .refine((choices) => Object.keys(choices).length <= MAX_DASHBOARD_FILTERS);
export type DashboardChoices = Readonly<Record<string, DashboardChoice>>;

/**
 * The choices an automation keeps (ADR 0309), each with the fields its filter
 * read then: once one of them is lost, the rows of its table would be sent
 * whole, to those who were to read some.
 */
export const keptChoicesSchema = z
  .record(
    z.string().max(16),
    z
      .object({ choice: dashboardChoiceSchema, fields: filterPlacesSchema })
      .strict(),
  )
  .refine((kept) => Object.keys(kept).length <= MAX_DASHBOARD_FILTERS);
export type KeptChoices = z.infer<typeof keptChoicesSchema>;

/** Whether a filter still reads all the fields a choice was made on. */
export function filterHolds(
  filter: Pick<DashboardFilter, "fields"> | undefined,
  made: DashboardFilter["fields"],
): boolean {
  return made.every(({ tableId, column }) =>
    filter?.fields.some(
      (field) => field.tableId === tableId && field.column === column,
    ),
  );
}

function isPeriodChoice(choice: DashboardChoice): choice is PeriodChoice {
  return "period" in choice || "from" in choice || "until" in choice;
}

/** What a filter needs to know of a field. */
export type FilteredField = {
  name: string;
  kind: FilterKind;
  fieldType: string;
  /** Its engine cannot compare its whole value. */
  noCompare?: boolean | undefined;
  /** The table a link leads to. */
  targetTableId?: string | undefined;
};

/** A field as the catalog describes it, as a filter knows it. */
export function filteredField(column: {
  name: string;
  kind: FilterKind;
  fieldType: string;
  noCompare?: boolean | undefined;
  relation?: { targetTableId: string } | null | undefined;
}): FilteredField {
  return {
    name: column.name,
    kind: column.kind,
    fieldType: column.fieldType,
    noCompare: column.noCompare,
    targetTableId: column.relation?.targetTableId,
  };
}

/** How a reader chooses in a filter: what its control draws. */
export type FilterFamily =
  "period" | "options" | "people" | "links" | "checkbox" | "text";

function familyOf(field: FilteredField): FilterFamily | null {
  switch (field.kind) {
    case "date":
    case "datetime":
      return "period";
    case "options":
      return "options";
    case "user":
    case "users":
      return "people";
    case "links":
      return "links";
    case "boolean":
      return "checkbox";
    case "array":
      return "text";
    case "text":
      // A state is a key of its circuit: no text of it is typed.
      if (field.fieldType === "row_state") return null;
      return field.fieldType === "single_select" ? "options" : "text";
    default:
      return null;
  }
}

/** Whether a choice is one that a filter of this family makes. */
export function choiceFits(
  family: FilterFamily | null,
  choice: DashboardChoice,
): boolean {
  switch (family) {
    case "period":
      return isPeriodChoice(choice);
    case "options":
    case "people":
    case "links":
      return "values" in choice;
    case "checkbox":
      return "checked" in choice;
    case "text":
      return "text" in choice;
    case null:
      return false;
  }
}

/**
 * How one choice is made for all these fields: as each is chosen when they
 * are alike, by a part of their text when they only all have one, and not at
 * all otherwise. Two links are alike when they lead to the same table.
 */
export function sharedFamily(
  fields: readonly FilteredField[],
): FilterFamily | null {
  const [first] = fields;
  if (!first) return null;
  const family = familyOf(first);
  const alike = fields.every(
    (field) =>
      familyOf(field) === family &&
      (family !== "links" || field.targetTableId === first.targetTableId),
  );
  if (alike) return family;
  return fields.every(
    (field) =>
      familyOf(field) !== null &&
      filterOperatorsFor(field.kind).includes("contains"),
  )
    ? "text"
    : null;
}

/** A field kept to one text, or a list to those that hold it. */
function wholeText(
  field: FilteredField,
  text: string,
): FilterCondition | undefined {
  if (field.noCompare) return undefined;
  const column = field.name;
  switch (field.kind) {
    case "text":
      // Of a list, though of one: "is" takes "north" for "North".
      return { column, op: "is_any_of", value: [text] };
    case "options":
    case "array":
      return { column, op: "has_any_of", value: [text] };
    default:
      return undefined;
  }
}

/** A choice as a condition on one field; none where the field cannot take it. */
export function chosenCondition(
  field: FilteredField,
  choice: DashboardChoice,
): FilterCondition | undefined {
  const family = familyOf(field);
  const column = field.name;
  if (family === null) return undefined;
  if ("text" in choice) {
    if (choice.whole) return wholeText(field, choice.text);
    return filterOperatorsFor(field.kind).includes("contains")
      ? { column, op: "contains", value: choice.text }
      : undefined;
  }
  if ("checked" in choice) {
    return family === "checkbox"
      ? { column, op: "is", value: choice.checked }
      : undefined;
  }
  if ("values" in choice) {
    if (family === "period" || family === "checkbox" || field.noCompare) {
      return undefined;
    }
    const one = field.kind === "text" || field.kind === "user";
    return {
      column,
      op: one ? "is_any_of" : "has_any_of",
      value: choice.values,
    };
  }
  if (family !== "period") return undefined;
  if ("period" in choice) {
    return {
      column,
      op: PERIODS[choice.period],
      value: { mode: choice.period },
    };
  }
  const { from, until } = choice;
  if (from !== undefined && until !== undefined) {
    return { column, op: "is_between", value: [from, until] };
  }
  const date = from ?? until ?? "";
  return {
    column,
    op: from === undefined ? "is_on_or_before" : "is_on_or_after",
    value: { mode: "exact", date },
  };
}

/**
 * What the choices made on a dashboard say of one table's rows, and the
 * filters chosen that say nothing of them: a widget that a choice leaves
 * whole says so, or its figure would be read as one of the rows chosen.
 */
export function dashboardFilterOn(
  filters: readonly DashboardFilter[],
  choices: DashboardChoices,
  table: {
    id: string;
    fields: readonly FilteredField[];
    /**
     * The date a compared figure is of a period by (ADR 0296): what is chosen
     * of it is that period (`chosen`), and no condition the one before would
     * be held to as well.
     */
    datedBy?: string | undefined;
  },
): {
  filter: FilterGroup | undefined;
  apart: DashboardFilter[];
  chosen: PeriodChoice | undefined;
} {
  const conditions: FilterCondition[] = [];
  const apart: DashboardFilter[] = [];
  let chosen: PeriodChoice | undefined;
  for (const filter of filters) {
    const choice = ownValue(choices, filter.id);
    if (!choice) continue;
    const named = filter.fields.find(({ tableId }) => tableId === table.id);
    const field = table.fields.find(({ name }) => name === named?.column);
    const condition = field && chosenCondition(field, choice);
    if (!condition) apart.push(filter);
    else if (field.name !== table.datedBy || !isPeriodChoice(choice)) {
      conditions.push(condition);
    }
    // A figure is of one period: a second filter by its date says nothing of it.
    else if (chosen) apart.push(filter);
    else chosen = choice;
  }
  return {
    filter:
      conditions.length > 0 ? { conjunction: "and", conditions } : undefined,
    apart,
    chosen,
  };
}

/** The filters a reader is told of: none of a field hidden from them. */
export function dashboardFiltersFor(
  filters: readonly DashboardFilter[],
  shown: (tableId: string, column: string) => boolean,
): DashboardFilter[] {
  return filters.flatMap((filter) => {
    const fields = filter.fields.filter(({ tableId, column }) =>
      shown(tableId, column),
    );
    return fields.length > 0 ? [{ ...filter, fields }] : [];
  });
}

/**
 * The filters once `name`, a field of `tableId`, is deleted for good: it is
 * marked where they name it, so that a field made later under that name is
 * not taken for it. Null when none does.
 */
export function forgetFieldInDashboard(
  filters: readonly DashboardFilter[],
  tableId: string,
  name: string,
): DashboardFilter[] | null {
  const names = filters.some(({ fields }) =>
    fields.some((field) => field.tableId === tableId && field.column === name),
  );
  if (!names) return null;
  return filters.map((filter) => ({
    ...filter,
    fields: filter.fields.map((field) =>
      field.tableId === tableId && field.column === name
        ? { tableId, column: REMOVED_FIELD }
        : field,
    ),
  }));
}
