import {
  observeElementOffset,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { useEffect, useEffectEvent, useRef } from "react";
import { atGesture } from "./gestures";

type Scrolled = Virtualizer<HTMLDivElement, Element>;

/** Nothing is made up for. */
const never = () => false;

/**
 * Follows a list as it is scrolled, and lets it go down as far as it is asked.
 *
 * A row that takes its height above those in sight moves them, and the list
 * is scrolled by as much for them to stay. Written while a scroll is on its
 * way, that stops it there in Safari: the wheel or the End key gave up long
 * before the last row. Going down, the rows above are only ever measured
 * because one has gone past them in a leap, and what came into sight then has
 * not been read yet: nothing is held in its place. Going up, it is as before.
 */
export function observeDown(
  instance: Scrolled,
  tell: (offset: number, isScrolling: boolean) => void,
): (() => void) | undefined {
  return observeElementOffset(instance, (offset, isScrolling) => {
    const from = instance.scrollOffset ?? 0;
    const list = instance.scrollElement;
    // At its end, a list that gets shorter goes up by itself.
    const atEnd =
      list !== null && offset >= list.scrollHeight - list.clientHeight - 1;
    if (isScrolling && (offset > from || atEnd)) {
      instance.shouldAdjustScrollPositionOnItemSizeChange = never;
    } else if (!isScrolling || offset < from) {
      instance.shouldAdjustScrollPositionOnItemSizeChange = undefined;
    }
    tell(offset, isScrolling);
  });
}

/** What keeps these keys for the text typed in it, or for its own choices. */
const TYPED_IN = "input, textarea, select, [contenteditable]";

/** Which end of this list a press of Home or End made in it asks for. */
export function endAsked(
  press: KeyboardEvent,
  list: Element | null,
): "first" | "last" | null {
  const { key } = press;
  const target = press.target as Element;
  if (
    (key !== "Home" && key !== "End") ||
    press.altKey ||
    press.metaKey ||
    press.shiftKey ||
    // Taken already, in a menu or a panel drawn elsewhere, or by what is typed.
    press.defaultPrevented ||
    !list?.contains(target) ||
    target.closest(TYPED_IN)
  ) {
    return null;
  }
  return key === "Home" ? "first" : "last";
}

/**
 * Has the Home and End keys go to the first row of such a list, and to its last.
 * Left to the browser, they go to where that was as the key was pressed: End fell
 * short of the last row, and Home stopped at each row that took its height on the
 * way up. `read`: whether the rows drawn are, which are then as tall as they say.
 */
export function useEndKeys(list: Scrolled, read = true): void {
  /** Going to the last row, which is not read yet, or not measured. */
  const going = useRef(false);
  useEffect(() => {
    if (!going.current || !read) return;
    // Asked of the list here: it is the same object at each drawing, and what it
    // says while drawing would be kept from the first.
    const drawn = list.getVirtualItems();
    if (drawn.at(-1)?.index !== list.options.count - 1) return;
    // It puts measuring off while it is scrolled, and would be at its end before
    // the last rows have their height: they are drawn again with it first.
    let measured = true;
    for (const { index, key, size } of drawn) {
      const line = list.elementsCache.get(key);
      if (!(line instanceof HTMLElement) || line.offsetHeight === size)
        continue;
      measured = false;
      list.resizeItem(index, line.offsetHeight);
    }
    if (!measured) return;
    going.current = false;
    list.scrollToEnd();
  });
  const go = useEffectEvent((press: KeyboardEvent) => {
    const end = endAsked(press, list.scrollElement);
    if (!end) return;
    press.preventDefault();
    if (end === "first") list.scrollToOffset(0);
    else {
      going.current = true;
      atGesture(() => {
        going.current = false;
      });
      list.scrollToEnd();
    }
  });
  // Heard on the page, as the browser's own scrolling comes: once whatever the
  // list holds has had the key, and may have taken it.
  useEffect(() => {
    const hear = (press: KeyboardEvent) => go(press);
    document.addEventListener("keydown", hear);
    return () => document.removeEventListener("keydown", hear);
  }, []);
}
