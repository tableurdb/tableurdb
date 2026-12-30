/**
 * What an automation chooses of a dashboard's filters (ADR 0309): held to the
 * filters its author is shown, and said in words beside the figures.
 */
import {
  AppError,
  choiceFits,
  type ChoiceSaid,
  chosenCondition,
  type DashboardChoice,
  type DashboardChoices,
  type DashboardFilter,
  dayInZone,
  describeColumns,
  type EngineCatalog,
  type FilteredField,
  filterHolds,
  formatDays,
  type KeptChoices,
  ownValue,
  periodDays,
  selectOptionNames,
  sharedFamily,
  yesOrNo,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { type Reader, readerEngine } from "./data/acl.js";
import { addNames } from "./data/people-named.js";
import { rowTitles } from "./data/rows.js";
import type { MessageStyle } from "./message-values.js";

type Asking = {
  db: Database;
  reader: Reader;
  style: MessageStyle;
  /** The zone "last week" is read in, as the figures are. */
  timeZone: string;
};

/** A field a filter reads, and its table. */
type Place = { engine: EngineCatalog; field: FilteredField };

/** A table's fields, as a filter knows them. */
export function fieldsChosenIn(engine: EngineCatalog): FilteredField[] {
  const described = new Map(
    describeColumns(engine).map((column) => [column.name, column]),
  );
  return engine.table.columns.flatMap(({ name, fieldType, relation }) => {
    const reads = described.get(name);
    return reads
      ? [
          {
            name,
            fieldType,
            kind: reads.kind,
            noCompare: reads.noCompare,
            targetTableId: relation?.targetTableId,
          },
        ]
      : [];
  });
}

/** A choice as it stands: what is left of it, and what says it. */
type ChoiceRead = {
  choice: DashboardChoice;
  said: string[];
  /** As the dashboard's address gives it, where that is not the same. */
  address?: DashboardChoice;
};

/** The options chosen that one of the fields still has. */
function optionsLeft(
  places: readonly Place[],
  values: readonly string[],
): ChoiceRead {
  const offered = new Set(
    places.flatMap(({ engine, field }) =>
      selectOptionNames(
        engine.table.columns.find(({ name }) => name === field.name)?.config ??
          {},
      ),
    ),
  );
  const left = values.filter((value) => offered.has(value));
  return { choice: { values: left }, said: left };
}

/** The people chosen who still have an account; "Me" is whoever reads. */
async function peopleLeft(
  { db, reader }: Asking,
  values: readonly string[],
): Promise<ChoiceRead> {
  const ids = values.map((value) => (value === "me" ? reader.userId : value));
  const names = new Map<string, string>();
  await addNames(db, names, ids);
  const left = [...new Set(ids)].filter((id) => names.has(id));
  return {
    choice: { values: left },
    said: left.map((id) => names.get(id) ?? id),
  };
}

/** The rows chosen that whoever reads is shown, by what names each. */
async function rowsLeft(
  { db, reader }: Asking,
  tableId: string,
  values: readonly string[],
): Promise<ChoiceRead> {
  const { engine } = await readerEngine(db, tableId, reader);
  const titles = engine.readable(tableId)
    ? await rowTitles(db, engine, values)
    : new Map<string, string>();
  const left = values.filter((id) => titles.has(id));
  return {
    choice: { values: left },
    said: left.map((id) => titles.get(id) ?? id),
  };
}

async function choiceRead(
  asking: Asking,
  places: readonly [Place, ...Place[]],
  choice: DashboardChoice,
): Promise<ChoiceRead> {
  const { locale } = asking.style;
  const [{ engine, field }] = places;
  if ("checked" in choice) {
    return { choice, said: [yesOrNo(choice.checked, locale)] };
  }
  if ("text" in choice) {
    return { choice, said: [choice.whole ? choice.text : `…${choice.text}…`] };
  }
  if ("values" in choice) {
    const { values } = choice;
    if (field.kind === "user" || field.kind === "users") {
      return peopleLeft(asking, values);
    }
    return field.kind === "links" && field.targetTableId !== undefined
      ? rowsLeft(asking, field.targetTableId, values)
      : optionsLeft(places, values);
  }
  if (!("period" in choice)) {
    return { choice, said: [formatDays(choice, locale)] };
  }
  const today = dayInZone(new Date(), asking.timeZone);
  const days = periodDays(field, choice, today, engine.weekStart);
  // "Last week" is another one to whoever opens the address the week after.
  return days
    ? { choice, said: [formatDays(days, locale)], address: days }
    : { choice, said: [] };
}

export type ChoicesRead = {
  /** What is left of the choices, by which the figures are read. */
  choices: DashboardChoices;
  said: ChoiceSaid[];
  /** What the dashboard's address says of them. */
  address: DashboardChoices;
};

/**
 * The choices an automation makes, each held to what is left of it. One whose
 * filter lost a field it was made on, is no longer chosen in so (a field was
 * converted), or that names nothing there any more, is
 * refused: the figures sent would be of every row, to those who were to read
 * some, or zeros nobody would doubt.
 */
export async function choicesRead(
  asking: Asking,
  filters: readonly DashboardFilter[],
  kept: KeptChoices,
  tables: ReadonlyMap<
    string,
    { engine: EngineCatalog; fields: readonly FilteredField[] }
  >,
): Promise<ChoicesRead> {
  const choices: Record<string, DashboardChoice> = {};
  const address: Record<string, DashboardChoice> = {};
  const said: ChoiceSaid[] = [];
  // In the order the dashboard shows them.
  for (const { id, label, fields } of filters) {
    const made = ownValue(kept, id);
    if (!made) continue;
    const placeOf = ({
      tableId,
      column,
    }: DashboardFilter["fields"][number]) => {
      const table = tables.get(tableId);
      const field = table?.fields.find(({ name }) => name === column);
      return table && field && chosenCondition(field, made.choice)
        ? [{ engine: table.engine, field }]
        : [];
    };
    const [first, ...others] = fields.flatMap(placeOf);
    if (
      !first ||
      !choiceFits(
        sharedFamily([first, ...others].map(({ field }) => field)),
        made.choice,
      ) ||
      !filterHolds({ fields }, made.fields) ||
      made.fields.some((field) => placeOf(field).length === 0)
    ) {
      continue;
    }
    const read = await choiceRead(asking, [first, ...others], made.choice);
    if (read.said.length === 0) continue;
    choices[id] = read.choice;
    address[id] = read.address ?? read.choice;
    said.push({ filter: label, chosen: read.said });
  }
  if (said.length < Object.keys(kept).length) {
    throw new AppError("dashboard_filter_gone");
  }
  return { choices, said, address };
}
