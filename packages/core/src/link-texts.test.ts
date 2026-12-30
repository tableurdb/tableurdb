import { describe, expect, it } from "vitest";
import { linkPieces } from "./link-texts";

const read = (
  template: string,
  values: Record<string, string> = {},
  linked: Record<string, string[]> = {},
) => linkPieces(template, values, linked);

describe("the rows a text names in a field of links", () => {
  it("names none where nothing is written", () => {
    expect(read("")).toEqual([]);
    expect(read(" , ")).toEqual([]);
    expect(read("{{client}}", { client: " " })).toEqual([]);
    expect(read("{{gone}}")).toEqual([]);
  });

  it("reads a text whole, and as the list it may be", () => {
    expect(read("Acme, Fjord; Bolt")).toEqual([
      { text: "Acme, Fjord; Bolt", items: ["Acme", "Fjord", "Bolt"] },
    ]);
    expect(read("Order {{no}}", { no: "12" })).toEqual([
      { text: "Order 12", items: ["Order 12"] },
    ]);
  });

  it("reads keys alone one by one, so that a value's comma cuts no other", () => {
    expect(
      read("{{one}}, {{ two }}\n{{none}}", { one: "Acme, Inc.", two: "Bolt" }),
    ).toEqual([
      { text: "Acme, Inc.", items: ["Acme", "Inc."] },
      { text: "Bolt", items: ["Bolt"] },
    ]);
  });

  it("takes the rows of another field of links, not their titles", () => {
    const values = { client: "Acme", record_id: "r1" };
    const linked = { client: ["c1", "c2"], empty: [] };
    expect(read("{{client}},{{record_id}},{{empty}}", values, linked)).toEqual([
      { ids: ["c1", "c2"] },
      { text: "r1", items: ["r1"] },
      { ids: [] },
    ]);
    // Written in a longer text, it is what it reads as.
    expect(read("{{client}} & sons", values, linked)).toEqual([
      { text: "Acme & sons", items: ["Acme & sons"] },
    ]);
  });

  it("reads the list a script or an answer gives", () => {
    const list = (ids: string) => read("{{script_ids}}", { script_ids: ids });
    expect(list('["a, b", 12, ""]')).toEqual([
      { text: "a, b", items: ["a, b"] },
      { text: "12", items: ["12"] },
    ]);
    expect(list("[]")).toEqual([]);
    // No list of names: a title that begins with a bracket, or something else.
    expect(list("[draft] Acme")).toEqual([
      { text: "[draft] Acme", items: ["[draft] Acme"] },
    ]);
    expect(list('[{"id":1}]')).toEqual([
      { text: '[{"id":1}]', items: ['[{"id":1}]'] },
    ]);
  });
});
