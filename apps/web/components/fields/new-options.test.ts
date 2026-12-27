import { MAX_FIELD_OPTIONS, OPTION_NAME_CHARS } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { lackingOptions, optionsTyped } from "./new-options";

const list = (
  names: readonly string[],
  given: { fieldType?: string; preventNewOptions?: boolean } = {},
) =>
  ({
    name: "stage",
    label: "Stage",
    fieldType: given.fieldType ?? "single_select",
    config: {
      options: names.map((name) => ({ name, color: "gray" })),
      ...(given.preventNewOptions ? { preventNewOptions: true } : {}),
    },
  }) as unknown as CatalogColumn;

describe("the options a list lacks", () => {
  it("gives each name once, whatever its case, in the order met", () => {
    expect(
      lackingOptions(list(["Draft"]), ["Sent", "draft", " sent ", "", "Paid"]),
    ).toEqual(["Sent", "Paid"]);
  });

  it("gives none to a field that takes none", () => {
    expect(
      lackingOptions(list(["Draft"], { preventNewOptions: true }), ["Sent"]),
    ).toEqual([]);
    expect(lackingOptions(list([], { fieldType: "text" }), ["Sent"])).toEqual(
      [],
    );
  });

  it("gives none when one of them cannot be an option", () => {
    const longest = "x".repeat(OPTION_NAME_CHARS);
    expect(lackingOptions(list([]), [longest])).toEqual([longest]);
    expect(lackingOptions(list([]), ["Sent", `${longest}x`])).toEqual([]);
    expect(lackingOptions(list([]), ["Sent", "a\u0000b"])).toEqual([]);
  });

  it("gives none when they do not all fit", () => {
    const names = Array.from(
      { length: MAX_FIELD_OPTIONS - 1 },
      (_, at) => `Option ${at}`,
    );
    expect(lackingOptions(list(names), ["Sent"])).toEqual(["Sent"]);
    expect(lackingOptions(list(names), ["Sent", "Paid"])).toEqual([]);
  });

  it("reads several names from a list of many, one from a list of one", () => {
    expect(optionsTyped(list([]), "a, b")).toEqual(["a, b"]);
    expect(
      optionsTyped(list([], { fieldType: "multi_select" }), 'a, "b, c"'),
    ).toEqual(["a", "b, c"]);
  });
});
