import type { FilterGroup } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { RowItem } from "../../lib/types";
import { buttonState } from "./button-state";

const reading = {
  kinds: new Map([
    ["state", "text"],
    ["amount", "number"],
    ["buyer", "user"],
    ["starts", "datetime"],
  ] as const),
  timeZone: "UTC",
  me: "ada",
};
/** The fields' options, as the catalog gives them: none for a number. */
const columns = [
  { name: "state", options: ["Draft", "Submitted"] },
  { name: "amount", options: null },
];
const row = (values: Record<string, unknown>) =>
  ({ id: "a-row", ...values }) as RowItem;
const when = (
  conditions: FilterGroup["conditions"],
  conjunction: "and" | "or" = "and",
): FilterGroup => ({ conjunction, conditions });

const stateOf = (
  condition: FilterGroup | undefined,
  values: Record<string, unknown>,
) => buttonState(condition, row(values), reading, columns);

describe("whether a button acts on a row", () => {
  const submitted = when([
    { column: "state", op: "is", value: "Submitted" },
    { column: "buyer", op: "is", value: "me" },
  ]);

  it("acts everywhere without a condition, else where the row meets it", () => {
    expect(stateOf(undefined, {})).toBe("acts");
    expect(stateOf(submitted, { state: "Submitted", buyer: "ada" })).toBe(
      "acts",
    );
    expect(stateOf(submitted, { state: "Submitted", buyer: "bob" })).toBe(
      "unmet",
    );
    expect(stateOf(submitted, { state: null })).toBe("unmet");
  });

  it("acts nowhere once its condition no longer reads", () => {
    // A field deleted since, even where another condition would be enough.
    const either = when(
      [
        { column: "amount", op: "gt", value: 10 },
        { column: "gone", op: "is", value: "x" },
      ],
      "or",
    );
    expect(stateOf(either, { amount: 20 })).toBe("unread");
    // A field that takes the operator no more.
    expect(
      stateOf(when([{ column: "amount", op: "contains", value: "1" }]), {
        amount: 1,
      }),
    ).toBe("unread");
  });

  it("acts nowhere once it keeps out an option that is gone", () => {
    // Renamed or removed, the option it keeps out keeps no row out.
    const drafts = (op: "is" | "is_not", value: string) =>
      stateOf(when([{ column: "state", op, value }]), { state: "Submitted" });
    expect(drafts("is_not", "draft")).toBe("acts");
    expect(drafts("is_not", "Refused")).toBe("unread");
    expect(drafts("is", "Refused")).toBe("unmet");
  });

  it("follows the hour, not the moment the page was drawn", () => {
    const started = when([
      { column: "starts", op: "is_before", value: { mode: "now" } },
    ]);
    const starts = { starts: "2027-01-01T10:00:00.000Z" };
    const at = (now: string) =>
      buttonState(started, row(starts), { ...reading, now: new Date(now) }, []);
    expect(at("2027-01-01T09:59:00Z")).toBe("unmet");
    expect(at("2027-01-01T10:01:00Z")).toBe("acts");
  });
});
