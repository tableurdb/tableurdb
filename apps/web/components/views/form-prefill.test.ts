import { describe, expect, it } from "vitest";
import { formPrefill } from "./form-prefill";

const columns = [
  { name: "nom", label: "Nom", fieldType: "text", config: {} },
  {
    name: "statut",
    label: "Statut",
    fieldType: "single_select",
    config: { options: [{ name: "Ouvert" }, { name: "Fermé" }] },
  },
  {
    name: "tags",
    label: "Étiquettes",
    fieldType: "multi_select",
    config: { options: [{ name: "Urgent" }, { name: "Client" }] },
  },
  { name: "valide", label: "Validé", fieldType: "boolean", config: {} },
  { name: "source", label: "Source", fieldType: "text", config: {} },
  {
    name: "client",
    label: "Client",
    fieldType: "relation_one_to_many",
    config: {},
    relation: { kind: "one_to_many", direction: "forward" },
  },
  {
    name: "parts",
    label: "Parts",
    fieldType: "relation_many_to_many",
    config: {},
    relation: { kind: "many_to_many", direction: "forward" },
  },
] as never[];

describe("form prefill", () => {
  it("fills fields by name or label and hides the filled ones asked", () => {
    const { values, hidden } = formPrefill(
      "?prefill_nom=Acme&prefill_Statut=ouvert&prefill_%C3%89tiquettes=urgent,Client,nope" +
        "&prefill_valide=oui&prefill_source=site&hide_source=true",
      columns,
    );
    expect(values).toEqual({
      nom: "Acme",
      statut: "Ouvert",
      tags: ["Urgent", "Client"],
      valide: true,
      source: "site",
    });
    expect([...hidden]).toEqual(["source"]);
  });

  it("reads a checkbox as a cell does, in each language a cell reads", () => {
    for (const [word, checked] of [
      ["Ja", true],
      ["s%C3%AD", true],
      ["checked", true],
      ["n%C3%A3o", false],
      ["Nein", false],
    ] as const) {
      const { values } = formPrefill(`?prefill_valide=${word}`, columns);
      expect(values, word).toEqual({ valide: checked });
    }
  });

  it("names the rows of a link by their ids", () => {
    const { values, hidden } = formPrefill(
      "?prefill_client=4,5&hide_client=true&prefill_parts=7,%209,7&prefill_nom=Acme",
      columns,
    );
    expect(values).toEqual({ client: ["4,5"], parts: ["7", "9"], nom: "Acme" });
    expect([...hidden]).toEqual(["client"]);
    expect(formPrefill("?prefill_parts=,", columns).values).toEqual({});
  });

  it("ignores fields outside the form, values that do not fit, and bare hides", () => {
    const { values, hidden } = formPrefill(
      "?prefill_secret=1&prefill_statut=Inconnu&prefill_valide=peut-etre&hide_nom=true&row=7",
      columns,
    );
    expect(values).toEqual({});
    expect(hidden.size).toBe(0);
  });
});
