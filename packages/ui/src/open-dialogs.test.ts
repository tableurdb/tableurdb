import { describe, expect, it, vi } from "vitest";
import { dialogOpen, holdDialog, onDialogsClosed } from "./open-dialogs";

describe("the dialogs open over a page", () => {
  it("are told closed once the last of them is", () => {
    const closed = vi.fn();
    const leave = onDialogsClosed(closed);
    expect(dialogOpen()).toBe(false);
    const first = holdDialog();
    const second = holdDialog();
    first();
    expect(dialogOpen()).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    second();
    expect(dialogOpen()).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
    // Closed already, it closes nothing more.
    second();
    expect(closed).toHaveBeenCalledTimes(1);
    leave();
    holdDialog()();
    expect(closed).toHaveBeenCalledTimes(1);
  });
});
