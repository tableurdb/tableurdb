import {
  observeElementOffset,
  type Virtualizer,
} from "@tanstack/react-virtual";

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
