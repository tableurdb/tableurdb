import { endField, startField } from "./dated-views";
import { laneField, linksAbove, stackField } from "./field-roles";
import type { ViewConfig } from "./view-config";

/**
 * Which fields a view places its rows by, worked out here once: the app asks
 * it to draw a map's points and a list's lines, the server to say of a view
 * that one of them is hidden from who reads it.
 */
type PlacingField = Parameters<typeof stackField>[1][number] &
  Parameters<typeof startField>[1][number] & {
    relation?: { targetTableId: string } | null;
  };

/**
 * The link a list nests by: the one its view chose, or the table's first
 * where it never chose. Empty, or gone since, it nests by none.
 */
export function parentField(
  config: Pick<ViewConfig, "parentColumn">,
  parents: readonly { name: string }[],
): string | undefined {
  const chosen = config.parentColumn ?? parents[0]?.name;
  return parents.find((column) => column.name === chosen)?.name;
}

/** What a map reads its places from. */
export type MapPlaces<Field = PlacingField> = {
  /** The table's place fields, and its number fields. */
  places: Field[];
  numbers: Field[];
  /** The place field read, when one is. */
  place: string | undefined;
  /** Otherwise two numbers: chosen, or found by name. */
  latitude: string | undefined;
  longitude: string | undefined;
};

/**
 * The fields a map reads its places from. A place field first: the one
 * the view chose, or the table's first as long as the view chose no
 * numbers. Otherwise two number fields, chosen or found by name.
 */
export function placeFields<Field extends PlacingField>(
  config: Pick<
    ViewConfig,
    "placeColumn" | "latitudeColumn" | "longitudeColumn"
  >,
  columns: readonly Field[],
): MapPlaces<Field> {
  const places = columns.filter((column) => column.fieldType === "place");
  const numbers = columns.filter((column) => column.kind === "number");
  const place =
    places.find((column) => column.name === config.placeColumn)?.name ??
    (config.latitudeColumn || config.longitudeColumn
      ? undefined
      : places[0]?.name);
  if (place) {
    return {
      places,
      numbers,
      place,
      latitude: undefined,
      longitude: undefined,
    };
  }
  return {
    places,
    numbers,
    place: undefined,
    latitude:
      config.latitudeColumn ??
      numbers.find((column) => /lat/i.test(column.name))?.name,
    longitude:
      config.longitudeColumn ??
      numbers.find((column) => /lon|lng/i.test(column.name))?.name,
  };
}

/**
 * The fields a view places its rows by, among `columns`, those its page is
 * given: a kanban's columns and lanes, the dates of a calendar or a timeline,
 * a map's places, the row a list draws each one under. None for the others,
 * which draw their rows one after the other.
 */
export function placingFields(
  view: { viewType: string; config: ViewConfig },
  columns: readonly PlacingField[],
  tableId: string,
): string[] {
  return namesOf(view, columns, tableId).filter((name) => name !== undefined);
}

function namesOf(
  { viewType, config }: Parameters<typeof placingFields>[0],
  columns: readonly PlacingField[],
  tableId: string,
): (string | undefined)[] {
  switch (viewType) {
    case "kanban":
      return [stackField(config, columns), laneField(config, columns)].map(
        (field) => field?.name,
      );
    case "calendar":
    case "timeline":
      return [startField(config, columns), endField(config, columns)].map(
        (field) => field?.name,
      );
    case "map": {
      const { place, latitude, longitude } = placeFields(config, columns);
      return [place, latitude, longitude];
    }
    case "list":
      return [parentField(config, linksAbove(columns, tableId))];
    default:
      return [];
  }
}
