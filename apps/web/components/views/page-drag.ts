import {
  type SyntheticEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

/** What a day holds, and does not count as pressed itself. */
const HELD = "button, [data-stretch]";

/** What is dragged over a calendar: whole days, or a day's hours. */
export type Along = "days" | "hours";

/** A place on a calendar's page: a day, and how far down its hours. */
export type PagePoint = { day: string; down: number | undefined };

/** The day of the calendar's page drawn under a point of the window. */
export function pagePoint(x: number, y: number): PagePoint | null {
  for (const element of document.elementsFromPoint(x, y)) {
    const drawn = element.closest<HTMLElement>("[data-day]");
    const day = drawn?.dataset.day;
    if (!drawn || day === undefined) continue;
    const hours = drawn.querySelector("[data-hours]");
    return {
      day,
      down: hours ? y - hours.getBoundingClientRect().top : undefined,
    };
  }
  return null;
}

/**
 * Whether a day is pressed where it is free: on nothing it holds, nor in a
 * list opened from it, whose events reach it though it is drawn elsewhere.
 */
export function pressedFree(event: SyntheticEvent<HTMLElement>): boolean {
  const pressed = event.target as Element;
  return event.currentTarget.contains(pressed) && !pressed.closest(HELD);
}

/**
 * Whether a double click is of one free day, by both its clicks. The first may
 * have opened a row, or closed its panel: the days are then drawn wider or
 * narrower, and the second falls on one that was not pressed.
 */
export function usePressedTwice(): (
  event: SyntheticEvent<HTMLElement>,
) => boolean {
  const first = useRef<string | undefined>(undefined);
  useEffect(() => {
    const listening = new AbortController();
    window.addEventListener(
      "mousedown",
      (event) => {
        if (event.detail !== 1) return;
        const pressed = event.target instanceof Element ? event.target : null;
        first.current = pressed?.closest(HELD)
          ? undefined
          : pressed?.closest<HTMLElement>("[data-day]")?.dataset.day;
      },
      { capture: true, signal: listening.signal },
    );
    return () => listening.abort();
  }, []);
  return (event) =>
    pressedFree(event) &&
    first.current !== undefined &&
    first.current ===
      event.currentTarget.closest<HTMLElement>("[data-day]")?.dataset.day;
}

/**
 * Something a mouse or a pen drags over a calendar's days. The window follows
 * the pointer, not what was pressed: drawn at each step as it would be, that
 * may leave with its day. Escape gives it up.
 */
export function usePageDrag<What>(
  /** Whether it was dropped as such: a plain click is left to the day. */
  onDrop: (what: What, at: PagePoint | null) => boolean,
) {
  const [held, setHeld] = useState<{
    what: What;
    /** The last day the pointer was over; none before it moves. */
    at: PagePoint | null;
  } | null>(null);
  const holding = held !== null;
  const follow = useEffectEvent((x: number, y: number) => {
    const at = pagePoint(x, y);
    if (held && at) setHeld({ ...held, at });
  });
  const drop = useEffectEvent(() => {
    setHeld(null);
    return held !== null && onDrop(held.what, held.at);
  });
  useEffect(() => {
    if (!holding) return;
    const listening = new AbortController();
    const { signal } = listening;
    window.addEventListener(
      "pointermove",
      (event) => follow(event.clientX, event.clientY),
      { signal },
    );
    window.addEventListener(
      "pointerup",
      () => {
        if (!drop()) return;
        // The click that ends it is of no day it would choose.
        const stop = (event: MouseEvent) => event.stopPropagation();
        window.addEventListener("click", stop, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", stop, true));
      },
      { signal },
    );
    window.addEventListener("pointercancel", () => setHeld(null), { signal });
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        setHeld(null);
      },
      { capture: true, signal },
    );
    return () => listening.abort();
  }, [holding]);
  return {
    held,
    take: (what: What) => setHeld({ what, at: null }),
  };
}
