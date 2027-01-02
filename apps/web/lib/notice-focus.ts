/** Whether the page holds the keyboard nowhere. */
const nowhere = () =>
  !document.activeElement || document.activeElement === document.body;

/**
 * Gives the keyboard back to what had it before the notices at the foot of the
 * page, once the one it was in goes away, or Tab goes past the last. Someone
 * who goes on to something else keeps it there: what draws the notices gave it
 * back all the same, out of a cell just clicked, or of one being typed in as the
 * last notice went. Returns what stops this.
 */
export function keepNoticeFocus(notices: HTMLElement): () => void {
  let before: HTMLElement | null = null;
  let within: Node | null = null;
  const leave = () => {
    before = null;
    within = null;
  };
  const giveBack = () => {
    if (nowhere()) before?.focus({ preventScroll: true });
    leave();
  };
  const listening = new AbortController();
  // First, and alone: what draws the notices is not told of the keyboard.
  const first = { capture: true, signal: listening.signal };
  notices.addEventListener(
    "focusin",
    (event) => {
      event.stopPropagation();
      const from = event.relatedTarget;
      if (within === null && from instanceof HTMLElement) before = from;
      if (event.target instanceof Node) within = event.target;
    },
    first,
  );
  notices.addEventListener(
    "focusout",
    ({ relatedTarget: to }) => {
      if (to instanceof Node && notices.contains(to)) return;
      if (to) leave();
      // Another window in front leaves the keyboard where it is in this one.
      else if (nowhere()) giveBack();
    },
    first,
  );
  // Taken out of the page with the keyboard, an element says nothing.
  const watch = new MutationObserver(() => {
    if (within && !within.isConnected) giveBack();
  });
  watch.observe(notices, { childList: true, subtree: true });
  return () => {
    listening.abort();
    watch.disconnect();
  };
}
