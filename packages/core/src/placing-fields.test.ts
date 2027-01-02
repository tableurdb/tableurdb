import { describe, expect, it } from "vitest";
import { linksAbove } from "./field-roles";
import { parentField, placeFields, placingFields } from "./placing-fields";
import type { ViewConfig } from "./view-config";

const TABLE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const column = (name: string, kind: string, fieldType = kind) => ({
  name,
  kind,
  fieldType,
});
const link = (
  name: string,
  targetTableId: string,
  direction: "forward" | "inverse" = "forward",
  kind = "one_to_many",
) => ({
  ...column(name, "array", `relation_${kind}`),
  relation: { kind, targetTableId, direction },
});

const numbers = [
  column("latitude", "number"),
  column("lng", "number"),
  column("altitude", "number"),
];
const where = column("where", "text", "place");
const depot = column("depot", "text", "place");

describe("the link a list nests by", () => {
  const columns = [
    column("name", "text"),
    link("parent", TABLE),
    link("children", TABLE, "inverse"),
    link("client", OTHER),
    link("related", TABLE, "forward", "many_to_many"),
    link("manager", TABLE),
  ];

  it("is the one the view chose, or the first", () => {
    const parents = linksAbove(columns, TABLE);
    expect(parentField({}, parents)).toBe("parent");
    expect(parentField({ parentColumn: "manager" }, parents)).toBe("manager");
    // A field that is no such link any more, or is there no more: by none.
    expect(parentField({ parentColumn: "client" }, parents)).toBeUndefined();
    expect(parentField({ parentColumn: "" }, parents)).toBeUndefined();
    expect(parentField({}, [])).toBeUndefined();
  });
});

describe("what a map reads its places from", () => {
  const columns = [column("name", "text"), ...numbers];

  it("is the coordinates found by name among the numbers", () => {
    const found = placeFields({}, columns);
    expect(found.place).toBeUndefined();
    expect(found.latitude).toBe("latitude");
    expect(found.longitude).toBe("lng");
    expect(found.numbers).toEqual(numbers);
  });

  it("is the fields the view chose", () => {
    expect(
      placeFields(
        { latitudeColumn: "altitude", longitudeColumn: "latitude" },
        columns,
      ),
    ).toMatchObject({ latitude: "altitude", longitude: "latitude" });
  });

  it("is nothing in a table without numbers or places", () => {
    expect(placeFields({}, [column("lat", "text")])).toMatchObject({
      place: undefined,
      latitude: undefined,
      longitude: undefined,
    });
  });

  it("is a place field before two numbers", () => {
    const found = placeFields({}, [...columns, where, depot]);
    expect(found).toMatchObject({
      place: "where",
      latitude: undefined,
      longitude: undefined,
    });
    expect(found.places).toEqual([where, depot]);
    // The one the view chose.
    expect(
      placeFields({ placeColumn: "depot" }, [...columns, where, depot]).place,
    ).toBe("depot");
  });

  it("is the numbers the view chose, though the table has a place field", () => {
    expect(
      placeFields({ latitudeColumn: "latitude", longitudeColumn: "lng" }, [
        ...columns,
        where,
      ]),
    ).toMatchObject({
      place: undefined,
      latitude: "latitude",
      longitude: "lng",
    });
  });

  it("is no longer a chosen place field that is one no more", () => {
    // Deleted, or changed to a text: the first place field, or the numbers.
    expect(
      placeFields({ placeColumn: "where" }, [...columns, depot]).place,
    ).toBe("depot");
    expect(placeFields({ placeColumn: "where" }, columns)).toMatchObject({
      place: undefined,
      latitude: "latitude",
      longitude: "lng",
    });
  });
});

describe("the fields a view places its rows by", () => {
  const columns = [
    column("name", "text"),
    column("stage", "text", "single_select"),
    column("team", "text", "single_select"),
    column("starts", "date"),
    column("ends", "date"),
    ...numbers,
    link("under", TABLE),
  ];
  const by = (viewType: string, config: ViewConfig = {}) =>
    placingFields({ viewType, config }, columns, TABLE);

  it("are those its settings name, for each kind that places them", () => {
    expect(by("kanban", { stackColumn: "team", laneColumn: "stage" })).toEqual([
      "team",
      "stage",
    ]);
    const dates = { startColumn: "ends", endColumn: "starts" };
    expect(by("calendar", dates)).toEqual(["ends", "starts"]);
    expect(by("timeline", dates)).toEqual(["ends", "starts"]);
    expect(
      by("map", { latitudeColumn: "altitude", longitudeColumn: "lng" }),
    ).toEqual(["altitude", "lng"]);
    expect(by("list", { parentColumn: "under" })).toEqual(["under"]);
  });

  it("are those its page takes where they name none", () => {
    expect(by("kanban")).toEqual(["stage"]);
    expect(by("calendar")).toEqual(["starts"]);
    expect(by("map")).toEqual(["latitude", "lng"]);
    expect(by("list")).toEqual(["under"]);
  });

  it("are none in a view that draws its rows one after the other", () => {
    const all = { stackColumn: "team", startColumn: "starts" };
    expect([by("grid", all), by("gallery", all), by("form", all)]).toEqual([
      [],
      [],
      [],
    ]);
    expect(by("list", { parentColumn: "" })).toEqual([]);
  });
});
