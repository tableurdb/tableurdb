import { type RefObject, useEffect } from "react";

/** A board read more slowly leaves the keyboard where it then is. */
const GIVE_UP_MS = 10_000;

/**
 * The stack the keyboard goes to once its board is drawn again. Kept outside
 * the board, which leaves the page while the rows of another filter are read.
 */
let awaited: { stack: string; until: number } | undefined;

export function awaitStack(stack: string): void {
  awaited = { stack, until: Date.now() + GIVE_UP_MS };
}

/**
 * Gives the keyboard to the stack awaited, once what held it has left the
 * page. Someone who put it elsewhere meanwhile keeps it there.
 */
export function useAwaitedStack(board: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!awaited || !board.current) return;
    const holds = document.activeElement;
    if (Date.now() > awaited.until) awaited = undefined;
    else if (!holds || holds === document.body) {
      const { stack } = awaited;
      awaited = undefined;
      [...board.current.querySelectorAll<HTMLElement>("[data-stack]")]
        .find((section) => section.dataset.stack === stack)
        ?.focus();
    } else if (!board.current.contains(holds)) awaited = undefined;
  });
}
