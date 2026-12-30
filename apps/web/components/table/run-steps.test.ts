import { describe, expect, it } from "vitest";
import {
  failedSteps,
  loopSizes,
  mayGoOnBefore,
  readRunSteps,
  stepPlaceAndKind,
} from "./run-steps";

describe("failedSteps", () => {
  it("counts the actions that failed, and nothing that is no action", () => {
    expect(
      failedSteps([
        { type: "1.for_each:2", ok: true },
        { type: "1[1].1.call_webhook", ok: false, error: "HTTP 500" },
        { type: "1[2].1.call_webhook", ok: false, error: "HTTP 500" },
        { ok: false },
      ]),
    ).toBe(2);
    expect(failedSteps(undefined)).toBe(0);
  });

  it("leaves out the one a run was taken up again at", () => {
    const since = "2026-12-30T10:00:00.000Z";
    const steps = [
      { type: "1.call_webhook", ok: false, error: "HTTP 500" },
      { type: "2.call_webhook", ok: false, error: "HTTP 500" },
      { type: "2.taken_up", ok: true, since, again: 1 },
      { type: "2.call_webhook", ok: true },
    ];
    // The first was passed over, and nobody did it again.
    expect(failedSteps(steps)).toBe(1);
    expect(readRunSteps(steps)[2]).toEqual(steps[2]);
  });
});

describe("readRunSteps", () => {
  it("keeps a step's kind, whether it held, and why it failed", () => {
    expect(
      readRunSteps([
        { type: "1.update_record", ok: false, error: "Invalid value: amount" },
        { type: "2.send_email", ok: true },
      ]),
    ).toEqual([
      { type: "1.update_record", ok: false, error: "Invalid value: amount" },
      { type: "2.send_email", ok: true },
    ]);
  });

  it("keeps what an import wrote", () => {
    const report = { inserted: 2, failed: 0 };
    expect(readRunSteps([{ type: "1.import_file", ok: true, report }])).toEqual(
      [{ type: "1.import_file", ok: true, report }],
    );
  });

  it("keeps how many times a call was made, past the first", () => {
    const step = { type: "1.call_webhook", ok: true, tries: 3 };
    expect(readRunSteps([step])).toEqual([step]);
    expect(
      readRunSteps([
        { type: "1.call_webhook", ok: true, tries: 1 },
        { type: "2.call_webhook", ok: true, tries: "3" },
      ]),
    ).toEqual([
      { type: "1.call_webhook", ok: true },
      { type: "2.call_webhook", ok: true },
    ]);
  });

  it("keeps when a wait was to end, and nothing else in its place", () => {
    const until = "2026-12-30T09:00:00.000Z";
    expect(readRunSteps([{ type: "2.wait", ok: true, until }])).toEqual([
      { type: "2.wait", ok: true, until },
    ]);
    expect(readRunSteps([{ type: "2.wait", ok: true, until: 3 }])).toEqual([
      { type: "2.wait", ok: true },
    ]);
  });

  it("keeps the row a loop stopped at", () => {
    const row = { tableId: "t", id: "r", title: "Two lamps" };
    const step = { type: "1[4].1.send_email", ok: false, error: "x", row };
    expect(readRunSteps([step])).toEqual([step]);
  });

  it("keeps a step a rule stripped to its kind and whether it held", () => {
    expect(readRunSteps([{ type: "1.run_script", ok: false }])).toEqual([
      { type: "1.run_script", ok: false },
    ]);
  });

  it("drops what is not a step, and never copies a log", () => {
    expect(
      readRunSteps([
        null,
        { type: 1, ok: true },
        { type: "1.run_script", ok: true, log: ["Seen Hal"], secret: "x" },
      ]),
    ).toEqual([{ type: "1.run_script", ok: true }]);
  });
});

describe("stepPlaceAndKind", () => {
  it("reads a top action, a branch, and a loop's action", () => {
    expect(stepPlaceAndKind("1.update_record")).toEqual({
      place: "1",
      kind: "update_record",
      detail: undefined,
    });
    expect(stepPlaceAndKind("2.branch:then")).toEqual({
      place: "2",
      kind: "branch",
      detail: "then",
    });
    expect(stepPlaceAndKind("2[4].3.send_email")).toEqual({
      place: "2.3",
      kind: "send_email",
      detail: undefined,
      at: { loop: "2", row: 4 },
    });
    expect(stepPlaceAndKind("1.2[4].3.notify:5")).toEqual({
      place: "1.2.3",
      kind: "notify",
      detail: "5",
      at: { loop: "1.2", row: 4 },
    });
    expect(stepPlaceAndKind("2.for_each:4")).toEqual({
      place: "2",
      kind: "for_each",
      detail: "4",
    });
  });
});

describe("loopSizes", () => {
  it("gives how many rows each loop took, and nothing of one that said none", () => {
    const steps = ["1.notify:3", "2.for_each:5", "2[1].1.send_email"];
    expect([...loopSizes(steps.map((type) => ({ type })))]).toEqual([["2", 5]]);
    expect(loopSizes([{ type: "2.for_each" }]).size).toBe(0);
  });
});

it("tells a wait that its row may end from one that lasts", () => {
  const ends = (...types: string[]) =>
    mayGoOnBefore(types.map((type) => ({ type, ok: true })));
  expect(ends("1.update_record", "2.wait:most")).toBe(true);
  expect(ends("2.wait")).toBe(false);
  // Over: the history says how.
  expect(ends("2.wait:most", "2.wait:met")).toBe(false);
  expect(mayGoOnBefore(null)).toBe(false);
});
