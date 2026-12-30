/**
 * What the form of a dashboard's widget holds, what each of its lists
 * shows, and the settings it saves. The lists are worked out from what
 * was chosen whenever the form is drawn (`fieldShown`): a list with no
 * empty choice shows its first entry whatever the form holds, and the
 * form saves what its lists show.
 */
import {
  aggregateAddsUp,
  canGroupBy,
  canStackBy,
  chartTakesGoal,
  chartTakesSecond,
  cutTo,
  DEFAULT_HISTOGRAM_BINS,
  type InstalledExtension,
  type Locale,
  MAX_CHART_CATEGORIES,
  measuresDuration,
  measuresNumber,
  NAME_CHARS,
  onOneLine,
  ownValue,
  tidyLabel,
} from "@tableurdb/core";
import type { CatalogColumn } from "../../lib/types";
import { typedGoal } from "./figure-goal";
import {
  categoriesAsked,
  embeddedViewId,
  fieldKept,
  filterViewId,
  fieldShown,
  groupChoices,
  measurableFields,
  measureShown,
  orderingFields,
} from "./widget-view";

const WIDGET_KINDS = [
  "metric",
  "chart",
  "pivot",
  "view_embed",
  "extension",
  "text",
] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

export function isWidgetKind(value: string): value is WidgetKind {
  return WIDGET_KINDS.some((kind) => kind === value);
}

const CHART_STYLES = [
  "bar",
  "bar_horizontal",
  "line",
  "area",
  "pie",
  "histogram",
  "funnel",
] as const;
export type ChartStyle = (typeof CHART_STYLES)[number];

export function isChartStyle(value: string): value is ChartStyle {
  return CHART_STYLES.some((style) => style === value);
}

export function configString(
  config: Record<string, unknown>,
  key: string,
): string {
  const value = config[key];
  return typeof value === "string" ? value : "";
}

/** A widget as the form saves it. */
export type WidgetDraft = {
  title: string;
  kind: WidgetKind;
  config: Record<string, unknown>;
};

/**
 * What was chosen in each part of the form. A list may show another
 * field than the one chosen (`shownChoices`); what was chosen is kept,
 * so that going back to a table or a measure finds it again.
 */
export type WidgetChoice = {
  kind: WidgetKind;
  title: string;
  tableId: string;
  viewId: string;
  /** The field measured. */
  column: string;
  /** The field a histogram counts in bins. */
  binned: string;
  bins: string;
  /** A chart's groups, a pivot table's lines. */
  groupBy: string;
  /** A chart's series, a pivot table's columns. */
  seriesBy: string;
  chartType: ChartStyle;
  fn: string;
  /** A chart's second measure and the field it reads; none when empty. */
  secondFn: string;
  secondColumn: string;
  /** The field a figure's last value is the last by. */
  orderBy: string;
  /** What a figure is of, compared with the one before; every date when empty. */
  figurePeriod: string;
  /** The date that says which rows are of it. */
  datedBy: string;
  against: string;
  /** Whether going up is good news; not said when empty. */
  rise: string;
  /** What the figure is to reach, as typed, and what that is called. */
  goal: string;
  goalName: string;
  byValue: boolean;
  /** How many categories a chart draws, as typed. */
  shown: string;
  sideBySide: boolean;
  period: string;
  columnsPeriod: string;
  /** The extension drawn, by the name of its folder. */
  extensionId: string;
  /** What was typed for each of an extension's options, by its name. */
  options: Record<string, string>;
  /** The text that stands under its title. */
  text: string;
};

/** A widget's options as kept: the texts, by their names. */
function optionsOf(config: Record<string, unknown>): Record<string, string> {
  const kept = config.options;
  if (typeof kept !== "object" || kept === null) return {};
  return Object.fromEntries(
    Object.entries(kept).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/**
 * The form opened on a widget, or on a new one of the table given. A
 * chart's groups and series are a pivot table's lines and columns: a
 * widget turned from one into the other keeps them.
 */
export function choiceOf(
  initial: WidgetDraft | null,
  firstTableId: string,
  /** A goal as it is typed: in the figure's unit and the reader's language. */
  written: (goal: string) => string = (goal) => goal,
): WidgetChoice {
  const config = initial?.config ?? {};
  const style = configString(config, "chartType");
  return {
    kind: initial?.kind ?? "metric",
    title: initial?.title ?? "",
    tableId: configString(config, "tableId") || firstTableId,
    viewId: configString(config, "viewId"),
    column: configString(config, "column"),
    binned: configString(config, "column"),
    bins:
      typeof config.bins === "number"
        ? String(config.bins)
        : String(DEFAULT_HISTOGRAM_BINS),
    groupBy: configString(config, "groupBy") || configString(config, "rowsBy"),
    seriesBy:
      configString(config, "seriesBy") || configString(config, "columnsBy"),
    chartType: isChartStyle(style) ? style : "bar",
    fn: configString(config, "fn") || "count_all",
    secondFn: configString(config, "secondFn"),
    secondColumn: configString(config, "secondColumn"),
    orderBy: configString(config, "orderBy"),
    figurePeriod:
      initial?.kind === "metric" ? configString(config, "period") : "",
    datedBy: configString(config, "datedBy"),
    against: configString(config, "against"),
    rise: configString(config, "rise"),
    goal:
      config.goal === undefined ? "" : written(configString(config, "goal")),
    goalName: configString(config, "goalName"),
    byValue: config.order === "value",
    shown: typeof config.limit === "number" ? String(config.limit) : "",
    sideBySide: config.sideBySide === true,
    period:
      configString(config, "period") ||
      configString(config, "rowsPeriod") ||
      "day",
    columnsPeriod: configString(config, "columnsPeriod") || "day",
    extensionId: configString(config, "extensionId"),
    options: optionsOf(config),
    text: configString(config, "text"),
  };
}

/** Field types a chart groups by before any other: a few values, many rows. */
const GROUPED_FIRST = new Set([
  "single_select",
  "multi_select",
  "user",
  "boolean",
]);

/** What each list of the form shows, from what was chosen and the table. */
export function shownChoices(
  choice: WidgetChoice,
  columns: readonly CatalogColumn[],
  /** The views a widget may read (`widgetViews`); null until they are read. */
  views: ReadonlyArray<{ id: string }> | null,
  extensions: readonly InstalledExtension[] = [],
  locale: Locale = "en",
) {
  // The list of extensions has no empty choice. It shows the one chosen;
  // one the widget draws and this instance no longer holds stays in the
  // list, said to be missing, so that saving the widget keeps it; a new
  // widget shows the first.
  const chosen = extensions.find((item) => item.id === choice.extensionId);
  const extensionGone =
    !chosen && choice.extensionId !== "" ? choice.extensionId : null;
  const extension = chosen ?? (extensionGone ? undefined : extensions[0]);
  // A step's figure is the sum of its rows' and of those past it, and a share
  // is a part of their sum: either, turned from a mean, counts rows, as its
  // list then shows.
  const funnel = choice.kind === "chart" && choice.chartType === "funnel";
  const addsUp =
    funnel || (choice.kind === "chart" && choice.chartType === "pie");
  const asked = measureShown(choice.kind, choice.fn);
  const measure = addsUp && !aggregateAddsUp(asked) ? "count_all" : asked;
  const measurable = measurableFields(columns, measure);
  const ordering = orderingFields(columns);
  const measured = fieldShown(measurable, choice.column);
  // What a histogram bins: a field that reads as a number.
  const binnable = columns.filter((item) => item.kind === "number");
  // The steps of a funnel are a list's options, or the row's states.
  const groupFields = funnel
    ? columns.filter(canStackBy)
    : groupChoices(columns, choice.groupBy);
  const grouped = fieldShown(
    [
      ...groupFields.filter(
        (column) => GROUPED_FIRST.has(column.fieldType) && canGroupBy(column),
      ),
      // The title last: each row has its own, and a bar for each says nothing.
      ...groupFields.filter((column) => !column.isPrimary),
      ...groupFields,
    ],
    choice.groupBy,
  );
  const seriesFields = funnel
    ? []
    : groupChoices(columns, choice.seriesBy).filter(
        (item) => item.name !== grouped,
      );
  const series = fieldKept(seriesFields, choice.seriesBy);
  // Series are values of one measure: a chart that has some draws no other.
  const takesSecond =
    choice.kind === "chart" && chartTakesSecond(choice.chartType) && !series;
  const second = takesSecond ? choice.secondFn : "";
  const secondFields = second ? measurableFields(columns, second) : [];
  // A field saved before the server refused it stays shown, and is changed
  // before the chart is saved again: it could not be drawn.
  const groupsBy = (name: string) =>
    columns.some((item) => item.name === name && canGroupBy(item));
  // By what the field gives, as the server groups (`groupKeySql`): a formula
  // or a lookup that gives dates is grouped by the week or the month too.
  const givesDates = (name: string) => {
    const kind = columns.find((item) => item.name === name)?.kind;
    return kind === "date" || kind === "datetime";
  };
  // Shares are each of the whole, largest first, and steps follow one
  // another: no order to choose there.
  const ordered =
    choice.chartType !== "pie" &&
    choice.chartType !== "histogram" &&
    choice.chartType !== "funnel";
  const byLast = choice.kind === "metric" && measure === "last";
  // The last value is of one row: no period of it to compare.
  const dating = byLast
    ? []
    : columns.filter(({ kind }) => kind === "date" || kind === "datetime");
  const figurePeriod = dating.length > 0 ? choice.figurePeriod : "";
  const measuredField = columns.find(({ name }) => name === measured);
  const takesGoal =
    choice.kind === "metric"
      ? measuresNumber(measure) && (!byLast || measuredField?.kind === "number")
      : choice.kind === "chart" && chartTakesGoal(choice.chartType);
  const inDurations = measuresDuration(measure, measuredField);
  return {
    funnel,
    /** Whether only a measure that adds up is offered. */
    addsUp,
    measure,
    measurable,
    measured,
    takesSecond,
    second,
    secondFields,
    /** Another field than the first measure's, until one is chosen. */
    secondMeasured: fieldShown(
      [
        ...secondFields.filter((item) => item.name !== measured),
        ...secondFields,
      ],
      choice.secondColumn,
    ),
    /** A last value is the last by a field that puts the rows in order. */
    byLast,
    /** The dates a figure may be of a period by, and what its lists show. */
    dating,
    figurePeriod,
    datedBy: figurePeriod === "" ? "" : fieldShown(dating, choice.datedBy),
    /** The year before a year is the one before it. */
    against: figurePeriod === "year" ? "" : choice.against,
    /** What the figures may be set to reach: a number, or a duration. */
    takesGoal,
    inDurations,
    /** The goal as read: null for none, undefined for what is no number. */
    goal: takesGoal ? typedGoal(choice.goal, inDurations, locale) : null,
    ordering,
    orderedBy: fieldShown(ordering, choice.orderBy),
    binnable,
    binField: fieldShown(binnable, choice.binned),
    groupFields,
    grouped,
    seriesFields,
    series,
    chartGroups: groupsBy(grouped) && (!series || groupsBy(series)),
    /** A measure that reads a field, on a table that has none it can read. */
    nothingToMeasure: measure !== "count_all" && measurable.length === 0,
    noSecondToMeasure:
      second !== "" && second !== "count_all" && secondFields.length === 0,
    /** Dates are grouped by day, or by more: a week, a month, a year. */
    dated: givesDates(grouped),
    seriesDated: givesDates(series),
    ordered,
    /** How many categories: of shares, when the rest is one more of them. */
    counted: ordered || choice.chartType === "pie",
    /** Series that add up stand one on another, or side by side. */
    stackable: ordered && Boolean(series) && aggregateAddsUp(measure),
    embedded: embeddedViewId(views ?? [], choice.viewId),
    /** The view a figure is filtered by, as its list shows it. */
    filterView: filterViewId(views, choice.viewId),
    /**
     * The widget's view is not one its lists hold: deleted since, someone's
     * own, or a form. Saved, the widget reads what the list shows instead.
     */
    viewGone:
      views !== null &&
      choice.viewId !== "" &&
      !views.some((view) => view.id === choice.viewId),
    /**
     * The extension the list shows; none on an instance that holds none,
     * nor when the widget draws one that is gone.
     */
    extension,
    /** The extension the widget draws, when this instance lacks it. */
    extensionGone,
  };
}

export type WidgetShown = ReturnType<typeof shownChoices>;

/** What is kept of a table's name in a title, however long the rest is. */
const TABLE_CHARS = 20;

/**
 * The title a widget takes when none is given: what it shows, in the words
 * of its table, its fields and its view.
 */
export function suggestedTitle(
  choice: WidgetChoice,
  shown: WidgetShown,
  names: {
    table: string;
    columns: readonly CatalogColumn[];
    views: ReadonlyArray<{ id: string; name: string }>;
    /** The measure, as its list names it. */
    measure: string;
    /** "Orders by Stage", in the reader's language. */
    by: (table: string, field: string) => string;
  },
): string {
  const labelOf = (name: string) =>
    names.columns.find((column) => column.name === name)?.label ?? "";
  const beside = (first: string, second: string) =>
    [first, second].filter(Boolean).join(" · ");
  // What tells it from the others of its table is said whole: a long name of
  // the table gives way to it.
  const ofTable = (worded: (table: string) => string) => {
    // A letter in its place: the spaces around it count.
    const room = NAME_CHARS + 1 - onOneLine(worded("a")).length;
    return tidyLabel(
      worded(cutTo(names.table, Math.max(TABLE_CHARS, room)).trimEnd()),
    );
  };
  if (choice.kind === "text") return "";
  if (choice.kind === "view_embed") {
    const view = names.views.find((item) => item.id === shown.embedded);
    return ofTable((table) => beside(table, view?.name ?? ""));
  }
  if (choice.kind === "extension") {
    return tidyLabel(
      beside(shown.extension?.name ?? shown.extensionGone ?? "", names.table),
    );
  }
  if (choice.kind === "chart" && choice.chartType === "histogram") {
    return ofTable((table) => beside(table, labelOf(shown.binField)));
  }
  if (choice.kind === "metric") {
    return tidyLabel(
      shown.measure === "count_all"
        ? names.table
        : beside(names.measure, labelOf(shown.measured)),
    );
  }
  return ofTable((table) => names.by(table, labelOf(shown.grouped)));
}

/** Whether the widget can be saved as its lists show it. */
export function widgetSavable(
  choice: WidgetChoice,
  shown: WidgetShown,
): boolean {
  if (choice.kind === "view_embed") return true;
  // Its title is what it says first: none is made up for it.
  if (choice.kind === "text") return choice.title.trim() !== "";
  if (choice.kind === "extension") {
    return shown.extension !== undefined || shown.extensionGone !== null;
  }
  if (choice.kind === "chart" && choice.chartType === "histogram") {
    return shown.binnable.length > 0;
  }
  if (shown.nothingToMeasure || shown.noSecondToMeasure) return false;
  if (shown.goal === undefined) return false;
  if (shown.byLast && shown.ordering.length === 0) return false;
  return choice.kind === "metric" || shown.chartGroups;
}

/** The settings a widget is saved with, as its lists show them. */
export function widgetConfig(
  choice: WidgetChoice,
  shown: WidgetShown,
  columns: readonly CatalogColumn[],
): Record<string, unknown> {
  const { tableId, period } = choice;
  const view = shown.filterView ? { viewId: shown.filterView } : {};
  // Counting rows needs no field; any other measure reads one.
  const measured =
    shown.measure === "count_all" ? {} : { column: shown.measured };
  const goalName = choice.goalName.trim();
  const aim = shown.goal
    ? { goal: shown.goal, ...(goalName === "" ? {} : { goalName }) }
    : {};
  switch (choice.kind) {
    case "metric":
      return {
        tableId,
        // A figure names a field even when it counts rows.
        column: shown.measured || fieldShown(columns, choice.column),
        fn: shown.measure,
        ...(shown.byLast ? { orderBy: shown.orderedBy } : {}),
        ...(shown.figurePeriod === ""
          ? {}
          : {
              datedBy: shown.datedBy,
              period: shown.figurePeriod,
              ...(shown.against === "year_before"
                ? { against: shown.against }
                : {}),
              ...(choice.rise === "" ? {} : { rise: choice.rise }),
            }),
        ...aim,
        ...view,
      };
    case "chart": {
      if (choice.chartType === "histogram") {
        return {
          tableId,
          chartType: choice.chartType,
          column: shown.binField,
          bins: Number(choice.bins),
          ...view,
        };
      }
      const limit = categoriesAsked(choice.shown, MAX_CHART_CATEGORIES);
      return {
        tableId,
        groupBy: shown.grouped,
        chartType: choice.chartType,
        fn: shown.measure,
        ...measured,
        ...(shown.second ? { secondFn: shown.second } : {}),
        ...(shown.secondMeasured ? { secondColumn: shown.secondMeasured } : {}),
        ...(shown.series ? { seriesBy: shown.series } : {}),
        ...(shown.dated && period !== "day" ? { period } : {}),
        ...(shown.ordered && choice.byValue ? { order: "value" } : {}),
        ...(shown.counted && limit !== null ? { limit } : {}),
        ...(shown.stackable && choice.sideBySide ? { sideBySide: true } : {}),
        ...aim,
        ...view,
      };
    }
    case "pivot":
      return {
        tableId,
        rowsBy: shown.grouped,
        ...(shown.dated && period !== "day" ? { rowsPeriod: period } : {}),
        ...(shown.series ? { columnsBy: shown.series } : {}),
        ...(shown.series && shown.seriesDated && choice.columnsPeriod !== "day"
          ? { columnsPeriod: choice.columnsPeriod }
          : {}),
        fn: shown.measure,
        ...measured,
        ...view,
      };
    case "view_embed":
      return { tableId, viewId: shown.embedded };
    case "text": {
      const text = choice.text.trim();
      return text === "" ? {} : { text };
    }
    case "extension":
      // One that is gone is kept as it was, its texts too: which of them
      // it asks for is not known here.
      if (shown.extensionGone !== null) {
        return {
          extensionId: shown.extensionGone,
          tableId,
          viewId: shown.embedded,
          options: choice.options,
        };
      }
      return {
        extensionId: shown.extension?.id ?? "",
        tableId,
        viewId: shown.embedded,
        // The options the extension shown asks for, those typed: what was
        // typed for another extension's stays in the form and is not saved.
        options: Object.fromEntries(
          (shown.extension?.options ?? []).flatMap(({ key }) => {
            const typed = ownValue(choice.options, key)?.trim();
            return typed ? [[key, typed]] : [];
          }),
        ),
      };
  }
}
