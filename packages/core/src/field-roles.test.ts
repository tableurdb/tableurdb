import { describe, expect, it } from "vitest";
import {
  canGroupBy,
  canLaneBy,
  canSortBy,
  canStackBy,
  laneField,
  linksAbove,
  linksOneRow,
  stackField,
} from "./field-roles";

function field(name: string, fieldType: string, controlPlane = false) {
  return { name, fieldType, controlPlane };
}

const name = field("name", "text");
const files = field("files", "attachment");
const stage = field("stage", "single_select");
const tags = field("tags", "multi_select");
const owner = field("owner", "user");
const link = (name: string, kind: string, direction: string) => ({
  ...field(name, `relation_${kind}`),
  relation: { kind, direction },
});
const client = link("client", "one_to_many", "forward");
// Kept in TableurDB beside a client's rows.
const keptNote = field("kept_note", "text", true);
const keptStage = field("kept_stage", "single_select", true);

describe("what a field can do for a view", () => {
  it("groups by nothing the table's engine cannot compare", () => {
    const links = { ...field("albums", "relation_one_to_many"), noGroup: true };
    expect(canSortBy(links)).toBe(true);
    expect(canGroupBy(links)).toBe(false);
    const blob = { ...field("blob", "text"), noCompare: true };
    expect(canSortBy(blob)).toBe(false);
    expect(canGroupBy(blob)).toBe(false);
  });

  it("sorts and groups rows, files apart, which make no group", () => {
    expect(canSortBy(name)).toBe(true);
    expect(canGroupBy(name)).toBe(true);
    expect(canSortBy(files)).toBe(true);
    expect(canGroupBy(files)).toBe(false);
  });

  it("neither sorts nor groups a client's rows when TableurDB keeps it", () => {
    expect(canSortBy(keptNote)).toBe(false);
    expect(canGroupBy(keptNote)).toBe(false);
  });

  it("stacks a kanban when it is a list of one option the rows can be grouped by", () => {
    expect(canStackBy(stage)).toBe(true);
    expect(canStackBy(field("state", "row_state"))).toBe(true);
    expect(canStackBy(tags)).toBe(false);
    expect(canStackBy(name)).toBe(false);
    expect(canStackBy(keptStage)).toBe(false);
  });
});

describe("linksAbove", () => {
  const to = (
    targetTableId: string,
    { relation, ...column }: ReturnType<typeof link>,
  ) => ({ ...column, relation: { ...relation, targetTableId } });
  const columns = [
    { ...name, relation: null },
    to("parts", link("parent", "one_to_many", "forward")),
    to("parts", link("children", "one_to_many", "inverse")),
    to("clients", client),
    to("parts", link("related", "many_to_many", "forward")),
    to("parts", link("manager", "one_to_many", "forward")),
  ];

  it("keeps the links to one row of the same table that a row holds itself", () => {
    const named = (tableId: string) =>
      linksAbove(columns, tableId).map((column) => column.name);
    expect(named("parts")).toEqual(["parent", "manager"]);
    expect(named("clients")).toEqual(["client"]);
    expect(named("others")).toEqual([]);
  });
});

describe("a kanban by a person or by a linked row", () => {
  it("takes a field that names one person, not several", () => {
    expect(canStackBy(owner)).toBe(true);
    expect(canStackBy({ ...owner, config: { multiple: false } })).toBe(true);
    expect(canStackBy({ ...owner, config: { multiple: true } })).toBe(false);
    // Whoever wrote the row last is no field a card is carried by.
    expect(canStackBy(field("by", "last_modified_by"))).toBe(false);
  });

  it("takes a link that names one row, where the engine groups by it", () => {
    expect(linksOneRow(client)).toBe(true);
    expect(canStackBy(client)).toBe(true);
    expect(canStackBy({ ...client, noGroup: true })).toBe(false);
    for (const several of [
      link("tasks", "one_to_many", "inverse"),
      link("tags", "many_to_many", "forward"),
      { ...field("plain", "text"), relation: null },
    ]) {
      expect(linksOneRow(several)).toBe(false);
      expect(canStackBy(several)).toBe(false);
    }
  });

  it("stacks by a list first when the view names no field", () => {
    expect(stackField({}, [owner, client, stage])).toBe(stage);
    expect(stackField({}, [name, client, owner])).toBe(client);
    expect(stackField({ stackColumn: "owner" }, [owner, stage])).toBe(owner);
  });
});

describe("stackField", () => {
  it("is the field the view names, or the first list that can stack", () => {
    const columns = [name, tags, stage];
    expect(stackField({ stackColumn: "tags" }, columns)).toBe(tags);
    expect(stackField({}, columns)).toBe(stage);
  });

  it("leaves a field that cannot group rows for the first that can stack them", () => {
    expect(stackField({ stackColumn: "kept_stage" }, [keptStage, stage])).toBe(
      stage,
    );
    // A field the table no longer has.
    expect(stackField({ stackColumn: "gone" }, [name, stage])).toBe(stage);
  });

  it("is nothing when no field can stack", () => {
    expect(stackField({}, [name, keptStage])).toBeUndefined();
    expect(
      stackField({ stackColumn: "kept_stage" }, [name, keptStage]),
    ).toBeUndefined();
  });
});

describe("laneField", () => {
  const columns = [name, stage, owner, client];

  it("is the field the view names, and none unless it does", () => {
    expect(laneField({ laneColumn: "owner" }, columns)).toBe(owner);
    expect(laneField({}, columns)).toBeUndefined();
    // A field the table no longer has, or that stacks nothing.
    expect(laneField({ laneColumn: "gone" }, columns)).toBeUndefined();
    expect(laneField({ laneColumn: "name" }, columns)).toBeUndefined();
  });

  it("is another than the stacks', named or not", () => {
    expect(laneField({ laneColumn: "stage" }, columns)).toBeUndefined();
    const config = { stackColumn: "owner", laneColumn: "stage" };
    expect(laneField(config, columns)).toBe(stage);
    expect(
      laneField({ stackColumn: "owner", laneColumn: "owner" }, columns),
    ).toBeUndefined();
  });

  it("is never the row's state, which a step changes", () => {
    const state = field("state", "row_state");
    expect(canStackBy(state)).toBe(true);
    expect(canLaneBy(state)).toBe(false);
    expect(
      laneField({ stackColumn: "stage", laneColumn: "state" }, [stage, state]),
    ).toBeUndefined();
  });
});
