/**
 * The keyboard's place in a dialog, a popover or a cell's panel, kept when
 * what it was on goes away: the last level of a sort taken off by its own
 * button, a condition, a file. Some browsers tell nothing when an element leaves the
 * page with the keyboard on it: the place falls to the page behind, where
 * Escape closes nothing. It goes to what stands there now.
 */
import { isTypedField } from "./typed";

/** What the keyboard can stand on. */
const STOPS =
  "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable='true']";

type Place = { contains(other: unknown): boolean; isConnected: boolean };
type Removal<N extends Place> = {
  target: N;
  removedNodes: Iterable<N>;
  nextSibling: N | null;
};

/**
 * Where a node that left the page stood, from what was removed in turn: a
 * node may leave a part of the page that leaves after it.
 */
export function placeLeft<N extends Place>(
  gone: N,
  removals: Iterable<Removal<N>>,
): Removal<N> | undefined {
  let lost = gone;
  for (const removal of removals) {
    if (![...removal.removedNodes].some((node) => node.contains(lost)))
      continue;
    if (removal.target.isConnected) return removal;
    lost = removal.target;
  }
  return undefined;
}

/** The first stop from that place on, else the last one before it. */
export function heirOf<S>(
  stops: readonly S[],
  after: (stop: S) => boolean,
): S | undefined {
  return stops.find(after) ?? stops.at(-1);
}

/** Whether the keyboard can be left there without a person asking. */
function takes(element: HTMLElement): boolean {
  if (element.tabIndex < 0 || element.matches(":disabled")) return false;
  // A field to type in would open a phone's keyboard by itself.
  if (
    (element instanceof HTMLInputElement &&
      (isTypedField(element.type, false) || element.type === "password")) ||
    element instanceof HTMLTextAreaElement ||
    element.isContentEditable
  )
    return false;
  return (
    element.getClientRects().length > 0 && element.closest("[inert]") === null
  );
}

/** Whether a stop stands where the removal was made, or after it. */
function standsAfter(
  stop: Node,
  { target, nextSibling }: Removal<Node>,
): boolean {
  if (nextSibling?.isConnected) {
    return (
      nextSibling.contains(stop) ||
      (nextSibling.compareDocumentPosition(stop) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0
    );
  }
  return (
    !target.contains(stop) &&
    (target.compareDocumentPosition(stop) &
      Node.DOCUMENT_POSITION_FOLLOWING) !==
      0
  );
}

/** Keeps the keyboard inside `dialog`, until the function returned is called. */
export function keepKeyboard(dialog: HTMLElement): () => void {
  const now = document.activeElement;
  let on: Node | null = dialog.contains(now) ? now : null;
  const meet = (event: FocusEvent) => {
    if (event.target instanceof Node) on = event.target;
  };
  const watch = new MutationObserver((records) => {
    if (!on || on.isConnected) return;
    const place = placeLeft<Node>(on, records);
    on = null;
    // Someone has already said where it goes.
    if (document.activeElement && document.activeElement !== document.body)
      return;
    if (!place) return;
    const stops = [...dialog.querySelectorAll<HTMLElement>(STOPS)];
    const heir = heirOf(stops.filter(takes), (stop) =>
      standsAfter(stop, place),
    );
    (heir ?? dialog).focus();
  });
  dialog.addEventListener("focusin", meet);
  watch.observe(dialog, { childList: true, subtree: true });
  return () => {
    dialog.removeEventListener("focusin", meet);
    watch.disconnect();
  };
}
