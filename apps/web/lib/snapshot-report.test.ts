import { describe, expect, it } from "vitest";
import {
  fieldsLeft,
  filesLeftInAirtable,
  gapsToSay,
  snapshotGaps,
} from "./snapshot-report";

const NONE = {
  filesMissing: 0,
  filesRefused: 0,
  filesNoRoom: 0,
  signaturesLeft: 0,
  peopleDropped: 0,
  membersMissing: 0,
  membersLeft: 0,
  groupsLeft: 0,
  widgetsLeft: 0,
  textsCut: 0,
};

describe("what a copy or a restore did not bring", () => {
  it("counts each kind the report names", () => {
    expect(
      snapshotGaps({
        report: {
          files: 12,
          filesMissing: 2,
          filesRefused: 1,
          filesNoRoom: 8,
          people: 4,
          peopleDropped: 3,
          members: 5,
          membersMissing: 1,
          membersLeft: 2,
          widgetsLeft: 4,
          signaturesLeft: 6,
          groupsLeft: 7,
        },
      }),
    ).toEqual({
      filesMissing: 2,
      filesRefused: 1,
      filesNoRoom: 8,
      signaturesLeft: 6,
      peopleDropped: 3,
      membersMissing: 1,
      membersLeft: 2,
      groupsLeft: 7,
      widgetsLeft: 4,
      textsCut: 0,
    });
  });

  it("counts nought of a kind an older report did not count", () => {
    expect(
      snapshotGaps({
        report: {
          files: 1,
          filesMissing: 0,
          people: 0,
          peopleDropped: 0,
          members: 1,
          membersMissing: 0,
        },
      }),
    ).toEqual(NONE);
  });

  it("finds nothing in a result without a report", () => {
    expect(snapshotGaps(null)).toBeNull();
    expect(snapshotGaps("done")).toBeNull();
    expect(snapshotGaps({ rows: 3 })).toBeNull();
    expect(snapshotGaps({ report: null })).toBeNull();
    expect(snapshotGaps({ report: "none" })).toBeNull();
  });
});

describe("what is said of it", () => {
  it("says each kind that lost something, in one order, and nothing else", () => {
    expect(gapsToSay(NONE)).toEqual([]);
    expect(
      gapsToSay({ ...NONE, widgetsLeft: 1, filesMissing: 3, membersLeft: 2 }),
    ).toEqual(["filesMissing", "membersLeft", "widgetsLeft"]);
    expect(
      gapsToSay({
        filesMissing: 1,
        filesRefused: 1,
        filesNoRoom: 1,
        signaturesLeft: 1,
        peopleDropped: 1,
        membersMissing: 1,
        membersLeft: 1,
        groupsLeft: 1,
        widgetsLeft: 1,
        textsCut: 1,
      }),
    ).toEqual([
      "filesMissing",
      "filesRefused",
      "filesNoRoom",
      "signaturesLeft",
      "peopleDropped",
      "membersMissing",
      "membersLeft",
      "groupsLeft",
      "widgetsLeft",
      "textsCut",
    ]);
  });

  it("names the fields a table's copy lacks, and none when it lacks none", () => {
    expect(
      fieldsLeft({ report: { fieldsLeft: ["Team title", 3, "Total"] } }),
    ).toEqual(["Team title", "Total"]);
    for (const none of [
      null,
      "text",
      {},
      { report: null },
      { report: {} },
      { report: { fieldsLeft: "Total" } },
    ]) {
      expect(fieldsLeft(none)).toEqual([]);
    }
  });
});

describe("the files an import left in Airtable", () => {
  it("are told from its lines, whatever the reason", () => {
    for (const note of ["files_no_room", "files_unread", "files_past_cell"]) {
      expect(
        filesLeftInAirtable({
          report: [
            { field: "Total", note: "rollup_as_values" },
            { field: "Photos", note, count: 2, files: ["a"] },
          ],
        }),
      ).toBe(true);
    }
  });

  it("are none in a result that says nothing of them", () => {
    for (const result of [
      null,
      "done",
      {},
      { report: { files: 3 } },
      { report: [null, "files_unread", { note: 3, count: 4 }] },
      { report: [{ field: "Total", note: "rollup_as_values" }] },
    ]) {
      expect(filesLeftInAirtable(result)).toBe(false);
    }
  });
});
