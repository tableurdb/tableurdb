/**
 * What the dates of a dashboard are grouped by, when its reader asks for
 * another detail than its widgets are set to (ADR 0300). As what is chosen in
 * its filters, it is the reader's: it stands in the page's address, and
 * nothing of it is kept.
 */
import type { ChartPeriod } from "./dashboards";
import type { FilterKind } from "./filter";

type Widget = { kind: string; config: object };
/** The fields of a widget's table, by what they hold. */
type Fields = ReadonlyArray<{ name: string; kind: FilterKind }>;

/** The setting the reader's choice takes the place of; none without a date. */
function datesSetting(
  { kind, config }: Widget,
  fields: Fields,
): "period" | "rowsPeriod" | "columnsPeriod" | undefined {
  const settings = config as Readonly<Record<string, unknown>>;
  const dated = (key: string) =>
    fields.some(
      (field) =>
        field.name === settings[key] &&
        (field.kind === "date" || field.kind === "datetime"),
    );
  if (kind === "chart") {
    return settings.chartType !== "funnel" && dated("groupBy")
      ? "period"
      : undefined;
  }
  const lines = dated("rowsBy");
  // Dates both ways, years by their months say, are read one with the other.
  if (lines === dated("columnsBy")) return undefined;
  return lines ? "rowsPeriod" : "columnsPeriod";
}

/** Whether a widget groups dates by what its reader asks. */
export function followsDates(widget: Widget, fields: Fields): boolean {
  return datesSetting(widget, fields) !== undefined;
}

/**
 * The widget as its reader asks to see its dates: itself where it is set so,
 * or groups none. The goal of a month is none of a week's: it goes.
 */
export function widgetByDates<W extends Widget>(
  widget: W,
  dates: ChartPeriod | undefined,
  fields: Fields,
): W {
  const setting = dates && datesSetting(widget, fields);
  const settings = widget.config as Readonly<Record<string, unknown>>;
  if (!setting || dates === (settings[setting] ?? "day")) return widget;
  const { goal: _goal, goalName: _goalName, ...config } = settings;
  return { ...widget, config: { ...config, [setting]: dates } };
}
