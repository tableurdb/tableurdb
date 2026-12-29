import { describe, expect, it } from "vitest";
import { draftOn, fieldAbout, keepsHistory, threadsAbout } from "./field-notes";

describe("a field's own history", () => {
  it("is kept of what a person writes, and of links", () => {
    for (const fieldType of [
      "text",
      "number",
      "attachment",
      "relation_many_to_many",
    ] as const) {
      expect(keepsHistory({ fieldType })).toBe(true);
    }
  });

  it("is not kept of what is worked out, or written by the product", () => {
    for (const fieldType of [
      "formula",
      "lookup",
      "rollup",
      "last_modified_time",
      "autonumber",
      "row_state",
      "button",
    ] as const) {
      expect(keepsHistory({ fieldType })).toBe(false);
    }
  });
});

describe("the threads of a field", () => {
  const comment = (id: string, field: string | null, parentId?: string) => ({
    id,
    field,
    parentId: parentId ?? null,
  });
  const said = [
    comment("a", null),
    comment("b", "price"),
    comment("c", "price", "b"),
    comment("d", "status"),
  ];
  const ids = (field: string | null) =>
    threadsAbout(said, field).map(({ id }) => id);

  it("are its own, without their replies", () => {
    expect(ids("price")).toEqual(["b"]);
    expect(ids("notes")).toEqual([]);
  });

  it("are all of the row's when no field is asked", () => {
    expect(ids(null)).toEqual(["a", "b", "d"]);
  });
});

describe("a comment being written", () => {
  const file = { key: "att1", filename: "screen.png", size: 7 };
  const draft = { body: "Too high", files: [file], replyTo: "a", field: null };

  it("answers the thread it was begun on, from where that was chosen", () => {
    expect(draftOn(draft, null)).toEqual(draft);
    const onPrice = { ...draft, field: "price" };
    expect(draftOn(onPrice, "price")).toEqual(onPrice);
  });

  it("answers it no more once it is about something else", () => {
    // The thread is on the whole row, which more people read than the price.
    expect(draftOn(draft, "price")).toEqual({
      body: "Too high",
      files: [file],
      replyTo: null,
      field: "price",
    });
    expect(draftOn({ ...draft, field: "price" }, null).replyTo).toBeNull();
  });

  it("stays on its field when that one is gone, and only while there are words, or a file", () => {
    const shown = [{ name: "name" }, { name: "price" }];
    const words = { body: "Why?", files: [], replyTo: null, field: "price" };
    expect(fieldAbout("price", shown, words)).toBe("price");
    expect(fieldAbout("price", shown.slice(0, 1), words)).toBe("price");
    expect(
      fieldAbout("price", shown.slice(0, 1), { ...words, body: "" }),
    ).toBeNull();
    expect(
      fieldAbout("price", shown.slice(0, 1), {
        ...words,
        body: "",
        files: [file],
      }),
    ).toBe("price");
    expect(fieldAbout(null, shown, words)).toBeNull();
  });
});
