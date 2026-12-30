/**
 * A page shown in another site's frame (ADR 0067), which takes the height of
 * what it holds: it tells that site its height, and where the keyboard is
 * (ADR 0303). The code a link gives to paste listens (`embedCode`).
 */
import { useEffect, useState } from "react";

/** What a frame takes until its page says better, as the code pasted has it. */
export const FRAME_HEIGHT = 600;

/** The room a month's calendar opened in a short page needs. */
const LEAST_HEIGHT = 560;

/** What opens over a page and takes the keyboard: seen whole, from its top. */
const OPENED = '[role="dialog"], [role="listbox"], [role="menu"]';

export type FrameMessage = {
  /** What the frame should take, in pixels. */
  height: number;
  /** What is to be seen now, if it is not: from the top of the page. */
  from?: number;
  to?: number;
};

/**
 * The site whose page holds this frame, as the browser says it; null when it
 * keeps it to itself. It is one the link names: no other may hold it.
 */
export function framingSite(
  ancestors: ArrayLike<string> | undefined,
  referrer: string,
): string | null {
  const said = ancestors?.[0] ?? referrer;
  return URL.canParse(said) ? new URL(said).origin : null;
}

/** The height of a page, with the room its own lists open in. */
export function frameHeight(content: number): number {
  return Math.max(Math.ceil(content), LEAST_HEIGHT);
}

/**
 * Has the page of a frame take its content's height. Gives whether it is in
 * a frame, and the ref of what holds all of it. On a `clear` ground, the
 * site's own page shows around what it draws.
 */
export function useFramedPage(ground: "kept" | "clear" = "kept"): {
  framed: boolean;
  page: (node: HTMLElement | null) => void;
} {
  const [framed] = useState(() => window.parent !== window);
  const [node, page] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!framed || !node) return;
    // The page is as long as what it holds, and the site's page scrolls it.
    document.documentElement.dataset.framed = ground;
    const site = framingSite(
      window.location.ancestorOrigins,
      document.referrer,
    );
    if (site === null) return;
    const tell = (message: FrameMessage) => {
      window.parent.postMessage(message, site);
    };
    const height = () => frameHeight(node.getBoundingClientRect().height);
    const resized = new ResizeObserver(() => tell({ height: height() }));
    resized.observe(node);

    let pressedOn: EventTarget | null = null;
    let left: Element | null = null;
    let openedLast: Element | null = null;
    // One browser does not scroll the page of another site to what takes the
    // keyboard in its frame: the end of a long form would be out of sight.
    const focused = ({ target }: FocusEvent) => {
      if (!(target instanceof Element)) return;
      // A finger or a pointer took the keyboard there: it is in sight, and
      // moved before it is let go, the press would be of nothing.
      const byPointer = pressedOn instanceof Node && target.contains(pressedOn);
      if (!byPointer) pressedOn = null;
      // The window is back in front, and the keyboard where it was left.
      const back = target === left;
      left = null;
      const opened = target.closest(OPENED);
      const shown = opened !== null && opened !== openedLast ? opened : target;
      openedLast = opened;
      if (byPointer || back) return;
      const { top, bottom } = shown.getBoundingClientRect();
      tell({
        height: height(),
        from: Math.round(top + window.scrollY),
        to: Math.round(bottom + window.scrollY),
      });
    };
    const listening = new AbortController();
    const { signal } = listening;
    document.addEventListener(
      "pointerdown",
      ({ target }) => {
        pressedOn = target;
      },
      { capture: true, signal },
    );
    document.addEventListener("focusin", focused, { signal });
    window.addEventListener(
      "blur",
      () => {
        left = document.activeElement;
      },
      { signal },
    );
    return () => {
      resized.disconnect();
      listening.abort();
      const { dataset } = document.documentElement;
      delete dataset.framed;
      // What comes in its place takes the window's height: a link revoked, a
      // session over. It would be drawn in the middle of a frame as long as
      // the page before, out of sight.
      setTimeout(() => {
        if (dataset.framed === undefined) {
          tell({ height: FRAME_HEIGHT, from: 0, to: FRAME_HEIGHT });
        }
      });
    };
  }, [framed, node, ground]);
  return { framed, page };
}
