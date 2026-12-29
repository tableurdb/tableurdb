import { describe, expect, it } from "vitest";
import { isFollowable, fieldStampOf } from "./field-stamp";

const following = (
  name: string,
  fieldType: Parameters<typeof fieldStampOf>[0]["fieldType"],
  watch?: string[],
) => fieldStampOf({ name, fieldType, config: { ...(watch ? { watch } : {}) } });

describe("fieldStampOf", () => {
  it("keeps when, or by whom, under a name of its own", () => {
    expect(following("moved", "last_modified_time", ["status"])).toEqual({
      column: "tableurdb_at_moved",
      keeps: "at",
      fields: ["status"],
    });
    expect(following("mover", "last_modified_by", ["status", "due"])).toEqual({
      column: "tableurdb_by_mover",
      keeps: "by",
      fields: ["status", "due"],
    });
  });

  it("keeps nothing for the row's own date, nor for another type", () => {
    expect(following("moved", "last_modified_time")).toBeUndefined();
    expect(following("moved", "last_modified_time", [])).toBeUndefined();
    expect(following("made", "created_time", ["status"])).toBeUndefined();
  });

  it("keeps apart two long names alike in their first letters", () => {
    const long = "a".repeat(62);
    const one = following(`${long}b`, "last_modified_time", ["status"]);
    const two = following(`${long}c`, "last_modified_time", ["status"]);
    expect(one?.column).toHaveLength(63);
    expect(two?.column).toHaveLength(63);
    expect(one?.column).not.toBe(two?.column);
    expect(one?.column).toMatch(/^tableurdb_at_[a-z0-9_]+$/);
  });
});

describe("isFollowable", () => {
  it("takes what the row holds, and a link to one row", () => {
    expect(isFollowable("text")).toBe(true);
    expect(isFollowable("attachment")).toBe(true);
    expect(isFollowable("relation_one_to_many")).toBe(true);
  });

  it("refuses what is worked out, kept beside the row, or the row's own", () => {
    for (const type of [
      "formula",
      "rollup",
      "lookup",
      "button",
      "relation_many_to_many",
      "last_modified_time",
      "row_state",
    ] as const) {
      expect(isFollowable(type), type).toBe(false);
    }
  });
});
