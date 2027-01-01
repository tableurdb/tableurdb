import { type RefObject, useEffect, useState } from "react";
import { isCarryingRow } from "./drag";

/** How far from what a scroller shows an element is drawn, in pixels. */
const MARGIN = "600px";

/**
 * Whether someone is at work in an element, or in what it has opened, or has
 * left something there: what they were typing, a list gone through.
 */
function inUse(element: Element): boolean {
  const holds = document.activeElement;
  return (
    isCarryingRow() ||
    element.contains(holds) ||
    Boolean(holds?.closest("[role=menu], [role=dialog], [role=alertdialog]")) ||
    element.querySelector("form") !== null ||
    [...element.querySelectorAll("[data-list]")].some(
      (list) => list.scrollTop > 0,
    )
  );
}

/**
 * Whether an element is near what its scroller shows, so that what it holds is
 * drawn there alone; and the height it had when it last went away, to be left
 * in its place. One that is in use stays drawn.
 */
export function useNear(
  element: RefObject<HTMLElement | null>,
  scroller: RefObject<HTMLElement | null>,
): { near: boolean; height: number | undefined } {
  const [seen, setSeen] = useState<{
    near: boolean;
    height: number | undefined;
  }>({ near: false, height: undefined });
  useEffect(() => {
    const own = element.current;
    if (!own) return;
    const watcher = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (!last) return;
        const { isIntersecting: near, boundingClientRect } = last;
        setSeen((before) => {
          if (before.near === near || (!near && inUse(own))) return before;
          return near
            ? { ...before, near }
            : { near, height: boundingClientRect.height };
        });
      },
      { root: scroller.current, rootMargin: MARGIN },
    );
    watcher.observe(own);
    return () => watcher.disconnect();
  }, [element, scroller]);
  return seen;
}
