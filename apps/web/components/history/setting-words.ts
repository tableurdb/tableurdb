import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  type AutomationAction,
  type AutomationTrigger,
  type ColumnConfig,
  type EarlierChange,
  formulaField,
  formulaTokens,
  LIVE_DEFAULTS,
  LOCALE_ENDONYMS,
  ownValue,
  type ViewConfig,
  type WEBHOOK_EVENTS,
} from "@tableurdb/core";
import { useQueries } from "@tanstack/react-query";
import { AGGREGATE_LABELS } from "../../lib/aggregate-labels";
import { FILE_KIND_NAMES } from "../../lib/file-kinds";
import { useCatalog } from "../../lib/session";
import { useTRPC } from "../../lib/trpc";
import type { CatalogBase } from "../../lib/types";
import { ROLLUP_LABELS } from "../fields/field-link-settings";
import { OPTION_COLOR_NAMES } from "../fields/option-color";
import { useLabels } from "../table/automation-labels";
import { PROOF_NAMES } from "../table/call-proof";
import { FIGURE_PASSES } from "../table/automation-figure";
import { DATE_MODE_LABELS, OPERATOR_LABELS } from "../table/filter-builder";

/** What settings name, as the person reading sees it: fields by name, the rest by id. */
type SettingNames = {
  fields: ReadonlyMap<string, string>;
  ids: ReadonlyMap<string, string>;
  /** Each table's own fields, for a setting that names its table. */
  tables: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** The type of the field whose settings are told, when they are a field's. */
  fieldType?: string | undefined;
};

type KeysOf<T> = T extends unknown ? keyof T : never;
type Key = Exclude<
  | KeysOf<AutomationTrigger>
  | KeysOf<AutomationAction>
  | keyof ViewConfig
  | keyof ColumnConfig,
  // What only a version that no longer reads holds, and the key below.
  // A wait's own name, which nobody chose, stays as it is kept.
  "unreadable" | "then" | "id"
>;

const ACTIVE = msg({
  message: "Active",
  context: "a setting of a webhook, an automation",
});
const FILTER = msg({
  message: "Filter",
  context: "a setting of a webhook, an automation",
});

/** What an earlier version may have changed, in words: `REVERT_FIELDS`. */
export const FIELD_WORDS: Record<string, MessageDescriptor> = {
  name: msg`Name`,
  description: msg`Description`,
  // A field's own, as its editor names them.
  label: msg`Field name`,
  config: msg`Configuration`,
  requireReason: msg`Require a reason for every change`,
  required: msg`Require a value in every row`,
  isUnique: msg`Unique values`,
  title: msg`Title`,
  kind: msg`Kind`,
  enabled: ACTIVE,
  active: ACTIVE,
  trigger: msg`Trigger`,
  actions: msg`Actions`,
  events: msg`Events`,
  filter: FILTER,
  filters: msg`Filters`,
  watchColumns: msg`Watched fields`,
  includeValues: msg`Row values`,
  target: msg`Target`,
};

/** Apart from the others: an object with a `then` is taken for a promise. */
const THEN = msg`Then`;

/**
 * A setting's key, in words. A key of an automation, a view or a field this
 * lacks does not compile, and a test reads those they hold.
 */
const KEYS: Record<Key, MessageDescriptor> &
  Record<string, MessageDescriptor | undefined> = {
  // An automation.
  type: msg`Type`,
  columns: msg`Columns`,
  column: msg`Field`,
  viewId: msg`View`,
  dashboardId: msg`Dashboard`,
  completes: msg`An answer that completes a row`,
  days: msg`Days a link opens`,
  signedInOnly: msg`Only for signed-in people`,
  filter: FILTER,
  created: msg`Also when a row is created`,
  before: msg`Value before`,
  after: msg`Value after`,
  every: msg`Frequency`,
  minutes: msg`Minutes between two runs`,
  weekday: msg`Day`,
  monthday: msg`Day of the month`,
  at: msg`Time`,
  timeZone: msg`Time zone`,
  transition: msg`Step`,
  on: msg`What starts it`,
  is: msg`How it passes the value`,
  values: msg`Values`,
  tableId: msg`Table`,
  to: msg`Recipients`,
  cc: msg`Copy to`,
  replyTo: msg`Replies go to`,
  attachments: msg`Files attached`,
  subject: msg`Subject`,
  body: msg`Message`,
  url: msg`URL`,
  method: msg`HTTP method`,
  headers: msg`HTTP header`,
  title: msg`Title`,
  message: msg`Message`,
  users: msg`People to notify`,
  code: msg`Script`,
  automationId: msg`Automation`,
  status: msg`Status`,
  when: msg`If the row matches`,
  otherwise: msg`Otherwise`,
  limit: msg`At most`,
  actions: msg`Actions`,
  fields: msg`Fields`,
  key: msg`Find each row by`,
  addOptions: msg`Add missing select options`,
  gone: msg`Rows gone from the file`,
  removed: msg`Deleted field`,
  sheet: msg`Sheet`,
  header: msg`Column of the file`,
  locale: msg`Language`,
  decimalMark: msg`Decimal mark`,
  dayOrder: msg`Order of a date`,
  amount: msg`How long to wait`,
  unit: msg`Unit of the wait`,
  until: msg`Go on as soon as the row matches`,
  stripTextGuard: msg`Text guards removed`,
  // A condition, an order.
  conjunction: msg`Conditions joined by`,
  conditions: msg`Conditions`,
  op: msg`Operator`,
  value: msg`Value`,
  direction: msg`Order`,
  emptyFirst: msg`Empty cells first`,
  // A view.
  filtersDisabled: msg`Disable filters`,
  sort: msg`Sort`,
  groupBy: msg`Group by`,
  search: msg`Search`,
  fieldOrder: msg`Order of the fields`,
  hiddenFields: msg`Hidden fields`,
  columnWidths: msg`Column widths`,
  frozenColumns: msg`Frozen columns`,
  rowHeight: msg`Row height`,
  aggregations: msg`Totals`,
  color: msg`Colour`,
  format: msg`Format rules`,
  stackColumn: msg`Columns by`,
  laneColumn: msg`Lanes by`,
  hideEmptyStacks: msg`Hide empty columns`,
  collapsedStacks: msg`Folded columns`,
  coverColumn: msg`Cover`,
  coverFit: msg`Fit`,
  titleColumn: msg`Title`,
  cardFields: msg`Fields of the card`,
  startColumn: msg`Start`,
  endColumn: msg`End`,
  colorColumn: msg`Colour`,
  timelineScale: msg`Scale`,
  calendarScale: msg`Scale`,
  hideWeekends: msg`Hide weekends`,
  description: msg`Description`,
  goOn: msg`Goes on after a failure`,
  aside: msg`Set aside`,
  placeColumn: msg`Place`,
  latitudeColumn: msg`Latitude`,
  longitudeColumn: msg`Longitude`,
  parentColumn: msg`Rows under`,
  dependencyColumn: msg`Comes after`,
  form: msg`Form`,
  // Its parts.
  mode: msg`Mode`,
  rules: msg`Rules`,
  style: msg`Style`,
  fill: msg`Paint`,
  bold: msg`Bold`,
  italic: msg`Italic`,
  size: msg`Size`,
  stop: msg`Stop after this rule`,
  label: msg`Label`,
  required: msg`Required`,
  hidden: msg({ message: "Hidden", context: "a field of a form" }),
  showIf: msg`Shown if`,
  page: msg`Begins a step`,
  submitLabel: msg`Submit button label`,
  successMessage: msg`Message after submit`,
  redirectUrl: msg`Redirect after submit`,
  endings: msg`Endings`,
  allowAnother: msg`Offer to submit another response`,
  correctDays: msg`Days an answer may be corrected`,
  keepOnDevice: msg`Keep an answer begun on the visitor's device`,
  openFrom: msg`Its link takes answers from`,
  openUntil: msg`Its link takes answers until`,
  maxAnswers: msg`Answers its links take at most`,
  oncePerPerson: msg`One answer from each person`,
  // A dashboard, a widget.
  filters: msg`Filters`,
  fn: msg`Measure`,
  secondFn: msg`Second measure`,
  secondColumn: msg`Second measured field`,
  orderBy: msg`Rows ordered by`,
  datedBy: msg`Dated by`,
  against: msg`Compared with`,
  rise: msg`Going up is`,
  goal: msg`Goal`,
  goalName: msg`Name of the goal`,
  text: msg`Text`,
  seriesBy: msg`Series by`,
  chartType: msg`Chart`,
  bins: msg`Bins`,
  period: msg`Period`,
  order: msg`Order`,
  sideBySide: msg`Side by side`,
  rowsBy: msg`Lines by`,
  rowsPeriod: msg`Dates of the lines grouped by`,
  columnsBy: msg`Columns by`,
  columnsPeriod: msg`Dates of the columns grouped by`,
  // A field.
  options: msg`Options`,
  name: msg`Name`,
  number: msg`Number format`,
  date: msg`Date format`,
  decimals: msg`Decimals`,
  defaultValue: msg`Default value`,
  min: msg`Smallest value`,
  max: msg`Largest value`,
  appearance: msg`Display`,
  richText: msg`Display`,
  preventNewOptions: msg`No new options`,
  multiple: msg`Allow several people`,
  notify: msg`Notify people when they are assigned`,
  accepts: msg`Files taken`,
  expr: msg`Formula`,
  relation: msg`Link`,
  target: msg`Field`,
  selectFrom: msg`Rows offered`,
  button: msg`Button`,
  action: msg`Action`,
  confirm: msg`Question asked first`,
  precision: msg`Decimals`,
  currency: msg`Currency`,
  thousands: msg`Thousands grouped`,
  hour12: msg`Clock of 12 hours`,
  maxLength: msg`Most characters`,
  mask: msg`Pattern`,
  ratingMax: msg`Maximum rating`,
  ratingIcon: msg`Icon`,
  ratingColor: msg`Colour`,
  durationFormat: msg`Format`,
  watch: msg`Fields followed`,
  check: msg`Refuse a row where this reads false`,
  inverseOf: msg`Shows the other side of`,
  view: msg`View`,
  // A date of a condition, and what a reader of a dashboard chose.
  hours: msg`Hours`,
  attribute: msg`Attribute`,
  choice: msg({ message: "Choice", context: "of a dashboard's filter" }),
  checked: msg({ message: "Checked", context: "a box" }),
  whole: msg`The whole text`,
  from: msg`First day`,
  extensionId: msg`Extension`,
  // What names an item for the program: told when it alone differs.
  id: msg`Internal name`,
  section: msg`Section`,
  ending: msg`Ending`,
  // What a call to an automation's address proves itself with.
  proof: msg`What a call proves itself with`,
  secret: msg`Secret`,
};

/** Keys that say another thing in what holds them. */
const WITHIN: Record<string, Record<string, MessageDescriptor>> = {
  number: { style: msg`Format` },
  date: { format: msg`Format` },
  // What a condition counts from today or from now, and a day.
  value: { days: msg`Days`, minutes: msg`Minutes`, date: msg`Date` },
  choice: { until: msg`Last day` },
  // The same key is a column of a file elsewhere.
  proof: { header: KEYS.headers },
  button: {
    label: msg`Button text`,
    when: msg`Acts only on the rows that match`,
  },
};

/** Keys a field's editor names by the field's type. */
const DATE_LIMITS = { min: msg`Earliest`, max: msg`Latest` };
const THROUGH_A_LINK = {
  relation: msg`Through link`,
  target: msg`Field to look up`,
  filter: msg`Only the linked rows that match`,
};
const OF_A_FIELD: Record<string, Record<string, MessageDescriptor>> = {
  date: DATE_LIMITS,
  datetime: DATE_LIMITS,
  lookup: THROUGH_A_LINK,
  rollup: { ...THROUGH_A_LINK, fn: msg`Aggregation` },
};

/** Keys whose value is one of a few words, and those words. */
const PERIODS: Record<string, MessageDescriptor> = {
  day: msg`Day`,
  week: msg`Week`,
  month: msg`Month`,
  quarter: msg`Quarter`,
  year: msg`Year`,
};
const CHOICES: Record<string, Record<string, MessageDescriptor>> = {
  op: OPERATOR_LABELS,
  fn: { ...AGGREGATE_LABELS, last: msg`Last value` },
  secondFn: AGGREGATE_LABELS,
  aggregations: AGGREGATE_LABELS,
  conjunction: { and: msg`and`, or: msg`or` },
  direction: { asc: msg`A → Z`, desc: msg`Z → A` },
  every: {
    minutes: msg`Every few minutes`,
    hour: msg`Every hour`,
    day: msg`Every day`,
    workday: msg`Monday to Friday`,
    week: msg`Every week`,
    month: msg`Every month`,
  },
  on: {
    added: msg`A comment or a reply is added`,
    resolved: msg`A thread is resolved`,
  },
  is: FIGURE_PASSES,
  unit: { minutes: msg`minutes`, hours: msg`hours`, days: msg`days` },
  accepts: FILE_KIND_NAMES,
  // A widget's, then the one a reader of a dashboard chose.
  period: { ...PERIODS, ...DATE_MODE_LABELS },
  rowsPeriod: PERIODS,
  columnsPeriod: PERIODS,
  // By what each shows, as the timeline's own bar names them.
  timelineScale: {
    weeks: msg`4 weeks`,
    day: msg`Month`,
    week: msg`Quarter`,
    month: msg`Year`,
  },
  calendarScale: PERIODS,
  weekday: {
    0: msg`Sunday`,
    1: msg`Monday`,
    2: msg`Tuesday`,
    3: msg`Wednesday`,
    4: msg`Thursday`,
    5: msg`Friday`,
    6: msg`Saturday`,
  },
  rowHeight: {
    short: msg`Short`,
    medium: msg({ message: "Medium", context: "a row's height" }),
    tall: msg`Tall`,
    extra: msg`Extra tall`,
  },
  chartType: {
    bar: msg`Bars`,
    bar_horizontal: msg`Horizontal bars`,
    line: msg`Line`,
    area: msg`Area`,
    pie: msg`Shares of the total`,
    histogram: msg`Histogram`,
    funnel: msg`Funnel`,
  },
  against: {
    before: msg`The one before`,
    year_before: msg`The same one a year before`,
  },
  rise: { better: msg`Good news`, worse: msg`Bad news` },
  order: {
    field: msg`As the field orders them`,
    value: msg`Largest value first`,
  },
  mode: {
    ...DATE_MODE_LABELS,
    // Of a view's colours.
    none: msg({ message: "None", context: "colour" }),
    select: msg`By field`,
    rules: msg`By rules`,
  },
  color: OPTION_COLOR_NAMES,
  fill: OPTION_COLOR_NAMES,
  ratingColor: OPTION_COLOR_NAMES,
  ratingIcon: {
    star: msg`Star`,
    heart: msg`Heart`,
    thumb: msg`Thumb`,
    flag: msg`Flag`,
    fire: msg`Fire`,
  },
  coverFit: {
    cover: msg({ message: "Fill", context: "how a picture fits its card" }),
    contain: msg`Contain`,
  },
  size: { small: msg`Small`, normal: msg`Normal`, large: msg`Large` },
  appearance: {
    badge: msg`Coloured badges`,
    text: msg`Plain text`,
    radio: msg`Radio buttons`,
    checklist: msg`Checklist`,
    qr: msg`QR code`,
    barcode: msg`Barcode`,
    check: msg`Checkbox`,
    switch: msg`Switch`,
    yes_no: msg`Yes / No`,
  },
  richText: {
    true: msg`Formatted text (Markdown)`,
    false: msg`Plain text`,
  },
  style: {
    decimal: msg`Decimal`,
    percent: msg`Percent`,
    currency: msg`Currency`,
  },
  format: {
    iso: msg`ISO (2026-12-31)`,
    eu: msg`European (31/12/2026)`,
    us: msg`US (12/31/2026)`,
    long: msg`Long (December 31, 2026)`,
    relative: msg`Relative (in 3 days)`,
  },
  action: {
    open_url: msg`Open a URL`,
    run_automation: msg`Run an automation`,
  },
  gone: { trash: msg`Go to the trash` },
  decimalMark: { ".": msg`A point`, ",": msg`A comma` },
  dayOrder: {
    "day-first": msg`The day first`,
    "month-first": msg`The month first`,
  },
  kind: {
    metric: msg`Metric`,
    chart: msg`Chart`,
    pivot: msg`Pivot table`,
    view_embed: msg`Embedded view`,
    extension: msg`Extension`,
    text: msg`Text`,
  },
  events: {
    insert: msg`Creation`,
    update: msg({ message: "Change", context: "webhook event" }),
    delete: msg({ message: "Deletion", context: "webhook event" }),
    status: msg`Status change`,
    import: msg`Import`,
    comment: msg({ message: "Comment", context: "webhook event" }),
    comment_resolved: msg`Thread resolved`,
  } satisfies Record<(typeof WEBHOOK_EVENTS)[number], MessageDescriptor>,
};

/** The rule a new row follows, by the type of its field: `LIVE_DEFAULTS`. */
const DEFAULTS: Record<string, { rule: string; said: MessageDescriptor }> = {
  date: { rule: LIVE_DEFAULTS.date, said: msg`The day the row is added` },
  datetime: {
    rule: LIVE_DEFAULTS.datetime,
    said: msg`The moment the row is added`,
  },
  user: { rule: LIVE_DEFAULTS.user, said: msg`Whoever adds the row` },
};

/** Keys that hold what a person wrote: shown as written. */
const WRITTEN = new Set([
  "values",
  "value",
  "before",
  "after",
  "name",
  "label",
  "title",
  "description",
  "text",
  "subject",
  "body",
  "message",
  "confirm",
  "headers",
  "code",
  "search",
  "submitLabel",
  "successMessage",
  "collapsedStacks",
  "goalName",
]);

const isPlace = (part: string) => /^\d+$/.test(part);

/** A formula as the trail kept it, its fields by the labels they have now. */
function formulaShown(text: string, fields: ReadonlyMap<string, string>) {
  const refs = [...fields].map(([name, label]) => ({ name, label }));
  let shown = "";
  let at = 0;
  for (const { kind, from, to } of formulaTokens(text)) {
    if (kind !== "field") continue;
    shown += text.slice(at, from);
    shown += formulaField(text.slice(from + 1, to - 1), refs);
    at = to;
  }
  return shown + text.slice(at);
}

/** Records whose keys are names, and what they hold as written. */
const NAMED = new Set(["values", "headers"]);

/** Records whose keys are fields. */
const BY_FIELD = new Set(["values", "columnWidths", "aggregations"]);

/**
 * An earlier version's settings in words: where a value is, and what it
 * is. What this does not know, a later version's key or a field that is
 * gone, stays as the trail kept it. `say` gives a word in the reader's
 * language, `kind` a trigger's or an action's.
 */
export function settingWords(
  names: SettingNames,
  say: (word: MessageDescriptor) => string,
  kind: (type: string) => string,
) {
  const field = (name: string, table: string | undefined) =>
    (table === undefined ? names.fields : names.tables.get(table))?.get(name);
  const word = (
    part: string,
    at: number,
    path: readonly string[],
    table: string | undefined,
  ) => {
    if (isPlace(part)) return part;
    if (BY_FIELD.has(path[at - 1] ?? "")) return field(part, table) ?? part;
    if (NAMED.has(path[at - 1] ?? "")) return part;
    // What was chosen of a dashboard's filter stands under the name the
    // program gives that filter: the fields it reads, kept beside, say which.
    if (path[at - 1] === "filters") return "";
    if (part === "then") return say(THEN);
    const own =
      at === 0
        ? ownValue(OF_A_FIELD, names.fieldType ?? "")
        : ownValue(WITHIN, path[at - 1] ?? "");
    const known = ownValue(own, part) ?? ownValue(KEYS, part);
    return known ? say(known) : part;
  };
  return {
    /** `table` is the one these settings name for themselves, if they do. */
    place: (path: readonly string[], table?: string) =>
      path
        .map((part, at) => word(part, at, path, table))
        .filter(Boolean)
        .join(" › "),
    value: (path: readonly string[], text: string, table?: string): string => {
      // The key a value stands under: a list's own, or a record's of fields.
      const named = path.filter((part) => !isPlace(part));
      const key = named.at(-1) ?? "";
      const above = named.at(-2) ?? "";
      if (WRITTEN.has(key) || NAMED.has(above)) return text;
      if (key === "expr") return formulaShown(text, names.fields);
      if (key === "defaultValue") {
        // In a field of another type, the same word is what someone typed.
        const live = ownValue(DEFAULTS, names.fieldType ?? "");
        if (live?.rule === text) return say(live.said);
      }
      if (above === "proof") {
        const proof =
          key === "type"
            ? ownValue<MessageDescriptor>(PROOF_NAMES, text)
            : undefined;
        return proof ? say(proof) : text;
      }
      if (key === "type") return kind(text);
      // Its name is the program's: what matters is that there is one.
      if (key === "section" || key === "ending") return say(msg`Yes`);
      if (key === "locale") {
        return ownValue<string>(LOCALE_ENDONYMS, text) ?? text;
      }
      // A rule's fields are a list of them, or this one word.
      if (path.at(-1) === "fields" && text === "row") {
        return say(msg`The whole row`);
      }
      const of = BY_FIELD.has(above) ? above : key;
      // A rollup names some of its measures another way than a widget.
      const choices =
        of === "fn" && names.fieldType === "rollup"
          ? ROLLUP_LABELS
          : ownValue(CHOICES, of);
      const chosen = ownValue(choices, text);
      if (chosen) return say(chosen);
      if (text === "true") return say(msg`Yes`);
      if (text === "false") return say(msg`No`);
      return names.ids.get(text) ?? field(text, table) ?? text;
    },
  };
}

/**
 * The names a person may see, for the settings of a table: its own fields'
 * labels, then those that one other table of its base alone holds, and
 * tables and fields by their id. A dashboard's are its base's.
 */
export function settingNames(
  bases: readonly Pick<CatalogBase, "id" | "tables">[],
  tableId: string | undefined,
  baseId?: string,
): SettingNames {
  const tables =
    bases.find(
      (base) =>
        base.id === baseId || base.tables.some((table) => table.id === tableId),
    )?.tables ?? [];
  const ids = new Map<string, string>();
  const fields = new Map<string, string>();
  const twice = new Set<string>();
  const own = new Map<string, ReadonlyMap<string, string>>();
  for (const table of tables) {
    ids.set(table.id, table.name);
    own.set(
      table.id,
      new Map(table.columns.map((column) => [column.name, column.label])),
    );
    for (const column of table.columns) {
      ids.set(column.id, column.label);
      if (fields.has(column.name)) twice.add(column.name);
      fields.set(column.name, column.label);
    }
  }
  for (const name of twice) fields.delete(name);
  for (const [name, label] of own.get(tableId ?? "") ?? []) {
    fields.set(name, label);
  }
  return { fields, ids, tables: own };
}

/** What settings name by an identifier that the catalog does not hold. */
const LISTED = {
  viewId: "views",
  automationId: "automations",
  dashboardId: "dashboards",
} as const;

/**
 * The tables whose views, automations and dashboards earlier versions name:
 * each is read for its names, and only when one is to be told.
 */
export function listsNamed(
  changes: ReadonlyArray<Pick<EarlierChange, "parts">>,
  tableId: string | undefined,
): Record<(typeof LISTED)[keyof typeof LISTED], string[]> {
  const named = {
    views: new Set<string>(),
    automations: new Set<string>(),
    dashboards: new Set<string>(),
  };
  for (const { path, table = tableId } of changes.flatMap(
    (change) => change.parts ?? [],
  )) {
    const list = ownValue<(typeof LISTED)[keyof typeof LISTED]>(
      LISTED,
      path.at(-1) ?? "",
    );
    if (list && table !== undefined) named[list].add(table);
  }
  return {
    views: [...named.views],
    automations: [...named.automations],
    dashboards: [...named.dashboards],
  };
}

/** Those names, as the person reading may see them. */
function useListedNames(
  changes: ReadonlyArray<Pick<EarlierChange, "parts">>,
  tableId: string | undefined,
  bases: readonly CatalogBase[],
): ReadonlyMap<string, string> {
  const api = useTRPC();
  const lists = listsNamed(changes, tableId);
  const baseIds = bases
    .filter((base) =>
      base.tables.some((table) => lists.dashboards.includes(table.id)),
    )
    .map((base) => base.id);
  const views = useQueries({
    queries: lists.views.map((id) =>
      api.catalog.views.queryOptions({ tableId: id }),
    ),
  });
  const automations = useQueries({
    queries: lists.automations.map((id) =>
      api.automations.list.queryOptions({ tableId: id }),
    ),
  });
  const dashboards = useQueries({
    queries: baseIds.map((baseId) =>
      api.dashboards.list.queryOptions({ baseId }),
    ),
  });
  return new Map([
    ...views.flatMap(({ data }) =>
      (data?.views ?? []).map(({ id, name }) => [id, name] as const),
    ),
    ...automations.flatMap(({ data }) =>
      (data?.automations ?? []).map(({ id, name }) => [id, name] as const),
    ),
    ...dashboards.flatMap(({ data }) =>
      (data?.dashboards ?? []).map(({ id, name }) => [id, name] as const),
    ),
  ]);
}

/**
 * The words of a table's settings, of one of its fields', or of a base's, as
 * the person reading may see them.
 */
export function useSettingWords(
  tableId: string | undefined,
  {
    baseId,
    columnId,
    changes,
  }: {
    baseId: string | undefined;
    columnId: string | undefined;
    /** What is to be put into words. */
    changes: ReadonlyArray<Pick<EarlierChange, "parts">>;
  },
) {
  const { i18n } = useLingui();
  const labels = useLabels();
  const catalog = useCatalog();
  const bases = catalog.data ?? [];
  const fieldType =
    columnId === undefined
      ? undefined
      : bases
          .flatMap((base) => base.tables)
          .find((table) => table.id === tableId)
          ?.columns.find((column) => column.id === columnId)?.fieldType;
  const listed = useListedNames(changes, tableId, bases);
  const names = settingNames(bases, tableId, baseId);
  return settingWords(
    { ...names, ids: new Map([...names.ids, ...listed]), fieldType },
    (word) => i18n._(word),
    (type) => {
      const step = labels.step(type);
      return step === type ? labels.started(type) : step;
    },
  );
}
