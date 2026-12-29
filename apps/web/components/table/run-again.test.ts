import { describe, expect, it } from "vitest";
import { canRunAgain } from "./run-again";

const row = { id: "r", title: "Bravo" };
const failed = { status: "failed", trigger: "row_created", row };

describe("canRunAgain", () => {
  it("takes a run that failed or was passed over, on the row it was about", () => {
    expect(canRunAgain(failed, "row_created")).toBe(true);
    expect(canRunAgain({ ...failed, status: "skipped" }, "button")).toBe(true);
    expect(canRunAgain({ ...failed, trigger: "manual" }, "called")).toBe(true);
    expect(
      canRunAgain({ ...failed, trigger: "schedule", row: null }, "schedule"),
    ).toBe(true);
  });

  it("leaves one that succeeded or still waits, and one whose row is gone or not shown", () => {
    expect(canRunAgain({ ...failed, status: "waiting" }, "row_created")).toBe(
      false,
    );
    expect(canRunAgain({ ...failed, status: "success" }, "row_created")).toBe(
      false,
    );
    expect(canRunAgain({ ...failed, row: null }, "row_created")).toBe(false);
    expect(
      canRunAgain({ ...failed, row: { id: "r", title: null } }, "row_created"),
    ).toBe(false);
  });

  it("leaves one that was given what its log does not keep", () => {
    expect(
      canRunAgain({ ...failed, trigger: "webhook", row: null }, "webhook"),
    ).toBe(false);
    expect(canRunAgain({ ...failed, trigger: "commented" }, "commented")).toBe(
      false,
    );
    expect(canRunAgain({ ...failed, trigger: "manual" }, "commented")).toBe(
      false,
    );
    expect(
      canRunAgain({ ...failed, trigger: "row_deleted" }, "row_deleted"),
    ).toBe(false);
  });
});
