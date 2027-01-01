import { type RefObject, useEffect, useRef } from "react";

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
 * The same among the cards of a list, drawn in their order: gone, or drawn
 * elsewhere, a card leaves the keyboard to the first of those after it that is
 * still there, or else of those before it. What is returned is told its row.
 */
export function useCardLeft(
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
  return (rowId) => {
    const ids = cards().map((card) => card.dataset.card ?? "");
    const at = ids.indexOf(rowId);
    const near = [...ids.slice(at + 1), ...ids.slice(0, at).toReversed()];
    leaves({ rowId, place: placeOf(rowId), card: cardOf(rowId), near });
  };
}
