import { BASE_TEMPLATES, OUTBOUND_FAILURES } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { known, knownText } from "./known-text";

describe("knownText", () => {
  it.each(BASE_TEMPLATES.map((template) => [template.id, template] as const))(
    "knows the name and the description the template %s shows before a base is made",
    (_, template) => {
      for (const word of [template.name, template.description]) {
        expect(knownText(word), word).toBeDefined();
      }
    },
  );

  it.each(Object.values(OUTBOUND_FAILURES))(
    "knows the failure of a call out, %s, that a delivery keeps",
    (failure) => {
      expect(knownText(failure), failure).toBeDefined();
    },
  );

  it("says whom to ask for what a script said, where it is withheld", () => {
    expect(known("Script reason withheld").message).toContain(
      "ask an owner of the base",
    );
  });

  it("shows a value it does not know as it is", () => {
    expect(knownText("Made by someone")).toBeUndefined();
    expect(known("Made by someone")).toEqual({
      id: "Made by someone",
      message: "Made by someone",
    });
  });
});
