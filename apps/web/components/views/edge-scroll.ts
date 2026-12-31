/**
 * What a pointer holds is carried further than what is in sight: taken to an
 * edge of its pane, it has the pane scroll under it, faster the nearer it is.
 */
import { type RefObject, useEffect, useEffectEvent } from "react";

/** How near an edge the pane begins to scroll, in pixels. */
const EDGE = 40;
/**
 * How far towards an edge a pointer goes to be carried there, in pixels. What
 * it holds may have been near that edge, and a hand going elsewhere wavers.
 */
const TOWARDS = 16;
/** The fastest it goes, in pixels a second. */
const FASTEST = 900;
/** How long a pointer stays there first: one on its way out moves nothing. */
const WAIT_MS = 200;

/** Where a pointer is, in the page's pixels. */
export type PointerPlace = { x: number; y: number };

/**
 * Pixels a second for a pointer between two edges, towards the one it was
 * taken to from where it was pressed: none in the middle, the most on the edge
 * and past it. A pane too small to have a middle does not scroll.
 */
export function edgeSpeed(
  pointer: { at: number; pressed: number },
  from: number,
  to: number,
): number {
  const { at, pressed } = pointer;
  if (to - from < 4 * EDGE) return 0;
  const [back, on] = [from + EDGE - at, at - (to - EDGE)];
  const near = Math.max(back, on);
  const way = Math.sign(on - back);
  if (near <= 0 || (at - pressed) * way < TOWARDS) return 0;
  return way * Math.min(1, near / EDGE) * FASTEST;
}

/**
 * Where a pane that is at `place` goes in `elapsed` milliseconds, never past
 * what it holds: `size`, of which `shown` is in sight. What is carried may hang
 * over that end, and would have the pane scroll for ever after it. In whole
 * pixels, or the slowest pace would leave the pane where it is.
 */
export function scrolledTo(input: {
  place: number;
  speed: number;
  elapsed: number;
  size: number;
  shown: number;
}): number {
  const { place, speed, elapsed, size, shown } = input;
  const by = Math.sign(speed) * Math.ceil((Math.abs(speed) * elapsed) / 1000);
  return Math.max(0, Math.min(place + by, Math.max(place, size - shown)));
}

export function useEdgeScroll(input: {
  pane: RefObject<HTMLElement | null>;
  /** What the pane scrolls, as large as it is without what is carried. */
  sheet: RefObject<HTMLElement | null>;
  /** The height at the top of the pane that stays when it scrolls. */
  head: number;
  holding: boolean;
  /** Where the pointer is; null while what it holds scrolls nothing. */
  at: () => (PointerPlace & { pressed: PointerPlace; down: boolean }) | null;
  /** The pane scrolled under a pointer that did not move. */
  onScrolled: () => void;
}): void {
  const { pane, sheet, head, holding } = input;
  const where = useEffectEvent(input.at);
  const scrolled = useEffectEvent(input.onScrolled);
  useEffect(() => {
    const [box, held] = [pane.current, sheet.current];
    if (!holding || !box || !held) return;
    let last = performance.now();
    let since: number | null = null;
    const step = (now: number) => {
      const at = where();
      const { left, right, top, bottom } = box.getBoundingClientRect();
      const across = at
        ? edgeSpeed({ at: at.x, pressed: at.pressed.x }, left, right)
        : 0;
      const down = at?.down
        ? edgeSpeed({ at: at.y, pressed: at.pressed.y }, top + head, bottom)
        : 0;
      if (across === 0 && down === 0) since = null;
      else if (since === null) since = now;
      if (since !== null && now - since >= WAIT_MS) {
        // A page left behind draws nothing: it does not catch up at once.
        const elapsed = Math.min(50, now - last);
        box.scrollTo(
          scrolledTo({
            place: box.scrollLeft,
            speed: across,
            elapsed,
            size: held.offsetWidth,
            shown: box.clientWidth,
          }),
          scrolledTo({
            place: box.scrollTop,
            speed: down,
            elapsed,
            size: held.offsetHeight,
            shown: box.clientHeight,
          }),
        );
      }
      last = now;
      frame = requestAnimationFrame(step);
    };
    let frame = requestAnimationFrame(step);
    const onScroll = () => scrolled();
    box.addEventListener("scroll", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener("scroll", onScroll);
    };
  }, [pane, sheet, head, holding]);
}
