import { Virtualizer } from "@tanstack/react-virtual";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeDown } from "./scrolled-down";

/** A list of 100 rows guessed at 140 each, of which 500 are in sight. */
function listOf() {
  const element = Object.assign(new EventTarget(), {
    scrollTop: 0,
    scrollHeight: 14_000,
    clientHeight: 500,
    ownerDocument: { defaultView: globalThis },
  }) as unknown as HTMLDivElement;
  const written: number[] = [];
  const virtualizer = new Virtualizer<HTMLDivElement, Element>({
    count: 100,
    getScrollElement: () => element,
    estimateSize: () => 140,
    observeElementRect: (_, tell) => {
      tell({ width: 300, height: 500 });
    },
    observeElementOffset: observeDown,
    scrollToFn: (offset, { adjustments = 0 }) => {
      element.scrollTop = offset + adjustments;
      written.push(element.scrollTop);
    },
  });
  const leave = virtualizer._didMount();
  virtualizer._willUpdate();
  written.length = 0;
  const scroll = (to: number) => {
    element.scrollTop = to;
    element.dispatchEvent(new Event("scroll"));
  };
  /** Shorter, the list is taken up to its end by the browser. */
  const shorten = (height: number) => {
    Object.assign(element, { scrollHeight: height });
    scroll(height - 500);
  };
  return { virtualizer, written, scroll, shorten, leave };
}

describe("a list scrolled while its rows take their height", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("goes down without being written to, which would stop it", () => {
    const { virtualizer, written, scroll, leave } = listOf();
    scroll(5_000);
    virtualizer.resizeItem(30, 110);
    virtualizer.resizeItem(31, 110);
    expect(written).toEqual([]);
    leave();
  });

  it("stays at its end as its rows turn out shorter than they were taken for", () => {
    const { virtualizer, written, scroll, shorten, leave } = listOf();
    scroll(13_500);
    shorten(13_400);
    virtualizer.resizeItem(90, 110);
    expect(written).toEqual([]);
    leave();
  });

  it("keeps what is in sight in its place going up, and once at rest", () => {
    const { virtualizer, written, scroll, leave } = listOf();
    scroll(5_000);
    scroll(4_500);
    virtualizer.resizeItem(20, 110);
    expect(written).toEqual([4_470]);
    scroll(6_000);
    vi.advanceTimersByTime(1_000);
    virtualizer.resizeItem(21, 110);
    expect(written).toEqual([4_470, 5_970]);
    leave();
  });
});
