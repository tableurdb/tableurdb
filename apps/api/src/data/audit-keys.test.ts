import { describe, expect, it } from "vitest";
import { changedKeys } from "./audit-keys.js";

describe("changedKeys", () => {
  it("lists fields whose values differ, without system noise", () => {
    expect(
      changedKeys(
        {
          id: "r",
          nom: "A",
          tags: ["x"],
          tableurdb_updated_at: "t1",
          tableurdb_status: "draft",
        },
        {
          id: "r",
          nom: "B",
          tags: ["x"],
          tableurdb_updated_at: "t2",
          tableurdb_status: "draft",
        },
      ),
    ).toEqual(["nom"]);
  });

  it("says nothing of the dates kept beside the fields they follow", () => {
    expect(
      changedKeys(
        { price: 1, tableurdb_at_moved: "2026-01-01", tableurdb_by_mover: "a" },
        { price: 2, tableurdb_at_moved: "2026-01-02", tableurdb_by_mover: "b" },
      ),
    ).toEqual(["price"]);
  });

  it("treats a missing snapshot as empty", () => {
    expect(changedKeys(null, { id: "r", nom: "A", note: null })).toEqual([
      "nom",
    ]);
    expect(changedKeys({ nom: "A" }, null)).toEqual(["nom"]);
    expect(changedKeys("bad", 3)).toEqual([]);
  });

  it("leaves out what every new row is given, and every deleted row loses", () => {
    const row = {
      id: "r",
      nom: "A",
      tableurdb_status: "draft",
      tableurdb_position: "a0",
      tableurdb_seq: 4,
      tableurdb_created_at: "t1",
      tableurdb_created_by: "u",
      tableurdb_updated_at: "t1",
      tableurdb_updated_by: "u",
    };
    expect(changedKeys(null, row)).toEqual(["nom"]);
    expect(changedKeys(row, null)).toEqual(["nom"]);
  });

  it("names a row's status and its place when they change", () => {
    const row = {
      id: "r",
      nom: "A",
      tableurdb_status: "draft",
      tableurdb_position: "a0",
    };
    expect(changedKeys(row, { ...row, tableurdb_status: "locked" })).toEqual([
      "tableurdb_status",
    ]);
    expect(changedKeys(row, { ...row, tableurdb_position: "a1" })).toEqual([
      "tableurdb_position",
    ]);
  });
});
