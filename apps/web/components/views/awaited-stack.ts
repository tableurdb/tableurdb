import { type RefObject, useEffect, useRef } from "react";

/** A board read more slowly leaves the keyboard where it then is. */
const GIVE_UP_MS = 10_000;

/**
 * The stacks the keyboard goes to once its board is drawn again, to the first
 * of them there. Kept outside the board, which leaves the page while the rows
 * of another filter are read.
 */
let awaited: { stacks: readonly string[]; until: number } | undefined;

export function awaitStack(stacks: readonly string[]): void {
  awaited = { stacks, until: Date.now() + GIVE_UP_MS };
}

/** Those awaited, the first one first: one has to be drawn to be found. */
export function awaitedStacks(): readonly string[] {
  return awaited?.stacks ?? [];
}

const OPENED = "[role=menu], [role=dialog], [role=alertdialog]";

/** The first of some stacks that is drawn on a board. */
export function firstDrawn(
  board: HTMLElement,
  stacks: readonly string[],
): HTMLElement | undefined {
  const drawn = new Map(
    [...board.querySelectorAll<HTMLElement>("[data-stack]")].map((section) => [
      section.dataset.stack,
      section,
    ]),
  );
  return stacks.flatMap((id) => drawn.get(id) ?? []).at(0);
}

/**
 * Gives the keyboard to the stack awaited, once what held it has left the
 * page, and says which. Someone who put it elsewhere meanwhile keeps it there.
 */
export function useAwaitedStack(
  board: RefObject<HTMLElement | null>,
  onFound: (section: HTMLElement) => void,
): void {
  useEffect(() => {
    if (!awaited || !board.current) return;
    const holds = document.activeElement;
    if (Date.now() > awaited.until) awaited = undefined;
    else if (!holds || holds === document.body) {
      const section = firstDrawn(board.current, awaited.stacks);
      if (!section) return;
      awaited = undefined;
      section.focus();
      onFound(section);
    } else if (!board.current.contains(holds)) awaited = undefined;
  });
}

/**
 * Gives the keyboard to the nearest stack when the one it was in goes away
 * with its last card, sent from there or changed: a stack that stays gives it
 * to its next card. What is returned is told the stack, and those near it.
 */
export function useStackLeft(
  board: RefObject<HTMLElement | null>,
  /** Whether the board has a stack, drawn or not. */
  has: (stack: string) => boolean,
): (stack: string, near: readonly string[]) => void {
  const left = useRef<{ stack: string; near: readonly string[] } | null>(null);
  useEffect(() => {
    const leaving = left.current;
    const holds = document.activeElement;
    if (!leaving || !board.current || holds?.closest(OPENED)) return;
    const nowhere = !holds || holds === document.body;
    if (has(leaving.stack)) {
      // It may go a moment later, once the rows are read again.
      const own = firstDrawn(board.current, [leaving.stack]);
      if (!nowhere && !own?.contains(holds)) left.current = null;
      return;
    }
    left.current = null;
    if (nowhere) firstDrawn(board.current, leaving.near)?.focus();
  });
  // Gone on by the pointer, one has left it.
  useEffect(() => {
    const forget = ({ target }: Event) => {
      if (!(target instanceof Element && target.closest(OPENED)))
        left.current = null;
    };
    const every = { capture: true, passive: true };
    window.addEventListener("pointerdown", forget, every);
    window.addEventListener("wheel", forget, every);
    return () => {
      window.removeEventListener("pointerdown", forget, every);
      window.removeEventListener("wheel", forget, every);
    };
  }, []);
  return (stack, near) => {
    left.current = { stack, near };
  };
}
