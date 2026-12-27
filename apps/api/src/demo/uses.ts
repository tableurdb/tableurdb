/**
 * What a base of the demo shows, written by the names a person reads: its
 * tables and views, its people, and a row by its first field. `fill-uses.ts`
 * finds the ids and calls what the app calls.
 */
import type {
  AutomationAction,
  AutomationStep,
  AutomationTrigger,
  BaseTemplate,
  CellValue,
  ChartType,
  ColumnDefinition,
  FilterCondition,
  FilterGroup,
  Role,
  UpsertWidgetInput,
  ViewConfig,
  ViewConfigPatch,
  ViewType,
} from "@tableurdb/core";
import type { ComputedInput } from "../data/computed.js";
import type { DEMO_PEOPLE } from "./people.js";

export type Person = keyof typeof DEMO_PEOPLE;

/** The ids of a base being filled, by the names its uses give. */
export interface DemoIds {
  table: (name: string) => string;
  view: (table: string, name: string) => string;
  person: (who: Person) => string;
}

/** A step of a row's circuit: who takes it, and what a signature says. */
export interface CircuitStep {
  key: string;
  by?: Person;
  meaning?: string;
}

interface Widget {
  title: string;
  kind: UpsertWidgetInput["kind"];
  table: string;
  view?: string;
  /** Columns of the twelve it takes, and lines. */
  size: readonly [w: number, h: number];
  config?: Record<string, unknown>;
}

export interface BaseUses {
  template: BaseTemplate;
  folder: { name: string; tables: readonly string[] };

  /** Fields the template lacks. */
  fields?: ReadonlyArray<{ table: string; field: ColumnDefinition }>;
  /** What a field of the template is set to besides. */
  settings?: ReadonlyArray<{
    table: string;
    name: string;
    required?: boolean;
    unique?: boolean;
    config?: ColumnDefinition["config"];
  }>;
  relations?: ReadonlyArray<{
    table: string;
    to: string;
    name: string;
    label: string;
    inverseName: string;
    inverseLabel: string;
    kind: "one_to_many" | "many_to_many";
    links: Readonly<Record<string, readonly string[]>>;
  }>;
  cells?: ReadonlyArray<{
    table: string;
    rows: (ids: DemoIds) => Record<string, Record<string, CellValue>>;
  }>;
  computed?: ReadonlyArray<
    { table: string } & Pick<
      ComputedInput,
      "label" | "relation" | "target" | "fn" | "filter"
    >
  >;

  /** A value typed wrong, then corrected with its reason and a comment. */
  correction?: {
    table: string;
    row: string;
    values: Record<string, CellValue>;
    reason: string;
    comment: string;
  };
  /** The shipped circuit a table takes, and the steps its rows took. */
  circuits?: ReadonlyArray<{
    table: string;
    shipped: "compliance" | "simple_review" | "dual_approval";
    /** Steps a validator may take besides those the shipped circuit names. */
    validates?: readonly string[];
    steps: (row: string, index: number) => readonly CircuitStep[];
  }>;
  /** A row recorded, then deleted: what the trash is for. */
  trashed?: {
    table: string;
    values: Record<string, CellValue>;
    reason: string;
  };

  views?: ReadonlyArray<{
    table: string;
    name: string;
    type: ViewType;
    config: ViewConfig;
    /** Whose personal view it is; everyone's when absent. */
    of?: Person;
  }>;
  viewSettings?: ReadonlyArray<{
    table: string;
    view: string;
    patch: ViewConfigPatch;
    locked?: boolean;
  }>;

  /** The roles that differ from those each person has on every base. */
  roles?: Partial<Record<Person, Role>>;
  /** What the reader is not shown: a field of a table, or some of its rows. */
  readerRules?: ReadonlyArray<{
    table: string;
    hidden?: string;
    rows?: FilterGroup;
  }>;
  comments?: ReadonlyArray<{
    table: string;
    row: string;
    /** The field of the row it is about; none, the row. */
    field?: string;
    /** The first starts the thread, the others answer it. */
    thread: ReadonlyArray<{ by: Person; to?: Person; says: string }>;
    resolved?: boolean;
  }>;

  dashboards?: ReadonlyArray<{
    name: string;
    description: string;
    widgets: readonly Widget[];
  }>;
  automations?: (ids: DemoIds) => ReadonlyArray<{
    table: string;
    name: string;
    trigger: AutomationTrigger;
    actions: AutomationAction[];
  }>;

  /** Public links: to a view, or to the whole base when none is named. */
  links?: ReadonlyArray<{
    view?: readonly [table: string, view: string];
    password?: boolean;
    days?: number;
    copy?: boolean;
    embed?: string[];
  }>;
  /** Calendars another application may subscribe to. */
  feeds?: ReadonlyArray<readonly [table: string, view: string]>;
}

/** Steps given to rows by their names; a row left out stays a draft. */
export function stepsByRow(
  steps: Readonly<Record<string, readonly CircuitStep[]>>,
): (row: string) => readonly CircuitStep[] {
  const byRow = new Map(Object.entries(steps));
  return (row) => byRow.get(row) ?? [];
}

/** A filter of one condition. */
export function when(
  column: string,
  op: FilterCondition["op"],
  value: NonNullable<FilterCondition["value"]>,
): FilterGroup {
  return { conjunction: "and", conditions: [{ column, op, value }] };
}

/** One figure, as wide as so many columns of the twelve. */
export const figure = (
  w: number,
  title: string,
  table: string,
  config: Record<string, string>,
  view?: string,
): Widget => ({
  title,
  kind: "metric",
  table,
  size: [w, 2],
  config,
  ...(view ? { view } : {}),
});

/** A chart, half as wide as the dashboard. */
export const chart = (
  title: string,
  table: string,
  chartType: ChartType,
  config: Record<string, unknown>,
  view?: string,
): Widget => ({
  title,
  kind: "chart",
  table,
  size: [6, 4],
  config: { ...config, chartType },
  ...(view ? { view } : {}),
});

export const pivot = (
  title: string,
  table: string,
  config: Record<string, string>,
  size: Widget["size"] = [6, 4],
): Widget => ({ title, kind: "pivot", table, size, config });

/** The rows of a view, as wide as the dashboard unless said. */
export const rowsOfView = (
  title: string,
  table: string,
  view: string,
  w = 12,
): Widget => ({ title, kind: "view_embed", table, view, size: [w, 4] });

/** A message an automation leaves for some people. */
export const tell = (
  ids: DemoIds,
  who: readonly Person[],
  message: string,
): AutomationStep => ({
  type: "notify",
  users: who.map(ids.person),
  message,
});

/** What an automation does when its row matches, and when it does not. */
export const either = (
  match: FilterGroup,
  yes: AutomationStep[],
  no: AutomationStep[],
): AutomationAction => ({
  type: "branch",
  when: match,
  then: yes, // NOSONAR: a stored JSON key holding steps, never a function
  otherwise: no,
});

/** A form that asks for its first fields, and leaves the others free. */
export const formOf = (
  title: string,
  asked: readonly string[],
  free: readonly string[],
): ViewConfig => ({
  form: {
    title,
    fields: [
      ...asked.map((column) => ({ column, required: true })),
      ...free.map((column) => ({ column })),
    ],
  },
});
