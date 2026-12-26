import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onceDialogCloses } from "./dialog-focus";

const FRAME_MS = 16;
let dialogs = 0;

const frames = (count: number) => vi.advanceTimersByTime(count * FRAME_MS);

beforeEach(() => {
  vi.useFakeTimers();
  dialogs = 1;
  vi.stubGlobal("document", {
    querySelectorAll: () => ({ length: dialogs }),
  });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) =>
    setTimeout(run, FRAME_MS),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("onceDialogCloses", () => {
  it("waits for a dialog that is slow to go, then for the frame that gives the keyboard back", () => {
    const act = vi.fn();
    onceDialogCloses(act);
    frames(10);
    expect(act).not.toHaveBeenCalled();
    dialogs = 0;
    frames(1);
    expect(act).not.toHaveBeenCalled();
    frames(1);
    expect(act).toHaveBeenCalledTimes(1);
    frames(5);
    expect(act).toHaveBeenCalledTimes(1);
  });

  it("does not wait for the dialog beneath", () => {
    dialogs = 2;
    const act = vi.fn();
    onceDialogCloses(act);
    dialogs = 1;
    frames(2);
    expect(act).toHaveBeenCalledTimes(1);
  });

  it("acts anyway when the dialog stays", () => {
    const act = vi.fn();
    onceDialogCloses(act);
    vi.advanceTimersByTime(400);
    expect(act).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(act).toHaveBeenCalledTimes(1);
  });
});
