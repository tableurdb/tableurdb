import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isCarryingRow } from "./drag";

/** How far from what a scroller shows an element is drawn, in pixels. */
const MARGIN = 600;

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

/** Whether an element is within what its scroller shows, and that far off. */
function isNear(element: HTMLElement, scroller: HTMLElement, across?: boolean) {
  const own = element.getBoundingClientRect();
  const shown = scroller.getBoundingClientRect();
  const beside =
    own.right >= shown.left - MARGIN && own.left <= shown.right + MARGIN;
  const level =
    own.bottom >= shown.top - MARGIN && own.top <= shown.bottom + MARGIN;
  return beside && (across || level);
}

/**
 * Whether an element is near what its scroller shows, so that what it holds is
 * drawn there alone; and the height it had when it last went away, to be left
 * in its place. One that is in use stays drawn until it is not.
 */
export function useNear(
  elementRef: RefObject<HTMLElement | null>,
  scrollerRef: RefObject<HTMLElement | null>,
  how: {
    /** It is far by its side alone, and never for being higher or lower. */
    across?: boolean;
    /** What changes when another element is drawn in its place. */
    drawnAs?: unknown;
  } = {},
): { near: boolean; height: number | undefined } {
  const { across, drawnAs } = how;
  const [seen, setSeen] = useState<{
    near: boolean;
    height: number | undefined;
  }>({ near: false, height: undefined });
  // Added to what is already shown, it is looked at before it is painted: the
  // observer tells a frame later, and what it holds would push the rest then.
  useLayoutEffect(() => {
    const [own, scroller] = [elementRef.current, scrollerRef.current];
    if (own && scroller && isNear(own, scroller, across))
      setSeen({ near: true, height: undefined });
  }, [elementRef, scrollerRef, across, drawnAs]);
  /** Lets it go, once it is away. */
  const leave = useRef<() => void>(undefined);
  useEffect(() => {
    const own = elementRef.current;
    if (!own) return;
    const watcher = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (!last) return;
        if (last.isIntersecting) {
          leave.current = undefined;
          setSeen((before) =>
            before.near ? before : { ...before, near: true },
          );
          return;
        }
        leave.current = () => {
          if (inUse(own)) return;
          leave.current = undefined;
          const { height } = own.getBoundingClientRect();
          setSeen((before) => (before.near ? { near: false, height } : before));
        };
        leave.current();
      },
      {
        root: scrollerRef.current,
        rootMargin: `${across ? "1000000" : String(MARGIN)}px ${String(MARGIN)}px`,
      },
    );
    watcher.observe(own);
    return () => {
      leave.current = undefined;
      watcher.disconnect();
    };
  }, [elementRef, scrollerRef, across, drawnAs]);
  // Nothing tells that it is used no more: it is looked at as it is drawn.
  useEffect(() => leave.current?.());
  return seen;
}
