import {
  columnLabelSchema,
  BOOLEAN_APPEARANCES,
  canBeRequired,
  canBeUnique,
  type ColumnConfig,
  compareDecimals,
  compareInstants,
  compareIsoDates,
  type FieldType,
  type FileKind,
  type FilterGroup,
  fitsTextRules,
  isConvertible,
  isFieldType,
  isIsoDate,
  isIsoDateTime,
  isMask,
  isPrimaryType,
  nextMainField,
  ownValue,
  isTimeZone,
  LIVE_DEFAULTS,
  type LinkSelection,
  type Locale,
  MULTI_SELECT_APPEARANCES,
  OPTION_COLORS,
  type ROLLUP_FNS,
  SIDE_FIELD_TYPES,
  SINGLE_SELECT_APPEARANCES,
  TEXT_APPEARANCES,
  numberToDecimal,
  sameDocument,
  withinBounds,
  isListType,
  type ListType,
} from "@tableurdb/core";
import type { RouterInputs } from "../../lib/trpc";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import { goalText, typedGoal } from "../dashboards/figure-goal";
import { countConditions } from "../table/filter-builder";
import { CODE_FIELD_TYPES } from "./field-appearance";
import { FIELD_GROUPS } from "./field-meta";

/**
 * An option of a list. `original` is the name it was stored under; `id`
 * tells it apart while the dialog is open, where its name and its place
 * both change.
 */
export type FieldOption = {
  name: string;
  color: string;
  original?: string;
  id?: string;
};

/** The field the dialog makes, or the one it changes. */
export type FieldEditorTarget =
  | {
      mode: "create";
      position?: number;
      /** The type the dialog opens on: the one the view that asks needs. */
      fieldType?: FieldType;
    }
  | { mode: "edit"; column: CatalogColumn };

/**
 * Everything the field dialog holds while it is open: the field's name
 * and type, and the settings of every type, each kept as its control
 * shows it. Only the settings of the type chosen are sent.
 */
export type FieldDraft = {
  /** The language its numbers are typed in, as a cell's are. */
  locale: Locale;
  label: string;
  /** The type chosen; a link to make or to change is `link`. */
  fieldType: string;
  description: string;
  requireReason: boolean;
  required: boolean;
  unique: boolean;
  primary: boolean;
  options: FieldOption[];
  /**
   * What a new row takes: a text or a number as typed, an option by its id,
   * "true" for a ticked box, or the rule its type knows; empty for nothing.
   */
  defaultValue: string;
  /** How its values are drawn, where the type has several ways. */
  appearance: string;
  /** A long text is read as Markdown and drawn with its formatting. */
  formatted: boolean;
  /** Decimals of a number; empty for as many as it holds. */
  precision: string;
  numberStyle: string;
  currency: string;
  /** A number's smallest and largest value, as typed; empty for none (ADR 0141). */
  numberMin: string;
  numberMax: string;
  /** A date's or an instant's earliest and latest, as typed; empty for none. */
  dateMin: string;
  dateMax: string;
  /** A short text's longest length, as typed; empty for none. */
  textMaxLength: string;
  /** A short text's mask (`#` a digit, `A` a letter, `*` either). */
  textMask: string;
  dateFormat: string;
  /** The zone its dates and times keep; empty for each reader's own. */
  dateZone: string;
  ratingMax: string;
  ratingIcon: string;
  ratingColor: string;
  durationFormat: string;
  /** A collaborator field takes several people, and tells them. */
  multiple: boolean;
  notify: boolean;
  /** The kinds of file a field of files takes; none ticked, any. */
  accepts: FileKind[];
  /** The fields a "Last modified" follows; the whole row when none is. */
  watch: string[];
  formula: string;
  /** A formula that is a rule of its rows: false refuses the row (ADR 0233). */
  check: boolean;
  buttonLabel: string;
  buttonAction: "open_url" | "run_automation";
  buttonUrl: string;
  buttonColor: string;
  /** The rows it acts on, when a condition says which. */
  buttonWhen: FilterGroup;
  /** What it asks before it acts; empty, nothing. */
  buttonConfirm: string;
  /** A lookup or a rollup: the link it goes through, the field it reads. */
  relation: string;
  targetColumn: string;
  rollupFn: string;
  /** Only the linked rows that match count. */
  linkedFilter: FilterGroup;
  /** A new link: the table it reaches, one row or several, both ways. */
  linkTable: string;
  linkMultiple: boolean;
  twoWay: boolean;
  /** The rows an existing link offers and accepts. */
  selection: LinkSelection | undefined;
};

const NO_CONDITION: FilterGroup = { conjunction: "and", conditions: [] };

/** What may be added to a client's table: fields that store nothing. */
const COMPUTED_ON_CLIENT = new Set([
  "formula",
  "lookup",
  "rollup",
  "button",
  "row_id",
]);
/**
 * Fields TableurDB keeps beside a client's table, in its side table, when
 * the source has a side schema (ADR 0032).
 */
export const SIDE_TYPES = new Set(SIDE_FIELD_TYPES as readonly string[]);

/**
 * The currency a field's money starts in: the one most fields of the table
 * are written in or, when it has none, most fields of the others.
 */
export function currencyAmong(
  table: Pick<CatalogTable, "id" | "columns">,
  tables: ReadonlyArray<Pick<CatalogTable, "id" | "columns">>,
): string {
  const others = tables.filter((item) => item.id !== table.id);
  for (const read of [[table], others]) {
    const held = new Map<string, number>();
    for (const { config } of read.flatMap((item) => item.columns)) {
      if (config.number?.style !== "currency") continue;
      const { currency = "EUR" } = config.number;
      held.set(currency, (held.get(currency) ?? 0) + 1);
    }
    const [most] = [...held].sort((one, next) => next[1] - one[1]);
    if (most) return most[0];
  }
  return "EUR";
}

/** The dialog as it opens: a field's settings, or a new field's defaults. */
export function draftOf(
  editing: CatalogColumn | null,
  table: CatalogTable,
  tables: readonly CatalogTable[],
  /** The language its numbers are shown and typed in. */
  locale: Locale,
  /** The type a new field starts on, when what opened the dialog needs one. */
  starts?: FieldType,
): FieldDraft {
  const config = (editing?.config ?? {}) as Record<string, unknown>;
  const number = (config.number ?? {}) as {
    precision?: number;
    style?: string;
    currency?: string;
  };
  const date = (config.date ?? {}) as { format?: string; timeZone?: string };
  const button = (config.button ?? {}) as {
    label?: string;
    action?: string;
    url?: string;
    color?: string;
    when?: FilterGroup;
    confirm?: string;
  };
  return {
    locale,
    label: editing?.label ?? "",
    fieldType: editing
      ? editing.fieldType.startsWith("relation")
        ? "link"
        : editing.fieldType
      : // A client's table takes computed fields first.
        table.external !== null
        ? "formula"
        : (starts ?? "text"),
    description: editing?.description ?? "",
    requireReason: editing?.requireReason ?? false,
    required: editing?.required ?? false,
    unique: editing?.isUnique ?? false,
    primary: editing?.isPrimary ?? false,
    options: ((config.options as FieldOption[] | undefined) ?? []).map(
      (option) => ({ ...option, original: option.name, id: option.name }),
    ),
    defaultValue:
      typeof config.defaultValue === "number"
        ? goalText(numberToDecimal(config.defaultValue) ?? "", false, locale)
        : typeof config.defaultValue === "string" ||
            config.defaultValue === true
          ? String(config.defaultValue)
          : "",
    appearance: (config.appearance as string | undefined) ?? "",
    formatted: config.richText === true,
    precision: number.precision === undefined ? "" : String(number.precision),
    numberStyle: number.style ?? "decimal",
    currency:
      number.currency ??
      (number.style === "currency" ? "EUR" : currencyAmong(table, tables)),
    numberMin:
      editing?.fieldType === "number" && typeof config.min === "string"
        ? goalText(config.min, false, locale)
        : "",
    numberMax:
      editing?.fieldType === "number" && typeof config.max === "string"
        ? goalText(config.max, false, locale)
        : "",
    dateMin:
      (editing?.fieldType === "date" || editing?.fieldType === "datetime") &&
      typeof config.min === "string"
        ? config.min
        : "",
    dateMax:
      (editing?.fieldType === "date" || editing?.fieldType === "datetime") &&
      typeof config.max === "string"
        ? config.max
        : "",
    textMaxLength:
      typeof config.maxLength === "number" ? String(config.maxLength) : "",
    textMask: typeof config.mask === "string" ? config.mask : "",
    dateFormat: date.format ?? "eu",
    dateZone: date.timeZone ?? "",
    ratingMax: String((config.ratingMax as number | undefined) ?? 5),
    ratingIcon: (config.ratingIcon as string | undefined) ?? "star",
    ratingColor: (config.ratingColor as string | undefined) ?? "",
    durationFormat: (config.durationFormat as string | undefined) ?? "h:mm",
    multiple: (config.multiple as boolean | undefined) ?? false,
    notify: (config.notify as boolean | undefined) ?? true,
    accepts: (config.accepts as FileKind[] | undefined) ?? [],
    watch: (config.watch as string[] | undefined) ?? [],
    formula: editing?.formulaSource ?? "",
    check: editing?.fieldType === "formula" && config.check === true,
    buttonLabel: button.label ?? "",
    buttonAction:
      button.action === "run_automation" ? "run_automation" : "open_url",
    buttonUrl: button.url ?? "",
    buttonColor: button.color ?? "blue",
    buttonWhen: button.when ?? NO_CONDITION,
    buttonConfirm: button.confirm ?? "",
    relation: (config.relation as string | undefined) ?? "",
    targetColumn: (config.target as string | undefined) ?? "",
    rollupFn: (config.fn as string | undefined) ?? "count",
    linkedFilter: (config.filter as FilterGroup | undefined) ?? NO_CONDITION,
    linkTable: tables.find((item) => item.id !== table.id)?.id ?? table.id,
    linkMultiple: true,
    twoWay: true,
    selection: config.selectFrom as LinkSelection | undefined,
  };
}

/**
 * The types the dialog offers. A new field takes any type on TableurDB's
 * own table; on a client's, a computed one, or one kept beside it when the
 * source allows (`enrichable`). A field being changed keeps its type, or
 * takes another its values can be converted to.
 */
export function typesOffered(
  editing: CatalogColumn | null,
  table: CatalogTable,
): string[] {
  const external = table.external !== null;
  const enrichable = table.external?.enrichable === true;
  return FIELD_GROUPS.flatMap((group) => group.types).filter((type) => {
    if (!editing) {
      return (
        !external ||
        COMPUTED_ON_CLIENT.has(type) ||
        (enrichable && SIDE_TYPES.has(type))
      );
    }
    if (external) return type === editing.fieldType;
    if (editing.fieldType.startsWith("relation")) return type === "link";
    // A computed field converts to nothing.
    return (
      type === editing.fieldType ||
      isConvertible(editing.fieldType, type as FieldType)
    );
  });
}

/**
 * The options with the one at `index` moved a place up (`-1`) or down
 * (`1`): the order a list offers its choices in, and a kanban its stacks.
 * Unchanged when there is no such place.
 */
export function moveOption(
  options: readonly FieldOption[],
  index: number,
  by: -1 | 1,
): FieldOption[] {
  const to = index + by;
  const moved = options[index];
  const next = [...options];
  if (!moved || to < 0 || to >= options.length) return next;
  next.splice(index, 1);
  next.splice(to, 0, moved);
  return next;
}

/** The code a short text is drawn as, where the field holds one. */
export function codeAppearance(draft: FieldDraft): "qr" | "barcode" | null {
  return CODE_FIELD_TYPES.has(draft.fieldType) &&
    (draft.appearance === "qr" || draft.appearance === "barcode")
    ? draft.appearance
    : null;
}

/** A condition, when it holds one. */
function condition(group: FilterGroup): FilterGroup | undefined {
  return countConditions(group) > 0 ? group : undefined;
}

function optionsOf(draft: FieldDraft): Array<{ name: string; color: string }> {
  return draft.options
    .filter((option) => option.name.trim())
    .map(({ name, color }) => ({ name: name.trim(), color }));
}

function appearanceAmong(
  draft: FieldDraft,
  allowed: readonly string[],
): { appearance?: string } {
  return draft.appearance && allowed.includes(draft.appearance)
    ? { appearance: draft.appearance }
    : {};
}

type Settings = (
  draft: FieldDraft,
  stored: Record<string, unknown>,
) => Record<string, unknown>;

const NO_SETTINGS: Settings = () => ({});

/** How a text, a link, or a row's number or id is drawn: a code or not. */
const drawn: Settings = (draft) => {
  const drawnAs = codeAppearance(draft);
  return drawnAs ? { appearance: drawnAs } : {};
};

/**
 * A bound as typed: a day `YYYY-MM-DD`, or an instant with its zone.
 * `null` when the box is empty, undefined when it holds neither.
 */
export function typedWhen(
  text: string,
  kind: "date" | "datetime",
): string | null | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (kind === "date") return isIsoDate(trimmed) ? trimmed : undefined;
  return isIsoDateTime(trimmed, 7) ? trimmed : undefined;
}

function whenBound(
  key: "min" | "max",
  text: string,
  kind: "date" | "datetime",
): Record<string, string> {
  const bound = typedWhen(text, kind);
  return typeof bound === "string" ? { [key]: bound } : {};
}

/** The rule a new row's day, instant or person follows, when it is asked. */
const liveDefault: Settings = ({ fieldType, defaultValue }) =>
  defaultValue !== "" && ownValue(LIVE_DEFAULTS, fieldType) === defaultValue
    ? { defaultValue }
    : {};

/** How a date reads: all there is to say of one the row is given. */
const written: Settings = ({ dateFormat, dateZone }) => ({
  date: {
    format: dateFormat,
    ...(dateZone ? { timeZone: dateZone } : {}),
  },
});

const followed: Settings = ({ watch }) => (watch.length > 0 ? { watch } : {});

const dated: Settings = (draft, stored) => {
  const kind = draft.fieldType === "datetime" ? "datetime" : "date";
  return {
    ...liveDefault(draft, stored),
    ...written(draft, stored),
    ...whenBound("min", draft.dateMin, kind),
    ...whenBound("max", draft.dateMax, kind),
  };
};

/**
 * A bound as typed, as the exact decimal the server keeps: read as a cell of
 * this language is. `null` when the box is empty, undefined when it holds no
 * number, or one that reads two ways.
 */
export function typedBound(
  text: string,
  locale: Locale,
): string | null | undefined {
  return typedGoal(text, false, locale);
}

function boundOf(
  key: "min" | "max",
  text: string,
  locale: Locale,
): Record<string, string> {
  const bound = typedBound(text, locale);
  return typeof bound === "string" ? { [key]: bound } : {};
}

/** A text's default, spaces included. One kept empty by the API stays so. */
const textDefault: Settings = ({ defaultValue }, stored) =>
  defaultValue !== "" || stored.defaultValue === "" ? { defaultValue } : {};

/**
 * A number's default as typed: a number the server keeps as it is, `null`
 * when the box is empty, undefined when it holds no number, or one with more
 * digits than a default has.
 */
export function typedDefault(
  text: string,
  locale: Locale,
): number | null | undefined {
  const typed = typedBound(text, locale);
  if (typeof typed !== "string") return typed;
  const value = Number(typed);
  return numberToDecimal(value) === typed ? value : undefined;
}

function numberDefault(draft: FieldDraft): { defaultValue?: number } {
  const value = typedDefault(draft.defaultValue, draft.locale);
  return typeof value === "number" ? { defaultValue: value } : {};
}

/** The option a new row takes, under the name it has now. */
function defaultOption(draft: FieldDraft): { defaultValue?: string } {
  const name = draft.options
    .find((option) => option.id === draft.defaultValue)
    ?.name.trim();
  return name ? { defaultValue: name } : {};
}

/**
 * The settings of each type, as the server keeps them: one entry per type,
 * which the compiler refuses to leave out. `stored` is what the field holds
 * now. A setting with no control here is kept by
 * `editedConfigOf`.
 */
const SETTINGS: Record<FieldType, Settings> = {
  text: (draft, stored) => ({
    ...textDefault(draft, stored),
    ...drawn(draft, stored),
    ...(draft.textMaxLength.trim()
      ? { maxLength: Number(draft.textMaxLength.trim()) }
      : {}),
    ...(draft.textMask ? { mask: draft.textMask } : {}),
  }),
  long_text: (draft, stored) => ({
    ...textDefault(draft, stored),
    ...(draft.formatted ? { richText: true } : {}),
  }),
  number: (draft) => ({
    number: {
      ...(draft.precision === "" ? {} : { precision: Number(draft.precision) }),
      style: draft.numberStyle,
      ...(draft.numberStyle === "currency" ? { currency: draft.currency } : {}),
    },
    ...boundOf("min", draft.numberMin, draft.locale),
    ...boundOf("max", draft.numberMax, draft.locale),
    ...numberDefault(draft),
  }),
  boolean: (draft, stored) => ({
    ...appearanceAmong(draft, BOOLEAN_APPEARANCES),
    ...(draft.defaultValue === "true"
      ? { defaultValue: true }
      : stored.defaultValue === false
        ? { defaultValue: false }
        : {}),
  }),
  date: dated,
  datetime: dated,
  single_select: (draft) => ({
    options: optionsOf(draft),
    ...defaultOption(draft),
    ...appearanceAmong(draft, SINGLE_SELECT_APPEARANCES),
  }),
  multi_select: (draft) => ({
    options: optionsOf(draft),
    ...appearanceAmong(draft, MULTI_SELECT_APPEARANCES),
  }),
  email: NO_SETTINGS,
  url: drawn,
  phone: NO_SETTINGS,
  color: NO_SETTINGS,
  place: NO_SETTINGS,
  json: NO_SETTINGS,
  rating: (draft) => ({
    ratingMax: Number(draft.ratingMax),
    ...(draft.ratingIcon !== "star" ? { ratingIcon: draft.ratingIcon } : {}),
    ...(draft.ratingColor ? { ratingColor: draft.ratingColor } : {}),
  }),
  duration: (draft) => ({ durationFormat: draft.durationFormat }),
  user: (draft, stored) => ({
    ...liveDefault(draft, stored),
    multiple: draft.multiple,
    ...(draft.notify ? {} : { notify: false }),
  }),
  attachment: ({ accepts }) => (accepts.length > 0 ? { accepts } : {}),
  relation_one_to_many: NO_SETTINGS,
  relation_many_to_many: NO_SETTINGS,
  formula: NO_SETTINGS,
  lookup: NO_SETTINGS,
  rollup: NO_SETTINGS,
  created_time: written,
  last_modified_time: (draft, stored) => ({
    ...written(draft, stored),
    ...followed(draft, stored),
  }),
  created_by: NO_SETTINGS,
  last_modified_by: followed,
  autonumber: drawn,
  row_id: drawn,
  row_state: NO_SETTINGS,
  button: (draft) => ({
    button: {
      label: draft.buttonLabel.trim() || draft.label.trim() || "Action",
      color: draft.buttonColor,
      action: draft.buttonAction,
      ...(draft.buttonAction === "open_url"
        ? { url: draft.buttonUrl.trim() }
        : {}),
      ...(condition(draft.buttonWhen) ? { when: draft.buttonWhen } : {}),
      ...(draft.buttonConfirm.trim()
        ? { confirm: draft.buttonConfirm.trim() }
        : {}),
    },
  }),
};

/** The settings of the type chosen, as the server keeps them. */
export function configOf(
  draft: FieldDraft,
  stored: Record<string, unknown>,
): Record<string, unknown> {
  // A link to make (`link`) is no type of its own, and sends no settings.
  return isFieldType(draft.fieldType)
    ? SETTINGS[draft.fieldType](draft, stored)
    : {};
}

/** The settings this dialog has a control for, and those inside a format. */
const CONTROLLED: ReadonlySet<string> = new Set<keyof ColumnConfig>([
  "options",
  "defaultValue",
  "appearance",
  "richText",
  "min",
  "max",
  "maxLength",
  "mask",
  "ratingMax",
  "ratingIcon",
  "ratingColor",
  "durationFormat",
  "multiple",
  "notify",
  "accepts",
  "watch",
  "button",
]);
const CONTROLLED_IN: Record<"number" | "date", ReadonlySet<string>> = {
  number: new Set(["precision", "style", "currency"]),
  date: new Set(["format", "timeZone"]),
};

function without(
  value: unknown,
  controlled: ReadonlySet<string>,
): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? Object.fromEntries(
        Object.entries(value).filter(([key]) => !controlled.has(key)),
      )
    : {};
}

/**
 * What a field whose type stays sends: the settings the dialog shows, over
 * those it has no control for. A clock of twelve hours given through the API,
 * the plain digits of a client's key, a list its database closes: changing a
 * label never takes them away.
 */
function editedConfigOf(
  draft: FieldDraft,
  stored: Record<string, unknown>,
): Record<string, unknown> {
  const shown = configOf(draft, stored);
  const next = { ...without(stored, CONTROLLED), ...shown };
  for (const [key, controlled] of Object.entries(CONTROLLED_IN)) {
    if (key in shown) {
      next[key] = {
        ...without(stored[key], controlled),
        ...without(shown[key], new Set()),
      };
    }
  }
  return next;
}

/**
 * What a formula's settings send. They are the server's to keep (its
 * expression, its formats): only how its text is drawn and whether it is a
 * rule of its rows are sent, with the formats it had, and nothing at all
 * when neither is asked for or taken away.
 */
export function formulaConfigOf(
  draft: FieldDraft,
  stored: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const drawnAs = codeAppearance(draft);
  if (
    !drawnAs &&
    !draft.check &&
    stored.check !== true &&
    !TEXT_APPEARANCES.some((value) => value === stored.appearance)
  )
    return undefined;
  return {
    ...(stored.number ? { number: stored.number } : {}),
    ...(stored.date ? { date: stored.date } : {}),
    ...(drawnAs ? { appearance: drawnAs } : {}),
    ...(draft.check ? { check: true } : {}),
  };
}

/** Whether changing a field's type asks first how many values it loses. */
export function convertsValues(
  draft: FieldDraft,
  editing: CatalogColumn | null,
): boolean {
  return (
    editing !== null &&
    isConvertible(editing.fieldType, draft.fieldType as FieldType)
  );
}

/** The types whose new rows may take a value nobody typed. */
export const DEFAULTED_TYPES: ReadonlySet<string> = new Set([
  "text",
  "long_text",
  "number",
  "boolean",
  "single_select",
  ...Object.keys(LIVE_DEFAULTS),
]);

const TEXT_TYPES: ReadonlySet<string> = new Set(["text", "long_text"]);

/**
 * The default a type chosen starts with: the one there was between two kinds
 * of text, the field's own when its type comes back, none otherwise.
 */
export function defaultForType(
  draft: FieldDraft,
  opened: FieldDraft,
  next: string,
): string {
  if (TEXT_TYPES.has(draft.fieldType) && TEXT_TYPES.has(next))
    return draft.defaultValue;
  return next === opened.fieldType ? opened.defaultValue : "";
}

/** New options of these names, each in the next colour. */
export function optionsNamed(names: readonly string[]): FieldOption[] {
  return names.map((name, index) => ({
    name,
    color: OPTION_COLORS[index % OPTION_COLORS.length] ?? "gray",
    id: crypto.randomUUID(),
  }));
}

/** The options read from the values, then those typed while they were read. */
export function withProposed(
  draft: FieldDraft,
  options: FieldOption[],
): FieldDraft {
  const named = new Set(options.map((option) => option.name));
  const typed = draft.options.filter((option) => !named.has(option.name));
  return {
    ...draft,
    options: typed.length > 0 ? [...options, ...typed] : options,
  };
}

/**
 * The list a field is being made into, when its options are still to be
 * read from its values: none is named yet, or those named are the ones
 * read for the other kind of list, left as they came.
 */
export function listToFill(
  draft: FieldDraft,
  editing: CatalogColumn | null,
  fieldType: string,
  proposed: readonly FieldOption[] | null,
): ListType | null {
  return isListType(fieldType) &&
    convertsValues({ ...draft, fieldType }, editing) &&
    (draft.options.length === 0 || draft.options === proposed)
    ? fieldType
    : null;
}

/**
 * The zone a conversion between a day and an instant reads days in: the
 * one the person sees them in, their field's own if it has one, else
 * their browser's. Shown in the dialog before anything changes.
 */
export function conversionTimeZone(
  editing: CatalogColumn | null,
  browser: string = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const own = (editing?.config as { date?: { timeZone?: unknown } } | undefined)
    ?.date?.timeZone;
  if (typeof own === "string" && isTimeZone(own)) return own;
  return isTimeZone(browser) ? browser : "UTC";
}

/**
 * The field that names the rows once `leaving`, the primary one, goes to
 * the trash or takes a type that cannot. The server chooses the same.
 */
export function nextMain(
  table: CatalogTable,
  leaving: CatalogColumn,
): CatalogColumn | undefined {
  if (!leaving.isPrimary) return undefined;
  return nextMainField(
    table.columns.filter((column) => !column.controlPlane),
    leaving.name,
  );
}

/** Whether a conversion has anything to say before it is done. */
export function conversionAsksFirst(preview: {
  lost: number;
  rewritten: number;
  timeZone: string | null;
  background: boolean;
  views: readonly unknown[];
  fields: readonly unknown[];
  fieldsElsewhere: number;
}): boolean {
  return (
    preview.lost > 0 ||
    preview.rewritten > 0 ||
    preview.timeZone !== null ||
    preview.background ||
    preview.views.length > 0 ||
    preview.fields.length > 0 ||
    preview.fieldsElsewhere > 0
  );
}

/** What saving the dialog asks of the server. */
export type FieldRequest =
  | { call: "addRelation"; input: RouterInputs["catalog"]["addRelation"] }
  | { call: "addLookup"; input: RouterInputs["catalog"]["addLookup"] }
  | { call: "addRollup"; input: RouterInputs["catalog"]["addRollup"] }
  | {
      call: "addColumn";
      input: RouterInputs["catalog"]["addColumn"];
      /** The new field then names the rows. */
      makePrimary: boolean;
    }
  | {
      call: "updateColumn";
      input: RouterInputs["catalog"]["updateColumn"];
      makePrimary: boolean;
    };

/**
 * What saving the dialog asks of the server: a link, a lookup, or a
 * rollup made by its own call, any other field added with its settings,
 * or the field changed. A client's table says itself what it requires
 * and what is unique: neither is sent for one.
 */
export function fieldRequest(
  draft: FieldDraft,
  target: FieldEditorTarget,
  table: CatalogTable,
): FieldRequest {
  const external = table.external !== null;
  const name = draft.label.trim();
  const { fieldType } = draft;
  const type = fieldType as FieldType;
  const required =
    canBeRequired(type) && !external ? draft.required : undefined;
  const unique =
    canBeUnique(fieldType as FieldType) && !external ? draft.unique : undefined;
  const formula = fieldType === "formula";
  if (target.mode === "create") {
    if (fieldType === "link") {
      return {
        call: "addRelation",
        input: {
          tableId: table.id,
          label: name || undefined,
          kind: draft.linkMultiple ? "many_to_many" : "one_to_many",
          targetTableId: draft.linkTable,
          twoWay: draft.twoWay && draft.linkTable !== table.id,
        },
      };
    }
    if (fieldType === "lookup") {
      return {
        call: "addLookup",
        input: {
          tableId: table.id,
          label: name || undefined,
          relation: draft.relation,
          target: draft.targetColumn,
          filter: condition(draft.linkedFilter),
        },
      };
    }
    if (fieldType === "rollup") {
      return {
        call: "addRollup",
        input: {
          tableId: table.id,
          label: name || undefined,
          relation: draft.relation,
          target: draft.targetColumn,
          fn: draft.rollupFn as (typeof ROLLUP_FNS)[number],
          filter: condition(draft.linkedFilter),
        },
      };
    }
    return {
      call: "addColumn",
      input: {
        tableId: table.id,
        position: target.position,
        column: {
          label: name,
          fieldType: fieldType as never,
          description: draft.description || undefined,
          requireReason: draft.requireReason,
          required,
          unique,
          config: (formula
            ? formulaConfigOf(draft, {})
            : configOf(draft, {})) as never,
          formulaSource: formula ? draft.formula : undefined,
        },
      },
      makePrimary: draft.primary && isPrimaryType(type),
    };
  }
  const editing = target.column;
  const was = draftOf(editing, table, [table], draft.locale);
  const changed = (part: "requireReason" | "required" | "unique") =>
    draft[part] !== was[part];
  return {
    call: "updateColumn",
    input: {
      tableId: table.id,
      name: editing.name,
      // Each goes alone, and only where it was changed: what someone else
      // wrote in the others meanwhile is kept (ADR 0311).
      ...(name === was.label ? {} : { label: name }),
      ...(draft.description === was.description
        ? {}
        : { description: draft.description || null }),
      ...(changed("requireReason")
        ? { requireReason: draft.requireReason }
        : {}),
      ...(changed("required") ? { required } : {}),
      ...(changed("unique") ? { unique } : {}),
      ...settingsSent(draft, was, editing),
    },
    makePrimary: draft.primary && !editing.isPrimary && isPrimaryType(type),
  };
}

/** The settings a field is given by the dialog, its type aside. */
function settingsOf(
  draft: FieldDraft,
  editing: CatalogColumn,
): Record<string, unknown> | undefined {
  const stored = editing.config as Record<string, unknown>;
  const { fieldType } = draft;
  if (fieldType === "link") {
    // A link sends its selection only: the server keeps its inverse.
    return draft.selection &&
      !(
        "filter" in draft.selection &&
        countConditions(draft.selection.filter) === 0
      )
      ? { selectFrom: draft.selection }
      : {};
  }
  if (fieldType === "lookup" || fieldType === "rollup") {
    // The server keeps a lookup's link, field, and aggregation.
    const linked = condition(draft.linkedFilter);
    return {
      ...(stored.number ? { number: stored.number } : {}),
      ...(linked ? { filter: linked } : {}),
    };
  }
  if (fieldType === "formula") return formulaConfigOf(draft, stored);
  return changesType(draft, editing)
    ? configOf(draft, stored)
    : editedConfigOf(draft, stored);
}

const changesType = (draft: FieldDraft, editing: CatalogColumn): boolean =>
  draft.fieldType !== editing.fieldType &&
  !editing.fieldType.startsWith("relation");

/**
 * What the dialog changes of a field's type and settings, which only mean
 * something together: sent whole, with those they take the place of. Nothing
 * is sent where the dialog reads as the field does.
 */
function settingsSent(
  draft: FieldDraft,
  was: FieldDraft,
  editing: CatalogColumn,
): Partial<RouterInputs["catalog"]["updateColumn"]> {
  const fieldType = draft.fieldType as FieldType;
  const converting = changesType(draft, editing);
  // As it was, it is not sent: one that no longer reads would be refused
  // with the label that changes.
  const formulaSource =
    draft.fieldType === "formula" && draft.formula !== was.formula
      ? draft.formula
      : undefined;
  const held = new Set(was.options.map((option) => option.name));
  const renames = draft.options.flatMap(({ original, name }) =>
    original !== undefined && original !== name.trim() && held.has(original)
      ? [{ from: original, to: name.trim() }]
      : [],
  );
  const settings = settingsOf(draft, editing);
  if (
    !converting &&
    formulaSource === undefined &&
    renames.length === 0 &&
    sameDocument(settings, settingsOf(was, editing))
  ) {
    return {};
  }
  // A field becoming a list with no option named takes them from its values.
  const config =
    converting && isListType(draft.fieldType) && optionsOf(draft).length === 0
      ? Object.fromEntries(
          Object.entries(settings ?? {}).filter(([key]) => key !== "options"),
        )
      : settings;
  return {
    fieldType: converting ? fieldType : undefined,
    config,
    formulaSource,
    optionRenames: renames.length > 0 ? renames : undefined,
    opened: {
      fieldType: editing.fieldType,
      config: editing.config,
    },
  };
}

/** Whether saving what the dialog holds would change nothing of the field. */
export function readsAs(
  draft: FieldDraft,
  column: CatalogColumn,
  table: CatalogTable,
): boolean {
  const request = fieldRequest(draft, { mode: "edit", column }, table);
  return (
    request.call === "updateColumn" &&
    Object.keys(request.input).every(
      (key) => key === "tableId" || key === "name",
    )
  );
}

/**
 * The options typed in the dialog opened on `was`, over the list as it now
 * is. One that someone added or renamed meanwhile stays, after the one it
 * follows there: rows hold it. One they took away does not come back.
 */
function optionsOver(
  typed: readonly FieldOption[],
  was: readonly FieldOption[],
  now: readonly FieldOption[],
): FieldOption[] {
  const named = (options: readonly FieldOption[], name: string) =>
    options.find((option) => option.name.trim() === name.trim());
  const next = typed.flatMap((option): FieldOption[] => {
    const before = was.find(({ id }) => id === option.id);
    if (!before) return [option];
    const there = named(now, before.name);
    if (there) {
      const color = option.color === before.color ? there.color : option.color;
      return [{ ...there, name: option.name, color }];
    }
    const { name, color, id } = option;
    return name === before.name ? [] : [{ name, color, id }];
  });
  let place = 0;
  for (const option of now) {
    const at = next.findIndex(
      (one) => one.id === option.id || one.name.trim() === option.name,
    );
    if (at >= 0) place = at + 1;
    else if (!named(was, option.name)) next.splice(place++, 0, option);
  }
  return next;
}

/** What a field is besides its type and its settings. */
const APART = [
  "label",
  "description",
  "requireReason",
  "required",
  "unique",
  "primary",
] as const satisfies ReadonlyArray<keyof FieldDraft>;

/**
 * What was typed in the dialog opened on `was`, over the field as it `now`
 * is: what was changed here, and what someone else left of the rest. Settings
 * typed for a type it no longer has bring that type back with them.
 */
export function draftOver(
  typed: FieldDraft,
  was: FieldDraft,
  now: FieldDraft,
): FieldDraft {
  const own = (key: string) =>
    !sameDocument(typed[key as keyof FieldDraft], was[key as keyof FieldDraft]);
  const changed = Object.keys(typed).filter(own);
  const taking = (from: FieldDraft, keys: readonly string[]) =>
    Object.fromEntries(keys.map((key) => [key, from[key as keyof FieldDraft]]));
  const apart: readonly string[] = APART;
  if (
    now.fieldType !== was.fieldType &&
    changed.some((key) => !apart.includes(key))
  ) {
    return {
      ...typed,
      ...taking(
        now,
        apart.filter((key) => !own(key)),
      ),
    };
  }
  const next = { ...now, ...taking(typed, changed) };
  if (!own("options")) return next;
  const options = optionsOver(typed.options, was.options, now.options);
  const chosen = typed.options.find(({ id }) => id === next.defaultValue)?.name;
  return {
    ...next,
    options,
    defaultValue:
      options.find(({ name }) => name === chosen)?.id ?? next.defaultValue,
  };
}

/** A part of the field dialog that still lacks what the type needs. */
export type DraftSpot =
  | "label"
  | "formula"
  | "optionNames"
  | "options"
  | "relation"
  | "target"
  | "buttonUrl"
  | "currency"
  | "numberMin"
  | "numberMax"
  | "dateMin"
  | "dateMax"
  | "textMaxLength"
  | "textMask"
  | "defaultValue";

/** The control each part is answered in, which takes the keyboard. */
export const DRAFT_SPOT_CONTROLS: Record<DraftSpot, string> = {
  label: "field-label",
  formula: "field-formula",
  optionNames: "field-misnamed-option",
  options: "field-new-option",
  relation: "lookup-relation",
  target: "lookup-target",
  buttonUrl: "button-url",
  currency: "number-currency",
  numberMin: "number-min",
  numberMax: "number-max",
  dateMin: "date-min",
  dateMax: "date-max",
  textMaxLength: "text-max-length",
  textMask: "text-mask",
  defaultValue: "field-default",
};

type Problems = (draft: FieldDraft, isNew: boolean) => DraftSpot[];

const NONE: Problems = () => [];

/**
 * The places of the options the server would refuse the names of: one
 * left blank, or one named, spaces aside, as an option above it.
 */
export function misnamedOptions(
  options: ReadonlyArray<{ name: string }>,
): ReadonlySet<number> {
  const seen = new Set<string>();
  const misnamed = new Set<number>();
  options.forEach((option, index) => {
    const name = option.name.trim();
    if (name === "" || seen.has(name)) misnamed.add(index);
    seen.add(name);
  });
  return misnamed;
}

/** A list offers something to choose, each choice under a name of its own. */
const optionsWrong: Problems = (draft) => [
  ...(misnamedOptions(draft.options).size > 0
    ? (["optionNames"] as const)
    : []),
  ...(draft.options.length === 0 ? (["options"] as const) : []),
];

/** Once made, a lookup's link and field are no longer the dialog's. */
const linkMissing: Problems = (draft, isNew) =>
  isNew
    ? [
        ...(draft.relation ? [] : (["relation"] as const)),
        ...(draft.targetColumn ? [] : (["target"] as const)),
      ]
    : [];

/**
 * A number's currency, its three letters, and its bounds: each a number, the
 * largest not below the smallest.
 */
const numberWrong: Problems = (draft) => {
  const min = typedBound(draft.numberMin, draft.locale);
  const max = typedBound(draft.numberMax, draft.locale);
  return [
    ...(draft.numberStyle === "currency" && !/^[A-Z]{3}$/.test(draft.currency)
      ? (["currency"] as const)
      : []),
    ...(min === undefined ? (["numberMin"] as const) : []),
    ...(max === undefined ||
    (typeof min === "string" &&
      typeof max === "string" &&
      compareDecimals(min, max) > 0)
      ? (["numberMax"] as const)
      : []),
    ...(defaultWithin(draft, min, max) ? [] : (["defaultValue"] as const)),
  ];
};

/** Whether a number's default is one its bounds take, or there is none. */
function defaultWithin(
  { defaultValue: text, locale }: FieldDraft,
  min: string | null | undefined,
  max: string | null | undefined,
): boolean {
  const value = typedDefault(text, locale);
  if (value === undefined) return false;
  return (
    value === null ||
    withinBounds(typedBound(text, locale) ?? "0", {
      ...(typeof min === "string" ? { min } : {}),
      ...(typeof max === "string" ? { max } : {}),
    })
  );
}

/** A date's bounds: each a day or an instant, the latest not before the earliest. */
const dateBoundsWrong: Problems = (draft) => {
  const kind = draft.fieldType === "datetime" ? "datetime" : "date";
  const min = typedWhen(draft.dateMin, kind);
  const max = typedWhen(draft.dateMax, kind);
  const compare = kind === "datetime" ? compareInstants : compareIsoDates;
  return [
    ...(min === undefined ? (["dateMin"] as const) : []),
    ...(max === undefined ||
    (typeof min === "string" &&
      typeof max === "string" &&
      compare(min, max) > 0)
      ? (["dateMax"] as const)
      : []),
  ];
};

/** A short text's length is a whole number the field may hold, its mask one it reads. */
const textRulesWrong: Problems = (draft) => {
  const length = draft.textMaxLength.trim();
  const wrong = textRulesMistyped(draft, length);
  if (wrong.length > 0 || draft.defaultValue === "") return wrong;
  return fitsTextRules(draft.defaultValue, {
    ...(length === "" ? {} : { maxLength: Number(length) }),
    ...(draft.textMask === "" ? {} : { mask: draft.textMask }),
  }) === "ok"
    ? []
    : ["defaultValue"];
};

function textRulesMistyped(draft: FieldDraft, length: string): DraftSpot[] {
  return [
    ...(length !== "" &&
    !(/^\d+$/.test(length) && Number(length) >= 1 && Number(length) <= 4_000)
      ? (["textMaxLength"] as const)
      : []),
    ...(draft.textMask !== "" && !isMask(draft.textMask)
      ? (["textMask"] as const)
      : []),
  ];
}

/** What each type still needs before the server makes it: one entry each. */
const PROBLEMS: Record<FieldType, Problems> = {
  text: textRulesWrong,
  long_text: NONE,
  number: numberWrong,
  boolean: NONE,
  date: dateBoundsWrong,
  datetime: dateBoundsWrong,
  single_select: optionsWrong,
  multi_select: optionsWrong,
  email: NONE,
  url: NONE,
  phone: NONE,
  color: NONE,
  place: NONE,
  json: NONE,
  rating: NONE,
  duration: NONE,
  user: NONE,
  attachment: NONE,
  relation_one_to_many: NONE,
  relation_many_to_many: NONE,
  formula: (draft) => (draft.formula.trim() ? [] : ["formula"]),
  lookup: linkMissing,
  rollup: linkMissing,
  created_time: NONE,
  last_modified_time: NONE,
  created_by: NONE,
  last_modified_by: NONE,
  autonumber: NONE,
  row_id: NONE,
  row_state: NONE,
  button: (draft) =>
    draft.buttonAction === "open_url" && !draft.buttonUrl.trim()
      ? ["buttonUrl"]
      : [],
};

/**
 * What the dialog still needs before the server can make the field, in
 * the order the dialog shows it: its name (a lookup, a rollup, and a link
 * take theirs from what they read), a formula, a list's option without a
 * name or with another's, a list without options, a lookup or a rollup
 * without its link or the field it reads, a button that opens no address,
 * a bound that is no number or a largest below the smallest, a length or
 * a mask the field cannot take. The server would refuse each without
 * saying which part.
 */
export function draftProblems(draft: FieldDraft, isNew: boolean): DraftSpot[] {
  if (!isFieldType(draft.fieldType)) return [];
  // A lookup and a rollup left unnamed take the name of what they read.
  const named =
    draft.label.trim() === ""
      ? draft.fieldType === "lookup" || draft.fieldType === "rollup"
      : columnLabelSchema.safeParse(draft.label).success;
  return [
    ...(named ? [] : (["label"] as const)),
    ...PROBLEMS[draft.fieldType](draft, isNew),
  ];
}
