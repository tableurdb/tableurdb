import { useEffect, useRef } from "react";

/** What is open over a view, which has the keyboard until it closes. */
const OPENED = "[role=menu], [role=dialog], [role=alertdialog]";

/** Whether an element lies in something open over the view. */
const inOpened = (element: EventTarget | null) =>
  element instanceof Element && element.closest(OPENED) !== null;

/**
 * Gives the keyboard on when what it was in goes away, once its row was sent
 * from there or changed so that the view has it there no more. What is
 * returned is told what may go.
 */
export function useKeyboardLeft<Left>({
  has,
  own,
  next,
}: {
  /** Whether the view has it still, drawn or not. */
  has: (left: Left) => boolean;
  /** What the keyboard is in while it stays there. */
  own: (left: Left) => Element | null | undefined;
  /** Gives the keyboard to what comes in its place. */
  next: (left: Left) => void;
}): (left: Left) => void {
  const leaving = useRef<{ left: Left } | null>(null);
  useEffect(() => {
    const holds = document.activeElement;
    if (!leaving.current || inOpened(holds)) return;
    const { left } = leaving.current;
    const nowhere = !holds || holds === document.body;
    if (has(left)) {
      // It may go a moment later, once the rows are read again.
      if (!nowhere && !own(left)?.contains(holds)) leaving.current = null;
      return;
    }
    leaving.current = null;
    if (nowhere) next(left);
  });
  // Gone on by the pointer, one has left it.
  useEffect(() => {
    const forget = ({ target }: Event) => {
      if (!inOpened(target)) leaving.current = null;
    };
    const every = { capture: true, passive: true };
    window.addEventListener("pointerdown", forget, every);
    window.addEventListener("wheel", forget, every);
    return () => {
      window.removeEventListener("pointerdown", forget, every);
      window.removeEventListener("wheel", forget, every);
    };
  }, []);
  return (left) => {
    leaving.current = { left };
  };
}
