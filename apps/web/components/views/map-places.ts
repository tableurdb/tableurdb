import { ceilingOf, type FilterGroup, type MapPlaces } from "@tableurdb/core";

/** A map shows the places of this many rows at most, and says so past it. */
export const MAP_CEILING = ceilingOf("display.map_places");

/**
 * What a map says instead of an empty sheet, as the kanban and the
 * calendar do: no notice once it knows where its places are; otherwise,
 * to add a place field where the table has nothing to read, or to choose.
 */
export function mapNotice(
  found: Pick<
    MapPlaces,
    "places" | "numbers" | "place" | "latitude" | "longitude"
  >,
): "add-fields" | "choose-fields" | null {
  if (found.place || (found.latitude && found.longitude)) return null;
  return found.places.length === 0 && found.numbers.length < 2
    ? "add-fields"
    : "choose-fields";
}

/**
 * The rows that have a place: the place field filled, or both coordinates
 * set and on the globe. A map reads only those, so a table of many rows
 * without a place does not hide the ones that have one.
 */
export function placeFilter(
  found: Pick<MapPlaces, "place" | "latitude" | "longitude">,
): FilterGroup | undefined {
  if (found.place) {
    return {
      conjunction: "and",
      conditions: [{ column: found.place, op: "is_not_empty" }],
    };
  }
  if (!found.latitude || !found.longitude) return undefined;
  return {
    conjunction: "and",
    conditions: [
      { column: found.latitude, op: "is_between", value: ["-90", "90"] },
      { column: found.longitude, op: "is_between", value: ["-180", "180"] },
    ],
  };
}
