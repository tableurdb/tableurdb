import { z } from "zod";
import { sameDocument } from "./canonical-json";
import { AppError } from "./errors";
import { optionColorSchema } from "./field-config";
import {
  andFilters,
  filterColumnNames,
  filterGroupSchema,
  filterInputSchema,
  filterKeeping,
  filterRenaming,
  legacyFilterSchema,
  legacyFiltersToGroup,
  type FilterCondition,
  type FilterGroup,
} from "./filter";
import { isIsoDateTime } from "./iso-date";
import { columnNameSchema } from "./names";
import { AGGREGATE_FNS, groupSpecSchema, rowSortSchema } from "./query/read";
import { ceilingOf, MAX_TABLE_FIELDS } from "./limits";
import {
  formatRuleColumns,
  formatRulesSchema,
  type FormatRule,
} from "./view-format";

/** The columns a kanban draws, beside the one of the rows that hold nothing. */
export const MAX_KANBAN_COLUMNS = ceilingOf("view.kanban_columns");

/** The kinds of view, in the order a table offers them. */
export const VIEW_TYPES = [
  "grid",
  "form",
  "kanban",
  "gallery",
  "list",
  "calendar",
  "timeline",
  "map",
] as const;

export type ViewType = (typeof VIEW_TYPES)[number];

export const viewTypeSchema = z.enum(VIEW_TYPES);

/** The most answers a form may say that it takes. */
export const MAX_FORM_ANSWERS = ceilingOf("view.form_answers");
/** The most sections a form is parted in. */
export const MAX_FORM_SECTIONS = ceilingOf("view.form_sections");
/** The most endings a form chooses from. */
export const MAX_FORM_ENDINGS = ceilingOf("view.form_endings");
/** The most days an answer given by a form's link may be corrected. */
export const MAX_CORRECTION_DAYS = ceilingOf("view.form_correction_days");

const ROW_HEIGHTS = ["short", "medium", "tall", "extra"] as const;

/** Soft product ceilings for view chrome (UI + schema stay in lockstep). */
export const MAX_VIEW_SORTS = ceilingOf("view.sorts");
export const MAX_VIEW_GROUPS = ceilingOf("view.groups");
export const MAX_FROZEN_COLUMNS = ceilingOf("view.frozen_fields");

const columnList = z.array(columnNameSchema).max(MAX_TABLE_FIELDS);

const formFieldSchema = z
  .object({
    column: columnNameSchema,
    label: z.string().trim().max(200).optional(),
    description: z.string().trim().max(1_000).optional(),
    required: z.boolean().optional(),
    hidden: z.boolean().optional(),
    showIf: filterGroupSchema.optional(),
  })
  .strict();

/**
 * What begins a part of a form (ADR 0292): a title, a text, both or neither,
 * over the fields that follow it until the next one. Its condition is theirs:
 * a part that is not shown asks none of them.
 */
const formSectionSchema = z
  .object({
    /** What names it among the form's own, and is shown nowhere. */
    section: z.string().regex(/^[a-z0-9]{1,20}$/),
    title: z.string().trim().max(200).optional(),
    text: z.string().trim().max(4_000).optional(),
    /** It begins a page: the one before is answered first. */
    page: z.boolean().optional(),
    showIf: filterGroupSchema.optional(),
  })
  .strict();

const formItemsSchema = z
  .array(z.union([formFieldSchema, formSectionSchema]))
  .max(MAX_TABLE_FIELDS + MAX_FORM_SECTIONS)
  .refine((items) => {
    const names = items.flatMap((item) =>
      isFormSection(item) ? [item.section] : [],
    );
    return (
      names.length <= MAX_FORM_SECTIONS && new Set(names).size === names.length
    );
  });

/** What a form says once it is answered, and where it leads. */
const replyTexts = {
  successMessage: z.string().trim().max(1_000).optional(),
  redirectUrl: z
    .url({ protocol: /^https$/ })
    .max(2_000)
    .optional(),
};

/**
 * What a form says instead, where the answers match (ADR 0293): the first
 * whose condition holds. One without a condition is never said.
 */
const formEndingSchema = z
  .object({
    /** What names it among the form's own, and is shown nowhere. */
    ending: z.string().regex(/^[a-z0-9]{1,20}$/),
    showIf: filterGroupSchema.optional(),
    ...replyTexts,
  })
  .strict();

/** What a form says instead of its own message, on a condition. */
export type FormEndingConfig = z.infer<typeof formEndingSchema>;

/** A field a form asks, as the form sets it. */
export type FormFieldConfig = z.infer<typeof formFieldSchema>;
/** What begins a part of a form. */
export type FormSectionConfig = z.infer<typeof formSectionSchema>;
/** What a form lists, in its order: its fields, and what parts them. */
export type FormItem = FormFieldConfig | FormSectionConfig;

export function isFormSection<Item extends object>(
  item: Item,
): item is Extract<Item, { section: string }> {
  return "section" in item;
}

/** The fields among what a form lists. */
export function formFields<Item extends object>(
  items: readonly Item[] | undefined,
): Exclude<Item, { section: string }>[] {
  return (items ?? []).filter(
    (item): item is Exclude<Item, { section: string }> => !isFormSection(item),
  );
}

/** What tells one item of a form from another: no field is called so. */
export function formItemKey(
  item: { column: string } | { section: string },
): string {
  return "section" in item ? `section:${item.section}` : item.column;
}

/** An instant, as an ISO date and time with its offset. */
const instantSchema = z.string().max(40).refine(isIsoDateTime);

export const formConfigSchema = z
  .object({
    title: z.string().trim().max(200).optional(),
    description: z.string().trim().max(4_000).optional(),
    submitLabel: z.string().trim().max(60).optional(),
    ...replyTexts,
    /** What it says instead of these two, by what was answered. */
    endings: z
      .array(formEndingSchema)
      .max(MAX_FORM_ENDINGS)
      .refine(
        (endings) =>
          new Set(endings.map(({ ending }) => ending)).size === endings.length,
      )
      .optional(),
    allowAnother: z.boolean().optional(),
    /**
     * For how many days whoever answers may correct what they sent, by the
     * same link opened on their row (ADR 0308). Without it, they may not.
     */
    correctDays: z.int().min(1).max(MAX_CORRECTION_DAYS).optional(),
    /**
     * An answer begun is kept on the visitor's device for a few days, not in
     * their tab alone (ADR 0256): the next person to use it could read it.
     */
    keepOnDevice: z.boolean().optional(),
    /**
     * When its public link takes answers: from an instant, until another,
     * or both. Without either, always.
     */
    openFrom: instantSchema.optional(),
    openUntil: instantSchema.optional(),
    /** How many answers its links take, all of them together (ADR 0291). */
    maxAnswers: z.int().min(1).max(MAX_FORM_ANSWERS).optional(),
    /** Its links ask who answers, and take one answer from each person. */
    oncePerPerson: z.boolean().optional(),
    /** What it asks, in its order, and what parts it. None: every field. */
    fields: formItemsSchema.optional(),
  })
  .strict();

type FormConfig = z.infer<typeof formConfigSchema>;

/**
 * `form` with each condition it holds changed by `change`: of its fields, its
 * sections and its endings. One changed to none is taken away.
 */
export function withFormConditions(
  form: FormConfig,
  change: (showIf: FilterGroup) => FilterGroup | undefined,
): FormConfig {
  const changed = <Item extends { showIf?: FilterGroup | undefined }>(
    item: Item,
  ): Item => (item.showIf ? { ...item, showIf: change(item.showIf) } : item);
  return {
    ...form,
    ...(form.fields ? { fields: form.fields.map(changed) } : {}),
    ...(form.endings ? { endings: form.endings.map(changed) } : {}),
  };
}

/** Where a form's public link stands in its window. */
export type FormWindow = "open" | "not_yet" | "ended";

/**
 * True for a window that ends before it starts, or as it starts: such a
 * form never takes an answer. Nothing of the form is lost to it, and the
 * form's settings say so.
 */
export function formWindowNeverOpens(
  form: Pick<FormConfig, "openFrom" | "openUntil"> | undefined,
): boolean {
  return (
    form?.openFrom !== undefined &&
    form.openUntil !== undefined &&
    Date.parse(form.openFrom) >= Date.parse(form.openUntil)
  );
}

/**
 * Whether a form's public link takes answers at `now`: open from its
 * first instant, that one included, until its last, that one excluded.
 * A window that never opens has ended at any time: its link never says
 * the form opens on a day when it will not.
 */
export function formWindow(
  form: Pick<FormConfig, "openFrom" | "openUntil"> | undefined,
  now: Date = new Date(),
): FormWindow {
  if (formWindowNeverOpens(form)) return "ended";
  const at = now.getTime();
  if (form?.openFrom !== undefined && at < Date.parse(form.openFrom)) {
    return "not_yet";
  }
  if (form?.openUntil !== undefined && at >= Date.parse(form.openUntil)) {
    return "ended";
  }
  return "open";
}

/**
 * A form's fields once the table's own rules apply: a field the table
 * requires, and gives no default, is always on the form, always required,
 * and never behind a condition, its section's included, wherever the form
 * placed it. One the form does not list is asked before the first part a
 * condition may hide. A form that lists no fields shows every one it may
 * (`names`).
 */
export function withRequiredFormFields(
  fields: readonly FormItem[] | undefined,
  names: readonly string[],
  required: readonly string[],
): FormItem[] {
  const listed: FormItem[] =
    fields && fields.length > 0
      ? [...fields]
      : names.map((column) => ({ column }));
  if (required.length === 0) return listed;
  const needed = new Set(required);
  const out: FormItem[] = listed.map((field, place) => {
    if (isFormSection(field)) {
      if (!field.showIf || !asksOf(listed, place, needed)) return field;
      const { showIf: _dropped, ...always } = field;
      return always;
    }
    if (!needed.has(field.column)) return field;
    const next: FormFieldConfig = { ...field, required: true };
    delete next.showIf;
    delete next.hidden;
    return next;
  });
  const added = required
    .filter((name) => !formFields(out).some(({ column }) => column === name))
    .map((column) => ({ column, required: true }));
  const hides = out.findIndex((item) => isFormSection(item) && item.showIf);
  out.splice(hides < 0 ? out.length : hides, 0, ...added);
  return out;
}

/**
 * A form's fields as they are kept once `drawn`, made of `stored` by the
 * table's rules (`withRequiredFormFields`), was changed to `next`: what those
 * rules took from an item or gave it, and nobody changed, is left as it was.
 * Kept as drawn, a section's condition would be gone the day the table no
 * longer requires a field of it.
 */
export function keptFormFields(
  next: readonly FormItem[],
  drawn: readonly FormItem[],
  stored: readonly FormItem[] | undefined,
): FormItem[] {
  const byKey = (items: readonly FormItem[]) =>
    new Map(items.map((item) => [formItemKey(item), item]));
  const [was, had] = [byKey(drawn), byKey(stored ?? [])];
  return next.map((item) => {
    const shown: Partial<FormFieldConfig> | undefined = was.get(
      formItemKey(item),
    );
    if (!shown) return item;
    // One the rules brought in was not there at all.
    const kept: Partial<FormFieldConfig> = had.get(formItemKey(item)) ?? {};
    const back: Partial<FormFieldConfig> = { ...item };
    for (const key of ["showIf", "required", "hidden"] as const) {
      if (!sameDocument(back[key], shown[key])) continue;
      if (kept[key] === undefined) Reflect.deleteProperty(back, key);
      else Object.assign(back, { [key]: kept[key] });
    }
    return back as FormItem;
  });
}

/** Whether the part that begins at `place` has one of these fields. */
function asksOf(
  items: readonly FormItem[],
  place: number,
  names: ReadonlySet<string>,
): boolean {
  for (const item of items.slice(place + 1)) {
    if (isFormSection(item)) return false;
    if (names.has(item.column)) return true;
  }
  return false;
}

const colorRuleSchema = z
  .object({ filter: filterGroupSchema, color: optionColorSchema })
  .strict();

const viewColorSchema = z
  .object({
    mode: z.enum(["none", "select", "rules"]),
    column: columnNameSchema.optional(),
    rules: z.array(colorRuleSchema).max(20).optional(),
  })
  .strict();

const shape = {
  filter: filterGroupSchema,
  filtersDisabled: z.boolean(),
  sort: z.array(rowSortSchema).max(MAX_VIEW_SORTS),
  groupBy: z.array(groupSpecSchema).max(MAX_VIEW_GROUPS),
  search: z.string().trim().min(1).max(200),
  fieldOrder: columnList,
  hiddenFields: columnList,
  columnWidths: z.record(columnNameSchema, z.int().min(40).max(1_200)),
  frozenColumns: z.int().min(0).max(MAX_FROZEN_COLUMNS),
  rowHeight: z.enum(ROW_HEIGHTS),
  aggregations: z.record(columnNameSchema, z.enum(AGGREGATE_FNS)),
  color: viewColorSchema,
  format: formatRulesSchema,
  stackColumn: columnNameSchema,
  laneColumn: columnNameSchema,
  hideEmptyStacks: z.boolean(),
  coverColumn: columnNameSchema,
  coverFit: z.enum(["cover", "contain"]),
  titleColumn: columnNameSchema,
  cardFields: columnList,
  startColumn: columnNameSchema,
  endColumn: columnNameSchema,
  colorColumn: columnNameSchema,
  /**
   * What a timeline shows at once: four weeks, a month (`day`), a quarter
   * (`week`) or a year (`month`), by what its axis was first ruled in.
   */
  timelineScale: z.enum(["weeks", "day", "week", "month"]),
  /** What a calendar shows at once; a month when unset. */
  calendarScale: z.enum(["month", "week", "day"]),
  /** A calendar's months and weeks are of five days. */
  hideWeekends: z.boolean(),
  /**
   * Kanban stacks shown folded, each by what its rows hold: an option's name,
   * an account's id, a linked row's, which a client's key may make long. ""
   * is the one of the rows that hold nothing, beside those a board draws.
   */
  collapsedStacks: z.array(z.string().max(1_000)).max(MAX_KANBAN_COLUMNS + 1),
  /** What the view is for, shown above it. */
  description: z.string().trim().min(1).max(1_000),
  /** A map's place field; or two numbers, a latitude and a longitude. */
  placeColumn: columnNameSchema,
  latitudeColumn: columnNameSchema,
  longitudeColumn: columnNameSchema,
  /**
   * A list's link to the same table: the row each row is drawn under.
   * Empty, the list does not nest, as once that link is gone; unset, it
   * nests by the table's first such link.
   */
  parentColumn: z.union([columnNameSchema, z.literal("")]),
  /** A timeline's link to the same table: the rows each row comes after. */
  dependencyColumn: columnNameSchema,
  form: formConfigSchema,
};

type Shape = typeof shape;

/**
 * The settings that narrow what a view lets out: its rows (`filter`), its
 * fields (`hiddenFields`: a link, a file and a print show only those it
 * does not hide), and a form's own (`form`: the fields it shows and takes,
 * and the time it takes answers). A stored value of one of them that no
 * longer reads is never taken for its absence, which would let more out:
 * it is kept apart, as stored (`unreadable`), and the view lets nothing of
 * it out until someone who may change the view sets it again.
 *
 * Every other setting arranges what those let out, or is the reader's own
 * to replace: an order, widths, sorts, groups, colours (they paint rows,
 * keep none out), a card's fields (a card holds what the view shows), the
 * dates a calendar reads, a search (a reader's own takes its place, and a
 * view's link applies none: the figures of a dashboard's do, asked apart).
 * One of those that no longer reads is dropped.
 */
const NARROWING_KEYS = ["filter", "hiddenFields", "form"] as const;

export type NarrowingKey = (typeof NARROWING_KEYS)[number];

/**
 * Whether a view lets out something else once its settings change from one
 * to the other: what a public link to it shows then changes too.
 */
export function letsOutOtherwise(
  before: ViewConfig,
  after: ViewConfig,
): boolean {
  const said = (config: ViewConfig) =>
    JSON.stringify([
      config.filtersDisabled === true,
      ...NARROWING_KEYS.map((key) => [config[key], config.unreadable?.[key]]),
    ]);
  return said(before) !== said(after);
}

/**
 * Whether a calendar's feed tells something else once its view's settings
 * change from one to the other: its rows, their days or their names.
 */
export function feedsOtherwise(before: ViewConfig, after: ViewConfig): boolean {
  const said = (config: ViewConfig) =>
    JSON.stringify([
      config.filtersDisabled === true,
      config.filter,
      config.unreadable?.filter,
      config.startColumn,
      config.endColumn,
      config.titleColumn,
    ]);
  return said(before) !== said(after);
}

export type ViewConfig = { [K in keyof Shape]?: z.infer<Shape[K]> } & {
  /** Narrowing settings stored in a form no longer read, as stored. */
  unreadable?: Partial<Record<NarrowingKey, unknown>>;
};

/**
 * What a request or a save may send: the stored shape, with a filter's
 * range held to two ends (`filterInputSchema`) wherever a filter narrows.
 */
const inputShape: Shape = {
  ...shape,
  filter: filterInputSchema,
};

const partialShape = Object.fromEntries(
  Object.entries(inputShape).map(([key, value]) => [key, value.optional()]),
) as { [K in keyof Shape]: z.ZodOptional<Shape[K]> };

const nullableShape = Object.fromEntries(
  Object.entries(inputShape).map(([key, value]) => [
    key,
    value.nullable().optional(),
  ]),
) as { [K in keyof Shape]: z.ZodOptional<z.ZodNullable<Shape[K]>> };

export const viewConfigSchema: z.ZodType<ViewConfig> = z
  .object(partialShape)
  .strict();

/**
 * A view's settings as a base's snapshot carries them: as they were
 * stored, with what no longer reads kept apart (`unreadable`), so that a
 * copy lets out no more than the base did.
 */
export const snapshotViewConfigSchema: z.ZodType<ViewConfig> = z
  .object({
    ...(Object.fromEntries(
      Object.entries(shape).map(([key, value]) => [key, value.optional()]),
    ) as { [K in keyof Shape]: z.ZodOptional<Shape[K]> }),
    unreadable: z
      .object({
        filter: z.unknown().optional(),
        hiddenFields: z.unknown().optional(),
        form: z.unknown().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * What a page holds of a view's settings, stored or not (a change not saved
 * yet, a reader's own on a view they may not change), for a view printed as
 * it is shown (ADR 0153). Each part the page sends takes the place of what
 * is stored, whole: a key it leaves out is one it does not hold (no filter,
 * no sort). The page sends the rows' part, and the paint's, only when it
 * holds its own, as its own reads do: what it holds of a stored filter leaves out the
 * conditions on fields hidden from its reader.
 */
export const pageSettingsSchema = z
  .object({
    /** The fields shown, in their order, and the footer's figures. */
    layout: z
      .object({
        fieldOrder: shape.fieldOrder,
        hiddenFields: shape.hiddenFields,
        aggregations: shape.aggregations,
      })
      .partial()
      .strict()
      .optional(),
    /** What chooses the rows and orders them. */
    rows: z
      .object({
        filter: inputShape.filter,
        filtersDisabled: shape.filtersDisabled,
        sort: shape.sort,
        groupBy: shape.groupBy,
      })
      .partial()
      .strict()
      .optional(),
    /** What paints the cells, whose fields a print reads besides its own. */
    paint: z.object({ format: shape.format }).partial().strict().optional(),
  })
  .strict();

export type PageSettings = z.infer<typeof pageSettingsSchema>;

const PAGE_PARTS = {
  layout: ["fieldOrder", "hiddenFields", "aggregations"],
  rows: ["filter", "filtersDisabled", "sort", "groupBy"],
  paint: ["format"],
} as const;

/** A view's stored settings, with each part the page holds in its place. */
export function withPageSettings(
  stored: ViewConfig,
  page: PageSettings | undefined,
): ViewConfig {
  let config: ViewConfig = stored;
  for (const part of ["layout", "rows", "paint"] as const) {
    const held = page?.[part];
    if (!held) continue;
    const replaced = new Set<string>(PAGE_PARTS[part]);
    // What the page holds is the reader's own: a stored value of it that
    // no longer reads is not what they asked for.
    const unreadable = Object.fromEntries(
      Object.entries(config.unreadable ?? {}).filter(
        ([key]) => !replaced.has(key),
      ),
    );
    config = {
      ...(Object.fromEntries(
        Object.entries(config).filter(
          ([key]) => !replaced.has(key) && key !== "unreadable",
        ),
      ) as ViewConfig),
      ...held,
      ...(Object.keys(unreadable).length > 0 ? { unreadable } : {}),
    };
  }
  return config;
}

/**
 * The settings that hold several things, each set by itself: what a form says
 * and takes, a width by field, the fields hidden. A change of one names the
 * parts it changes, and two people who each change another part both keep
 * theirs (ADR 0311). A list whose order counts, a filter, a list of rules are
 * one thing each, and go whole.
 */
export const PARTED_SETTINGS = [
  "form",
  "columnWidths",
  "aggregations",
  "hiddenFields",
  "collapsedStacks",
] as const;

export type PartedSetting = (typeof PARTED_SETTINGS)[number];

/** Those of them that are a set of names: a part is there, or is not. */
const NAMED_SETS: readonly PartedSetting[] = [
  "hiddenFields",
  "collapsedStacks",
];

export const isParted = (key: string): key is PartedSetting =>
  (PARTED_SETTINGS as readonly string[]).includes(key);

/** A parted setting by the names of its parts, each name of a set as `true`. */
export function partsOf(value: unknown): Record<string, unknown> {
  return Array.isArray(value)
    ? Object.fromEntries(value.map((name: unknown) => [String(name), true]))
    : isRecord(value)
      ? { ...value }
      : {};
}

/** Each of these names in, or out (`null`). */
const named = (name: z.ZodType<string, string>) =>
  z.record(name, z.literal(true).nullable());

/** How a change names the parts of those settings; `null` takes one away. */
const partsShape = {
  form: z
    .object(
      Object.fromEntries(
        Object.entries(formConfigSchema.shape).map(([key, value]) => [
          key,
          value.nullable(),
        ]),
      ) as {
        [K in keyof typeof formConfigSchema.shape]: z.ZodNullable<
          (typeof formConfigSchema.shape)[K]
        >;
      },
    )
    .strict(),
  columnWidths: z.record(
    columnNameSchema,
    shape.columnWidths.valueType.nullable(),
  ),
  aggregations: z.record(
    columnNameSchema,
    shape.aggregations.valueType.nullable(),
  ),
  // The whole list too, which takes the place of what is stored.
  hiddenFields: z.union([shape.hiddenFields, named(columnNameSchema)]),
  collapsedStacks: z.union([
    shape.collapsedStacks,
    named(shape.collapsedStacks.element),
  ]),
};

/**
 * A change of a view's settings: those it names replace, `null` removes, and
 * a parted one (`PARTED_SETTINGS`) is changed part by part.
 */
export const viewConfigPatchSchema = z
  .object({
    ...nullableShape,
    form: partsShape.form.nullable().optional(),
    columnWidths: partsShape.columnWidths.nullable().optional(),
    aggregations: partsShape.aggregations.nullable().optional(),
    hiddenFields: partsShape.hiddenFields.nullable().optional(),
    collapsedStacks: partsShape.collapsedStacks.nullable().optional(),
  })
  .strict();

export type ViewConfigPatch = z.infer<typeof viewConfigPatchSchema>;

/** A parted setting once a change was made to it; null when nothing is left. */
function withParts(key: PartedSetting, shown: unknown, change: unknown) {
  if (!isRecord(change)) return change;
  const parts = Object.fromEntries(
    Object.entries({ ...partsOf(shown), ...change }).filter(
      ([, part]) => part !== null && part !== undefined,
    ),
  );
  const names = Object.keys(parts);
  if (names.length === 0) return null;
  return NAMED_SETS.includes(key) ? names : parts;
}

const legacyFiltersSchema = z.array(legacyFilterSchema).max(50);

const isNarrowing = (key: string): key is NarrowingKey =>
  (NARROWING_KEYS as readonly string[]).includes(key);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Whether a kind of view draws its rows group by group. */
export function groupsRows(viewType: string): boolean {
  return ["grid", "gallery", "timeline"].includes(viewType);
}

/**
 * Reads a stored view configuration. Keys from before the v2 views
 * (`filters`, `hiddenColumns`, `groupColumn`, `dateColumn`) are mapped to
 * their new names; unknown keys are dropped, and so are invalid values of
 * the settings that arrange a view. An invalid value of a setting that
 * narrows it (`NARROWING_KEYS`) is kept apart in `unreadable`, as stored,
 * and read again each time: a version that reads it takes it back.
 */
export function normalizeViewConfig(
  raw: unknown,
  viewType?: ViewType,
): ViewConfig {
  if (!isRecord(raw)) {
    return {};
  }
  // A value null was never a setting: it says there is none.
  const source: Record<string, unknown> = Object.fromEntries(
    Object.entries(raw).filter(([, value]) => value !== null),
  );
  const unreadable: Partial<Record<NarrowingKey, unknown>> = {};
  const kept = isRecord(source.unreadable) ? source.unreadable : {};
  delete source.unreadable;
  for (const key of NARROWING_KEYS) {
    if (source[key] === undefined && kept[key] !== undefined) {
      source[key] = kept[key];
    }
  }
  const { filters, hiddenColumns, groupColumn, dateColumn } = source;
  delete source.filters;
  delete source.hiddenColumns;
  delete source.groupColumn;
  delete source.dateColumn;
  if (filters !== undefined) {
    const legacy = legacyFiltersSchema.safeParse(filters);
    const current =
      source.filter === undefined
        ? undefined
        : filterGroupSchema.safeParse(source.filter);
    if (current !== undefined && !(legacy.success && current.success)) {
      // The view applied both. Kept whole, the pair reads as no filter at
      // any later save; the one that reads, kept alone, would let out at
      // the next what the other held back.
      unreadable.filter = { filter: source.filter, filters };
      delete source.filter;
    } else if (!legacy.success) {
      unreadable.filter = filters;
    } else {
      const merged = andFilters(
        current?.data,
        legacy.data.length > 0 ? legacyFiltersToGroup(legacy.data) : undefined,
      );
      if (merged) source.filter = merged;
    }
  }
  if (hiddenColumns !== undefined && source.hiddenFields === undefined) {
    source.hiddenFields = hiddenColumns;
  }
  const group = columnNameSchema.safeParse(groupColumn);
  if (group.success && source.stackColumn === undefined) {
    source.stackColumn = group.data;
    if (viewType === "grid" && source.groupBy === undefined) {
      source.groupBy = [{ column: group.data, direction: "asc" }];
    }
  }
  const date = columnNameSchema.safeParse(dateColumn);
  if (date.success && source.startColumn === undefined) {
    source.startColumn = date.data;
  }
  const config: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(shape)) {
    if (source[key] === undefined) {
      continue;
    }
    const parsed = (schema as z.ZodType).safeParse(source[key]);
    if (parsed.success) {
      config[key] = parsed.data;
    } else if (isNarrowing(key)) {
      unreadable[key] = source[key];
    }
  }
  if (Object.keys(unreadable).length > 0) config.unreadable = unreadable;
  return config;
}

/**
 * The narrowing settings a stored configuration no longer reads: a view
 * lets nothing of them out until they are set again.
 */
export function unreadableKeys(config: ViewConfig): NarrowingKey[] {
  return NARROWING_KEYS.filter((key) => key in (config.unreadable ?? {}));
}

/**
 * `next`, still holding what `stored` kept apart of a narrowing setting
 * that no longer reads, unless the save named that setting (`named`):
 * leaving a setting out of a whole configuration does not remove one that
 * the person saving could not see.
 */
export function keepUnreadable(
  stored: ViewConfig,
  next: ViewConfig,
  named: Iterable<string>,
): ViewConfig {
  const set = new Set(named);
  const unreadable = { ...next.unreadable };
  for (const key of unreadableKeys(stored)) {
    if (!set.has(key) && next[key] === undefined) {
      unreadable[key] = stored.unreadable?.[key];
    }
  }
  const out: ViewConfig = { ...next };
  delete out.unreadable;
  if (Object.keys(unreadable).length > 0) out.unreadable = unreadable;
  return out;
}

/**
 * `current` with a change made to it. `shown` is what its author was shown of
 * `current`, without the fields hidden from them or in the trash: the parts
 * they changed go over that, and `keepUnseenParts` puts the rest back.
 */
export function applyViewConfigPatch(
  current: ViewConfig,
  patch: ViewConfigPatch,
  shown: Omit<ViewConfig, "unreadable"> = current,
): ViewConfig {
  const next: Record<string, unknown> = { ...current };
  // The patch type is cast from the schema; `null` removes a key.
  for (const [key, change] of Object.entries(patch) as Array<
    [string, unknown]
  >) {
    if (change === undefined) {
      continue;
    }
    const value = isParted(key) ? withParts(key, shown[key], change) : change;
    if (value === null) {
      Reflect.deleteProperty(next, key);
    } else {
      next[key] = value;
    }
    // A setting set or removed is no longer one that does not read.
    const kept = next.unreadable as ViewConfig["unreadable"];
    if (isNarrowing(key) && kept?.[key] !== undefined) {
      const unreadable = Object.fromEntries(
        Object.entries(kept).filter(([name]) => name !== key),
      );
      if (Object.keys(unreadable).length > 0) next.unreadable = unreadable;
      else Reflect.deleteProperty(next, "unreadable");
    }
  }
  return next;
}

/**
 * The filter a view's settings store, refused (`invalid_filter`) when it
 * no longer reads: never read as no filter, which would keep no row out.
 */
export function storedFilter(config: ViewConfig): FilterGroup | undefined {
  if (config.unreadable?.filter !== undefined) {
    throw new AppError("invalid_filter");
  }
  return config.filter;
}

/** Filter a view applies, honouring `filtersDisabled`. */
export function viewFilter(config: ViewConfig): FilterGroup | undefined {
  return config.filtersDisabled ? undefined : storedFilter(config);
}

/**
 * What a condition names once its field is deleted for good: a name no
 * field can take (`tableurdb_`), so that a field made later under the old name
 * never takes the condition up. The condition keeps its place: the filter
 * goes on keeping rows out until it is saved without it, and keeps every
 * row out meanwhile, as a field it cannot read does.
 */
export const REMOVED_FIELD = "tableurdb_removed";

/** Whether a filter names a field outside `known`, at any depth. */
export function filterNamesGone(
  filter: FilterGroup | undefined,
  known: ReadonlySet<string>,
): boolean {
  return filter !== undefined
    ? filterColumnNames(filter).some((name) => !known.has(name))
    : false;
}

/** How one setting of a view names fields. */
type FieldNaming<Value> = {
  names(value: Value): Iterable<string>;
  /** The setting without those fields; undefined once it says nothing. */
  without(value: Value, gone: ReadonlySet<string>): Value | undefined;
  /** It says how a field shows, where it is there, and needs none to be. */
  display?: true;
};

const oneField: FieldNaming<string> = {
  names: (name) => (name === "" ? [] : [name]),
  without: (name, gone) => (gone.has(name) ? undefined : name),
};

const fieldList: FieldNaming<string[]> = {
  names: (list) => list,
  without: (list, gone) => list.filter((name) => !gone.has(name)),
};

function eachOnAField<Item extends { column: string }>(): FieldNaming<Item[]> {
  return {
    names: (items) => items.map((item) => item.column),
    without: (items, gone) => items.filter((item) => !gone.has(item.column)),
  };
}

function byField<Value>(): FieldNaming<Record<string, Value>> {
  return {
    names: (entries) => Object.keys(entries),
    without: (entries, gone) =>
      Object.fromEntries(
        Object.entries(entries).filter(([name]) => !gone.has(name)),
      ),
    display: true,
  };
}

/**
 * Which fields each setting names. A setting added to `shape` says it here,
 * or the compiler refuses it: what checks a view against its table, takes a
 * field out of it, or hides one from a reader goes by this table alone.
 */
const FIELD_NAMING: {
  [K in keyof Shape]: FieldNaming<z.infer<Shape[K]>> | null;
} = {
  filter: {
    names: filterColumnNames,
    without: (filter, gone) => {
      const left = filterKeeping(filter, (name) => !gone.has(name));
      const [only, ...others] = left.conditions;
      if (!only) return undefined;
      // A group that holds one group alone reads as that group.
      return others.length === 0 && "conjunction" in only ? only : left;
    },
  },
  filtersDisabled: null,
  sort: eachOnAField(),
  groupBy: eachOnAField(),
  search: null,
  fieldOrder: { ...fieldList, display: true },
  hiddenFields: { ...fieldList, display: true },
  columnWidths: byField(),
  frozenColumns: null,
  rowHeight: null,
  aggregations: byField(),
  color: {
    names: (color) => [
      ...(color.rules ?? []).flatMap((rule) => filterColumnNames(rule.filter)),
      ...(color.column ? [color.column] : []),
    ],
    without: (color, gone) => ({
      ...color,
      ...(color.column && gone.has(color.column)
        ? { column: undefined, mode: "none" as const }
        : {}),
      rules: color.rules
        ?.map((rule) => ({
          ...rule,
          filter: filterKeeping(rule.filter, (name) => !gone.has(name)),
        }))
        .filter((rule) => rule.filter.conditions.length > 0),
    }),
  },
  format: {
    names: (rules) => rules.flatMap((rule) => [...formatRuleColumns(rule)]),
    without: (rules, gone) => {
      const kept = rules.flatMap((rule) => formatRuleWithout(rule, gone) ?? []);
      return kept.length > 0 ? kept : undefined;
    },
  },
  stackColumn: oneField,
  laneColumn: oneField,
  hideEmptyStacks: null,
  coverColumn: oneField,
  coverFit: null,
  titleColumn: oneField,
  cardFields: fieldList,
  startColumn: oneField,
  endColumn: oneField,
  colorColumn: oneField,
  timelineScale: null,
  calendarScale: null,
  hideWeekends: null,
  collapsedStacks: null,
  description: null,
  placeColumn: oneField,
  latitudeColumn: oneField,
  longitudeColumn: oneField,
  // Unset, the list would nest by another link, which nobody chose for it.
  parentColumn: {
    ...oneField,
    without: (name, gone) => (gone.has(name) ? "" : name),
  },
  dependencyColumn: oneField,
  form: {
    names: (form) =>
      [...(form.fields ?? []), ...(form.endings ?? [])].flatMap((item) => [
        ...("column" in item ? [item.column] : []),
        ...(item.showIf ? filterColumnNames(item.showIf) : []),
      ]),
    // A condition on a field deleted for good stays: it hides its field
    // until it is set again (`visibleFormFields`). An ending's leaves its
    // mark, whatever the field became: read without that part, it would be
    // said to someone it is not for (`endingFault`). So does the last field
    // it lists: a form that lists none asks them all.
    without: ({ endings, ...form }, gone) => ({
      ...withFormConditions(
        { ...form, fields: form.fields && listedWithout(form.fields, gone) },
        (showIf) =>
          filterKeeping(
            showIf,
            (name) => name === REMOVED_FIELD || !gone.has(name),
          ),
      ),
      ...(endings
        ? {
            endings: endings.map((ending) =>
              ending.showIf
                ? { ...ending, showIf: marksOn(ending.showIf, gone) }
                : ending,
            ),
          }
        : {}),
    }),
  },
};

/** What a form lists without some fields: never nothing, where it listed some. */
function listedWithout(
  items: readonly FormItem[],
  gone: ReadonlySet<string>,
): FormItem[] {
  const left = items.filter(
    (item) => isFormSection(item) || !gone.has(item.column),
  );
  return left.length === 0 && items.length > 0
    ? [{ column: REMOVED_FIELD }]
    : left;
}

/**
 * What stands for a condition on a field its reader is not told of: neither
 * its name, nor what is asked of it.
 */
const UNSEEN_CONDITION: FilterCondition = {
  column: REMOVED_FIELD,
  op: "is_not_empty",
};

const isUnseenMark = ({ column, op, value }: FilterCondition) =>
  column === UNSEEN_CONDITION.column &&
  op === UNSEEN_CONDITION.op &&
  value === undefined;

/** `group` with a mark in place of each condition on one of these fields. */
function marksOn(group: FilterGroup, gone: ReadonlySet<string>): FilterGroup {
  return withConditions(group, (condition) =>
    condition.column !== REMOVED_FIELD && gone.has(condition.column)
      ? UNSEEN_CONDITION
      : condition,
  );
}

/** `group` with each of its conditions changed, or taken out. */
function withConditions(
  group: FilterGroup,
  change: (condition: FilterCondition) => FilterCondition | undefined,
): FilterGroup {
  return {
    ...group,
    conditions: group.conditions.flatMap((node): FilterGroup["conditions"] => {
      if (!("conjunction" in node)) {
        const changed = change(node);
        return changed ? [changed] : [];
      }
      const inside = withConditions(node, change);
      return inside.conditions.length > 0 ? [inside] : [];
    }),
  };
}

/** How many conditions of `group` are marks. */
function marksIn(group: FilterGroup | undefined): number {
  let marks = 0;
  if (group) {
    withConditions(group, (condition) => {
      if (isUnseenMark(condition)) marks += 1;
      return condition;
    });
  }
  return marks;
}

/**
 * An ending's condition to store when someone changed the one they saw, which
 * bore marks for those on fields they did not see: these come back in place
 * of the marks. A mark that was stored so stays one.
 *
 * Marks taken out repair an ending that could not be said any more: what is
 * on a field in the trash goes then. What is on a field hidden from them does
 * not, and as many marks stay as they left beside those.
 */
function keptEndingCondition(
  stored: FilterGroup,
  next: FilterGroup | undefined,
  unseen: ReadonlySet<string>,
  trashed: ReadonlySet<string>,
): FilterGroup | undefined {
  if (!filterColumnNames(stored).some((name) => unseen.has(name))) return next;
  const shown = marksOn(stored, unseen);
  if (next && sameDocument(next, shown)) return stored;
  const left = marksIn(next);
  let back = stored;
  let marked = marksIn(stored);
  if (left < marksIn(shown)) {
    back = filterKeeping(stored, (name) => !trashed.has(name));
    const theirs = marksIn(marksOn(back, unseen)) - marksIn(back);
    marked = Math.max(0, left - theirs);
  }
  const seen =
    next &&
    withConditions(next, (condition) => {
      if (!isUnseenMark(condition)) return condition;
      marked -= 1;
      return marked >= 0 ? condition : undefined;
    });
  return keptUnseenFilter(back, seen, unseen);
}

/** Each setting a view holds that names fields, with how it names them. */
function namingSettings(
  config: ViewConfig,
): Array<{ key: keyof Shape; value: unknown; naming: FieldNaming<unknown> }> {
  return (
    Object.entries(FIELD_NAMING) as Array<
      [keyof Shape, FieldNaming<unknown> | null]
    >
  ).flatMap(([key, naming]) => {
    const value: unknown = config[key];
    return naming && value !== undefined ? [{ key, value, naming }] : [];
  });
}

/**
 * The fields a view reads or is arranged by, for validating against the
 * catalog: an order, a width or a footer may name one that is gone.
 */
export function viewConfigColumns(config: ViewConfig): string[] {
  return [
    ...new Set(
      namingSettings(config).flatMap(({ value, naming }) =>
        naming.display ? [] : [...naming.names(value)],
      ),
    ),
  ];
}

/** A view configuration without any reference to the fields `gone`. */
function withoutFields(
  config: ViewConfig,
  gone: ReadonlySet<string>,
): ViewConfig {
  const next: Record<string, unknown> = { ...config };
  for (const { key, value, naming } of namingSettings(config)) {
    const left = naming.without(value, gone);
    if (left === undefined) Reflect.deleteProperty(next, key);
    else next[key] = left;
  }
  return normalizeViewConfig(next);
}

/** Removes every reference to a deleted column from a view configuration. */
export function stripColumnFromConfig(
  config: ViewConfig,
  name: string,
): ViewConfig {
  return withoutFields(config, new Set([name]));
}

/**
 * A view's settings once a field is deleted for good: every reference to
 * it goes, but a condition of its filter, or of a form field's showing,
 * names `REMOVED_FIELD` in its place. Dropped, it would keep fewer rows
 * out (an "and" without it lets through what it held back), or show a
 * form field its author meant only for some answers. So for what says which
 * field dates or names a calendar's rows: without it, a feed would tell
 * another. A format rule whose condition names the field goes whole: nothing
 * can tell any more which rows it meant.
 */
export function forgetColumnInConfig(
  config: ViewConfig,
  name: string,
): ViewConfig {
  return forgetFields(config, new Set([name]));
}

function forgetFields(
  config: ViewConfig,
  gone: ReadonlySet<string>,
): ViewConfig {
  const marked = (filter: FilterGroup) =>
    [...gone].reduce(
      (next, name) => filterRenaming(next, name, REMOVED_FIELD),
      filter,
    );
  const { filter, ...rest } = config;
  const next = withoutFields(
    {
      ...rest,
      ...(rest.form ? { form: withFormConditions(rest.form, marked) } : {}),
    },
    gone,
  );
  const { startColumn, titleColumn } = rest;
  const lost = (name: string | undefined) =>
    name !== undefined && gone.has(name);
  return {
    ...next,
    ...(lost(startColumn) && { startColumn: REMOVED_FIELD }),
    ...(lost(titleColumn) && { titleColumn: REMOVED_FIELD }),
    ...(filter && { filter: marked(filter) }),
  };
}

/**
 * What a format rule paints without the fields `gone`: nothing when its
 * condition names one, or when it painted only them.
 */
function formatRuleWithout(
  rule: FormatRule,
  gone: ReadonlySet<string>,
): FormatRule | undefined {
  if (filterColumnNames(rule.filter).some((name) => gone.has(name))) return;
  if (rule.fields === "row") return rule;
  const fields = rule.fields.filter((field) => !gone.has(field));
  if (fields.length === rule.fields.length) return rule;
  return fields.length > 0 ? { ...rule, fields } : undefined;
}

/**
 * A filter in a copy that holds the fields `known` and no other: a
 * condition on one it lacks names `REMOVED_FIELD`, as once a field is
 * deleted for good, so that a field the copy gets later under that name
 * never takes the condition up.
 */
export function filterWithin(
  filter: FilterGroup,
  known: ReadonlySet<string>,
): FilterGroup {
  return filterColumnNames(filter).reduce(
    (next, name) =>
      known.has(name) ? next : filterRenaming(next, name, REMOVED_FIELD),
    filter,
  );
}

/**
 * A view's settings in a copy that holds the fields `known` and no other:
 * each field it lacks is forgotten, as one deleted for good.
 */
export function viewConfigWithin(
  config: ViewConfig,
  known: ReadonlySet<string>,
): ViewConfig {
  const gone = [...namedFields(config)].filter(
    (name) => !known.has(name) && name !== REMOVED_FIELD,
  );
  return gone.length > 0 ? forgetFields(config, new Set(gone)) : config;
}

/**
 * Drops references to columns a view can no longer see, such as fields
 * in the trash. The stored config keeps them, so a restored field comes
 * back in its views.
 */
export function pruneViewConfig(
  config: ViewConfig,
  known: ReadonlySet<string>,
): ViewConfig {
  const gone = [...namedFields(config)].filter((name) => !known.has(name));
  return gone.length > 0 ? withoutFields(config, new Set(gone)) : config;
}

/**
 * A view's settings as a read applies them: what names a field outside
 * `known` (in the trash, deleted) is left out, but its filter stays whole.
 * Without its conditions on such a field it would keep fewer rows out;
 * whole, a read finds the field missing and refuses the filter.
 */
export function viewConfigToRead(
  config: ViewConfig,
  known: ReadonlySet<string>,
): ViewConfig {
  const { filter, ...rest } = config;
  const next = pruneViewConfig(rest, known);
  return filter ? { ...next, filter } : next;
}

/**
 * A view's settings as a reader is told of them: without what names a
 * field outside `known` or one in `hidden`, and with the narrowing settings
 * it cannot apply as stored (`unreadable`): those that no longer read, and
 * a filter that names a field gone (in the trash, deleted). A view lets
 * nothing of those out until they are set again.
 */
export function viewConfigShown(
  config: ViewConfig,
  known: ReadonlySet<string> | undefined,
  hidden: ReadonlySet<string>,
): Omit<ViewConfig, "unreadable"> & { unreadable?: NarrowingKey[] } {
  const keys = unreadableKeys(config);
  if (
    known &&
    !keys.includes("filter") &&
    filterNamesGone(config.filter, known)
  )
    keys.unshift("filter");
  const shown = viewConfigForReader(
    known ? pruneViewConfig(config, known) : config,
    hidden,
  );
  const { unreadable: _kept, ...rest } = shown;
  return keys.length > 0 ? { ...rest, unreadable: keys } : rest;
}

/** A setting of a view, by its name. */
type ViewSetting = Exclude<keyof ViewConfig, "unreadable">;

/**
 * The settings a reader is shown short of what is stored, a field they name
 * being gone or hidden from them. Given to another view as they are read, they
 * would let out there what they keep out here.
 */
export function partialSettings(
  stored: ViewConfig,
  shown: Omit<ViewConfig, "unreadable">,
): ViewSetting[] {
  return (Object.keys(stored) as (keyof ViewConfig)[]).flatMap((key) =>
    key === "unreadable" ||
    JSON.stringify(shown[key]) === JSON.stringify(stored[key])
      ? []
      : [key],
  );
}

/** Every field a view's settings name, those of display included. */
function namedFields(config: ViewConfig): Set<string> {
  return new Set(
    namingSettings(config).flatMap(({ value, naming }) => [
      ...naming.names(value),
    ]),
  );
}

/**
 * A view's settings as a reader with field rules reads them: nothing of a
 * field hidden from them, neither its name nor a value a condition holds.
 * The stored settings keep all of it, and `keepUnseenParts` puts it back
 * when that reader saves the view.
 */
export function viewConfigForReader(
  config: ViewConfig,
  hidden: ReadonlySet<string>,
): ViewConfig {
  if (hidden.size === 0) return config;
  const known = new Set(
    [...namedFields(config)].filter((name) => !hidden.has(name)),
  );
  const next = { ...pruneViewConfig(config, known) };
  // A folded stack is named by a value of the field it stacks by.
  if (config.stackColumn && hidden.has(config.stackColumn)) {
    delete next.collapsedStacks;
  }
  return next;
}

/**
 * What an alternative of an "or", taken out by someone who saw part of it,
 * leaves there: the alternatives it held on unseen fields alone. An unseen
 * condition that held back what they saw goes with it: alone, it would let
 * rows in.
 */
function unseenAlternatives(
  group: FilterGroup,
  unseen: ReadonlySet<string>,
): FilterGroup | undefined {
  if (filterColumnNames(group).every((name) => unseen.has(name))) return group;
  if (group.conjunction === "and") return undefined;
  const conditions: FilterGroup["conditions"] = [];
  for (const node of group.conditions) {
    if ("conjunction" in node) {
      const left = unseenAlternatives(node, unseen);
      if (left) conditions.push(left);
    } else if (unseen.has(node.column)) {
      conditions.push(node);
    }
  }
  return conditions.length > 0 ? { ...group, conditions } : undefined;
}

/** A condition as text, a group that holds one group alone as that group. */
function readAs(node: FilterGroup["conditions"][number]): string {
  if (!("conjunction" in node)) return JSON.stringify(node);
  const [only, ...others] = node.conditions;
  if (only && others.length === 0 && "conjunction" in only) return readAs(only);
  return `${node.conjunction}(${node.conditions.map(readAs).join()})`;
}

/**
 * The filter to store when someone changed one that also held conditions
 * on fields they did not see: theirs, with each of those conditions where
 * it applied. A group that mixes both comes back whole while they left
 * what they saw of it, and keeps its unseen conditions once changed; a save
 * that does not tell which group is which, having changed several at once,
 * is refused. Taken out, it leaves them alone where they keep rows out, and
 * goes with them where they would let rows in (`unseenAlternatives`).
 */
function keptUnseenFilter(
  stored: FilterGroup | undefined,
  next: FilterGroup | undefined,
  unseen: ReadonlySet<string>,
): FilterGroup | undefined {
  if (!stored) return next;
  // A group that holds one group alone reads as that group.
  const only = stored.conditions.length === 1 && stored.conditions[0];
  if (only && "conjunction" in only) {
    return keptUnseenFilter(only, next, unseen);
  }
  if (!filterColumnNames(stored).some((name) => unseen.has(name))) return next;
  const visible = (name: string) => !unseen.has(name);
  const same = (
    left: FilterGroup["conditions"][number] | undefined,
    right: FilterGroup["conditions"][number],
  ) => left !== undefined && readAs(left) === readAs(right);
  // Each condition, with what they saw of it.
  const parts = stored.conditions.map((node) => {
    const alone = { ...stored, conditions: [node] };
    return { node, seen: filterKeeping(alone, visible).conditions[0] };
  });
  const shown = parts.flatMap(({ node, seen }) =>
    seen ? [{ node, seen }] : [],
  );
  const own = next?.conditions.length ? next : undefined;
  // A filter whose one group is all they saw of it, or all they left, was
  // shown as that group: what they send is that group, unless it still
  // holds one of the conditions as they saw it.
  const asGroup =
    shown.some(
      ({ seen }) =>
        "conjunction" in seen && (shown.length === 1 || same(own, seen)),
    ) &&
    !own?.conditions.some((node) => shown.some(({ seen }) => same(node, seen)));
  const conditions: FilterGroup["conditions"] =
    own === undefined
      ? []
      : own.conjunction === stored.conjunction && !asGroup
        ? [...own.conditions]
        : [own];
  // Each condition is looked for once, in its place before elsewhere, as
  // two of them may show the same; found, it comes back whole.
  const found = new Set<number>();
  const missing = (part: (typeof shown)[number], at: number): boolean => {
    if (found.has(at) || !same(conditions[at], part.seen)) return true;
    found.add(at);
    conditions[at] = part.node;
    return false;
  };
  const changed = shown
    .filter((part, at) => missing(part, at))
    .filter((part) => conditions.every((_, at) => missing(part, at)))
    .flatMap(({ node, seen }) =>
      "conjunction" in node && !same(node, seen) ? [node] : [],
    );
  const edited = conditions.flatMap((node, at) =>
    "conjunction" in node && node.conditions.length > 0 && !found.has(at)
      ? [{ at, group: node }]
      : [],
  );
  for (const { node, seen } of parts) if (!seen) conditions.push(node);
  if (changed.length > 0 && edited.length > 0) {
    if (edited.length !== changed.length) throw new AppError("invalid_view");
    edited.forEach(({ at, group }, index) => {
      const merged = keptUnseenFilter(changed[index], group, unseen);
      if (merged) conditions[at] = merged;
    });
  } else {
    for (const node of changed) {
      const left =
        own && stored.conjunction === "or"
          ? unseenAlternatives(node, unseen)
          : filterKeeping(node, (name) => unseen.has(name));
      if (left) conditions.push(left);
    }
  }
  const merged = filterGroupSchema.safeParse({
    conjunction: stored.conjunction,
    conditions,
  });
  if (!merged.success) throw new AppError("invalid_view");
  return merged.data;
}

/**
 * The colours to store when someone changed them: a rule wholly on an
 * unseen field stays in its place, a rule that also reads one comes back
 * whole while they left what they saw of it, and a colour by an unseen
 * field stays until they choose another.
 */
function keptUnseenColor(
  stored: NonNullable<ViewConfig["color"]>,
  next: ViewConfig["color"],
  unseen: ReadonlySet<string>,
): ViewConfig["color"] {
  const visible = (name: string) => !unseen.has(name);
  const byUnseen = stored.column !== undefined && unseen.has(stored.column);
  const named = (stored.rules ?? []).some(
    (rule) => !filterColumnNames(rule.filter).every(visible),
  );
  if (!byUnseen && !named) return next;
  const rules = [...(next?.rules ?? [])];
  (stored.rules ?? []).forEach((rule, index) => {
    if (filterColumnNames(rule.filter).every(visible)) return;
    const seen = { ...rule, filter: filterKeeping(rule.filter, visible) };
    if (seen.filter.conditions.length === 0) {
      rules.splice(Math.min(index, rules.length), 0, rule);
      return;
    }
    const text = JSON.stringify(seen);
    const at = rules.findIndex((item) => JSON.stringify(item) === text);
    if (at >= 0) rules[at] = rule;
  });
  const untouched = !next || (next.mode === "none" && !next.column);
  const color = {
    ...(next ?? { mode: stored.mode }),
    ...(byUnseen && untouched
      ? { mode: stored.mode, column: stored.column }
      : {}),
    ...(rules.length > 0 ? { rules } : {}),
  };
  if (!byUnseen && untouched && rules.length > 0) color.mode = stored.mode;
  const parsed = viewColorSchema.safeParse(color);
  if (!parsed.success) throw new AppError("invalid_view");
  return parsed.data;
}

/**
 * The format rules to store when someone changed them: a rule they did not
 * see stays in its place, and one that also paints an unseen field comes
 * back whole while they left what they saw of it.
 */
function keptUnseenFormat(
  stored: readonly FormatRule[],
  next: ViewConfig["format"],
  unseen: ReadonlySet<string>,
): FormatRule[] | undefined {
  const seen = stored.map((rule) => formatRuleWithout(rule, unseen));
  if (stored.every((rule, index) => seen[index] === rule)) {
    return next ? [...next] : undefined;
  }
  const kept = [...(next ?? [])];
  stored.forEach((rule, index) => {
    const shown = seen[index];
    if (shown === rule) return;
    if (!shown) {
      kept.splice(Math.min(index, kept.length), 0, rule);
      return;
    }
    const text = JSON.stringify(shown);
    const at = kept.findIndex((item) => JSON.stringify(item) === text);
    if (at >= 0) kept[at] = rule;
  });
  const parsed = formatRulesSchema.safeParse(kept);
  if (!parsed.success) throw new AppError("invalid_view");
  return parsed.data.length > 0 ? parsed.data : undefined;
}

/** Whether an item of a form stands for the last field it listed, now gone. */
const marksLost = (item: FormItem) =>
  !isFormSection(item) && item.column === REMOVED_FIELD;

/** A form that lists something else needs no such mark. */
function withoutSpareMark(config: ViewConfig): ViewConfig {
  const { form } = config;
  const fields = form?.fields?.filter((item) => !marksLost(item));
  return fields?.length && fields.length !== form?.fields?.length
    ? { ...config, form: { ...form, fields } }
    : config;
}

/**
 * What to store when someone saves `sent`, having seen the view without
 * the fields in `unseen`. A setting they left as they saw it stays as
 * stored; one they changed takes their change and keeps its part on those
 * fields: a field restored from the trash comes back where it was, sorted,
 * coloured, and asked as before, and a field hidden from them is neither
 * read nor lost. A hidden field they name themselves counts for nothing:
 * they can neither read nor change what a view says of it.
 *
 * A filter keeps its conditions on hidden fields, not on fields in the
 * trash: while its field is there, a view whose filter names it shows no
 * row and says why, so a filter saved meanwhile is the one its editor
 * chose, without that field.
 *
 * What narrows a view (`NARROWING_KEYS`) never lets out more of what the
 * saver does not see: they may not set aside a filter with a condition on a
 * hidden field, nor set again one that no longer reads, which may name one;
 * and a form whose list of fields they empty lists those they see.
 */
export function keepUnseenParts(
  stored: ViewConfig,
  sent: ViewConfig,
  unseen: {
    /** The fields the saver's field rules hide from them. */
    hidden: ReadonlySet<string>;
    /** The fields in the trash, which a view leaves out meanwhile. */
    trashed: ReadonlySet<string>;
    /** Every field of the table, in its order, those hidden included. */
    fields: readonly string[];
  },
  /** The settings saved; "all" when the whole configuration was. */
  keys: Iterable<string> | "all",
): ViewConfig {
  const { hidden, trashed } = unseen;
  if (hidden.size === 0 && trashed.size === 0) return withoutSpareMark(sent);
  const clean = viewConfigForReader(sent, hidden);
  const saw = viewConfigForReader(stored, hidden);
  const saved = new Set(keys === "all" ? Object.keys(shape) : keys);
  const kept: Record<string, unknown> = { ...clean };
  const changed: string[] = [];
  for (const key of Object.keys(shape) as Array<keyof ViewConfig>) {
    if (
      saved.has(key) &&
      JSON.stringify(clean[key]) !== JSON.stringify(saw[key])
    ) {
      changed.push(key);
    } else if (stored[key] === undefined) {
      Reflect.deleteProperty(kept, key);
    } else {
      kept[key] = stored[key];
    }
  }
  if (hidden.size > 0) {
    const named = (key: NarrowingKey): boolean =>
      keys === "all" ? sent[key] !== undefined : saved.has(key);
    const setAside =
      changed.includes("filtersDisabled") &&
      clean.filtersDisabled === true &&
      stored.filter !== undefined &&
      filterColumnNames(stored.filter).some((name) => hidden.has(name));
    if (setAside || unreadableKeys(stored).some(named)) {
      throw new AppError("access_denied");
    }
    // A form that lists no field shows every one, the hidden ones too.
    if (
      changed.includes("form") &&
      stored.form?.fields?.length &&
      !clean.form?.fields?.length
    ) {
      // One of which they saw nothing keeps what it lists, and no more.
      const seen = stored.form.fields.some(
        (item) => isFormSection(item) || !hidden.has(item.column),
      )
        ? unseen.fields.filter((name) => !hidden.has(name))
        : [];
      kept.form = { ...clean.form, fields: seen.map((column) => ({ column })) };
    }
  }
  const out = keepPartsOn(
    stored,
    kept,
    new Set([...hidden, ...trashed]),
    trashed,
    changed.filter((key) => key !== "filter"),
  );
  if (changed.includes("filter")) {
    const filter = keptUnseenFilter(
      stored.filter &&
        filterKeeping(stored.filter, (name) => !trashed.has(name)),
      clean.filter,
      hidden,
    );
    if (filter) out.filter = filter;
    else delete out.filter;
  }
  return withoutSpareMark(out);
}

/**
 * Puts back, in `next`, what `stored` said of the fields in `unseen`, for
 * the settings in `keys`: lists keep the place each field had, after the
 * item it followed; widths and footer aggregates keep their entries; a
 * colour rule and a form field's condition keep their conditions on those
 * fields. A setting that names one field (the stack, the cover…) is what
 * the person chose.
 */
function keepPartsOn(
  stored: ViewConfig,
  next: ViewConfig,
  unseen: ReadonlySet<string>,
  /** Those of them that nobody sees, being in the trash. */
  trashed: ReadonlySet<string>,
  keys: readonly string[],
): ViewConfig {
  const kept: ViewConfig = { ...next };
  const lists = {
    fieldOrder: columnList,
    hiddenFields: columnList,
    cardFields: columnList,
  } as const;
  for (const key of keys) {
    if (
      key === "fieldOrder" ||
      key === "hiddenFields" ||
      key === "cardFields"
    ) {
      const list = reinsert(
        stored[key] ?? [],
        kept[key] ?? [],
        (name) => unseen.has(name),
        (left, right) => left === right,
      );
      setChecked(kept, key, list, lists[key]);
    } else if (key === "sort" || key === "groupBy") {
      const list = reinsert<{ column: string }>(
        stored[key] ?? [],
        kept[key] ?? [],
        (item) => unseen.has(item.column),
        (left, right) => left.column === right.column,
      );
      setChecked(kept, key, list, shape[key]);
    } else if (key === "columnWidths" || key === "aggregations") {
      const entries = Object.entries(stored[key] ?? {}).filter(
        ([name]) => unseen.has(name) && !Object.hasOwn(kept[key] ?? {}, name),
      );
      if (entries.length > 0) {
        setChecked(
          kept,
          key,
          { ...Object.fromEntries(entries), ...kept[key] },
          shape[key],
        );
      }
    } else if (key === "color" && stored.color) {
      const color = keptUnseenColor(stored.color, kept.color, unseen);
      if (color) kept.color = color;
      else delete kept.color;
    } else if (key === "format" && stored.format) {
      const format = keptUnseenFormat(stored.format, kept.format, unseen);
      if (format) kept.format = format;
      else delete kept.format;
    } else if (key === "form" && kept.form) {
      const before = new Map(
        (stored.form?.fields ?? []).map((field) => [formItemKey(field), field]),
      );
      const endings = kept.form.endings?.map((ending) => {
        const showIf = stored.form?.endings?.find(
          (other) => other.ending === ending.ending,
        )?.showIf;
        const merged =
          showIf && keptEndingCondition(showIf, ending.showIf, unseen, trashed);
        return merged ? { ...ending, showIf: merged } : ending;
      });
      const isUnseen = (item: FormItem) =>
        !isFormSection(item) && unseen.has(item.column);
      const fields = withUnseenFields(
        stored.form?.fields ?? [],
        kept.form.fields ?? [],
        isUnseen,
      ).map((field) => {
        const showIf = before.get(formItemKey(field))?.showIf;
        if (isUnseen(field) || !showIf) return field;
        const merged = keptUnseenFilter(showIf, field.showIf, unseen);
        return merged ? { ...field, showIf: merged } : field;
      });
      setChecked(
        kept,
        "form",
        { ...kept.form, fields, ...(endings ? { endings } : {}) },
        formConfigSchema,
      );
    }
  }
  return kept;
}

/** The section that heads the item at `at`, or none before the first. */
function headOf(
  items: readonly FormItem[],
  at: number,
): Extract<FormItem, { section: string }> | undefined {
  return items
    .slice(0, at)
    .reverse()
    .find((before) => isFormSection(before));
}

/**
 * A form's fields as someone set them, with those they do not see where each
 * was: in the section that headed it, wherever that one is now, after the
 * nearest item it followed there. A section they took out leaves its condition
 * to the fields it headed, which go where no other one is asked: they would
 * else be asked of everybody, or of nobody.
 */
function withUnseenFields(
  stored: readonly FormItem[],
  next: readonly FormItem[],
  isUnseen: (item: FormItem) => boolean,
): FormItem[] {
  const result = [...next];
  const placeOf = (item: FormItem) =>
    result.findIndex((other) => formItemKey(other) === formItemKey(item));
  stored.forEach((item, index) => {
    if (!isUnseen(item) || placeOf(item) >= 0) return;
    const head = headOf(stored, index);
    const stays = !head || placeOf(head) >= 0;
    const headed = head && formItemKey(head);
    /** Whether a field put there is asked as this one was. */
    const fits = (at: number) => {
      const over = headOf(result, at);
      return stays
        ? (over && formItemKey(over)) === headed
        : over?.showIf === undefined;
    };
    const after = stored
      .slice(0, index)
      .reverse()
      .flatMap((before) => {
        const at = placeOf(before) + 1;
        return at > 0 && fits(at) ? [at] : [];
      });
    result.splice(
      after[0] ?? 0,
      0,
      !isFormSection(item) && head && !stays
        ? withCondition(item, head.showIf)
        : item,
    );
  });
  return result;
}

/** A field with one more condition, both to be met. */
function withCondition(
  field: Exclude<FormItem, { section: string }>,
  condition: FilterGroup | undefined,
): FormItem {
  const showIf = andFilters(condition, field.showIf);
  return showIf ? { ...field, showIf } : field;
}

/**
 * Sets a key to a value only if the value is still a valid setting. One
 * that narrows the view is refused instead: left as it was sent, it would
 * let out the fields the person could not see it held back.
 */
function setChecked(
  config: ViewConfig,
  key: keyof ViewConfig,
  value: unknown,
  schema: z.ZodType,
): void {
  if (Array.isArray(value) && value.length === 0) return;
  const parsed = schema.safeParse(value);
  if (parsed.success) {
    (config as Record<string, unknown>)[key] = parsed.data;
  } else if (isNarrowing(key)) {
    throw new AppError("invalid_view");
  }
}

/**
 * `next`, with the items of `stored` that `keep` picks and `next` lacks,
 * each after the nearest item it followed that `next` still has.
 */
function reinsert<T>(
  stored: readonly T[],
  next: readonly T[],
  keep: (item: T) => boolean,
  same: (left: T, right: T) => boolean,
): T[] {
  const result = [...next];
  stored.forEach((item, index) => {
    if (!keep(item) || result.some((other) => same(other, item))) return;
    let at = 0;
    for (let before = index - 1; before >= 0; before -= 1) {
      const previous = stored[before];
      const found =
        previous === undefined
          ? -1
          : result.findIndex((other) => same(other, previous));
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    result.splice(at, 0, item);
  });
  return result;
}
