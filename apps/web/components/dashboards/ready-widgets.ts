import {
  canGroupBy,
  cutTo,
  type Locale,
  NAME_CHARS,
  tidyLabel,
  widgetSize,
} from "@tableurdb/core";
import { numberFormatOf } from "../../lib/format";
import type { CatalogColumn } from "../../lib/types";
import {
  choiceOf,
  shownChoices,
  suggestedTitle,
  widgetConfig,
  type WidgetChoice,
  type WidgetDraft,
} from "./widget-form-model";

/** The figures a dashboard starts with: one line of its twelve columns. */
const FIGURES = 4;
/** The charts under them, two a line. */
const CHARTS = 6;
/** The people drawn, those with the most rows first. */
const PEOPLE = 10;

type Placed = WidgetDraft & { x: number; y: number; w: number; h: number };

/** What the titles of the widgets are written with, in their maker's words. */
export type TitleWords = {
  measure: (fn: string) => string;
  by: (table: string, field: string) => string;
};

/** The rollups that a sum over the rows says something of: they add up. */
const ADDED_UP: ReadonlySet<string> = new Set(["count", "counta", "sum"]);

/** The fields a mean says more of than a sum: marks, shares, and means. */
function averaged(column: CatalogColumn): boolean {
  const rolledUp = column.computed?.fn;
  return (
    column.fieldType === "rating" ||
    numberFormatOf(column)?.style === "percent" ||
    (rolledUp != null && !ADDED_UP.has(rolledUp))
  );
}

/** `id`, `region_id`, `regionId`: what a row is known by, here or elsewhere. */
const KEY_NAME = /(?:^|[\s_-])id$|[a-z]I[dD]$/;

/**
 * A number that names a row, or a year: one its author, or its client's
 * database, has no thousands told apart in (1001, not 1 001).
 */
function namesRows({ fieldType, isPrimary, label, config }: CatalogColumn) {
  return (
    fieldType === "autonumber" ||
    isPrimary ||
    config.number?.thousands === false ||
    KEY_NAME.test(label) ||
    label === "ID"
  );
}

/** A number of its row to add up or to average, which its table's engine holds. */
function measured(column: CatalogColumn): boolean {
  return column.kind === "number" && !column.controlPlane && !namesRows(column);
}

/** How the rows are shared out by a field of few values; null for another. */
function sharedBy(column: CatalogColumn): Partial<WidgetChoice> | null {
  const groupBy = column.name;
  switch (column.fieldType) {
    case "single_select":
    case "row_state":
    case "rating":
      return { groupBy };
    case "multi_select":
      return { groupBy, byValue: true };
    case "boolean":
      return { groupBy, chartType: "pie" };
    case "user":
    case "created_by":
      return { groupBy, byValue: true, shown: String(PEOPLE) };
    default:
      return null;
  }
}

/**
 * The date that says when a row came: when it was made, or its first date.
 * Never when it last changed, which says it of none.
 */
function datedBy(columns: readonly CatalogColumn[]): CatalogColumn | undefined {
  return (
    columns.find((column) => column.fieldType === "created_time") ??
    columns.find(
      ({ kind, fieldType }) =>
        (kind === "date" || kind === "datetime") &&
        fieldType !== "last_modified_time",
    )
  );
}

/** What each widget draws, the most telling first. */
function choicesFor(fields: readonly CatalogColumn[]): {
  figures: Array<Partial<WidgetChoice>>;
  charts: Array<Partial<WidgetChoice>>;
} {
  // One that computes nothing any more would draw nothing.
  const columns = fields.filter(({ error }) => !error);
  const grouping = columns.filter((column) => canGroupBy(column));
  const numbers = columns.filter(measured);
  const date = datedBy(grouping);
  return {
    figures: [
      {},
      ...numbers.map((column) => ({
        column: column.name,
        fn: averaged(column) ? "avg" : "sum",
      })),
    ],
    charts: [
      ...(date
        ? [{ groupBy: date.name, chartType: "line", period: "month" } as const]
        : []),
      ...grouping.flatMap((column) => sharedBy(column) ?? []),
      // How a number spreads, once what shares the rows out is drawn.
      ...numbers
        .filter(({ fieldType }) => fieldType !== "rating")
        .map(({ name }) => ({ chartType: "histogram", binned: name }) as const),
    ],
  };
}

/** What a dashboard made from a table is called: as it is, if none is yet. */
export function readyName(
  table: string,
  taken: ReadonlyArray<{ name: string }>,
): string {
  const names = new Set(taken.map(({ name }) => name));
  const wanted = tidyLabel(table);
  let name = wanted;
  for (let index = 2; names.has(name); index += 1) {
    const place = ` (${String(index)})`;
    name = `${cutTo(wanted, NAME_CHARS - place.length).trimEnd()}${place}`;
  }
  return name;
}

/**
 * The widgets a dashboard starts with when it is made from a table: how many
 * rows it has and what its numbers come to, then its rows by month, by each
 * list, and by person. Each is one the widget's own form would save, to be
 * changed there: what fits a table is seen better than asked (ADR 0306).
 */
export function readyWidgets(
  table: { id: string; name: string; columns: readonly CatalogColumn[] },
  words: TitleWords,
  locale: Locale,
): Placed[] {
  // A figure names a field, even one that counts rows.
  if (table.columns.length === 0) return [];
  const draft = (
    kind: "metric" | "chart",
    chosen: Partial<WidgetChoice>,
  ): WidgetDraft => {
    const choice = { ...choiceOf(null, table.id), kind, ...chosen };
    const shown = shownChoices(choice, table.columns, null, [], locale);
    const title = suggestedTitle(choice, shown, {
      table: table.name,
      columns: table.columns,
      views: [],
      measure: words.measure(shown.measure),
      by: words.by,
    });
    return { kind, title, config: widgetConfig(choice, shown, table.columns) };
  };
  const { figures, charts } = choicesFor(table.columns);
  const lined = (drafts: WidgetDraft[], from: number): Placed[] =>
    drafts.map((made, index) => {
      const { w, h } = widgetSize(made);
      const aLine = Math.floor(12 / w);
      return {
        ...made,
        x: (index % aLine) * w,
        y: from + Math.floor(index / aLine) * h,
        w,
        h,
      };
    });
  const top = lined(
    figures.slice(0, FIGURES).map((chosen) => draft("metric", chosen)),
    0,
  );
  const under = Math.max(0, ...top.map(({ y, h }) => y + h));
  return [
    ...top,
    ...lined(
      charts.slice(0, CHARTS).map((chosen) => draft("chart", chosen)),
      under,
    ),
  ];
}
