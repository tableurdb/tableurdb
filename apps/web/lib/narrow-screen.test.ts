import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FOLDED_NAVIGATION,
  FOLDED_TOOLS,
  navigationMode,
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

  it("lets what is written end before the page is drawn anew", () => {
    const listeners = windowOf(390);
    const said: string[] = [];
    const media = watched("(max-width: 767px)", () => said.push("ended"));
    const stop = media.subscribe(() => said.push("drawn"));
    for (const turned of listeners) turned();
    expect(said).toEqual(["ended", "drawn"]);
    stop();
    expect(listeners.size).toBe(0);
  });
});
