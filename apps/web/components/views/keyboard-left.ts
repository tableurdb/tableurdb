import { type RefObject, useEffect, useRef } from "react";

/** What is open over a view, which has the keyboard until it closes. */
const OPENED = "[role=menu], [role=dialog], [role=alertdialog]";

/** Where the keyboard is, on a list of cards that has it itself. */
export const LIST_FOCUS =
  "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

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
      // It may go a moment later, once the rows are read again. Scrolled out of
      // what is drawn, or the keyboard elsewhere, one has gone on by oneself.
      const stays = own(left);
      if (!stays?.isConnected || (!nowhere && !stays.contains(holds)))
        leaving.current = null;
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

/**
 * Gives the keyboard to a list once the card it was in is scrolled out of what
 * is drawn. Firefox and Safari leave it on the page then, which does not
 * scroll: Page Down stopped there, and Tab started the page over.
 */
function useListKeepsKeyboard(list: RefObject<HTMLElement | null>) {
  const within = useRef<Element | null>(null);
  useEffect(() => {
    const note = ({ target }: FocusEvent) => {
      within.current =
        target instanceof Element && list.current?.contains(target) === true
          ? target
          : null;
    };
    document.addEventListener("focusin", note);
    return () => {
      document.removeEventListener("focusin", note);
    };
  }, [list]);
  useEffect(() => {
    if (within.current === null || within.current.isConnected) return;
    within.current = null;
    const holds = document.activeElement;
    if (!holds || holds === document.body)
      list.current?.focus({ preventScroll: true });
  });
}

/**
 * The same among the cards of a list, drawn in their order: gone, or drawn
 * elsewhere, a card leaves the keyboard to the first of those after it that is
 * still there, or else of those before it. Scrolled out of sight, it leaves it
 * to the list. What is returned is told its row.
 */
export function useCardLeft(
  /** What scrolls the cards, which can hold the keyboard (`tabIndex={-1}`). */
  list: RefObject<HTMLElement | null>,
  /** Where a row stands among them, drawn or not. */
  placeOf: (rowId: string) => number | undefined,
  /** What has the keyboard once no card is left. */
  otherwise: () => HTMLElement | null | undefined,
): (rowId: string) => void {
  const cards = () => [
    ...(list.current?.querySelectorAll<HTMLElement>("[data-card]") ?? []),
  ];
  const cardOf = (rowId: string) =>
    cards().find((card) => card.dataset.card === rowId);
  const leaves = useKeyboardLeft<{
    rowId: string;
    place: number | undefined;
    card: HTMLElement | undefined;
    near: readonly string[];
  }>({
    has: ({ rowId, place, card }) =>
      card?.isConnected === true ||
      (place !== undefined && placeOf(rowId) === place),
    own: ({ card }) => card,
    next: ({ near }) => {
      const beside = near.flatMap((rowId) => cardOf(rowId) ?? []).at(0);
      const name = beside?.querySelector<HTMLElement>("[data-opens-card]");
      (name ?? otherwise())?.focus();
    },
  });
  useListKeepsKeyboard(list);
  return (rowId) => {
    const ids = cards().map((card) => card.dataset.card ?? "");
    const at = ids.indexOf(rowId);
    const near = [...ids.slice(at + 1), ...ids.slice(0, at).toReversed()];
    leaves({ rowId, place: placeOf(rowId), card: cardOf(rowId), near });
  };
}
