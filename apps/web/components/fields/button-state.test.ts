import type { FilterGroup } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import type { RowItem } from "../../lib/types";
import { buttonState, pressOutcome } from "./button-state";

const reading = {
  kinds: new Map([
    ["state", "text"],
    ["amount", "number"],
    ["buyer", "user"],
    ["starts", "datetime"],
  ] as const),
  timeZone: "UTC",
  weekStart: undefined,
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

describe("what one press came to", () => {
  it("tells the automation that did not run before those that did", () => {
    const ran = { status: "success" as const };
    const all = { ran: true, passed: 0 };
    expect(pressOutcome([ran, ran])).toEqual(all);
    // What comes before its wait is done: the rest was asked for later.
    expect(pressOutcome([ran, { status: "waiting" }])).toEqual(all);
    // What their authors let pass is counted, and is no failure of the press.
    expect(
      pressOutcome([
        { ...ran, passed: 2 },
        ran,
        { status: "waiting", passed: 1 },
      ]),
    ).toEqual({ ran: true, passed: 3 });
    expect(pressOutcome([{ status: "running" }])).toBe("running");
    expect(pressOutcome([ran, { status: "skipped", error: "No row" }])).toEqual(
      { error: "No row" },
    );
    expect(pressOutcome([{ status: "paced", error: "Rate limit" }])).toEqual({
      error: "Rate limit",
    });
    expect(
      pressOutcome([
        { status: "skipped", error: "No row" },
        { status: "failed", error: "No recipient" },
      ]),
    ).toEqual({ error: "No recipient" });
  });
});
