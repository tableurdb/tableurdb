import { holdDialog } from "@tableurdb/ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FOLDED_NAVIGATION,
  FOLDED_TOOLS,
  keepingWords,
  navigationMode,
  pageShape,
  watched,
} from "./narrow-screen";

describe("navigationMode", () => {
  it("opens the navigation on the page it was opened on", () => {
    expect(navigationMode(true, "/b/1", "/b/1")).toBe("open");
  });

  it("closes it on another page, and never folds it on a wide screen", () => {
    expect(navigationMode(true, "/b/1", "/b/2")).toBe("closed");
    expect(navigationMode(true, null, "/b/1")).toBe("closed");
    expect(navigationMode(false, "/b/1", "/b/1")).toBe("docked");
    expect(navigationMode(false, null, "/b/1")).toBe("docked");
  });
});

describe("watched", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A window as wide as given, whose media queries say so. */
  function windowOf(width: number) {
    const listeners = new Set<() => void>();
    vi.stubGlobal("window", {
      matchMedia: (query: string) => ({
        matches: width <= Number(/max-width: (\d+)px/.exec(query)?.[1]),
        addEventListener: (_: string, listener: () => void) =>
          listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) =>
          listeners.delete(listener),
      }),
    });
    return listeners;
  }

  it("folds the navigation on a tablet held upright, not on a laptop", () => {
    for (const [width, folded] of [
      [390, true],
      [768, true],
      [1023, true],
      [1024, false],
    ] as const) {
      windowOf(width);
      expect(watched(FOLDED_NAVIGATION).matches(), String(width)).toBe(folded);
    }
  });

  it("folds a table's tools beside the navigation of a laptop", () => {
    windowOf(1024);
    expect(watched(FOLDED_TOOLS).matches()).toBe(true);
  });

  it("keeps them in one line on a wide screen, and lets go of the window", () => {
    const listeners = windowOf(1440);
    const media = watched(FOLDED_TOOLS);
    expect(media.matches()).toBe(false);
    const stop = media.subscribe(() => undefined);
    expect(listeners.size).toBe(1);
    stop();
    expect(listeners.size).toBe(0);
  });
});

describe("pageShape", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A phone that may be turned, with the keyboard in `field`. */
  function phone(field?: { isConnected: boolean }) {
    const listeners = new Set<() => void>();
    const said: string[] = [];
    let narrow = true;
    vi.stubGlobal("window", {
      matchMedia: () => ({
        matches: narrow,
        addEventListener: (_: string, listener: () => void) =>
          listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) =>
          listeners.delete(listener),
      }),
    });
    vi.stubGlobal("document", {
      querySelector: () =>
        field
          ? Object.assign(field, {
              blur: () => said.push("left"),
              focus: () => said.push("back"),
            })
          : null,
    });
    const turn = () => {
      narrow = !narrow;
      for (const listener of listeners) listener();
    };
    return { turn, said, listeners };
  }

  it("is the window's, for each part of the page drawn by it", () => {
    const { turn, listeners } = phone();
    const shape = pageShape("(max-width: 767px)");
    expect(shape.matches()).toBe(true);
    const drawn = [vi.fn(), vi.fn()];
    const stops = drawn.map((draw) => shape.subscribe(draw));
    turn();
    expect(shape.matches()).toBe(false);
    for (const draw of drawn) expect(draw).toHaveBeenCalledTimes(1);
    for (const stop of stops) stop();
    expect(listeners.size).toBe(0);
  });

  it("waits under an open dialog, and is the window's once it closes", async () => {
    const { turn } = phone();
    const shape = pageShape("(max-width: 767px)");
    const draw = vi.fn();
    const stop = shape.subscribe(draw);
    const close = holdDialog();
    turn();
    expect(shape.matches()).toBe(true);
    expect(draw).not.toHaveBeenCalled();
    // A question after the first, which goes as it comes.
    const answer = holdDialog();
    close();
    await Promise.resolve();
    expect(draw).not.toHaveBeenCalled();
    answer();
    await Promise.resolve();
    expect(draw).toHaveBeenCalledTimes(1);
    expect(shape.matches()).toBe(false);
    // Turned and turned back under one, nothing is drawn anew.
    const again = holdDialog();
    turn();
    turn();
    again();
    await Promise.resolve();
    expect(draw).toHaveBeenCalledTimes(1);
    stop();
  });

  it("has the field written in left before, and kept where it still is", () => {
    const field = { isConnected: true };
    const { turn, said } = phone(field);
    const shape = pageShape("(max-width: 767px)", keepingWords);
    const stop = shape.subscribe(() => said.push("drawn"));
    turn();
    expect(said).toEqual(["left", "drawn", "back"]);
    said.length = 0;
    field.isConnected = false;
    turn();
    expect(said).toEqual(["left", "drawn"]);
    stop();
  });
});
