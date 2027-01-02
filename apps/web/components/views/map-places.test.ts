import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { mapNotice, placeFilter } from "./map-places";

const column = (name: string, kind: string, fieldType = kind) =>
  ({ name, kind, fieldType }) as unknown as CatalogColumn;

const numbers = [
  column("latitude", "number"),
  column("lng", "number"),
  column("altitude", "number"),
];
const where = column("where", "text", "place");

describe("placeFilter", () => {
  it("keeps the rows whose two coordinates are on the globe", () => {
    expect(
      placeFilter({ place: undefined, latitude: "lat", longitude: "lon" }),
    ).toEqual({
      conjunction: "and",
      conditions: [
        { column: "lat", op: "is_between", value: ["-90", "90"] },
        { column: "lon", op: "is_between", value: ["-180", "180"] },
      ],
    });
  });

  it("keeps the rows whose place field is filled", () => {
    expect(
      placeFilter({
        place: "where",
        latitude: undefined,
        longitude: undefined,
      }),
    ).toEqual({
      conjunction: "and",
      conditions: [{ column: "where", op: "is_not_empty" }],
    });
  });

  it("filters nothing while the map does not know where to read", () => {
    expect(
      placeFilter({ place: undefined, latitude: "lat", longitude: undefined }),
    ).toBeUndefined();
  });
});

describe("mapNotice", () => {
  const two = numbers.slice(0, 2);
  const none = { places: [], place: undefined };

  it("says nothing once it knows where its places are", () => {
    expect(
      mapNotice({ ...none, numbers: two, latitude: "x", longitude: "y" }),
    ).toBeNull();
    expect(
      mapNotice({
        places: [where],
        numbers: [],
        place: "where",
        latitude: undefined,
        longitude: undefined,
      }),
    ).toBeNull();
  });

  it("asks for fields, or for a choice among them", () => {
    expect(
      mapNotice({
        ...none,
        numbers: [],
        latitude: undefined,
        longitude: undefined,
      }),
    ).toBe("add-fields");
    expect(
      mapNotice({
        ...none,
        numbers: two.slice(0, 1),
        latitude: "x",
        longitude: undefined,
      }),
    ).toBe("add-fields");
    expect(
      mapNotice({ ...none, numbers: two, latitude: "x", longitude: undefined }),
    ).toBe("choose-fields");
  });
});
