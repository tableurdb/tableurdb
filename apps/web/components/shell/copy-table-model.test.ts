import { describe, expect, it } from "vitest";
import { changedElsewhere, copyTargets } from "./copy-table-model";

const base = (id: string, change: object = {}) => ({
  id,
  name: id,
  role: "owner" as const,
  homeSchema: null,
  workspaceId: "w",
  workspaceName: null,
  ...change,
});

describe("where a table may be copied", () => {
  it("offers the other bases whose tables its reader makes", () => {
    const bases = [
      base("here"),
      base("mine"),
      base("read", { role: "viewer" as const }),
      base("filled", { role: "editor" as const }),
      base("table-alone", { role: null }),
      base("in-a-source", { homeSchema: "sales" }),
    ];
    expect(copyTargets(bases, "here").map(({ id }) => id)).toEqual(["mine"]);
    expect(copyTargets(bases, "mine").map(({ id }) => id)).toEqual(["here"]);
  });
});

describe("what a copy in another base has otherwise", () => {
  const field = (label: string, fieldType: string, relation?: object) => ({
    label,
    fieldType: fieldType as "text",
    ...(relation ? { relation: relation as never } : {}),
  });

  it("names the links to other tables, those that stay apart, and tells files and people", () => {
    expect(
      changedElsewhere(
        {
          id: "orders",
          columns: [
            field("Title", "text"),
            field("Payer", "relation_one_to_many", {
              direction: "forward",
              targetTableId: "accounts",
            }),
            field("Team", "relation_one_to_many", {
              direction: "forward",
              targetTableId: "teams",
            }),
            field("Part of", "relation_one_to_many", {
              direction: "forward",
              targetTableId: "orders",
            }),
            field("Invoices", "relation_one_to_many", {
              direction: "backward",
              targetTableId: "invoices",
            }),
            field("Scan", "attachment"),
            field("Who", "user"),
          ],
        },
        (tableId) => tableId !== "accounts",
      ),
    ).toEqual({
      links: ["Team"],
      linksLeft: ["Payer"],
      files: true,
      people: true,
    });
  });

  it("says nothing of a table that goes as it is", () => {
    expect(
      changedElsewhere(
        { id: "orders", columns: [field("Title", "text")] },
        () => true,
      ),
    ).toEqual({ links: [], linksLeft: [], files: false, people: false });
  });
});
