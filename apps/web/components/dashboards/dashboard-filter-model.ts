/**
 * What a dashboard's filters (ADR 0253) are drawn from: the fields each
 * stands for, how one is chosen in, and what the page's address keeps of
 * the choices.
 */
import {
  chartPeriodSchema,
  choiceFits,
  type DashboardChoice,
  type DashboardChoices,
  dashboardChoiceSchema,
  type DashboardFilter,
  filteredField,
  type FilterFamily,
  filterHolds,
  followsDates,
  type KeptChoices,
  MAX_CHOSEN_VALUES,
  MAX_DASHBOARD_FILTERS,
  sharedFamily,
} from "@tableurdb/core";
import { z } from "zod";
import type { CatalogColumn, CatalogTable } from "../../lib/types";

/**
 * The choices in an address, by filter. One that does not read is left out,
 * never an error: an address is typed, cut, and kept for years.
 */
export const dashboardSearchSchema = z.object({
  filters: z
    .record(z.string(), z.unknown())
    .transform((written): DashboardChoices | undefined => {
      const read = Object.entries(written)
        .slice(0, MAX_DASHBOARD_FILTERS)
        .flatMap(([id, value]) => {
          const choice = dashboardChoiceSchema.safeParse(value);
          return choice.success ? [[id, choice.data] as const] : [];
        });
      return read.length > 0 ? Object.fromEntries(read) : undefined;
    })
    .optional()
    .catch(undefined),
  /** What its reader asks the dates of its groups to be (ADR 0300). */
  dates: chartPeriodSchema.optional().catch(undefined),
});
/** What a dashboard's reader chose, as the page's address keeps it. */
export type DashboardSearch = z.infer<typeof dashboardSearchSchema>;

/** The choices once one is made, or taken back; none leaves the address bare. */
export function withChoice(
  choices: DashboardChoices,
  id: string,
  choice: DashboardChoice | undefined,
): DashboardChoices | undefined {
  const next = Object.fromEntries([
    ...Object.entries(choices).filter(([other]) => other !== id),
    ...(choice ? [[id, choice] as const] : []),
  ]);
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * A table a dashboard reads: as its reader's catalog holds it, or as a public
 * link tells it.
 */
export type ReadTable = { id: string; columns: readonly CatalogColumn[] };

/** The fields of the table a widget reads, as far as its reader is shown. */
export function widgetColumns(
  widget: { config: Readonly<Record<string, unknown>> },
  tables: readonly ReadTable[] | undefined,
): readonly CatalogColumn[] {
  return tables?.find(({ id }) => id === widget.config.tableId)?.columns ?? [];
}

/** Whether what a dashboard draws groups dates: their detail may be chosen. */
export function detailOffered(
  widgets: ReadonlyArray<{ kind: string; config: Record<string, unknown> }>,
  tables: readonly ReadTable[] | undefined,
): boolean {
  return widgets.some((widget) =>
    followsDates(widget, widgetColumns(widget, tables)),
  );
}

/** A field of a table a filter reads. */
export type FilterPlace = { table: ReadTable; column: CatalogColumn };

/** The fields a filter reads that are there to read. */
export function placesOf(
  filter: Pick<DashboardFilter, "fields">,
  tables: readonly ReadTable[],
): FilterPlace[] {
  return filter.fields.flatMap((field) => {
    const table = tables.find((item) => item.id === field.tableId);
    const column = table?.columns.find((item) => item.name === field.column);
    return table && column ? [{ table, column }] : [];
  });
}

/** How a filter is chosen in; null when none of its fields is there. */
export function familyOfPlaces(
  places: readonly FilterPlace[],
): FilterFamily | null {
  return sharedFamily(places.map(({ column }) => filteredField(column)));
}

/**
 * Whether a choice an automation keeps no longer stands, which stops it (ADR
 * 0309): its filter is gone, or without a field it was made on, it is no
 * longer chosen in so, or none of the options chosen is left.
 */
export function choiceLost(
  filter: DashboardFilter | undefined,
  { choice, fields }: KeptChoices[string],
  tables: readonly ReadTable[],
): boolean {
  const places = placesOf(filter ?? { fields: [] }, tables);
  const family = familyOfPlaces(places);
  if (
    !filterHolds(filter, fields) ||
    placesOf({ fields }, tables).length < fields.length ||
    !choiceFits(family, choice)
  ) {
    return true;
  }
  if (family !== "options" || !("values" in choice)) return false;
  const offered = optionsOffered(places);
  return !choice.values.some((value) =>
    offered.some(({ name }) => name === value),
  );
}

/** The fields of a table that one choice reads along with these. */
export function columnsAlong(
  table: Pick<CatalogTable, "columns">,
  others: readonly CatalogColumn[],
): CatalogColumn[] {
  return table.columns.filter(
    (column) =>
      sharedFamily([...others, column].map((item) => filteredField(item))) !==
      null,
  );
}

/** The options of all these fields, each once, as the first field has it. */
export function optionsOffered(
  places: readonly FilterPlace[],
): Array<{ name: string; color?: string | undefined }> {
  const offered = new Map<string, { name: string; color?: string }>();
  for (const { column } of places) {
    const { options = [] } = column.config as {
      options?: Array<{ name: string; color?: string }>;
    };
    for (const option of options) {
      if (!offered.has(option.name)) offered.set(option.name, option);
    }
  }
  return [...offered.values()];
}

/** The values chosen once one is picked, or unpicked: no more than are kept. */
export function toggled(values: readonly string[], value: string): string[] {
  if (values.includes(value)) return values.filter((item) => item !== value);
  return values.length < MAX_CHOSEN_VALUES ? [...values, value] : [...values];
}

/** A filter being written: its field of each table, by the table's id. */
export type FilterDraft = {
  id: string;
  label: string;
  fields: Readonly<Record<string, string>>;
};

export function draftOf(filter: DashboardFilter): FilterDraft {
  return {
    id: filter.id,
    label: filter.label,
    fields: Object.fromEntries(
      filter.fields.map(({ tableId, column }) => [tableId, column]),
    ),
  };
}

/** A filter as written; none while it reads no field. */
export function filterOf(
  draft: FilterDraft,
  suggested: string,
): DashboardFilter | undefined {
  const fields = Object.entries(draft.fields).flatMap(([tableId, column]) =>
    column ? [{ tableId, column }] : [],
  );
  const label = draft.label.trim() || suggested;
  return fields.length > 0 && label
    ? { id: draft.id, label, fields }
    : undefined;
}

/**
 * The draft once a field is chosen in a table. The first one chosen brings
 * with it, in the tables not chosen in yet, the field of the same label that
 * is chosen the same way: a date called "Due" is, more often than not, the
 * "Due" of the table beside it.
 */
export function withField(
  draft: FilterDraft,
  tables: readonly Pick<CatalogTable, "id" | "columns">[],
  tableId: string,
  name: string,
): FilterDraft {
  const fields = { ...draft.fields, [tableId]: name };
  const first = Object.values(draft.fields).every((column) => !column);
  const chosen = tables
    .find((table) => table.id === tableId)
    ?.columns.find((column) => column.name === name);
  if (!first || !chosen) return { ...draft, fields };
  const family = sharedFamily([filteredField(chosen)]);
  for (const table of tables) {
    if (table.id === tableId) continue;
    const alike = table.columns.find(
      (column) =>
        column.label.toLowerCase() === chosen.label.toLowerCase() &&
        sharedFamily([chosen, column].map((item) => filteredField(item))) ===
          family,
    );
    if (alike) fields[table.id] = alike.name;
  }
  return { ...draft, fields };
}

/** A new filter's name in the address: short, and none of those there. */
export function freshFilterId(taken: readonly string[]): string {
  for (;;) {
    const id = crypto.randomUUID().slice(0, 8);
    if (!taken.includes(id)) return id;
  }
}
