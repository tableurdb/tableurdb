/**
 * What a group of a figure chooses in its dashboard's filters (ADR 0301): a bar
 * pressed, or the name of a line, keeps the whole dashboard to its rows, where
 * a filter reads the field the groups are of.
 */
import {
  type ChartPeriod,
  choiceOfGroup,
  choicePressed,
  type DashboardChoice,
  type DashboardChoices,
  type DashboardFilter,
  filteredField,
  ownValue,
  type WeekStart,
} from "@tableurdb/core";
import {
  placesOf,
  type ReadTable,
  widgetColumns,
} from "./dashboard-filter-model";

export type FigurePick = {
  /** The filter it chooses in, by the name its reader sees. */
  filter: string;
  /** It is what is chosen there: pressed again, it is taken off. */
  chosen: boolean;
  toggle: () => void;
};

/** What the group `key` of a field chooses; none where no filter reads it. */
export type FigurePicks = (
  column: string | undefined,
  key: string | null | undefined,
  span?: ChartPeriod | null,
) => FigurePick | undefined;

/** The settings of a widget that name what its groups are made of. */
const GROUPING = ["groupBy", "seriesBy", "rowsBy", "columnsBy"] as const;

/** None where no filter of the dashboard reads what the widget groups by. */
export function figurePicks(input: {
  widget: { config: Readonly<Record<string, unknown>> };
  tables: readonly ReadTable[] | undefined;
  filters: readonly DashboardFilter[];
  choices: DashboardChoices;
  /** The reader's day and week: "this month" is chosen by its name. */
  today: string;
  weekStart: WeekStart;
  onChoose: (id: string, choice: DashboardChoice | undefined) => void;
}): FigurePicks | undefined {
  const { widget, tables = [], filters, choices, onChoose } = input;
  const { tableId } = widget.config;
  const columns = widgetColumns(widget, tables);
  const reading = (name: string) =>
    filters.filter(({ fields }) =>
      fields.some(
        (field) => field.tableId === tableId && field.column === name,
      ),
    );
  const grouping = GROUPING.map((key) => widget.config[key]);
  if (!columns.some(({ name }) => grouping.includes(name) && reading(name)[0]))
    return undefined;
  return (name, key, span) => {
    const column = columns.find((one) => one.name === name);
    if (!column || key === undefined) return undefined;
    for (const { id, label, fields } of reading(column.name)) {
      const field = filteredField(column);
      const group = choiceOfGroup(
        placesOf({ fields }, tables).map((place) =>
          filteredField(place.column),
        ),
        field,
        key,
        span ?? undefined,
      );
      if (!group) continue;
      const { choice, chosen } = choicePressed(
        group,
        ownValue(choices, id),
        field,
        input,
      );
      return {
        filter: label,
        chosen,
        toggle: () => onChoose(id, chosen ? undefined : choice),
      };
    }
    return undefined;
  };
}

/**
 * What tells each line of a table of groups from the others, by its key: read
 * again with fewer lines, the one that holds the keyboard stays the same. Two
 * may bear one name, and the bins of a histogram have none.
 */
export function lineKeys(
  keys: ReadonlyArray<string | null | undefined>,
): string[] {
  const seen = new Map<string, number>();
  return keys.map((key) => {
    const name = key === undefined ? "others" : JSON.stringify(key);
    const before = seen.get(name) ?? 0;
    seen.set(name, before + 1);
    return before === 0 ? name : `${name} ${before}`;
  });
}
