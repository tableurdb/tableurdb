import { describe, expect, it } from "vitest";
import type { CatalogColumn } from "../../lib/types";
import { keysOffered, numbersNamed, replyFor } from "./form-reply";

const column = (name: string, fieldType: string, more: object = {}) =>
  ({
    name,
    label: name,
    fieldType,
    kind: "text",
    config: {},
    relation: null,
    ...more,
  }) as unknown as CatalogColumn;

const name = column("name", "text");
const day = column("day", "date", { kind: "date" });
const agreed = column("agreed", "boolean", { kind: "boolean" });
const scan = column("scan", "attachment");
const team = column("team", "relation_one_to_many", {
  relation: { direction: "forward" },
});
const who = column("who", "user");
const no = column("no", "autonumber", { kind: "number" });
const asked = [name, day, agreed, scan, team, who];

describe("what a form's texts may put in", () => {
  it("offers the row's keys and the answers that read as a text", () => {
    expect(
      keysOffered([no, ...asked, column("total", "formula")], asked),
    ).toEqual(["record_id", "no", "name", "day", "agreed"]);
  });

  it("asks the instance for the numbers named, and no other", () => {
    const columns = [no, column("other", "autonumber"), name];
    expect(
      numbersNamed({ successMessage: "No. {{no}}, {{name}}" }, columns),
    ).toEqual(["no"]);
    expect(numbersNamed({}, columns)).toEqual([]);
  });
});

describe("what a form answers with", () => {
  const values = {
    name: "Ada & Co",
    day: "2027-03-08",
    agreed: true,
    scan: ["a-key"],
    team: ["a-row"],
    who: ["a-person"],
  };

  it("says what was given as it is read, and sends it on as it is stored", () => {
    expect(
      replyFor(
        {
          successMessage:
            "Merci {{name}} ({{agreed}}), le {{day}} : n° {{no}}.",
          redirectUrl:
            "https://example.com/done?day={{day}}&who={{name}}&r={{record_id}}",
        },
        asked,
        values,
        { no: "12", record_id: "the-row" },
        "fr",
      ),
    ).toEqual({
      message: expect.stringMatching(
        /^Merci Ada & Co \(Oui\), le \S.*2027 : n° 12\.$/,
      ) as string,
      address:
        "https://example.com/done?day=2027-03-08&who=Ada%20%26%20Co&r=the-row",
    });
  });

  it("puts in no file, no row and no person, by any name", () => {
    expect(
      replyFor(
        { successMessage: "[{{scan}}{{team}}{{who}}{{unknown}}]" },
        asked,
        values,
        {},
        "en",
      ).message,
    ).toBe("[]");
  });

  it("leaves a question not answered out", () => {
    expect(
      replyFor(
        { successMessage: "Thank you{{name}}{{day}}." },
        asked,
        {},
        {},
        "en",
      ),
    ).toEqual({ message: "Thank you." });
  });
});
