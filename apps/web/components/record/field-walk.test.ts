import { describe, expect, it } from "vitest";
import type { Place } from "../../lib/tab-out";
import { controlBeside } from "./field-walk";

// The controls of a row's fields as its panel draws them, `status` left.
const fields: Array<[string, Place]> = [
  ["name", "before"],
  ["notes", "before"],
  ["status", "inside"],
  ["due", "after"],
  ["paid", "after"],
];
const placeOf = (field: [string, Place]) => field[1];

describe("the field beside one that is left with Tab", () => {
  it("is the next one that may be changed, or the one before", () => {
    expect(controlBeside(fields, placeOf, false)?.[0]).toBe("due");
    expect(controlBeside(fields, placeOf, true)?.[0]).toBe("notes");
  });

  it("is none past the last one, nor before the first", () => {
    expect(controlBeside(fields.slice(0, 3), placeOf, false)).toBeUndefined();
    expect(controlBeside(fields.slice(2), placeOf, true)).toBeUndefined();
  });
});
